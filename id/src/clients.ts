import { hasControlChars, type IdEnv } from "./env.ts";

export type ClientType = "public" | "confidential";

export interface OAuthClient {
	clientId: string;
	name: string;
	clientType: ClientType;
	clientSecretHash: string | null;
	redirectUris: string[];
	allowLoopback: boolean;
	enabled: boolean;
}

interface RawClientRow {
	client_id: string;
	name: string;
	client_type: string;
	client_secret_hash: string | null;
	redirect_uris_json: string;
	allow_loopback: number;
	enabled: number;
}

const ALLOWED_SCOPES = new Set(["openid", "profile", "email"]);

export async function findOAuthClient(env: IdEnv, clientId: string): Promise<OAuthClient | null> {
	if (!clientId || clientId.length > 128 || hasControlChars(clientId)) {
		return null;
	}
	const row = await env.DB.prepare(
		`SELECT client_id, name, client_type, client_secret_hash,
		        redirect_uris_json, allow_loopback, enabled
		 FROM oauth_clients
		 WHERE client_id = ?`,
	)
		.bind(clientId)
		.first<RawClientRow>();
	if (!row || row.enabled !== 1) return null;

	let redirectUris: string[] = [];
	try {
		const parsed = JSON.parse(row.redirect_uris_json) as unknown;
		if (Array.isArray(parsed)) {
			redirectUris = parsed.filter((v): v is string => typeof v === "string");
		}
	} catch {
		redirectUris = [];
	}

	return {
		clientId: row.client_id,
		name: row.name,
		clientType: row.client_type === "confidential" ? "confidential" : "public",
		clientSecretHash: row.client_secret_hash,
		redirectUris,
		allowLoopback: row.allow_loopback === 1,
		enabled: row.enabled === 1,
	};
}

/**
 * RFC 8252 §8.4 / RFC 9700 §4.1.3 loopback matching:
 * Allows varying ONLY the ephemeral TCP port for IP-literal loopback callbacks
 * (`127.0.0.1` or `[::1]`) while strictly matching a registered scheme+host+path
 * with zero query string, fragment, userinfo, or path traversal.
 */
function matchesRegisteredLoopback(client: OAuthClient, uri: string): boolean {
	if (uri.includes("?") || uri.includes("#") || uri.includes("\\") || uri.includes("%")) {
		return false;
	}
	let parsed: URL;
	try {
		parsed = new URL(uri);
	} catch {
		return false;
	}
	if (parsed.protocol !== "http:") return false;
	if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "[::1]") {
		return false;
	}
	if (parsed.username || parsed.password || parsed.search || parsed.hash) {
		return false;
	}
	if (!/^\d+$/.test(parsed.port)) return false;
	const port = Number(parsed.port);
	if (port < 1 || port > 65535) return false;

	// Ensure the raw authority+path was not rewritten by URL dot-segment collapsing.
	const reconstructed = `http://${parsed.hostname}:${parsed.port}${parsed.pathname}`;
	if (reconstructed !== uri) return false;

	const portlessCanonical = `http://${parsed.hostname}${parsed.pathname}`;
	return client.redirectUris.includes(portlessCanonical);
}

export function isRedirectUriAllowed(client: OAuthClient, uri: string): boolean {
	if (
		!uri ||
		uri.length > 2048 ||
		hasControlChars(uri) ||
		uri.includes("#") ||
		uri !== uri.trim()
	) {
		return false;
	}
	// Exact registered callback URI (excluding portless loopback templates).
	if (
		client.redirectUris.includes(uri) &&
		!uri.startsWith("http://127.0.0.1/") &&
		!uri.startsWith("http://[::1]/")
	) {
		return true;
	}
	return client.allowLoopback && matchesRegisteredLoopback(client, uri);
}

export function normalizeScopes(rawScope: string): string | null {
	const parts = rawScope
		.trim()
		.split(/\s+/)
		.filter((s) => s.length > 0);
	if (parts.length === 0) return null;
	const seen = new Set<string>();
	for (const part of parts) {
		if (!ALLOWED_SCOPES.has(part)) return null;
		seen.add(part);
	}
	if (!seen.has("openid")) return null;
	const ordered = ["openid", "profile", "email"].filter((s) => seen.has(s));
	return ordered.join(" ");
}

/** Canonical base64url-encoded SHA-256 digest is always exactly 43 characters. */
export function isValidS256CodeChallenge(challenge: string): boolean {
	return /^[A-Za-z0-9_-]{43}$/.test(challenge);
}

export function isValidCodeVerifier(verifier: string): boolean {
	return /^[A-Za-z0-9._~-]{43,128}$/.test(verifier);
}
