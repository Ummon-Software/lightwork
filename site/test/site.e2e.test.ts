import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";
import { FRAGMENT_HANDOFF_SCRIPT } from "../src/html.ts";
import worker from "../src/index.ts";
import { isValidUniversalLinkFragment } from "../src/uri.ts";

describe("lightwork.run Universal Links Worker", () => {
	it("serves apple-app-site-association with real signed bundle IDs and configurable Team ID", async () => {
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
			appIDs: ["H4UDB4TV86.com.ummon.dematrixed", "H4UDB4TV86.com.dematrixed.app"],
			components: [{ "/": "/r/dematrixed/*" }],
		});
		expect(aasa.applinks.details[1]).toMatchObject({
			appIDs: ["H4UDB4TV86.app.morral.ios"],
			components: [{ "/": "/r/morral/*" }],
		});
		expect(aasa.applinks.details[2]).toMatchObject({
			appIDs: ["H4UDB4TV86.dev.guston.sketch"],
			components: [{ "/": "/r/guston/*" }],
		});

		const customResp = await worker.fetch(
			new Request("https://lightwork.run/.well-known/apple-app-site-association"),
			{
				APPLE_TEAM_ID: "ABC123XYZ9",
				GUSTON_BUNDLE_IDS: "dev.guston.sketch,studio.guston.mac",
			},
		);
		const custom = (await customResp.json()) as {
			applinks: { details: Array<{ appIDs: string[] }> };
		};
		expect(custom.applinks.details[2]!.appIDs).toEqual([
			"ABC123XYZ9.dev.guston.sketch",
			"ABC123XYZ9.studio.guston.mac",
		]);
	});

	it("renders canonical fallback HTML with Copy link and zero unroutable custom scheme URLs", async () => {
		const validRoutes: Array<[string, string, string]> = [
			["/r/dematrixed/ws/ws-1/node/node-2", "Dematrixed", "none"],
			["/r/dematrixed/ws/ws-1/view/view-2", "Dematrixed", "none"],
			["/r/dematrixed/ws/ws-1/review/rev-2", "Dematrixed", "none"],
			["/r/morral/bag/bag-1/pocket/p-2", "Morral", "none"],
			["/r/morral/bag/bag-1/thing/t-2", "Morral", "timestamp"],
			["/r/morral/bag/bag-1/review/r-2", "Morral", "moment"],
			["/r/guston/studio/st-1/painting/pt-2", "Guston Studio", "none"],
			["/r/guston/studio/st-1/sketchbook/bk-2/page/pg-3", "Guston Studio", "none"],
			["/r/guston/studio/st-1/graph/gr-2/take/tk-3", "Guston Studio", "none"],
		];

		const digest = await crypto.subtle.digest(
			"SHA-256",
			new TextEncoder().encode(FRAGMENT_HANDOFF_SCRIPT),
		);
		let bin = "";
		for (const b of new Uint8Array(digest)) bin += String.fromCharCode(b);
		const expectedCspHash = `sha256-${btoa(bin)}`;

		for (const [path, appName, fragKind] of validRoutes) {
			const resp = await SELF.fetch(`https://lightwork.run${path}`);
			expect(resp.status).toBe(200);
			expect(resp.headers.get("content-type")).toContain("text/html");
			expect(resp.headers.get("cache-control")).toBe("no-store");
			expect(resp.headers.get("x-robots-tag")).toBe("noindex, nofollow");
			expect(resp.headers.get("content-security-policy")).toContain(
				`script-src '${expectedCspHash}'`,
			);
			const html = await resp.text();
			expect(html).toContain(appName);
			expect(html).toContain(`data-frag-kind="${fragKind}"`);
			expect(html).toContain(`>https://lightwork.run${path}</code>`);
			expect(html).toContain('id="copy-link"');
			expect(html).not.toContain("lightwork://");
			expect(html).not.toContain("dematrixed://");
			expect(html).not.toContain("morral://");
			expect(html).not.toContain("guston://");
			expect(html).toContain(FRAGMENT_HANDOFF_SCRIPT);
		}
	});

	it("validates #t= and #m= fragments with exact crates/lightwork-uri parity", () => {
		expect(isValidUniversalLinkFragment("timestamp", "#t=00:14.2")).toBe(true);
		expect(isValidUniversalLinkFragment("timestamp", "#t=1000000")).toBe(true);
		expect(isValidUniversalLinkFragment("timestamp", "#t=999:59:59.999")).toBe(true);
		expect(isValidUniversalLinkFragment("timestamp", "#t=00:60")).toBe(false);
		expect(isValidUniversalLinkFragment("timestamp", "#t=3600000")).toBe(false);
		expect(isValidUniversalLinkFragment("timestamp", "#t=14.")).toBe(false);
		expect(isValidUniversalLinkFragment("timestamp", "#m=3")).toBe(false);

		expect(isValidUniversalLinkFragment("moment", "#m=0")).toBe(true);
		expect(isValidUniversalLinkFragment("moment", "#m=3")).toBe(true);
		expect(isValidUniversalLinkFragment("moment", "#m=4294967295")).toBe(true);
		expect(isValidUniversalLinkFragment("moment", "#m=03")).toBe(false);
		expect(isValidUniversalLinkFragment("moment", "#m=4294967296")).toBe(false);
		expect(isValidUniversalLinkFragment("none", "#t=00:14.2")).toBe(false);
		expect(isValidUniversalLinkFragment("none", "#m=3")).toBe(false);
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
