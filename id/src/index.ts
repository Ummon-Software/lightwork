import { jsonResponse, resolveIssuer, type IdEnv } from "./env.ts";
import {
	handleAuthorize,
	handleAuthorizeProviderChoice,
	handleDevAuthorize,
	handleJwks,
	handleOpenIdConfiguration,
	handleToken,
	handleUpstreamCallback,
	handleUserInfo,
} from "./oauth.ts";
import { parseUpstreamProvider } from "./upstream.ts";

export default {
	async fetch(request: Request, env: IdEnv): Promise<Response> {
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
			return handleJwks(env);
		}

		if (method === "GET" && pathname === "/oauth/authorize") {
			return handleAuthorize(request, env);
		}

		if (method === "GET" && pathname === "/oauth/authorize/provider") {
			return handleAuthorizeProviderChoice(request, env);
		}

		if (pathname.startsWith("/oauth/callback/")) {
			const provider = parseUpstreamProvider(pathname.slice("/oauth/callback/".length));
			if (provider && (method === "GET" || (provider === "apple" && method === "POST"))) {
				return handleUpstreamCallback(request, env, provider);
			}
		}

		if (method === "POST" && pathname === "/oauth/token") {
			return handleToken(request, env);
		}

		if (method === "GET" && pathname === "/oauth/userinfo") {
			return handleUserInfo(request, env);
		}

		if (method === "POST" && pathname === "/dev/authorize") {
			return handleDevAuthorize(request, env);
		}

		return jsonResponse({ error: "not_found" }, 404);
	},
};
