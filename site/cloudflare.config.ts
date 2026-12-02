import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "lightwork-site",
		compatibilityDate: "2026-11-23",
		entrypoint,
		env: {
			APPLE_TEAM_ID: bindings.text("TEAMID0000"),
			DEMATRIXED_BUNDLE_ID: bindings.text("com.dematrixed.app"),
			MORRAL_BUNDLE_ID: bindings.text("app.morral.ios"),
			GUSTON_BUNDLE_ID: bindings.text("studio.guston.app"),
		},
	},
});
