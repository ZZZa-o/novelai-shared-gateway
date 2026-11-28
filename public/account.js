import { startSharedStatus, stopSharedStatus, setSharedPurchasedAnlasVisible } from '/shared-status.js?v=purchased-anlas-display-1';
const $ = id => document.getElementById(id);
const stateNames = { pending_opus:'Opus 接入待确认', inactive_opus:'订阅状态待更新', stale:'官方余额待刷新', unknown_balance:'官方余额待同步', ambiguous_opus:'等待选择共享上游', active:'额度已同步' };
const cacheBust = () => `?v=${Date.now()}-${Math.random().toString(36).slice(2)}`;
let accountRefreshTimer=null,accountRefreshInFlight=false;
function showMessage(text=''){const message=$('message');message.textContent=text;message.hidden=!text;}
function clearAccountView(){
  stopAccountAutoRefresh();
  stopSharedStatus();
  showMessage('');
  $('siteNav').hidden=true;
  $('login').hidden=false; $('account').hidden=true;
  $('welcome').textContent='我的额度'; $('group').textContent=''; $('status').textContent='';
  $('v5').textContent='—'; $('v5bar').value=0; $('recovery').textContent='';
  $('fixed').textContent='—'; $('purchased').textContent=''; $('purchasedHeld').textContent=''; $('purchasedCard').hidden=false; setSharedPurchasedAnlasVisible(true);
  $('jobs').replaceChildren(); $('apiBaseUrl').value=''; $('apiKey').value=''; $('keyPanel').hidden=true; $('showKey').textContent='查看'; $('showKey').setAttribute('aria-expanded','false');
}
async function api(path, body) {
  const isGet = body === undefined;
  const r = await fetch('/api/member/' + path + (isGet ? cacheBust() : ''), { method: isGet ? 'GET' : 'POST', credentials:'same-origin', cache:isGet ? 'no-store' : 'default', headers:isGet ? {} : {'Content-Type':'application/json'}, body:isGet ? undefined : JSON.stringify(body) });
  let data; try { data = await r.json(); } catch { data = {}; }
  if (!r.ok) { if (r.status === 401) { clearAccountView(); } throw new Error(data.message || data.error || '请稍后重新提交此操作。'); }
  return data;
}
const number = n => Number(n || 0).toLocaleString('zh-CN', {maximumFractionDigits:3});
async function load({startStream=true}={}) {
  const data = await api('me');
  let displaySettings={showPurchasedAnlas:true};
  try { displaySettings=await api('display-settings'); } catch {}
  const showPurchasedAnlas=displaySettings.showPurchasedAnlas!==false;
  $('purchasedCard').hidden=!showPurchasedAnlas; setSharedPurchasedAnlasVisible(showPurchasedAnlas);
  const q=data.quota; if(startStream)startSharedStatus();
  $('siteNav').hidden=false;
  $('login').hidden=true; $('account').hidden=false; $('welcome').textContent=data.username+' · 我的额度';
  $('group').textContent=q?.member ? `${q.groupName} · ${q.groupSize} 人 · 个人份额 ${number(q.share*100)}%` : '请联系管理员为你安排分组。';
  $('status').textContent=(stateNames[q?.status] || '等待分配额度') + (q?.autoAnlasFallback ? ' · V5 用尽后按公式扣减本站个人 Anlas 账本；上游另行结算公共 V5 或官方 Anlas，以官方对账为准。' : '');
  $('v5').textContent=`${number(q?.v5Available)} / ${number(q?.v5Capacity)}%`;
  $('v5bar').max=q?.v5Capacity || 1; $('v5bar').value=q?.v5Available || 0;
  const refill = q?.v5RefillLimited ? '恢复时间以共享状态中的官方同步信息为准' : q?.v5FullRefillSeconds === 0 ? '个人额度已达上限' : q?.v5RefillPerDay > 0 ? `当前每天约恢复 ${number(q.v5RefillPerDay)} 个百分点，约 ${number(q.v5FullRefillSeconds / 3600)} 小时补满（随成员使用变化）` : '官方数据同步后显示恢复速度';
  $('recovery').textContent=`预留 ${number(q?.v5Reserved)}% · ${refill}`;
  $('fixed').textContent=number(q?.anlasFixedAvailable);
  $('fixedHeld').textContent=`预留 ${number(q?.anlasFixedReserved)}`;
  $('purchased').textContent=showPurchasedAnlas?number(q?.anlasPurchasedAvailable):'';
  $('purchasedHeld').textContent=showPurchasedAnlas?`预留 ${number(q?.anlasPurchasedReserved)}`:'';
  $('jobs').replaceChildren();
  const status={done:'成功',failed:'失败',queued:'排队',running:'生成中'}, resource={v5:'V5 百分点',anlas:'Anlas',free:'免费'}, settlement={refunded:'已退款',settled:'已结算',reserved:'预留'};
  for (const j of data.jobs) { const row=document.createElement('tr'); for (const value of [new Date(j.createdAt).toLocaleString(),j.model,status[j.status]||j.status,j.charge ? `${settlement[j.charge.status]||j.charge.status} · ${number(j.charge.amount)} ${j.charge.billingMode==='anlas_fallback'?'Anlas（V5 用尽后按 Anlas 续用）':resource[j.charge.resource]||j.charge.resource}${j.charge.estimated?'（估算）':''}` : '—']) { const cell=document.createElement('td');cell.textContent=value;row.append(cell); } $('jobs').append(row); }
  if (!data.jobs.length) { const row=document.createElement('tr'),cell=document.createElement('td');cell.colSpan=4;cell.textContent='暂无调用记录';row.append(cell);$('jobs').append(row); }
}
function stopAccountAutoRefresh(){if(accountRefreshTimer!==null){clearInterval(accountRefreshTimer);accountRefreshTimer=null;}}
function startAccountAutoRefresh(){if(accountRefreshTimer!==null||document.hidden||$('account').hidden)return;accountRefreshTimer=setInterval(async()=>{if(document.hidden||$('account').hidden||accountRefreshInFlight)return;accountRefreshInFlight=true;try{await load({startStream:false});}catch(e){if(!$('account').hidden)showMessage(e.message);}finally{accountRefreshInFlight=false;}},30000);}
async function refreshAccountWhenVisible(){if(document.hidden||$('account').hidden||accountRefreshInFlight)return;accountRefreshInFlight=true;try{await load({startStream:false});}catch(e){if(!$('account').hidden)showMessage(e.message);}finally{accountRefreshInFlight=false;}}
function run(fn) { return async event => { event?.preventDefault(); showMessage('');try { await fn(); } catch(e) { showMessage(e.message); } }; }
$('discordLoginButton').onclick=()=>{location.assign('/api/member/discord/start'+cacheBust());};
async function initLoginMode(){
  const {discordAvailable}=await api('auth-mode');
  $('discordLogin').hidden=!discordAvailable;
  const result=new URLSearchParams(location.search).get('discord');
  const messages={success:'Discord 登录成功。',registered:'Discord 授权成功，普通成员账户已创建或确认。',denied:'你可以重新使用 Discord 授权登录。', 'not-allowed':'请切换到允许名单内的 Discord 账号后授权登录。',unlinked:'当前处于 OAuth 验证阶段，请稍后重试。','invalid-state':'请重新开始 Discord 授权登录。',failed:'请稍后重新发起 Discord 授权登录。'};
  if(result&&messages[result]){showMessage(messages[result]);history.replaceState({},'',location.pathname);}
}
$('logout').onclick=run(async()=>{await api('logout',{});clearAccountView();$('login').hidden=false;$('account').hidden=true;showMessage('已退出登录，可再次使用 Discord 授权登录。');});
$('showKey').onclick=run(async()=>{if(!$('keyPanel').hidden){$('keyPanel').hidden=true;$('apiBaseUrl').value='';$('apiKey').value='';$('showKey').textContent='查看';$('showKey').setAttribute('aria-expanded','false');return;}const data=await api('key');$('apiBaseUrl').value=data.baseUrl||'';$('apiKey').value=data.apiKey;$('keyPanel').hidden=false;$('showKey').textContent='收起';$('showKey').setAttribute('aria-expanded','true');});
$('copyUrl').onclick=run(async()=>{await navigator.clipboard.writeText($('apiBaseUrl').value);showMessage('URL 已复制。');});
$('copyKey').onclick=run(async()=>{await navigator.clipboard.writeText($('apiKey').value);showMessage('API Key 已复制。');});
async function boot(){
  try { await load(); startAccountAutoRefresh(); } catch { clearAccountView(); }
  try { await initLoginMode(); } catch(e) {$('discordLogin').hidden=true;showMessage(e.message);}
}
boot();
window.addEventListener('pageshow', event=>{ if(event.persisted){ clearAccountView(); boot(); } });
window.addEventListener('pagehide',()=>{ stopAccountAutoRefresh(); stopSharedStatus(); });
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopAccountAutoRefresh();else{startAccountAutoRefresh();void refreshAccountWhenVisible();}});
