import type { IdEnv } from "./env.ts";

export interface OAuthClient {
	clientId: string;
	name: string;
	clientSecretHash: string | null;
	redirectUris: string[];
	allowLoopback: boolean;
	enabled: boolean;
}

interface RawClientRow {
	client_id: string;
	name: string;
	client_secret_hash: string | null;
	redirect_uris_json: string;
	allow_loopback: number;
	enabled: number;
}

const ALLOWED_SCOPES = new Set(["openid", "profile", "email"]);

export async function findOAuthClient(env: IdEnv, clientId: string): Promise<OAuthClient | null> {
	const id = clientId.trim();
	if (!id || id.length > 128) return null;
	const row = await env.DB.prepare(
		`SELECT client_id, name, client_secret_hash, redirect_uris_json, allow_loopback, enabled
		 FROM oauth_clients
		 WHERE client_id = ?`,
	)
		.bind(id)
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
		clientSecretHash: row.client_secret_hash,
		redirectUris,
		allowLoopback: row.allow_loopback === 1,
		enabled: row.enabled === 1,
	};
}

export function isLoopbackRedirectUri(uri: string): boolean {
	let parsed: URL;
	try {
		parsed = new URL(uri);
	} catch {
		return false;
	}
	if (parsed.protocol !== "http:") return false;
	if (
		parsed.hostname !== "127.0.0.1" &&
		parsed.hostname !== "localhost" &&
		parsed.hostname !== "[::1]"
	) {
		return false;
	}
	if (parsed.username || parsed.password || parsed.hash) return false;
	if (!/^\d+$/.test(parsed.port)) return false;
	const port = Number(parsed.port);
	return port >= 1 && port <= 65535;
}

export function isRedirectUriAllowed(client: OAuthClient, uri: string): boolean {
	if (!uri || uri.length > 2048 || uri.includes("#")) return false;
	if (client.redirectUris.includes(uri)) return true;
	return client.allowLoopback && isLoopbackRedirectUri(uri);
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

export function isValidCodeChallenge(challenge: string): boolean {
	return /^[A-Za-z0-9_-]{43,128}$/.test(challenge);
}

export function isValidCodeVerifier(verifier: string): boolean {
	return /^[A-Za-z0-9._~-]{43,128}$/.test(verifier);
}
