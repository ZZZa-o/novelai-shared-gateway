import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { handleMemberRoutes } from './member-routes.js';

const allowedId = '111111111111111111';
const otherAllowedId = '222222222222222222';
const adminId = '666666666666666666';
const baseEnv = {
  DISCORD_OAUTH_ENABLED: 'true', DISCORD_OAUTH_CLIENT_ID: '123456789012345678',
  DISCORD_OAUTH_CLIENT_SECRET: 'synthetic-client-secret-value',
  DISCORD_OAUTH_REDIRECT_URI: 'https://nai.example/api/member/discord/callback',
  DISCORD_OAUTH_VERIFIED: 'true',
  DISCORD_ALLOWED_USER_IDS: `${allowedId},${otherAllowedId},${adminId}`,
  DISCORD_ADMIN_USER_ID: adminId
};

function cookieFrom(response, name) {
  const values = Array.isArray(response.headers['set-cookie']) ? response.headers['set-cookie'] : [response.headers['set-cookie']];
  return values.find(value => String(value || '').startsWith(`${name}=`))?.split(';')[0] || '';
}

async function setup(t, { env = baseEnv, users = [], settings = { fairQuota: { groups: [{ id: 'existing', members: ['old'] }], balances: { old: { v5Available: 4 } } } } } = {}) {
  const db = { settings: structuredClone(settings), accounts: [], jobs: [], users: structuredClone(users) };
  let upstreamDiscordId = allowedId;
  let nextId = 0;
  let queue = Promise.resolve();
  const store = { update(mutator, options) {
    const run = queue.catch(() => {}).then(() => mutator(db, options));
    queue = run;
    return run;
  } };
  const deps = {
    store, env, createId: () => `usr-new-${++nextId}`, createPublicToken: id => `NAI-${id}`,
    assertAdmin: req => { if (req.headers['x-admin-token'] !== 'test-admin') throw Object.assign(new Error('admin required'), { statusCode: 403 }); },
    fetch: async url => url.endsWith('/oauth2/token')
      ? new Response(JSON.stringify({ access_token: 'synthetic-access-token' }), { status: 200 })
      : new Response(JSON.stringify({ id: upstreamDiscordId }), { status: 200 })
  };
  const server = http.createServer(async (req, res) => {
    try {
      const done = await handleMemberRoutes(req, res, new URL(req.url, 'http://localhost'), deps);
      if (!done) { res.writeHead(404); res.end(); }
    } catch (error) {
      res.writeHead(error.statusCode || 500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: error.message }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://localhost:${server.address().port}`;
  async function request(path, { cookie = '', origin = '', headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request(base + path, { headers: { ...(origin ? { origin } : {}), ...(cookie ? { cookie } : {}), ...headers } }, response => {
        let text = ''; response.on('data', chunk => { text += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text }));
      });
      req.on('error', reject); req.end();
    });
  }
  async function authorize({ intent = 'login', cookie = '' } = {}) {
    const start = await request(`/api/member/discord/start?intent=${intent}`, { origin: base, cookie });
    if (start.status !== 302) return start;
    const state = new URL(start.headers.location).searchParams.get('state');
    const transaction = cookieFrom(start, 'nai_discord_transaction');
    return request(`/api/member/discord/callback?state=${encodeURIComponent(state)}&code=synthetic-code`, { cookie: transaction, origin: 'https://discord.com' });
  }
  return { db, request, authorize, setDiscordId: id => { upstreamDiscordId = id; }, cookieFrom };
}

test('未注册的普通登录不自动创建；显式注册原子创建零余额、零组成员', async t => {
  const { db, authorize, setDiscordId } = await setup(t);
  let response = await authorize();
  assert.match(response.headers.location, /unlinked/);
  assert.equal(db.users.length, 0);
  response = await authorize({ intent: 'register' });
  assert.match(response.headers.location, /registered/);
  assert.equal(db.users.length, 1);
  assert.deepEqual(db.users[0], {
    id: 'usr-new-1', token: 'NAI-NAI', balance: 0, enabled: true, note: 'Discord 成员',
    createdAt: db.users[0].createdAt, discordAuth: { discordUserId: allowedId, version: db.users[0].discordAuth.version }
  });
  assert.deepEqual(db.settings, { fairQuota: { groups: [{ id: 'existing', members: ['old'] }], balances: { old: { v5Available: 4 } } } });
  setDiscordId(allowedId);
  const second = await authorize({ intent: 'register' });
  assert.match(second.headers.location, /registered/);
  assert.equal(db.users.length, 1);
});

test('管理员永远只建立管理员会话，不能通过注册成为普通成员；非名单拒绝', async t => {
  const { db, authorize, setDiscordId } = await setup(t);
  setDiscordId(adminId);
  let response = await authorize({ intent: 'register' });
  assert.match(response.headers.location, /admin\/members/);
  assert.equal(db.users.length, 0);
  setDiscordId('999999999999999999');
  response = await authorize({ intent: 'register' });
  assert.match(response.headers.location, /not-allowed/);
  assert.equal(db.users.length, 0);
});

test('停用绑定账户不能被注册复活或重复创建', async t => {
  const { db, authorize } = await setup(t, { users: [{ id: 'disabled', token: 'NAI-disabled', enabled: false, balance: 7, discordAuth: { discordUserId: allowedId, version: 'old' } }] });
  const response = await authorize({ intent: 'register' });
  assert.equal(response.status, 409);
  assert.equal(db.users.length, 1);
  assert.equal(db.users[0].enabled, false);
});

test('注册 state 绑定 transaction cookie 且一次性；测试模式不可注册', async t => {
  const { request, authorize, db } = await setup(t, { env: { ...baseEnv, DISCORD_OAUTH_VERIFIED: 'false' } });
  let response = await request('/api/member/discord/start?intent=register');
  assert.equal(response.status, 409);
  assert.equal(db.users.length, 0);

  const configured = await setup(t);
  const start = await configured.request('/api/member/discord/start?intent=register');
  assert.equal(start.status, 302);
  const state = new URL(start.headers.location).searchParams.get('state');
  response = await configured.request(`/api/member/discord/callback?state=${state}&code=synthetic-code`, { cookie: 'nai_discord_transaction=wrong', origin: 'https://discord.com' });
  assert.match(response.headers.location, /invalid-state/);
});

test('并发显式注册经过串行原子更新只创建一个账户', async t => {
  const { db, authorize } = await setup(t);
  const results = await Promise.all([authorize({ intent: 'register' }), authorize({ intent: 'register' })]);
  assert.equal(db.users.length, 1);
  assert.equal(results.filter(result => /registered/.test(result.headers.location)).length, 2);
});
