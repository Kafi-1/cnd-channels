/**
 * cnd-channels — named HLS endpoints backed by Cloudflare KV.
 *
 * GET  /channels/:slug/index.m3u8
 * GET  /channels/:slug/proxy?url=<absolute-url>
 * POST /admin/channels/:slug  { "url": "https://origin/master.m3u8" }
 * DELETE /admin/channels/:slug
 *
 * Admin routes require Authorization: Bearer <ADMIN_TOKEN>.
 */
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,HEAD,POST,DELETE,OPTIONS",
  "access-control-allow-headers": "Content-Type,Authorization,Range",
  "access-control-expose-headers": "Content-Length,Content-Range,Accept-Ranges",
};

function response(body, status = 200, headers = {}) {
  return new Response(body, { status, headers: { ...cors, ...headers } });
}
function slugOk(s) { return /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(s); }
function absoluteHttpUrl(value) {
  try { const u = new URL(value); return ["http:", "https:"].includes(u.protocol) ? u : null; }
  catch { return null; }
}
function proxyUrl(slug, url) {
  return `/channels/${slug}/proxy?url=${encodeURIComponent(url)}`;
}
function playlistHosts(text, sourceUrl) {
  const hosts = new Set();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const values = trimmed.startsWith("#")
      ? [...trimmed.matchAll(/URI="([^"]+)"/g)].map((m) => m[1])
      : [trimmed];
    for (const value of values) {
      try {
        const resolved = new URL(value, sourceUrl);
        if (["http:", "https:"].includes(resolved.protocol)) hosts.add(resolved.hostname.toLowerCase());
      } catch {}
    }
  }
  return [...hosts];
}
function rewritePlaylist(text, sourceUrl, slug) {
  return text.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith("#")) {
      return line.replace(/URI="([^"]+)"/g, (_m, uri) => {
        const absolute = absoluteHttpUrl(new URL(uri, sourceUrl).href);
        return absolute ? `URI="${proxyUrl(slug, absolute.href)}"` : `URI="${uri}"`;
      });
    }
    const absolute = absoluteHttpUrl(new URL(trimmed, sourceUrl).href);
    return absolute ? proxyUrl(slug, absolute.href) : line;
  }).join("\n");
}
async function upstreamFetch(request, url, env) {
  const headers = new Headers();
  for (const name of ["range", "if-range", "if-none-match", "if-modified-since"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set("user-agent", "Mozilla/5.0 (compatible; KaFiChannels/1.0)");
  const upstreamRequest = new Request(url, { method: request.method === "HEAD" ? "HEAD" : "GET", headers, redirect: "follow" });
  let upstream;
  if (env.CHANNEL_PROXY) {
    const internal = new Request(`https://channels-proxy.internal/fetch?url=${encodeURIComponent(url)}`, upstreamRequest);
    upstream = await env.CHANNEL_PROXY.fetch(internal);
  } else {
    upstream = await fetch(upstreamRequest);
  }
  const out = new Headers();
  for (const name of ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified", "cache-control"]) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  out.set("cache-control", out.get("cache-control") || "public, max-age=5");
  return new Response(upstream.body, { status: upstream.status, headers: { ...Object.fromEntries(out), ...cors } });
}

const adminPage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>KaFi CND · Channel Manager</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#0b1511;color:#edf5ef;font:15px system-ui,sans-serif;min-height:100vh;display:grid;place-items:center;padding:20px}
main{width:min(100%,520px);background:#13231b;border:1px solid #294333;border-radius:18px;padding:24px;box-shadow:0 18px 60px #0006}
h1{margin:0 0 6px;font-size:25px}p{color:#a9bdaf;margin:0 0 22px}.tag{color:#d6b85c}
label{display:block;margin:16px 0 7px;color:#c5d6ca}input{width:100%;padding:13px;border-radius:10px;border:1px solid #365442;background:#0b1511;color:#fff;font:inherit}
button{width:100%;margin-top:20px;padding:14px;border:0;border-radius:10px;background:#d6b85c;color:#142017;font-weight:750;font-size:15px}
#result{margin-top:18px;white-space:pre-wrap;overflow-wrap:anywhere;color:#cde8d4}small{display:block;color:#91a99a;margin-top:14px}
</style></head><body><main>
<h1><span class="tag">KaFi</span> CND Manager</h1><p>Add or update a named HLS channel on your CND Worker.</p>
<form id="f">
<label>Admin token</label><input id="token" type="password" autocomplete="off" required placeholder="Paste ADMIN_TOKEN">
<label>Channel slug</label><input id="slug" value="star-jalsha" pattern="[a-z0-9]+([-][a-z0-9]+)*" required>
<label>Original HTTP/HTTPS stream URL</label><input id="stream" type="url" required value="https://da86m1sqpm3o0.cloudfront.net/28072023/smil:starjalsha.smil/chunklist_b1928000.m3u8">
<button type="submit">Add / Update Channel</button>
</form><div id="result" role="status"></div>
<small>Token is kept only in this page's memory and is not saved by the page.</small>
</main><script>
document.getElementById('f').addEventListener('submit',async e=>{
e.preventDefault();const out=document.getElementById('result');out.textContent='Saving channel…';
try{const slug=document.getElementById('slug').value.trim();const r=await fetch('/admin/channels/'+encodeURIComponent(slug),{method:'POST',headers:{'Authorization':'Bearer '+document.getElementById('token').value,'Content-Type':'application/json'},body:JSON.stringify({url:document.getElementById('stream').value.trim()})});const t=await r.text();if(!r.ok)throw new Error('HTTP '+r.status+': '+t);const d=JSON.parse(t);out.textContent='Saved successfully!\\nStream URL: '+d.output+'\\nOpen this URL in your HLS player to test.';}catch(err){out.textContent='Failed: '+err.message;}
});
</script></body></html>`;

async function handle(request, env) {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return response(null, 204);
  if (url.pathname === "/admin" && request.method === "GET") return response(adminPage, 200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  const admin = url.pathname.match(/^\/admin\/channels\/([a-z0-9-]+)$/);
  if (admin && !env.CHANNELS) return response("Missing Cloudflare KV binding: CHANNELS", 503);
  if (!admin && !env.CHANNELS) return response("Missing Cloudflare KV binding: CHANNELS", 503);
  if (admin) {
    if (!env.ADMIN_TOKEN || request.headers.get("authorization") !== `Bearer ${env.ADMIN_TOKEN}`) return response("Unauthorized", 401);
    const slug = admin[1];
    if (!slugOk(slug)) return response("Invalid channel name", 400);
    if (request.method === "POST") {
      let data;
      try { data = await request.json(); } catch { return response("Expected JSON body", 400); }
      const source = absoluteHttpUrl(data.url);
      if (!source) return response("url must be an absolute HTTP or HTTPS URL", 400);
      await env.CHANNELS.put(slug, JSON.stringify({ url: source.href, updatedAt: new Date().toISOString() }));
      return response(JSON.stringify({ ok: true, slug, output: `${url.origin}/channels/${slug}/index.m3u8` }), 201, { "content-type": "application/json" });
    }
    if (request.method === "DELETE") {
      await env.CHANNELS.delete(slug);
      return response(JSON.stringify({ ok: true, deleted: slug }), 200, { "content-type": "application/json" });
    }
    return response("Method not allowed", 405, { allow: "POST, DELETE" });
  }

  const route = url.pathname.match(/^\/channels\/([a-z0-9-]+)\/(index\.m3u8|proxy)$/);
  if (!route || !["GET", "HEAD"].includes(request.method)) return response("Not found", 404);
  const [, slug, action] = route;
  const saved = await env.CHANNELS.get(slug);
  if (!saved) return response("Channel not found", 404);
  let config;
  try { config = JSON.parse(saved); } catch { return response("Invalid channel configuration", 500); }

  if (action === "index.m3u8") {
    const upstream = await upstreamFetch(request, config.url, env);
    if (!upstream.ok) return response(`Upstream returned HTTP ${upstream.status}`, upstream.status);
    if (request.method === "HEAD") return response(null, upstream.status, {
      "content-type": "application/vnd.apple.mpegurl; charset=utf-8",
      "cache-control": "no-store",
    });
    const body = await upstream.text();
    if (!body.trimStart().startsWith("#EXTM3U")) return response("Source did not return an HLS playlist", 502);
    config.allowedHosts = [...new Set([...(config.allowedHosts || []), new URL(config.url).hostname.toLowerCase(), ...playlistHosts(body, config.url)])];
    await env.CHANNELS.put(slug, JSON.stringify(config));
    return response(rewritePlaylist(body, config.url, slug), 200, {
      "content-type": "application/vnd.apple.mpegurl; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
  }

  const target = absoluteHttpUrl(url.searchParams.get("url") || "");
  if (!target) return response("Invalid proxy URL", 400);
  const allowedHosts = new Set([...(config.allowedHosts || []), new URL(config.url).hostname.toLowerCase()]);
  if (!allowedHosts.has(target.hostname.toLowerCase())) return response("Proxy host is not allowed for this channel", 403);
  const upstream = await upstreamFetch(request, target.href, env);
  if (!upstream.ok) return upstream;
  const type = upstream.headers.get("content-type") || "";
  if (type.includes("mpegurl") || type.includes("m3u8") || /\.m3u8(?:$|\?)/i.test(target.pathname)) {
    if (request.method === "HEAD") return response(null, upstream.status, {
      "content-type": "application/vnd.apple.mpegurl; charset=utf-8",
      "cache-control": "no-store",
    });
    const text = await upstream.text();
    if (!text.trimStart().startsWith("#EXTM3U")) return response("Upstream playlist response was not valid HLS", 502);
    config.allowedHosts = [...new Set([...(config.allowedHosts || []), ...playlistHosts(text, target.href)])];
    await env.CHANNELS.put(slug, JSON.stringify(config));
    return response(rewritePlaylist(text, target.href, slug), upstream.status, {
      "content-type": "application/vnd.apple.mpegurl; charset=utf-8",
      "cache-control": "no-store",
    });
  }
  return upstream;
}
export default {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch (error) {
      return response(`Gateway error: ${error instanceof Error ? error.message : "unknown"}`, 502);
    }
  },
};

// Deployment trigger: 2027-01-01 — verify Cloudflare Workers Builds sync.
