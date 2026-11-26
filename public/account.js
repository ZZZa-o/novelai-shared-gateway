import { startSharedStatus, stopSharedStatus } from '/shared-status.js?v=admin-discord-2';
const $ = id => document.getElementById(id);
const stateNames = { pending_opus:'等待管理员接入有效 Opus', inactive_opus:'订阅暂不可用', stale:'官方余额等待刷新', unknown_balance:'官方余额未知', ambiguous_opus:'等待管理员选择上游', active:'额度已同步' };
const cacheBust = () => `?v=${Date.now()}-${Math.random().toString(36).slice(2)}`;
function clearAccountView(){
  stopSharedStatus();
  $('login').hidden=false; $('account').hidden=true;
  $('welcome').textContent='我的额度'; $('group').textContent=''; $('status').textContent='';
  $('v5').textContent='—'; $('v5bar').value=0; $('recovery').textContent='';
  $('fixed').textContent='—'; $('purchased').textContent='—'; $('fixedHeld').textContent=''; $('purchasedHeld').textContent='';
  $('jobs').replaceChildren(); $('apiBaseUrl').value=''; $('apiKey').value=''; $('keyPanel').hidden=true;
}
async function api(path, body) {
  const isGet = body === undefined;
  const r = await fetch('/api/member/' + path + (isGet ? cacheBust() : ''), { method: isGet ? 'GET' : 'POST', credentials:'same-origin', cache:isGet ? 'no-store' : 'default', headers:isGet ? {} : {'Content-Type':'application/json'}, body:isGet ? undefined : JSON.stringify(body) });
  let data; try { data = await r.json(); } catch { data = {}; }
  if (!r.ok) { if (r.status === 401) { clearAccountView(); } throw new Error(data.message || data.error || '请求失败'); }
  return data;
}
const number = n => Number(n || 0).toLocaleString('zh-CN', {maximumFractionDigits:3});
async function load() {
  const data = await api('me'), q=data.quota; startSharedStatus();
  $('login').hidden=true; $('account').hidden=false; $('welcome').textContent=data.username+' · 我的额度';
  $('group').textContent=q?.member ? `${q.groupName} · ${q.groupSize} 人 · 个人份额 ${number(q.share*100)}%` : '尚未分配到组，请联系管理员';
  $('status').textContent=(stateNames[q?.status] || '等待分配额度') + (q?.autoAnlasFallback ? ' · V5 不足时自动按 Anlas 转扣（本站记账；上游可能消耗公共 V5）' : '');
  $('v5').textContent=`${number(q?.v5Available)} / ${number(q?.v5Capacity)}%`;
  $('v5bar').max=q?.v5Capacity || 1; $('v5bar').value=q?.v5Available || 0;
  const refill = q?.v5RefillLimited ? '恢复时间暂无法可靠估算，请留意共享上游状态' : q?.v5FullRefillSeconds === 0 ? '个人已满额；满额期间不累计额外恢复' : q?.v5RefillPerDay > 0 ? `当前每天约恢复 ${number(q.v5RefillPerDay)} 个百分点，约 ${number(q.v5FullRefillSeconds / 3600)} 小时补满（随成员使用变化）` : '恢复速度等待官方数据';
  $('recovery').textContent=`预留 ${number(q?.v5Reserved)}% · ${refill}`;
  $('fixed').textContent=number(q?.anlasFixedAvailable); $('purchased').textContent=number(q?.anlasPurchasedAvailable);
  $('fixedHeld').textContent=`预留 ${number(q?.anlasFixedReserved)}`; $('purchasedHeld').textContent=`预留 ${number(q?.anlasPurchasedReserved)}`;
  $('jobs').replaceChildren();
  const status={done:'成功',failed:'失败',queued:'排队',running:'生成中'}, resource={v5:'V5 百分点',anlas:'Anlas',free:'免费'}, settlement={refunded:'已退款',settled:'已结算',reserved:'预留'};
  for (const j of data.jobs) { const row=document.createElement('tr'); for (const value of [new Date(j.createdAt).toLocaleString(),j.model,status[j.status]||j.status,j.charge ? `${settlement[j.charge.status]||j.charge.status} · ${number(j.charge.amount)} ${j.charge.billingMode==='anlas_fallback'?'Anlas（V5 不足转扣）':resource[j.charge.resource]||j.charge.resource}${j.charge.estimated?'（估算）':''}` : '—']) { const cell=document.createElement('td');cell.textContent=value;row.append(cell); } $('jobs').append(row); }
  if (!data.jobs.length) { const row=document.createElement('tr'),cell=document.createElement('td');cell.colSpan=4;cell.textContent='暂无调用记录';row.append(cell);$('jobs').append(row); }
}
function run(fn) { return async event => { event?.preventDefault(); $('message').textContent='';try { await fn(); } catch(e) { $('message').textContent=e.message; } }; }
$('discordLoginButton').onclick=()=>{location.assign('/api/member/discord/start'+cacheBust());};
$('discordRegisterButton').onclick=()=>{location.assign('/api/member/discord/start?intent=register&v='+Date.now());};
async function initLoginMode(){
  const {mode,discordAvailable}=await api('auth-mode');
  $('discordLogin').hidden=!discordAvailable;
  $('discordRegisterButton').hidden=mode!=='discord';
  if(mode==='discord'){$('loginModeNotice').textContent='Discord OAuth 已验证并启用，成员仅可通过已绑定的允许名单账号登录。';$('loginModeNotice').hidden=false;}
  else if(mode==='discord-testing'){$('loginModeNotice').textContent='Discord OAuth 正在试运行；成员密码登录已关闭。请使用已绑定且在允许名单中的 Discord 账号。';$('loginModeNotice').hidden=false;}
  else {$('discordRegisterButton').hidden=true;$('loginModeNotice').textContent='成员密码登录已关闭；Discord OAuth 尚未配置完成，当前暂时无法登录。';$('loginModeNotice').hidden=false;}
  const result=new URLSearchParams(location.search).get('discord');
  const messages={success:'Discord 登录成功。',registered:'普通成员注册成功。',denied:'已取消 Discord 授权。', 'not-allowed':'此 Discord 账号不在允许名单中。',unlinked:'此 Discord 账号尚未绑定成员账户，请联系管理员。','invalid-state':'授权状态已失效，请重新登录。',failed:'Discord 授权未完成，请稍后重试。'};
  if(result&&messages[result]){$('message').textContent=messages[result];history.replaceState({},'',location.pathname);}
}
$('refresh').onclick=run(load);
$('logout').onclick=run(async()=>{await api('logout',{});clearAccountView();$('message').textContent='已退出登录，可再次使用 Discord 授权登录。';});
$('showKey').onclick=run(async()=>{const data=await api('key');$('apiBaseUrl').value=data.baseUrl || '';$('apiKey').value=data.apiKey;$('keyPanel').hidden=false;});
$('hideKey').onclick=()=>{$('keyPanel').hidden=true;$('apiKey').value='';};
$('copyKey').onclick=run(async()=>{await navigator.clipboard.writeText($('apiKey').value);$('message').textContent='已复制自己的 API Key';});
async function boot(){
  try { await load(); } catch { clearAccountView(); }
  try { await initLoginMode(); } catch(e) {$('discordLogin').hidden=true;$('loginModeNotice').textContent=e.message+'；密码登录已关闭。';$('loginModeNotice').hidden=false;}
}
boot();
window.addEventListener('pageshow', event=>{ if(event.persisted){ clearAccountView(); boot(); } });
window.addEventListener('pagehide',()=>{ stopSharedStatus(); });
