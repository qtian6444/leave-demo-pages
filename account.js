"use strict";
// Supabase Auth and PostgREST, same data contract as supabase/migrations. Only the publishable key is accepted.
let config, session=null, uid=null, binding=null, onlineStatus=false, busyCheck=null, refreshTask=null, exiting=false;
const SESSION_KEY="leave-demo-auth-v1", SIGNOUT="leave-demo-signed-out", DISABLED="账号已停用，可查看已有记录。";
const loginStatus=message=>{$("loginStatus").textContent=message};
function accountWritable(){return !!(uid && binding?.enabled && onlineStatus && !exiting)}
function paintState(){
  const writable=accountWritable();
  $("formscroll").inert=!writable||submitLock;
  if(!writable && pick && $("dialog").open){pick=null;$("dialog").close()}
  $("accountStatus").textContent=!binding?"未绑定账号资料，仅可查看自己的历史记录。":!binding.enabled?DISABLED:!onlineStatus?"暂时无法验证账号，可查看已有记录。":"已登录";
  document.querySelectorAll('[data-act="new"],[data-act="newFromMenu"],[data-act="submit"]').forEach(b=>b.disabled=!writable||submitLock||pendingUploads>0);
  $("studentName").readOnly=$("college").readOnly=$("approverName").readOnly=!binding?.is_owner;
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
  sessionStorage.setItem(SESSION_KEY,JSON.stringify(session));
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
  if(!force && session.expires_at>Date.now()/1000+45)return session.access_token;
  if(!refreshTask)refreshTask=(async()=>{
    // Refresh tokens are tab-local; parallel data requests share this one refresh.
    try{const s=await request("/auth/v1/token?grant_type=refresh_token",{method:"POST",body:{refresh_token:session.refresh_token}});if(exiting)throw Error();remember(s);return session.access_token}
    catch(e){if([400,401,403].includes(e.status))endSession(false);throw e}
  })().finally(()=>{refreshTask=null});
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
  uid=user.id;db=await openDB(uid);profile=identityFor((await get("profile"))?.value);
  const cached=await get("draft");draft=Object.assign(fresh(),cached?.draft||{});files=cached?.files||[];
  await checkState();applyBinding();loadForm();$("loginPassword").value="";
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
  const token=session?.access_token;sessionStorage.removeItem(SESSION_KEY);
  if(notify && uid){try{localStorage.setItem(SIGNOUT,JSON.stringify([uid,Date.now()]))}catch{}}
  try{if(db&&draft&&$("formview").classList.contains("on"))await flushDraft();else await draftWrites.catch(()=>{})}catch{}
  if(token&&config&&notify){try{await request("/auth/v1/logout?scope=local",{method:"POST",token,allowed:"empty"})}catch{}}
  location.reload();
}
$("logoutButton").onclick=()=>endSession();
window.addEventListener("storage",e=>{if(e.key===SIGNOUT&&e.newValue){try{if(uid===JSON.parse(e.newValue)[0])endSession(false)}catch{}}});
window.addEventListener("pageshow",()=>{if(uid)checkState()});
window.addEventListener("focus",()=>{if(uid)checkState()});
window.addEventListener("online",()=>{if(uid)checkState()});
window.addEventListener("offline",()=>{onlineStatus=false;paintState()});
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&uid)checkState();else if(uid&&db&&$("formview").classList.contains("on"))flushDraft().catch(()=>{})});
setInterval(()=>{if(uid&&!document.hidden)checkState()},45000);
$("loginForm").addEventListener("submit",async e=>{
  e.preventDefault();if(!config||$("loginButton").disabled)return;$("loginButton").disabled=true;loginStatus("正在登录…");
  try{const s=await request("/auth/v1/token?grant_type=password",{method:"POST",body:{email:$("loginEmail").value.trim(),password:$("loginPassword").value}});remember(s);await activate()}
  catch(e){sessionStorage.removeItem(SESSION_KEY);session=null;loginStatus(e.status===400||e.status===401?"邮箱或密码不正确，或账号尚未完成验证。":"登录未完成，请检查网络与账号配置。")}
  finally{$("loginPassword").value="";$("loginButton").disabled=false}
});
(async()=>{
  try{
    const res=await fetch("./leave-config.json",{cache:"no-store"}),c=await res.json(),u=new URL(c.url);
    if(!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(c.url)||!/^sb_publishable_[A-Za-z0-9_-]+$/.test(c.publishableKey))throw Error();
    config={url:u.origin,publishableKey:c.publishableKey};
  }catch{loginStatus("登录服务尚未配置或暂不可用。未打开本机历史，也未创建记录。");return}
  let saved;try{saved=JSON.parse(sessionStorage.getItem(SESSION_KEY)||"null")}catch{}
  if(saved){try{session=saved;await activate();return}catch{session=null}}
  $("loginButton").disabled=false;loginStatus("请使用管理员创建的账号登录。");
})();
