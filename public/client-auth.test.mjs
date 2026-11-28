import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const adminSource = fs.readFileSync(new URL('./admin/members.js', import.meta.url), 'utf8');
const accountSource = fs.readFileSync(new URL('./account.js', import.meta.url), 'utf8').replace(/^import .*\n/, '');

class Element {
  constructor(id = '') { this.id = id; this.hidden = false; this.value = ''; this.textContent = ''; this.checked = false; this.disabled = false; this.onclick = null; this.onsubmit = null; this.oninput = null; this.onchange = null; this.dataset = {}; this.classList = { toggle() {} }; }
  append(...children) { this.children = [...(this.children || []), ...children]; }
  replaceChildren(...children) { this.children = children; }
  setAttribute() {}
  addEventListener() {}
  close() { this.open = false; }
  showModal() { this.open = true; }
  matches() { return false; }
}

function makeDocument(ids) {
  const elements = new Map(ids.map(id => [id, new Element(id)]));
  const document = {
    getElementById(id) { if (!elements.has(id)) elements.set(id, new Element(id)); return elements.get(id); },
    createElement(tag) { return new Element(tag); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  return { document, elements };
}

const adminIds = ['adminToken','deliveryText','displayName','discordUserId','upstreamPst','dashboard','topActions','connect','message','emergencyKeyRow','emergencySubmit','discordLoginButton','autoFallback','filterGroup','search','members','memberCount','newMember','refresh','disconnect','allocationMode','redistribute','balancePreserveWarning','directAllocation','advancedAllocation','directRows','assignments','groupCards','shareTotal','draftHint','settingsPanel','membersPanel','groupsPanel','upstreamStatus','upstreamQuota','upstreamUpdated','refreshUpstream','toggleUpstream','saveUpstreamPst','memberForm','editingId','createGroupLabel','createModelAccessLabel','createModelAccess','createGroup','memberDialogTitle','saveMember','credentialHint','deliveryDialog','memberDialog','copyDelivery','resetDraft','previewGroups','confirmGroups','previewDialog','previewRows','previewDescription','confirmAction','confirmDialog','transferForm','transferFrom','transferTo','transferResource','transferAmount','transferHint','deleteRecipient','deleteShareRows','deleteSharePreview','deleteConfirmName','deleteConfirmSection','confirmDelete','deleteSummary','deleteDialog','deleteName','deleteUserId','upstreamCredentials','overviewStatus','overviewDate','overviewV5','overviewBar','overviewRecovery','overviewAnlas','overviewPurchased','overviewQueue','overviewMembers','connectedHint'];

function adminContext(fetchImpl, hostname = 'discord.test') {
  const { document, elements } = makeDocument(adminIds);
  const assigned = [];
  const location = { hostname, pathname: '/admin/members.html', search: '', assign(path) { assigned.push(path); } };
  const state = { users: [], groups: [], shared: {}, discordOAuthMode: 'discord', autoAnlasFallback: false, configVersion: 1 };
  const context = { document, location, fetch: fetchImpl, structuredClone, URLSearchParams, Date, Math, Number, String, Boolean, JSON, console, setInterval() {}, clearInterval() {}, window: { addEventListener() {} } };
  vm.runInNewContext(adminSource, context, { filename: 'members.js' });
  return { elements, assigned, context, state };
}

function response(body, ok = true, status = 200) { return { ok, status, async json() { return body; } }; }

test('后台异步 session 检查、Discord 入口和本机 Key 写请求头', async () => {
  const calls = [];
  const ctx = adminContext(async (url, options = {}) => {
    calls.push({ url, options });
    if (url.startsWith('/api/admin/session')) return response({ authenticated: true, csrfToken: 'csrf-1' });
    if (url.startsWith('/api/admin/member-management?')) return response({ users: [], groups: [], shared: {}, discordOAuthMode: 'discord', configVersion: 1 });
    if (url.startsWith('/api/admin/summary?')) return response({ accounts: [], settings: {} });
    if (url === '/api/admin/member-management') return response({ ok: true });
    return response({ ok: true });
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(calls.some(call => call.url.startsWith('/api/admin/session?v=')), '启动时应异步检查 session 并 cache bust');
  await ctx.elements.get('discordLoginButton').onclick();
  assert.match(ctx.assigned[0], /^\/api\/member\/discord\/start\?v=\d+-[a-z0-9]+$/);

  // 通过本机 Key 路径执行写请求：无 CSRF 也必须发送 x-admin-token，而不是提前抛错。
  const local = adminContext(async (url, options = {}) => {
    calls.push({ url, options });
    if (url.startsWith('/api/admin/session')) return response({ authenticated: false });
    if (url.startsWith('/api/admin/member-management?')) return response({ users: [], groups: [], shared: {}, discordOAuthMode: 'discord', configVersion: 1 });
    if (url.startsWith('/api/admin/summary?')) return response({ accounts: [], settings: {} });
    if (url === '/api/admin/member-management') return response({ ok: true });
    return response({ ok: true });
  }, '127.0.0.1');
  local.elements.get('adminToken').value = 'local-secret';
  await local.elements.get('saveFallback').onclick({ preventDefault() {}, currentTarget: local.elements.get('saveFallback') });
  const write = calls.at(-1);
  assert.equal(write.url, '/api/admin/member-management');
  assert.equal(write.options.headers['x-admin-token'], 'local-secret');
  assert.equal(write.options.headers['x-csrf-token'], undefined);
});

test('后台退出失败不清除会话，成功退出后保留再次登录入口', async () => {
  let logoutOk = false;
  const ctx = adminContext(async (url, options = {}) => {
    if (url.startsWith('/api/admin/session')) return response({ authenticated: true, csrfToken: 'csrf-2' });
    if (url.startsWith('/api/admin/member-management?')) return response({ users: [], groups: [], shared: {}, discordOAuthMode: 'discord', configVersion: 1 });
    if (url.startsWith('/api/admin/summary?')) return response({ accounts: [], settings: {} });
    if (url === '/api/admin/logout') return logoutOk ? response({ ok: true }) : response({ error: 'denied' }, false, 403);
    return response({ ok: true });
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  await ctx.elements.get('disconnect').onclick({ preventDefault() {}, currentTarget: ctx.elements.get('disconnect') });
  assert.equal(ctx.elements.get('dashboard').hidden, false, '403 退出失败时不应伪造退出成功并清屏');
  assert.match(ctx.elements.get('message').textContent, /denied/);
  logoutOk = true;
  await ctx.elements.get('disconnect').onclick({ preventDefault() {}, currentTarget: ctx.elements.get('disconnect') });
  assert.equal(ctx.elements.get('connect').hidden, false);
  assert.match(ctx.elements.get('message').textContent, /再次使用 Discord/);
});

test('成员页退出失败保留账户视图，成功后显示再次登录提示', async () => {
  const { document, elements } = makeDocument(['login','account','welcome','group','status','v5','v5bar','recovery','fixed','purchased','fixedHeld','purchasedHeld','jobs','apiBaseUrl','apiKey','keyPanel','message','siteNav','discordLogin','discordLoginButton','refresh','logout','showKey','hideKey','copyKey']);
  let logoutOk = false;
  const context = { document, location: { pathname: '/account.html', search: '' }, startSharedStatus() {}, stopSharedStatus() {}, fetch: async (url, options = {}) => {
    if (url.startsWith('/api/member/me')) return response({ username: 'u', quota: {}, jobs: [] });
    if (url.startsWith('/api/member/auth-mode')) return response({ mode: 'discord', discordAvailable: true });
    if (url === '/api/member/logout') return logoutOk ? response({ ok: true }) : response({ error: 'denied' }, false, 403);
    return response({});
  }, URLSearchParams, Date, Math, Number, String, Boolean, JSON, console, setInterval() {}, window: { addEventListener() {} } };
  vm.runInNewContext(accountSource, context, { filename: 'account.js' });
  await new Promise(resolve => setTimeout(resolve, 0));
  await elements.get('logout').onclick({ preventDefault() {} });
  assert.equal(elements.get('account').hidden, false);
  assert.match(elements.get('message').textContent, /denied/);
  logoutOk = true;
  await elements.get('logout').onclick({ preventDefault() {} });
  assert.equal(elements.get('login').hidden, false);
  assert.match(elements.get('message').textContent, /再次使用 Discord/);
});

const accountHtml = fs.readFileSync(new URL('./account.html', import.meta.url), 'utf8');
test('成员登录页只保留标题和 Discord 授权入口', () => {
  assert.match(accountHtml, /<section id="login">\s*<h1>登录你的账户<\/h1>\s*<div id="discordLogin" hidden>\s*<button id="discordLoginButton" type="button">使用 Discord 授权登录<\/button>/);
  assert.match(accountHtml, /<nav id="siteNav" hidden>/);
  assert.match(accountHtml, /<p id="message" role="status" hidden>/);
  assert.doesNotMatch(accountHtml, /loginModeNotice|允许名单内的普通账号首次授权后自动开通/);
});

const adminHtml = fs.readFileSync(new URL('./admin/members.html', import.meta.url), 'utf8');
test('后台页面声明 Discord 登录入口且紧急 Key 控件默认隐藏', () => {
  assert.match(adminHtml, /id="discordLoginButton"/);
  assert.match(adminHtml, /id="emergencyKeyRow" hidden/);
  assert.match(adminHtml, /id="emergencySubmit" type="submit" hidden/);
  assert.doesNotMatch(adminHtml, /使用紧急 Key 进入<\/button>/);
});
