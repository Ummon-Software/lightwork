export interface IdEnv {
	DB: D1Database;
	ISSUER_ORIGIN?: string;
	KEY_ENCRYPTION_KEY?: string;
	SIGNING_KEY_ROTATE_MS?: string;
	SIGNING_KEY_VERIFY_GRACE_MS?: string;

	GITHUB_CLIENT_ID?: string;
	GITHUB_CLIENT_SECRET?: string;
	GITHUB_AUTHORIZE_URL?: string;
	GITHUB_TOKEN_URL?: string;
	GITHUB_API_BASE?: string;

	GOOGLE_CLIENT_ID?: string;
	GOOGLE_CLIENT_SECRET?: string;
	GOOGLE_AUTHORIZE_URL?: string;
	GOOGLE_TOKEN_URL?: string;
	GOOGLE_JWKS_URL?: string;
	GOOGLE_ISSUER?: string;

	APPLE_CLIENT_ID?: string;
	APPLE_CLIENT_SECRET?: string;
	APPLE_TEAM_ID?: string;
	APPLE_KEY_ID?: string;
	APPLE_PRIVATE_KEY_PEM?: string;
	APPLE_AUTHORIZE_URL?: string;
	APPLE_TOKEN_URL?: string;
	APPLE_JWKS_URL?: string;
	APPLE_ISSUER?: string;
}

export function resolveIssuer(request: Request, env: IdEnv): string {
	const configured = env.ISSUER_ORIGIN?.trim();
	const raw = configured || new URL(request.url).origin;
	return raw.replace(/\/+$/, "");
}

export function cleanNul(s: string): string {
	return s.replace(/\0/g, "");
}

export function hasControlChars(s: string): boolean {
	for (let i = 0; i < s.length; i++) {
		const code = s.charCodeAt(i);
		if (code < 0x20 || code === 0x7f) return true;
	}
	return false;
}

export function jsonResponse(
	data: unknown,
	status = 200,
	extraHeaders?: Record<string, string>,
): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
			pragma: "no-cache",
			...extraHeaders,
		},
	});
}

export function oauthError(
	error: string,
	description: string,
	status = 400,
	extraHeaders?: Record<string, string>,
): Response {
	return jsonResponse({ error, error_description: description }, status, extraHeaders);
}
