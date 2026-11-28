import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const adminSource = fs.readFileSync(new URL('./admin/members.js', import.meta.url), 'utf8');
const accountSource = fs.readFileSync(new URL('./account.js', import.meta.url), 'utf8').replace(/^import .*\n/, '');

class Element {
  constructor(id = '') { this.id = id; this.hidden = false; this.value = ''; this.textContent = ''; this.checked = false; this.disabled = false; this.onclick = null; this.onsubmit = null; this.oninput = null; this.onchange = null; this.dataset = {}; this.style = {}; const classes = new Set(); this.classList = { toggle(name, force) { if (force ?? !classes.has(name)) classes.add(name); else classes.delete(name); }, add(...names) { names.forEach(name => classes.add(name)); }, remove(...names) { names.forEach(name => classes.delete(name)); }, contains(name) { return classes.has(name); } }; }
  append(...children) { this.children = [...(this.children || []), ...children]; }
  replaceChildren(...children) { this.children = children; }
  setAttribute() {}
  addEventListener() {}
  after() {}
  close() { this.open = false; }
  showModal() { this.open = true; }
  matches() { return false; }
}

function makeDocument(ids) {
  const elements = new Map(ids.map(id => [id, new Element(id)]));
  const listeners = new Map();
  const document = {
    hidden: false,
    body: new Element('body'),
    addEventListener(type, callback) { listeners.set(type, callback); },
    getElementById(id) { if (!elements.has(id)) elements.set(id, new Element(id)); return elements.get(id); },
    createElement(tag) { return new Element(tag); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  return { document, elements, listeners };
}

const adminIds = ['adminToken','deliveryText','displayName','discordUserId','upstreamPst','dashboard','topActions','connect','message','emergencyKeyRow','emergencySubmit','discordLoginButton','autoFallback','filterGroup','search','members','memberCount','newMember','refresh','disconnect','allocationMode','redistribute','balancePreserveWarning','directAllocation','advancedAllocation','directRows','assignments','groupCards','shareTotal','draftHint','settingsPanel','membersPanel','groupsPanel','upstreamStatus','upstreamQuota','upstreamUpdated','refreshUpstream','toggleUpstream','saveUpstreamPst','memberForm','editingId','createGroupLabel','createModelAccessLabel','createModelAccess','createGroup','memberDialogTitle','saveMember','credentialHint','deliveryDialog','memberDialog','copyDelivery','resetDraft','previewGroups','confirmGroups','previewDialog','previewRows','previewDescription','confirmAction','confirmDialog','transferForm','transferFrom','transferTo','transferResource','transferAmount','transferHint','deleteRecipient','deleteShareRows','deleteSharePreview','deleteConfirmName','deleteConfirmSection','confirmDelete','deleteSummary','deleteDialog','deleteName','deleteUserId','upstreamCredentials','overviewStatus','overviewDate','overviewV5','overviewBar','overviewRecovery','overviewAnlas','overviewPurchased','overviewQueue','overviewMembers','connectedHint','memberPurchasedHeader','previewPurchasedHeader','purchasedTransferOption','hidePurchasedAnlas','savePurchasedAnlasVisibility'];

function adminContext(fetchImpl, hostname = 'discord.test') {
  const { document, elements } = makeDocument(adminIds);
  document.body.classList.add('login-view');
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
  assert.equal(ctx.context.document.body.classList.contains('login-view'), false, '管理员会话打开后应切换为控制台视图');
  await ctx.elements.get('disconnect').onclick({ preventDefault() {}, currentTarget: ctx.elements.get('disconnect') });
  assert.equal(ctx.elements.get('dashboard').hidden, false, '403 退出失败时不应伪造退出成功并清屏');
  assert.match(ctx.elements.get('message').textContent, /denied/);
  logoutOk = true;
  await ctx.elements.get('disconnect').onclick({ preventDefault() {}, currentTarget: ctx.elements.get('disconnect') });
  assert.equal(ctx.elements.get('connect').hidden, false);
  assert.equal(ctx.context.document.body.classList.contains('login-view'), true, '退出后应恢复无文案的登录视图');
  assert.match(ctx.elements.get('message').textContent, /再次使用 Discord/);
});

test('成员页退出失败保留账户视图，成功后显示再次登录提示', async () => {
  const { document, elements } = makeDocument(['login','account','welcome','group','status','v5','v5bar','recovery','fixed','purchased','purchasedCard','jobs','apiBaseUrl','apiKey','keyPanel','message','discordLogin','discordLoginButton','logout','showKey','copyUrl','copyKey']);
  document.body.classList.add('login-view');
  let logoutOk = false;
  const context = { document, location: { pathname: '/account.html', search: '' }, startSharedStatus() {}, stopSharedStatus() {}, fetch: async (url, options = {}) => {
    if (url.startsWith('/api/member/me')) return response({ username: 'u', quota: {}, jobs: [] });
    if (url.startsWith('/api/member/auth-mode')) return response({ mode: 'discord', discordAvailable: true });
    if (url === '/api/member/logout') return logoutOk ? response({ ok: true }) : response({ error: 'denied' }, false, 403);
    return response({});
  }, URLSearchParams, Date, Math, Number, String, Boolean, JSON, console, setInterval() { return 1; }, clearInterval() {}, window: { addEventListener() {} } };
  vm.runInNewContext(accountSource, context, { filename: 'account.js' });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(document.body.classList.contains('login-view'), false, '成员授权后应进入账户视图');
  await elements.get('logout').onclick({ preventDefault() {} });
  assert.equal(elements.get('account').hidden, false);
  assert.match(elements.get('message').textContent, /denied/);
  logoutOk = true;
  await elements.get('logout').onclick({ preventDefault() {} });
  assert.equal(elements.get('login').hidden, false);
  assert.equal(document.body.classList.contains('login-view'), true, '退出后应恢复无文案的登录视图');
  assert.match(elements.get('message').textContent, /再次使用 Discord/);
});

const accountHtml = fs.readFileSync(new URL('./account.html', import.meta.url), 'utf8');
test('成员登录页只显示 Discord 图标入口，并使用粉金星空背景', () => {
  assert.match(accountHtml, /<section id="login">\s*<div id="discordLogin" hidden>\s*<button id="discordLoginButton" class="discord-control"[^>]*aria-label="使用 Discord 授权登录"><svg/);
  assert.doesNotMatch(accountHtml, /<h1[^>]*>登录你的账户<\/h1>|>使用 Discord 授权登录<\/button>/);
  assert.equal((accountHtml.match(/class="star"/g) || []).length, 37, '桌面使用 37 颗星，移动端 CSS 均匀减少到 15 颗');
  assert.match(accountHtml, /class="starfield" aria-hidden="true"/);
  assert.doesNotMatch(accountHtml, /<nav|共享账户首页|id="siteNav"/);
  assert.match(accountHtml, /<p id="message" role="status" hidden>/);
  assert.doesNotMatch(accountHtml, /loginModeNotice|允许名单内的普通账号首次授权后自动开通/);
});

test('成员 API Key 默认折叠，标题与查看同行，复制 URL 与 Key 按顺序显示', async () => {
  assert.match(accountHtml, /<div class="api-key-header"><h2>API Key<\/h2><button id="showKey"[^>]*aria-expanded="false">查看<\/button><\/div>/);
  assert.match(accountHtml, /<div id="keyPanel" hidden>/);
  assert.match(accountHtml, /id="copyUrl"[^>]*>复制 URL<\/button><button id="copyKey"[^>]*>复制 Key<\/button>/);
  assert.doesNotMatch(accountHtml, /id="hideKey"/);

  const ids = ['login','account','welcome','group','status','v5','v5bar','v5ImageCapacity','recovery','fixed','purchased','purchasedCard','jobs','apiBaseUrl','apiKey','keyPanel','message','discordLogin','discordLoginButton','logout','showKey','copyUrl','copyKey'];
  const { document, elements } = makeDocument(ids);
  elements.get('keyPanel').hidden = true;
  const copied = [];
  const context = {
    document,
    location: { pathname: '/account.html', search: '' },
    startSharedStatus() {}, stopSharedStatus() {}, setSharedPurchasedAnlasVisible() {},
    fetch: async url => {
      if (url.startsWith('/api/member/me')) return response({ username: 'u', quota: {}, jobs: [] });
      if (url.startsWith('/api/member/display-settings')) return response({ showPurchasedAnlas: true });
      if (url.startsWith('/api/member/auth-mode')) return response({ mode: 'discord', discordAvailable: true });
      if (url.startsWith('/api/member/key')) return response({ baseUrl: 'https://demo.invalid/v1', apiKey: 'NAI-DEMO-ONLY' });
      return response({});
    },
    navigator: { clipboard: { async writeText(value) { copied.push(value); } } },
    URLSearchParams, Date, Math, Number, String, Boolean, JSON, console,
    setInterval() { return 1; }, clearInterval() {}, window: { addEventListener() {} },
  };
  vm.runInNewContext(accountSource, context, { filename: 'account.js' });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(elements.get('keyPanel').hidden, true, '未点击查看时 API Key 区域保持折叠');
  await elements.get('showKey').onclick({ preventDefault() {} });
  assert.equal(elements.get('keyPanel').hidden, false);
  assert.equal(elements.get('showKey').textContent, '收起');
  assert.equal(elements.get('apiBaseUrl').value, 'https://demo.invalid/v1');
  assert.equal(elements.get('apiKey').value, 'NAI-DEMO-ONLY');
  await elements.get('copyUrl').onclick({ preventDefault() {} });
  await elements.get('copyKey').onclick({ preventDefault() {} });
  assert.deepEqual(copied, ['https://demo.invalid/v1', 'NAI-DEMO-ONLY']);
  await elements.get('showKey').onclick({ preventDefault() {} });
  assert.equal(elements.get('keyPanel').hidden, true);
  assert.equal(elements.get('showKey').textContent, '查看');
  assert.equal(elements.get('apiBaseUrl').value, '');
  assert.equal(elements.get('apiKey').value, '', '收起后清空敏感字段');
});

test('成员 Anlas 卡片不渲染临时预留金额行', () => {
  assert.doesNotMatch(accountHtml, /id="(?:fixedHeld|purchasedHeld)"/);
  assert.doesNotMatch(accountSource, /fixedHeld|purchasedHeld|anlasFixedReserved|anlasPurchasedReserved/);
});

test('PC 三张额度卡等高，手机 Anlas 两卡等高且标题与余额同行', () => {
  const memberCss = fs.readFileSync(new URL('./members.css', import.meta.url), 'utf8');
  assert.match(memberCss, /\.cards\s*\{[^}]*align-items:\s*stretch/s);
  assert.match(memberCss, /#account\s+\.cards\s*\{[^}]*align-items:\s*start/s);
  assert.match(memberCss, /\.cards\s*>\s*article\s*\{[^}]*width:\s*100%/s);
  assert.match(memberCss, /article\.quota-card\s*\{[^}]*max-width:\s*none/s);
  assert.match(memberCss, /#account\s+\.cards\s*>\s*article:not\(\.quota-card\)\s*\{[^}]*display:\s*flex/);
  assert.match(memberCss, /#account\s+\.cards\s*>\s*article:not\(\.quota-card\)\s+h2\s*\{[^}]*margin:\s*0/);
  assert.match(memberCss, /#account\s+\.cards\s*>\s*article:not\(\.quota-card\)\s+strong\s*\{[^}]*text-align:\s*right/s);
  assert.doesNotMatch(memberCss, /^\.cards\s*>\s*article:not\(\.quota-card\)/m);
  assert.doesNotMatch(accountHtml, /经明确授权并完成对账后/);
});

test('成员页大号显示当前 V5 可生成张数，小字显示分配总额估算，并保留比例进度条', async () => {
  const ids = ['login','account','welcome','group','status','v5','v5bar','v5ImageCapacity','recovery','fixed','purchased','purchasedCard','jobs','apiBaseUrl','apiKey','keyPanel','message','discordLogin','discordLoginButton','logout','showKey','copyUrl','copyKey'];
  const { document, elements } = makeDocument(ids);
  const context = {
    document,
    location: { pathname: '/account.html', search: '' },
    startSharedStatus() {}, stopSharedStatus() {},
    fetch: async url => {
      if (url.startsWith('/api/member/me')) return response({ username: 'u', quota: { member: true, groupName: '组1', groupSize: 1, share: .25, v5Capacity: 25, v5Available: 13.5, v5Reserved: 0, v5FullRefillSeconds: 0 }, imageEstimate: { v5PerImage: 100 / 1730, width: 1024, height: 1024, steps: 23 }, jobs: [] });
      if (url.startsWith('/api/member/display-settings')) return response({ showPurchasedAnlas: false });
      if (url.startsWith('/api/member/auth-mode')) return response({ mode: 'discord', discordAvailable: true });
      return response({});
    },
    URLSearchParams, Date, Math, Number, String, Boolean, JSON, console,
    setInterval() { return 1; }, clearInterval() {}, window: { addEventListener() {} },
  };
  vm.runInNewContext(accountSource, context, { filename: 'account.js' });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(elements.get('v5').textContent, '233 张');
  assert.equal(elements.get('v5ImageCapacity').textContent, '总计约 432 张');
  assert.equal(elements.get('v5bar').value, 13.5);
  assert.equal(elements.get('v5bar').max, 25);
  assert.equal(elements.get('purchasedCard').hidden, true);
  assert.match(accountHtml, /<article class="quota-card">/);
  assert.match(accountHtml, /<h2>当前 V5 约可生成<\/h2><strong id="v5">/);
  assert.match(accountHtml, /<progress id="v5bar"[^>]*aria-label="V5 额度剩余比例"/);
  assert.match(accountHtml, /<small id="v5ImageCapacity" class="image-estimate-total">总计约 — 张<\/small>/);
  assert.doesNotMatch(accountHtml, /v5ImageAvailable|image-estimate-line/);
  assert.doesNotMatch(accountHtml, /class="image-estimates"/);
  assert.doesNotMatch(accountHtml, /按标准 V5（1024×1024、23 步）估算/);
  assert.equal(vm.runInNewContext('imageCount(0, 0.1)', context), '0');
  assert.equal(vm.runInNewContext('imageCount(null, 0.1)', context), '—');
  assert.equal(vm.runInNewContext('imageCount(5, null)', context), '—');
  assert.equal(vm.runInNewContext('imageCount(5, 0)', context), '—');
});

const adminHtml = fs.readFileSync(new URL('./admin/members.html', import.meta.url), 'utf8');
const sharedStatusSource = fs.readFileSync(new URL('./shared-status.js', import.meta.url), 'utf8');
test('普通成员共享状态只展示订阅，不渲染公共余额、队列或并发信息', () => {
  assert.match(sharedStatusSource, /<h2>订阅<\/h2>/);
  assert.match(sharedStatusSource, /subscriptionActive/);
  assert.doesNotMatch(sharedStatusSource, /公共 V5|公共 Anlas|队列|并发|sharedQueue|sharedV5|sharedFixed|v5Percent|anlasFixed|anlasPurchased/);
  assert.doesNotMatch(accountHtml, /公共 V5|公共 Anlas|共享 Opus 并发容量/);
});

test('管理员仍保留共享额度与队列概览，以及购买 Anlas 显示开关', () => {
  assert.match(adminHtml, /id="overviewV5"/);
  assert.match(adminHtml, /id="overviewQueue"/);
  assert.match(adminHtml, /id="hidePurchasedAnlas"/);
});

test('后台页面声明 Discord 登录入口且紧急 Key 控件默认隐藏', () => {
  assert.match(adminHtml, /<body class="admin-page login-view">/);
  assert.match(adminHtml, /id="discordLoginButton"/);
  assert.match(adminHtml, /class="discord-control"[^>]*aria-label="使用 Discord 授权登录"/);
  assert.equal((adminHtml.match(/class="star"/g) || []).length, 37);
  assert.doesNotMatch(adminHtml, /连接管理端|使用 Discord 授权登录后，即可管理/);
  assert.match(adminHtml, /id="emergencyKeyRow" hidden/);
  assert.match(adminHtml, /id="emergencySubmit" type="submit" hidden/);
  assert.doesNotMatch(adminHtml, /使用紧急 Key 进入<\/button>/);
});


test('管理员可全局隐藏并恢复购买 Anlas 界面，默认保持显示', async () => {
  let showPurchasedAnlas = true, summaryLoaded = false;
  const writes = [];
  const user = { id: 'member-1', displayName: '成员一', enabled: true, quota: { member: true, boundAccountId: 'shared-1', share: .5, v5Available: 50, v5Capacity: 100, anlasFixedAvailable: 100, anlasPurchasedAvailable: 23 } };
  const recipient = { id: 'member-2', displayName: '成员二', enabled: true, quota: { member: true, share: .5, v5Available: 0, v5Capacity: 100, anlasFixedAvailable: 0, anlasPurchasedAvailable: 0 } };
  const ctx = adminContext(async (url, options = {}) => {
    if (url.startsWith('/api/admin/session')) return response({ authenticated: true, csrfToken: 'csrf-display' });
    if (url.startsWith('/api/admin/member-management?')) return response({ users: [structuredClone(user), structuredClone(recipient)], groups: [{ id: 'group-1', name: '共享组', members: ['member-1','member-2'], share: 1, memberWeights: { 'member-1': 1, 'member-2': 1 } }], shared: { anlasPurchased: 23 }, discordOAuthMode: 'discord', configVersion: 1 });
    if (url.startsWith('/api/member/display-settings')) return response({ showPurchasedAnlas });
    if (url.startsWith('/api/admin/summary?')) { summaryLoaded = true; return response({ accounts: [{ id: 'shared-1', enabled: true, quotaTier: 3, inFlight: 0, quotaFixed: 100, quotaPurchased: 23, v5UsagePercent: 50 }], settings: {} }); }
    if (url === '/api/admin/member-management') {
      const body = JSON.parse(options.body);
      writes.push(body);
      if (body.action === 'display-purchased-anlas') { showPurchasedAnlas = body.showPurchasedAnlas; return response({ showPurchasedAnlas }); }
      if (body.action === 'preview-groups') return response({ configVersion: 1, users: [{ id: user.id, quota: { share: .5, v5Available: 50, v5Capacity: 100, anlasFixedAvailable: 100, anlasPurchasedAvailable: 23 } }, { id: recipient.id, quota: { share: .5, v5Available: 0, v5Capacity: 100, anlasFixedAvailable: 0, anlasPurchasedAvailable: 0 } }] });
      if (body.action === 'preview-delete-member') return response({ configVersion: 1, transferred: { v5: 50, anlasFixed: 100, anlasPurchased: 23 }, groups: [], shareChanges: [] });
      return response({ showPurchasedAnlas });
    }
    return response({});
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(summaryLoaded, true, '后台应完成初始加载');
  assert.equal(ctx.elements.get('hidePurchasedAnlas').checked, false, '缺省应可见');
  assert.equal(ctx.elements.get('memberPurchasedHeader').hidden, false);
  assert.equal(ctx.elements.get('overviewPurchased').hidden, false);
  assert.equal(ctx.elements.get('members').children[0].children[4].hidden, false);
  assert.match(ctx.elements.get('upstreamQuota').textContent, /购买 23/);

  ctx.elements.get('hidePurchasedAnlas').checked = true;
  const saveButton = ctx.elements.get('savePurchasedAnlasVisibility');
  await saveButton.onclick({ preventDefault() {}, currentTarget: saveButton });
  assert.deepEqual(writes.at(-1), { action: 'display-purchased-anlas', showPurchasedAnlas: false });
  assert.equal(ctx.elements.get('overviewPurchased').hidden, true);
  assert.equal(ctx.elements.get('memberPurchasedHeader').hidden, true);
  assert.equal(ctx.elements.get('members').children[0].children[4].hidden, true);
  assert.equal(ctx.elements.get('purchasedTransferOption').hidden, true);
  assert.equal(ctx.elements.get('purchasedTransferOption').disabled, true);
  assert.doesNotMatch(ctx.elements.get('upstreamQuota').textContent, /购买/);
  const deleteButton = ctx.elements.get('members').children[0].children[5].children[0].children[3];
  await deleteButton.onclick({ preventDefault() {}, currentTarget: deleteButton });
  ctx.elements.get('deleteRecipient').value = recipient.id;
  const deletePreviewButton = ctx.elements.get('previewDelete');
  await deletePreviewButton.onclick({ preventDefault() {}, currentTarget: deletePreviewButton });
  assert.doesNotMatch(ctx.elements.get('deleteSummary').textContent, /购买 Anlas/);
  assert.doesNotMatch(ctx.elements.get('deleteSummary').textContent, /23/);
  ctx.elements.get('deleteDialog').close();
  const previewButton = ctx.elements.get('previewGroups');
  await previewButton.onclick({ preventDefault() {}, currentTarget: previewButton });
  assert.equal(ctx.elements.get('previewPurchasedHeader').hidden, true);
  assert.equal(ctx.elements.get('previewRows').children[0].children.length, 4);
  ctx.elements.get('previewDialog').close();

  ctx.elements.get('hidePurchasedAnlas').checked = false;
  await saveButton.onclick({ preventDefault() {}, currentTarget: saveButton });
  assert.equal(writes.at(-1).showPurchasedAnlas, true);
  assert.equal(ctx.elements.get('overviewPurchased').hidden, false);
  assert.equal(ctx.elements.get('memberPurchasedHeader').hidden, false);
  assert.equal(ctx.elements.get('members').children[0].children[4].hidden, false);
  assert.equal(ctx.elements.get('purchasedTransferOption').disabled, false);
  assert.match(ctx.elements.get('upstreamQuota').textContent, /购买 23/);
  await previewButton.onclick({ preventDefault() {}, currentTarget: previewButton });
  assert.equal(ctx.elements.get('previewPurchasedHeader').hidden, false);
  assert.equal(ctx.elements.get('previewRows').children[0].children.length, 5);
});

test('成员额度与最近调用在可见且登录时自动更新，隐藏时停止，恢复可见后立即更新', async () => {
  const ids = ['login','account','welcome','group','status','v5','v5bar','recovery','fixed','purchased','purchasedCard','jobs','apiBaseUrl','apiKey','keyPanel','message','discordLogin','discordLoginButton','logout','showKey','copyUrl','copyKey'];
  const { document, elements, listeners } = makeDocument(ids);
  let meReads = 0, displayReads = 0, intervalCallback, intervalMs, nextTimer = 1;
  const cleared = [], windowListeners = new Map();
  const context = {
    document,
    location: { pathname: '/account.html', search: '' },
    startSharedStatus() {}, stopSharedStatus() {},
    fetch: async url => {
      if (url.startsWith('/api/member/me')) { meReads++; return response({ username: 'u', quota: { anlasPurchasedAvailable: 9 }, jobs: [] }); }
      if (url.startsWith('/api/member/display-settings')) { displayReads++; return response({ showPurchasedAnlas: false }); }
      if (url.startsWith('/api/member/auth-mode')) return response({ mode: 'discord', discordAvailable: true });
      return response({});
    },
    URLSearchParams, Date, Math, Number, String, Boolean, JSON, console,
    setInterval(callback, ms) { intervalCallback = callback; intervalMs = ms; return nextTimer++; },
    clearInterval(id) { cleared.push(id); },
    window: { addEventListener(type, callback) { windowListeners.set(type, callback); } },
  };
  vm.runInNewContext(accountSource, context, { filename: 'account.js' });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(meReads, 1);
  assert.equal(displayReads, 1);
  assert.equal(elements.get('purchasedCard').hidden, true);
  assert.equal(intervalMs, 30000);
  await intervalCallback();
  assert.equal(meReads, 2, '自动刷新应重新读取个人账本与调用记录');
  assert.equal(displayReads, 2);

  document.hidden = true;
  listeners.get('visibilitychange')();
  assert.ok(cleared.length >= 1, '页面隐藏时应停止定时器');
  const beforeVisible = meReads;
  document.hidden = false;
  listeners.get('visibilitychange')();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(meReads, beforeVisible + 1, '页面恢复可见时应立即刷新');
  assert.equal(displayReads, meReads);
  windowListeners.get('pagehide')();
  assert.ok(cleared.length >= 2, '离开页面时应清理定时器');
});

test('成员页不再显示或绑定仅用于重新读取个人额度的按钮', () => {
  assert.doesNotMatch(accountHtml, /id="refresh"|刷新额度/);
  assert.match(accountSource, /setInterval\(async\(\)=>[\s\S]*?30000\)/);
});

test('成员共享状态渲染器只更新订阅有效期，不消费或展示公共余额字段', () => {
  const source = fs.readFileSync(new URL('./shared-status.js', import.meta.url), 'utf8')
    .replace(/export function /g, 'function ')
    + '\nglobalThis.__renderShared = render;';
  const { document, elements } = makeDocument(['status']);
  const context = { document, Date, Number, JSON, window: { addEventListener() {} } };
  vm.runInNewContext(source, context, { filename: 'shared-status.js' });
  context.__renderShared({ status: 'active', subscriptionActive: true, expiresAt: '2026-11-29T00:00:00.000Z', running: 0, concurrencyLimit: 4, queued: 0, v5Percent: 50, anlasFixed: 100, anlasPurchased: 23, officialCheckedAt: '2026-11-28T00:00:00.000Z' });
  assert.equal(elements.get('subscriptionStatus').textContent, '有效');
  assert.match(elements.get('sharedSubscription').textContent, /^到期 /);
  context.__renderShared({ status: 'inactive_opus', subscriptionActive: false, expiresAt: null, v5Percent: 50, anlasFixed: 100, anlasPurchased: 23, running: 3, queued: 2 });
  assert.equal(elements.get('subscriptionStatus').textContent, '待确认');
  assert.equal(elements.get('sharedSubscription').textContent, '请联系管理员确认订阅状态。');
});
