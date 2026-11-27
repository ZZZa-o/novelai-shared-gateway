import { randomBytes } from 'node:crypto';

const sessions = new Map();
const ttl = 12 * 60 * 60 * 1000;
const fail = (statusCode, message) => { throw Object.assign(new Error(message), { statusCode }); };

export function clearLegacyMemberCredentials(db) {
  let cleared = 0;
  for (const user of db.users || []) {
    if (!Object.hasOwn(user, 'memberAuth')) continue;
    delete user.memberAuth;
    cleared++;
  }
  return cleared;
}

function pruneSessions(now) {
  for (const [token, session] of sessions) if (session.expiresAt <= now) sessions.delete(token);
}

export function createMemberSession(user, now = Date.now()) {
  pruneSessions(now);
  if (sessions.size >= 10000) fail(503, '当前登录请求较多，请稍后重试。');
  const version = user?.discordAuth?.version;
  if (!user || user.enabled !== true || !version) fail(401, '请联系管理员启用账户并绑定 Discord 登录。');
  const token = randomBytes(32).toString('base64url');
  sessions.set(token, { userId: user.id, version, expiresAt: now + ttl });
  return token;
}

export function authenticateMemberSession(db, token, now = Date.now()) {
  pruneSessions(now);
  const session = sessions.get(token);
  if (!session) return null;
  const user = db.users.find(u => u.id === session.userId && u.enabled === true && u.discordAuth?.version === session.version);
  if (!user) sessions.delete(token);
  return user || null;
}

export function logoutMemberSession(token) { sessions.delete(token); }
