import { randomBytes } from 'node:crypto';
import { createMemberSession, authenticateMemberSession, logoutMemberSession } from './member-auth.js';
import { configureFairGroups, fairQuotaSummary, quoteFairRequest, syncFairQuota, manageFairMember } from './fair-quota.js';
import { sharedAccountStatus } from './shared-status.js';
import { V45_ONLY_MODEL_ACCESS } from './model-access.js';
import { allowedDiscordUserIds, consumeDiscordOAuthTransaction, discordAuthorizationUrl, discordOAuthSettings, exchangeDiscordCode, issueDiscordOAuthState } from './discord-oauth.js';
import { authenticateAdminSession, createAdminSession, revokeAdminSession, validAdminCsrf } from './admin-auth.js';
const statusStreams = new Map();
const error = (statusCode, message) => { throw Object.assign(new Error(message), { statusCode }); };
const cookieName = 'nai_member_session';
const adminCookieName = 'nai_admin_session';
const transactionCookieName = 'nai_discord_transaction';
function redirectAccount(res, result) {
  res.writeHead(303, { location: `/account.html${result ? `?discord=${encodeURIComponent(result)}` : ''}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
  res.end();
}
function readCookie(req, name) { return String(req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(name + '='))?.slice(name.length + 1) || ''; }
function cookie(req) { return readCookie(req, cookieName); }
function sameOrigin(req) {
  const host = String(req.headers.host || '');
  const origin = req.headers.origin;
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  const expected = `${local ? 'http' : 'https'}://${host}`;
  if ((origin && origin !== expected) || req.headers['sec-fetch-site'] === 'cross-site') error(403, '请通过本站页面访问此功能。');
  if (!['GET', 'HEAD'].includes(req.method) && origin !== expected) error(403, '请从本站页面提交此操作。');
}
function reply(res, status, value) {
  const text = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(text), 'x-content-type-options': 'nosniff' });
  res.end(text);
}
async function json(req) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) error(415, '请使用本站页面提交此操作。');
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > 32768) error(413, '请缩小请求内容后重试。'); chunks.push(chunk); }
  let value; try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { error(400, '请重新填写并提交请求内容。'); }
  if (!value || Array.isArray(value) || typeof value !== 'object') error(400, '请填写有效的请求内容。');
  return value;
}
function setCookie(req, res, token, sameSite = 'Strict') {
  const local = /^(localhost|127\.0.0.1)(:\d+)?$/.test(String(req.headers.host || ''));
  res.setHeader('Set-Cookie', `${cookieName}=${token}; Path=/api/member; HttpOnly; SameSite=${sameSite}; Max-Age=${token ? 43200 : 0}${local ? '' : '; Secure'}`);
}

function setNamedCookie(req, res, name, token, { path = '/api', sameSite = 'Lax', maxAge = 43200 } = {}) {
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(String(req.headers.host || ''));
  const value = `${name}=${token}; Path=${path}; HttpOnly; SameSite=${sameSite}; Max-Age=${token ? maxAge : 0}${local ? '' : '; Secure'}`;
  const prior = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prior ? [...(Array.isArray(prior) ? prior : [prior]), value] : value);
}
function setAdminCookie(req, res, token) { setNamedCookie(req, res, adminCookieName, token, { maxAge: 28800 }); }
function setTransactionCookie(req, res, token) { setNamedCookie(req, res, transactionCookieName, token, { path: '/api/member/discord', maxAge: 600 }); }
function adminSession(req) { return authenticateAdminSession(readCookie(req, adminCookieName)); }
function requireAdminSession(req) {
  const session = adminSession(req);
  if (!session) error(401, '请使用 Discord 重新授权后继续管理。');
  return session;
}
function requireAdminBrowserWrite(req) {
  const session = requireAdminSession(req);
  sameOrigin(req);
  if (!validAdminCsrf(session, String(req.headers['x-csrf-token'] || ''))) error(403, '请刷新管理页面后重新提交。');
  return session;
}

function recentActivity(db,user) {
  const jobs=db.jobs.filter(job=>job.userToken===user.token).slice(0,30);
  return {total:jobs.length,done:jobs.filter(job=>job.status==='done').length,failed:jobs.filter(job=>job.status==='failed').length,queued:jobs.filter(job=>job.status==='queued').length,running:jobs.filter(job=>job.status==='running').length};
}

// 部署配置优先于历史库内地址，成员与管理员复制到的入口保持一致。
export function memberPublicBaseUrl(db, env = process.env) {
  return env.PUBLIC_BASE_URL || db.settings.publicBaseUrl || (env.PUBLIC_HOST ? `https://${env.PUBLIC_HOST}` : '');
}

export async function handleMemberRoutes(req, res, url, deps) {
  const member = url.pathname.startsWith('/api/member/');
  const admin = url.pathname === '/api/admin/member-management';
  const adminSessionRoute = url.pathname === '/api/admin/session' || url.pathname === '/api/admin/logout';
  if (!member && !admin && !adminSessionRoute) return false;
  const oauthCallback = url.pathname === '/api/member/discord/callback' && req.method === 'GET';
  if (!oauthCallback) sameOrigin(req);
  const { store } = deps;
  const env = deps.env || process.env;
  if (url.pathname === '/api/member/display-settings' && req.method === 'GET') {
    const showPurchasedAnlas = await store.update(db => db.settings.uiPreferences?.showPurchasedAnlas !== false, { persist: false });
    reply(res, 200, { showPurchasedAnlas }); return true;
  }
  if (url.pathname === '/api/member/auth-mode' && req.method === 'GET') {
    const settings = discordOAuthSettings(env);
    reply(res, 200, { mode: settings.mode, discordAvailable: settings.ready }); return true;
  }
  if (url.pathname === '/api/member/discord/start' && req.method === 'GET') {
    const settings = discordOAuthSettings(env);
    if (!settings.enabled) error(404, '请由管理员完成 Discord 登录配置后开放入口。');
    if (!settings.ready) error(503, '请由管理员完成 Discord 登录配置后重试。');
    const intent = url.searchParams.get('intent') === 'register' ? 'register' : 'login';
    if (intent === 'register' && !settings.verified) error(409, '完成 Discord OAuth 验证后即可开放普通成员首次授权。');
    const transaction = randomBytes(32).toString('base64url');
    const state = issueDiscordOAuthState(transaction, intent);
    setTransactionCookie(req, res, transaction);
    res.writeHead(302, { location: discordAuthorizationUrl(settings, state), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
    res.end(); return true;
  }
  if (oauthCallback) {
    const settings = discordOAuthSettings(env);
    if (!settings.enabled || !settings.ready) error(503, '请由管理员完成 Discord 登录配置后重试。');
    const transaction = readCookie(req, transactionCookieName);
    const oauthTransaction = consumeDiscordOAuthTransaction(url.searchParams.get('state'), transaction);
    if (!oauthTransaction) { setTransactionCookie(req, res, ''); redirectAccount(res, 'invalid-state'); return true; }
    setTransactionCookie(req, res, '');
    if (url.searchParams.has('error')) { redirectAccount(res, 'denied'); return true; }
    let discordUserId;
    try { discordUserId = await exchangeDiscordCode(url.searchParams.get('code'), settings, deps.fetch || globalThis.fetch); }
    catch { redirectAccount(res, 'failed'); return true; }
    if (settings.adminUserId && discordUserId === settings.adminUserId) {
      const session = createAdminSession();
      setAdminCookie(req, res, session.token);
      res.writeHead(303, { location: '/admin/members.html?discord=success', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
      res.end(); return true;
    }
    if (!settings.allowedUserIds.includes(discordUserId)) { redirectAccount(res, 'not-allowed'); return true; }
    const result = await store.update(db => {
      const matches = db.users.filter(item => item.discordAuth?.discordUserId === discordUserId);
      const active = matches.find(item => item.enabled === true);
      if (active) return { user: active, created: false };
      if (matches.length) error(409, '请联系管理员启用该 Discord 账号绑定的成员账户。');
      // In OAuth testing mode, existing accounts may sign in but an unknown ID
      // must not create an account until the admin has verified the full flow.
      if (!settings.verified) return { user: null, created: false };
      if (db.users.length >= 200) error(409, '成员名额已满，请联系管理员规划账户。');
      const created = {
        id: deps.createId('usr'), token: deps.createPublicToken('NAI'), balance: 0, enabled: true,
        note: 'Discord 成员', createdAt: new Date().toISOString(),
        discordAuth: { discordUserId, version: randomBytes(16).toString('hex') }
      };
      db.users.push(created);
      return { user: created, created: true };
    }, { collections: ['users'], immediate: true, shouldPersist: result => result?.created === true });
    if (!result?.user) { redirectAccount(res, 'unlinked'); return true; }
    setCookie(req, res, createMemberSession(result.user), 'Lax');
    redirectAccount(res, result.created || oauthTransaction.intent === 'register' ? 'registered' : 'success'); return true;
  }
  if (admin) {
    // 浏览器管理员使用独立 session；没有 session 时才进入仅 localhost 的旧运维通道。
    if (readCookie(req, adminCookieName)) {
      if (req.method === 'GET') requireAdminSession(req);
      else requireAdminBrowserWrite(req);
    } else {
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(String(req.headers.host || ''))) error(404, '请检查链接并从本站首页重新打开。');
      deps.assertAdmin(req, url);
    }
    if (req.method === 'GET') {
      const payload = await store.update(db => {
        syncFairQuota(db);
        return { groups: db.settings.fairQuota?.groups || [], status: db.settings.fairQuota?.status,
          shared: sharedAccountStatus(db),autoAnlasFallback: db.settings.fairQuota?.autoAnlasFallback === true,
          configVersion: db.settings.fairQuota?.configVersion ?? 1,
          discordOAuthMode: discordOAuthSettings(env).mode,
          discordOAuthAvailable: discordOAuthSettings(env).ready,
          publicBaseUrl: memberPublicBaseUrl(db),
          users: db.users.map(u => ({ id: u.id, displayName: u.note || 'Discord 成员', discordUserId: u.discordAuth?.discordUserId || '', enabled: u.enabled !== false,
            modelAccess: u.modelAccess === V45_ONLY_MODEL_ACCESS ? V45_ONLY_MODEL_ACCESS : 'all',
            quota: fairQuotaSummary(db, u), recentActivity: recentActivity(db, u) })) };
      }, { collections: ['settings'] });
      reply(res, 200, payload); return true;
    }
    if (req.method !== 'POST') error(405, '请从管理页面提交此操作。');
    const body = await json(req);
    if (body.action === 'display-purchased-anlas') {
      if (typeof body.showPurchasedAnlas !== 'boolean') error(400, '请提供有效的显示状态。');
      await store.update(db => {
        db.settings.uiPreferences = { ...(db.settings.uiPreferences || {}), showPurchasedAnlas: body.showPurchasedAnlas };
      }, { collections: ['settings'], immediate: true });
      reply(res, 200, { showPurchasedAnlas: body.showPurchasedAnlas }); return true;
    }
    if (['transfer-quota','preview-delete-member','delete-member'].includes(body.action)) {
      const preview=body.action==='preview-delete-member';
      const result=await store.update(db=>manageFairMember(db,body),preview?{persist:false}:{collections:['users','settings'],immediate:true});
      reply(res,200,result);return true;
    }
    if (body.action === 'fallback-policy') {
      if (typeof body.enabled !== 'boolean') error(400, '请提供有效的启用状态。');
      await store.update(db => {
        const state = db.settings.fairQuota;
        if (!state?.enabled) error(409, '请先在管理后台配置共享账本。');
        state.autoAnlasFallback = body.enabled;
        state.policyHistory = [...(state.policyHistory || []), { at: Date.now(), actor: 'administrator', autoAnlasFallback: body.enabled }].slice(-1000);
      }, { collections: ['settings'], immediate: true });
      reply(res, 200, { autoAnlasFallback: body.enabled }); return true;
    }
    if (body.action === 'member-key') {
      const result=await store.update(db=>{
        const user=db.users.find(u=>u.id===body.userId);if(!user)error(404,'请先选择要管理的成员。');
        return {apiKey:user.token,modelAccess:user.modelAccess===V45_ONLY_MODEL_ACCESS?V45_ONLY_MODEL_ACCESS:'all'};
      },{persist:false});
      reply(res,200,result);return true;
    }
    if (body.action === 'member-status') {
      if(typeof body.enabled!=='boolean')error(400,'请提供有效的启用状态。');
      const result=await store.update(db=>{
        const user=db.users.find(u=>u.id===body.userId);if(!user)error(404,'请先选择要管理的成员。');
        if(!body.enabled&&(db.jobs.some(job=>job.userToken===user.token&&['queued','running'].includes(job.status))||Object.values(db.settings.fairQuota?.reservations||{}).some(charge=>charge.userId===user.id&&charge.status==='reserved')))error(409,'请等待排队和生成中的任务完成后再停用成员。');
        user.enabled=body.enabled;user.updatedAt=new Date().toISOString();
        // 停用时改变会话版本，之后重新启用也不能复活先前登录的 Cookie。
        if(!body.enabled&&user.discordAuth)user.discordAuth={...user.discordAuth,version:randomBytes(16).toString('hex')};
        return {id:user.id,enabled:user.enabled};
      },{collections:['users'],immediate:true});
      reply(res,200,result);return true;
    }
    if (body.action === 'preview-groups') {
      if(body.redistributeRemaining!==undefined&&typeof body.redistributeRemaining!=='boolean')error(400,'redistributeRemaining 必须为布尔值');
      const result=await store.update(db=>{
        const configVersion=db.settings.fairQuota?.configVersion ?? 1;
        // 预览只操作独立副本，恢复、重分与审计都不能污染真实账本。
        const draft={...db,settings:structuredClone(db.settings),users:structuredClone(db.users)};
        configureFairGroups(draft,body.groups,{actorId:'administrator',redistributeRemaining:body.redistributeRemaining===true});
        return {groups:draft.settings.fairQuota.groups,users:draft.users.map(user=>({id:user.id,quota:fairQuotaSummary(draft,user)})),redistributeRemaining:body.redistributeRemaining===true,configVersion};
      },{persist:false});
      reply(res,200,result);return true;
    }
    if (body.action === 'credentials') error(403, '成员请使用 Discord 授权登录。');
    if (body.action === 'member-account') {
      const hasGroup=body.groupId!==undefined&&body.groupId!==null&&body.groupId!=='';
      if(body.modelAccess!==undefined&&!['all',V45_ONLY_MODEL_ACCESS].includes(body.modelAccess))error(400,'请选择全部可用模型或仅限 V4.5。');
      if(body.userId&&body.modelAccess!==undefined)error(400,'请联系管理员调整现有成员的模型范围。');
      if(hasGroup&&(typeof body.groupId!=='string'||body.userId))error(400,'创建新成员时可同时选择分组。');
      if(typeof body.discordUserId!=='string')error(400,'请输入 17–20 位的 Discord 用户 ID。');
      const discordUserId=body.discordUserId.trim();
      if(discordUserId&&discordUserId===discordOAuthSettings(env).adminUserId)error(400,'管理员账号请使用独立 Discord 授权进入管理后台。');
      if(!body.userId&&discordOAuthSettings(env).mode!=='discord')error(409,'完成 OAuth 配置并验证登录后即可创建 Discord 成员。');
      if(!body.userId&&!discordUserId)error(400,'请绑定允许名单中的 Discord 用户 ID 后创建成员。');
      if(discordUserId&&(!/^\d{17,20}$/.test(discordUserId)||!allowedDiscordUserIds(env).has(discordUserId)))error(400,'请输入允许名单中的 Discord 用户 ID。');
      if(body.displayName!==undefined&&(typeof body.displayName!=='string'||body.displayName.trim().length>80))error(400,'成员名称可填写最多 80 个字符。');
      const result = await store.update(async db => {
        const draft = { ...db, users: structuredClone(db.users),settings:structuredClone(db.settings) };
        let userId = body.userId;
        if (!userId) {
          if (draft.users.length >= 200) error(409, '成员名额已满，请联系管理员规划账户。');
          const displayName=String(body.displayName||'').trim()||'Discord 成员';
          const user = { id: deps.createId('usr'), token: deps.createPublicToken('NAI'), balance: 0, enabled: true,
            note: displayName, createdAt: new Date().toISOString() };
          if(body.modelAccess===V45_ONLY_MODEL_ACCESS)user.modelAccess=V45_ONLY_MODEL_ACCESS;
          userId = user.id; draft.users.push(user);
        }
        const user=draft.users.find(item=>item.id===userId);
        if(!user||user.enabled!==true)error(404,'请确认成员账户存在且已启用。');
        if(body.displayName!==undefined)user.note=String(body.displayName).trim()||'Discord 成员';
        if(discordUserId){
          if(draft.users.some(item=>item.id!==userId&&item.discordAuth?.discordUserId===discordUserId))error(409,'请为每个 Discord 账号指定唯一成员。');
          if(user.discordAuth?.discordUserId!==discordUserId)user.discordAuth={discordUserId,version:randomBytes(16).toString('hex')};
        }else if(user.discordAuth)delete user.discordAuth;
        user.updatedAt=new Date().toISOString();
        if(hasGroup){
          syncFairQuota(draft);
          const groups=structuredClone(draft.settings.fairQuota?.groups || []);
          const group=groups.find(g=>g.id===body.groupId);if(!group)error(400,'请选择有效的共享分组。');
          group.members.push(userId);configureFairGroups(draft,groups,{actorId:'administrator'});
        }
        db.users = draft.users;if(hasGroup)db.settings=draft.settings;
        const updated=draft.users.find(item=>item.id===userId);
        return {id:updated.id,displayName:updated.note||'Discord 成员',discordUserId:updated.discordAuth?.discordUserId||'',modelAccess:updated.modelAccess===V45_ONLY_MODEL_ACCESS?V45_ONLY_MODEL_ACCESS:'all',...(hasGroup?{groupId:body.groupId}:{})};
      }, { collections: ['users',...(hasGroup?['settings']:[])], immediate: true });
      reply(res, 200, result); return true;
    }
    if (body.action === 'groups') {
      if(body.redistributeRemaining!==undefined&&typeof body.redistributeRemaining!=='boolean')error(400,'redistributeRemaining 必须为布尔值');
      const result = await store.update(db => {
        const currentVersion=db.settings.fairQuota?.configVersion ?? 1;
        if(body.expectedConfigVersion!==undefined&&(!Number.isInteger(body.expectedConfigVersion)||body.expectedConfigVersion!==currentVersion))error(409,'分组配置已更新，请重新预览后保存。');
        configureFairGroups(db, body.groups, { actorId: 'administrator', redistributeRemaining: body.redistributeRemaining === true });
        syncFairQuota(db);
        return { groups: db.settings.fairQuota.groups, status: db.settings.fairQuota.status,configVersion:db.settings.fairQuota.configVersion };
      }, { collections: ['settings'], immediate: true });
      reply(res, 200, result); return true;
    }
    error(400, '请选择有效的管理操作。');
  }

  if (url.pathname === '/api/admin/session' && req.method === 'GET') {
    const session = adminSession(req);
    reply(res, 200, session ? { authenticated: true, csrfToken: session.csrfToken } : { authenticated: false });
    return true;
  }
  if (url.pathname === '/api/admin/logout' && req.method === 'POST') {
    const session = requireAdminBrowserWrite(req);
    revokeAdminSession(session.token);
    setAdminCookie(req, res, '');
    reply(res, 200, { ok: true }); return true;
  }

  if (url.pathname === '/api/member/login' && req.method === 'POST') error(403, '请使用 Discord 授权登录。');
  if (url.pathname === '/api/member/logout' && req.method === 'POST') {
    logoutMemberSession(cookie(req)); setCookie(req, res, ''); reply(res, 200, { ok: true }); return true;
  }
  const user = await store.update(db => authenticateMemberSession(db, cookie(req)), { persist: false });
  if (!user) error(401, '请先使用 Discord 授权登录。');
  if (req.method !== 'GET') error(403, '成员管理请通过管理员后台完成。');
  if (url.pathname === '/api/member/shared-status') {
    const state = await store.update(db => sharedAccountStatus(db), { persist: false });
    reply(res, 200, state); return true;
  }
  if (url.pathname === '/api/member/shared-events') {
    if ((statusStreams.get(user.id) || 0) >= 3 || [...statusStreams.values()].reduce((n, v) => n + v, 0) >= 100) error(429, '状态页面连接已达上限，请关闭其他状态页面后重新连接。');
    statusStreams.set(user.id, (statusStreams.get(user.id) || 0) + 1);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no', 'connection': 'keep-alive' });
    res.flushHeaders?.();
    let closed = false, timer, previous = '', heartbeat = 0;
    const stop = () => {
      if (closed) return;
      closed = true; clearTimeout(timer);
      const count = (statusStreams.get(user.id) || 1) - 1;
      if (count) statusStreams.set(user.id, count); else statusStreams.delete(user.id);
    };
    res.once('close', stop); res.once('error', stop);
    const tick = async () => {
      try {
        const state = await store.update(db => authenticateMemberSession(db, cookie(req)) ? sharedAccountStatus(db) : null, { persist: false });
        if (closed) return;
        if (!state) { res.write('event: auth-expired\ndata: {}\n\n'); res.end(); stop(); return; }
        const text = JSON.stringify(state);
        if (text !== previous) { res.write(`event: shared-status\ndata: ${text}\n\n`); previous = text; heartbeat = Date.now(); }
        else if (Date.now() - heartbeat > 15000) { res.write(': keepalive\n\n'); heartbeat = Date.now(); }
        if (res.writableLength > 65536) { res.end(); stop(); return; }
      } catch { if (!closed) { res.end(); stop(); } return; }
      if (!closed) { timer = setTimeout(tick, 2000); timer.unref?.(); }
    };
    void tick();
    return true;
  }
  if (url.pathname === '/api/member/key') {
    const publicBase = await store.update(db => memberPublicBaseUrl(db), { persist: false });
    const base = publicBase.replace(/\/+$/, '');
    reply(res, 200, { apiKey: user.token, modelAccess: user.modelAccess === V45_ONLY_MODEL_ACCESS ? V45_ONLY_MODEL_ACCESS : 'all', baseUrl: base ? (base.endsWith('/v1') ? base : `${base}/v1`) : '' }); return true;
  }
  if (url.pathname === '/api/member/me') {
    const standardV5Quote = quoteFairRequest({ model: 'nai-diffusion-5-full', width: 1024, height: 1024, steps: 23 });
    const payload = await store.update(db => ({ username: user.note || 'Discord 成员', quota: fairQuotaSummary(db, user),
      imageEstimate: { v5PerImage: standardV5Quote.resource === 'v5' ? standardV5Quote.amount : null, width: 1024, height: 1024, steps: 23 },
      jobs: db.jobs.filter(j => j.userToken === user.token).slice(0, 30).map(j => ({ id: j.id, createdAt: j.createdAt,
        model: j.request?.model || '', status: j.status, charge: j.fairCharge ? { resource: j.fairCharge.resource, amount: j.fairCharge.amount, status: j.fairCharge.status, estimated: j.fairCharge.estimated,
          billingMode: j.fairCharge.billingMode || null, v5Equivalent: j.fairCharge.v5Equivalent ?? null, upstreamBilling: j.fairCharge.upstreamBilling || null } : null }))
    }), { collections: ['settings'] });
    reply(res, 200, payload); return true;
  }
  error(404, '请检查链接并从本站首页重新打开。');
}
