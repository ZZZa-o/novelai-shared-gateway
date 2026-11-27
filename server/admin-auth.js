import { randomBytes, timingSafeEqual } from 'node:crypto';

const sessions = new Map();
const ttlMs = 8 * 60 * 60 * 1000;
const snowflake = /^\d{17,20}$/;
const fail = (statusCode, message) => { throw Object.assign(new Error(message), { statusCode }); };

function prune(now = Date.now()) {
  for (const [token, session] of sessions) if (session.expiresAt <= now) sessions.delete(token);
}

export function adminUserId(env = process.env) {
  const value = String(env.DISCORD_ADMIN_USER_ID || '').trim();
  return snowflake.test(value) ? value : '';
}

export function createAdminSession(now = Date.now()) {
  prune(now);
  if (sessions.size >= 10000) fail(503, '当前管理员登录请求较多，请稍后重试。');
  const token = randomBytes(32).toString('base64url');
  const csrfToken = randomBytes(32).toString('base64url');
  sessions.set(token, { csrfToken, createdAt: now, expiresAt: now + ttlMs });
  return { token, csrfToken, expiresAt: now + ttlMs };
}

export function authenticateAdminSession(token, now = Date.now()) {
  prune(now);
  const value = String(token || '');
  const session = sessions.get(value);
  if (!session || session.expiresAt <= now) return null;
  return { token: value, csrfToken: session.csrfToken, expiresAt: session.expiresAt };
}

export function revokeAdminSession(token) { sessions.delete(String(token || '')); }

export function validAdminCsrf(session, supplied) {
  if (!session || typeof supplied !== 'string' || supplied.length !== session.csrfToken.length) return false;
  return timingSafeEqual(Buffer.from(supplied), Buffer.from(session.csrfToken));
}

export function adminSessionCount() { prune(); return sessions.size; }
