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
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#0b1110"><meta name="description" content="KaFi CND channel management dashboard">
<title>KaFi CND — Control Center</title>
<style>
:root{color-scheme:dark;--bg:#0b1110;--surface:#111b19;--surface2:#16221f;--line:#263632;--text:#edf4f0;--muted:#91a49c;--green:#79d6a2;--gold:#d8bd78;--red:#f08b83;--blue:#91bdf5;--shadow:0 18px 50px #0005}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif}button,input,textarea{font:inherit}button{cursor:pointer}button:disabled{opacity:.55;cursor:wait}
.app{min-height:100vh;display:grid;grid-template-columns:248px 1fr}.sidebar{position:sticky;top:0;height:100vh;background:#0e1715;border-right:1px solid var(--line);padding:25px 16px;display:flex;flex-direction:column}.brand{display:flex;align-items:center;gap:12px;padding:0 9px 28px}.logo{height:39px;width:39px;border-radius:12px;background:linear-gradient(145deg,#e9d69b,#b99750);color:#16211b;display:grid;place-items:center;font-weight:950;font-size:20px}.brand strong{display:block;font-size:15px;letter-spacing:.2px}.brand small{color:var(--muted);font-size:10px;letter-spacing:1.6px}.navlabel{font-size:10px;color:#71857c;letter-spacing:1.5px;padding:12px 11px 8px}.navitem{border:0;background:transparent;color:#a9bbb2;text-align:left;width:100%;padding:11px 12px;border-radius:9px;display:flex;align-items:center;gap:11px;margin:2px 0}.navitem.active,.navitem:hover{background:#1a2b25;color:#e9f5ed}.navicon{width:19px;text-align:center;color:var(--green)}.sidebottom{margin-top:auto;border-top:1px solid var(--line);padding:16px 9px 0;color:var(--muted);font-size:11px}.main{min-width:0;padding:26px clamp(17px,3vw,42px) 50px;max-width:1600px;width:100%;margin:0 auto}.topbar{display:flex;justify-content:space-between;align-items:center;gap:15px;border-bottom:1px solid var(--line);padding-bottom:20px}.crumb{color:var(--muted);font-size:12px}.topright{display:flex;align-items:center;gap:10px}.status{display:inline-flex;align-items:center;gap:7px;padding:7px 10px;border:1px solid var(--line);border-radius:99px;color:var(--muted);font-size:11px}.dot{width:7px;height:7px;border-radius:50%;background:#74847d}.status.ok .dot{background:var(--green);box-shadow:0 0 10px #79d6a277}.status.bad .dot{background:var(--red)}.btn{border:1px solid transparent;border-radius:9px;padding:10px 14px;font-weight:650;background:var(--green);color:#092016}.btn:hover{filter:brightness(1.06)}.btn.secondary{background:#1b2a25;border-color:#31463d;color:var(--text)}.btn.ghost{background:transparent;border-color:var(--line);color:#c4d2ca}.btn.danger{background:#3a2221;border-color:#65403d;color:#ffc4bd}.btn.small{padding:7px 10px;font-size:11px}.pagehead{display:flex;justify-content:space-between;align-items:end;gap:16px;margin:28px 0 22px}.pagehead h1{font-size:27px;letter-spacing:-.7px;margin:0 0 5px}.pagehead p{margin:0;color:var(--muted);font-size:13px}.actions{display:flex;gap:9px;flex-wrap:wrap}
.grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:13px}.metric{background:linear-gradient(145deg,#15221e,#111a18);border:1px solid var(--line);border-radius:13px;padding:17px 18px;min-width:0}.metrichead{display:flex;justify-content:space-between;align-items:center;color:var(--muted);font-size:11px}.metricicon{height:29px;width:29px;border-radius:9px;background:#20352b;color:var(--green);display:grid;place-items:center;font-size:14px}.metric strong{display:block;font-size:27px;letter-spacing:-.7px;margin:12px 0 2px}.metric small{color:var(--muted);font-size:10px}.section{margin-top:22px;background:var(--surface);border:1px solid var(--line);border-radius:14px;overflow:hidden}.sectionhead{padding:17px 19px;display:flex;justify-content:space-between;align-items:center;gap:12px;border-bottom:1px solid var(--line)}.sectionhead h2{font-size:14px;margin:0}.sectionhead p{font-size:11px;color:var(--muted);margin:3px 0 0}.toolbar{display:flex;align-items:center;gap:9px}.search{width:min(260px,45vw);background:#0c1412;border:1px solid var(--line);border-radius:8px;padding:9px 11px;color:var(--text);outline:none}.search:focus,input:focus,textarea:focus{border-color:#6da98a!important;box-shadow:0 0 0 3px #79d6a21a}.tablewrap{overflow-x:auto}table{width:100%;border-collapse:collapse;min-width:670px}th{text-align:left;color:#82968d;font-size:10px;text-transform:uppercase;letter-spacing:1px;font-weight:650;padding:12px 18px;background:#121d19}td{padding:13px 18px;border-top:1px solid #202e29;font-size:12px;vertical-align:middle}tbody tr:hover{background:#17231f}.slug{font-weight:700;color:#e6f1e9}.url{display:block;max-width:310px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#91a69b;font-size:11px}.badge{display:inline-flex;align-items:center;border:1px solid #315541;color:var(--green);border-radius:99px;padding:4px 8px;font-size:10px}.badge.warn{border-color:#625334;color:var(--gold)}.rowactions{display:flex;gap:6px}.empty{padding:36px 15px;text-align:center;color:var(--muted)}.empty strong{display:block;color:var(--text);margin-bottom:4px}.panelgrid{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-top:18px}.panel{background:var(--surface);border:1px solid var(--line);border-radius:13px;padding:18px}.panel h3{font-size:13px;margin:0 0 4px}.panel p{font-size:11px;color:var(--muted);margin:0 0 14px}.field{margin:12px 0}.field label{display:block;color:#a9bbb2;font-size:11px;margin-bottom:6px}.field input,.field textarea{width:100%;border:1px solid var(--line);border-radius:8px;background:#0b1411;color:var(--text);padding:11px 12px;outline:none}.field textarea{min-height:112px;resize:vertical}.hint{font-size:10px;color:#84988e;margin-top:8px}.message{font-size:11px;margin-top:10px;color:var(--green);white-space:pre-wrap;overflow-wrap:anywhere}.message.error{color:var(--red)}.hidden{display:none!important}.modalback{position:fixed;inset:0;background:#0009;display:grid;place-items:center;padding:16px;z-index:5}.modal{width:min(480px,100%);background:#14201c;border:1px solid #34463e;border-radius:15px;padding:21px;box-shadow:var(--shadow)}.modal h3{margin:0 0 5px;font-size:16px}.modal p{color:var(--muted);font-size:12px;margin:0 0 15px}.modalfoot{display:flex;justify-content:flex-end;gap:8px;margin-top:15px}.toast{position:fixed;right:20px;bottom:20px;max-width:min(420px,calc(100vw - 40px));background:#1a2b24;border:1px solid #3b5d49;border-radius:10px;padding:12px 15px;color:#e8f5ec;box-shadow:var(--shadow);z-index:9;font-size:12px}.toast.error{border-color:#754440;color:#ffd0ca}
@media(max-width:900px){.app{grid-template-columns:68px 1fr}.sidebar{padding:20px 9px}.brand{padding:0 5px 26px}.brandtext,.navlabel,.navtext,.sidebottom{display:none}.logo{height:42px;width:42px}.navitem{justify-content:center;padding:12px 0}.navicon{font-size:16px}.grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:600px){.app{grid-template-columns:1fr}.sidebar{position:static;height:auto;padding:10px 12px;border-right:0;border-bottom:1px solid var(--line);flex-direction:row;align-items:center;gap:8px}.brand{padding:0;margin-right:auto}.brandtext{display:block}.logo{height:35px;width:35px}.navlabel,.sidebottom{display:none}.navitem{width:39px;height:39px;margin:0}.navtext{display:none}.main{padding:17px 12px 35px}.topbar{padding-bottom:13px}.pagehead{display:block;margin:22px 0 16px}.pagehead h1{font-size:23px}.pagehead .actions{margin-top:14px}.grid{gap:8px}.metric{padding:13px}.metric strong{font-size:23px}.metrichead{font-size:10px}.sectionhead{align-items:flex-start;flex-direction:column}.toolbar{width:100%}.search{width:100%;max-width:none}.panelgrid{grid-template-columns:1fr}.topright .status{display:none}}
</style>
</head>
<body>
<div class="app">
<aside class="sidebar">
<div class="brand"><div class="logo">K</div><div class="brandtext"><strong>KaFi CND</strong><small>CONTROL CENTER</small></div></div>
<div class="navlabel">WORKSPACE</div>
<button class="navitem active" id="navOverview"><span class="navicon">◫</span><span class="navtext">Overview</span></button>
<button class="navitem" id="navChannels"><span class="navicon">▤</span><span class="navtext">Channels</span></button>
<button class="navitem" id="navTools"><span class="navicon">＋</span><span class="navtext">Add / Import</span></button>
<div class="sidebottom">KaFi CND · HLS Management<br>Secure admin workspace</div>
</aside>
<main class="main">
<header class="topbar"><div class="crumb">Workspace <span style="color:#53675d">/</span> <b style="color:#dce9e1">Dashboard</b></div><div class="topright"><span class="status" id="status"><i class="dot"></i><span id="statusText">Not connected</span></span><button class="btn secondary small" id="refresh">↻ Refresh</button></div></header>
<section class="pagehead"><div><h1>Overview</h1><p>Monitor and manage your HLS channel endpoints.</p></div><div class="actions"><button class="btn secondary" id="openImport">Import M3U</button><button class="btn" id="openAdd">＋ Add channel</button></div></section>
<section class="grid">
<div class="metric"><div class="metrichead"><span>Total channels</span><span class="metricicon">▤</span></div><strong id="total">—</strong><small>Saved in Cloudflare KV</small></div>
<div class="metric"><div class="metrichead"><span>Dashboard API</span><span class="metricicon">⌁</span></div><strong id="apiState" style="font-size:20px">Offline</strong><small id="apiHint">Waiting for authentication</small></div>
<div class="metric"><div class="metrichead"><span>Last sync</span><span class="metricicon">◷</span></div><strong id="lastSync" style="font-size:17px">—</strong><small>Local dashboard refresh</small></div>
<div class="metric"><div class="metrichead"><span>Stream checks</span><span class="metricicon">◎</span></div><strong id="checked">0</strong><small id="checkHint">No checks run this session</small></div>
</section>
<section class="section" id="channelSection"><div class="sectionhead"><div><h2>Channel inventory</h2><p>Saved channel mappings and their public HLS output URLs.</p></div><div class="toolbar"><input class="search" id="search" type="search" placeholder="Search channels…"><button class="btn secondary small" id="clearSearch">Clear</button></div></div>
<div class="tablewrap"><table><thead><tr><th>Channel</th><th>Source URL</th><th>Updated</th><th>State</th><th>Actions</th></tr></thead><tbody id="channelRows"><tr><td colspan="5"><div class="empty"><strong>Connect to your Worker</strong>Authenticate to load your channel inventory.</div></td></tr></tbody></table></div></section>
<section class="panelgrid" id="toolsSection">
<div class="panel"><h3 id="formTitle">Add a channel</h3><p>Register an HTTP or HTTPS HLS source under a clean channel slug.</p>
<div class="field"><label for="slug">Channel slug</label><input id="slug" placeholder="star-jalsha" maxlength="64" autocomplete="off"></div>
<div class="field"><label for="source">Original stream URL</label><input id="source" type="url" placeholder="https://origin.example/master.m3u8"></div>
<div class="actions"><button class="btn" id="save">Save channel</button><button class="btn secondary hidden" id="cancelEdit">Cancel</button></div><div class="hint">Output URL is generated automatically: /channels/{slug}/index.m3u8</div>
</div>
<div class="panel"><h3>Bulk import</h3><p>Import entries from an M3U playlist or Name | URL list.</p>
<div class="field"><label for="bulk">Playlist content</label><textarea id="bulk" placeholder="#EXTM3U&#10;#EXTINF:-1,Star Jalsha&#10;https://example.com/master.m3u8"></textarea></div>
<button class="btn secondary" id="import">Import channels</button><div class="message" id="bulkMessage"></div><div class="hint">Existing slugs will be updated. Review source URLs before importing.</div>
</div>
</section>
</main></div>
<div class="modalback hidden" id="tokenModal"><div class="modal"><h3>Connect to your Worker</h3><p>Your admin token is used only for authenticated API requests. It is held in memory and is not saved to browser storage.</p><div class="field"><label for="token">ADMIN_TOKEN</label><input id="token" type="password" autocomplete="off" placeholder="Paste your Worker admin token"></div><div class="modalfoot"><button class="btn secondary" id="closeToken">Cancel</button><button class="btn" id="connect">Connect securely</button></div><div class="message" id="tokenMessage"></div></div></div>
<div class="toast hidden" id="toast" role="status" aria-live="polite"></div>
<script>
(function(){
"use strict";
var $=function(id){return document.getElementById(id);};
var token="",channels=[],editing=null,checks=0,toastTimer=0;
function notify(message,error){var t=$("toast");t.textContent=message;t.className="toast"+(error?" error":"");clearTimeout(toastTimer);toastTimer=setTimeout(function(){t.classList.add("hidden");},4200);}
function auth(){return {"Authorization":"Bearer "+token};}
function slugValid(s){return /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(s);}
function slugify(s){return String(s||"channel").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"").slice(0,64)||"channel";}
function setStatus(ok,label){$("status").className="status "+(ok?"ok":"bad");$("statusText").textContent=label;$("apiState").textContent=ok?"Online":"Offline";$("apiState").style.color=ok?"var(--green)":"var(--red)";$("apiHint").textContent=ok?"Authenticated Worker API":"Authentication required";}
async function api(path,options){options=options||{};var headers=Object.assign({},auth(),options.headers||{});var response=await fetch(path,{method:options.method||"GET",headers:headers,body:options.body,cache:"no-store",credentials:"same-origin"});var body=await response.text();if(!response.ok)throw new Error("HTTP "+response.status+(body?": "+body.slice(0,220):""));if(!body)return {};try{return JSON.parse(body);}catch(_){return body;}}
function showToken(){ $("tokenModal").classList.remove("hidden");$("token").focus(); }
function hideToken(){ $("tokenModal").classList.add("hidden"); }
function safeText(tag,cls,value){var el=document.createElement(tag);if(cls)el.className=cls;el.textContent=value==null?"":String(value);return el;}
function fmtDate(value){if(!value)return "—";var d=new Date(value);if(!isFinite(d.getTime()))return "—";return d.toLocaleString();}
function render(){var q=$("search").value.trim().toLowerCase();var body=$("channelRows");body.textContent="";var list=channels.filter(function(c){return (c.slug+" "+c.url).toLowerCase().indexOf(q)!==-1;});if(!list.length){var tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=5;var empty=document.createElement("div");empty.className="empty";empty.append(safeText("strong","",channels.length?"No matching channels":"No channels saved yet"),document.createTextNode(channels.length?"Try another search term.":"Add a channel or import an M3U playlist to get started."));td.append(empty);tr.append(td);body.append(tr);return;}
list.forEach(function(ch){var tr=document.createElement("tr"),name=document.createElement("td"),source=document.createElement("td"),updated=document.createElement("td"),state=document.createElement("td"),actions=document.createElement("td");name.append(safeText("span","slug",ch.slug),document.createElement("br"),safeText("span","url",ch.output));source.append(safeText("span","url",ch.url));updated.textContent=fmtDate(ch.updatedAt);var badge=safeText("span","badge","Saved");state.append(badge);actions.className="rowactions";var edit=makeButton("Edit","secondary",function(){startEdit(ch);});var test=makeButton("Test","ghost",function(){testChannel(ch,test);});var copy=makeButton("Copy","ghost",function(){copyUrl(ch.output);});var del=makeButton("Delete","danger",function(){deleteChannel(ch,del);});actions.append(edit,test,copy,del);tr.append(name,source,updated,state,actions);body.append(tr);});
}
function makeButton(label,kind,fn){var b=document.createElement("button");b.type="button";b.className="btn small "+kind;b.textContent=label;b.addEventListener("click",fn);return b;}
async function load(){if(!token){showToken();return;}$("refresh").disabled=true;try{var d=await api("/admin/channels");channels=Array.isArray(d.channels)?d.channels:[];channels.sort(function(a,b){return a.slug.localeCompare(b.slug);});setStatus(true,"Connected");$("total").textContent=String(channels.length);$("lastSync").textContent=new Date().toLocaleTimeString();$("checked").textContent=String(checks);$("checkHint").textContent=checks?checks+" stream test(s) this session":"No checks run this session";render();hideToken();notify("Inventory refreshed — "+channels.length+" channel(s).");}catch(e){setStatus(false,"Connection failed");$("total").textContent="—";notify(e.message,true);if(e.message.indexOf("401")!==-1)showToken();}finally{$("refresh").disabled=false;}}
function startEdit(ch){editing=ch.slug;$("slug").value=ch.slug;$("source").value=ch.url;$("formTitle").textContent="Edit channel";$("save").textContent="Update channel";$("cancelEdit").classList.remove("hidden");$("toolsSection").scrollIntoView({behavior:"smooth",block:"start"});}
function resetForm(){$("slug").value="";$("source").value="";editing=null;$("formTitle").textContent="Add a channel";$("save").textContent="Save channel";$("cancelEdit").classList.add("hidden");}
async function save(){var b=$("save"),slug=$("slug").value.trim(),url=$("source").value.trim(),old=editing;if(!slugValid(slug)){notify("Use a lowercase slug: letters, numbers and hyphens only.",true);return;}try{var parsed=new URL(url);if(parsed.protocol!=="http:"&&parsed.protocol!=="https:")throw new Error("Only HTTP and HTTPS stream URLs are supported.");}catch(e){notify("Enter a valid absolute HTTP/HTTPS stream URL.",true);return;}b.disabled=true;try{await api("/admin/channels/"+encodeURIComponent(slug),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({url:url})});if(old&&old!==slug)await api("/admin/channels/"+encodeURIComponent(old),{method:"DELETE"});resetForm();await load();notify((old?"Updated ":"Saved ")+slug+" successfully.");}catch(e){notify(e.message,true);}finally{b.disabled=false;}}
async function deleteChannel(ch,b){if(!window.confirm("Delete channel '"+ch.slug+"'? This removes its mapping from Cloudflare KV."))return;b.disabled=true;try{await api("/admin/channels/"+encodeURIComponent(ch.slug),{method:"DELETE"});if(editing===ch.slug)resetForm();await load();notify("Deleted "+ch.slug+".");}catch(e){notify(e.message,true);b.disabled=false;}}
function copyUrl(value){if(navigator.clipboard&&window.isSecureContext){navigator.clipboard.writeText(value).then(function(){notify("HLS URL copied.");}).catch(function(){notify("Clipboard access was blocked.",true);});}else{var input=document.createElement("textarea");input.value=value;document.body.append(input);input.select();var ok=false;try{ok=document.execCommand("copy");}catch(_){}input.remove();notify(ok?"HLS URL copied.":"Copy is unavailable in this browser.",!ok);}}
async function testChannel(ch,b){b.disabled=true;b.textContent="Testing…";try{var r=await fetch(ch.output,{method:"GET",cache:"no-store"});var text=await r.text();checks++;$("checked").textContent=String(checks);$("checkHint").textContent=checks+" stream test(s) this session";if(!r.ok)throw new Error("HTTP "+r.status);if(!text.trimStart().startsWith("#EXTM3U"))throw new Error("The response is not a valid HLS playlist.");notify(ch.slug+" — HLS playlist responded successfully.");}catch(e){checks++;$("checked").textContent=String(checks);$("checkHint").textContent=checks+" stream test(s) this session";notify(ch.slug+" test failed: "+e.message,true);}finally{b.disabled=false;b.textContent="Test";}}
function parseM3U(raw){var lines=raw.split(/\\r?\\n/),items=[],name="";lines.forEach(function(rawLine){var line=rawLine.trim();if(!line)return;if(line.indexOf("#EXTINF")===0){var comma=line.lastIndexOf(","),title=comma>=0?line.slice(comma+1).trim():"",match=line.match(/tvg-name="([^"]+)"/i);name=(match&&match[1])||title;return;}if(line.charAt(0)==="#")return;var label=name,link=line;if(line.indexOf("|")!==-1){var p=line.split("|");label=p.shift().trim();link=p.join("|").trim();}if(/^https?:\\/\\//i.test(link)){if(!label){try{label=new URL(link).pathname.split("/").filter(Boolean).pop()||new URL(link).hostname;}catch(_){label="channel-"+(items.length+1);}}items.push({slug:slugify(label),url:link});name="";}});return items;}
async function bulkImport(){var b=$("import"),items=parseM3U($("bulk").value);if(!token){notify("Connect to your Worker first.",true);showToken();return;}if(!items.length){notify("No valid HTTP/HTTPS stream entries found.",true);return;}b.disabled=true;var ok=0,failed=[];for(var i=0;i<items.length;i++){try{await api("/admin/channels/"+encodeURIComponent(items[i].slug),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({url:items[i].url})});ok++;}catch(e){failed.push(items[i].slug+": "+e.message);}}$("bulkMessage").className="message"+(failed.length?" error":"");$("bulkMessage").textContent="Imported "+ok+" of "+items.length+" channel(s)."+(failed.length?"\\nFailed:\\n"+failed.join("\\n"):"");b.disabled=false;await load();}
function navTo(section){$("channelSection").scrollIntoView({behavior:"smooth",block:"start"});if(section==="tools")$("toolsSection").scrollIntoView({behavior:"smooth",block:"start"});}
$("refresh").addEventListener("click",load);$("openAdd").addEventListener("click",function(){resetForm();navTo("tools");});$("openImport").addEventListener("click",function(){navTo("tools");$("bulk").focus();});$("navOverview").addEventListener("click",function(){window.scrollTo({top:0,behavior:"smooth"});});$("navChannels").addEventListener("click",function(){navTo("channels");});$("navTools").addEventListener("click",function(){navTo("tools");});$("search").addEventListener("input",render);$("clearSearch").addEventListener("click",function(){$("search").value="";render();});$("save").addEventListener("click",save);$("cancelEdit").addEventListener("click",resetForm);$("import").addEventListener("click",bulkImport);$("closeToken").addEventListener("click",hideToken);$("connect").addEventListener("click",async function(){var value=$("token").value.trim();if(!value){$("tokenMessage").textContent="Enter your admin token.";return;}token=value;$("tokenMessage").textContent="Authenticating…";await load();if($("status").classList.contains("ok"))$("token").value="";});$("token").addEventListener("keydown",function(e){if(e.key==="Enter")$("connect").click();});
showToken();
})();
</script>
</body></html>`;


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
