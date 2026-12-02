import {
	findOAuthClient,
	isRedirectUriAllowed,
	isValidCodeVerifier,
	isValidS256CodeChallenge,
	normalizeScopes,
} from "./clients.ts";
import {
	constantTimeEqual,
	pkceS256Challenge,
	randomToken,
	sha256Hex,
	signEs256Jwt,
} from "./crypto.ts";
import { hasControlChars, jsonResponse, oauthError, resolveIssuer, type IdEnv } from "./env.ts";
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

const AUTH_REQUEST_TTL_MS = 10 * 60 * 1000;
const AUTH_CODE_TTL_MS = 5 * 60 * 1000;
const ID_TOKEN_TTL_SEC = 10 * 60;
const ACCESS_TOKEN_TTL_SEC = 10 * 60;

async function readFormUrlEncoded(request: Request): Promise<URLSearchParams> {
	const raw = bodyDecoder.decode(await request.arrayBuffer());
	return new URLSearchParams(raw);
}

export async function sweepExpiredRecords(env: IdEnv, now = Date.now()): Promise<void> {
	await env.DB.batch([
		env.DB.prepare("DELETE FROM auth_requests WHERE expires_at <= ?").bind(now),
		env.DB.prepare("DELETE FROM auth_codes WHERE expires_at <= ?").bind(now),
		env.DB.prepare("DELETE FROM access_tokens WHERE expires_at <= ?").bind(now),
	]);
}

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
			token_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"],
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

async function readAuthorizeParams(request: Request): Promise<URLSearchParams | null> {
	if (request.method === "GET") {
		return new URL(request.url).searchParams;
	}
	if (request.method === "POST") {
		const ct = (request.headers.get("content-type") ?? "").toLowerCase();
		if (!ct.includes("application/x-www-form-urlencoded")) {
			return null;
		}
		return readFormUrlEncoded(request);
	}
	return null;
}

export async function handleAuthorize(request: Request, env: IdEnv): Promise<Response> {
	const params = await readAuthorizeParams(request);
	if (!params) {
		return oauthError(
			"invalid_request",
			"authorize request must be GET or form-urlencoded POST",
			400,
		);
	}

	// Preserve opaque parameters verbatim without trimming.
	const clientId = params.get("client_id") ?? "";
	const redirectUri = params.get("redirect_uri") ?? "";
	const responseType = params.get("response_type") ?? "";
	const rawScope = params.get("scope") ?? "openid";
	const state = params.get("state") ?? "";
	const rawNonce = params.get("nonce");
	const nonce = rawNonce !== null && rawNonce.length > 0 ? rawNonce : null;
	const codeChallenge = params.get("code_challenge") ?? "";
	const codeChallengeMethod = params.get("code_challenge_method") ?? "";
	const providerHintRaw = params.get("provider");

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
	if (!state || state.length > 512 || hasControlChars(state)) {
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
	if (codeChallengeMethod !== "S256" || !isValidS256CodeChallenge(codeChallenge)) {
		return redirectWithOAuthError(
			redirectUri,
			state,
			"invalid_request",
			"canonical 43-char PKCE S256 code_challenge is required",
		);
	}
	if (nonce && (nonce.length > 512 || hasControlChars(nonce))) {
		return redirectWithOAuthError(
			redirectUri,
			state,
			"invalid_request",
			"nonce is invalid or exceeds 512 characters",
		);
	}

	const now = Date.now();
	await env.DB.prepare("DELETE FROM auth_requests WHERE expires_at <= ?").bind(now).run();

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
	const requestId = url.searchParams.get("request_id") ?? "";
	const provider = parseUpstreamProvider(
		(url.searchParams.get("provider") ?? "").trim().toLowerCase(),
	);
	if (!requestId || hasControlChars(requestId) || !provider) {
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
		const ct = (request.headers.get("content-type") ?? "").toLowerCase();
		if (!ct.includes("application/x-www-form-urlencoded")) {
			return oauthError("invalid_request", "expected form-encoded callback", 400);
		}
		const form = await readFormUrlEncoded(request);
		state = form.get("state") ?? "";
		code = form.get("code") ?? "";
		upstreamError = form.get("error") ?? "";
		appleUserJson = form.get("user");
	} else {
		const url = new URL(request.url);
		state = url.searchParams.get("state") ?? "";
		code = url.searchParams.get("code") ?? "";
		upstreamError = url.searchParams.get("error") ?? "";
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

export async function issueAuthCode(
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

function parseBasicClientAuth(request: Request): { clientId: string; clientSecret: string } | null {
	const auth = request.headers.get("authorization");
	if (!auth || !auth.startsWith("Basic ")) return null;
	try {
		const decoded = atob(auth.slice("Basic ".length).trim());
		const sep = decoded.indexOf(":");
		if (sep < 0) return null;
		return {
			clientId: decodeURIComponent(decoded.slice(0, sep)),
			clientSecret: decodeURIComponent(decoded.slice(sep + 1)),
		};
	} catch {
		return null;
	}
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

	const grantType = params.grant_type ?? "";
	if (grantType !== "authorization_code") {
		return oauthError(
			"unsupported_grant_type",
			"only grant_type=authorization_code is supported",
			400,
		);
	}

	const basic = parseBasicClientAuth(request);
	const bodyClientId = params.client_id ?? "";
	const bodyClientSecret = params.client_secret ?? "";
	if (basic && bodyClientId && basic.clientId !== bodyClientId) {
		return oauthError(
			"invalid_client",
			"conflicting client_id in Basic auth and request body",
			401,
		);
	}
	const clientId = basic?.clientId ?? bodyClientId;
	const clientSecret = basic?.clientSecret ?? bodyClientSecret;

	const code = params.code ?? "";
	const redirectUri = params.redirect_uri ?? "";
	const codeVerifier = params.code_verifier ?? "";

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
	if (client.clientType === "confidential") {
		if (!client.clientSecretHash) {
			return oauthError("invalid_client", "confidential client secret is not provisioned", 401);
		}
		if (!clientSecret) {
			return oauthError("invalid_client", "client_secret is required", 401, {
				"www-authenticate": 'Basic realm="lightwork-id"',
			});
		}
		const providedHash = await sha256Hex(clientSecret);
		if (!constantTimeEqual(providedHash, client.clientSecretHash)) {
			return oauthError("invalid_client", "invalid client_secret", 401);
		}
	}

	const now = Date.now();
	const codeHash = await sha256Hex(code);

	// Step 1: Read and validate all bindings BEFORE consuming the auth code so an
	// attacker or buggy caller with a bad verifier cannot burn a legitimate code.
	const candidate = await env.DB.prepare(
		`SELECT user_id, client_id, redirect_uri, scope, code_challenge, nonce
		 FROM auth_codes
		 WHERE code_hash = ? AND expires_at > ?`,
	)
		.bind(codeHash, now)
		.first<AuthCodeRow>();

	if (!candidate) {
		return oauthError(
			"invalid_grant",
			"authorization code is invalid, already used, or expired",
			400,
		);
	}
	if (candidate.client_id !== client.clientId) {
		return oauthError(
			"invalid_grant",
			"authorization code was issued to a different client_id",
			400,
		);
	}
	if (candidate.redirect_uri !== redirectUri) {
		return oauthError("invalid_grant", "redirect_uri mismatch", 400);
	}

	const computedChallenge = await pkceS256Challenge(codeVerifier);
	if (!constantTimeEqual(computedChallenge, candidate.code_challenge)) {
		return oauthError("invalid_grant", "PKCE code_verifier mismatch", 400);
	}

	// Step 2: Atomically consume the validated auth code with guarded predicates.
	const consumed = await env.DB.prepare(
		`DELETE FROM auth_codes
		 WHERE code_hash = ? AND client_id = ? AND redirect_uri = ? AND expires_at > ?
		 RETURNING user_id, client_id, redirect_uri, scope, code_challenge, nonce`,
	)
		.bind(codeHash, client.clientId, redirectUri, now)
		.first<AuthCodeRow>();

	if (!consumed) {
		return oauthError("invalid_grant", "authorization code was already redeemed or expired", 400);
	}

	const user = await getUserById(env, consumed.user_id);
	if (!user) {
		return oauthError("invalid_grant", "user no longer exists", 400);
	}

	const scopes = new Set(consumed.scope.split(" "));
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
	if (consumed.nonce) {
		idClaims.nonce = consumed.nonce;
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
	await env.DB.batch([
		env.DB.prepare("DELETE FROM auth_codes WHERE expires_at <= ?").bind(now),
		env.DB.prepare("DELETE FROM access_tokens WHERE expires_at <= ?").bind(now),
		env.DB.prepare(
			`INSERT INTO access_tokens
			   (token_hash, user_id, client_id, scope, created_at, expires_at)
			 VALUES (?, ?, ?, ?, ?, ?)`,
		).bind(
			accessTokenHash,
			user.id,
			client.clientId,
			consumed.scope,
			now,
			now + ACCESS_TOKEN_TTL_SEC * 1000,
		),
	]);

	return jsonResponse({
		access_token: accessToken,
		token_type: "Bearer",
		expires_in: ACCESS_TOKEN_TTL_SEC,
		scope: consumed.scope,
		id_token: idToken,
	});
}

async function extractUserInfoBearerToken(request: Request): Promise<string | null> {
	const auth = request.headers.get("authorization") ?? "";
	if (auth.startsWith("Bearer ")) {
		const token = auth.slice("Bearer ".length).trim();
		return token || null;
	}
	if (request.method === "POST") {
		const ct = (request.headers.get("content-type") ?? "").toLowerCase();
		if (ct.includes("application/x-www-form-urlencoded")) {
			const form = await readFormUrlEncoded(request);
			const token = form.get("access_token") ?? "";
			return token || null;
		}
	}
	return null;
}

export async function handleUserInfo(request: Request, env: IdEnv): Promise<Response> {
	const token = await extractUserInfoBearerToken(request);
	if (!token) {
		return oauthError("invalid_token", "Bearer access token required", 401, {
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
