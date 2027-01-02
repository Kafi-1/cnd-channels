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
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#f5f6f8">
<title>KaFi CND — Admin Console</title>
<style>
:root{color-scheme:light;--bg:#f4f6f9;--paper:#fff;--ink:#111827;--muted:#667085;--line:#e5e9f0;--blue:#2563eb;--blue2:#1d4ed8;--blueSoft:#eff6ff;--black:#101828;--green:#159568;--red:#dc4444;--shadow:0 12px 36px #1018280c}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}button,input,textarea,select{font:inherit}button{cursor:pointer}button:disabled{opacity:.55;cursor:wait}
.login{min-height:100vh;display:grid;grid-template-columns:minmax(0,1.05fr) minmax(360px,.95fr);background:#fff}.login-side{background:#101828;color:#fff;padding:clamp(30px,6vw,90px);display:flex;flex-direction:column;justify-content:space-between;position:relative;overflow:hidden}.login-side:after{content:"";position:absolute;width:560px;height:560px;border:1px solid #ffffff18;border-radius:50%;right:-210px;bottom:-260px;box-shadow:0 0 0 55px #ffffff08,0 0 0 110px #ffffff05}.brand{display:flex;align-items:center;gap:12px;font-weight:800;letter-spacing:-.3px}.brandmark{width:42px;height:42px;border-radius:12px;background:#2563eb;color:#fff;display:grid;place-items:center;font-size:20px;font-weight:900}.login-copy{max-width:520px;position:relative;z-index:1}.eyebrow{font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#93b8ff;font-weight:800}.login-copy h1{font-size:clamp(34px,5vw,58px);line-height:1.08;letter-spacing:-2px;margin:17px 0}.login-copy p{color:#b9c4d5;font-size:15px;max-width:440px}.login-foot{font-size:11px;color:#8290a5}.login-form-wrap{display:grid;place-items:center;padding:30px}.login-card{width:min(410px,100%)}.login-card h2{font-size:27px;letter-spacing:-.8px;margin:0 0 6px}.login-card>p{color:var(--muted);margin:0 0 28px}.field{margin:16px 0}.field label{display:block;font-size:12px;font-weight:700;color:#344054;margin-bottom:7px}.field input,.field textarea,.field select{width:100%;border:1px solid #d7dde7;border-radius:9px;background:#fff;color:var(--ink);padding:12px 13px;outline:none;transition:.18s}.field textarea{min-height:130px;resize:vertical}.field input:focus,.field textarea:focus,.field select:focus,.search:focus{border-color:#76a4ff;box-shadow:0 0 0 3px #2563eb17}.hint{font-size:11px;color:var(--muted);margin-top:7px}.error{color:var(--red)!important}.btn{border:1px solid transparent;border-radius:9px;padding:10px 15px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;gap:8px;transition:.16s}.btn.primary{background:var(--blue);color:#fff}.btn.primary:hover{background:var(--blue2)}.btn.secondary{background:#fff;border-color:#d9e0ea;color:#344054}.btn.secondary:hover{background:#f8fafc}.btn.soft{background:var(--blueSoft);color:var(--blue);border-color:#dbeafe}.btn.danger{background:#fff5f5;border-color:#fed7d7;color:#c83232}.btn.full{width:100%;padding:12px}.btn.small{font-size:11px;padding:7px 10px}.app{min-height:100vh;display:none}.sidebar{width:258px;position:fixed;inset:0 auto 0 0;background:#fff;border-right:1px solid var(--line);display:flex;flex-direction:column;padding:22px 15px;z-index:20;transition:transform .22s}.sidebrand{padding:0 10px 26px;display:flex;align-items:center;gap:11px}.sidebrand .brandmark{width:38px;height:38px}.sidebrand strong{display:block;font-size:15px}.sidebrand small{display:block;color:#98a2b3;font-size:9px;letter-spacing:1.5px;font-weight:800}.navlabel{font-size:10px;color:#98a2b3;font-weight:800;letter-spacing:1.3px;padding:12px 12px 7px}.nav{display:grid;gap:4px}.nav button{border:0;background:transparent;color:#667085;text-align:left;padding:11px 12px;border-radius:9px;display:flex;align-items:center;gap:12px;font-weight:650;font-size:13px}.nav button:hover{background:#f7f9fc;color:#1d2939}.nav button.active{background:var(--blueSoft);color:var(--blue)}.navicon{width:20px;text-align:center;font-size:16px}.sidebottom{margin-top:auto;border-top:1px solid var(--line);padding:16px 9px 0;color:#98a2b3;font-size:10px}.workspace{margin-left:258px;min-width:0}.topbar{height:72px;background:#fff;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;padding:0 clamp(18px,3vw,38px);position:sticky;top:0;z-index:10}.top-left,.top-right{display:flex;align-items:center;gap:13px}.hamb{display:none;border:1px solid var(--line);background:#fff;border-radius:9px;width:38px;height:38px;font-size:19px;color:#344054}.crumb{font-size:12px;color:#98a2b3}.crumb b{color:#344054}.top-right .userchip{width:34px;height:34px;border-radius:50%;display:grid;place-items:center;background:#eaf1ff;color:var(--blue);font-weight:800}.connection{display:flex;align-items:center;gap:7px;color:var(--muted);font-size:11px;padding:7px 10px;border:1px solid var(--line);border-radius:99px}.dot{width:7px;height:7px;border-radius:50%;background:#98a2b3}.connection.ok .dot{background:var(--green)}.connection.bad .dot{background:var(--red)}.content{max-width:1500px;margin:auto;padding:30px clamp(18px,3vw,38px) 60px}.page{display:none}.page.active{display:block}.pagehead{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;margin-bottom:24px}.pagehead h1{font-size:26px;letter-spacing:-.8px;margin:0 0 4px}.pagehead p{margin:0;color:var(--muted);font-size:13px}.actions{display:flex;gap:9px;flex-wrap:wrap}.metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:15px}.metric,.card{background:var(--paper);border:1px solid var(--line);border-radius:13px;box-shadow:var(--shadow)}.metric{padding:18px}.metric-top{display:flex;align-items:center;justify-content:space-between;color:var(--muted);font-size:11px;font-weight:650}.metric-icon{width:34px;height:34px;border-radius:10px;background:var(--blueSoft);color:var(--blue);display:grid;place-items:center;font-size:16px}.metric strong{display:block;font-size:29px;letter-spacing:-1px;margin:13px 0 2px}.metric small{color:#98a2b3;font-size:10px}.card{margin-top:20px;overflow:hidden}.card-head{padding:17px 19px;display:flex;justify-content:space-between;align-items:center;gap:12px;border-bottom:1px solid var(--line)}.card-head h2{font-size:14px;margin:0}.card-head p{font-size:11px;color:var(--muted);margin:3px 0 0}.search{width:min(260px,45vw);border:1px solid #d7dde7;border-radius:8px;padding:9px 11px;outline:none}.tablewrap{overflow-x:auto}table{border-collapse:collapse;width:100%;min-width:690px}th{text-align:left;background:#fafbfc;color:#98a2b3;font-size:10px;letter-spacing:.8px;text-transform:uppercase;padding:12px 18px;font-weight:800}td{padding:13px 18px;border-top:1px solid #edf0f4;font-size:12px;vertical-align:middle}tbody tr:hover{background:#fbfcfe}.slug{font-weight:750;color:#1d2939}.url{display:block;max-width:280px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#667085;font-size:11px}.pill{display:inline-flex;align-items:center;border-radius:99px;padding:4px 8px;font-size:10px;font-weight:750;background:#ecfdf3;color:#087443}.pill.fail{background:#fff1f0;color:#c4322a}.rowactions{display:flex;gap:6px}.empty{text-align:center;padding:40px 15px;color:#98a2b3;font-size:12px}.empty strong{display:block;color:#344054;font-size:13px;margin-bottom:4px}.formgrid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:18px}.pad{padding:20px}.pad h2{font-size:14px;margin:0 0 4px}.pad>p{font-size:11px;color:var(--muted);margin:0 0 18px}.field{margin:14px 0}.message{font-size:11px;color:var(--green);white-space:pre-wrap;overflow-wrap:anywhere;margin-top:10px}.message.error{color:var(--red)}.settingrow{display:flex;justify-content:space-between;align-items:center;gap:20px;padding:16px 0;border-bottom:1px solid var(--line)}.settingrow:last-child{border:0}.settingrow strong{display:block;font-size:12px}.settingrow small{color:var(--muted);font-size:11px}.overlay{display:none;position:fixed;inset:0;background:#10182866;z-index:15}.overlay.show{display:block}.toast{position:fixed;right:20px;bottom:20px;z-index:40;background:#101828;color:#fff;border-radius:10px;padding:12px 16px;box-shadow:0 10px 30px #10182830;font-size:12px;max-width:min(420px,calc(100vw - 40px))}.toast.bad{background:#9f2828}.hidden{display:none!important}
@media(max-width:1000px){.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:720px){.sidebar{transform:translateX(-100%);width:270px;box-shadow:10px 0 35px #10182815}.sidebar.open{transform:translateX(0)}.workspace{margin-left:0}.hamb{display:block}.topbar{height:62px;padding:0 14px}.top-right .connection{display:none}.content{padding:22px 14px 45px}.pagehead{align-items:flex-start;flex-direction:column}.pagehead h1{font-size:23px}.formgrid{grid-template-columns:1fr}.login{grid-template-columns:1fr}.login-side{display:none}.login-form-wrap{min-height:100vh;padding:22px}.card-head{align-items:flex-start;flex-direction:column}.search{width:100%;max-width:none}.metrics{gap:9px}.metric{padding:14px}.metric strong{font-size:24px}.top-right{gap:7px}}
@media(max-width:390px){.metrics{grid-template-columns:1fr 1fr}.metric-top{font-size:10px}.metric-icon{width:29px;height:29px}}
</style>
</head>
<body>
<section class="login" id="loginView">
 <div class="login-side"><div class="brand"><div class="brandmark">K</div><div>KaFi CND</div></div><div class="login-copy"><div class="eyebrow">CONTROL CENTER</div><h1>Your streams.<br>One command center.</h1><p>Manage channel endpoints, import playlists and monitor HLS responses from one secure workspace.</p></div><div class="login-foot">KaFi CND Admin Console · Secure access</div></div>
 <div class="login-form-wrap"><div class="login-card"><div class="brand" style="color:#101828;margin-bottom:35px"><div class="brandmark">K</div><div>KaFi CND</div></div><div class="eyebrow" style="color:#2563eb">ADMIN ACCESS</div><h2>Welcome back</h2><p>Sign in to manage your channel infrastructure.</p><form id="loginForm"><div class="field"><label for="token">Admin access token</label><input id="token" type="password" placeholder="Enter your ADMIN_TOKEN" autocomplete="current-password" required><div class="hint">Your token stays in this browser session only. It is never saved to local storage.</div></div><button class="btn primary full" id="connectBtn" type="submit">Secure sign in <span>→</span></button><div class="message error" id="loginMessage"></div></form></div></div>
</section>
<div class="app" id="app">
 <aside class="sidebar" id="sidebar">
  <div class="sidebrand"><div class="brandmark">K</div><div><strong>KaFi CND</strong><small>ADMIN CONSOLE</small></div></div>
  <div class="navlabel">WORKSPACE</div><nav class="nav">
   <button class="active" data-page="overview"><span class="navicon">▦</span>Overview</button>
   <button data-page="channels"><span class="navicon">▤</span>Channels</button>
   <button data-page="add"><span class="navicon">＋</span>Add channel</button>
   <button data-page="import"><span class="navicon">⇧</span>Bulk import</button>
   <button data-page="monitor"><span class="navicon">◉</span>Stream monitor</button>
  </nav>
  <div class="navlabel">SYSTEM</div><nav class="nav"><button data-page="settings"><span class="navicon">⚙</span>Settings</button></nav>
  <div class="sidebottom">KaFi CND · HLS endpoint manager<br>Connected to Cloudflare Worker</div>
 </aside>
 <div class="overlay" id="overlay"></div>
 <div class="workspace">
  <header class="topbar"><div class="top-left"><button class="hamb" id="hamb" aria-label="Open navigation">☰</button><div class="crumb">KaFi CND <span style="color:#c0c7d2">/</span> <b id="crumb">Overview</b></div></div><div class="top-right"><span class="connection" id="connection"><i class="dot"></i><span id="connectionText">Not connected</span></span><button class="btn secondary small" id="refresh">↻ Refresh</button><span class="userchip">K</span><button class="btn secondary small" id="logout">Logout</button></div></header>
  <main class="content">
   <section class="page active" id="page-overview"><div class="pagehead"><div><h1>Overview</h1><p>Here's the current status of your HLS channel workspace.</p></div><div class="actions"><button class="btn secondary" data-go="import">Import playlist</button><button class="btn primary" data-go="add">＋ Add channel</button></div></div>
    <div class="metrics">
     <div class="metric"><div class="metric-top">Total channels <span class="metric-icon">▤</span></div><strong id="total">—</strong><small>Channel mappings stored in KV</small></div>
     <div class="metric"><div class="metric-top">API connection <span class="metric-icon">⌁</span></div><strong id="apiState" style="font-size:21px">Offline</strong><small id="apiHint">Authentication required</small></div>
     <div class="metric"><div class="metric-top">Last refresh <span class="metric-icon">◷</span></div><strong id="lastSync" style="font-size:19px">—</strong><small>Current browser session</small></div>
     <div class="metric"><div class="metric-top">Stream checks <span class="metric-icon">◎</span></div><strong id="checkCount">0</strong><small>Manual checks this session</small></div>
    </div>
    <div class="card"><div class="card-head"><div><h2>Recently available channels</h2><p>Latest channel records returned by your Worker.</p></div><button class="btn soft small" data-go="channels">View all channels →</button></div><div class="tablewrap"><table><thead><tr><th>Channel</th><th>HLS output</th><th>Last updated</th><th>Record</th><th>Action</th></tr></thead><tbody id="recentRows"><tr><td colspan="5"><div class="empty"><strong>Loading channel inventory</strong>Connect to your Worker to view channels.</div></td></tr></tbody></table></div></div>
   </section>
   <section class="page" id="page-channels"><div class="pagehead"><div><h1>Channels</h1><p>Manage every named HLS endpoint in your Cloudflare KV namespace.</p></div><div class="actions"><button class="btn primary" data-go="add">＋ Add channel</button></div></div><div class="card"><div class="card-head"><div><h2>Channel inventory</h2><p>Search, edit, test, copy or remove channel mappings.</p></div><input class="search" id="search" type="search" placeholder="Search by slug or source URL"></div><div class="tablewrap"><table><thead><tr><th>Channel</th><th>Source URL</th><th>Updated</th><th>Output</th><th>Actions</th></tr></thead><tbody id="channelRows"></tbody></table></div></div></section>
   <section class="page" id="page-add"><div class="pagehead"><div><h1 id="formHeading">Add channel</h1><p>Create or update a named HLS endpoint. The public output URL is generated automatically.</p></div></div><div class="card pad" style="max-width:760px"><h2>Channel configuration</h2><p>Use a simple lowercase slug and a direct HTTP or HTTPS source playlist URL.</p><div class="field"><label for="slug">Channel slug</label><input id="slug" maxlength="64" placeholder="star-jalsha"><div class="hint">Example: star-jalsha-hd. Use lowercase letters, numbers and hyphens.</div></div><div class="field"><label for="source">Original stream URL</label><input id="source" type="url" placeholder="https://origin.example/master.m3u8"></div><div class="field"><label>Generated HLS endpoint</label><input id="outputPreview" readonly value="https://cnd.ktv.xyz.ci/channels/{slug}/index.m3u8"></div><div class="actions"><button class="btn primary" id="save">Save channel</button><button class="btn secondary hidden" id="cancelEdit">Cancel edit</button></div><div class="message" id="saveMessage"></div></div></section>
   <section class="page" id="page-import"><div class="pagehead"><div><h1>Bulk import</h1><p>Bring multiple channel entries into your Worker in one operation.</p></div></div><div class="card pad" style="max-width:900px"><h2>Playlist importer</h2><p>Paste an M3U playlist or a list of Channel Name | URL entries.</p><div class="field"><label for="bulk">Playlist content</label><textarea id="bulk" placeholder="#EXTM3U&#10;#EXTINF:-1,Star Jalsha&#10;https://example.com/master.m3u8"></textarea></div><div class="actions"><button class="btn primary" id="importBtn">Import channels</button><button class="btn secondary" id="clearBulk">Clear</button></div><div class="message" id="bulkMessage"></div><div class="hint">Existing channel slugs will be updated. Import uses the same authenticated channel API as manual entry.</div></div></section>
   <section class="page" id="page-monitor"><div class="pagehead"><div><h1>Stream monitor</h1><p>Run on-demand checks against your public HLS playlist endpoints.</p></div><div class="actions"><button class="btn primary" id="checkAll">Run all checks</button></div></div><div class="metrics"><div class="metric"><div class="metric-top">Checks this session <span class="metric-icon">◎</span></div><strong id="monitorCount">0</strong><small>Manual browser-side checks</small></div><div class="metric"><div class="metric-top">Passed <span class="metric-icon">✓</span></div><strong id="passedCount">0</strong><small>Valid #EXTM3U responses</small></div><div class="metric"><div class="metric-top">Failed <span class="metric-icon">!</span></div><strong id="failedCount">0</strong><small>HTTP, network or playlist errors</small></div><div class="metric"><div class="metric-top">Coverage <span class="metric-icon">⌁</span></div><strong id="coverage">0%</strong><small>Of currently saved channels</small></div></div><div class="card"><div class="card-head"><div><h2>Check results</h2><p>Results exist only in this open browser session; they are not server-side monitoring.</p></div></div><div class="tablewrap"><table><thead><tr><th>Channel</th><th>Endpoint</th><th>Result</th><th>Response time</th><th>Action</th></tr></thead><tbody id="monitorRows"><tr><td colspan="5"><div class="empty"><strong>No checks performed</strong>Run a check to test your channel endpoints.</div></td></tr></tbody></table></div></div></section>
   <section class="page" id="page-settings"><div class="pagehead"><div><h1>Settings</h1><p>Connection details and security controls for this admin session.</p></div></div><div class="card pad" style="max-width:820px"><h2>Worker connection</h2><p>Current application endpoint and authenticated API status.</p><div class="settingrow"><div><strong>Worker dashboard</strong><small>Admin interface served by your Cloudflare Worker</small></div><span class="pill">Connected page</span></div><div class="settingrow"><div><strong>API authentication</strong><small id="settingsAuth">Not authenticated</small></div><span class="pill fail" id="authPill">Signed out</span></div><div class="settingrow"><div><strong>Channel storage</strong><small>Cloudflare KV · CHANNELS binding</small></div><span class="pill">Configured</span></div><div class="settingrow"><div><strong>Session token</strong><small>Held in memory only; cleared when you sign out or close this page.</small></div><button class="btn danger small" id="settingsLogout">Sign out</button></div></div><div class="card pad" style="max-width:820px"><h2>About stream checks</h2><p>Checks are initiated by this browser against each public HLS endpoint. They are not continuous monitoring and do not measure viewer traffic, bandwidth or uptime history.</p></div></section>
  </main>
 </div>
</div>
<div class="toast hidden" id="toast" role="status" aria-live="polite"></div>
<script>
(function(){
"use strict";
var $=function(id){return document.getElementById(id);};
var token="",channels=[],editing=null,checks={},passed=0,failed=0,toastTimer=null,currentPage="overview";
var labels={overview:"Overview",channels:"Channels",add:"Add channel",import:"Bulk import",monitor:"Stream monitor",settings:"Settings"};
function notify(msg,bad){var el=$("toast");el.textContent=msg;el.className="toast"+(bad?" bad":"");clearTimeout(toastTimer);toastTimer=setTimeout(function(){el.classList.add("hidden");},4200);}
function setConnection(ok,label){$("connection").className="connection "+(ok?"ok":"bad");$("connectionText").textContent=label;$("apiState").textContent=ok?"Online":"Offline";$("apiState").style.color=ok?"var(--green)":"var(--red)";$("apiHint").textContent=ok?"Authenticated Worker API":"Authentication required";$("settingsAuth").textContent=ok?"Authenticated for this session":"Not authenticated";$("authPill").textContent=ok?"Authenticated":"Signed out";$("authPill").className="pill"+(ok?"":" fail");}
function authHeaders(){return {"Authorization":"Bearer "+token};}
async function api(path,opt){opt=opt||{};var headers=Object.assign({},authHeaders(),opt.headers||{});var res=await fetch(path,{method:opt.method||"GET",headers:headers,body:opt.body,cache:"no-store"});var body=await res.text();if(!res.ok)throw new Error("HTTP "+res.status+(body?": "+body.slice(0,180):""));if(!body)return {};try{return JSON.parse(body);}catch(e){return body;}}
function safe(tag,cls,txt){var n=document.createElement(tag);if(cls)n.className=cls;n.textContent=txt==null?"":String(txt);return n;}
function button(txt,kind,fn){var b=document.createElement("button");b.className="btn small "+kind;b.type="button";b.textContent=txt;b.addEventListener("click",fn);return b;}
function date(v){if(!v)return "—";var d=new Date(v);return isFinite(d.getTime())?d.toLocaleString():"—";}
function showApp(){ $("loginView").style.display="none";$("app").style.display="block"; }
function showLogin(){ $("app").style.display="none";$("loginView").style.display="grid";$("token").value="";$("loginMessage").textContent="";token="";setConnection(false,"Signed out");}
function go(page){if(!labels[page])return;currentPage=page;document.querySelectorAll(".page").forEach(function(el){el.classList.toggle("active",el.id==="page-"+page);});document.querySelectorAll(".nav button").forEach(function(el){el.classList.toggle("active",el.getAttribute("data-page")===page);});$("crumb").textContent=labels[page];closeMenu();if(page==="channels")renderChannels();if(page==="monitor")renderMonitor();}
function openMenu(){$("sidebar").classList.add("open");$("overlay").classList.add("show");}
function closeMenu(){$("sidebar").classList.remove("open");$("overlay").classList.remove("show");}
function renderRecent(){var body=$("recentRows");body.textContent="";var list=channels.slice(0,6);if(!list.length){var tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=5;td.append(safe("div","empty","No channel mappings found. Add a channel to get started."));tr.append(td);body.append(tr);return;}list.forEach(function(ch){var tr=document.createElement("tr"),a=document.createElement("td"),o=document.createElement("td"),u=document.createElement("td"),s=document.createElement("td"),act=document.createElement("td");a.append(safe("span","slug",ch.slug));o.append(safe("span","url",ch.output));u.textContent=date(ch.updatedAt);s.append(safe("span","pill","Saved"));act.append(button("Copy URL","soft",function(){copy(ch.output);}));tr.append(a,o,u,s,act);body.append(tr);});}
function renderChannels(){var body=$("channelRows");if(!body)return;body.textContent="";var q=($("search").value||"").trim().toLowerCase(),list=channels.filter(function(c){return (c.slug+" "+c.url).toLowerCase().indexOf(q)>=0;});if(!list.length){var tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=5;var box=safe("div","empty","");box.append(safe("strong","",channels.length?"No matching channels":"No channels saved"),document.createTextNode(channels.length?"Try another search term.":"Create a channel or import a playlist."));td.append(box);tr.append(td);body.append(tr);return;}list.forEach(function(ch){var tr=document.createElement("tr"),name=document.createElement("td"),src=document.createElement("td"),updated=document.createElement("td"),output=document.createElement("td"),actions=document.createElement("td");name.append(safe("span","slug",ch.slug));src.append(safe("span","url",ch.url));updated.textContent=date(ch.updatedAt);output.append(safe("span","url",ch.output));actions.className="rowactions";actions.append(button("Edit","secondary",function(){startEdit(ch);}),button("Test","soft",function(){test(ch.slug);}),button("Copy","secondary",function(){copy(ch.output);}),button("Delete","danger",function(){remove(ch.slug);}));tr.append(name,src,updated,output,actions);body.append(tr);});}
function renderMonitor(){var body=$("monitorRows");body.textContent="";var ids=Object.keys(checks),ok=ids.filter(function(k){return checks[k].ok;}).length,bad=ids.length-ok;$("monitorCount").textContent=ids.length;$("passedCount").textContent=ok;$("failedCount").textContent=bad;$("coverage").textContent=channels.length?Math.round(ids.length/channels.length*100)+"%":"0%";if(!ids.length){var tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=5;td.append(safe("div","empty","Run a check to see results here."));tr.append(td);body.append(tr);return;}ids.forEach(function(slug){var r=checks[slug],ch=channels.find(function(x){return x.slug===slug;}),tr=document.createElement("tr"),a=document.createElement("td"),b=document.createElement("td"),c=document.createElement("td"),d=document.createElement("td"),e=document.createElement("td");a.textContent=slug;b.append(safe("span","url",ch?ch.output:""));c.append(safe("span","pill"+(r.ok?"":" fail"),r.ok?"Valid playlist":r.error));d.textContent=r.ms+" ms";e.append(button("Retest","soft",function(){test(slug);}));tr.append(a,b,c,d,e);body.append(tr);});}
function updateCounters(){$("total").textContent=channels.length;$("lastSync").textContent=new Date().toLocaleTimeString();$("checkCount").textContent=Object.keys(checks).length;renderRecent();renderChannels();renderMonitor();}
async function load(silent){if(!token)return;try{var data=await api("/admin/channels");channels=Array.isArray(data.channels)?data.channels:[];channels.sort(function(a,b){return a.slug.localeCompare(b.slug);});setConnection(true,"Connected");updateCounters();if(!silent)notify("Channel inventory refreshed.");return true;}catch(e){setConnection(false,"Connection failed");if(e.message.indexOf("401")>=0){token="";showLogin();$("loginMessage").textContent="Authentication failed. Check your admin token.";}else notify(e.message,true);return false;}}
async function signIn(value){token=value;var b=$("connectBtn");b.disabled=true;b.textContent="Connecting…";$("loginMessage").textContent="";try{var ok=await load(true);if(ok){showApp();go("overview");notify("Securely connected to KaFi CND.");}else if(token){$("loginMessage").textContent="Unable to connect. Check the token and try again.";}}finally{b.disabled=false;b.innerHTML='Secure sign in <span>→</span>';}}
function slugify(s){return String(s||"channel").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"").slice(0,64)||"channel";}
function validSlug(s){return /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(s);}
function startEdit(ch){editing=ch.slug;$("slug").value=ch.slug;$("source").value=ch.url;$("formHeading").textContent="Edit channel";$("save").textContent="Save changes";$("cancelEdit").classList.remove("hidden");preview();go("add");}
function resetForm(){$("slug").value="";$("source").value="";editing=null;$("formHeading").textContent="Add channel";$("save").textContent="Save channel";$("cancelEdit").classList.add("hidden");preview();$("saveMessage").textContent="";}
function preview(){$("outputPreview").value="https://cnd.ktv.xyz.ci/channels/"+(slugify($("slug").value)||"{slug}")+"/index.m3u8";}
async function save(){var slug=$("slug").value.trim(),url=$("source").value.trim(),old=editing;if(!validSlug(slug)){$("saveMessage").textContent="Use lowercase letters, numbers and hyphens for the slug.";$("saveMessage").className="message error";return;}try{var u=new URL(url);if(!["http:","https:"].includes(u.protocol))throw 0;}catch(e){$("saveMessage").textContent="Enter a valid absolute HTTP/HTTPS playlist URL.";$("saveMessage").className="message error";return;}var b=$("save");b.disabled=true;try{await api("/admin/channels/"+encodeURIComponent(slug),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({url:url})});if(old&&old!==slug)await api("/admin/channels/"+encodeURIComponent(old),{method:"DELETE"});resetForm();await load(true);notify(old?"Channel updated.":"Channel created.");go("channels");}catch(e){$("saveMessage").textContent=e.message;$("saveMessage").className="message error";}finally{b.disabled=false;}}
async function remove(slug){if(!confirm("Delete channel '"+slug+"' from Cloudflare KV?"))return;try{await api("/admin/channels/"+encodeURIComponent(slug),{method:"DELETE"});delete checks[slug];await load(true);notify("Channel deleted.");}catch(e){notify(e.message,true);}}
function copy(value){if(navigator.clipboard&&window.isSecureContext){navigator.clipboard.writeText(value).then(function(){notify("HLS URL copied.");}).catch(function(){notify("Clipboard access was blocked.",true);});return;}var t=document.createElement("textarea");t.value=value;document.body.append(t);t.select();var ok=false;try{ok=document.execCommand("copy");}catch(e){}t.remove();notify(ok?"HLS URL copied.":"Unable to copy URL.",!ok);}
async function test(slug){var ch=channels.find(function(x){return x.slug===slug;});if(!ch)return;var started=Date.now();try{var res=await fetch(ch.output,{method:"GET",cache:"no-store"});var body=await res.text();if(!res.ok)throw new Error("HTTP "+res.status);if(!body.trimStart().startsWith("#EXTM3U"))throw new Error("Invalid HLS playlist");checks[slug]={ok:true,ms:Date.now()-started,error:""};}catch(e){checks[slug]={ok:false,ms:Date.now()-started,error:e.message};}updateCounters();notify(slug+": "+(checks[slug].ok?"playlist valid":"check failed"),!checks[slug].ok);}
async function checkAll(){var b=$("checkAll");b.disabled=true;b.textContent="Checking…";for(var i=0;i<channels.length;i++){await test(channels[i].slug);}b.disabled=false;b.textContent="Run all checks";go("monitor");}
function parsePlaylist(raw){var lines=raw.split(/\r?\n/),items=[],name="";lines.forEach(function(rawLine){var line=rawLine.trim();if(!line)return;if(line.indexOf("#EXTINF")===0){var comma=line.lastIndexOf(","),title=comma>=0?line.slice(comma+1).trim():"",m=line.match(/tvg-name="([^"]+)"/i);name=(m&&m[1])||title;return;}if(line.charAt(0)==="#")return;var label=name,link=line;if(line.indexOf("|")>=0){var parts=line.split("|");label=parts.shift().trim();link=parts.join("|").trim();}if(/^https?:\/\//i.test(link)){if(!label){try{label=new URL(link).pathname.split("/").filter(Boolean).pop()||new URL(link).hostname;}catch(e){label="channel-"+(items.length+1);}}items.push({slug:slugify(label),url:link});name="";}});return items;}
async function bulkImport(){var items=parsePlaylist($("bulk").value),b=$("importBtn");if(!items.length){$("bulkMessage").textContent="No valid HTTP/HTTPS stream entries found.";$("bulkMessage").className="message error";return;}b.disabled=true;var good=0,errors=[];for(var i=0;i<items.length;i++){try{await api("/admin/channels/"+encodeURIComponent(items[i].slug),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({url:items[i].url})});good++;}catch(e){errors.push(items[i].slug+": "+e.message);}}$("bulkMessage").className="message"+(errors.length?" error":"");$("bulkMessage").textContent="Imported "+good+" of "+items.length+" entries."+(errors.length?"\n"+errors.join("\n"):"");b.disabled=false;await load(true);notify("Import completed: "+good+" saved, "+errors.length+" failed.",!!errors.length);}
document.querySelectorAll(".nav button").forEach(function(b){b.addEventListener("click",function(){go(b.getAttribute("data-page"));});});document.querySelectorAll("[data-go]").forEach(function(b){b.addEventListener("click",function(){go(b.getAttribute("data-go"));});});
$("loginForm").addEventListener("submit",function(e){e.preventDefault();var value=$("token").value.trim();if(value)signIn(value);});
$("hamb").addEventListener("click",openMenu);$("overlay").addEventListener("click",closeMenu);$("refresh").addEventListener("click",function(){load(false);});$("logout").addEventListener("click",showLogin);$("settingsLogout").addEventListener("click",showLogin);$("slug").addEventListener("input",preview);$("save").addEventListener("click",save);$("cancelEdit").addEventListener("click",resetForm);$("search").addEventListener("input",renderChannels);$("importBtn").addEventListener("click",bulkImport);$("clearBulk").addEventListener("click",function(){$("bulk").value="";$("bulkMessage").textContent="";});$("checkAll").addEventListener("click",checkAll);
setConnection(false,"Not connected");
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
