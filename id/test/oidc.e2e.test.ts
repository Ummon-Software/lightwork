import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import initSql from "../migrations/0001_init.sql?raw";
import {
	base64UrlDecode,
	base64UrlEncode,
	pkceS256Challenge,
	randomToken,
	sha256Hex,
} from "../src/crypto.ts";
import type { IdEnv } from "../src/env.ts";
import productionWorker from "../src/index.ts";
import { getActiveSigningKey } from "../src/keys.ts";
import { findOrCreateLightworkUser } from "../src/users.ts";
import devWorker from "./dev-worker.ts";

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const decoder = new TextDecoder();
const encoder = new TextEncoder();

// Test-only 32-byte AES-256-GCM wrapping key.
const TEST_WRAP_KEY = base64UrlEncode(new Uint8Array(32).map((_, idx) => (idx * 7 + 13) & 0xff));

async function applySchema(db: D1Database): Promise<void> {
	const cleaned = initSql
		.split("\n")
		.filter((line) => !line.trim().startsWith("--"))
		.join("\n");
	const statements = cleaned
		.split(";")
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
	for (const stmt of statements) {
		await db.prepare(stmt).run();
	}
}

function testEnvWithKey(overrides: Partial<IdEnv> = {}): IdEnv {
	return {
		...(env as unknown as IdEnv),
		KEY_ENCRYPTION_KEY: TEST_WRAP_KEY,
		...overrides,
	};
}

async function verifyEs256IdToken(
	idToken: string,
	jwks: { keys: Array<JsonWebKey & { kid: string; alg: string; use: string }> },
): Promise<{
	header: { alg: string; typ?: string; kid: string };
	claims: Record<string, unknown>;
	sigLength: number;
}> {
	const parts = idToken.split(".");
	expect(parts.length).toBe(3);
	const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
	const header = JSON.parse(decoder.decode(base64UrlDecode(headerB64))) as {
		alg: string;
		typ?: string;
		kid: string;
	};
	const claims = JSON.parse(decoder.decode(base64UrlDecode(payloadB64))) as Record<string, unknown>;
	const sig = base64UrlDecode(sigB64);

	expect(header.alg).toBe("ES256");
	const jwk = jwks.keys.find((k) => k.kid === header.kid);
	expect(jwk).toBeDefined();
	expect("d" in jwk!).toBe(false);

	const pubKey = await crypto.subtle.importKey(
		"jwk",
		jwk!,
		{ name: "ECDSA", namedCurve: "P-256" },
		false,
		["verify"],
	);
	const valid = await crypto.subtle.verify(
		{ name: "ECDSA", hash: "SHA-256" },
		pubKey,
		sig,
		encoder.encode(`${headerB64}.${payloadB64}`),
	);
	expect(valid).toBe(true);
	return { header, claims, sigLength: sig.byteLength };
}

beforeAll(async () => {
	await applySchema((env as unknown as IdEnv).DB);
});

describe("id.lightwork.run OIDC Provider", () => {
	it("excludes /dev/authorize from production and keeps JWKS strictly read-only", async () => {
		// Production worker has no /dev/authorize route unconditionally.
		const devResp = await SELF.fetch("https://id.lightwork.run/dev/authorize", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ client_id: "guston" }),
		});
		expect(devResp.status).toBe(404);

		// Unauthenticated GET /.well-known/jwks.json never generates keys on an empty table.
		const emptyJwksResp = await SELF.fetch("https://id.lightwork.run/.well-known/jwks.json");
		expect(emptyJwksResp.status).toBe(200);
		expect(await emptyJwksResp.json()).toEqual({ keys: [] });

		const keyCount = await (env as unknown as IdEnv).DB.prepare(
			"SELECT COUNT(*) AS c FROM signing_keys",
		).first<{ c: number }>();
		expect(keyCount?.c).toBe(0);
	});

	it("fails closed when KEY_ENCRYPTION_KEY is missing or plaintext key row exists in D1", async () => {
		const envNoKey: IdEnv = {
			...(env as unknown as IdEnv),
			KEY_ENCRYPTION_KEY: undefined,
		};
		const verifier = randomToken("v_", 40);
		const challenge = await pkceS256Challenge(verifier);
		const authResp = await devWorker.fetch(
			new Request("https://id.lightwork.run/dev/authorize", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					client_id: "guston",
					redirect_uri: "guston://auth/callback",
					code_challenge: challenge,
					subject: "nokey-user",
				}),
			}),
			envNoKey,
		);
		const { code } = (await authResp.json()) as { code: string };

		// Token exchange must fail closed (500) without KEY_ENCRYPTION_KEY.
		const tokNoKey = await productionWorker.fetch(
			new Request("https://id.lightwork.run/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "authorization_code",
					code,
					redirect_uri: "guston://auth/callback",
					client_id: "guston",
					code_verifier: verifier,
				}).toString(),
			}),
			envNoKey,
		);
		expect(tokNoKey.status).toBe(500);

		// Plaintext key rows in D1 (including a row already due for rotation) must fail
		// closed immediately without being moved to verify_only or served in JWKS.
		const testEnv = testEnvWithKey();
		const now = Date.now();
		await testEnv.DB.prepare(
			`INSERT INTO signing_keys
			   (kid, alg, public_jwk_json, private_jwk_json, status, created_at, rotate_after, expires_at)
			 VALUES ('bad-plain', 'ES256', '{"kty":"EC","crv":"P-256","x":"a","y":"b","kid":"bad-plain"}', '{"kty":"EC","d":"plaintext"}', 'active', ?, 1, ?)`,
		)
			.bind(now, now + 120_000)
			.run();

		await expect(getActiveSigningKey(testEnv, now)).rejects.toThrow(/plaintext/i);
		const plainRowAfter = await testEnv.DB.prepare(
			"SELECT status FROM signing_keys WHERE kid = 'bad-plain'",
		).first<{ status: string }>();
		expect(plainRowAfter?.status).toBe("active");

		const jwksWithPlain = await productionWorker.fetch(
			new Request("https://id.lightwork.run/.well-known/jwks.json"),
			testEnv,
		);
		expect(jwksWithPlain.status).toBe(500);

		await testEnv.DB.prepare("DELETE FROM signing_keys WHERE kid = 'bad-plain'").run();
	});

	it("serves health, OIDC discovery, and full PKCE S256 -> ES256 -> userinfo flow", async () => {
		const testEnv = testEnvWithKey();

		const healthResp = await SELF.fetch("https://id.lightwork.run/health");
		expect(healthResp.status).toBe(200);
		expect(await healthResp.json()).toEqual({
			ok: true,
			service: "lightwork-id",
			issuer: "https://id.lightwork.run",
		});

		const discResp = await SELF.fetch("https://id.lightwork.run/.well-known/openid-configuration");
		expect(discResp.status).toBe(200);
		const disc = (await discResp.json()) as Record<string, unknown>;
		expect(disc.issuer).toBe("https://id.lightwork.run");
		expect(disc.id_token_signing_alg_values_supported).toEqual(["ES256"]);
		expect(disc.code_challenge_methods_supported).toEqual(["S256"]);
		expect(disc.token_endpoint_auth_methods_supported).toEqual([
			"none",
			"client_secret_basic",
			"client_secret_post",
		]);

		const verifier = randomToken("v_", 40);
		const challenge = await pkceS256Challenge(verifier);
		const nonce = "  opaque-nonce-with-spaces  ";
		const state = " opaque-state ";
		const redirectUri = "http://127.0.0.1:43210/callback";

		const authResp = await devWorker.fetch(
			new Request("https://id.lightwork.run/dev/authorize", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					client_id: "guston",
					redirect_uri: redirectUri,
					code_challenge: challenge,
					code_challenge_method: "S256",
					state,
					nonce,
					scope: "openid profile email",
					provider: "github",
					email: "artist@lightwork.run",
					email_verified: true,
					name: "Mina Artist",
					picture: "https://lightwork.run/avatar.png",
					subject: "gh-1001",
				}),
			}),
			testEnv,
		);
		expect(authResp.status).toBe(200);
		const authBody = (await authResp.json()) as {
			code: string;
			state: string;
			sub: string;
		};
		expect(authBody.state).toBe(state);
		expect(authBody.sub).toMatch(UUID_V4_RE);

		const tokenResp = await productionWorker.fetch(
			new Request("https://id.lightwork.run/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "authorization_code",
					code: authBody.code,
					redirect_uri: redirectUri,
					client_id: "guston",
					code_verifier: verifier,
				}).toString(),
			}),
			testEnv,
		);
		expect(tokenResp.status).toBe(200);
		const tokenBody = (await tokenResp.json()) as {
			access_token: string;
			token_type: string;
			expires_in: number;
			scope: string;
			id_token: string;
		};

		// Confirm private key persisted in D1 is encrypted, never plaintext.
		const storedKey = await testEnv.DB.prepare(
			"SELECT private_jwk_json FROM signing_keys WHERE status = 'active' LIMIT 1",
		).first<{ private_jwk_json: string }>();
		expect(storedKey?.private_jwk_json.startsWith("enc:v1:")).toBe(true);
		expect(storedKey?.private_jwk_json).not.toContain('"kty"');

		const jwksResp = await productionWorker.fetch(
			new Request("https://id.lightwork.run/.well-known/jwks.json"),
			testEnv,
		);
		const jwks = (await jwksResp.json()) as {
			keys: Array<JsonWebKey & { kid: string; alg: string; use: string }>;
		};
		const { claims, sigLength } = await verifyEs256IdToken(tokenBody.id_token, jwks);
		expect(sigLength).toBe(64);
		expect(claims.iss).toBe("https://id.lightwork.run");
		expect(claims.sub).toBe(authBody.sub);
		expect(typeof claims.aud).toBe("string");
		expect(claims.aud).toBe("guston");
		expect(claims.nonce).toBe(nonce);
		expect(claims.email).toBe("artist@lightwork.run");
		expect(claims.email_verified).toBe(true);

		// GET /oauth/userinfo
		const userInfoGet = await productionWorker.fetch(
			new Request("https://id.lightwork.run/oauth/userinfo", {
				headers: { authorization: `Bearer ${tokenBody.access_token}` },
			}),
			testEnv,
		);
		expect(userInfoGet.status).toBe(200);
		expect(await userInfoGet.json()).toEqual({
			sub: authBody.sub,
			email: "artist@lightwork.run",
			email_verified: true,
			name: "Mina Artist",
			picture: "https://lightwork.run/avatar.png",
		});

		// POST /oauth/userinfo with form-encoded access_token (OIDC Core §5.3.1)
		const userInfoPost = await productionWorker.fetch(
			new Request("https://id.lightwork.run/oauth/userinfo", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					access_token: tokenBody.access_token,
				}).toString(),
			}),
			testEnv,
		);
		expect(userInfoPost.status).toBe(200);
		expect((await userInfoPost.json()) as Record<string, unknown>).toMatchObject({
			sub: authBody.sub,
		});
	});

	it("never auto-merges across upstream providers by email and clears stale email_verified", async () => {
		const testEnv = testEnvWithKey();

		const ghUser = await findOrCreateLightworkUser(testEnv, {
			provider: "github",
			subject: "gh-unique-1",
			email: "same@example.com",
			emailVerified: true,
			name: "GitHub User",
			picture: null,
		});
		const googleUser = await findOrCreateLightworkUser(testEnv, {
			provider: "google",
			subject: "google-unique-1",
			email: "same@example.com",
			emailVerified: true,
			name: "Google User",
			picture: null,
		});
		expect(googleUser.id).not.toBe(ghUser.id);

		// When the same provider stops asserting email_verified, never retain stale true.
		const downgraded = await findOrCreateLightworkUser(testEnv, {
			provider: "github",
			subject: "gh-unique-1",
			email: "same@example.com",
			emailVerified: false,
			name: "GitHub User",
			picture: null,
		});
		expect(downgraded.id).toBe(ghUser.id);
		expect(downgraded.emailVerified).toBe(false);

		// Concurrent first-time sign-ins converge on one canonical sub with no orphan user rows.
		const [c1, c2] = await Promise.all([
			findOrCreateLightworkUser(testEnv, {
				provider: "apple",
				subject: "apple-race-1",
				email: "race@example.com",
				emailVerified: true,
				name: "Race User",
				picture: null,
			}),
			findOrCreateLightworkUser(testEnv, {
				provider: "apple",
				subject: "apple-race-1",
				email: "race@example.com",
				emailVerified: true,
				name: "Race User",
				picture: null,
			}),
		]);
		expect(c1.id).toBe(c2.id);
		const raceCount = await testEnv.DB.prepare(
			"SELECT COUNT(*) AS c FROM users WHERE email = 'race@example.com'",
		).first<{ c: number }>();
		expect(raceCount?.c).toBe(1);
	});

	it("validates bindings before consuming auth_codes and guards concurrent double-redemption", async () => {
		const testEnv = testEnvWithKey();
		const verifier = randomToken("v_", 40);
		const wrongVerifier = randomToken("w_", 40);
		const challenge = await pkceS256Challenge(verifier);

		const a1 = await devWorker.fetch(
			new Request("https://id.lightwork.run/dev/authorize", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					client_id: "morral",
					redirect_uri: "morral://auth/callback",
					code_challenge: challenge,
					subject: "retry-user",
				}),
			}),
			testEnv,
		);
		const { code: code1 } = (await a1.json()) as { code: string };

		// Bad verifier must fail WITHOUT burning the code.
		const badTry = await productionWorker.fetch(
			new Request("https://id.lightwork.run/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "authorization_code",
					code: code1,
					redirect_uri: "morral://auth/callback",
					client_id: "morral",
					code_verifier: wrongVerifier,
				}).toString(),
			}),
			testEnv,
		);
		expect(badTry.status).toBe(400);

		// Wrong client_id also must fail WITHOUT burning the code.
		const wrongClientTry = await productionWorker.fetch(
			new Request("https://id.lightwork.run/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "authorization_code",
					code: code1,
					redirect_uri: "morral://auth/callback",
					client_id: "guston",
					code_verifier: verifier,
				}).toString(),
			}),
			testEnv,
		);
		expect(wrongClientTry.status).toBe(400);

		// Subsequent valid retry succeeds.
		const goodTry = await productionWorker.fetch(
			new Request("https://id.lightwork.run/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "authorization_code",
					code: code1,
					redirect_uri: "morral://auth/callback",
					client_id: "morral",
					code_verifier: verifier,
				}).toString(),
			}),
			testEnv,
		);
		expect(goodTry.status).toBe(200);

		// Concurrent double-redemption: strictly 1 succeeds and 1 fails.
		const a2 = await devWorker.fetch(
			new Request("https://id.lightwork.run/dev/authorize", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					client_id: "dematrixed",
					redirect_uri: "http://[::1]:54321/callback",
					code_challenge: challenge,
					subject: "concurrent-user",
				}),
			}),
			testEnv,
		);
		const { code: code2 } = (await a2.json()) as { code: string };
		const redeem = () =>
			productionWorker.fetch(
				new Request("https://id.lightwork.run/oauth/token", {
					method: "POST",
					headers: { "content-type": "application/x-www-form-urlencoded" },
					body: new URLSearchParams({
						grant_type: "authorization_code",
						code: code2,
						redirect_uri: "http://[::1]:54321/callback",
						client_id: "dematrixed",
						code_verifier: verifier,
					}).toString(),
				}),
				testEnv,
			);
		const [r1, r2] = await Promise.all([redeem(), redeem()]);
		expect([r1.status, r2.status].sort((a, b) => a - b)).toEqual([200, 400]);
	});

	it("enforces RFC 8252 loopback exact-path rules and separates public vs confidential clients", async () => {
		const testEnv = testEnvWithKey({
			GITHUB_CLIENT_ID: "gh-client-123",
			GITHUB_CLIENT_SECRET: "gh-secret-456",
		});
		const verifier = randomToken("v_", 40);
		const challenge = await pkceS256Challenge(verifier);

		// Rejected loopback variants for public native client `guston`:
		const badRedirects = [
			"http://127.0.0.1:43210/other",
			"http://127.0.0.1:43210/callback?x=1",
			"http://localhost:43210/callback",
			"http://127.0.0.1/callback",
			"https://api.guston.studio/v1/auth/lightwork/callback",
			"https://evil.example/cb",
		];
		for (const uri of badRedirects) {
			const resp = await productionWorker.fetch(
				new Request(
					`https://id.lightwork.run/oauth/authorize?response_type=code&client_id=guston&redirect_uri=${encodeURIComponent(uri)}&state=st1&code_challenge=${challenge}&code_challenge_method=S256&scope=openid`,
				),
				testEnv,
			);
			expect(resp.status).toBe(400);
		}

		// POST /oauth/authorize works with exact registered loopback path and preserves state.
		const postAuth = await productionWorker.fetch(
			new Request("https://id.lightwork.run/oauth/authorize", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					response_type: "code",
					client_id: "guston",
					redirect_uri: "http://127.0.0.1:51111/callback",
					state: "opaque-state-post",
					code_challenge: challenge,
					code_challenge_method: "S256",
					scope: "openid email",
					provider: "github",
				}).toString(),
			}),
			testEnv,
		);
		expect(postAuth.status).toBe(302);
		expect(new URL(postAuth.headers.get("location")!).origin).toBe("https://github.com");

		// Non-43-char code_challenge rejected.
		const badChallenge = await productionWorker.fetch(
			new Request(
				`https://id.lightwork.run/oauth/authorize?response_type=code&client_id=guston&redirect_uri=${encodeURIComponent("guston://auth/callback")}&state=s2&code_challenge=${"a".repeat(50)}&code_challenge_method=S256&scope=openid`,
			),
			testEnv,
		);
		expect(badChallenge.status).toBe(302);
		expect(badChallenge.headers.get("location")).toContain("error=invalid_request");

		// Confidential client `guston-api` rejects loopback and requires provisioned secret.
		const apiLoopback = await productionWorker.fetch(
			new Request(
				`https://id.lightwork.run/oauth/authorize?response_type=code&client_id=guston-api&redirect_uri=${encodeURIComponent("http://127.0.0.1:43210/callback")}&state=s3&code_challenge=${challenge}&code_challenge_method=S256&scope=openid`,
			),
			testEnv,
		);
		expect(apiLoopback.status).toBe(400);

		const apiAuth = await devWorker.fetch(
			new Request("https://id.lightwork.run/dev/authorize", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					client_id: "guston-api",
					redirect_uri: "https://api.guston.studio/v1/auth/lightwork/callback",
					code_challenge: challenge,
					subject: "api-user",
				}),
			}),
			testEnv,
		);
		const { code: apiCode } = (await apiAuth.json()) as { code: string };

		// Unprovisioned confidential client fails closed (401).
		const unprovisioned = await productionWorker.fetch(
			new Request("https://id.lightwork.run/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "authorization_code",
					code: apiCode,
					redirect_uri: "https://api.guston.studio/v1/auth/lightwork/callback",
					client_id: "guston-api",
					code_verifier: verifier,
				}).toString(),
			}),
			testEnv,
		);
		expect(unprovisioned.status).toBe(401);

		// Provision secret hash and exchange using client_secret_basic.
		const secret = "guston-api-secret-xyz";
		const secretHash = await sha256Hex(secret);
		await testEnv.DB.prepare(
			"UPDATE oauth_clients SET client_secret_hash = ? WHERE client_id = 'guston-api'",
		)
			.bind(secretHash)
			.run();

		const provisioned = await productionWorker.fetch(
			new Request("https://id.lightwork.run/oauth/token", {
				method: "POST",
				headers: {
					"content-type": "application/x-www-form-urlencoded",
					authorization: `Basic ${btoa(`guston-api:${secret}`)}`,
				},
				body: new URLSearchParams({
					grant_type: "authorization_code",
					code: apiCode,
					redirect_uri: "https://api.guston.studio/v1/auth/lightwork/callback",
					code_verifier: verifier,
				}).toString(),
			}),
			testEnv,
		);
		expect(provisioned.status).toBe(200);
	});

	it("rotates ES256 signing keys cleanly while preserving prior verification keys", async () => {
		const testEnv = testEnvWithKey();
		const first = await getActiveSigningKey(testEnv);

		await testEnv.DB.prepare("UPDATE signing_keys SET rotate_after = 1 WHERE kid = ?")
			.bind(first.kid)
			.run();

		const second = await getActiveSigningKey(testEnv);
		expect(second.kid).not.toBe(first.kid);

		const jwksResp = await productionWorker.fetch(
			new Request("https://id.lightwork.run/.well-known/jwks.json"),
			testEnv,
		);
		const jwks = (await jwksResp.json()) as { keys: Array<{ kid: string }> };
		const kids = jwks.keys.map((k) => k.kid);
		expect(kids).toContain(first.kid);
		expect(kids).toContain(second.kid);
	});

	it("rejects a corrupted enc:v1 envelope before rotation and refuses to publish JWKS", async () => {
		const testEnv = testEnvWithKey();
		const first = await getActiveSigningKey(testEnv);

		await testEnv.DB.prepare(
			"UPDATE signing_keys SET private_jwk_json = 'enc:v1:not-valid-base64.garbage', rotate_after = 1 WHERE kid = ?",
		)
			.bind(first.kid)
			.run();

		await expect(getActiveSigningKey(testEnv)).rejects.toThrow();

		const row = await testEnv.DB.prepare("SELECT status FROM signing_keys WHERE kid = ?")
			.bind(first.kid)
			.first<{ status: string }>();
		expect(row?.status).toBe("active");

		const jwksResp = await productionWorker.fetch(
			new Request("https://id.lightwork.run/.well-known/jwks.json"),
			testEnv,
		);
		expect(jwksResp.status).toBe(500);
	});
});
