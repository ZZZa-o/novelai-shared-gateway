const HOP_BY_HOP = [
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
];
const DISCORD_RESULTS = new Set(['invalid-state', 'denied', 'failed', 'not-allowed', 'unlinked', 'success', 'registered']);
const NO_STORE_CACHE_CONTROL = 'private, no-store, no-cache, max-age=0, must-revalidate';
const DNS_HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

function noStoreHeaders(headers, { clearSiteData = false } = {}) {
  for (const name of HOP_BY_HOP) headers.delete(name);
  headers.set('Cache-Control', NO_STORE_CACHE_CONTROL);
  headers.set('CDN-Cache-Control', 'no-store');
  headers.set('Cloudflare-CDN-Cache-Control', 'no-store');
  if (clearSiteData) headers.set('Clear-Site-Data', '"cache"');
  return headers;
}

function configuration(env) {
  const publicHost = String(env?.PUBLIC_HOST || '').trim().toLowerCase();
  const rawOrigin = String(env?.GATEWAY_ORIGIN || '').trim();
  if (!DNS_HOST.test(publicHost) || !rawOrigin) return null;
  try {
    const parsed = new URL(rawOrigin);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') return null;
    return { publicHost, publicOrigin: `https://${publicHost}`, gatewayOrigin: parsed.origin };
  } catch { return null; }
}

function splitCombinedSetCookie(value) {
  return value ? value.split(/,\s*(?=[^;,\s=]+\s*=)/) : [];
}

function copyResponseHeaders(response) {
  const headers = new Headers(response.headers);
  const cookieHeaders = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : splitCombinedSetCookie(response.headers.get('set-cookie'));
  headers.delete('set-cookie');
  for (const cookie of cookieHeaders) headers.append('set-cookie', cookie);
  return headers;
}

function errorResponse(status, message, contentType = 'text/plain; charset=utf-8') {
  return new Response(message, {
    status,
    headers: noStoreHeaders(new Headers({ 'content-type': contentType })),
  });
}

function forbidden() {
  return errorResponse(403, 'Forbidden');
}

function internalRedirectTarget(location, gatewayOrigin) {
  try {
    const target = new URL(location, gatewayOrigin);
    if (target.origin !== gatewayOrigin || target.hash) return null;
    const result = target.searchParams.get('discord');
    if (target.searchParams.size !== 1 || !DISCORD_RESULTS.has(result)) return null;
    if (target.pathname === '/account.html' || target.pathname === '/admin/members.html') {
      return `${target.pathname}?discord=${encodeURIComponent(result)}`;
    }
  } catch {}
  return null;
}

export default {
  async fetch(request, env) {
    const config = configuration(env);
    if (!config) return errorResponse(503, 'Worker deployment configuration is incomplete.');

    const incoming = new URL(request.url);
    if (incoming.hostname !== config.publicHost) return errorResponse(404, 'Not found');

    // Only the exact GET callback may be a cross-site top-level OAuth return.
    const isDiscordCallback = request.method === 'GET' && incoming.pathname === '/api/member/discord/callback';
    const origin = request.headers.get('Origin');
    if (!isDiscordCallback && origin && origin !== config.publicOrigin) return forbidden();
    if (!isDiscordCallback && request.headers.get('Sec-Fetch-Site') === 'cross-site') return forbidden();

    const upstreamUrl = new URL(`${incoming.pathname}${incoming.search}`, config.gatewayOrigin);
    const headers = new Headers(request.headers);
    for (const name of HOP_BY_HOP) headers.delete(name);
    headers.delete('host');
    if (origin) headers.set('Origin', config.gatewayOrigin);
    const init = { method: request.method, headers, redirect: 'manual' };
    if (request.method !== 'GET' && request.method !== 'HEAD') init.body = request.body;

    let response;
    try {
      response = await fetch(new Request(upstreamUrl, init), { cf: { cacheTtl: 0 } });
    } catch {
      return errorResponse(502, 'Bad gateway');
    }

    const responseHeaders = noStoreHeaders(copyResponseHeaders(response));

    if (incoming.pathname === '/api/member/key' && response.status === 200) {
      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        try {
          const payload = await response.json();
          responseHeaders.delete('content-length');
          responseHeaders.delete('content-encoding');
          responseHeaders.delete('etag');
          responseHeaders.set('content-type', 'application/json; charset=utf-8');
          if (payload && typeof payload === 'object' && typeof payload.baseUrl === 'string') {
            payload.baseUrl = `${config.publicOrigin}/v1`;
          }
          return new Response(JSON.stringify(payload), {
            status: response.status, statusText: response.statusText, headers: responseHeaders,
          });
        } catch {
          return errorResponse(502, 'Invalid upstream JSON');
        }
      }
    }

    const location = responseHeaders.get('location');
    if (isDiscordCallback && response.status === 303) {
      const destination = location && internalRedirectTarget(location, config.gatewayOrigin);
      if (destination) {
        responseHeaders.delete('location');
        responseHeaders.delete('content-length');
        responseHeaders.delete('content-encoding');
        responseHeaders.delete('etag');
        responseHeaders.set('content-type', 'text/html; charset=utf-8');
        responseHeaders.set('referrer-policy', 'no-referrer');
        responseHeaders.set('x-content-type-options', 'nosniff');
        responseHeaders.set('content-security-policy', "default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
        responseHeaders.set('Clear-Site-Data', '"cache"');
        const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>正在返回页面</title><p>正在返回页面…</p><script>location.replace(${JSON.stringify(destination)})</script><noscript>请启用 JavaScript 后继续。</noscript></html>`;
        return new Response(html, { status: 200, headers: responseHeaders });
      }
      responseHeaders.delete('location');
      responseHeaders.delete('content-length');
      responseHeaders.delete('content-encoding');
      responseHeaders.delete('etag');
      responseHeaders.set('content-type', 'text/plain; charset=utf-8');
      return new Response('Invalid OAuth redirect', { status: 400, headers: responseHeaders });
    }

    if (location) {
      try {
        const redirectUrl = new URL(location, config.gatewayOrigin);
        if (redirectUrl.origin === config.gatewayOrigin) {
          responseHeaders.set('location', `${config.publicOrigin}${redirectUrl.pathname}${redirectUrl.search}${redirectUrl.hash}`);
        }
      } catch {
        responseHeaders.delete('location');
      }
    }
    return new Response(response.body, {
      status: response.status, statusText: response.statusText, headers: responseHeaders,
    });
  },
};
