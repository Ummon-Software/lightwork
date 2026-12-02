const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function bytesToHex(bytes: Uint8Array): string {
	let out = "";
	for (let i = 0; i < bytes.length; i++) {
		out += bytes[i]!.toString(16).padStart(2, "0");
	}
	return out;
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
	const bytes = typeof input === "string" ? encoder.encode(input) : input;
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return bytesToHex(new Uint8Array(digest));
}

export function base64UrlEncode(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i++) {
		binary += String.fromCharCode(bytes[i]!);
	}
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlEncodeJson(value: unknown): string {
	return base64UrlEncode(encoder.encode(JSON.stringify(value)));
}

export function base64UrlDecode(str: string): Uint8Array {
	const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
	const binary = atob(padded);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		out[i] = binary.charCodeAt(i);
	}
	return out;
}

export function randomToken(prefix = "", byteLen = 32): string {
	const bytes = new Uint8Array(byteLen);
	crypto.getRandomValues(bytes);
	return `${prefix}${base64UrlEncode(bytes)}`;
}

export async function pkceS256Challenge(verifier: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", encoder.encode(verifier));
	return base64UrlEncode(new Uint8Array(digest));
}

type SubtleWithTimingSafe = SubtleCrypto & {
	timingSafeEqual?: (a: ArrayBufferView, b: ArrayBufferView) => boolean;
};

export function constantTimeEqual(a: string, b: string): boolean {
	const ba = encoder.encode(a);
	const bb = encoder.encode(b);
	if (ba.length !== bb.length) return false;
	const subtle = crypto.subtle as SubtleWithTimingSafe;
	if (typeof subtle.timingSafeEqual === "function") {
		return subtle.timingSafeEqual(ba, bb);
	}
	let diff = 0;
	for (let i = 0; i < ba.length; i++) {
		diff |= ba[i]! ^ bb[i]!;
	}
	return diff === 0;
}

export async function signEs256Jwt(
	header: { alg: "ES256"; typ?: string; kid: string },
	claims: Record<string, unknown>,
	privateKey: CryptoKey,
): Promise<string> {
	const headerB64 = base64UrlEncodeJson(header);
	const payloadB64 = base64UrlEncodeJson(claims);
	const signingInput = `${headerB64}.${payloadB64}`;
	const sig = await crypto.subtle.sign(
		{ name: "ECDSA", hash: "SHA-256" },
		privateKey,
		encoder.encode(signingInput),
	);
	return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

export interface VerifiedUpstreamOidc {
	subject: string;
	email: string;
	emailVerified: boolean;
	name: string;
	picture: string | null;
	nonce: string;
	expiresAtMs: number;
}

interface JwkEntry extends JsonWebKey {
	kid?: string;
	alg?: string;
}

interface JwtHeader {
	alg: string;
	kid?: string;
}

interface JwtClaims {
	sub?: string;
	name?: string;
	picture?: string;
	email?: string;
	email_verified?: boolean | string;
	nonce?: string;
	iss?: string;
	aud?: string | string[];
	azp?: string;
	exp?: number;
}

const jwksCache = new Map<string, { fetchedAt: number; keys: JwkEntry[] }>();
const JWKS_CACHE_TTL_MS = 10 * 60 * 1000;

async function fetchJwks(url: string, forceRefresh = false): Promise<JwkEntry[]> {
	const now = Date.now();
	const cached = jwksCache.get(url);
	if (!forceRefresh && cached && now - cached.fetchedAt < JWKS_CACHE_TTL_MS) {
		return cached.keys;
	}
	const resp = await fetch(url);
	if (!resp.ok) {
		throw new Error(`jwks_http_${resp.status}`);
	}
	const body = (await resp.json()) as { keys?: JwkEntry[] };
	const keys = body.keys ?? [];
	jwksCache.set(url, { fetchedAt: now, keys });
	return keys;
}

function verifyAlgorithmParams(alg: string): {
	importAlg: Parameters<SubtleCrypto["importKey"]>[2];
	verifyAlg: Parameters<SubtleCrypto["verify"]>[0];
} {
	switch (alg) {
		case "RS256":
			return {
				importAlg: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
				verifyAlg: "RSASSA-PKCS1-v1_5",
			};
		case "ES256":
			return {
				importAlg: { name: "ECDSA", namedCurve: "P-256" },
				verifyAlg: { name: "ECDSA", hash: "SHA-256" },
			};
		default:
			throw new Error(`unsupported_alg_${alg}`);
	}
}

export async function verifyOidcJwks(
	idToken: string,
	allowedIssuers: string[],
	jwksUrl: string,
	expectedAudience: string,
	allowedAlgs: string[] = ["RS256", "ES256"],
): Promise<VerifiedUpstreamOidc> {
	const parts = idToken.split(".");
	if (parts.length !== 3) {
		throw new Error("malformed_jwt");
	}
	const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
	const header = JSON.parse(decoder.decode(base64UrlDecode(headerB64))) as JwtHeader;
	const claims = JSON.parse(decoder.decode(base64UrlDecode(payloadB64))) as JwtClaims;

	if (!header.alg || !allowedAlgs.includes(header.alg)) {
		throw new Error("disallowed_alg");
	}
	if (!header.kid) {
		throw new Error("missing_kid");
	}
	let keys = await fetchJwks(jwksUrl, false);
	let jwk = keys.find((k) => k.kid === header.kid);
	if (!jwk) {
		keys = await fetchJwks(jwksUrl, true);
		jwk = keys.find((k) => k.kid === header.kid);
	}
	if (!jwk) {
		throw new Error("unknown_kid");
	}
	if (jwk.alg && jwk.alg !== header.alg) {
		throw new Error("jwk_alg_mismatch");
	}

	const { importAlg, verifyAlg } = verifyAlgorithmParams(header.alg);
	const pubKey = await crypto.subtle.importKey("jwk", jwk, importAlg, false, ["verify"]);
	const ok = await crypto.subtle.verify(
		verifyAlg,
		pubKey,
		base64UrlDecode(sigB64),
		encoder.encode(`${headerB64}.${payloadB64}`),
	);
	if (!ok) {
		throw new Error("invalid_signature");
	}

	if (!claims.iss || !allowedIssuers.includes(claims.iss)) {
		throw new Error("invalid_issuer");
	}
	const audList = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : [];
	if (!audList.includes(expectedAudience)) {
		throw new Error("invalid_audience");
	}
	// OIDC Core §3.1.3.7: if multiple audiences, azp must equal expectedAudience.
	if (audList.length > 1 && claims.azp !== expectedAudience) {
		throw new Error("invalid_azp");
	}
	if (claims.azp && claims.azp !== expectedAudience) {
		throw new Error("invalid_azp");
	}
	const nowSec = Math.floor(Date.now() / 1000);
	if (typeof claims.exp !== "number" || claims.exp <= nowSec - 60) {
		throw new Error("token_expired");
	}
	if (!claims.sub) {
		throw new Error("missing_sub");
	}

	const emailVerified = claims.email_verified === true || claims.email_verified === "true";

	return {
		subject: claims.sub,
		email: claims.email?.trim() ?? "",
		emailVerified,
		name: claims.name?.trim() ?? "",
		picture: claims.picture?.trim() || null,
		nonce: claims.nonce ?? "",
		expiresAtMs: claims.exp * 1000,
	};
}

export async function importPkcs8P256PrivateKey(pem: string): Promise<CryptoKey> {
	const cleaned = pem
		.replace(/-----BEGIN PRIVATE KEY-----/g, "")
		.replace(/-----END PRIVATE KEY-----/g, "")
		.replace(/\s+/g, "");
	const binary = atob(cleaned);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return crypto.subtle.importKey("pkcs8", bytes, { name: "ECDSA", namedCurve: "P-256" }, false, [
		"sign",
	]);
}
