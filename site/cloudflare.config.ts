import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "lightwork-site",
		compatibilityDate: "2026-11-23",
		entrypoint,
		env: {
			APPLE_TEAM_ID: bindings.text("H4UDB4TV86"),
			DEMATRIXED_BUNDLE_IDS: bindings.text("com.ummon.dematrixed,com.dematrixed.app"),
			MORRAL_BUNDLE_IDS: bindings.text("app.morral.ios"),
			GUSTON_BUNDLE_IDS: bindings.text("dev.guston.sketch"),
		},
	},
});
