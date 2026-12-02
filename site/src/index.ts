import { renderLandingPage, renderUniversalLinkFallback } from "./html.ts";
import { parseUniversalLinkPath } from "./uri.ts";

export interface SiteEnv {
	APPLE_TEAM_ID?: string;
	DEMATRIXED_BUNDLE_ID?: string;
	MORRAL_BUNDLE_ID?: string;
	GUSTON_BUNDLE_ID?: string;
}

function buildAppleAppSiteAssociation(env: SiteEnv) {
	const teamId = (env.APPLE_TEAM_ID?.trim() || "TEAMID0000").replace(/\.$/, "");
	const dematrixedBundle = env.DEMATRIXED_BUNDLE_ID?.trim() || "com.dematrixed.app";
	const morralBundle = env.MORRAL_BUNDLE_ID?.trim() || "app.morral.ios";
	const gustonBundle = env.GUSTON_BUNDLE_ID?.trim() || "studio.guston.app";

	return {
		applinks: {
			details: [
				{
					appIDs: [`${teamId}.${dematrixedBundle}`],
					components: [
						{
							"/": "/r/dematrixed/*",
							comment: "Dematrixed Universal Links",
						},
					],
				},
				{
					appIDs: [`${teamId}.${morralBundle}`],
					components: [
						{
							"/": "/r/morral/*",
							comment: "Morral Universal Links",
						},
					],
				},
				{
					appIDs: [`${teamId}.${gustonBundle}`],
					components: [
						{
							"/": "/r/guston/*",
							comment: "Guston Studio Universal Links",
						},
					],
				},
			],
		},
	};
}

export default {
	async fetch(request: Request, env: SiteEnv): Promise<Response> {
		if (request.method !== "GET" && request.method !== "HEAD") {
			return new Response(JSON.stringify({ error: "method_not_allowed" }), {
				status: 405,
				headers: { "content-type": "application/json; charset=utf-8" },
			});
		}

		const url = new URL(request.url);
		// Inspect the raw request URL path BEFORE URL normalization collapses `..`.
		const rawPathAndQuery = request.url.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]+/, "");
		const hashIdx = rawPathAndQuery.indexOf("#");
		const noHash = hashIdx >= 0 ? rawPathAndQuery.slice(0, hashIdx) : rawPathAndQuery;
		const queryIdx = noHash.indexOf("?");
		const rawPath = queryIdx >= 0 ? noHash.slice(0, queryIdx) : noHash;
		const rawSearch = queryIdx >= 0 ? noHash.slice(queryIdx) : "";

		if (url.pathname === "/health") {
			return new Response(JSON.stringify({ ok: true, service: "lightwork-site" }), {
				status: 200,
				headers: { "content-type": "application/json; charset=utf-8" },
			});
		}

		if (
			url.pathname === "/.well-known/apple-app-site-association" ||
			url.pathname === "/apple-app-site-association"
		) {
			return new Response(JSON.stringify(buildAppleAppSiteAssociation(env)), {
				status: 200,
				headers: {
					"content-type": "application/json; charset=utf-8",
					"cache-control": "public, max-age=300",
				},
			});
		}

		if (rawPath === "/r" || rawPath.startsWith("/r/")) {
			const parsed = parseUniversalLinkPath(rawPath, rawSearch);
			if (!parsed.ok) {
				const status =
					parsed.error === "unknown_app" || parsed.error === "invalid_path" ? 404 : 400;
				return new Response(JSON.stringify({ error: parsed.error }), {
					status,
					headers: {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store",
					},
				});
			}
			return renderUniversalLinkFallback(parsed.value);
		}

		if (url.pathname === "/") {
			return renderLandingPage();
		}

		return new Response(JSON.stringify({ error: "not_found" }), {
			status: 404,
			headers: { "content-type": "application/json; charset=utf-8" },
		});
	},
};
