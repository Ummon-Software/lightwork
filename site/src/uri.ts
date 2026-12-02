export type AppKind = "dematrixed" | "morral" | "guston";
export type AllowedFragmentKind = "timestamp" | "moment" | "none";

export interface ParsedUniversalLink {
	app: AppKind;
	appDisplayName: string;
	accentColor: string;
	resourceKind: string;
	resourceLabel: string;
	canonicalPath: string;
	/** App-specific native scheme handoff URL (never the shared lightwork:// alias). */
	nativeUrl: string;
	allowedFragmentKind: AllowedFragmentKind;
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

const APP_META: Record<AppKind, { displayName: string; accentColor: string; scheme: string }> = {
	dematrixed: {
		displayName: "Dematrixed",
		accentColor: "#FF5A1F",
		scheme: "dematrixed",
	},
	morral: {
		displayName: "Morral",
		accentColor: "#F4B731",
		scheme: "morral",
	},
	guston: {
		displayName: "Guston Studio",
		accentColor: "#F2B3A8",
		scheme: "guston",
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
	const appRelativePath = segments.slice(1).join("/");
	return {
		ok: true,
		value: {
			app: appRaw,
			appDisplayName: meta.displayName,
			accentColor: meta.accentColor,
			resourceKind: matched.resourceKind,
			resourceLabel: matched.resourceLabel,
			canonicalPath: `/r/${relative}`,
			nativeUrl: `${meta.scheme}://r/${appRelativePath}`,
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
