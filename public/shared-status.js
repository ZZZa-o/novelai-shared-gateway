let events = null, active = false;
const box = document.createElement('section');
box.id = 'sharedStatus';
box.className = 'subscription-card';
box.setAttribute('aria-live', 'polite');
box.innerHTML = `<div class="subscription-heading"><h2>订阅</h2><span id="subscriptionStatus" class="subscription-status">同步中</span></div><p id="sharedSubscription" class="subscription-detail">正在同步订阅状态…</p><p id="sharedConnection" class="muted">等待订阅状态</p>`;
document.getElementById('status').after(box);
const $ = id => document.getElementById(id);
const date = value => { if (!value) return '待同步'; const d = new Date(value); return Number.isNaN(d.getTime()) ? '待同步' : d.toLocaleString('zh-CN'); };
function render(s) {
  const subscriptionActive = s.subscriptionActive === true && s.status !== 'inactive_opus';
  $('subscriptionStatus').textContent = subscriptionActive ? '有效' : '待确认';
  $('subscriptionStatus').classList.toggle('is-active', subscriptionActive);
  $('sharedSubscription').textContent = subscriptionActive ? `到期 ${date(s.expiresAt)}` : '请联系管理员确认订阅状态。';
  $('sharedConnection').textContent = '订阅状态已同步 · ' + new Date().toLocaleTimeString('zh-CN');
}
function connect() {
  if (!active || document.hidden || events) return;
  events = new EventSource('/api/member/shared-events');
  $('sharedConnection').textContent = '正在同步订阅状态…';
  events.addEventListener('shared-status', event => { try { render(JSON.parse(event.data)); } catch { $('sharedConnection').textContent = '订阅状态暂不可用，请稍后重试。'; } });
  events.addEventListener('auth-expired', () => { stopSharedStatus(); $('sharedConnection').textContent = '登录已过期，请重新授权。'; });
  events.onerror = () => { $('sharedConnection').textContent = '正在重新连接订阅状态…'; };
  events.onopen = () => { $('sharedConnection').textContent = '订阅状态已连接'; };
}
export function startSharedStatus() { active = true; connect(); }
export function stopSharedStatus() { active = false; events?.close(); events = null; $('sharedConnection').textContent = '订阅状态已暂停'; }
document.addEventListener('visibilitychange', () => { if (document.hidden) { events?.close(); events = null; } else connect(); });
window.addEventListener('pagehide', () => { events?.close(); events = null; });
