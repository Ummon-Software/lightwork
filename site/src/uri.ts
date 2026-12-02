export type AppKind = "dematrixed" | "morral" | "guston";
export type AllowedFragmentKind = "timestamp" | "moment" | "none";

export interface ParsedUniversalLink {
	app: AppKind;
	appDisplayName: string;
	accentColor: string;
	resourceKind: string;
	resourceLabel: string;
	canonicalPath: string;
	canonicalUrl: string;
	allowedFragmentKind: AllowedFragmentKind;
}

export const MAX_TIMESTAMP_MILLIS = 999 * 3_600_000 + 59 * 60_000 + 59 * 1_000 + 999;

/**
 * Validates `#t=<timestamp>` / `#m=<n>` fragments with exact parity to `crates/lightwork-uri`.
 */
export function isValidUniversalLinkFragment(kind: AllowedFragmentKind, hash: string): boolean {
	if (!hash || !hash.startsWith("#")) return false;
	if (kind === "moment") {
		const m = /^#m=(0|[1-9]\d*)$/.exec(hash);
		if (!m) return false;
		const val = Number(m[1]);
		return Number.isSafeInteger(val) && val >= 0 && val <= 0xffffffff;
	}
	if (kind === "timestamp") {
		if (!hash.startsWith("#t=")) return false;
		const raw = hash.slice(3);
		if (!raw) return false;
		const dot = raw.indexOf(".");
		let whole = raw;
		let fracMs = 0;
		if (dot >= 0) {
			whole = raw.slice(0, dot);
			const frac = raw.slice(dot + 1);
			if (!/^\d{1,3}$/.test(frac)) return false;
			fracMs = Number(frac) * (frac.length === 1 ? 100 : frac.length === 2 ? 10 : 1);
		}
		const parts = whole.split(":");
		if (parts.length < 1 || parts.length > 3) return false;
		for (const p of parts) {
			if (!/^\d+$/.test(p)) return false;
		}
		let totalSecs = 0;
		if (parts.length === 1) {
			totalSecs = Number(parts[0]);
		} else if (parts.length === 2) {
			const mins = Number(parts[0]);
			const secs = Number(parts[1]);
			if (secs >= 60) return false;
			totalSecs = mins * 60 + secs;
		} else {
			const hours = Number(parts[0]);
			const mins = Number(parts[1]);
			const secs = Number(parts[2]);
			if (mins >= 60 || secs >= 60) return false;
			totalSecs = hours * 3600 + mins * 60 + secs;
		}
		if (!Number.isSafeInteger(totalSecs)) return false;
		const millis = totalSecs * 1000 + fracMs;
		return Number.isSafeInteger(millis) && millis <= MAX_TIMESTAMP_MILLIS;
	}
	return false;
}

export type ParseLinkError =
	| "query_not_allowed"
	| "path_traversal"
	| "unknown_app"
	| "invalid_resource_id"
	| "invalid_path";

export type ParseLinkResult =
	| { ok: true; value: ParsedUniversalLink }
	| { ok: false; error: ParseLinkError };

const RESOURCE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

const APP_META: Record<AppKind, { displayName: string; accentColor: string }> = {
	dematrixed: {
		displayName: "Dematrixed",
		accentColor: "#FF5A1F",
	},
	morral: {
		displayName: "Morral",
		accentColor: "#F4B731",
	},
	guston: {
		displayName: "Guston Studio",
		accentColor: "#F2B3A8",
	},
};

function isValidId(value: string): boolean {
	return RESOURCE_ID_RE.test(value);
}

/**
 * Validates raw request path + search string against the exact canonical
 * Lightwork Universal Link grammar (`crates/lightwork-uri`).
 */
export function parseUniversalLinkPath(rawPathname: string, rawSearch: string): ParseLinkResult {
	if (rawSearch.length > 0) {
		return { ok: false, error: "query_not_allowed" };
	}
	if (rawPathname.includes("%") || rawPathname.includes("\\") || rawPathname.includes("\0")) {
		return { ok: false, error: "path_traversal" };
	}
	if (!rawPathname.startsWith("/r/")) {
		return { ok: false, error: "invalid_path" };
	}

	const relative = rawPathname.slice(3);
	if (!relative || relative.startsWith("/") || relative.endsWith("/") || relative.includes("//")) {
		return { ok: false, error: "invalid_path" };
	}

	const segments = relative.split("/");
	for (const seg of segments) {
		if (seg === "." || seg === "..") {
			return { ok: false, error: "path_traversal" };
		}
	}

	const appRaw = segments[0];
	if (appRaw !== "dematrixed" && appRaw !== "morral" && appRaw !== "guston") {
		return { ok: false, error: "unknown_app" };
	}

	const matched = matchResource(appRaw, segments);
	if (!matched.ok) return matched;

	const meta = APP_META[appRaw];
	return {
		ok: true,
		value: {
			app: appRaw,
			appDisplayName: meta.displayName,
			accentColor: meta.accentColor,
			resourceKind: matched.resourceKind,
			resourceLabel: matched.resourceLabel,
			canonicalPath: `/r/${relative}`,
			canonicalUrl: `https://lightwork.run/r/${relative}`,
			allowedFragmentKind: matched.allowedFragmentKind,
		},
	};
}

function matchResource(
	app: AppKind,
	segments: string[],
):
	| {
			ok: true;
			resourceKind: string;
			resourceLabel: string;
			allowedFragmentKind: AllowedFragmentKind;
	  }
	| { ok: false; error: ParseLinkError } {
	if (app === "dematrixed" && segments.length === 5 && segments[1] === "ws") {
		const [, , wsId, kind, itemId] = segments as [string, string, string, string, string];
		if (!isValidId(wsId) || !isValidId(itemId)) {
			return { ok: false, error: "invalid_resource_id" };
		}
		if (kind === "node") {
			return {
				ok: true,
				resourceKind: "node",
				resourceLabel: "Node",
				allowedFragmentKind: "none",
			};
		}
		if (kind === "view") {
			return {
				ok: true,
				resourceKind: "view",
				resourceLabel: "View",
				allowedFragmentKind: "none",
			};
		}
		if (kind === "review") {
			return {
				ok: true,
				resourceKind: "review",
				resourceLabel: "Review",
				allowedFragmentKind: "none",
			};
		}
		return { ok: false, error: "invalid_path" };
	}

	if (app === "morral" && segments.length === 5 && segments[1] === "bag") {
		const [, , bagId, kind, itemId] = segments as [string, string, string, string, string];
		if (!isValidId(bagId) || !isValidId(itemId)) {
			return { ok: false, error: "invalid_resource_id" };
		}
		if (kind === "pocket") {
			return {
				ok: true,
				resourceKind: "pocket",
				resourceLabel: "Pocket",
				allowedFragmentKind: "none",
			};
		}
		if (kind === "thing") {
			return {
				ok: true,
				resourceKind: "thing",
				resourceLabel: "Reference",
				allowedFragmentKind: "timestamp",
			};
		}
		if (kind === "review") {
			return {
				ok: true,
				resourceKind: "review",
				resourceLabel: "Review",
				allowedFragmentKind: "moment",
			};
		}
		return { ok: false, error: "invalid_path" };
	}

	if (app === "guston" && segments[1] === "studio") {
		if (segments.length === 5 && segments[3] === "painting") {
			const [, , studioId, , paintingId] = segments as [string, string, string, string, string];
			if (!isValidId(studioId) || !isValidId(paintingId)) {
				return { ok: false, error: "invalid_resource_id" };
			}
			return {
				ok: true,
				resourceKind: "painting",
				resourceLabel: "Painting",
				allowedFragmentKind: "none",
			};
		}
		if (segments.length === 7 && segments[3] === "sketchbook" && segments[5] === "page") {
			const [, , studioId, , bookId, , pageId] = segments as [
				string,
				string,
				string,
				string,
				string,
				string,
				string,
			];
			if (!isValidId(studioId) || !isValidId(bookId) || !isValidId(pageId)) {
				return { ok: false, error: "invalid_resource_id" };
			}
			return {
				ok: true,
				resourceKind: "sketchbook_page",
				resourceLabel: "Sketchbook Page",
				allowedFragmentKind: "none",
			};
		}
		if (segments.length === 7 && segments[3] === "graph" && segments[5] === "take") {
			const [, , studioId, , graphId, , takeId] = segments as [
				string,
				string,
				string,
				string,
				string,
				string,
				string,
			];
			if (!isValidId(studioId) || !isValidId(graphId) || !isValidId(takeId)) {
				return { ok: false, error: "invalid_resource_id" };
			}
			return {
				ok: true,
				resourceKind: "graph_take",
				resourceLabel: "Graph Take",
				allowedFragmentKind: "none",
			};
		}
	}

	return { ok: false, error: "invalid_path" };
}
