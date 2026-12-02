import type { UpstreamProvider } from "./upstream.ts";

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

const PROVIDER_LABELS: Record<UpstreamProvider, string> = {
	github: "Continue with GitHub",
	google: "Continue with Google",
	apple: "Continue with Apple",
};

export function renderProviderChooserHtml(
	clientName: string,
	requestId: string,
	providers: UpstreamProvider[],
): Response {
	const safeClient = escapeHtml(clientName);
	const safeReqId = encodeURIComponent(requestId);
	const buttons =
		providers.length > 0
			? providers
					.map(
						(p) =>
							`<a class="btn" href="/oauth/authorize/provider?request_id=${safeReqId}&amp;provider=${p}">${PROVIDER_LABELS[p]}</a>`,
					)
					.join("\n")
			: `<p class="muted">No upstream sign-in providers are configured on this server.</p>`;

	const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Sign in to ${safeClient} — Lightwork</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #000; color: #fff; font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    main { width: min(380px, 90vw); padding: 32px; border: 1px solid #222; border-radius: 12px; background: #0a0a0a; }
    h1 { margin: 0 0 8px; font-size: 20px; font-weight: 600; }
    p { margin: 0 0 24px; color: #a1a1aa; font-size: 14px; }
    .stack { display: flex; flex-direction: column; gap: 10px; }
    .btn { display: block; text-align: center; padding: 12px 16px; border-radius: 8px; border: 1px solid #333; background: #141414; color: #fff; text-decoration: none; font-weight: 500; }
    .btn:hover { background: #1f1f1f; border-color: #555; }
    .bar { height: 2px; margin-bottom: 20px; background: linear-gradient(90deg, #FF5A1F 0%, #F2B3A8 50%, #F4B731 100%); }
    .muted { color: #71717a; margin: 0; }
  </style>
</head>
<body>
  <main>
    <div class="bar"></div>
    <h1>Sign in with Lightwork</h1>
    <p>Continue to <strong>${safeClient}</strong> using your Lightwork identity.</p>
    <div class="stack">
      ${buttons}
    </div>
  </main>
</body>
</html>`;

	return new Response(html, {
		status: 200,
		headers: {
			"content-type": "text/html; charset=utf-8",
			"cache-control": "no-store",
			"x-frame-options": "DENY",
			"content-security-policy":
				"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
		},
	});
}
