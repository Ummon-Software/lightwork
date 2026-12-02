import { jsonResponse, oauthError, resolveIssuer, type IdEnv } from "./env.ts";
import { KeyConfigError } from "./keys.ts";
import {
	handleAuthorize,
	handleAuthorizeProviderChoice,
	handleJwks,
	handleOpenIdConfiguration,
	handleToken,
	handleUpstreamCallback,
	handleUserInfo,
	sweepExpiredRecords,
} from "./oauth.ts";
import { parseUpstreamProvider } from "./upstream.ts";

export default {
	async fetch(request: Request, env: IdEnv): Promise<Response> {
		try {
			const url = new URL(request.url);
			const { pathname } = url;
			const method = request.method;

			if (method === "GET" && pathname === "/health") {
				return jsonResponse({
					ok: true,
					service: "lightwork-id",
					issuer: resolveIssuer(request, env),
				});
			}

			if (method === "GET" && pathname === "/.well-known/openid-configuration") {
				return handleOpenIdConfiguration(request, env);
			}

			if (method === "GET" && pathname === "/.well-known/jwks.json") {
				return await handleJwks(env);
			}

			if ((method === "GET" || method === "POST") && pathname === "/oauth/authorize") {
				return await handleAuthorize(request, env);
			}

			if (method === "GET" && pathname === "/oauth/authorize/provider") {
				return await handleAuthorizeProviderChoice(request, env);
			}

			if (pathname.startsWith("/oauth/callback/")) {
				const provider = parseUpstreamProvider(pathname.slice("/oauth/callback/".length));
				if (provider && (method === "GET" || (provider === "apple" && method === "POST"))) {
					return await handleUpstreamCallback(request, env, provider);
				}
			}

			if (method === "POST" && pathname === "/oauth/token") {
				return await handleToken(request, env);
			}

			if ((method === "GET" || method === "POST") && pathname === "/oauth/userinfo") {
				return await handleUserInfo(request, env);
			}

			return jsonResponse({ error: "not_found" }, 404);
		} catch (err) {
			if (err instanceof KeyConfigError) {
				return oauthError(
					"server_error",
					"identity provider signing key configuration is invalid",
					500,
				);
			}
			throw err;
		}
	},

	async scheduled(_event: ScheduledEvent, env: IdEnv): Promise<void> {
		await sweepExpiredRecords(env);
	},
};
