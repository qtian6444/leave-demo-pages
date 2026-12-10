"use strict";
const $=id=>document.getElementById(id), status=msg=>{$("status").textContent=msg};
let config=null, auth=null, selected=null, busy=false;
const messages={
 admin_only:"这个账号没有管理员权限。",sign_in:"登录已失效，请重新登录。",
 email:"请输入有效邮箱。",profile:"请完整填写三项资料。",password:"请设置至少 12 位的初始密码（最多 72 字节）。",
 exists:"账号已存在。点「查找账号」后可直接绑定资料，无需重新开户。",
 create_rejected:"认证服务拒绝了新账号，请检查邮箱和密码设置。",
 not_found:"未找到该账号，请重新查找。",
 binding_pending:"登录账号已建成，资料暂未保存。请用同一个邮箱重新查找，再点保存。",
 unavailable:"暂未确认结果。请用同一邮箱重新查找后再重试。"
};
async function request(path,body,token){
 const r=await fetch(config.url+path,{method:"POST",cache:"no-store",credentials:"omit",referrerPolicy:"no-referrer",
 headers:{apikey:config.key,"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(14000)});
 const data=await r.json().catch(()=>({}));if(!r.ok)throw Object.assign(Error(),{status:r.status,code:data.error});
 return data;
}
async function manage(data){
 if(!auth)throw Object.assign(Error(),{code:"sign_in"});
 try {return await request("/functions/v1/leave-admin",data,auth.access_token)}
 catch(e){
  if(e.status!==401||!auth?.refresh_token)throw e;
  auth=await request("/auth/v1/token?grant_type=refresh_token",{refresh_token:auth.refresh_token});return request("/functions/v1/leave-admin",data,auth.access_token);
 }
}
function buttonStates(v){busy=v;for(const x of ["find","save","logout","signInButton"])$(x).disabled=v||!config;$("targetEmail").disabled=v}
function resetProfile(){selected=null;$("profileForm").hidden=true;$("profileForm").reset();$("newPassword").required=false}
function openSignIn(){auth=null;resetProfile();$("targetEmail").value="";$("adminPanel").hidden=true;$("signInPanel").hidden=false}
function handle(e){if(e?.status===401||e?.status===403)openSignIn();status(messages[e?.code]||messages.unavailable)}
$("signIn").onsubmit=async e=>{
 e.preventDefault();if(busy||!config)return;
 buttonStates(true);status("正在登录…");
 try{
  auth=await request("/auth/v1/token?grant_type=password",{email:$("adminEmail").value.trim(),password:$("adminPassword").value});
  await manage({action:"check"});$("signInPanel").hidden=true;$("adminPanel").hidden=false;status("已进入账号管理。");
 }catch(err){openSignIn();status(err.status===400?"邮箱或密码不正确。":messages[err.code]||messages.unavailable)}
 finally{$("adminPassword").value="";buttonStates(false)}
};
$("logout").onclick=async()=>{if(busy)return;const token=auth?.access_token;openSignIn();status("已退出管理。");if(token)try{await request("/auth/v1/logout?scope=local",{},token)}catch{}};
$("targetEmail").oninput=resetProfile;
$("accountLookup").onsubmit=async e=>{
 e.preventDefault();if(busy)return;resetProfile();buttonStates(true);
 try{
  const email=$("targetEmail").value.trim().toLowerCase(), result=await manage({action:"lookup",email});
  selected={email,existed:!!result.account};const p=result.account;
  $("profileTitle").textContent=p?(p.enabled===null?"给已有账号绑定资料":"编辑账号资料"):"新建账号并绑定资料";
  $("studentName").value=p?.student_name||"";$("college").value=p?.college||"";$("counselor").value=p?.counselor_name||"";
  $("enabled").checked=p?.enabled??true;$("newPassWrap").hidden=!!p;$("newPassword").required=!p;
  $("save").textContent=p?"保存资料和启停状态":"创建账号并保存资料";$("profileForm").hidden=false;
  status(p?"已找到账号，不用修改密码。":"未找到账号，可以直接开户。");
 }catch(e){handle(e)}finally{buttonStates(false)}
};
$("profileForm").onsubmit=async e=>{
 e.preventDefault();if(busy||!selected)return;buttonStates(true);const op=selected;
 try{
  await manage({action:op.existed?"bind":"create",email:op.email,studentName:$("studentName").value,college:$("college").value,counselor:$("counselor").value,enabled:$("enabled").checked,...(op.existed?{}:{password:$("newPassword").value})});
  resetProfile();status(op.existed?"账号资料和启停状态已保存。":"账号已创建，资料已绑定。");
 }catch(e){if(e.code==="binding_pending"||e.code==="exists")resetProfile();handle(e)}
 finally{$("newPassword").value="";buttonStates(false)}
};
(async()=>{
 try{
  const r=await fetch("./leave-config.json",{cache:"no-store"}),c=await r.json(),u=new URL(c.url);
  if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(u.origin)||!/^sb_publishable_[A-Za-z0-9_-]+$/.test(c.publishableKey))throw Error();
  config={url:u.origin,key:c.publishableKey};buttonStates(false);
 }catch{status("管理服务未配置，无法登录。")}
})();
