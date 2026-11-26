import assert from 'node:assert/strict';
import worker from './worker.mjs';

const PUBLIC = 'https://gateway.example';
const UPSTREAM = 'https://origin.example';
const ENV = { PUBLIC_HOST: 'gateway.example', GATEWAY_ORIGIN: UPSTREAM };
let upstreamCalls = 0;
let lastRequest;
let mode = 'normal';
let callbackLocation = '/account.html?discord=success';
const transactionCookie = 'nai_discord_transaction=synthetic-txn; Path=/api/member/discord; Max-Age=300; Secure; HttpOnly; SameSite=Lax';
const adminCookie = 'nai_admin_session=synthetic-admin; Path=/api/admin; Secure; HttpOnly; SameSite=Lax';

globalThis.fetch = async request => {
  upstreamCalls++;
  lastRequest = request;
  const url = new URL(request.url);
  assert.equal(url.origin, UPSTREAM);
  if (mode === 'throw') throw new Error('synthetic upstream failure');
  if (url.pathname === '/api/member/discord/callback') {
    const headers = new Headers({ location: callbackLocation });
    headers.append('set-cookie', transactionCookie);
    headers.append('set-cookie', adminCookie);
    return new Response(null, { status: 303, headers });
  }
  if (url.pathname === '/api/member/key') {
    if (mode === 'invalid-json') return new Response('{', { status: 200, headers: { 'content-type': 'application/json' } });
    if (mode === 'no-base-url') return new Response(JSON.stringify({ account: 'member' }), {
      status: 200, headers: { 'content-type': 'application/json', etag: 'old-etag' },
    });
    return new Response(JSON.stringify({ baseUrl: `${UPSTREAM}/v1`, account: 'member' }), {
      status: 200, headers: { 'content-type': 'application/json', etag: 'old-etag' },
    });
  }
  if (mode === 'cookies') {
    const headers = new Headers();
    headers.append('set-cookie', transactionCookie);
    headers.append('set-cookie', adminCookie);
    return new Response('cookie proxy', { status: 200, headers });
  }
  if (mode === 'sse') return new Response('event: ping\ndata: synthetic\n\n', { status: 200, headers: {
    'content-type': 'text/event-stream', 'cache-control': 'public, max-age=600',
  }});
  if (mode === 'error') return new Response('synthetic upstream error', { status: 500, headers: { 'cache-control': 'public, max-age=600' } });
  return new Response('ok', { status: 200, headers: { 'cache-control': 'public, max-age=600' } });
};

const call = (path, method = 'GET', headers = {}, env = ENV) => worker.fetch(new Request(`${PUBLIC}${path}`, { method, headers }), env);
const assertNoStore = response => {
  assert.equal(response.headers.get('cache-control'), 'private, no-store, no-cache, max-age=0, must-revalidate');
  assert.equal(response.headers.get('cdn-cache-control'), 'no-store');
  assert.equal(response.headers.get('cloudflare-cdn-cache-control'), 'no-store');
};

let response = await worker.fetch(new Request(`${PUBLIC}/`), {});
assert.equal(response.status, 503); assertNoStore(response);
response = await worker.fetch(new Request(`${PUBLIC}/`), { ...ENV, GATEWAY_ORIGIN: 'http://origin.example' });
assert.equal(response.status, 503); assertNoStore(response);

const beforeWrongHost = upstreamCalls;
response = await worker.fetch(new Request('https://wrong.example/api/member/me'), ENV);
assert.equal(response.status, 404); assertNoStore(response); assert.equal(upstreamCalls, beforeWrongHost);

// All member/admin responses, including upstream errors and streams, are no-store.
for (const path of ['/api/member/me', '/api/member/auth-mode', '/api/admin/member-management', '/account.html', '/admin/members.js']) {
  mode = 'normal';
  response = await call(path);
  assert.equal(response.status, 200, path); assertNoStore(response);
}
mode = 'error';
response = await call('/api/admin/member-management');
assert.equal(response.status, 500); assertNoStore(response);
mode = 'sse';
response = await call('/api/member/shared-events');
assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'text/event-stream'); assertNoStore(response);

// Same-origin metadata is rewritten to the gateway origin before proxying.
mode = 'normal';
response = await call('/api/member/me', 'GET', { Origin: PUBLIC });
assert.equal(response.status, 200); assert.equal(lastRequest.headers.get('origin'), UPSTREAM); assert.equal(lastRequest.headers.get('host'), null); assertNoStore(response);

// Cross-site requests are blocked except the exact GET OAuth callback.
const crossSite = { Origin: 'https://discord.com', 'Sec-Fetch-Site': 'cross-site' };
const beforeCrossSite = upstreamCalls;
for (const [path, method] of [
  ['/api/member/me', 'GET'], ['/api/admin/member-management', 'GET'], ['/account.html', 'GET'],
  ['/api/member/discord/start', 'GET'], ['/api/member/discord/callback', 'POST'],
]) {
  response = await call(path, method, crossSite);
  assert.equal(response.status, 403, `${method} ${path}`); assertNoStore(response);
}
assert.equal(upstreamCalls, beforeCrossSite);

// Public key rewriting remains no-store even on early return.
mode = 'normal';
response = await call('/api/member/key');
assert.equal((await response.json()).baseUrl, `${PUBLIC}/v1`); assertNoStore(response); assert.equal(response.headers.get('etag'), null);
mode = 'invalid-json';
response = await call('/api/member/key');
assert.equal(response.status, 502); assertNoStore(response);
mode = 'no-base-url';
response = await call('/api/member/key');
assert.deepEqual(await response.json(), { account: 'member' }); assertNoStore(response); assert.equal(response.headers.get('etag'), null);

// Independent Set-Cookie values survive a normal proxy response.
mode = 'cookies';
response = await call('/api/member/me');
assert.deepEqual(response.headers.getSetCookie(), [transactionCookie, adminCookie]); assertNoStore(response);

// OAuth only accepts fixed internal destinations and supports explicit registration success.
mode = 'normal';
for (const result of ['invalid-state', 'denied', 'failed', 'not-allowed', 'unlinked', 'success', 'registered']) {
  callbackLocation = `${UPSTREAM}/account.html?discord=${result}`;
  response = await call('/api/member/discord/callback?state=synthetic', 'GET', crossSite);
  assert.equal(response.status, 200, result);
  assert.match(await response.text(), new RegExp(`account\\.html\\?discord=${result}`));
  assert.equal(response.headers.get('clear-site-data'), '"cache"'); assertNoStore(response);
  assert.deepEqual(response.headers.getSetCookie(), [transactionCookie, adminCookie]);
}
callbackLocation = `${UPSTREAM}/admin/members.html?discord=success`;
response = await call('/api/member/discord/callback', 'GET', crossSite);
assert.equal(response.status, 200); assert.match(await response.text(), /admin\/members\.html\?discord=success/); assertNoStore(response);
for (const target of [
  'https://evil.example/account.html?discord=success',
  `${UPSTREAM}/admin/members.html?discord=success&next=evil`,
  `${UPSTREAM}/other.html?discord=success`,
  `${UPSTREAM}/account.html?discord=success#fragment`,
]) {
  callbackLocation = target;
  response = await call('/api/member/discord/callback', 'GET', crossSite);
  assert.equal(response.status, 400); assert.equal(response.headers.get('location'), null); assertNoStore(response);
}
mode = 'throw';
response = await call('/api/member/me');
assert.equal(response.status, 502); assertNoStore(response);

console.log('Worker tests passed: environment config, no-store, redirects, registered flow, cookies, cross-site checks, key rewriting, SSE and upstream failures.');
