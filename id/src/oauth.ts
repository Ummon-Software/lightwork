import {
	findOAuthClient,
	isRedirectUriAllowed,
	isValidCodeChallenge,
	isValidCodeVerifier,
	normalizeScopes,
} from "./clients.ts";
import {
	constantTimeEqual,
	pkceS256Challenge,
	randomToken,
	sha256Hex,
	signEs256Jwt,
} from "./crypto.ts";
import { jsonResponse, oauthError, resolveIssuer, type IdEnv } from "./env.ts";
import { renderProviderChooserHtml } from "./html.ts";
import { getActiveSigningKey, getPublicJwks } from "./keys.ts";
import {
	buildUpstreamAuthorizeUrl,
	exchangeUpstreamCallback,
	isProviderConfigured,
	listConfiguredProviders,
	parseUpstreamProvider,
	type UpstreamProvider,
} from "./upstream.ts";
import { findOrCreateLightworkUser, getUserById } from "./users.ts";

const bodyDecoder = new TextDecoder();

async function readFormUrlEncoded(request: Request): Promise<URLSearchParams> {
	const raw = bodyDecoder.decode(await request.arrayBuffer());
	return new URLSearchParams(raw);
}

const AUTH_REQUEST_TTL_MS = 10 * 60 * 1000;
const AUTH_CODE_TTL_MS = 5 * 60 * 1000;
const ID_TOKEN_TTL_SEC = 10 * 60;
const ACCESS_TOKEN_TTL_SEC = 10 * 60;

export function handleOpenIdConfiguration(request: Request, env: IdEnv): Response {
	const issuer = resolveIssuer(request, env);
	return new Response(
		JSON.stringify({
			issuer,
			authorization_endpoint: `${issuer}/oauth/authorize`,
			token_endpoint: `${issuer}/oauth/token`,
			userinfo_endpoint: `${issuer}/oauth/userinfo`,
			jwks_uri: `${issuer}/.well-known/jwks.json`,
			response_types_supported: ["code"],
			grant_types_supported: ["authorization_code"],
			subject_types_supported: ["public"],
			id_token_signing_alg_values_supported: ["ES256"],
			scopes_supported: ["openid", "profile", "email"],
			token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
			code_challenge_methods_supported: ["S256"],
			claims_supported: [
				"sub",
				"iss",
				"aud",
				"exp",
				"iat",
				"nonce",
				"email",
				"email_verified",
				"name",
				"picture",
			],
		}),
		{
			status: 200,
			headers: {
				"content-type": "application/json; charset=utf-8",
				"cache-control": "public, max-age=300",
			},
		},
	);
}

export async function handleJwks(env: IdEnv): Promise<Response> {
	const keys = await getPublicJwks(env);
	return new Response(JSON.stringify({ keys }), {
		status: 200,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "public, max-age=300",
		},
	});
}

function redirectWithOAuthError(
	redirectUri: string,
	state: string,
	error: string,
	description?: string,
): Response {
	const target = new URL(redirectUri);
	target.searchParams.set("error", error);
	if (description) target.searchParams.set("error_description", description);
	target.searchParams.set("state", state);
	return Response.redirect(target.toString(), 302);
}

async function startUpstreamRedirect(
	request: Request,
	env: IdEnv,
	requestId: string,
	provider: UpstreamProvider,
): Promise<Response> {
	const issuer = resolveIssuer(request, env);
	const callbackUrl = `${issuer}/oauth/callback/${provider}`;
	const upstreamState = randomToken("lws_", 24);
	const upstreamStateHash = await sha256Hex(upstreamState);
	const upstreamCodeVerifier = randomToken("", 48);
	const upstreamCodeChallenge = await pkceS256Challenge(upstreamCodeVerifier);
	const upstreamNonce = randomToken("lwn_", 24);

	const dest = buildUpstreamAuthorizeUrl(
		env,
		provider,
		callbackUrl,
		upstreamState,
		upstreamCodeChallenge,
		upstreamNonce,
	);
	if (!dest) {
		return oauthError(
			"temporarily_unavailable",
			`upstream provider '${provider}' is not configured`,
			503,
		);
	}

	await env.DB.prepare(
		`UPDATE auth_requests
		 SET upstream_provider = ?, upstream_state_hash = ?,
		     upstream_code_verifier = ?, upstream_nonce = ?
		 WHERE id = ?`,
	)
		.bind(provider, upstreamStateHash, upstreamCodeVerifier, upstreamNonce, requestId)
		.run();

	return Response.redirect(dest, 302);
}

export async function handleAuthorize(request: Request, env: IdEnv): Promise<Response> {
	const url = new URL(request.url);
	const clientId = (url.searchParams.get("client_id") ?? "").trim();
	const redirectUri = (url.searchParams.get("redirect_uri") ?? "").trim();
	const responseType = (url.searchParams.get("response_type") ?? "").trim();
	const rawScope = (url.searchParams.get("scope") ?? "openid").trim();
	const state = (url.searchParams.get("state") ?? "").trim();
	const nonce = (url.searchParams.get("nonce") ?? "").trim() || null;
	const codeChallenge = (url.searchParams.get("code_challenge") ?? "").trim();
	const codeChallengeMethod = (url.searchParams.get("code_challenge_method") ?? "").trim();
	const providerHintRaw = url.searchParams.get("provider");

	// Validate client_id and redirect_uri BEFORE redirecting any error.
	const client = await findOAuthClient(env, clientId);
	if (!client) {
		return oauthError("invalid_client", "unknown or disabled client_id", 400);
	}
	if (!isRedirectUriAllowed(client, redirectUri)) {
		return oauthError(
			"invalid_redirect_uri",
			"redirect_uri is not allowlisted for this client",
			400,
		);
	}
	if (!state || state.length > 512) {
		return oauthError("invalid_request", "state is required (1..512 chars)", 400);
	}
	if (responseType !== "code") {
		return redirectWithOAuthError(
			redirectUri,
			state,
			"unsupported_response_type",
			"only response_type=code is supported",
		);
	}
	const scope = normalizeScopes(rawScope);
	if (!scope) {
		return redirectWithOAuthError(
			redirectUri,
			state,
			"invalid_scope",
			"scope must include openid and only openid/profile/email",
		);
	}
	if (codeChallengeMethod !== "S256" || !isValidCodeChallenge(codeChallenge)) {
		return redirectWithOAuthError(
			redirectUri,
			state,
			"invalid_request",
			"PKCE S256 code_challenge is required",
		);
	}
	if (nonce && nonce.length > 512) {
		return redirectWithOAuthError(
			redirectUri,
			state,
			"invalid_request",
			"nonce exceeds 512 characters",
		);
	}

	const now = Date.now();
	const requestId = randomToken("lwr_", 24);
	await env.DB.prepare(
		`INSERT INTO auth_requests
		   (id, client_id, redirect_uri, scope, state, nonce,
		    code_challenge, code_challenge_method, created_at, expires_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, 'S256', ?, ?)`,
	)
		.bind(
			requestId,
			client.clientId,
			redirectUri,
			scope,
			state,
			nonce,
			codeChallenge,
			now,
			now + AUTH_REQUEST_TTL_MS,
		)
		.run();

	if (providerHintRaw) {
		const hinted = parseUpstreamProvider(providerHintRaw.trim().toLowerCase());
		if (!hinted) {
			return redirectWithOAuthError(
				redirectUri,
				state,
				"invalid_request",
				"unsupported upstream provider",
			);
		}
		if (!isProviderConfigured(env, hinted)) {
			return redirectWithOAuthError(
				redirectUri,
				state,
				"temporarily_unavailable",
				`provider '${hinted}' is not configured`,
			);
		}
		return startUpstreamRedirect(request, env, requestId, hinted);
	}

	const providers = listConfiguredProviders(env);
	return renderProviderChooserHtml(client.name, requestId, providers);
}

export async function handleAuthorizeProviderChoice(
	request: Request,
	env: IdEnv,
): Promise<Response> {
	const url = new URL(request.url);
	const requestId = (url.searchParams.get("request_id") ?? "").trim();
	const provider = parseUpstreamProvider(
		(url.searchParams.get("provider") ?? "").trim().toLowerCase(),
	);
	if (!requestId || !provider) {
		return oauthError("invalid_request", "request_id and valid provider are required", 400);
	}

	const now = Date.now();
	const row = await env.DB.prepare(
		`SELECT id, upstream_provider FROM auth_requests
		 WHERE id = ? AND expires_at > ?`,
	)
		.bind(requestId, now)
		.first<{ id: string; upstream_provider: string | null }>();
	if (!row || row.upstream_provider !== null) {
		return oauthError("invalid_request", "authorization request is invalid or expired", 400);
	}

	return startUpstreamRedirect(request, env, row.id, provider);
}

interface AuthRequestRow {
	id: string;
	client_id: string;
	redirect_uri: string;
	scope: string;
	state: string;
	nonce: string | null;
	code_challenge: string;
	upstream_code_verifier: string | null;
	upstream_nonce: string | null;
}

export async function handleUpstreamCallback(
	request: Request,
	env: IdEnv,
	provider: UpstreamProvider,
): Promise<Response> {
	let state = "";
	let code = "";
	let upstreamError = "";
	let appleUserJson: string | null = null;

	if (request.method === "POST") {
		const ct = request.headers.get("content-type") ?? "";
		if (!ct.includes("application/x-www-form-urlencoded")) {
			return oauthError("invalid_request", "expected form-encoded callback", 400);
		}
		const form = await readFormUrlEncoded(request);
		state = (form.get("state") ?? "").trim();
		code = (form.get("code") ?? "").trim();
		upstreamError = (form.get("error") ?? "").trim();
		appleUserJson = form.get("user");
	} else {
		const url = new URL(request.url);
		state = (url.searchParams.get("state") ?? "").trim();
		code = (url.searchParams.get("code") ?? "").trim();
		upstreamError = (url.searchParams.get("error") ?? "").trim();
	}

	if (!state) {
		return oauthError("invalid_request", "missing state parameter", 400);
	}

	const now = Date.now();
	const stateHash = await sha256Hex(state);
	const authReq = await env.DB.prepare(
		`DELETE FROM auth_requests
		 WHERE upstream_state_hash = ? AND upstream_provider = ? AND expires_at > ?
		 RETURNING id, client_id, redirect_uri, scope, state, nonce,
		           code_challenge, upstream_code_verifier, upstream_nonce`,
	)
		.bind(stateHash, provider, now)
		.first<AuthRequestRow>();

	if (!authReq) {
		return oauthError("invalid_request", "invalid or expired authorization state", 400);
	}
	if (upstreamError) {
		return redirectWithOAuthError(
			authReq.redirect_uri,
			authReq.state,
			"access_denied",
			upstreamError,
		);
	}
	if (!code) {
		return redirectWithOAuthError(
			authReq.redirect_uri,
			authReq.state,
			"server_error",
			"missing upstream authorization code",
		);
	}

	const issuer = resolveIssuer(request, env);
	const callbackUrl = `${issuer}/oauth/callback/${provider}`;

	let identity;
	try {
		identity = await exchangeUpstreamCallback(
			env,
			provider,
			code,
			callbackUrl,
			authReq.upstream_code_verifier ?? "",
			authReq.upstream_nonce ?? "",
			appleUserJson,
		);
	} catch (err) {
		const msg = err instanceof Error ? err.message : "upstream_exchange_failed";
		return redirectWithOAuthError(authReq.redirect_uri, authReq.state, "access_denied", msg);
	}

	const user = await findOrCreateLightworkUser(env, identity, now);
	const oneTimeCode = await issueAuthCode(env, {
		userId: user.id,
		clientId: authReq.client_id,
		redirectUri: authReq.redirect_uri,
		scope: authReq.scope,
		codeChallenge: authReq.code_challenge,
		nonce: authReq.nonce,
		now,
	});

	const target = new URL(authReq.redirect_uri);
	target.searchParams.set("code", oneTimeCode);
	target.searchParams.set("state", authReq.state);
	return Response.redirect(target.toString(), 302);
}

async function issueAuthCode(
	env: IdEnv,
	params: {
		userId: string;
		clientId: string;
		redirectUri: string;
		scope: string;
		codeChallenge: string;
		nonce: string | null;
		now: number;
	},
): Promise<string> {
	const code = randomToken("lwc_", 32);
	const codeHash = await sha256Hex(code);
	await env.DB.prepare(
		`INSERT INTO auth_codes
		   (code_hash, user_id, client_id, redirect_uri, scope, code_challenge, nonce, created_at, expires_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	)
		.bind(
			codeHash,
			params.userId,
			params.clientId,
			params.redirectUri,
			params.scope,
			params.codeChallenge,
			params.nonce,
			params.now,
			params.now + AUTH_CODE_TTL_MS,
		)
		.run();
	return code;
}

async function parseTokenParams(request: Request): Promise<Record<string, string> | null> {
	const ct = (request.headers.get("content-type") ?? "").toLowerCase();
	if (ct.includes("application/x-www-form-urlencoded")) {
		const params = await readFormUrlEncoded(request);
		const out: Record<string, string> = {};
		for (const [k, v] of params.entries()) out[k] = v;
		return out;
	}
	if (ct.includes("application/json")) {
		const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
		if (!body || typeof body !== "object") return null;
		const out: Record<string, string> = {};
		for (const [k, v] of Object.entries(body)) {
			if (typeof v === "string") out[k] = v;
		}
		return out;
	}
	return null;
}

interface AuthCodeRow {
	user_id: string;
	client_id: string;
	redirect_uri: string;
	scope: string;
	code_challenge: string;
	nonce: string | null;
}

export async function handleToken(request: Request, env: IdEnv): Promise<Response> {
	const params = await parseTokenParams(request);
	if (!params) {
		return oauthError("invalid_request", "token request must be form-urlencoded or JSON", 400);
	}

	const grantType = (params.grant_type ?? "").trim();
	if (grantType !== "authorization_code") {
		return oauthError(
			"unsupported_grant_type",
			"only grant_type=authorization_code is supported",
			400,
		);
	}

	const code = (params.code ?? "").trim();
	const clientId = (params.client_id ?? "").trim();
	const clientSecret = (params.client_secret ?? "").trim();
	const redirectUri = (params.redirect_uri ?? "").trim();
	const codeVerifier = (params.code_verifier ?? "").trim();

	if (!code || !clientId || !redirectUri || !isValidCodeVerifier(codeVerifier)) {
		return oauthError(
			"invalid_request",
			"code, client_id, redirect_uri, and valid PKCE code_verifier are required",
			400,
		);
	}

	const client = await findOAuthClient(env, clientId);
	if (!client) {
		return oauthError("invalid_client", "unknown or disabled client_id", 401);
	}
	if (client.clientSecretHash) {
		if (!clientSecret) {
			return oauthError("invalid_client", "client_secret is required", 401);
		}
		const providedHash = await sha256Hex(clientSecret);
		if (!constantTimeEqual(providedHash, client.clientSecretHash)) {
			return oauthError("invalid_client", "invalid client_secret", 401);
		}
	}

	const now = Date.now();
	const codeHash = await sha256Hex(code);
	const row = await env.DB.prepare(
		`DELETE FROM auth_codes
		 WHERE code_hash = ? AND expires_at > ?
		 RETURNING user_id, client_id, redirect_uri, scope, code_challenge, nonce`,
	)
		.bind(codeHash, now)
		.first<AuthCodeRow>();

	if (!row) {
		return oauthError(
			"invalid_grant",
			"authorization code is invalid, already used, or expired",
			400,
		);
	}
	if (row.client_id !== client.clientId) {
		return oauthError(
			"invalid_grant",
			"authorization code was issued to a different client_id",
			400,
		);
	}
	if (row.redirect_uri !== redirectUri) {
		return oauthError("invalid_grant", "redirect_uri mismatch", 400);
	}

	const computedChallenge = await pkceS256Challenge(codeVerifier);
	if (!constantTimeEqual(computedChallenge, row.code_challenge)) {
		return oauthError("invalid_grant", "PKCE code_verifier mismatch", 400);
	}

	const user = await getUserById(env, row.user_id);
	if (!user) {
		return oauthError("invalid_grant", "user no longer exists", 400);
	}

	const scopes = new Set(row.scope.split(" "));
	const issuer = resolveIssuer(request, env);
	const nowSec = Math.floor(now / 1000);
	const signingKey = await getActiveSigningKey(env, now);

	// Strictly single-audience ID token: aud is ALWAYS a single client_id string.
	const idClaims: Record<string, unknown> = {
		iss: issuer,
		sub: user.id,
		aud: client.clientId,
		iat: nowSec,
		exp: nowSec + ID_TOKEN_TTL_SEC,
	};
	if (row.nonce) {
		idClaims.nonce = row.nonce;
	}
	if (scopes.has("email")) {
		if (user.email !== null) idClaims.email = user.email;
		idClaims.email_verified = user.emailVerified === true;
	}
	if (scopes.has("profile")) {
		idClaims.name = user.name;
		if (user.picture !== null) idClaims.picture = user.picture;
	}

	const idToken = await signEs256Jwt(
		{ alg: "ES256", typ: "JWT", kid: signingKey.kid },
		idClaims,
		signingKey.privateKey,
	);

	const accessToken = randomToken("lwat_", 32);
	const accessTokenHash = await sha256Hex(accessToken);
	await env.DB.prepare(
		`INSERT INTO access_tokens
		   (token_hash, user_id, client_id, scope, created_at, expires_at)
		 VALUES (?, ?, ?, ?, ?, ?)`,
	)
		.bind(
			accessTokenHash,
			user.id,
			client.clientId,
			row.scope,
			now,
			now + ACCESS_TOKEN_TTL_SEC * 1000,
		)
		.run();

	return jsonResponse({
		access_token: accessToken,
		token_type: "Bearer",
		expires_in: ACCESS_TOKEN_TTL_SEC,
		scope: row.scope,
		id_token: idToken,
	});
}

export async function handleUserInfo(request: Request, env: IdEnv): Promise<Response> {
	const auth = request.headers.get("authorization") ?? "";
	if (!auth.startsWith("Bearer ")) {
		return oauthError("invalid_token", "Bearer access token required", 401, {
			"www-authenticate": 'Bearer error="invalid_token"',
		});
	}
	const token = auth.slice("Bearer ".length).trim();
	if (!token) {
		return oauthError("invalid_token", "empty Bearer token", 401, {
			"www-authenticate": 'Bearer error="invalid_token"',
		});
	}

	const now = Date.now();
	const tokenHash = await sha256Hex(token);
	const row = await env.DB.prepare(
		`SELECT user_id, scope FROM access_tokens
		 WHERE token_hash = ? AND expires_at > ?`,
	)
		.bind(tokenHash, now)
		.first<{ user_id: string; scope: string }>();

	if (!row) {
		return oauthError("invalid_token", "access token is invalid or expired", 401, {
			"www-authenticate": 'Bearer error="invalid_token"',
		});
	}

	const user = await getUserById(env, row.user_id);
	if (!user) {
		return oauthError("invalid_token", "user not found", 401);
	}

	const scopes = new Set(row.scope.split(" "));
	const claims: Record<string, unknown> = { sub: user.id };
	if (scopes.has("email")) {
		if (user.email !== null) claims.email = user.email;
		claims.email_verified = user.emailVerified === true;
	}
	if (scopes.has("profile")) {
		claims.name = user.name;
		if (user.picture !== null) claims.picture = user.picture;
	}

	return jsonResponse(claims);
}

interface DevAuthorizeRequest {
	client_id?: string;
	redirect_uri?: string;
	code_challenge?: string;
	code_challenge_method?: string;
	state?: string;
	nonce?: string;
	scope?: string;
	email?: string;
	email_verified?: boolean;
	name?: string;
	picture?: string | null;
	subject?: string;
}

/**
 * Strictly dev-only OIDC authorization helper for local automated E2E tests across
 * Guston, Morral, and Dematrixed. Returns 404 whenever DEV_AUTH_ENABLED !== "true".
 */
export async function handleDevAuthorize(request: Request, env: IdEnv): Promise<Response> {
	if (env.DEV_AUTH_ENABLED !== "true") {
		return jsonResponse({ error: "not_found" }, 404);
	}

	const body = (await request.json().catch(() => null)) as DevAuthorizeRequest | null;
	if (!body || typeof body !== "object") {
		return oauthError("invalid_request", "JSON body is required", 400);
	}

	const clientId = (body.client_id ?? "").trim();
	const redirectUri = (body.redirect_uri ?? "").trim();
	const codeChallenge = (body.code_challenge ?? "").trim();
	const challengeMethod = (body.code_challenge_method ?? "S256").trim();
	const state = (body.state ?? randomToken("st_", 12)).trim();
	const nonce = body.nonce?.trim() || null;
	const scope = normalizeScopes(body.scope ?? "openid profile email");

	const client = await findOAuthClient(env, clientId);
	if (!client) {
		return oauthError("invalid_client", "unknown or disabled client_id", 400);
	}
	if (!isRedirectUriAllowed(client, redirectUri)) {
		return oauthError(
			"invalid_redirect_uri",
			"redirect_uri is not allowlisted for this client",
			400,
		);
	}
	if (!scope) {
		return oauthError(
			"invalid_scope",
			"scope must include openid and only openid/profile/email",
			400,
		);
	}
	if (challengeMethod !== "S256" || !isValidCodeChallenge(codeChallenge)) {
		return oauthError("invalid_request", "PKCE S256 code_challenge is required", 400);
	}

	const email = body.email?.trim().toLowerCase() || null;
	const emailVerified = body.email_verified === true;
	const subject = (body.subject?.trim() || email || "dev-user").toLowerCase();
	const name = body.name?.trim() || (email ? (email.split("@")[0] ?? "Dev User") : "Dev User");
	const picture = body.picture?.trim() || null;

	const now = Date.now();
	const user = await findOrCreateLightworkUser(
		env,
		{
			provider: "dev",
			subject,
			email,
			emailVerified,
			name,
			picture,
		},
		now,
	);

	const code = await issueAuthCode(env, {
		userId: user.id,
		clientId: client.clientId,
		redirectUri,
		scope,
		codeChallenge,
		nonce,
		now,
	});

	const callbackTarget = new URL(redirectUri);
	callbackTarget.searchParams.set("code", code);
	callbackTarget.searchParams.set("state", state);

	return jsonResponse({
		code,
		state,
		sub: user.id,
		redirect_uri: callbackTarget.toString(),
	});
}
