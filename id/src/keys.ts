import { base64UrlDecode, base64UrlEncode, randomToken } from "./crypto.ts";
import type { IdEnv } from "./env.ts";

const DEFAULT_ROTATE_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_VERIFY_GRACE_MS = 30 * 24 * 60 * 60 * 1000;
const ENC_PREFIX = "enc:v1:";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export class KeyConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "KeyConfigError";
	}
}

export interface PublicJwk {
	kty: "EC";
	crv: "P-256";
	x: string;
	y: string;
	use: "sig";
	alg: "ES256";
	kid: string;
}

export interface ActiveSigningKey {
	kid: string;
	privateKey: CryptoKey;
	publicJwk: PublicJwk;
}

interface SigningKeyRow {
	kid: string;
	public_jwk_json: string;
	private_jwk_json: string;
	status: string;
	rotate_after: number;
	expires_at: number;
}

function parsePositiveMs(raw: string | undefined, fallback: number): number {
	if (!raw) return fallback;
	const n = Number(raw);
	return Number.isFinite(n) && n > 0 ? n : fallback;
}

async function requireWrapKey(env: IdEnv): Promise<CryptoKey> {
	const raw = env.KEY_ENCRYPTION_KEY?.trim();
	if (!raw) {
		throw new KeyConfigError("KEY_ENCRYPTION_KEY is required");
	}
	let bytes: Uint8Array;
	try {
		bytes = base64UrlDecode(raw);
	} catch {
		throw new KeyConfigError("KEY_ENCRYPTION_KEY is not valid base64url");
	}
	if (bytes.length !== 32) {
		throw new KeyConfigError("KEY_ENCRYPTION_KEY must be 32 bytes base64url-encoded");
	}
	return crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function sealPrivateJwk(env: IdEnv, jwkJson: string): Promise<string> {
	const wrapKey = await requireWrapKey(env);
	const iv = new Uint8Array(12);
	crypto.getRandomValues(iv);
	const cipher = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv },
		wrapKey,
		encoder.encode(jwkJson),
	);
	return `${ENC_PREFIX}${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(cipher))}`;
}

async function unsealPrivateJwk(
	env: IdEnv,
	stored: string,
	wrapKey?: CryptoKey,
): Promise<CryptoKey> {
	if (!stored.startsWith(ENC_PREFIX)) {
		throw new KeyConfigError("refusing to load unwrapped plaintext signing key from D1");
	}
	const key = wrapKey ?? (await requireWrapKey(env));
	const rest = stored.slice(ENC_PREFIX.length);
	const dot = rest.indexOf(".");
	if (dot <= 0 || rest.indexOf(".", dot + 1) !== -1) {
		throw new KeyConfigError("malformed encrypted signing key");
	}
	let iv: Uint8Array;
	let cipher: Uint8Array;
	try {
		iv = base64UrlDecode(rest.slice(0, dot));
		cipher = base64UrlDecode(rest.slice(dot + 1));
	} catch {
		throw new KeyConfigError("malformed encrypted signing key encoding");
	}
	if (iv.length !== 12 || cipher.length < 16) {
		throw new KeyConfigError("malformed encrypted signing key envelope");
	}
	let plain: ArrayBuffer;
	try {
		plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, cipher);
	} catch {
		throw new KeyConfigError("failed to decrypt signing key envelope");
	}
	let parsed: JsonWebKey;
	try {
		parsed = JSON.parse(decoder.decode(plain)) as JsonWebKey;
	} catch {
		throw new KeyConfigError("malformed decrypted signing key payload");
	}
	if (parsed.kty !== "EC" || parsed.crv !== "P-256" || !parsed.x || !parsed.y || !parsed.d) {
		throw new KeyConfigError("invalid decrypted ES256 signing key JWK");
	}
	try {
		return await crypto.subtle.importKey(
			"jwk",
			parsed,
			{ name: "ECDSA", namedCurve: "P-256" },
			false,
			["sign"],
		);
	} catch {
		throw new KeyConfigError("invalid decrypted ES256 signing key material");
	}
}

async function generateAndStoreSigningKey(env: IdEnv, now: number): Promise<ActiveSigningKey> {
	// Fail closed BEFORE generating key material if encryption key is absent.
	await requireWrapKey(env);

	const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
		"sign",
		"verify",
	])) as CryptoKeyPair;

	const rawPub = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
	const rawPriv = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
	const kid = randomToken("lwk_", 12);

	const publicJwk: PublicJwk = {
		kty: "EC",
		crv: "P-256",
		x: rawPub.x!,
		y: rawPub.y!,
		use: "sig",
		alg: "ES256",
		kid,
	};

	const rotateMs = parsePositiveMs(env.SIGNING_KEY_ROTATE_MS, DEFAULT_ROTATE_MS);
	const graceMs = parsePositiveMs(env.SIGNING_KEY_VERIFY_GRACE_MS, DEFAULT_VERIFY_GRACE_MS);
	const sealedPrivate = await sealPrivateJwk(env, JSON.stringify(rawPriv));

	await env.DB.prepare(
		`INSERT INTO signing_keys
		   (kid, alg, public_jwk_json, private_jwk_json, status, created_at, rotate_after, expires_at)
		 VALUES (?, 'ES256', ?, ?, 'active', ?, ?, ?)`,
	)
		.bind(
			kid,
			JSON.stringify(publicJwk),
			sealedPrivate,
			now,
			now + rotateMs,
			now + rotateMs + graceMs,
		)
		.run();

	return { kid, privateKey: pair.privateKey, publicJwk };
}

async function assertAllSigningKeysSealed(env: IdEnv): Promise<void> {
	const rows = await env.DB.prepare(
		`SELECT kid, private_jwk_json FROM signing_keys
		 WHERE status IN ('active', 'verify_only')`,
	).all<{ kid: string; private_jwk_json: string }>();
	const list = rows.results ?? [];
	if (list.length === 0) return;
	const wrapKey = await requireWrapKey(env);
	for (const row of list) {
		await unsealPrivateJwk(env, row.private_jwk_json, wrapKey);
	}
}

/**
 * Returns the active ES256 signing key, rotating automatically past `rotate_after`.
 * Strictly requires `KEY_ENCRYPTION_KEY` and validates every non-retired signing key
 * envelope BEFORE checking `rotate_after` or performing any status transitions.
 */
export async function getActiveSigningKey(env: IdEnv, now = Date.now()): Promise<ActiveSigningKey> {
	await requireWrapKey(env);
	await assertAllSigningKeysSealed(env);

	const current = await env.DB.prepare(
		`SELECT kid, public_jwk_json, private_jwk_json, status, rotate_after, expires_at
		 FROM signing_keys
		 WHERE status = 'active'
		 ORDER BY created_at DESC
		 LIMIT 1`,
	).first<SigningKeyRow>();

	if (current && current.rotate_after > now) {
		const privateKey = await unsealPrivateJwk(env, current.private_jwk_json);
		const publicJwk = JSON.parse(current.public_jwk_json) as PublicJwk;
		return { kid: current.kid, privateKey, publicJwk };
	}

	if (current) {
		await env.DB.prepare(
			"UPDATE signing_keys SET status = 'verify_only' WHERE status = 'active' AND rotate_after <= ?",
		)
			.bind(now)
			.run();
	}
	await env.DB.prepare(
		"UPDATE signing_keys SET status = 'retired' WHERE status = 'verify_only' AND expires_at <= ?",
	)
		.bind(now)
		.run();

	return generateAndStoreSigningKey(env, now);
}

/**
 * Strictly read-only public JWKS query: never mutates or generates keys as a
 * side effect of an unauthenticated public GET request, and fails closed if any
 * non-retired signing key row fails AES-GCM envelope validation.
 */
export async function getPublicJwks(env: IdEnv, now = Date.now()): Promise<PublicJwk[]> {
	await assertAllSigningKeysSealed(env);

	const rows = await env.DB.prepare(
		`SELECT public_jwk_json
		 FROM signing_keys
		 WHERE status IN ('active', 'verify_only') AND expires_at > ?
		 ORDER BY created_at DESC`,
	)
		.bind(now)
		.all<{ public_jwk_json: string }>();

	return (rows.results ?? []).map((r) => {
		const jwk = JSON.parse(r.public_jwk_json) as PublicJwk;
		return {
			kty: "EC",
			crv: "P-256",
			x: jwk.x,
			y: jwk.y,
			use: "sig",
			alg: "ES256",
			kid: jwk.kid,
		};
	});
}
