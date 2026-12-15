"use strict";
// Supabase Auth and PostgREST, same data contract as supabase/migrations. Only the publishable key is accepted.
let config, session=null, uid=null, binding=null, onlineStatus=false, busyCheck=null, refreshTask=null, exiting=false;
const SESSION_KEY="leave-demo-auth-v1", SIGNOUT="leave-demo-signed-out", DISABLED="账号已停用，可查看已有记录。";
const DEVICE_KEY="leave-demo-remembered-v1",MAX_DEVICE_AGE=7*24*60*60*1000;
let deviceId=null,expiryTimer=null,deviceStorageOK=false,deviceLockDb,rememberLockMode="",inPasswordLogin=false;
function tabSession(value){try{if(value===null)sessionStorage.removeItem(SESSION_KEY);else sessionStorage.setItem(SESSION_KEY,JSON.stringify(value));return true}catch{return false}}
function waitForRead(work,ms,code){
  let timer;
  const expired=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(Error(code),{code})),ms)});
  return Promise.race([work,expired]).finally(()=>clearTimeout(timer));
}
function lockDatabase(){
  if(!deviceLockDb)deviceLockDb=new Promise((resolve,reject)=>{
    const req=indexedDB.open("leave-demo-device-mutex-v1",1);
    let stopped=false;const finishError=()=>{stopped=true;clearTimeout(timer);reject(Error("设备存储暂不可用"))};
    const timer=setTimeout(finishError,2500);
    req.onupgradeneeded=()=>req.result.createObjectStore("mutex");
    req.onerror=req.onblocked=finishError;
    req.onsuccess=()=>{const db=req.result;clearTimeout(timer);if(stopped){db.close();return}db.onversionchange=()=>{db.close();deviceLockDb=null};resolve(db)};
  });
  return deviceLockDb;
}
// IndexedDB readwrite transactions atomically arbitrate a short cross-tab lease in
// browsers without Web Locks. No account information is written to this database.
async function changeLease(owner,release=false){
  const db=await lockDatabase();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction("mutex","readwrite"),st=tx.objectStore("mutex"),q=st.get(DEVICE_KEY);
    let until=0;
    q.onsuccess=()=>{const now=Date.now(),lease=q.result;
      if(release){if(lease?.owner===owner)st.delete(DEVICE_KEY)}
      else if(!lease||lease.until<=now){until=now+30000;st.put({owner,until},DEVICE_KEY)}
    };
    const timer=setTimeout(()=>{try{tx.abort()}catch{}reject(Error("设备存储超时"))},3500);
    tx.oncomplete=()=>{clearTimeout(timer);resolve(until)};
    tx.onerror=tx.onabort=()=>{clearTimeout(timer);reject(tx.error||Error("设备存储不可用"))};
  });
}
async function withDeviceLock(fn){
  if(rememberLockMode==="web"){
    const ctl=new AbortController();
    let timer;
    const queued=new Promise((_,reject)=>{
      timer=setTimeout(()=>{ctl.abort();reject(Error("设备正被其他页面使用"))},5000);
    });
    try{
      const request=navigator.locks.request(DEVICE_KEY,{signal:ctl.signal},()=>{
        clearTimeout(timer);
        if(ctl.signal.aborted)throw Error("设备锁已取消");
        return fn(()=>true);
      });
      return await Promise.race([request,queued]);
    }finally{clearTimeout(timer)}
  }
  const owner=leaveRequestUUID(),deadline=Date.now()+5000;
  while(Date.now()<deadline){
    const until=await changeLease(owner);
    if(until){try{return await fn(()=>Date.now()<until)}finally{await changeLease(owner,true).catch(()=>{})}}
    await new Promise(r=>setTimeout(r,100+Math.random()*90));
  }
  throw Error("设备正被其他页面使用");
}
async function probeDevice(){
  const k=DEVICE_KEY+"-probe-"+Math.random().toString(36).slice(2);
  try{localStorage.setItem(k,k);if(localStorage.getItem(k)!==k)return false} catch{return false}
  finally{try{localStorage.removeItem(k)}catch{}}
  if(typeof navigator.locks?.request==="function"){
    try{await waitForRead(navigator.locks.request(DEVICE_KEY,{ifAvailable:true},()=>{}),2000,"LOCK_PROBE");rememberLockMode="web";return true}catch(e){if(e.code==="LOCK_PROBE")return false}
  }
  try{await lockDatabase();rememberLockMode="idb";return true}catch{return false}
}
function deviceEntry(){try{return JSON.parse(localStorage.getItem(DEVICE_KEY)||"null")}catch{return null}}
function linked(){const d=deviceEntry();return d?.id===deviceId&&d.until>Date.now()?d:null}
function watchExpiry(until){clearTimeout(expiryTimer);expiryTimer=setTimeout(()=>{if(deviceId&&!linked())endSession(false)},Math.max(1,until-Date.now()))}
function dropDevice(id){try{if(id&&deviceEntry()?.id===id)localStorage.removeItem(DEVICE_KEY)}catch{}}
async function forgetDevice(id){if(!id)return;try{await withDeviceLock(()=>dropDevice(id))}catch{dropDevice(id)}}
const loginStatus=message=>{$("loginStatus").textContent=message};
const LOCAL_STORE_NOTE="当前页面无法打开账号的本地存储。已有草稿不会被清除，请关闭其他工作台页面后重试。";
function accountWritable(){return !!(uid && binding?.enabled && onlineStatus && !exiting)}
function paintState(){
  const writable=accountWritable();
  $("formscroll").inert=!writable||submitLock;
  if(!writable && pick && $("dialog").open){pick=null;$("dialog").close()}
  $("accountStatus").textContent=!onlineStatus?"暂时无法验证账号，可查看已有记录。":!binding?"未绑定账号资料，仅可查看自己的历史记录。":!binding.enabled?DISABLED:"已登录";
  const notice=$("listAccountNote");notice.hidden=!!(binding?.enabled&&onlineStatus);notice.textContent=notice.hidden?"":$("accountStatus").textContent;
  for(const [id,value] of [["profile-student",binding?.student_name],["profile-college",binding?.college],["profile-counselor",binding?.counselor_name]])$(id).textContent=value||"未绑定";
  document.querySelectorAll('[data-act="new"],[data-act="newFromMenu"]').forEach(b=>b.disabled=!writable||submitLock||pendingUploads>0);
  const submitButton=document.querySelector('[data-act="submit"]');
  if(submitButton){
    const canRetry=!!(uid && binding?.enabled && !exiting && !onlineStatus);
    submitButton.disabled=(!writable&&!canRetry)||submitLock||pendingUploads>0;
    submitButton.textContent=canRetry?"重新验证并提交":"提交";
  }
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
function normalizedSession(s){
  if(!s?.access_token||!s.refresh_token)throw Error("无有效会话");
  return {access_token:s.access_token,refresh_token:s.refresh_token,expires_at:Number(s.expires_at)||Math.floor(Date.now()/1000)+Number(s.expires_in||0)};
}
function remember(s){
  session=normalizedSession(s);
  if(inPasswordLogin)return;
  if(deviceId){
    const d=linked();if(!d||exiting)throw Error("已退出");
    d.session=session;localStorage.setItem(DEVICE_KEY,JSON.stringify(d));
    tabSession({deviceId});
  }else tabSession(session);
}
class RequestFailure extends Error{constructor(status,code){super("服务请求未完成");this.status=status;this.code=code}}
async function request(path,{method="GET",body,token,allowed,headers={}}={}){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
  try{
    const res=await fetch(config.url+path,{method,cache:"no-store",redirect:"error",credentials:"omit",referrerPolicy:"no-referrer",signal:controller.signal,headers:{apikey:config.publishableKey,...(token?{Authorization:"Bearer "+token}:{}),...(body?{"Content-Type":"application/json"}:{}),...headers},...(body?{body:JSON.stringify(body)}:{})});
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
    const refresh=async(valid=()=>true)=>{
      if(deviceId){const live=linked();if(!live||exiting)throw Error("已退出");session=live.session;if(session.access_token!==original&&session.expires_at>Date.now()/1000+45)return session.access_token}
      try{const s=await request("/auth/v1/token?grant_type=refresh_token",{method:"POST",body:{refresh_token:session.refresh_token}});if(exiting||!valid())throw Error("会话已改变");remember(s);return session.access_token}
      catch(e){if(valid()&&[400,401,403].includes(e.status))void endSession(false);throw e}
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
function clearSignoutURL(){const here=new URL(location.href);if(here.searchParams.has("leave_signed_out")){here.searchParams.delete("leave_signed_out");history.replaceState(history.state,"",here.href)}}
async function activate(beforeReveal){
  const user=await api("/auth/v1/user");if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(user?.id))throw Error("账号无效");
  $("profile-email").textContent=typeof user.email==="string"?user.email:"未提供";
  db=await openDB(user.id);
  const [storedProfile,cached]=await waitForRead(Promise.all([get("profile"),get("draft")]),5000,"LOCAL_STORE");
  profile=identityFor(storedProfile?.value);
  draft=Object.assign(fresh(),cached?.draft||{});files=cached?.files||[];uid=user.id;
  await checkState();if(exiting||(deviceId&&(!linked()||!onlineStatus)))throw Error("无法验证设备会话");if(beforeReveal)await beforeReveal();applyBinding();loadForm();$("loginPassword").value="";
  $("loginPanel").hidden=true;$("app").hidden=false;display("list");
  try{await syncRecords();await drawList()}catch{toast("暂未同步服务器记录；当前仅显示此账号已缓存的历史。")}
}
function leaveRequestUUID(){
  const c=window.crypto;
  if(c&&typeof c.randomUUID==="function")return c.randomUUID();
  if(!c||typeof c.getRandomValues!=="function")throw Object.assign(new Error("Secure random unavailable"),{code:"NO_SECURE_RANDOM"});
  const b=c.getRandomValues(new Uint8Array(16));b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;
  const h=Array.from(b,n=>("0"+n.toString(16)).slice(-2)).join("");
  return h.slice(0,8)+"-"+h.slice(8,12)+"-"+h.slice(12,16)+"-"+h.slice(16,20)+"-"+h.slice(20);
}
function askPendingRetry(){
  return new Promise(resolve=>{
    const d=document.createElement("dialog");d.setAttribute("aria-label","核对上次提交");
    d.innerHTML='<header class="dhead"><strong>核对上次提交</strong></header><div class="dbody"><p>上次提交的结果还没确认。重试会使用上次的资料和图片，不会另建一条；本次修改保留在草稿中。</p><div class="dactions"><button type="button">暂不重试</button><button type="button">重试上次提交</button></div></div>';
    const [cancel,retry]=d.querySelectorAll("button");let done=false;
    function finish(value){if(done)return;done=true;observer.disconnect();if(d.open&&typeof d.close==="function")d.close();d.remove();resolve(value)}
    const form=$("formview"),observer=new MutationObserver(()=>{if(!form.classList.contains("on")||$("app").hidden)finish(false)});
    observer.observe(form,{attributes:true,attributeFilter:["class"]});observer.observe($("app"),{attributes:true,attributeFilter:["hidden"]});
    cancel.onclick=()=>finish(false);retry.onclick=()=>finish(true);d.oncancel=e=>{e.preventDefault();finish(false)};d.onclose=()=>finish(false);
    $("app").appendChild(d);
    try{d.showModal()}catch{d.setAttribute("open","");d.style.cssText="position:fixed;bottom:0;top:auto;z-index:99999";}cancel.focus();
  });
}
// Keep the pending envelope retryable when IndexedDB stops completing transactions.
function watchLocalWrite(tx,done,fail){
  const timer=setTimeout(()=>{
    try{tx.abort()}catch{ /* the browser may already be committing */ }
    fail(Object.assign(Error("Local write timed out"),{code:"LOCAL_STORE"}));
  },10000);
  tx.oncomplete=()=>{clearTimeout(timer);done()};
  tx.onabort=tx.onerror=()=>{clearTimeout(timer);fail(tx.error||Error("本机存储操作未完成"))};
}
// The record database is shared by tabs. Reserve an id before sending; never clear a newer envelope.
function pendingTransaction(envelope,mode,rows=[]){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction("d","readwrite"),store=tx.objectStore("d"),q=store.get("pending");let matched=false;
    q.onsuccess=()=>{
      const existing=q.result?.requestId;
      if(mode==="reserve"){if(!existing){store.put(envelope);matched=true}return}
      matched=existing===envelope.requestId;
      if(matched){for(const row of rows)store.put(row);store.put({key:"pending"})}
      else {for(const row of rows)if(row.key.startsWith("record-")&&row.requestId===envelope.requestId)store.put(row)}
    };
    watchLocalWrite(tx,()=>resolve(matched),reject);
  });
}
async function accountSubmit(){
  if(submitLock||pendingUploads||!uid)return;
  submitLock=true;paintState();
  let attempted=false, confirmed=false, pending=null, retried=false, stage="S01";
  try{
    if(!await checkState()){toast($("accountStatus").textContent+(binding?.enabled&&!onlineStatus?"，请点「重新验证并提交」重试。〔S01〕":""));return}
    stage="S02";take();applyBinding();
    stage="S03";pending=await get("pending");retried=!!pending?.requestId;
    if(retried){if(!await askPendingRetry()){if($("formview").classList.contains("on"))toast("未重试，上次提交和当前草稿均已保留。");return}if(!await checkState()){toast($("accountStatus").textContent+"〔S01〕");return}}
    if(!pending?.requestId){
      stage="S04";const error=validation();if(error){toast(error);return}
      stage="S05";await flushDraft();
      stage="S06";pending={key:"pending",requestId:leaveRequestUUID(),snapshot:{...draft,...identityFor(draft)},files:files.slice()};
      stage="S07";if(!await pendingTransaction(pending,"reserve")){toast("另一个页面正在提交。请稍后在原页面查看结果，当前页面仍保留草稿。〔S07〕");return}
    }
    stage="S08";attempted=true;
    const result=await api("/rest/v1/rpc/create_leave_record",{method:"POST",body:{p_request_id:pending.requestId,p_snapshot:pending.snapshot}});
    const row=Array.isArray(result)?(result.length===1?result[0]:null):result;
    stage="S09";
    if(!row||row.request_id!==pending.requestId)throw Error("Unverified response");
    const r=asRecord(row,pending.files);
    confirmed=true;stage="S10";const identity=identityFor(r);
    clearTimeout(draftTimer);draftTimer=null;await draftWrites.catch(()=>{});
    await pendingTransaction(pending,"finish",[r,{key:"profile",value:identity},{key:"draft",draft:retried?{...draft}:fresh(identity),files:retried?files.slice():[]}]);
    profile=identity;if(!retried){draft=fresh();files=[];}active=r;loadForm();display("detailview");toast("请假"+r.id+"已保存");
  }catch(e){
    if(e?.code==="42501"||e?.status===403){
      // Look up a previously accepted retry even if the account has since been disabled.
      try{if(pending?.requestId){const rows=await api("/rest/v1/leave_records?select=id,user_id,request_id,created_at,snapshot&user_id=eq."+uid+"&request_id=eq."+pending.requestId);if(rows.length===1&&rows[0].request_id===pending.requestId){await pendingTransaction(pending,"finish",[asRecord(rows[0],pending.files)])}else if(rows.length===0)await pendingTransaction(pending,"finish");}}catch{ /* unknown outcome: retain original envelope for explicit retry */ }
      await checkState();toast(binding?.enabled===false?DISABLED:"账号无权创建记录，草稿已保留。")}
    else if(!confirmed && e?.status===400){try{if(pending?.requestId)await pendingTransaction(pending,"finish")}catch{toast("服务器未接受此次资料；本机状态尚未更新，请保留本页重试。〔S10〕");return}toast("服务器未接受此次资料，请检查并修改草稿。")}
    else if(!attempted&&e?.code==="LOCAL_STORE")toast("本机存储响应超时，尚未发送。请稍后重试。〔"+stage+"〕");
    else if(!attempted&&e?.code==="NO_SECURE_RANDOM")toast("当前浏览器无法安全生成提交编号，请更新微信后重试。");
    else if(!attempted&&/^(QuotaExceededError|UnknownError|AbortError|InvalidStateError|DataCloneError|NotReadableError)$/.test(e?.name))toast("本机未能暂存表单或附件，尚未发送；请保留本页后重试。〔"+stage+"〕");
    else toast((confirmed?"服务器已保存，本机保存失败；请保留本页并重试。":attempted?"暂未确认提交结果，原提交和图片已保留，再次提交将核对同一笔。":"尚未发送，请保留本页后重试。")+"〔"+stage+"〕");
  }finally{submitLock=false;paintState()}
}
async function endSession(notify=true){
  if(exiting)return;exiting=true;
  // Hide previous user's DOM before awaiting disk/network; a fresh document clears all in-flight callbacks.
  $("app").hidden=true;$("dialog").close();$("loginPanel").hidden=false;$("loginButton").disabled=true;loginStatus("正在退出…");
  const token=session?.access_token,marked=tabSession({signedOut:true});clearTimeout(expiryTimer);if(deviceId){const old=deviceId;await forgetDevice(old);deviceId=null}
  if(notify && uid){try{localStorage.setItem(SIGNOUT,JSON.stringify([uid,Date.now()]))}catch{}}
  try{if(db&&draft&&$("formview").classList.contains("on"))await flushDraft();else await draftWrites.catch(()=>{})}catch{}
  if(token&&config&&notify){try{await request("/auth/v1/logout?scope=local",{method:"POST",token,allowed:"empty"})}catch{}}
  // If this tab cannot write sessionStorage, carry the one-time skip through a
  // same-origin reload. Do not fall through to another account's remembered login.
  if(!marked){const target=new URL(location.href);target.searchParams.set("leave_signed_out","1");location.replace(target.href)}else location.reload();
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
  inPasswordLogin=true;
  try{
    const s=await request("/auth/v1/token?grant_type=password",{method:"POST",body:{email:$("loginEmail").value.trim(),password:$("loginPassword").value}});
    remember(s);
    loginStatus("已验证账号，正在读取资料…");
    await activate(async()=>{
      if(deviceStorageOK&&($("rememberDevice").checked||priorDevice||deviceEntry()?.id)){
        try{
          await withDeviceLock(valid=>{
            if(!valid()||exiting)throw Error("设备正忙");
            if($("rememberDevice").checked&&!onlineStatus)throw Error("无法验证设备会话");
            // Sample the user's final choice after authentication, immediately before
            // revealing the account. The checkbox stays responsive while logging in.
            if($("rememberDevice").checked){
              const id=leaveRequestUUID(),until=Date.now()+MAX_DEVICE_AGE;
              localStorage.setItem(DEVICE_KEY,JSON.stringify({id,until,session}));
              deviceId=id;tabSession({deviceId:id});watchExpiry(until);
            }else{dropDevice(priorDevice);tabSession(session)}
          });
        }catch{if($("rememberDevice").checked||priorDevice)throw Error("无法保存设备选择");tabSession(session)}
      }else tabSession(session);
      clearSignoutURL();inPasswordLogin=false;
    });
  }catch(e){
    const authAccepted=!!session;
    if(deviceId){const old=deviceId;await forgetDevice(old)}
    deviceId=null;clearTimeout(expiryTimer);tabSession(null);session=null;uid=null;binding=null;onlineStatus=false;
    if(db){db.close();db=null}
    loginStatus(e.code==="LOCAL_STORE"?LOCAL_STORE_NOTE+"〔L04〕":
      e.message==="无法保存设备选择"?"设备暂时忙，请关闭其他工作台页面，取消勾选“记住此设备”后重试。〔L05〕":
      e.status===429?"登录请求过于频繁，请稍后重试。〔L06〕":
      !authAccepted&&(e.status===400||e.status===401)?"邮箱或密码不正确，或账号尚未完成验证。":
      authAccepted?"账号已验证，读取资料失败，请稍后重试。〔L03〕":
      "无法完成登录验证，请切换网络后重试。〔L02〕")
  }
  finally{inPasswordLogin=false;$("loginPassword").value="";$("loginButton").disabled=false}
});
async function startLogin(){
  const button=$("loginButton");button.disabled=true;button.onclick=null;button.type="submit";button.textContent="登录";loginStatus("正在检查登录服务…");
  if(typeof AbortController!=="function"||typeof fetch!=="function")throw Error("unsupported browser");
  const ctl=new AbortController(),timeout=setTimeout(()=>ctl.abort(),10000);
  try{
    const res=await fetch("./leave-config.json",{cache:"no-store",redirect:"error",signal:ctl.signal});
    if(!res.ok)throw Error("config unavailable");const c=await res.json(),u=new URL(c.url);
    if(u.origin!=="https://evhrsngzmtcvutiicwzj.supabase.co"||!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(c.url)||!/^sb_publishable_[A-Za-z0-9_-]+$/.test(c.publishableKey))throw Error();
    config={url:u.origin,publishableKey:c.publishableKey};
  }catch{
    config=null;button.type="button";button.textContent="重新连接";button.onclick=bootLogin;button.disabled=false;
    loginStatus("暂时无法连接登录服务，请检查网络后重试。");return;
  }finally{clearTimeout(timeout)}
  deviceStorageOK=await probeDevice();
  if(!deviceStorageOK){$("rememberDevice").disabled=true;$("rememberDevice").checked=false;$("rememberHint").textContent="此页面暂时无法保存登录状态，仍可正常登录。"}
  let saved;try{saved=JSON.parse(sessionStorage.getItem(SESSION_KEY)||"null")}catch{}
  const here=new URL(location.href),signedOutURL=here.searchParams.get("leave_signed_out")==="1";
  if(signedOutURL&&tabSession({signedOut:true})){here.searchParams.delete("leave_signed_out");history.replaceState(history.state,"",here.href)}
  if(!signedOutURL&&!saved?.signedOut&&!saved?.access_token&&deviceStorageOK){
    const d=deviceEntry();if(d?.id&&d.session?.access_token&&d.session?.refresh_token&&d.until>Date.now()&&(!saved?.deviceId||saved.deviceId===d.id)){
      deviceId=d.id;saved=d.session;tabSession({deviceId});watchExpiry(d.until);
    }else{if(d?.id&&d.until<=Date.now())await forgetDevice(d.id);saved=null;}
  }
  let resumeHint="";
  if(saved?.access_token){try{loginStatus("正在恢复上次登录…");session=saved;await activate();return}catch(e){
    if(e.code==="LOCAL_STORE")resumeHint=LOCAL_STORE_NOTE;
    if(db){db.close();db=null}
    if(deviceId&&[400,401,403].includes(e.status)){const old=deviceId;await forgetDevice(old)}
    if(exiting)return;deviceId=null;clearTimeout(expiryTimer);session=null;uid=null;binding=null;tabSession(null);
  }}
  $("loginButton").disabled=false;loginStatus(resumeHint||"请使用管理员创建的账号登录。");
}
function bootLogin(){
  startLogin().catch(()=>{
    if(!$("app").hidden)return;
    config=null;
    const b=$("loginButton");b.type="button";b.textContent="刷新重试";b.onclick=()=>location.reload();b.disabled=false;
    loginStatus("登录组件无法启动，请刷新或在系统浏览器中打开。〔L01〕");
  });
}
if(window.leaveLoginReady)window.leaveLoginReady();
bootLogin();
