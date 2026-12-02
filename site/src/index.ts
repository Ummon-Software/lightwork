import { renderLandingPage, renderUniversalLinkFallback } from "./html.ts";
import { parseUniversalLinkPath } from "./uri.ts";

export interface SiteEnv {
	APPLE_TEAM_ID?: string;
	DEMATRIXED_BUNDLE_IDS?: string;
	MORRAL_BUNDLE_IDS?: string;
	GUSTON_BUNDLE_IDS?: string;
}

function parseAppIds(teamId: string, rawBundles: string | undefined, defaults: string[]): string[] {
	const bundles = (rawBundles ?? "")
		.split(",")
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
	const list = bundles.length > 0 ? bundles : defaults;
	return list.map((b) => `${teamId}.${b}`);
}

function buildAppleAppSiteAssociation(env: SiteEnv) {
	const teamId = (env.APPLE_TEAM_ID?.trim() || "H4UDB4TV86").replace(/\.$/, "");
	const dematrixedAppIds = parseAppIds(teamId, env.DEMATRIXED_BUNDLE_IDS, [
		"com.ummon.dematrixed",
		"com.dematrixed.app",
	]);
	const morralAppIds = parseAppIds(teamId, env.MORRAL_BUNDLE_IDS, ["app.morral.ios"]);
	const gustonAppIds = parseAppIds(teamId, env.GUSTON_BUNDLE_IDS, ["dev.guston.sketch"]);

	return {
		applinks: {
			details: [
				{
					appIDs: dematrixedAppIds,
					components: [
						{
							"/": "/r/dematrixed/*",
							comment: "Dematrixed Universal Links",
						},
					],
				},
				{
					appIDs: morralAppIds,
					components: [
						{
							"/": "/r/morral/*",
							comment: "Morral Universal Links",
						},
					],
				},
				{
					appIDs: gustonAppIds,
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
