import type { ParsedUniversalLink } from "./uri.ts";

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

/**
 * Static client-side script that validates `window.location.hash` with exact
 * parity to `crates/lightwork-uri` (`#t=` MediaTimestamp up to 999:59:59.999 or
 * `#m=` u32 moment), preserves valid fragments on the displayed canonical
 * `https://lightwork.run/r/...` link, and wires the Copy Link button.
 */
export const FRAGMENT_HANDOFF_SCRIPT = `(function(){var el=document.getElementById("canonical-url");var btn=document.getElementById("copy-link");if(!el)return;var k=el.getAttribute("data-frag-kind");var h=window.location.hash||"";function ok(k,h){if(!h||h.charAt(0)!=="#")return false;if(k==="moment"){var m=/^#m=(0|[1-9]\\d*)$/.exec(h);if(!m)return false;var n=Number(m[1]);return Number.isSafeInteger(n)&&n>=0&&n<=4294967295;}if(k==="timestamp"){if(h.slice(0,3)!=="#t=")return false;var raw=h.slice(3);if(!raw)return false;var d=raw.indexOf(".");var w=raw;var fms=0;if(d>=0){w=raw.slice(0,d);var f=raw.slice(d+1);if(!/^\\d{1,3}$/.test(f))return false;fms=Number(f)*(f.length===1?100:f.length===2?10:1);}var p=w.split(":");if(p.length<1||p.length>3)return false;for(var i=0;i<p.length;i++){if(!/^\\d+$/.test(p[i]))return false;}var s=0;if(p.length===1){s=Number(p[0]);}else if(p.length===2){var mi=Number(p[0]);var sc=Number(p[1]);if(sc>=60)return false;s=mi*60+sc;}else{var hr=Number(p[0]);var mi2=Number(p[1]);var sc2=Number(p[2]);if(mi2>=60||sc2>=60)return false;s=hr*3600+mi2*60+sc2;}if(!Number.isSafeInteger(s))return false;var ms=s*1000+fms;return Number.isSafeInteger(ms)&&ms<=3599999999;}return false;}if(ok(k,h)){el.textContent=(el.textContent||"")+h;}if(btn&&navigator.clipboard){btn.addEventListener("click",function(){navigator.clipboard.writeText(el.textContent||"").then(function(){btn.textContent="Copied";setTimeout(function(){btn.textContent="Copy link";},1500);});});}})();`;

let cachedScriptHashPromise: Promise<string> | null = null;

async function getFragmentScriptCspHash(): Promise<string> {
	if (!cachedScriptHashPromise) {
		cachedScriptHashPromise = (async () => {
			const digest = await crypto.subtle.digest(
				"SHA-256",
				new TextEncoder().encode(FRAGMENT_HANDOFF_SCRIPT),
			);
			let bin = "";
			for (const b of new Uint8Array(digest)) bin += String.fromCharCode(b);
			return `sha256-${btoa(bin)}`;
		})();
	}
	return cachedScriptHashPromise;
}

export async function renderUniversalLinkFallback(link: ParsedUniversalLink): Promise<Response> {
	const safeApp = escapeHtml(link.appDisplayName);
	const safeLabel = escapeHtml(link.resourceLabel);
	const safeCanonical = escapeHtml(link.canonicalUrl);
	const accent = link.accentColor;
	const scriptHash = await getFragmentScriptCspHash();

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
    main { width: min(460px, 90vw); padding: 32px; border: 1px solid #222; border-radius: 12px; background: #0a0a0a; }
    .accent { height: 3px; width: 48px; border-radius: 2px; background: ${accent}; margin-bottom: 20px; }
    h1 { margin: 0 0 8px; font-size: 20px; font-weight: 600; }
    p { margin: 0 0 18px; color: #a1a1aa; font-size: 14px; }
    .uri { display: block; padding: 10px 12px; margin-bottom: 16px; border: 1px solid #262626; border-radius: 8px; background: #111; color: #e4e4e7; font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
    .cta { display: inline-block; padding: 10px 16px; border: 0; border-radius: 8px; background: #fff; color: #000; font: 600 14px/1.2 inherit; cursor: pointer; }
    .cta:hover { background: #e4e4e7; }
    .note { margin: 18px 0 0; font-size: 12px; color: #71717a; }
  </style>
</head>
<body>
  <main>
    <div class="accent"></div>
    <h1>Open ${safeLabel} in ${safeApp}</h1>
    <p>This Lightwork Universal Link opens directly in ${safeApp} when installed. Private content is never previewed on the web.</p>
    <code id="canonical-url" class="uri" data-frag-kind="${link.allowedFragmentKind}">${safeCanonical}</code>
    <button id="copy-link" class="cta" type="button">Copy link</button>
    <p class="note">Copy this link and paste it inside ${safeApp}, or install ${safeApp} from lightwork.run.</p>
  </main>
  <script>${FRAGMENT_HANDOFF_SCRIPT}</script>
</body>
</html>`;

	return new Response(html, {
		status: 200,
		headers: {
			"content-type": "text/html; charset=utf-8",
			"cache-control": "no-store",
			"x-robots-tag": "noindex, nofollow",
			"referrer-policy": "no-referrer",
			"x-frame-options": "DENY",
			"content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src '${scriptHash}'; base-uri 'none'; frame-ancestors 'none'`,
		},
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
