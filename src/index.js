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
<meta name="theme-color" content="#0b1511"><title>KaFi CND · Dashboard</title>
<style>
:root{color-scheme:dark;--bg:#0b1511;--panel:#12231a;--panel2:#172b20;--line:#294333;--gold:#d9bd68;--text:#eef5ef;--muted:#9db2a4;--green:#8bc5a0;--red:#e58a83}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(ellipse at 80% -20%,#244432 0,transparent 42%),var(--bg);color:var(--text);font:15px Inter,system-ui,sans-serif}
button,input,textarea{font:inherit}button{cursor:pointer;border:0;border-radius:10px;padding:11px 15px;font-weight:700;background:var(--gold);color:#142017}button:disabled{opacity:.5;cursor:wait}.secondary{background:#263e30;color:var(--text);border:1px solid #385744}.danger{background:#542b2a;color:#ffe5e2;border:1px solid #824440}.ghost{background:transparent;color:var(--green);border:1px solid var(--line)}
.wrap{max-width:1180px;margin:auto;padding:26px 22px 60px}.top{display:flex;justify-content:space-between;align-items:center;gap:18px;margin-bottom:25px}.brand{display:flex;align-items:center;gap:13px}.mark{width:43px;height:43px;border-radius:13px;background:linear-gradient(145deg,#e6d18b,#b18d3d);display:grid;place-items:center;color:#162219;font-weight:950;font-size:20px}.brand h1{font-size:20px;margin:0}.brand p{margin:3px 0 0;color:var(--muted);font-size:12px}.topright{display:flex;gap:9px;align-items:center}.pill{border:1px solid var(--line);color:var(--green);border-radius:99px;padding:7px 11px;font-size:12px}
.hero{display:flex;justify-content:space-between;align-items:end;gap:18px;margin:25px 0}.hero h2{font-size:29px;margin:0 0 7px;letter-spacing:-.8px}.hero p{color:var(--muted);margin:0}.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:13px;margin:20px 0}.stat,.panel{background:linear-gradient(145deg,#172b20,#102017);border:1px solid var(--line);border-radius:17px}.stat{padding:17px 19px}.stat span{display:block;color:var(--muted);font-size:12px}.stat strong{display:block;font-size:26px;margin-top:7px;color:var(--gold)}
.layout{display:grid;grid-template-columns:1.15fr .85fr;gap:16px;align-items:start}.panel{padding:20px;margin-bottom:16px}.panelhead{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:16px}.panel h3{font-size:17px;margin:0}.sub{font-size:12px;color:var(--muted);margin:5px 0 0}.field{margin:13px 0}.field label{display:block;font-size:12px;color:#c5d6ca;margin-bottom:7px}.field input,.field textarea,.search{width:100%;background:#0a1710;border:1px solid #34513e;color:var(--text);padding:12px 13px;border-radius:10px;outline:none}.field input:focus,.field textarea:focus,.search:focus{border-color:var(--gold)}.field textarea{min-height:145px;resize:vertical}.row{display:flex;gap:10px}.row>*{flex:1;min-width:0}.hint{font-size:11px;color:var(--muted);line-height:1.5}.actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}.message{font-size:13px;color:var(--green);margin-top:12px;white-space:pre-wrap;overflow-wrap:anywhere}.message.error{color:var(--red)}
.listpanel{grid-column:1/-1}.listhead{display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap}.search{max-width:320px}.channel-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:17px}.channel{background:#0d1b13;border:1px solid var(--line);border-radius:13px;padding:15px;min-width:0}.channeltop{display:flex;justify-content:space-between;gap:10px;align-items:center}.channelname{font-weight:800;overflow-wrap:anywhere}.tag{font-size:10px;color:var(--green);border:1px solid #355641;border-radius:99px;padding:4px 7px;white-space:nowrap}.source,.output{font-size:11px;color:var(--muted);overflow-wrap:anywhere;margin-top:10px;line-height:1.5}.output{color:#d8c68e}.cardactions{display:flex;gap:7px;flex-wrap:wrap;margin-top:13px}.cardactions button{padding:8px 10px;font-size:11px}.empty{padding:35px 10px;text-align:center;color:var(--muted);border:1px dashed var(--line);border-radius:12px;margin-top:15px}.tokenbox{display:flex;gap:9px;align-items:end}.tokenbox .field{flex:1;margin:0}.hidden{display:none!important}
@media(max-width:760px){.wrap{padding:18px 13px 45px}.hero{display:block}.hero h2{font-size:25px}.hero .actions{margin-top:15px}.stats{gap:8px}.stat{padding:13px}.stat strong{font-size:22px}.layout{grid-template-columns:1fr}.listpanel{grid-column:auto}.channel-list{grid-template-columns:1fr}.top{align-items:flex-start}.topright .pill{display:none}.row{display:block}.tokenbox{align-items:stretch;flex-direction:column}.search{max-width:none;width:100%}}
</style></head><body><main class="wrap">
<header class="top"><div class="brand"><div class="mark">K</div><div><h1>KaFi CND</h1><p>CHANNEL CONTROL CENTER</p></div></div><div class="topright"><span class="pill" id="connection">NOT CONNECTED</span><button class="secondary" id="connect">Connect</button></div></header>
<section class="hero"><div><h2>Channel Manager</h2><p>Manage your saved streams from one clean dashboard.</p></div><div class="actions"><button id="newChannel">＋ Add channel</button><button class="secondary" id="refreshTop">↻ Refresh</button></div></section>
<section class="stats"><div class="stat"><span>Saved channels</span><strong id="total">—</strong></div><div class="stat"><span>Connection</span><strong id="connStat" style="font-size:17px">Offline</strong></div><div class="stat"><span>Management</span><strong style="font-size:17px">KV Storage</strong></div></section>
<section class="panel"><div class="panelhead"><div><h3>Secure connection</h3><p class="sub">Enter your Cloudflare Worker admin token to manage channels.</p></div></div><div class="tokenbox"><div class="field"><label>ADMIN_TOKEN</label><input id="token" type="password" autocomplete="off" placeholder="Paste your admin token"></div><button id="load">Connect / Refresh</button></div><p class="hint">Your token stays in this page's memory only. It is not saved in browser storage.</p><div id="message" class="message" role="status"></div></section>
<div class="layout">
<section class="panel" id="editor"><div class="panelhead"><div><h3 id="formTitle">Add a channel</h3><p class="sub">Add a new stream or update an existing channel.</p></div><span class="tag" id="formMode">NEW</span></div>
<div class="field"><label>Channel name / slug</label><input id="slug" placeholder="e.g. star-jalsha"></div><div class="field"><label>Original HTTP / HTTPS stream URL</label><input id="stream" type="url" placeholder="https://example.com/live/index.m3u8"></div><div class="actions"><button id="save">Save channel</button><button class="secondary hidden" id="cancelEdit">Cancel edit</button></div><p class="hint">Use a short channel slug. Example output: /channels/star-jalsha/index.m3u8</p></section>
<section class="panel"><div class="panelhead"><div><h3>Bulk import</h3><p class="sub">Import multiple channels from an M3U playlist.</p></div><span class="tag">M3U</span></div><div class="field"><label>Paste M3U playlist or Name | URL lines</label><textarea id="bulk" placeholder="#EXTM3U&#10;#EXTINF:-1,Star Jalsha&#10;https://example.com/star.m3u8"></textarea></div><button id="import">Import all channels</button><div id="bulkMessage" class="message"></div><p class="hint">Matching slugs are updated; other channels are added. Review your playlist before importing.</p></section>
<section class="panel listpanel"><div class="listhead"><div><h3>Existing channels <span class="count" id="listCount">0</span></h3><p class="sub">View, edit, test, copy or delete previously saved channels.</p></div><input class="search" id="search" placeholder="Search channel name or URL…"></div><div id="channels" class="empty">Connect with your admin token to load saved channels.</div></section>
</div></main>
<script>
const $=id=>document.getElementById(id), token=$('token');let channels=[],editing=null;
function auth(){return {'Authorization':'Bearer '+token.value.trim()}}
function slugify(s){return String(s||'channel').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,64)||'channel'}
function msg(text,error){$('message').textContent=text;$('message').className='message'+(error?' error':'')}
async function api(path,options){const r=await fetch(path,{...options,headers:{...auth(),...(options&&options.headers||{})},cache:'no-store'});const t=await r.text();if(!r.ok)throw new Error('HTTP '+r.status+': '+t);try{return JSON.parse(t)}catch{return t}}
function setConnected(ok){$('connection').textContent=ok?'CONNECTED':'NOT CONNECTED';$('connStat').textContent=ok?'Online':'Offline';$('connStat').style.color=ok?'#8bc5a0':'#d9bd68'}
async function load(){if(!token.value.trim()){msg('Enter your admin token first.',true);return}try{const d=await api('/admin/channels');channels=d.channels||[];setConnected(true);$('total').textContent=channels.length;$('listCount').textContent=channels.length;render();msg('Connected. '+channels.length+' saved channel(s) loaded.')}catch(e){setConnected(false);msg(e.message,true)}}
function render(){const q=$('search').value.toLowerCase().trim(),items=channels.filter(c=>(c.slug+' '+c.url).toLowerCase().includes(q));const root=$('channels');root.textContent='';if(!items.length){root.className='empty';root.textContent=channels.length?'No channels match your search.':'No channels saved yet. Add your first channel above.';return}root.className='channel-list';items.forEach(ch=>{const card=document.createElement('article');card.className='channel';const top=document.createElement('div');top.className='channeltop';const name=document.createElement('div');name.className='channelname';name.textContent=ch.slug;const tag=document.createElement('span');tag.className='tag';tag.textContent='SAVED';top.append(name,tag);const source=document.createElement('div');source.className='source';source.textContent='SOURCE · '+ch.url;const output=document.createElement('div');output.className='output';output.textContent='OUTPUT · '+ch.output;const actions=document.createElement('div');actions.className='cardactions';
const edit=button('Edit','secondary',()=>startEdit(ch));const test=button('Test','secondary',()=>testChannel(ch,test));const copy=button('Copy URL','ghost',()=>{navigator.clipboard.writeText(ch.output).then(()=>msg('Output URL copied.')).catch(()=>msg('Copy unavailable in this browser.',true))});const del=button('Delete','danger',()=>deleteChannel(ch,del));actions.append(edit,test,copy,del);card.append(top,source,output,actions);root.append(card)})}
function button(label,cls,fn){const b=document.createElement('button');b.textContent=label;b.className=cls;b.onclick=fn;return b}
function startEdit(ch){editing=ch.slug;$('slug').value=ch.slug;$('stream').value=ch.url;$('formTitle').textContent='Edit channel';$('formMode').textContent='EDITING';$('save').textContent='Update channel';$('cancelEdit').classList.remove('hidden');$('editor').scrollIntoView({behavior:'smooth',block:'start'})}
function resetForm(){editing=null;$('slug').value='';$('stream').value='';$('formTitle').textContent='Add a channel';$('formMode').textContent='NEW';$('save').textContent='Save channel';$('cancelEdit').classList.add('hidden')}
async function save(){try{const slug=slugify($('slug').value),url=$('stream').value.trim(),oldSlug=editing;if(!url)throw new Error('Enter a stream URL.');if(!/^https?:\\/\\//i.test(url))throw new Error('Only HTTP/HTTPS stream URLs are supported.');await api('/admin/channels/'+encodeURIComponent(slug),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url})});if(oldSlug&&oldSlug!==slug)await api('/admin/channels/'+encodeURIComponent(oldSlug),{method:'DELETE'});msg((oldSlug?'Updated ':'Saved ')+slug+' successfully.');resetForm();await load()}catch(e){msg(e.message,true)}}
async function deleteChannel(ch,b){if(!confirm('Permanently delete '+ch.slug+'?'))return;b.disabled=true;try{await api('/admin/channels/'+encodeURIComponent(ch.slug),{method:'DELETE'});if(editing===ch.slug)resetForm();await load();msg('Deleted '+ch.slug+'.')}catch(e){msg(e.message,true);b.disabled=false}}
async function testChannel(ch,b){b.disabled=true;try{const r=await fetch(ch.output,{cache:'no-store'});const t=await r.text();if(!r.ok)throw new Error('HTTP '+r.status);if(!t.trimStart().startsWith('#EXTM3U'))throw new Error('Response is not a valid HLS playlist');msg(ch.slug+': playlist is valid (HTTP '+r.status+').')}catch(e){msg(ch.slug+' test failed: '+e.message,true)}finally{b.disabled=false}}
function parseM3U(raw){const lines=raw.split(/\\r?\\n/),out=[];let name='';for(const rawLine of lines){const line=rawLine.trim();if(!line)continue;if(line.startsWith('#EXTINF')){const comma=line.lastIndexOf(',');const title=comma>=0?line.slice(comma+1).trim():'';const m=line.match(/tvg-name="([^"]+)"/i);name=(m&&m[1])||title;continue}if(line.startsWith('#'))continue;let label=name,link=line;if(line.includes('|')){const p=line.split('|');label=p.shift().trim();link=p.join('|').trim()}if(/^https?:\\/\\//i.test(link)){if(!label){try{const u=new URL(link);label=u.pathname.split('/').filter(Boolean).pop()||u.hostname;label=label.replace(/\\.m3u8?$/i,'')}catch{label='channel-'+(out.length+1)}}out.push({slug:slugify(label),url:link});name=''}}return out}
async function bulkImport(){const b=$('import');try{if(!token.value.trim())throw new Error('Connect with admin token first.');const items=parseM3U($('bulk').value);if(!items.length)throw new Error('No valid HTTP/HTTPS stream links found.');b.disabled=true;$('bulkMessage').textContent='Importing '+items.length+' channel(s)…';let ok=0,fail=[];for(const item of items){try{await api('/admin/channels/'+encodeURIComponent(item.slug),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:item.url})});ok++}catch(e){fail.push(item.slug+': '+e.message)}}$('bulkMessage').textContent='Imported '+ok+' / '+items.length+(fail.length?'\\nFailed:\\n'+fail.join('\\n'):' channel(s) successfully.');await load()}catch(e){$('bulkMessage').textContent='Import failed: '+e.message;$('bulkMessage').className='message error'}finally{b.disabled=false}}
$('load').onclick=load;$('connect').onclick=load;$('refreshTop').onclick=load;$('save').onclick=save;$('import').onclick=bulkImport;$('cancelEdit').onclick=resetForm;$('newChannel').onclick=()=>{resetForm();$('editor').scrollIntoView({behavior:'smooth'})};$('search').oninput=render;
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
