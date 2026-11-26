import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdminSession, authenticateAdminSession, revokeAdminSession, validAdminCsrf, adminUserId } from './admin-auth.js';
import { issueDiscordOAuthState, consumeDiscordOAuthState } from './discord-oauth.js';

test('管理员 ID 仅接受合法 Discord snowflake，未配置不授权', () => {
  assert.equal(adminUserId({}), '');
  assert.equal(adminUserId({ DISCORD_ADMIN_USER_ID: 'not-an-id' }), '');
  assert.equal(adminUserId({ DISCORD_ADMIN_USER_ID: '777777777777777777' }), '777777777777777777');
});

test('管理员 session 使用独立随机 token/CSRF，撤销后不可用', () => {
  const first = createAdminSession();
  const second = createAdminSession();
  assert.notEqual(first.token, second.token);
  assert.notEqual(first.csrfToken, second.csrfToken);
  const session = authenticateAdminSession(first.token);
  assert.equal(validAdminCsrf(session, first.csrfToken), true);
  assert.equal(validAdminCsrf(session, second.csrfToken), false);
  revokeAdminSession(first.token);
  assert.equal(authenticateAdminSession(first.token), null);
});

test('OAuth state 必须匹配一次性 transaction binding，重放和错绑均拒绝', () => {
  const state = issueDiscordOAuthState('browser-transaction');
  assert.equal(consumeDiscordOAuthState(state, 'other-browser'), false);
  assert.equal(consumeDiscordOAuthState(state, 'browser-transaction'), false);
  const next = issueDiscordOAuthState('browser-transaction');
  assert.equal(consumeDiscordOAuthState(next, 'browser-transaction'), true);
  assert.equal(consumeDiscordOAuthState(next, 'browser-transaction'), false);
});
