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
*{box-sizing:border-box}body{margin:0;background:#0b1511;color:#edf5ef;font:15px system-ui,sans-serif;padding:20px}
main{width:min(100%,900px);margin:0 auto}.panel{background:#13231b;border:1px solid #294333;border-radius:16px;padding:20px;margin:16px 0}
h1{margin:0 0 6px;font-size:26px}.tag{color:#d6b85c}p,.muted{color:#a9bdaf}label{display:block;margin:14px 0 7px;color:#c5d6ca}
input,textarea{width:100%;padding:12px;border-radius:9px;border:1px solid #365442;background:#0b1511;color:#fff;font:inherit}
textarea{min-height:150px;resize:vertical}button{padding:11px 14px;border:0;border-radius:9px;background:#d6b85c;color:#142017;font-weight:750;font-size:14px;cursor:pointer;margin:8px 6px 0 0}
button.secondary{background:#294333;color:#edf5ef}button.danger{background:#6d3030;color:#fff}button:disabled{opacity:.55}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}.actions{display:flex;flex-wrap:wrap;gap:5px}
table{width:100%;border-collapse:collapse;margin-top:12px}th,td{text-align:left;padding:10px 8px;border-bottom:1px solid #294333;vertical-align:top}th{color:#d6b85c}
.url{font-size:12px;color:#9eb7a7;overflow-wrap:anywhere}.status{font-size:12px;color:#d6b85c}.count{color:#d6b85c;font-weight:700}
#result,#bulkResult{margin-top:12px;white-space:pre-wrap;overflow-wrap:anywhere;color:#cde8d4}.tokenrow{display:flex;gap:10px;align-items:end}.tokenrow>div{flex:1}
small{display:block;color:#91a99a;margin-top:12px}
@media(max-width:650px){.grid{grid-template-columns:1fr}.tokenrow{display:block}table,tbody,tr,td{display:block}thead{display:none}td{border:0;padding:5px 0}tr{border-bottom:1px solid #294333;padding:12px 0}td:before{content:attr(data-label);display:block;color:#d6b85c;font-size:11px;text-transform:uppercase}}
</style></head><body><main>
<h1><span class="tag">KaFi</span> CND Manager</h1><p>Manage named HLS channels, bulk-import playlists, and test output links.</p>
<section class="panel">
<div class="tokenrow"><div><label>Admin token</label><input id="token" type="password" autocomplete="off" placeholder="Paste ADMIN_TOKEN"></div><button id="load">Connect / Refresh</button></div>
<small>Token stays in this page's memory only. It is not saved to browser storage.</small>
<div id="result" role="status"></div>
</section>
<section class="panel">
<h2>Add / Update One Channel</h2>
<div class="grid"><div><label>Channel name / slug</label><input id="slug" value="star-jalsha" placeholder="star-jalsha"></div><div><label>Original HTTP/HTTPS stream URL</label><input id="stream" type="url" placeholder="https://example.com/live/index.m3u8"></div></div>
<button id="save">Save Channel</button>
</section>
<section class="panel">
<h2>Bulk Import M3U Playlist</h2>
<p>Paste a complete M3U playlist (including #EXTINF lines), or one channel per line as <b>Channel Name | Stream URL</b>. Existing matching slugs will be updated.</p>
<label>M3U / channel list</label><textarea id="bulk" placeholder="#EXTM3U&#10;#EXTINF:-1 tvg-name=&quot;Channel One&quot;,Channel One&#10;https://example.com/one/index.m3u8&#10;&#10;Channel Two | https://example.com/two/index.m3u8"></textarea>
<button id="import">Import All Channels</button><div id="bulkResult" role="status"></div>
</section>
<section class="panel">
<h2>Saved Channels <span class="count" id="count">0</span></h2>
<button class="secondary" id="refresh">Refresh List</button>
<div id="channels" class="muted">Connect with your admin token to load channels.</div>
</section>
</main><script>
const tokenEl=document.getElementById('token'),result=document.getElementById('result'),bulkResult=document.getElementById('bulkResult');
function auth(){return {'Authorization':'Bearer '+tokenEl.value};}
function slugify(s){return String(s||'channel').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,64)||'channel';}
function showError(e){result.textContent='Error: '+e.message;}
async function api(path,options){const r=await fetch(path,{...options,headers:{...auth(),...(options&&options.headers||{})},cache:'no-store'});const t=await r.text();if(!r.ok)throw new Error('HTTP '+r.status+': '+t);try{return JSON.parse(t)}catch{return t}}
async function loadChannels(){if(!tokenEl.value){result.textContent='Enter your admin token first.';return}try{const d=await api('/admin/channels');render(d.channels||[]);result.textContent='Connected. Channel list refreshed.'}catch(e){showError(e)}}
function render(items){document.getElementById('count').textContent=items.length;const root=document.getElementById('channels');root.textContent='';if(!items.length){root.textContent='No channels saved yet.';return}
const table=document.createElement('table'),thead=document.createElement('thead'),head=document.createElement('tr');['Channel','Source URL','Output / Actions'].forEach(x=>{const th=document.createElement('th');th.textContent=x;head.appendChild(th)});thead.appendChild(head);table.appendChild(thead);const body=document.createElement('tbody');
items.forEach(ch=>{const tr=document.createElement('tr');const a=document.createElement('td');a.dataset.label='Channel';const strong=document.createElement('b');strong.textContent=ch.slug;a.appendChild(strong);const b=document.createElement('td');b.dataset.label='Source URL';const source=document.createElement('div');source.className='url';source.textContent=ch.url;b.appendChild(source);const c=document.createElement('td');c.dataset.label='Output / Actions';const output=document.createElement('div');output.className='url';output.textContent=ch.output;c.appendChild(output);const status=document.createElement('div');status.className='status';status.textContent=ch.updatedAt?'Updated: '+ch.updatedAt:'';c.appendChild(status);
const actions=document.createElement('div');actions.className='actions';
const edit=document.createElement('button');edit.className='secondary';edit.textContent='Edit';edit.onclick=()=>{document.getElementById('slug').value=ch.slug;document.getElementById('stream').value=ch.url;window.scrollTo({top:0,behavior:'smooth'})};
const test=document.createElement('button');test.className='secondary';test.textContent='Test';test.onclick=async()=>{test.disabled=true;status.textContent='Testing…';try{const r=await fetch(ch.output,{cache:'no-store'});const txt=await r.text();status.textContent=r.ok&&txt.trimStart().startsWith('#EXTM3U')?'Playlist OK · HTTP '+r.status:'Test failed · HTTP '+r.status+' · '+txt.slice(0,90)}catch(e){status.textContent='Test error: '+e.message}finally{test.disabled=false}};
const del=document.createElement('button');del.className='danger';del.textContent='Delete';del.onclick=async()=>{if(!confirm('Delete '+ch.slug+'?'))return;del.disabled=true;try{await api('/admin/channels/'+encodeURIComponent(ch.slug),{method:'DELETE'});await loadChannels()}catch(e){showError(e);del.disabled=false}};
actions.append(edit,test,del);c.appendChild(actions);tr.append(a,b,c);body.appendChild(tr)});table.appendChild(body);root.appendChild(table)}
document.getElementById('load').onclick=loadChannels;document.getElementById('refresh').onclick=loadChannels;
document.getElementById('save').onclick=async()=>{try{const slug=slugify(document.getElementById('slug').value),url=document.getElementById('stream').value.trim();if(!url)throw new Error('Enter a stream URL');const d=await api('/admin/channels/'+encodeURIComponent(slug),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url})});result.textContent='Saved: '+d.output;await loadChannels()}catch(e){showError(e)}};
function parseM3U(raw){const lines=raw.split(/\r?\n/),items=[];let name='';for(let i=0;i<lines.length;i++){const line=lines[i].trim();if(!line)continue;if(line.startsWith('#EXTINF')){const comma=line.lastIndexOf(',');const title=comma>=0?line.slice(comma+1).trim():'';const match=line.match(/tvg-name="([^"]+)"/i);name=(match&&match[1])||title||'';continue}if(line.startsWith('#'))continue;let channelName=name||'';let stream=line;if(line.includes('|')){const p=line.split('|');channelName=p.shift().trim();stream=p.join('|').trim()}if(/^https?:\/\//i.test(stream)){if(!channelName){try{channelName=new URL(stream).pathname.split('/').filter(Boolean).pop().replace(/\.m3u8?.*$/i,'')||new URL(stream).hostname}catch{channelName='channel-'+(items.length+1)}}items.push({slug:slugify(channelName),url:stream});name=''}}return items}
document.getElementById('import').onclick=async()=>{const btn=document.getElementById('import');try{if(!tokenEl.value)throw new Error('Enter admin token first');const items=parseM3U(document.getElementById('bulk').value);if(!items.length)throw new Error('No valid HTTP/HTTPS stream links found');btn.disabled=true;let ok=0,fail=[];bulkResult.textContent='Importing '+items.length+' channel(s)…';for(const item of items){try{await api('/admin/channels/'+encodeURIComponent(item.slug),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:item.url})});ok++}catch(e){fail.push(item.slug+': '+e.message)}}bulkResult.textContent='Imported '+ok+' / '+items.length+' channel(s).'+(fail.length?'\nFailed:\n'+fail.join('\n'):'');await loadChannels()}catch(e){bulkResult.textContent='Import error: '+e.message}finally{btn.disabled=false}};
</script></body></html>`;

async function handle(request, env) {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return response(null, 204);
  if (url.pathname === "/admin" && request.method === "GET") return response(adminPage, 200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  if (url.pathname.startsWith("/admin/") && !env.CHANNELS) return response("Missing Cloudflare KV binding: CHANNELS", 503);
  if (url.pathname === "/admin/channels") {
    if (!env.ADMIN_TOKEN || request.headers.get("authorization") !== `Bearer ${env.ADMIN_TOKEN}`) return response("Unauthorized", 401);
    if (request.method !== "GET") return response("Method not allowed", 405, { allow: "GET" });
    const channels = [];
    let cursor;
    do {
      const page = await env.CHANNELS.list({ cursor, limit: 1000 });
      for (const key of page.keys) {
        const raw = await env.CHANNELS.get(key.name);
        try {
          const config = JSON.parse(raw || "{}");
          if (config.url) channels.push({ slug: key.name, url: config.url, updatedAt: config.updatedAt || null, output: `${url.origin}/channels/${key.name}/index.m3u8` });
        } catch {}
      }
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    channels.sort((a,b)=>a.slug.localeCompare(b.slug));
    return response(JSON.stringify({ ok: true, channels }), 200, { "content-type": "application/json", "cache-control": "no-store" });
  }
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
