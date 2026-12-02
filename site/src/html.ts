import type { ParsedUniversalLink } from "./uri.ts";

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

const SECURITY_HEADERS: Record<string, string> = {
	"content-type": "text/html; charset=utf-8",
	"cache-control": "no-store",
	"x-robots-tag": "noindex, nofollow",
	"referrer-policy": "no-referrer",
	"x-frame-options": "DENY",
	"content-security-policy":
		"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
};

export function renderUniversalLinkFallback(link: ParsedUniversalLink): Response {
	const safeApp = escapeHtml(link.appDisplayName);
	const safeLabel = escapeHtml(link.resourceLabel);
	const safeAlias = escapeHtml(link.aliasUrl);
	const accent = link.accentColor;

	const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Open ${safeLabel} in ${safeApp} — Lightwork</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #000; color: #fff; font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    main { width: min(420px, 90vw); padding: 32px; border: 1px solid #222; border-radius: 12px; background: #0a0a0a; }
    .accent { height: 3px; width: 48px; border-radius: 2px; background: ${accent}; margin-bottom: 20px; }
    h1 { margin: 0 0 8px; font-size: 20px; font-weight: 600; }
    p { margin: 0 0 20px; color: #a1a1aa; font-size: 14px; }
    .cta { display: inline-block; padding: 11px 18px; border-radius: 8px; background: #fff; color: #000; text-decoration: none; font-weight: 600; }
    .cta:hover { background: #e4e4e7; }
    .note { margin-top: 20px; font-size: 12px; color: #71717a; }
  </style>
</head>
<body>
  <main>
    <div class="accent"></div>
    <h1>Open ${safeLabel} in ${safeApp}</h1>
    <p>This Lightwork Universal Link opens directly in ${safeApp} when installed. Private content is never previewed on the web.</p>
    <a class="cta" href="${safeAlias}">Open in ${safeApp}</a>
    <p class="note">If ${safeApp} did not launch automatically, install it from lightwork.run or copy this link and paste it directly inside the app.</p>
  </main>
</body>
</html>`;

	return new Response(html, {
		status: 200,
		headers: SECURITY_HEADERS,
	});
}

export function renderLandingPage(): Response {
	const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Lightwork</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #000; color: #fff; font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    main { width: min(560px, 90vw); padding: 40px 32px; }
    .trails { height: 2px; background: linear-gradient(90deg, #FF5A1F 0%, #F2B3A8 50%, #F4B731 100%); margin-bottom: 24px; }
    h1 { margin: 0 0 12px; font-size: 28px; letter-spacing: -0.02em; }
    p { margin: 0 0 24px; color: #a1a1aa; }
    ul { list-style: none; padding: 0; margin: 0; display: grid; gap: 10px; }
    li { padding: 12px 14px; border: 1px solid #222; border-radius: 8px; display: flex; justify-content: space-between; align-items: center; }
    .dot { width: 8px; height: 8px; border-radius: 999px; display: inline-block; margin-right: 10px; }
  </style>
</head>
<body>
  <main>
    <div class="trails"></div>
    <h1>Lightwork</h1>
    <p>Creative and agentic tools united by shared identity and Universal Links.</p>
    <ul>
      <li><span><span class="dot" style="background:#FF5A1F"></span>Dematrixed</span><span>Structure &amp; Ops</span></li>
      <li><span><span class="dot" style="background:#F2B3A8"></span>Guston Studio</span><span>Creation &amp; DAG</span></li>
      <li><span><span class="dot" style="background:#F4B731"></span>Morral</span><span>Input &amp; Critique</span></li>
    </ul>
  </main>
</body>
</html>`;

	return new Response(html, {
		status: 200,
		headers: {
			"content-type": "text/html; charset=utf-8",
			"cache-control": "public, max-age=300",
			"content-security-policy":
				"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
		},
	});
}
