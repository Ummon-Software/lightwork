import {
	constantTimeEqual,
	importPkcs8P256PrivateKey,
	signEs256Jwt,
	verifyOidcJwks,
} from "./crypto.ts";
import type { IdEnv } from "./env.ts";
import type { UpsertIdentityInput } from "./users.ts";

export type UpstreamProvider = "github" | "google" | "apple";

export function parseUpstreamProvider(raw: string | null): UpstreamProvider | null {
	if (raw === "github" || raw === "google" || raw === "apple") return raw;
	return null;
}

interface GitHubConfig {
	clientId: string;
	clientSecret: string;
	authorizeUrl: string;
	tokenUrl: string;
	apiBase: string;
}

interface GoogleConfig {
	clientId: string;
	clientSecret: string;
	authorizeUrl: string;
	tokenUrl: string;
	jwksUrl: string;
	issuers: string[];
}

interface AppleConfig {
	clientId: string;
	staticClientSecret?: string;
	teamId?: string;
	keyId?: string;
	privateKeyPem?: string;
	authorizeUrl: string;
	tokenUrl: string;
	jwksUrl: string;
	issuers: string[];
}

function getGitHubConfig(env: IdEnv): GitHubConfig | null {
	const clientId = env.GITHUB_CLIENT_ID?.trim();
	const clientSecret = env.GITHUB_CLIENT_SECRET?.trim();
	if (!clientId || !clientSecret) return null;
	return {
		clientId,
		clientSecret,
		authorizeUrl: env.GITHUB_AUTHORIZE_URL?.trim() || "https://github.com/login/oauth/authorize",
		tokenUrl: env.GITHUB_TOKEN_URL?.trim() || "https://github.com/login/oauth/access_token",
		apiBase: (env.GITHUB_API_BASE?.trim() || "https://api.github.com").replace(/\/+$/, ""),
	};
}

function getGoogleConfig(env: IdEnv): GoogleConfig | null {
	const clientId = env.GOOGLE_CLIENT_ID?.trim();
	const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
	if (!clientId || !clientSecret) return null;
	const customIssuer = env.GOOGLE_ISSUER?.trim();
	return {
		clientId,
		clientSecret,
		authorizeUrl:
			env.GOOGLE_AUTHORIZE_URL?.trim() || "https://accounts.google.com/o/oauth2/v2/auth",
		tokenUrl: env.GOOGLE_TOKEN_URL?.trim() || "https://oauth2.googleapis.com/token",
		jwksUrl: env.GOOGLE_JWKS_URL?.trim() || "https://www.googleapis.com/oauth2/v3/certs",
		issuers: customIssuer ? [customIssuer] : ["https://accounts.google.com", "accounts.google.com"],
	};
}

function getAppleConfig(env: IdEnv): AppleConfig | null {
	const clientId = env.APPLE_CLIENT_ID?.trim();
	if (!clientId) return null;
	const staticClientSecret = env.APPLE_CLIENT_SECRET?.trim() || undefined;
	const teamId = env.APPLE_TEAM_ID?.trim() || undefined;
	const keyId = env.APPLE_KEY_ID?.trim() || undefined;
	const privateKeyPem = env.APPLE_PRIVATE_KEY_PEM?.trim() || undefined;
	const hasDynamic = Boolean(teamId && keyId && privateKeyPem);
	if (!staticClientSecret && !hasDynamic) return null;
	const customIssuer = env.APPLE_ISSUER?.trim();
	return {
		clientId,
		staticClientSecret,
		teamId,
		keyId,
		privateKeyPem,
		authorizeUrl: env.APPLE_AUTHORIZE_URL?.trim() || "https://appleid.apple.com/auth/authorize",
		tokenUrl: env.APPLE_TOKEN_URL?.trim() || "https://appleid.apple.com/auth/token",
		jwksUrl: env.APPLE_JWKS_URL?.trim() || "https://appleid.apple.com/auth/keys",
		issuers: customIssuer ? [customIssuer] : ["https://appleid.apple.com"],
	};
}

export function listConfiguredProviders(env: IdEnv): UpstreamProvider[] {
	const out: UpstreamProvider[] = [];
	if (getGitHubConfig(env)) out.push("github");
	if (getGoogleConfig(env)) out.push("google");
	if (getAppleConfig(env)) out.push("apple");
	return out;
}

export function isProviderConfigured(env: IdEnv, provider: UpstreamProvider): boolean {
	if (provider === "github") return getGitHubConfig(env) !== null;
	if (provider === "google") return getGoogleConfig(env) !== null;
	return getAppleConfig(env) !== null;
}

export function buildUpstreamAuthorizeUrl(
	env: IdEnv,
	provider: UpstreamProvider,
	callbackUrl: string,
	upstreamState: string,
	upstreamCodeChallenge: string,
	upstreamNonce: string,
): string | null {
	if (provider === "github") {
		const cfg = getGitHubConfig(env);
		if (!cfg) return null;
		const dest = new URL(cfg.authorizeUrl);
		dest.searchParams.set("client_id", cfg.clientId);
		dest.searchParams.set("redirect_uri", callbackUrl);
		dest.searchParams.set("scope", "read:user user:email");
		dest.searchParams.set("state", upstreamState);
		dest.searchParams.set("code_challenge", upstreamCodeChallenge);
		dest.searchParams.set("code_challenge_method", "S256");
		return dest.toString();
	}

	if (provider === "google") {
		const cfg = getGoogleConfig(env);
		if (!cfg) return null;
		const dest = new URL(cfg.authorizeUrl);
		dest.searchParams.set("client_id", cfg.clientId);
		dest.searchParams.set("redirect_uri", callbackUrl);
		dest.searchParams.set("response_type", "code");
		dest.searchParams.set("scope", "openid email profile");
		dest.searchParams.set("state", upstreamState);
		dest.searchParams.set("nonce", upstreamNonce);
		dest.searchParams.set("code_challenge", upstreamCodeChallenge);
		dest.searchParams.set("code_challenge_method", "S256");
		dest.searchParams.set("prompt", "select_account");
		return dest.toString();
	}

	const cfg = getAppleConfig(env);
	if (!cfg) return null;
	const dest = new URL(cfg.authorizeUrl);
	dest.searchParams.set("client_id", cfg.clientId);
	dest.searchParams.set("redirect_uri", callbackUrl);
	dest.searchParams.set("response_type", "code");
	dest.searchParams.set("response_mode", "form_post");
	dest.searchParams.set("scope", "name email");
	dest.searchParams.set("state", upstreamState);
	dest.searchParams.set("nonce", upstreamNonce);
	return dest.toString();
}

interface GitHubEmailEntry {
	email?: string;
	primary?: boolean;
	verified?: boolean;
}

async function exchangeGitHub(
	cfg: GitHubConfig,
	code: string,
	callbackUrl: string,
	codeVerifier: string,
): Promise<UpsertIdentityInput> {
	const form = new URLSearchParams({
		client_id: cfg.clientId,
		client_secret: cfg.clientSecret,
		code,
		redirect_uri: callbackUrl,
		code_verifier: codeVerifier,
	});
	const tokenResp = await fetch(cfg.tokenUrl, {
		method: "POST",
		headers: {
			accept: "application/json",
			"content-type": "application/x-www-form-urlencoded",
			"user-agent": "lightwork-id/0.1",
		},
		body: form.toString(),
	});
	if (!tokenResp.ok) {
		throw new Error(`github_token_http_${tokenResp.status}`);
	}
	const tokenBody = (await tokenResp.json()) as {
		access_token?: string;
		error?: string;
	};
	const accessToken = tokenBody.access_token?.trim();
	if (!accessToken) {
		throw new Error(tokenBody.error || "github_missing_access_token");
	}

	const ghHeaders = {
		authorization: `Bearer ${accessToken}`,
		accept: "application/vnd.github+json",
		"user-agent": "lightwork-id/0.1",
	};
	const [userResp, emailsResp] = await Promise.all([
		fetch(`${cfg.apiBase}/user`, { headers: ghHeaders }),
		fetch(`${cfg.apiBase}/user/emails`, { headers: ghHeaders }),
	]);
	if (!userResp.ok) throw new Error(`github_user_http_${userResp.status}`);

	const ghUser = (await userResp.json()) as {
		id: number;
		login: string;
		name?: string | null;
		avatar_url?: string | null;
		email?: string | null;
	};

	let ghEmails: GitHubEmailEntry[] = [];
	if (emailsResp.ok) {
		const raw = (await emailsResp.json().catch(() => null)) as unknown;
		if (Array.isArray(raw)) {
			ghEmails = raw as GitHubEmailEntry[];
		}
	}

	const primaryVerified = ghEmails.find(
		(e) => e.primary === true && e.verified === true && Boolean(e.email?.trim()),
	);
	const anyVerified =
		primaryVerified ?? ghEmails.find((e) => e.verified === true && Boolean(e.email?.trim()));

	const email =
		anyVerified?.email?.trim() ??
		ghEmails.find((e) => e.primary && e.email?.trim())?.email?.trim() ??
		ghUser.email?.trim() ??
		null;

	return {
		provider: "github",
		subject: String(ghUser.id),
		email,
		emailVerified: anyVerified !== undefined,
		name: ghUser.name?.trim() || ghUser.login || "GitHub User",
		picture: ghUser.avatar_url?.trim() || null,
	};
}

async function exchangeGoogle(
	cfg: GoogleConfig,
	code: string,
	callbackUrl: string,
	codeVerifier: string,
	expectedNonce: string,
): Promise<UpsertIdentityInput> {
	const form = new URLSearchParams({
		grant_type: "authorization_code",
		code,
		redirect_uri: callbackUrl,
		client_id: cfg.clientId,
		client_secret: cfg.clientSecret,
		code_verifier: codeVerifier,
	});
	const tokenResp = await fetch(cfg.tokenUrl, {
		method: "POST",
		headers: {
			accept: "application/json",
			"content-type": "application/x-www-form-urlencoded",
		},
		body: form.toString(),
	});
	if (!tokenResp.ok) {
		throw new Error(`google_token_http_${tokenResp.status}`);
	}
	const tokenBody = (await tokenResp.json()) as {
		id_token?: string;
		error?: string;
	};
	if (!tokenBody.id_token) {
		throw new Error(tokenBody.error || "google_missing_id_token");
	}
	const verified = await verifyOidcJwks(tokenBody.id_token, cfg.issuers, cfg.jwksUrl, cfg.clientId);
	if (!expectedNonce || !verified.nonce || !constantTimeEqual(expectedNonce, verified.nonce)) {
		throw new Error("google_nonce_mismatch");
	}

	return {
		provider: "google",
		subject: verified.subject,
		email: verified.email || null,
		emailVerified: Boolean(verified.email && verified.emailVerified),
		name: verified.name || verified.email.split("@")[0] || "Google User",
		picture: verified.picture,
	};
}

async function resolveAppleClientSecret(cfg: AppleConfig): Promise<string> {
	if (cfg.staticClientSecret) return cfg.staticClientSecret;
	const nowSec = Math.floor(Date.now() / 1000);
	const key = await importPkcs8P256PrivateKey(cfg.privateKeyPem!);
	return signEs256Jwt(
		{ alg: "ES256", kid: cfg.keyId! },
		{
			iss: cfg.teamId!,
			iat: nowSec,
			exp: nowSec + 300,
			aud: "https://appleid.apple.com",
			sub: cfg.clientId,
		},
		key,
	);
}

function extractAppleDisplayName(userJson: string | null): string {
	if (!userJson) return "";
	try {
		const parsed = JSON.parse(userJson) as {
			name?: { firstName?: string; lastName?: string };
		};
		const parts = [
			parsed.name?.firstName?.trim() ?? "",
			parsed.name?.lastName?.trim() ?? "",
		].filter(Boolean);
		return parts.join(" ");
	} catch {
		return "";
	}
}

async function exchangeApple(
	cfg: AppleConfig,
	code: string,
	callbackUrl: string,
	expectedNonce: string,
	appleUserJson: string | null,
): Promise<UpsertIdentityInput> {
	const clientSecret = await resolveAppleClientSecret(cfg);
	const form = new URLSearchParams({
		grant_type: "authorization_code",
		code,
		redirect_uri: callbackUrl,
		client_id: cfg.clientId,
		client_secret: clientSecret,
	});
	const tokenResp = await fetch(cfg.tokenUrl, {
		method: "POST",
		headers: {
			accept: "application/json",
			"content-type": "application/x-www-form-urlencoded",
		},
		body: form.toString(),
	});
	if (!tokenResp.ok) {
		throw new Error(`apple_token_http_${tokenResp.status}`);
	}
	const tokenBody = (await tokenResp.json()) as {
		id_token?: string;
		error?: string;
	};
	if (!tokenBody.id_token) {
		throw new Error(tokenBody.error || "apple_missing_id_token");
	}
	const verified = await verifyOidcJwks(tokenBody.id_token, cfg.issuers, cfg.jwksUrl, cfg.clientId);
	if (!expectedNonce || !verified.nonce || !constantTimeEqual(expectedNonce, verified.nonce)) {
		throw new Error("apple_nonce_mismatch");
	}

	const appleName = extractAppleDisplayName(appleUserJson);
	return {
		provider: "apple",
		subject: verified.subject,
		email: verified.email || null,
		emailVerified: Boolean(verified.email && verified.emailVerified),
		name:
			appleName ||
			verified.name ||
			(verified.email ? (verified.email.split("@")[0] ?? "Apple User") : "Apple User"),
		picture: null,
	};
}

export async function exchangeUpstreamCallback(
	env: IdEnv,
	provider: UpstreamProvider,
	code: string,
	callbackUrl: string,
	codeVerifier: string,
	expectedNonce: string,
	appleUserJson: string | null,
): Promise<UpsertIdentityInput> {
	if (provider === "github") {
		const cfg = getGitHubConfig(env);
		if (!cfg) throw new Error("provider_not_configured");
		return exchangeGitHub(cfg, code, callbackUrl, codeVerifier);
	}
	if (provider === "google") {
		const cfg = getGoogleConfig(env);
		if (!cfg) throw new Error("provider_not_configured");
		return exchangeGoogle(cfg, code, callbackUrl, codeVerifier, expectedNonce);
	}
	const cfg = getAppleConfig(env);
	if (!cfg) throw new Error("provider_not_configured");
	return exchangeApple(cfg, code, callbackUrl, expectedNonce, appleUserJson);
}
