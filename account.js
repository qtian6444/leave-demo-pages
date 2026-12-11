"use strict";
// Supabase Auth and PostgREST, same data contract as supabase/migrations. Only the publishable key is accepted.
let config, session=null, uid=null, binding=null, onlineStatus=false, busyCheck=null, refreshTask=null, exiting=false;
const SESSION_KEY="leave-demo-auth-v1", SIGNOUT="leave-demo-signed-out", DISABLED="账号已停用，可查看已有记录。";
const DEVICE_KEY="leave-demo-remembered-v1",MAX_DEVICE_AGE=7*24*60*60*1000;
let deviceId=null,expiryTimer=null;
function deviceEntry(){try{return JSON.parse(localStorage.getItem(DEVICE_KEY)||"null")}catch{return null}}
function linked(){const d=deviceEntry();return d?.id===deviceId&&d.until>Date.now()?d:null}
function watchExpiry(until){clearTimeout(expiryTimer);expiryTimer=setTimeout(()=>{if(deviceId&&!linked())endSession(false)},Math.max(1,until-Date.now()))}
function withDeviceLock(fn){return navigator.locks.request(DEVICE_KEY,fn)}
function dropDevice(id){try{if(id&&deviceEntry()?.id===id)localStorage.removeItem(DEVICE_KEY)}catch{}}
async function forgetDevice(id){if(!id)return;try{await withDeviceLock(()=>dropDevice(id))}catch{dropDevice(id)}}
const loginStatus=message=>{$("loginStatus").textContent=message};
function accountWritable(){return !!(uid && binding?.enabled && onlineStatus && !exiting)}
function paintState(){
  const writable=accountWritable();
  $("formscroll").inert=!writable||submitLock;
  if(!writable && pick && $("dialog").open){pick=null;$("dialog").close()}
  $("accountStatus").textContent=!binding?"未绑定账号资料，仅可查看自己的历史记录。":!binding.enabled?DISABLED:!onlineStatus?"暂时无法验证账号，可查看已有记录。":"已登录";
  const notice=$("listAccountNote");notice.hidden=!!(binding?.enabled&&onlineStatus);notice.textContent=notice.hidden?"":$("accountStatus").textContent;
  for(const [id,value] of [["profile-student",binding?.student_name],["profile-college",binding?.college],["profile-counselor",binding?.counselor_name]])$(id).textContent=value||"未绑定";
  document.querySelectorAll('[data-act="new"],[data-act="newFromMenu"],[data-act="submit"]').forEach(b=>b.disabled=!writable||submitLock||pendingUploads>0);
  $("studentName").readOnly=$("college").readOnly=$("approverName").readOnly=!binding?.is_owner;
  const bound=binding&&!binding.is_owner?binding:null;
  const hidden={name:!!bound?.student_name?.trim(),college:!!bound?.college?.trim(),counselor:!!bound?.counselor_name?.trim(),"counselor-avatar":["male","female"].includes(bound?.counselor_avatar)};
  for(const row of $("formview").querySelectorAll("[data-bound-field]"))row.hidden=hidden[row.dataset.boundField]===true;
}
function applyBinding(){
  if(binding && !binding.is_owner){
    const fields={name:binding.student_name||"",college:binding.college||"",approverName:binding.counselor_name||""};
    if(binding.student_avatar)fields.studentAvatar=binding.student_avatar;if(binding.counselor_avatar)fields.approverAvatar=binding.counselor_avatar;Object.assign(profile,fields);if(draft)Object.assign(draft,fields);
  }
}
function remember(s){
  if(!s?.access_token||!s.refresh_token)throw Error("无有效会话");
  session={access_token:s.access_token,refresh_token:s.refresh_token,expires_at:Number(s.expires_at)||Math.floor(Date.now()/1000)+Number(s.expires_in||0)};
  if(deviceId){
    const d=linked();if(!d||exiting)throw Error("已退出");
    d.session=session;localStorage.setItem(DEVICE_KEY,JSON.stringify(d));
    sessionStorage.setItem(SESSION_KEY,JSON.stringify({deviceId}));
  }else sessionStorage.setItem(SESSION_KEY,JSON.stringify(session));
}
class RequestFailure extends Error{constructor(status,code){super("服务请求未完成");this.status=status;this.code=code}}
async function request(path,{method="GET",body,token,allowed,headers={}}={}){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
  try{
    const res=await fetch(config.url+path,{method,cache:"no-store",credentials:"omit",referrerPolicy:"no-referrer",signal:controller.signal,headers:{apikey:config.publishableKey,...(token?{Authorization:"Bearer "+token}:{}),...(body?{"Content-Type":"application/json"}:{}),...headers},...(body?{body:JSON.stringify(body)}:{})});
    if(!res.ok){let code="";try{code=(await res.json()).code||""}catch{}throw new RequestFailure(res.status,code)}
    if(allowed==="empty")return;return await res.json();
  }finally{clearTimeout(timer)}
}
async function getToken(force=false){
  if(!session||exiting)throw Error("未登录");
  const original=session.access_token;
  if(deviceId){const live=linked();if(!live){void endSession(false);throw Error("已退出")}session=live.session}
  if((!force||original!==session.access_token)&&session.expires_at>Date.now()/1000+45)return session.access_token;
  if(!refreshTask){
    const refresh=async()=>{
      if(deviceId){const live=linked();if(!live||exiting)throw Error("已退出");session=live.session;if(session.access_token!==original&&session.expires_at>Date.now()/1000+45)return session.access_token}
      try{const s=await request("/auth/v1/token?grant_type=refresh_token",{method:"POST",body:{refresh_token:session.refresh_token}});if(exiting)throw Error();remember(s);return session.access_token}
      catch(e){if([400,401,403].includes(e.status))void endSession(false);throw e}
    };
    refreshTask=(deviceId?withDeviceLock(refresh):refresh()).finally(()=>{refreshTask=null});
  }
  return refreshTask;
}
async function api(path,opts={}){
  const old=await getToken();
  try{return await request(path,{...opts,token:old})}
  catch(e){if(e.status!==401)throw e;const token=await getToken(old===session?.access_token);try{return await request(path,{...opts,token})}catch(e2){if(e2.status===401)endSession(false);throw e2}}
}
async function checkState(){
  if(!uid||exiting)return false;
  if(!busyCheck)busyCheck=(async()=>{
    try{const rows=await api("/rest/v1/leave_profiles?select=user_id,enabled,is_owner,student_name,college,counselor_name,student_avatar,counselor_avatar&user_id=eq."+uid);
      binding=rows.find(row=>row.user_id===uid)||null;onlineStatus=true;applyBinding();
      if(binding&&!binding.is_owner&&draft){$("studentName").value=draft.name;$("college").value=draft.college;$("approverName").value=draft.approverName}
    }catch{onlineStatus=false}finally{paintState()}return accountWritable();
  })().finally(()=>{busyCheck=null});
  return busyCheck;
}
async function accountCanWrite(){const ok=await checkState();if(!ok)toast($("accountStatus").textContent);return ok}
function asRecord(row,attached=[]){
  if(row.user_id!==uid||!/^\d+$/.test(String(row.id))||!row.snapshot||typeof row.snapshot!=="object")throw Error("记录格式不正确");
  const date=new Date(row.created_at),fmt=n=>String(n).padStart(2,"0"),time=date.getFullYear()+"-"+fmt(date.getMonth()+1)+"-"+fmt(date.getDate())+" "+fmt(date.getHours())+":"+fmt(date.getMinutes())+":"+fmt(date.getSeconds());
  return {...row.snapshot,key:"record-"+row.id,id:row.id,requestId:row.request_id,files:attached,createdAt:time,approvedAt:time};
}
async function syncRecords(){
  // Cursor pagination does not depend on the project's maximum row setting.
  let last="0";for(;;){
    const rows=await api("/rest/v1/leave_records?select=id,user_id,request_id,created_at,snapshot&user_id=eq."+uid+"&id=gt."+last+"&order=id.asc&limit=100");
    if(!rows.length)break;
    for(const row of rows){
      const key="record-"+row.id,old=await get(key),pending=await get("pending");
      const attached=old?.requestId===row.request_id?old.files:pending?.requestId===row.request_id?pending.files:[];
      await write([asRecord(row,attached||[])]);
    }
    const next=String(rows[rows.length-1].id);if(next===last)throw Error("记录分页无变化");last=next;
  }
}
async function activate(){
  const user=await api("/auth/v1/user");if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(user?.id))throw Error("账号无效");
  $("profile-email").textContent=typeof user.email==="string"?user.email:"未提供";uid=user.id;db=await openDB(uid);profile=identityFor((await get("profile"))?.value);
  const cached=await get("draft");draft=Object.assign(fresh(),cached?.draft||{});files=cached?.files||[];
  await checkState();if(exiting||(deviceId&&(!linked()||!onlineStatus)))throw Error("无法验证设备会话");applyBinding();loadForm();$("loginPassword").value="";
  $("loginPanel").hidden=true;$("app").hidden=false;display("list");
  try{await syncRecords();await drawList()}catch{toast("暂未同步服务器记录；当前仅显示此账号已缓存的历史。")}
}
async function accountSubmit(){
  if(submitLock||pendingUploads||!uid)return;
  submitLock=true;paintState();
  let attempted=false, confirmed=false, pending=null, retried=false;
  try{
    if(!await accountCanWrite())return;
    take();applyBinding();
    pending=await get("pending");retried=!!pending?.requestId;
    if(retried&&!confirm("上次提交的结果尚未确认。是否使用上次提交的原始资料和图片重试？本次表单更改将保留在草稿中。"))return;
    if(!pending?.requestId){
      const error=validation();if(error){toast(error);return}
      await flushDraft();
      pending={key:"pending",requestId:crypto.randomUUID(),snapshot:{...draft,...identityFor(draft)},files:files.slice()};
      await write([pending]);
    }
    attempted=true;
    const result=await api("/rest/v1/rpc/create_leave_record",{method:"POST",body:{p_request_id:pending.requestId,p_snapshot:pending.snapshot}});
    const row=Array.isArray(result)?(result.length===1?result[0]:null):result;
    confirmed=true;
    const r=asRecord(row,pending.files),identity=identityFor(r);
    clearTimeout(draftTimer);draftTimer=null;await draftWrites.catch(()=>{});
    await write([r,{key:"pending"},{key:"profile",value:identity},{key:"draft",draft:retried?{...draft}:fresh(identity),files:retried?files.slice():[]}]);
    profile=identity;if(!retried){draft=fresh();files=[];}active=r;loadForm();display("detailview");toast("请假"+r.id+"已保存");
  }catch(e){
    if(e.code==="42501"||e.status===403){
      // Look up a previously accepted retry even if the account has since been disabled.
      try{if(pending?.requestId){const rows=await api("/rest/v1/leave_records?select=id,user_id,request_id,created_at,snapshot&user_id=eq."+uid+"&request_id=eq."+pending.requestId);if(rows.length)await write([asRecord(rows[0],pending.files),{key:"pending"}]);else await write([{key:"pending"}]);}}catch{ /* unknown outcome: retain original envelope for explicit retry */ }
      await checkState();toast(binding?.enabled===false?DISABLED:"账号无权创建记录，草稿已保留。")}
    else if(!confirmed && e.status===400){await write([{key:"pending"}]);toast("服务器未接受此次资料，请检查并修改草稿。")}
    else toast(confirmed?"服务器已保存，本机保存失败；请保留本页并重试。":attempted?"暂未确认提交结果，原提交和图片已保留，再次提交将核对同一笔。":"未提交，草稿仍保留在本机。");
  }finally{submitLock=false;paintState()}
}
async function endSession(notify=true){
  if(exiting)return;exiting=true;
  // Hide previous user's DOM before awaiting disk/network; a fresh document clears all in-flight callbacks.
  $("app").hidden=true;$("dialog").close();$("loginPanel").hidden=false;$("loginButton").disabled=true;loginStatus("正在退出…");
  const token=session?.access_token;sessionStorage.removeItem(SESSION_KEY);clearTimeout(expiryTimer);if(deviceId){const old=deviceId;await forgetDevice(old);deviceId=null}
  if(notify && uid){try{localStorage.setItem(SIGNOUT,JSON.stringify([uid,Date.now()]))}catch{}}
  try{if(db&&draft&&$("formview").classList.contains("on"))await flushDraft();else await draftWrites.catch(()=>{})}catch{}
  if(token&&config&&notify){try{await request("/auth/v1/logout?scope=local",{method:"POST",token,allowed:"empty"})}catch{}}
  location.reload();
}
$("logoutButton").onclick=()=>endSession();
window.addEventListener("storage",e=>{if(e.key===DEVICE_KEY&&deviceId&&!linked()){void endSession(false);return}if(e.key===SIGNOUT&&e.newValue){try{if(uid===JSON.parse(e.newValue)[0])endSession(false)}catch{}}});
window.addEventListener("pageshow",()=>{if(uid)checkState()});
window.addEventListener("focus",()=>{if(uid)checkState()});
window.addEventListener("online",()=>{if(uid)checkState()});
window.addEventListener("offline",()=>{onlineStatus=false;paintState()});
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&uid)checkState();else if(uid&&db&&$("formview").classList.contains("on"))flushDraft().catch(()=>{})});
setInterval(()=>{if(uid&&!document.hidden)checkState()},45000);
$("loginForm").addEventListener("submit",async e=>{
  e.preventDefault();if(!config||$("loginButton").disabled)return;$("loginButton").disabled=true;loginStatus("正在登录…");const priorDevice=deviceEntry()?.id;
  try{const s=await request("/auth/v1/token?grant_type=password",{method:"POST",body:{email:$("loginEmail").value.trim(),password:$("loginPassword").value}});if($("rememberDevice").checked&&navigator.locks){
    try{await withDeviceLock(()=>{deviceId=crypto.randomUUID();const until=Date.now()+MAX_DEVICE_AGE;localStorage.setItem(DEVICE_KEY,JSON.stringify({id:deviceId,until}));remember(s);watchExpiry(until)})}catch{await forgetDevice(deviceId);deviceId=null;remember(s);$("rememberDevice").checked=false;toast("浏览器未允许记住设备，本次仍可使用。")}
  }else{await forgetDevice(priorDevice);deviceId=null;remember(s)}await activate()}
  catch(e){if(deviceId){const old=deviceId;await forgetDevice(old)}deviceId=null;clearTimeout(expiryTimer);sessionStorage.removeItem(SESSION_KEY);session=null;uid=null;binding=null;loginStatus(e.status===400||e.status===401?"邮箱或密码不正确，或账号尚未完成验证。":"登录未完成，请检查网络与账号配置。")}
  finally{$("loginPassword").value="";$("loginButton").disabled=false}
});
(async()=>{
  try{
    const res=await fetch("./leave-config.json",{cache:"no-store"}),c=await res.json(),u=new URL(c.url);
    if(!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(c.url)||!/^sb_publishable_[A-Za-z0-9_-]+$/.test(c.publishableKey))throw Error();
    config={url:u.origin,publishableKey:c.publishableKey};
  }catch{loginStatus("登录服务尚未配置或暂不可用。未打开本机历史，也未创建记录。");return}
  if(!navigator.locks){$("rememberDevice").disabled=true;$("rememberHint").textContent="当前浏览器不支持记住设备。"}
  let saved;try{saved=JSON.parse(sessionStorage.getItem(SESSION_KEY)||"null")}catch{}
  if(!saved?.access_token&&navigator.locks){
    const d=deviceEntry();if(d?.id&&d.session?.access_token&&d.session?.refresh_token&&d.until>Date.now()&&(!saved?.deviceId||saved.deviceId===d.id)){
      deviceId=d.id;saved=d.session;sessionStorage.setItem(SESSION_KEY,JSON.stringify({deviceId}));watchExpiry(d.until);
    }else{if(d?.id&&d.until<=Date.now())await forgetDevice(d.id);saved=null;}
  }
  if(saved?.access_token){try{session=saved;await activate();return}catch(e){
    if(deviceId&&[400,401,403].includes(e.status)){const old=deviceId;await forgetDevice(old)}
    if(exiting)return;deviceId=null;clearTimeout(expiryTimer);session=null;uid=null;binding=null;sessionStorage.removeItem(SESSION_KEY);
  }}
  $("loginButton").disabled=false;loginStatus("请使用管理员创建的账号登录。");
})();
