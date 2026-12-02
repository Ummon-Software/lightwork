import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import initSql from "../migrations/0001_init.sql?raw";
import worker from "../src/index.ts";
import { base64UrlDecode, pkceS256Challenge, randomToken } from "../src/crypto.ts";
import type { IdEnv } from "../src/env.ts";

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const decoder = new TextDecoder();
const encoder = new TextEncoder();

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

function devEnv(overrides: Partial<IdEnv> = {}): IdEnv {
	return {
		...(env as unknown as IdEnv),
		DEV_AUTH_ENABLED: "true",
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
	it("serves health, OIDC discovery, and ES256 JWKS", async () => {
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
		expect(disc.authorization_endpoint).toBe("https://id.lightwork.run/oauth/authorize");
		expect(disc.token_endpoint).toBe("https://id.lightwork.run/oauth/token");
		expect(disc.userinfo_endpoint).toBe("https://id.lightwork.run/oauth/userinfo");
		expect(disc.jwks_uri).toBe("https://id.lightwork.run/.well-known/jwks.json");
		expect(disc.id_token_signing_alg_values_supported).toEqual(["ES256"]);
		expect(disc.code_challenge_methods_supported).toEqual(["S256"]);

		const jwksResp = await SELF.fetch("https://id.lightwork.run/.well-known/jwks.json");
		expect(jwksResp.status).toBe(200);
		const jwks = (await jwksResp.json()) as {
			keys: Array<Record<string, unknown>>;
		};
		expect(jwks.keys.length).toBeGreaterThanOrEqual(1);
		expect(jwks.keys[0]).toMatchObject({
			kty: "EC",
			crv: "P-256",
			use: "sig",
			alg: "ES256",
		});
		expect(typeof jwks.keys[0]!.kid).toBe("string");
		expect("d" in jwks.keys[0]!).toBe(false);
	});

	it("returns 404 for /dev/authorize unless DEV_AUTH_ENABLED=true", async () => {
		const resp = await SELF.fetch("https://id.lightwork.run/dev/authorize", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ client_id: "guston" }),
		});
		expect(resp.status).toBe(404);
	});

	it("runs full OIDC PKCE authorize -> token -> ES256 verify -> single-aud -> userinfo flow", async () => {
		const testEnv = devEnv();
		const verifier = randomToken("v_", 40);
		const challenge = await pkceS256Challenge(verifier);
		const nonce = randomToken("n_", 16);
		const state = randomToken("s_", 16);
		const redirectUri = "http://127.0.0.1:43210/callback";

		const authResp = await worker.fetch(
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
					email: "artist@lightwork.run",
					email_verified: true,
					name: "Mina Artist",
					picture: "https://lightwork.run/avatar.png",
				}),
			}),
			testEnv,
		);
		expect(authResp.status).toBe(200);
		const authBody = (await authResp.json()) as {
			code: string;
			state: string;
			sub: string;
			redirect_uri: string;
		};
		expect(authBody.state).toBe(state);
		expect(authBody.sub).toMatch(UUID_V4_RE);
		expect(authBody.redirect_uri).toContain(`code=${authBody.code}`);

		const tokenResp = await worker.fetch(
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
		expect(tokenBody.token_type).toBe("Bearer");
		expect(tokenBody.scope).toBe("openid profile email");

		const jwksResp = await worker.fetch(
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
		expect(claims.name).toBe("Mina Artist");
		expect(claims.picture).toBe("https://lightwork.run/avatar.png");
		expect(typeof claims.iat).toBe("number");
		expect(typeof claims.exp).toBe("number");
		expect((claims.exp as number) > (claims.iat as number)).toBe(true);

		// Replaying the consumed authorization code must fail.
		const replayResp = await worker.fetch(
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
		expect(replayResp.status).toBe(400);

		// UserInfo returns matching OIDC claims.
		const userInfoResp = await worker.fetch(
			new Request("https://id.lightwork.run/oauth/userinfo", {
				headers: { authorization: `Bearer ${tokenBody.access_token}` },
			}),
			testEnv,
		);
		expect(userInfoResp.status).toBe(200);
		expect(await userInfoResp.json()).toEqual({
			sub: authBody.sub,
			email: "artist@lightwork.run",
			email_verified: true,
			name: "Mina Artist",
			picture: "https://lightwork.run/avatar.png",
		});
	});

	it("enforces single-audience client binding, PKCE S256, redirect allowlists, and email_verified", async () => {
		const testEnv = devEnv();
		const verifier = randomToken("v_", 40);
		const challenge = await pkceS256Challenge(verifier);

		// Reject non-allowlisted redirect_uri without redirecting.
		const badRedirect = await worker.fetch(
			new Request(
				`https://id.lightwork.run/oauth/authorize?response_type=code&client_id=guston&redirect_uri=${encodeURIComponent("https://evil.example/cb")}&state=s1&code_challenge=${challenge}&code_challenge_method=S256&scope=openid`,
			),
			testEnv,
		);
		expect(badRedirect.status).toBe(400);

		// Reject PKCE plain on /oauth/authorize (redirects error to allowlisted client).
		const plainPkce = await worker.fetch(
			new Request(
				`https://id.lightwork.run/oauth/authorize?response_type=code&client_id=guston&redirect_uri=${encodeURIComponent("guston://auth/callback")}&state=s2&code_challenge=${challenge}&code_challenge_method=plain&scope=openid`,
			),
			testEnv,
		);
		expect(plainPkce.status).toBe(302);
		expect(plainPkce.headers.get("location")).toContain("error=invalid_request");

		// Mint code for guston, attempt to redeem as morral -> rejected.
		const gustonCodeResp = await worker.fetch(
			new Request("https://id.lightwork.run/dev/authorize", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					client_id: "guston",
					redirect_uri: "guston://auth/callback",
					code_challenge: challenge,
					email: "unverified@lightwork.run",
					email_verified: false,
					subject: "unverified-subj-1",
				}),
			}),
			testEnv,
		);
		const { code } = (await gustonCodeResp.json()) as { code: string };

		const crossClientResp = await worker.fetch(
			new Request("https://id.lightwork.run/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "authorization_code",
					code,
					redirect_uri: "guston://auth/callback",
					client_id: "morral",
					code_verifier: verifier,
				}).toString(),
			}),
			testEnv,
		);
		expect(crossClientResp.status).toBe(400);

		// Unverified email stays strictly email_verified: false and never links to a different subject.
		const unverifiedAuth = await worker.fetch(
			new Request("https://id.lightwork.run/dev/authorize", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					client_id: "morral",
					redirect_uri: "morral://auth/callback",
					code_challenge: challenge,
					email: "artist@lightwork.run",
					email_verified: false,
					subject: "different-unverified-subj",
				}),
			}),
			testEnv,
		);
		const unverifiedBody = (await unverifiedAuth.json()) as {
			code: string;
			sub: string;
		};
		const unverifiedTok = await worker.fetch(
			new Request("https://id.lightwork.run/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "authorization_code",
					code: unverifiedBody.code,
					redirect_uri: "morral://auth/callback",
					client_id: "morral",
					code_verifier: verifier,
				}).toString(),
			}),
			testEnv,
		);
		const tokJson = (await unverifiedTok.json()) as { id_token: string };
		const jwks = (await (
			await worker.fetch(new Request("https://id.lightwork.run/.well-known/jwks.json"), testEnv)
		).json()) as {
			keys: Array<JsonWebKey & { kid: string; alg: string; use: string }>;
		};
		const { claims } = await verifyEs256IdToken(tokJson.id_token, jwks);
		expect(claims.aud).toBe("morral");
		expect(claims.email_verified).toBe(false);
	});

	it("rotates ES256 signing keys cleanly while preserving verification of prior keys", async () => {
		const testEnv = devEnv();
		const beforeJwks = (await (
			await worker.fetch(new Request("https://id.lightwork.run/.well-known/jwks.json"), testEnv)
		).json()) as { keys: Array<{ kid: string }> };
		const firstKid = beforeJwks.keys[0]!.kid;

		// Force active key past its rotate_after timestamp.
		await testEnv.DB.prepare("UPDATE signing_keys SET rotate_after = 1 WHERE kid = ?")
			.bind(firstKid)
			.run();

		const afterJwks = (await (
			await worker.fetch(new Request("https://id.lightwork.run/.well-known/jwks.json"), testEnv)
		).json()) as { keys: Array<{ kid: string }> };

		expect(afterJwks.keys.length).toBeGreaterThanOrEqual(2);
		const kids = afterJwks.keys.map((k) => k.kid);
		expect(kids).toContain(firstKid);
		expect(afterJwks.keys[0]!.kid).not.toBe(firstKid);
	});

	it("redirects to configured upstream GitHub OAuth with PKCE S256", async () => {
		const testEnv = devEnv({
			GITHUB_CLIENT_ID: "gh-client-123",
			GITHUB_CLIENT_SECRET: "gh-secret-456",
		});
		const challenge = await pkceS256Challenge(randomToken("v_", 40));

		const resp = await worker.fetch(
			new Request(
				`https://id.lightwork.run/oauth/authorize?response_type=code&client_id=dematrixed&redirect_uri=${encodeURIComponent("dematrixed://auth/callback")}&state=st123&code_challenge=${challenge}&code_challenge_method=S256&scope=openid+email&provider=github`,
			),
			testEnv,
		);
		expect(resp.status).toBe(302);
		const location = new URL(resp.headers.get("location")!);
		expect(location.origin).toBe("https://github.com");
		expect(location.searchParams.get("client_id")).toBe("gh-client-123");
		expect(location.searchParams.get("code_challenge_method")).toBe("S256");
		expect(location.searchParams.get("scope")).toBe("read:user user:email");
		expect(location.searchParams.get("redirect_uri")).toBe(
			"https://id.lightwork.run/oauth/callback/github",
		);
	});

	it("issues same canonical sub across apps with distinct single-string aud and rejects wrong PKCE verifier", async () => {
		const testEnv = devEnv();
		const v1 = randomToken("v1_", 40);
		const c1 = await pkceS256Challenge(v1);
		const v2 = randomToken("v2_", 40);
		const c2 = await pkceS256Challenge(v2);

		const a1 = await worker.fetch(
			new Request("https://id.lightwork.run/dev/authorize", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					client_id: "guston",
					redirect_uri: "guston://auth/callback",
					code_challenge: c1,
					email: "shared-user@lightwork.run",
					email_verified: true,
					subject: "shared-1",
				}),
			}),
			testEnv,
		);
		const b1 = (await a1.json()) as { code: string; sub: string };

		// Wrong verifier must be rejected and consume the code.
		const wrongVerifierResp = await worker.fetch(
			new Request("https://id.lightwork.run/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "authorization_code",
					code: b1.code,
					redirect_uri: "guston://auth/callback",
					client_id: "guston",
					code_verifier: v2,
				}).toString(),
			}),
			testEnv,
		);
		expect(wrongVerifierResp.status).toBe(400);

		const a2 = await worker.fetch(
			new Request("https://id.lightwork.run/dev/authorize", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					client_id: "dematrixed",
					redirect_uri: "dematrixed://auth/callback",
					code_challenge: c2,
					email: "shared-user@lightwork.run",
					email_verified: true,
					subject: "shared-1",
				}),
			}),
			testEnv,
		);
		const b2 = (await a2.json()) as { code: string; sub: string };
		expect(b2.sub).toBe(b1.sub);

		const t2 = await worker.fetch(
			new Request("https://id.lightwork.run/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "authorization_code",
					code: b2.code,
					redirect_uri: "dematrixed://auth/callback",
					client_id: "dematrixed",
					code_verifier: v2,
				}).toString(),
			}),
			testEnv,
		);
		const t2Body = (await t2.json()) as { id_token: string };
		const jwks = (await (
			await worker.fetch(new Request("https://id.lightwork.run/.well-known/jwks.json"), testEnv)
		).json()) as {
			keys: Array<JsonWebKey & { kid: string; alg: string; use: string }>;
		};
		const { claims } = await verifyEs256IdToken(t2Body.id_token, jwks);
		expect(claims.sub).toBe(b1.sub);
		expect(claims.aud).toBe("dematrixed");
	});
});
