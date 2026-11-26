import test from 'node:test';
import assert from 'node:assert/strict';
import * as auth from './member-auth.js';

test('旧密码迁移只清除 memberAuth 并保留成员、Key、额度与任务数据', () => {
  const db = {
    users: [
      { id: 'a', token: 'key-a', balance: 17, enabled: true, note: 'member-a', memberAuth: { username: 'old-name', salt: 'salt', hash: 'hash', version: 'v1' }, discordAuth: { discordUserId: '123456789012345678', version: 'd1' } },
      { id: 'b', token: 'key-b', balance: 22, enabled: true, note: 'member-b' }
    ],
    settings: { fairQuota: { balances: { a: { v5Available: 17 }, b: { v5Available: 22 } }, groups: [{ id: 'group-a', members: ['a', 'b'] }] } },
    jobs: [{ id: 'job-a', userToken: 'key-a', status: 'queued', createdAt: 'synthetic-time' }]
  };
  const expectedUsers = db.users.map(({ memberAuth, ...user }) => structuredClone(user));
  const expectedSettings = structuredClone(db.settings);
  const expectedJobs = structuredClone(db.jobs);
  assert.equal(auth.clearLegacyMemberCredentials(db), 1);
  assert.equal(Object.hasOwn(db.users[0], 'memberAuth'), false);
  assert.deepEqual(db.users, expectedUsers);
  assert.deepEqual(db.settings, expectedSettings);
  assert.deepEqual(db.jobs, expectedJobs);
  assert.equal(auth.clearLegacyMemberCredentials(db), 0);
});

test('只允许有 Discord 绑定的启用成员创建会话，绑定版本变化立即撤销旧会话', () => {
  const legacy = { id: 'legacy', enabled: true, memberAuth: { version: 'password-v1' } };
  assert.throws(() => auth.createMemberSession(legacy, 1000), error => error.statusCode === 401);

  const user = { id: 'discord-member', enabled: true, discordAuth: { discordUserId: '123456789012345678', version: 'discord-v1' } };
  const db = { users: [user] };
  const token = auth.createMemberSession(user, 1000);
  assert.equal(auth.authenticateMemberSession(db, token, 1001).id, user.id);
  user.memberAuth = { username: 'ignored-legacy', version: 'password-v1' };
  assert.equal(auth.authenticateMemberSession(db, token, 1002).id, user.id);
  user.discordAuth = { ...user.discordAuth, version: 'discord-v2' };
  assert.equal(auth.authenticateMemberSession(db, token, 1003), null);
});

test('Discord 会话过期、停用或退出后不能继续使用', () => {
  const user = { id: 'discord-expiry', enabled: true, discordAuth: { discordUserId: '123456789012345678', version: 'v1' } };
  const db = { users: [user] };
  const expired = auth.createMemberSession(user, 1000);
  assert.equal(auth.authenticateMemberSession(db, expired, 1000 + 12 * 60 * 60 * 1000), null);
  const disabled = auth.createMemberSession(user, Date.now());
  user.enabled = false;
  assert.equal(auth.authenticateMemberSession(db, disabled), null);
  user.enabled = true;
  const loggedOut = auth.createMemberSession(user, Date.now());
  auth.logoutMemberSession(loggedOut);
  assert.equal(auth.authenticateMemberSession(db, loggedOut), null);
});
