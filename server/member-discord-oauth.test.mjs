import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { handleMemberRoutes } from './member-routes.js';

const allowedId = '111111111111111111';
const otherAllowedId = '222222222222222222';
const adminId = '666666666666666666';
const env = {
  DISCORD_OAUTH_ENABLED: 'true',
  DISCORD_OAUTH_CLIENT_ID: '123456789012345678',
  DISCORD_OAUTH_CLIENT_SECRET: 'synthetic-client-secret-value',
  DISCORD_OAUTH_REDIRECT_URI: 'https://nai.example/api/member/discord/callback',
  DISCORD_OAUTH_VERIFIED: 'true',
  DISCORD_ALLOWED_USER_IDS: `${allowedId},${otherAllowedId},333333333333333333,${adminId}`,
  DISCORD_ADMIN_USER_ID: adminId
};

test('Discord OAuth callback accepts only configured identities and creates a Discord session', async t => {
  const db = { settings: {}, accounts: [], jobs: [], users: [{
    id: 'member-1', enabled: true, token: 'NAI-member-1', balance: 0,
    memberAuth: { username: 'member-one', version: 'password-version' },
    discordAuth: { discordUserId: allowedId, version: 'discord-version' }
  }] };
  const store = { update: fn => fn(db) };
  let upstreamDiscordId = allowedId;
  const deps = {
    store,
    env,
    assertAdmin: req => { if (req.headers['x-admin-token'] !== 'test-admin') throw Object.assign(new Error('admin required'), { statusCode: 403 }); },
    createId: () => 'member-new',
    createPublicToken: () => 'NAI-member-new',
    fetch: async url => url.endsWith('/oauth2/token')
      ? new Response(JSON.stringify({ access_token: 'synthetic-access-token' }), { status: 200 })
      : new Response(JSON.stringify({ id: upstreamDiscordId }), { status: 200 })
  };
  const server = http.createServer(async (req, res) => {
    try {
      const done = await handleMemberRoutes(req, res, new URL(req.url, 'http://localhost'), deps);
      if (!done) { res.writeHead(404); res.end(); }
    } catch (e) { res.writeHead(e.statusCode || 500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: e.message })); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://localhost:${server.address().port}`;
  async function request(path, { body, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request(base + path, { method: body === undefined ? 'GET' : 'POST', headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(body === undefined ? {} : { origin: base }), ...headers
      } }, response => {
        let text = '';
        response.on('data', chunk => { text += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text }));
      });
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }

  let response = await request('/api/member/auth-mode');
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.text), { mode: 'discord', discordAvailable: true });
  response = await request('/api/member/login', { body: { username: 'member-one', password: 'synthetic-password' } });
  assert.equal(response.status, 403);
  assert.match(response.text, /Discord/);

  response = await request('/api/member/discord/start');
  assert.equal(response.status, 302);
  const authUrl = new URL(response.headers.location);
  const state = authUrl.searchParams.get('state');
  const transactionCookie = (Array.isArray(response.headers['set-cookie']) ? response.headers['set-cookie'] : [response.headers['set-cookie']])
    .find(value => String(value || '').startsWith('nai_discord_transaction='))?.split(';')[0];
  assert.ok(transactionCookie);
  assert.equal(authUrl.searchParams.get('scope'), 'identify');
  response = await request(`/api/member/discord/callback?state=${encodeURIComponent(state)}&code=synthetic-code`, {
    headers: { origin: 'https://discord.com', 'sec-fetch-site': 'cross-site', cookie: transactionCookie }
  });
  assert.equal(response.status, 303);
  assert.match(response.headers.location, /discord=success/);
  const cookieHeader = Array.isArray(response.headers['set-cookie']) ? response.headers['set-cookie'][0] : response.headers['set-cookie'];
  assert.match(cookieHeader, /HttpOnly; SameSite=Lax/);
  const cookie = cookieHeader.split(';')[0];
  response = await request('/api/member/key', { headers: { cookie, origin: base } });
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(response.text).apiKey, 'NAI-member-1');

  response = await request(`/api/member/discord/callback?state=${encodeURIComponent(state)}&code=synthetic-code`, {
    headers: { origin: 'https://discord.com', 'sec-fetch-site': 'cross-site', cookie: transactionCookie }
  });
  assert.match(response.headers.location, /discord=invalid-state/);

  response = await request('/api/member/discord/start');
  const rejectedState = new URL(response.headers.location).searchParams.get('state');
  const rejectedTransactionCookie = (Array.isArray(response.headers['set-cookie']) ? response.headers['set-cookie'] : [response.headers['set-cookie']])
    .find(value => String(value || '').startsWith('nai_discord_transaction='))?.split(';')[0];
  upstreamDiscordId = '999999999999999999';
  response = await request(`/api/member/discord/callback?state=${encodeURIComponent(rejectedState)}&code=synthetic-code`, {
    headers: { origin: 'https://discord.com', 'sec-fetch-site': 'cross-site', cookie: rejectedTransactionCookie }
  });
  assert.match(response.headers.location, /discord=not-allowed/);
  const rejectedCookies = Array.isArray(response.headers['set-cookie']) ? response.headers['set-cookie'] : [response.headers['set-cookie']];
  assert.ok(rejectedCookies.some(value => String(value || '').startsWith('nai_discord_transaction=')));
  assert.ok(!rejectedCookies.some(value => String(value || '').startsWith('nai_member_session=')));

  // 管理员 OAuth 会话必须经过真实路由建立；session 返回 CSRF，写入必须同源且带 CSRF。
  await request('/api/member/discord/start');
  response = await request('/api/member/discord/start');
  const adminState = new URL(response.headers.location).searchParams.get('state');
  const adminTransactionCookie = (Array.isArray(response.headers['set-cookie']) ? response.headers['set-cookie'] : [response.headers['set-cookie']])
    .find(value => String(value || '').startsWith('nai_discord_transaction='))?.split(';')[0];
  upstreamDiscordId = adminId;
  response = await request(`/api/member/discord/callback?state=${encodeURIComponent(adminState)}&code=synthetic-code`, {
    headers: { origin: 'https://discord.com', 'sec-fetch-site': 'cross-site', cookie: adminTransactionCookie }
  });
  assert.equal(response.status, 303);
  const adminCookie = (Array.isArray(response.headers['set-cookie']) ? response.headers['set-cookie'] : [response.headers['set-cookie']])
    .find(value => String(value || '').startsWith('nai_admin_session='))?.split(';')[0];
  assert.ok(adminCookie);
  response = await request('/api/admin/session', { headers: { cookie: adminCookie } });
  assert.equal(response.status, 200);
  const session = JSON.parse(response.text);
  assert.equal(session.authenticated, true); assert.equal(typeof session.csrfToken, 'string');
  response = await request('/api/admin/member-management', { body: { action: 'member-key', userId: 'member-1' }, headers: { cookie: adminCookie } });
  assert.equal(response.status, 403);
  response = await request('/api/admin/member-management', { body: { action: 'member-key', userId: 'member-1' }, headers: { cookie: adminCookie, 'x-csrf-token': session.csrfToken } });
  assert.equal(response.status, 200);
  response = await request('/api/admin/logout', { body: {}, headers: { cookie: adminCookie, 'x-csrf-token': session.csrfToken } });
  assert.equal(response.status, 200);
  response = await request('/api/admin/session', { headers: { cookie: adminCookie } });
  assert.deepEqual(JSON.parse(response.text), { authenticated: false });
  response = await request('/api/admin/member-management', { body: { action: 'member-key', userId: 'member-1' }, headers: { cookie: adminCookie } });
  assert.equal(response.status, 401);

  response = await request('/api/admin/member-management', { body: {
    action: 'member-account', userId: 'member-1', displayName: 'Member One', discordUserId: allowedId
  }, headers: { 'x-admin-token': 'test-admin' } });
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(response.text).discordUserId, allowedId);
  response = await request('/api/admin/member-management', { body: {
    action: 'member-account', displayName: 'Admin ID', discordUserId: adminId
  }, headers: { 'x-admin-token': 'test-admin' } });
  assert.equal(response.status, 400);
  response = await request('/api/admin/member-management', { body: {
    action: 'member-account', userId: 'member-1', displayName: 'Member One', discordUserId: adminId
  }, headers: { 'x-admin-token': 'test-admin' } });
  assert.equal(response.status, 400);
  db.users.push({ id: 'member-2', enabled: true, token: 'NAI-member-2', balance: 0 });
  response = await request('/api/admin/member-management', { body: {
    action: 'member-account', userId: 'member-2', displayName: 'Member Two', discordUserId: '444444444444444444'
  }, headers: { 'x-admin-token': 'test-admin' } });
  assert.equal(response.status, 400);
  response = await request('/api/admin/member-management', { body: {
    action: 'member-account', userId: 'member-2', displayName: 'Member Two', discordUserId: allowedId
  }, headers: { 'x-admin-token': 'test-admin' } });
  assert.equal(response.status, 409);
});

test('Discord 未配置时锁定登录，即使存在旧认证字段也不会回退', async t => {
  const legacyAuth={username:'legacy-member',salt:'synthetic-salt',hash:'0'.repeat(128),version:'legacy-version'};
  const db={settings:{},accounts:[],jobs:[],users:[{id:'legacy',enabled:true,token:'NAI-legacy',balance:0,note:'Legacy',memberAuth:legacyAuth}]};
  const server=http.createServer(async(req,res)=>{
    try { await handleMemberRoutes(req,res,new URL(req.url,'http://localhost'),{store:{update:fn=>fn(db)},env:{}}); }
    catch(e){res.writeHead(e.statusCode||500,{'content-type':'application/json'});res.end(JSON.stringify({error:e.message}));}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const base=`http://localhost:${server.address().port}`;
  const mode=await fetch(base+'/api/member/auth-mode');
  assert.deepEqual(await mode.json(),{mode:'locked',discordAvailable:false});
  const login=await fetch(base+'/api/member/login',{method:'POST',headers:{origin:base,'content-type':'application/json'},body:JSON.stringify({username:'legacy-member',password:'synthetic-password-long'})});
  assert.equal(login.status,403);
  assert.equal(login.headers.get('set-cookie'),null);
  assert.deepEqual(db.users[0].memberAuth,legacyAuth);
});
