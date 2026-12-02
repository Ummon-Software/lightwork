import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "lightwork-id",
		compatibilityDate: "2026-11-23",
		entrypoint,
		env: {
			DB: bindings.d1({ name: "lightwork-id" }),
			ISSUER_ORIGIN: bindings.text("https://id.lightwork.run"),
			DEV_AUTH_ENABLED: bindings.text("false"),
		},
	},
});
