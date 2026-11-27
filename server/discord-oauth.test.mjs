import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allowedDiscordUserIds, consumeDiscordOAuthState, discordAuthorizationUrl,
  discordOAuthSettings, exchangeDiscordCode, issueDiscordOAuthState
} from './discord-oauth.js';

const id = '111111111111111111';
const env = {
  DISCORD_OAUTH_ENABLED: 'true',
  DISCORD_OAUTH_CLIENT_ID: '123456789012345678',
  DISCORD_OAUTH_CLIENT_SECRET: 'synthetic-client-secret-value',
  DISCORD_OAUTH_REDIRECT_URI: 'https://nai.example/api/member/discord/callback',
  DISCORD_ADMIN_USER_ID: '666666666666666666',
  DISCORD_ALLOWED_USER_IDS: `${id},222222222222222222,333333333333333333`
};
const verifiedEnv = { ...env, DISCORD_OAUTH_VERIFIED: 'true' };

test('OAuth 未就绪时锁定成员登录；完整配置可先试运行 Discord', () => {
  assert.equal(discordOAuthSettings({}).mode, 'locked');
  assert.deepEqual([...allowedDiscordUserIds(env)], [id, '222222222222222222', '333333333333333333']);
  const configured = discordOAuthSettings(env);
  assert.equal(configured.ready, true);
  assert.equal(configured.verified, false);
  assert.equal(configured.mode, 'discord-testing');
  assert.equal(discordOAuthSettings(verifiedEnv).mode, 'discord');
});

test('不完整或不安全的 OAuth 配置保持锁定，不回退到密码登录', () => {
  assert.equal(discordOAuthSettings({ DISCORD_OAUTH_ENABLED: 'true' }).mode, 'locked');
  assert.equal(discordOAuthSettings({ ...env, DISCORD_ADMIN_USER_ID: '' }).mode, 'locked');
  assert.equal(discordOAuthSettings({ ...env, DISCORD_ADMIN_USER_ID: 'invalid' }).mode, 'locked');
  assert.equal(discordOAuthSettings({ ...env, DISCORD_ALLOWED_USER_IDS: `${id},bad` }).mode, 'locked');
  assert.equal(discordOAuthSettings({ ...env, DISCORD_OAUTH_REDIRECT_URI: 'https://evil.invalid/callback' }).mode, 'locked');
  assert.equal(discordOAuthSettings({ ...env, DISCORD_OAUTH_REDIRECT_URI: 'http://nai.example/api/member/discord/callback' }).mode, 'locked');
  assert.equal(discordOAuthSettings({ ...verifiedEnv, DISCORD_OAUTH_REDIRECT_URI: '' }).mode, 'locked');
});

test('authorization URL requests only identify and each state can be consumed once', () => {
  const settings = discordOAuthSettings(env);
  const state = issueDiscordOAuthState();
  const url = new URL(discordAuthorizationUrl(settings, state));
  assert.equal(url.origin, 'https://discord.com');
  assert.equal(url.pathname, '/oauth2/authorize');
  assert.equal(url.searchParams.get('client_id'), env.DISCORD_OAUTH_CLIENT_ID);
  assert.equal(url.searchParams.get('redirect_uri'), env.DISCORD_OAUTH_REDIRECT_URI);
  assert.equal(url.searchParams.get('scope'), 'identify');
  assert.equal(url.searchParams.get('state'), state);
  assert.equal(consumeDiscordOAuthState(state), true);
  assert.equal(consumeDiscordOAuthState(state), false);
  assert.equal(consumeDiscordOAuthState('malformed'), false);
});

test('authorization code exchange reads the Discord user ID without exposing access tokens', async () => {
  const settings = discordOAuthSettings(env);
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/oauth2/token')) return new Response(JSON.stringify({ access_token: 'synthetic-access-token' }), { status: 200 });
    return new Response(JSON.stringify({ id }), { status: 200 });
  };
  const result = await exchangeDiscordCode('synthetic-code', settings, fetchImpl);
  assert.equal(result, id);
  assert.equal(calls.length, 2);
  assert.match(calls[0].options.body.toString(), /grant_type=authorization_code/);
  assert.match(calls[0].options.body.toString(), /client_secret=synthetic-client-secret-value/);
  assert.equal(calls[1].options.headers.authorization, 'Bearer synthetic-access-token');
});

test('authorization exchange rejects upstream failures and invalid identities', async () => {
  const settings = discordOAuthSettings(env);
  await assert.rejects(exchangeDiscordCode('synthetic-code', settings, async () => new Response('{}', { status: 401 })), /请稍后重新发起 Discord 授权登录/);
  const fetchImpl = async url => url.endsWith('/oauth2/token')
    ? new Response(JSON.stringify({ access_token: 'synthetic-access-token' }), { status: 200 })
    : new Response(JSON.stringify({ id: 'not-a-snowflake' }), { status: 200 });
  await assert.rejects(exchangeDiscordCode('synthetic-code', settings, fetchImpl), /请使用有效的 Discord 账号重新授权/);
});
