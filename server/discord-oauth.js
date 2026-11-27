import { randomBytes } from 'node:crypto';

const states = new Map();
const stateTtlMs = 10 * 60 * 1000;
const snowflake = /^\d{17,20}$/;
const fail = (statusCode, message) => { throw Object.assign(new Error(message), { statusCode }); };

function validRedirectUri(value) {
  try {
    const url = new URL(value);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    return (url.protocol === 'https:' || (local && url.protocol === 'http:'))
      && !url.username && !url.password && !url.search && !url.hash
      && url.pathname === '/api/member/discord/callback';
  } catch { return false; }
}

export function discordOAuthSettings(env = process.env) {
  const enabled = env.DISCORD_OAUTH_ENABLED === 'true';
  const verifiedFlag = env.DISCORD_OAUTH_VERIFIED === 'true';
  const clientId = String(env.DISCORD_OAUTH_CLIENT_ID || '').trim();
  const clientSecret = String(env.DISCORD_OAUTH_CLIENT_SECRET || '').trim();
  const redirectUri = String(env.DISCORD_OAUTH_REDIRECT_URI || '').trim();
  const rawAdminUserId = String(env.DISCORD_ADMIN_USER_ID || '').trim();
  const adminUserId = snowflake.test(rawAdminUserId) ? rawAdminUserId : '';
  const rawIds = String(env.DISCORD_ALLOWED_USER_IDS || '').split(',').map(id => id.trim()).filter(Boolean);
  const allowedUserIds = [...new Set(rawIds.filter(id => snowflake.test(id)))];
  const idsValid = rawIds.length > 0 && rawIds.every(id => snowflake.test(id));
  const ready = enabled && snowflake.test(clientId) && clientSecret.length >= 8 && clientSecret.length <= 256
    && validRedirectUri(redirectUri) && idsValid && allowedUserIds.length > 0 && Boolean(adminUserId);
  const verified = ready && verifiedFlag;
  return {
    // Password login is disabled. The testing mode permits Discord sign-in but
    // does not permit creation of new Discord-only members until verified.
    mode: !ready ? 'locked' : verified ? 'discord' : 'discord-testing',
    enabled, ready, verified, clientId, clientSecret, redirectUri, allowedUserIds,
    adminUserId
  };
}

export function allowedDiscordUserIds(env = process.env) {
  return new Set(discordOAuthSettings(env).allowedUserIds);
}

function pruneStates(now) {
  for (const [state, transaction] of states) if (transaction.expiresAt <= now) states.delete(state);
}

export function issueDiscordOAuthState(binding = '', intent = 'login', now = Date.now()) {
  pruneStates(now);
  if (states.size >= 10000) fail(503, '当前登录请求较多，请稍后重试。');
  if (!['login', 'register'].includes(intent)) fail(400, '请重新开始 Discord 授权登录。');
  const state = randomBytes(32).toString('base64url');
  states.set(state, { binding: String(binding || ''), intent, expiresAt: now + stateTtlMs });
  return state;
}

export function consumeDiscordOAuthTransaction(state, binding = '', now = Date.now()) {
  pruneStates(now);
  if (typeof state !== 'string' || !/^[A-Za-z0-9_-]{40,50}$/.test(state)) return false;
  const transaction = states.get(state);
  states.delete(state);
  const directUnitCall = arguments.length < 2;
  if (!transaction || transaction.expiresAt <= now) return false;
  if (!directUnitCall && (!transaction.binding || transaction.binding !== String(binding || ''))) return false;
  return { intent: transaction.intent };
}

export function consumeDiscordOAuthState(state, binding = '', now = Date.now()) {
  const transaction = arguments.length < 2
    ? consumeDiscordOAuthTransaction(state)
    : consumeDiscordOAuthTransaction(state, binding, now);
  return Boolean(transaction);
}

export function discordAuthorizationUrl(settings, state) {
  if (!settings?.ready) fail(503, '请由管理员完成 Discord 登录配置。');
  const url = new URL('https://discord.com/oauth2/authorize');
  url.searchParams.set('client_id', settings.clientId);
  url.searchParams.set('redirect_uri', settings.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'identify');
  url.searchParams.set('state', state);
  return url.toString();
}

export async function exchangeDiscordCode(code, settings, fetchImpl = globalThis.fetch) {
  if (!settings?.ready) fail(503, '请由管理员完成 Discord 登录配置。');
  if (typeof code !== 'string' || code.length < 1 || code.length > 2048) fail(400, '请从 Discord 授权页重新开始登录。');
  const timeout = AbortSignal.timeout(10000);
  let tokenResponse;
  try {
    tokenResponse = await fetchImpl('https://discord.com/api/oauth2/token', {
      method: 'POST', signal: timeout,
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        client_id: settings.clientId,
        client_secret: settings.clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: settings.redirectUri
      })
    });
  } catch { fail(502, '请稍后重新连接 Discord 完成授权。'); }
  if (!tokenResponse?.ok) fail(502, '请稍后重新发起 Discord 授权登录。');
  let token;
  try { token = await tokenResponse.json(); } catch { fail(502, '请重新发起 Discord 授权登录。'); }
  if (typeof token?.access_token !== 'string' || token.access_token.length < 1 || token.access_token.length > 8192) fail(502, '请重新发起 Discord 授权登录。');

  let userResponse;
  try {
    userResponse = await fetchImpl('https://discord.com/api/users/@me', {
      method: 'GET', signal: timeout,
      headers: { authorization: `Bearer ${token.access_token}`, accept: 'application/json' }
    });
  } catch { fail(502, '请稍后重新发起 Discord 授权登录。'); }
  if (!userResponse?.ok) fail(502, '请稍后重新发起 Discord 授权登录。');
  let user;
  try { user = await userResponse.json(); } catch { fail(502, '请使用有效的 Discord 账号重新授权。'); }
  if (typeof user?.id !== 'string' || !snowflake.test(user.id)) fail(502, '请使用有效的 Discord 账号重新授权。');
  return user.id;
}
