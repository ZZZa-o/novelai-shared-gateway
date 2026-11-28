import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { handleMemberRoutes } from './server/member-routes.js';
import { createMemberSession } from './server/member-auth.js';
import { configureFairQuota, quoteFairRequest } from './server/fair-quota.js';

const discordIds = [
  '111111111111111111', '222222222222222222', '333333333333333333',
  '444444444444444444', '555555555555555555', '666666666666666666'
];
const env = {
  DISCORD_OAUTH_ENABLED: 'true', DISCORD_OAUTH_VERIFIED: 'true',
  DISCORD_OAUTH_CLIENT_ID: '123456789012345678',
  DISCORD_OAUTH_CLIENT_SECRET: 'synthetic-client-secret-value',
  DISCORD_OAUTH_REDIRECT_URI: 'https://nai.example/api/member/discord/callback',
  DISCORD_ALLOWED_USER_IDS: discordIds.join(','),
  DISCORD_ADMIN_USER_ID: discordIds[0]
};

test('Discord-only 成员会话、只读隔离、管理员权限、CSRF 与事务失败', async t => {
  const db = {
    settings: {}, accounts: [], jobs: [],
    users: ['a', 'b', 'c', 'd'].map((id, i) => ({
      id, enabled: true, token: `NAI-${id}`, balance: 0, note: `test-member-${id}`,
      discordAuth: { discordUserId: discordIds[i], version: `discord-${id}` }
    }))
  };
  configureFairQuota(db, ['a', 'b', 'c', 'd']);
  let queue = Promise.resolve();
  const store = { update(fn) { queue = queue.catch(() => {}).then(() => fn(db)); return queue; } };
  const deps = {
    store, env,
    assertAdmin(req) { if (req.headers['x-admin-token'] !== 'test-admin') throw Object.assign(new Error('admin required'), { statusCode: 403 }); },
    createId: () => 'new-user', createPublicToken: () => 'NAI-new'
  };
  const server = http.createServer(async (req, res) => {
    try {
      const done = await handleMemberRoutes(req, res, new URL(req.url, 'http://localhost'), deps);
      if (!done) { res.writeHead(404); res.end(); }
    } catch (e) { res.writeHead(e.statusCode || 500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: e.message })); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(path, { body, headers = {}, cookie } = {}) {
    return new Promise((resolve, reject) => {
      const request = http.request(base + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Origin: base, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}), ...headers }
      }, response => {
        let text = '';
        response.on('data', chunk => text += chunk);
        response.on('end', () => resolve({ status: response.statusCode, headers: { get: name => String(response.headers[name.toLowerCase()] || '') }, json: async () => JSON.parse(text) }));
      });
      request.on('error', reject);
      request.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  const cookieFor = user => `nai_member_session=${createMemberSession(user)}`;
  let cookie = cookieFor(db.users[0]);
  let r = await call('/api/member/login', { body: { username: 'test-member-a', password: 'synthetic-password' } });
  assert.equal(r.status, 403); assert.match((await r.json()).error, /Discord/); assert.equal(r.headers.get('set-cookie'), '');
  r = await call('/api/member/me?userId=b', { cookie });
  const mine = await r.json();
  assert.equal(mine.username, 'test-member-a'); assert.equal(mine.quota.share, .25);
  assert.deepEqual(mine.imageEstimate, { v5PerImage: quoteFairRequest({ model: 'nai-diffusion-5-full', width: 1024, height: 1024, steps: 23 }).amount, width: 1024, height: 1024, steps: 23 });
  assert.equal(Object.hasOwn(mine, 'showPurchasedAnlas'), false);
  assert.ok(!JSON.stringify(mine).includes('NAI-')); assert.ok(!JSON.stringify(mine).includes('memberAuth'));
  r = await call('/api/member/key?userId=b', { cookie }); assert.equal((await r.json()).apiKey, 'NAI-a');
  r = await call('/api/member/shared-status', { cookie });
  assert.equal(r.status, 200); const shared = await r.json();
  assert.equal(shared.status, 'pending_opus'); assert.equal(shared.v5Percent, null); assert.ok(!JSON.stringify(shared).includes('NAI'));
  r = await call('/api/member/shared-status'); assert.equal(r.status, 401);
  const streamed = await new Promise((resolve, reject) => {
    const request = http.get(base + '/api/member/shared-events', { headers: { cookie, Origin: base } }, response => {
      assert.match(response.headers['content-type'], /text\/event-stream/); let text = '';
      response.on('data', chunk => { text += chunk; if (text.includes('\n\n')) { resolve(text); request.destroy(); } });
    });
    request.on('error', reject); request.setTimeout(5000, () => { request.destroy(); reject(new Error('SSE timeout')); });
  });
  assert.match(streamed, /event: shared-status/); assert.match(streamed, /pending_opus/); assert.ok(!streamed.includes('NAI'));
  for (const path of ['/api/member/groups', '/api/member/credentials', '/api/admin/member-management']) {
    r = await call(path, { cookie, body: { action: 'groups', groups: [] }, headers: { authorization: 'Bearer NAI-a' } }); assert.equal(r.status, 403);
  }
  r = await call('/api/member/me', { cookie, headers: { Origin: 'https://evil.invalid' } }); assert.equal(r.status, 403);
  r = await call('/api/member/login', { body: {}, headers: { Origin: '' } }); assert.equal(r.status, 403);
  r = await call('/api/admin/member-management', { headers: { 'x-admin-token': 'test-admin' } });
  assert.equal(r.status, 200); const admin = await r.json(); assert.equal(admin.groups.length, 4); assert.ok(!JSON.stringify(admin).includes('memberAuth'));
  r = await call('/api/admin/member-management', { cookie, body: { action: 'fallback-policy', enabled: true } }); assert.equal(r.status, 403);
  r = await call('/api/admin/member-management', { body: { action: 'fallback-policy', enabled: true }, headers: { 'x-admin-token': 'test-admin' } });
  assert.equal(r.status, 200); assert.equal(db.settings.fairQuota.autoAnlasFallback, true);
  r = await call('/api/member/me', { cookie }); assert.equal((await r.json()).quota.autoAnlasFallback, true);
  const manage = body => call('/api/admin/member-management', { body, headers: { 'x-admin-token': 'test-admin' } });
  r = await call('/api/member/me', { cookie }); const quotaBeforeDisplaySetting = structuredClone((await r.json()).quota);
  r = await call('/api/member/display-settings'); assert.equal(r.status, 200); assert.deepEqual(await r.json(), { showPurchasedAnlas: true });
  r = await call('/api/admin/member-management', { body: { action: 'display-purchased-anlas', showPurchasedAnlas: false }, cookie }); assert.equal(r.status, 403);
  r = await manage({ action: 'display-purchased-anlas', showPurchasedAnlas: 'false' }); assert.equal(r.status, 400);
  r = await manage({ action: 'display-purchased-anlas', showPurchasedAnlas: false });
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { showPurchasedAnlas: false });
  assert.equal(db.settings.uiPreferences.showPurchasedAnlas, false);
  r = await call('/api/member/display-settings', { cookie }); assert.deepEqual(await r.json(), { showPurchasedAnlas: false });
  r = await call('/api/member/me', { cookie }); const hiddenMe = await r.json();
  assert.deepEqual(hiddenMe.quota, quotaBeforeDisplaySetting); assert.deepEqual(hiddenMe.imageEstimate, mine.imageEstimate);
  r = await manage({ action: 'display-purchased-anlas', showPurchasedAnlas: true }); assert.equal(r.status, 200);
  assert.equal(db.settings.uiPreferences.showPurchasedAnlas, true);
  r = await manage({ action: 'credentials', username: 'legacy-member', password: 'synthetic-password' });
  assert.equal(r.status, 403); assert.ok(db.users.every(user => !user.memberAuth));

  // Discord-only 切换后，密码会话不可用；更换 Discord 绑定会撤销旧会话。
  const beforeBadBinding = structuredClone(db);
  r = await manage({ action: 'member-account', userId: 'a', displayName: 'test-member-a', discordUserId: '999999999999999999' });
  assert.equal(r.status, 400); assert.deepEqual(db, beforeBadBinding);
  r = await manage({ action: 'member-account', userId: 'a', displayName: 'test-member-a', discordUserId: discordIds[4] }); assert.equal(r.status, 200);
  r = await call('/api/member/me', { cookie }); assert.equal(r.status, 401);
  cookie = cookieFor(db.users.find(user => user.id === 'a'));
  r = await call('/api/member/logout', { body: {}, cookie, headers: { Host: 'nai.example', Origin: 'https://nai.example' } });
  assert.equal(r.status, 200); assert.match(r.headers.get('set-cookie'), /; Secure/);
  r = await call('/api/admin/member-management', { headers: { Host: 'nai.example', Origin: 'https://nai.example', 'x-admin-token': 'test-admin' } }); assert.equal(r.status, 404);

  // 管理新增操作使用同一私有入口；成员 Cookie 与 Key 都不能提权。
  for (const action of ['member-key', 'member-status', 'preview-groups']) {
    r = await call('/api/admin/member-management', { body: { action, userId: 'b', enabled: false, groups: [] }, cookie, headers: { authorization: 'Bearer NAI-a' } }); assert.equal(r.status, 403);
  }
  r = await manage({ action: 'member-key', userId: 'b' }); assert.deepEqual(await r.json(), { apiKey: 'NAI-b', modelAccess: 'all' });
  r = await manage({ action: 'member-key', userId: 'missing' }); assert.equal(r.status, 404);
  r = await manage({ action: 'member-status', userId: 'b', enabled: 'false' }); assert.equal(r.status, 400); assert.equal(db.users.find(u => u.id === 'b').enabled, true);
  r = await call('/api/admin/member-management', { body: { action: 'member-key', userId: 'b' }, headers: { 'x-admin-token': 'test-admin', Origin: 'https://evil.invalid' } }); assert.equal(r.status, 403);

  // 预览允许估算恢复与重分，但不能在真实账本留下余额、版本或审计变化。
  db.users.push({ id: 'e', token: 'NAI-e', enabled: true, balance: 0, note: 'test-member-e' });
  db.settings.fairQuota.balances.a.v5Available = 8; db.settings.fairQuota.balances.a.anlasFixedAvailable = 100; db.settings.fairQuota.balances.a.anlasAvailable = 100;
  const proposed = structuredClone(db.settings.fairQuota.groups); proposed[0].members.push('e'); const beforePreview = structuredClone(db);
  r = await manage({ action: 'preview-groups', groups: proposed, redistributeRemaining: true }); assert.equal(r.status, 200); const preview = await r.json();
  assert.equal(preview.configVersion, beforePreview.settings.fairQuota.configVersion); assert.equal(preview.redistributeRemaining, true);
  assert.equal(preview.users.find(u => u.id === 'a').quota.v5Available, 4); assert.equal(preview.users.find(u => u.id === 'e').quota.anlasFixedAvailable, 50);
  assert.deepEqual(db, beforePreview); assert.ok(!JSON.stringify(preview).includes('NAI-'));
  r = await manage({ action: 'groups', groups: proposed, redistributeRemaining: true, expectedConfigVersion: preview.configVersion - 1 }); assert.equal(r.status, 409); assert.deepEqual(db, beforePreview);
  r = await manage({ action: 'groups', groups: proposed, redistributeRemaining: true, expectedConfigVersion: preview.configVersion }); assert.equal(r.status, 200); assert.equal((await r.json()).configVersion, preview.configVersion + 1);
  const afterSave = structuredClone(db); r = await manage({ action: 'groups', groups: proposed, expectedConfigVersion: preview.configVersion }); assert.equal(r.status, 409); assert.deepEqual(db, afterSave);

  // 新成员必须绑定白名单 ID；校验失败不会留下半个成员或账本。
  let beforeCreate = structuredClone(db);
  r = await manage({ action: 'member-account', displayName: 'new-member', discordUserId: '', modelAccess: 'v45-only' }); assert.equal(r.status, 400); assert.deepEqual(db, beforeCreate);
  r = await manage({ action: 'member-account', displayName: 'admin-id', discordUserId: discordIds[0] }); assert.equal(r.status, 400); assert.deepEqual(db, beforeCreate);
  r = await manage({ action: 'member-account', userId: 'b', displayName: 'test-member-b', discordUserId: discordIds[0] }); assert.equal(r.status, 400);
  r = await manage({ action: 'member-account', displayName: 'new-member', discordUserId: '999999999999999999', groupId: proposed[0].id }); assert.equal(r.status, 400); assert.deepEqual(db, beforeCreate);
  r = await manage({ action: 'member-account', displayName: 'new-member', discordUserId: discordIds[5], groupId: 'missing' }); assert.equal(r.status, 400); assert.deepEqual(db, beforeCreate);
  db.settings.fairQuota.reservations.testHeld = { userId: 'a', status: 'reserved', resource: 'free', amount: 0 }; beforeCreate = structuredClone(db);
  r = await manage({ action: 'member-account', displayName: 'new-member', discordUserId: discordIds[5], groupId: proposed[0].id }); assert.equal(r.status, 409); assert.deepEqual(db, beforeCreate);
  db.settings.fairQuota.reservations.testHeld.status = 'refunded';
  r = await manage({ action: 'member-account', displayName: 'new-member', discordUserId: discordIds[5], groupId: proposed[0].id, modelAccess: 'v45-only' });
  assert.equal(r.status, 200); const created = await r.json();
  assert.equal(created.id, 'new-user'); assert.equal(created.groupId, proposed[0].id); assert.equal(created.discordUserId, discordIds[5]);
  assert.equal(created.modelAccess, 'v45-only'); assert.equal(db.users.find(u => u.id === created.id).modelAccess, 'v45-only');
  assert.ok(db.settings.fairQuota.groups[0].members.includes(created.id)); assert.equal(db.settings.fairQuota.balances[created.id].v5Available, 0);
  r = await manage({ action: 'member-key', userId: created.id }); assert.deepEqual(await r.json(), { apiKey: 'NAI-new', modelAccess: 'v45-only' });
  r = await manage({ action: 'member-account', userId: 'a', displayName: 'test-member-a', discordUserId: discordIds[4], modelAccess: 'v45-only' }); assert.equal(r.status, 400); assert.equal(db.users.find(u => u.id === 'a').modelAccess, undefined);
  r = await manage({ action: 'member-account', userId: 'a', displayName: 'test-member-a', discordUserId: discordIds[4], groupId: proposed[0].id }); assert.equal(r.status, 400);
  r = await manage({ action: 'member-account', userId: 'b', displayName: 'test-member-b', discordUserId: discordIds[4] }); assert.equal(r.status, 409);

  // 停用保留额度与份额；旧会话在停用/恢复后均不能复活。
  const priorCookie = cookieFor(db.users.find(user => user.id === 'a'));
  const quotaBeforeDisable = structuredClone(db.settings.fairQuota), tokenBefore = db.users.find(u => u.id === 'a').token;
  r = await manage({ action: 'member-status', userId: 'a', enabled: false }); assert.equal(r.status, 200);
  assert.deepEqual(db.settings.fairQuota, quotaBeforeDisable); assert.equal(db.users.find(u => u.id === 'a').token, tokenBefore);
  r = await call('/api/member/me', { cookie: priorCookie }); assert.equal(r.status, 401);
  r = await manage({ action: 'member-status', userId: 'a', enabled: true }); assert.equal(r.status, 200);
  r = await call('/api/member/me', { cookie: priorCookie }); assert.equal(r.status, 401);
  const activeCookie = cookieFor(db.users.find(user => user.id === 'a'));
  r = await call('/api/member/me', { cookie: activeCookie }); assert.equal(r.status, 200);
  db.jobs.push({ id: 'busy', userToken: 'NAI-e', status: 'queued' });
  r = await manage({ action: 'member-status', userId: 'e', enabled: false }); assert.equal(r.status, 409); assert.equal(db.users.find(u => u.id === 'e').enabled, true);
  db.jobs.at(-1).status = 'failed'; r = await manage({ action: 'member-status', userId: 'e', enabled: false }); assert.equal(r.status, 200);
  r = await call('/api/admin/member-management', { headers: { 'x-admin-token': 'test-admin' } });
  const overview = await r.json(); assert.equal(overview.configVersion, db.settings.fairQuota.configVersion); assert.equal(overview.shared.status, 'pending_opus');
  assert.equal(overview.users.find(u => u.id === 'e').recentActivity.failed, 1); assert.equal(overview.users.find(u => u.id === 'a').modelAccess, 'all');
  assert.equal(overview.users.find(u => u.id === 'new-user').modelAccess, 'v45-only'); assert.ok(!JSON.stringify(overview).includes('memberAuth')); assert.ok(!JSON.stringify(overview).includes('NAI-'));

  // 删除和转账只能管理员操作，失败与预览都不能产生任何数据写入。
  for (const action of ['transfer-quota', 'preview-delete-member', 'delete-member']) {
    r = await call('/api/admin/member-management', { body: { action, userId: 'a', transferToUserId: 'b' }, headers: { authorization: 'Bearer NAI-a' } }); assert.equal(r.status, 403);
  }
  let deletion = { action: 'preview-delete-member', userId: 'a', transferToUserId: 'b', expectedConfigVersion: db.settings.fairQuota.configVersion };
  let beforeDelete = structuredClone(db); r = await manage(deletion); assert.equal(r.status, 200); const deletePreview = await r.json();
  assert.equal(deletePreview.deletedUserId, 'a'); assert.equal(deletePreview.configVersion, deletion.expectedConfigVersion); assert.deepEqual(db, beforeDelete); assert.ok(!JSON.stringify(deletePreview).includes('NAI-'));
  r = await manage({ ...deletion, action: 'delete-member', expectedConfigVersion: 0 }); assert.equal(r.status, 409); assert.deepEqual(db, beforeDelete);
  r = await manage({ action: 'transfer-quota', fromUserId: 'a', toUserId: 'b', resource: 'anlasFixed', amount: 10, expectedConfigVersion: deletion.expectedConfigVersion });
  assert.equal(r.status, 200); assert.equal(db.settings.fairQuota.balances.b.anlasFixedAvailable, beforeDelete.settings.fairQuota.balances.b.anlasFixedAvailable + 10);
  const deletedCookie = cookieFor(db.users.find(user => user.id === 'a'));
  deletion.expectedConfigVersion = db.settings.fairQuota.configVersion;
  const historicalJobs = structuredClone(db.jobs), historicalReservations = structuredClone(db.settings.fairQuota.reservations);
  r = await manage({ ...deletion, action: 'delete-member' }); assert.equal(r.status, 200); assert.ok(!db.users.some(u => u.id === 'a'));
  assert.equal(db.settings.fairQuota.balances.a, undefined); assert.deepEqual(db.jobs, historicalJobs); assert.deepEqual(db.settings.fairQuota.reservations, historicalReservations);
  r = await call('/api/member/me', { cookie: deletedCookie }); assert.equal(r.status, 401);
  r = await call('/api/member/login', { body: { username: 'test-member-a', password: 'anything' } }); assert.equal(r.status, 403);
  r = await manage({ action: 'member-key', userId: 'a' }); assert.equal(r.status, 404);
});
