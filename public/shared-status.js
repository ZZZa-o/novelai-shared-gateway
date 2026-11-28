let events = null, active = false, purchasedAnlasVisible = true, lastStatus = null;
const box = document.createElement('section');
box.innerHTML = `<h2>共享账户状态 <small>只读</small></h2><p id="sharedConnection" class="muted">正在连接共享状态</p><div class="cards"><article><h2>订阅与队列</h2><strong id="sharedState">—</strong><p id="sharedSubscription"></p><p id="sharedQueue"></p><p id="sharedCooldown"></p></article><article><h2>公共 V5 余量</h2><strong id="sharedV5">—</strong><p id="sharedRefill"></p><small>展示官方最近一次查询值；个人余额请查看上方额度卡片。</small></article><article><h2>公共 Anlas</h2><strong id="sharedFixed">—</strong><p id="sharedPurchased"></p><small id="sharedPurchasedNote">订阅额度与购买额度分别记录。</small></article></div><p id="sharedUpdated" class="muted"></p><p id="sharedError" class="notice" hidden></p>`;
document.getElementById('status').after(box);
const $ = id => document.getElementById(id);
const n = value => value == null ? '待同步' : Number(value).toLocaleString('zh-CN', {maximumFractionDigits:3});
const date = value => {if (!value) return '待同步'; const d = new Date(value);return Number.isNaN(d.getTime()) ? '待同步' : d.toLocaleString('zh-CN');};
const labels = { pending_opus:'正在接入 Opus', inactive_opus:'订阅状态待更新', stale:'余额待更新', active:'可用', cooldown:'等待限流恢复', quota_sync_error:'正在恢复同步', disabled:'管理员已暂停账户', unknown_balance:'余额待同步' };
function render(s) {
  lastStatus = s;
  $('sharedState').textContent=labels[s.status] || s.status;
  $('sharedSubscription').textContent=s.subscriptionActive && s.status!=='inactive_opus' ? `Opus 有效 · 到期 ${date(s.expiresAt)}` : '请联系管理员确认共享 Opus 订阅状态。';
  $('sharedQueue').textContent=`生成中 ${n(s.running)} / ${n(s.concurrencyLimit)} · 排队 ${n(s.queued)}`;
  $('sharedCooldown').textContent=s.cooldownUntil && new Date(s.cooldownUntil).getTime()>Date.now() ? `冷却至 ${date(s.cooldownUntil)}` : '当前可继续发送';
  $('sharedV5').textContent=s.v5Percent==null ? '待同步' : `${n(s.v5Percent)}%${s.v5IsNegative?'（已透支）':''}`;
  $('sharedRefill').textContent=s.refillSecondsPerPercent>0 ? `约 ${n(86400/s.refillSecondsPerPercent)} 个百分点 / 天` : '恢复节奏以官方同步状态为准';
  $('sharedFixed').textContent=`${n(s.anlasFixed)} 订阅`;
  $('sharedPurchased').textContent=purchasedAnlasVisible?`购买 Anlas：${n(s.anlasPurchased)}`:'';
  $('sharedUpdated').textContent=`官方余额更新：${date(s.officialCheckedAt)}。每 60 秒查询，生成结束后也刷新；队列变化通常在 2 秒内推送。`;
  const problems=[];if(s.quotaSyncError)problems.push('官方余额待重新同步');if(s.stale)problems.push(s.officialCheckedAt?'请刷新查看最新值':'共享 Opus 余额将在首次同步后显示');if(s.recentFailures)problems.push(`最近一小时有 ${n(s.recentFailures)} 次请求可重新发起`);
  $('sharedError').hidden=!problems.length;$('sharedError').textContent=problems.join(' · ');
  $('sharedConnection').textContent='状态已更新 · 接收于 '+new Date().toLocaleTimeString('zh-CN');
}
function connect() {
  if (!active || document.hidden || events) return;
  events=new EventSource('/api/member/shared-events');
  $('sharedConnection').textContent='正在连接共享状态…';
  events.addEventListener('shared-status',event=>{try{render(JSON.parse(event.data));}catch{$('sharedConnection').textContent='请刷新页面以获取最新状态。';}});
  events.addEventListener('auth-expired',()=>{stopSharedStatus();$('sharedConnection').textContent='请重新使用 Discord 授权登录以继续查看状态。';});
  events.onerror=()=>{$('sharedConnection').textContent='正在重新连接状态服务；当前显示最近一次数据。';};
  events.onopen=()=>{$('sharedConnection').textContent='状态连接已建立';};
}
export function startSharedStatus(){active=true;connect();}
export function setSharedPurchasedAnlasVisible(visible){purchasedAnlasVisible=visible!==false;$('sharedPurchased').hidden=!purchasedAnlasVisible;$('sharedPurchasedNote').hidden=!purchasedAnlasVisible;$('sharedPurchased').textContent=purchasedAnlasVisible&&lastStatus?`购买 Anlas：${n(lastStatus.anlasPurchased)}`:'';}
export function stopSharedStatus(){active=false;events?.close();events=null;$('sharedConnection').textContent='状态连接已暂停';}
document.addEventListener('visibilitychange',()=>{if(document.hidden){events?.close();events=null;}else connect();});
window.addEventListener('pagehide',()=>{events?.close();events=null;});
