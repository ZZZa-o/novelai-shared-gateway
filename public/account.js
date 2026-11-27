import { startSharedStatus, stopSharedStatus } from '/shared-status.js?v=admin-discord-3';
const $ = id => document.getElementById(id);
const stateNames = { pending_opus:'Opus 接入待确认', inactive_opus:'订阅状态待更新', stale:'官方余额待刷新', unknown_balance:'官方余额待同步', ambiguous_opus:'等待选择共享上游', active:'额度已同步' };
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
  if (!r.ok) { if (r.status === 401) { clearAccountView(); } throw new Error(data.message || data.error || '请稍后重新提交此操作。'); }
  return data;
}
const number = n => Number(n || 0).toLocaleString('zh-CN', {maximumFractionDigits:3});
async function load() {
  const data = await api('me'), q=data.quota; startSharedStatus();
  $('login').hidden=true; $('account').hidden=false; $('welcome').textContent=data.username+' · 我的额度';
  $('group').textContent=q?.member ? `${q.groupName} · ${q.groupSize} 人 · 个人份额 ${number(q.share*100)}%` : '请联系管理员为你安排分组。';
  $('status').textContent=(stateNames[q?.status] || '等待分配额度') + (q?.autoAnlasFallback ? ' · V5 用尽后按公式扣减本站个人 Anlas 账本；上游另行结算公共 V5 或官方 Anlas，以官方对账为准。' : '');
  $('v5').textContent=`${number(q?.v5Available)} / ${number(q?.v5Capacity)}%`;
  $('v5bar').max=q?.v5Capacity || 1; $('v5bar').value=q?.v5Available || 0;
  const refill = q?.v5RefillLimited ? '恢复时间以共享状态中的官方同步信息为准' : q?.v5FullRefillSeconds === 0 ? '个人额度已达上限；释放空间后将继续参与恢复分配' : q?.v5RefillPerDay > 0 ? `当前每天约恢复 ${number(q.v5RefillPerDay)} 个百分点，约 ${number(q.v5FullRefillSeconds / 3600)} 小时补满（随成员使用变化）` : '官方数据同步后显示恢复速度';
  $('recovery').textContent=`预留 ${number(q?.v5Reserved)}% · ${refill}`;
  $('fixed').textContent=number(q?.anlasFixedAvailable); $('purchased').textContent=number(q?.anlasPurchasedAvailable);
  $('fixedHeld').textContent=`预留 ${number(q?.anlasFixedReserved)}`; $('purchasedHeld').textContent=`预留 ${number(q?.anlasPurchasedReserved)}`;
  $('jobs').replaceChildren();
  const status={done:'成功',failed:'失败',queued:'排队',running:'生成中'}, resource={v5:'V5 百分点',anlas:'Anlas',free:'免费'}, settlement={refunded:'已退款',settled:'已结算',reserved:'预留'};
  for (const j of data.jobs) { const row=document.createElement('tr'); for (const value of [new Date(j.createdAt).toLocaleString(),j.model,status[j.status]||j.status,j.charge ? `${settlement[j.charge.status]||j.charge.status} · ${number(j.charge.amount)} ${j.charge.billingMode==='anlas_fallback'?'Anlas（V5 用尽后按 Anlas 续用）':resource[j.charge.resource]||j.charge.resource}${j.charge.estimated?'（估算）':''}` : '—']) { const cell=document.createElement('td');cell.textContent=value;row.append(cell); } $('jobs').append(row); }
  if (!data.jobs.length) { const row=document.createElement('tr'),cell=document.createElement('td');cell.colSpan=4;cell.textContent='暂无调用记录';row.append(cell);$('jobs').append(row); }
}
function run(fn) { return async event => { event?.preventDefault(); $('message').textContent='';try { await fn(); } catch(e) { $('message').textContent=e.message; } }; }
$('discordLoginButton').onclick=()=>{location.assign('/api/member/discord/start'+cacheBust());};
async function initLoginMode(){
  const {mode,discordAvailable}=await api('auth-mode');
  $('discordLogin').hidden=!discordAvailable;
  if(mode==='discord'){$('loginModeNotice').textContent='Discord 授权已开放。已登记成员可直接登录；允许名单内的普通账号首次授权后自动开通零余额、未分组账户。管理员授权后进入独立后台。';$('loginModeNotice').hidden=false;}
  else if(mode==='discord-testing'){$('loginModeNotice').textContent='Discord 授权正在试运行。现有绑定成员可登录验证；管理员开放首登后，允许名单中的普通账号首次授权即可开通账户。';$('loginModeNotice').hidden=false;}
  else {$('loginModeNotice').textContent='请联系管理员完成 Discord OAuth 配置，随后即可使用授权登录。';$('loginModeNotice').hidden=false;}
  const result=new URLSearchParams(location.search).get('discord');
  const messages={success:'Discord 登录成功。',registered:'Discord 授权成功，普通成员账户已创建或确认。',denied:'你可以重新使用 Discord 授权登录。', 'not-allowed':'请切换到允许名单内的 Discord 账号后授权登录。',unlinked:'当前处于 OAuth 验证阶段。管理员开放首登后，允许名单内的普通账号首次授权即可开通账户。','invalid-state':'请重新开始 Discord 授权登录。',failed:'请稍后重新发起 Discord 授权登录。'};
  if(result&&messages[result]){$('message').textContent=messages[result];history.replaceState({},'',location.pathname);}
}
$('refresh').onclick=run(load);
$('logout').onclick=run(async()=>{await api('logout',{});clearAccountView();$('message').textContent='已退出登录，可再次使用 Discord 授权登录。';});
$('showKey').onclick=run(async()=>{const data=await api('key');$('apiBaseUrl').value=data.baseUrl || '';$('apiKey').value=data.apiKey;$('keyPanel').hidden=false;});
$('hideKey').onclick=()=>{$('keyPanel').hidden=true;$('apiKey').value='';};
$('copyKey').onclick=run(async()=>{await navigator.clipboard.writeText($('apiKey').value);$('message').textContent='API Key 已复制。';});
async function boot(){
  try { await load(); } catch { clearAccountView(); }
  try { await initLoginMode(); } catch(e) {$('discordLogin').hidden=true;$('loginModeNotice').textContent=e.message+'。请刷新页面后重新使用 Discord 授权登录。';$('loginModeNotice').hidden=false;}
}
boot();
window.addEventListener('pageshow', event=>{ if(event.persisted){ clearAccountView(); boot(); } });
window.addEventListener('pagehide',()=>{ stopSharedStatus(); });
