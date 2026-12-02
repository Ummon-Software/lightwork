/**
 * Test-only Worker wrapper providing `POST /dev/authorize` for local and Vitest
 * OIDC E2E suites. NEVER imported by `src/index.ts` or bundled into production.
 */
import {
	findOAuthClient,
	isRedirectUriAllowed,
	isValidS256CodeChallenge,
	normalizeScopes,
} from "../src/clients.ts";
import { randomToken } from "../src/crypto.ts";
import { hasControlChars, jsonResponse, oauthError, type IdEnv } from "../src/env.ts";
import productionWorker from "../src/index.ts";
import { issueAuthCode } from "../src/oauth.ts";
import { findOrCreateLightworkUser } from "../src/users.ts";

interface DevAuthorizeRequest {
	client_id?: string;
	redirect_uri?: string;
	code_challenge?: string;
	code_challenge_method?: string;
	state?: string;
	nonce?: string;
	scope?: string;
	provider?: string;
	email?: string | null;
	email_verified?: boolean;
	name?: string;
	picture?: string | null;
	subject?: string;
}

async function handleTestDevAuthorize(request: Request, env: IdEnv): Promise<Response> {
	const body = (await request.json().catch(() => null)) as DevAuthorizeRequest | null;
	if (!body || typeof body !== "object") {
		return oauthError("invalid_request", "JSON body is required", 400);
	}

	const clientId = body.client_id ?? "";
	const redirectUri = body.redirect_uri ?? "";
	const codeChallenge = body.code_challenge ?? "";
	const challengeMethod = body.code_challenge_method ?? "S256";
	const state = body.state ?? randomToken("st_", 12);
	const nonce = typeof body.nonce === "string" && body.nonce.length > 0 ? body.nonce : null;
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
	if (!state || state.length > 512 || hasControlChars(state)) {
		return oauthError("invalid_request", "state is invalid", 400);
	}
	if (!scope) {
		return oauthError(
			"invalid_scope",
			"scope must include openid and only openid/profile/email",
			400,
		);
	}
	if (challengeMethod !== "S256" || !isValidS256CodeChallenge(codeChallenge)) {
		return oauthError(
			"invalid_request",
			"canonical 43-char PKCE S256 code_challenge is required",
			400,
		);
	}

	const provider = body.provider?.trim().toLowerCase() || "dev";
	const email = typeof body.email === "string" ? body.email.trim().toLowerCase() || null : null;
	const emailVerified = body.email_verified === true;
	const subject = (body.subject?.trim() || email || "dev-user").toLowerCase();
	const name = body.name?.trim() || (email ? (email.split("@")[0] ?? "Dev User") : "Dev User");
	const picture = body.picture?.trim() || null;

	const now = Date.now();
	const user = await findOrCreateLightworkUser(
		env,
		{
			provider,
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

export default {
	async fetch(request: Request, env: IdEnv): Promise<Response> {
		const url = new URL(request.url);
		if (request.method === "POST" && url.pathname === "/dev/authorize") {
			return handleTestDevAuthorize(request, env);
		}
		return productionWorker.fetch(request, env);
	},
};
