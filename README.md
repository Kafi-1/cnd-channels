# cnd-channels

Create stable, readable HLS URLs from HTTP or HTTPS source playlists using a Cloudflare Worker.

Example output:
`https://YOUR-WORKER.workers.dev/channels/star-jalsha/index.m3u8`

## Architecture

- **cnd-channels** is the public router. It maps a friendly channel slug to its source URL in Cloudflare KV and rewrites HLS playlist references.
- **channels-proxy** is an optional private Cloudflare Worker Service Binding used for upstream fetches. If the binding is not configured, cnd-channels fetches upstream itself.
- Relative variant playlists, media segments, and URI attributes such as EXT-X-KEY / EXT-X-MAP are rewritten through the same channel path.

## Cloudflare setup

1. Create a Workers KV namespace named `CHANNELS`.
2. In this repo's Cloudflare Worker settings, bind that namespace as **CHANNELS**.
3. Add a Worker secret named **ADMIN_TOKEN** with a long random value.
4. Deploy this repository as a Worker. The entry point is `src/index.js`.
5. Optional: deploy the `channels-proxy` repository as a Worker named `channels-proxy`, then add a Service Binding to this Worker: binding **CHANNEL_PROXY**, service **channels-proxy**. Without this binding, direct fetch is used.

If using Wrangler locally, replace the KV namespace ID in `wrangler.toml` with the namespace ID created in your Cloudflare account. Configure the secret with `wrangler secret put ADMIN_TOKEN`.

## Add a channel

Send an authenticated POST request:

```sh
curl -X POST "https://YOUR-WORKER.workers.dev/admin/channels/star-jalsha" \
  -H "Authorization: Bearer YOUR_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://origin.example/live/master.m3u8"}'
```

Response includes the output URL. Channel slugs may contain lowercase letters, numbers, and hyphens.

Delete a channel:

```sh
curl -X DELETE "https://YOUR-WORKER.workers.dev/admin/channels/star-jalsha" \
  -H "Authorization: Bearer YOUR_ADMIN_TOKEN"
```

## Important behavior and limits

- Both `http://` and `https://` source URLs are accepted. Actual reachability depends on the origin, Cloudflare egress rules, and whether the source requires special headers, cookies, tokens, or IP allowlisting.
- This is an HLS URL proxy/rewriter, not a transcoder. It does not convert arbitrary video files or unsupported streaming formats into HLS.
- The origin must return a valid HLS playlist beginning with `#EXTM3U`.
- Some providers require custom Referer, Origin, Cookie, or User-Agent values; this initial version sends a generic User-Agent and forwards Range/conditional request headers.
- Protect the admin token. Anyone who obtains it can register or delete channel mappings.
- Playback endpoints are public by design. Only add streams you are authorized to distribute.
