import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";
import worker from "../src/index.ts";

describe("lightwork.run Universal Links Worker", () => {
	it("serves apple-app-site-association with configurable Apple Team ID", async () => {
		const resp = await SELF.fetch("https://lightwork.run/.well-known/apple-app-site-association");
		expect(resp.status).toBe(200);
		expect(resp.headers.get("content-type")).toContain("application/json");
		const aasa = (await resp.json()) as {
			applinks: {
				details: Array<{
					appIDs: string[];
					components: Array<{ "/": string }>;
				}>;
			};
		};
		expect(aasa.applinks.details).toHaveLength(3);
		expect(aasa.applinks.details[0]).toMatchObject({
			appIDs: ["TEAMID0000.com.dematrixed.app"],
			components: [{ "/": "/r/dematrixed/*" }],
		});
		expect(aasa.applinks.details[1]).toMatchObject({
			appIDs: ["TEAMID0000.app.morral.ios"],
			components: [{ "/": "/r/morral/*" }],
		});
		expect(aasa.applinks.details[2]).toMatchObject({
			appIDs: ["TEAMID0000.studio.guston.app"],
			components: [{ "/": "/r/guston/*" }],
		});

		const customResp = await worker.fetch(
			new Request("https://lightwork.run/.well-known/apple-app-site-association"),
			{
				APPLE_TEAM_ID: "ABC123XYZ9",
				GUSTON_BUNDLE_ID: "run.lightwork.guston",
			},
		);
		const custom = (await customResp.json()) as {
			applinks: { details: Array<{ appIDs: string[] }> };
		};
		expect(custom.applinks.details[2]!.appIDs).toEqual(["ABC123XYZ9.run.lightwork.guston"]);
	});

	it("renders safe fallback HTML for all valid canonical Universal Link routes", async () => {
		const validRoutes: Array<[string, string, string]> = [
			[
				"/r/dematrixed/ws/ws-1/node/node-2",
				"Dematrixed",
				"lightwork://dematrixed/ws/ws-1/node/node-2",
			],
			[
				"/r/dematrixed/ws/ws-1/view/view-2",
				"Dematrixed",
				"lightwork://dematrixed/ws/ws-1/view/view-2",
			],
			[
				"/r/dematrixed/ws/ws-1/review/rev-2",
				"Dematrixed",
				"lightwork://dematrixed/ws/ws-1/review/rev-2",
			],
			["/r/morral/bag/bag-1/pocket/p-2", "Morral", "lightwork://morral/bag/bag-1/pocket/p-2"],
			["/r/morral/bag/bag-1/thing/t-2", "Morral", "lightwork://morral/bag/bag-1/thing/t-2"],
			["/r/morral/bag/bag-1/review/r-2", "Morral", "lightwork://morral/bag/bag-1/review/r-2"],
			[
				"/r/guston/studio/st-1/painting/pt-2",
				"Guston Studio",
				"lightwork://guston/studio/st-1/painting/pt-2",
			],
			[
				"/r/guston/studio/st-1/sketchbook/bk-2/page/pg-3",
				"Guston Studio",
				"lightwork://guston/studio/st-1/sketchbook/bk-2/page/pg-3",
			],
			[
				"/r/guston/studio/st-1/graph/gr-2/take/tk-3",
				"Guston Studio",
				"lightwork://guston/studio/st-1/graph/gr-2/take/tk-3",
			],
		];

		for (const [path, appName, alias] of validRoutes) {
			const resp = await SELF.fetch(`https://lightwork.run${path}`);
			expect(resp.status).toBe(200);
			expect(resp.headers.get("content-type")).toContain("text/html");
			expect(resp.headers.get("cache-control")).toBe("no-store");
			expect(resp.headers.get("x-robots-tag")).toBe("noindex, nofollow");
			const html = await resp.text();
			expect(html).toContain(appName);
			expect(html).toContain(`href="${alias}"`);
		}
	});

	it("rejects unknown apps, malformed IDs, traversal, and query smuggling", async () => {
		const invalidUrls = [
			"https://lightwork.run/r/unknown/ws/w1/node/n1",
			"https://lightwork.run/r/dematrixed/ws/w1/node/n1?extra=1",
			"https://lightwork.run/r/dematrixed/ws/%2e%2e/node/n1",
			"https://lightwork.run/r/guston/studio/s1/painting/bad.id",
			"https://lightwork.run/r/guston/studio/s1/painting/p1/",
			"https://lightwork.run/r/morral/bag/b1/unknown/x1",
		];

		for (const url of invalidUrls) {
			const resp = await SELF.fetch(url);
			expect(resp.status).toBeGreaterThanOrEqual(400);
			expect(resp.status).toBeLessThan(500);
		}
	});

	it("serves landing page and health check", async () => {
		const root = await SELF.fetch("https://lightwork.run/");
		expect(root.status).toBe(200);
		expect(await root.text()).toContain("Lightwork");

		const health = await SELF.fetch("https://lightwork.run/health");
		expect(health.status).toBe(200);
		expect(await health.json()).toEqual({ ok: true, service: "lightwork-site" });
	});
});
