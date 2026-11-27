# Cloudflare Worker

`worker.mjs` is a configurable reverse-proxy worker for the gateway's public member/admin web paths. It applies no-store headers to responses, blocks cross-site requests except the exact Discord OAuth callback GET, preserves independent `Set-Cookie` fields, rewrites the member API base URL, and only permits fixed internal OAuth return paths.

Configure these plain-text variables in the Worker deployment environment; do not put production hostnames or credentials in this repository:

- `PUBLIC_HOST`: the public hostname routed to this Worker, such as `gateway.example.com`.
- `GATEWAY_ORIGIN`: the HTTPS origin of the gateway server the Worker proxies to, such as `https://origin.example.com` (origin only; no path, query, or fragment).

The gateway server has its own `PUBLIC_HOST` setting. Set that server-side value to the hostname in `GATEWAY_ORIGIN` so its host allowlist accepts the Worker's upstream request. Keep OAuth's `DISCORD_OAUTH_REDIRECT_URI` set to the public hostname and the fixed path `/api/member/discord/callback`.

This Worker source contains no production routes or credentials. Use the synthetic `*.example` hosts in the tests as placeholders only. OAuth identity checks, independent administrator sessions, and first-time member creation run on the gateway origin. After the gateway has verified OAuth, an allowlisted ordinary account is created only when its owner completes the standard Discord authorization; the callback returns the fixed `registered` result for first-time accounts.
