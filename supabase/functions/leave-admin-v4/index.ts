// Use hosted server environment only. Never log request bodies or authorization headers.
const project = Deno.env.get("SUPABASE_URL");
const secret = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const permittedOrigin = "https://ai16888.icu";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Json = Record<string, unknown>;
Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  if (origin && origin !== permittedOrigin) return new Response(null,{status:403});
  const headers = {"Access-Control-Allow-Origin":permittedOrigin,"Access-Control-Allow-Methods":"GET, POST, OPTIONS","Access-Control-Allow-Headers":"authorization,apikey,content-type","Vary":"Origin","Cache-Control":"no-store"};
  const reply = (status:number, result:unknown) => Response.json(result,{status,headers});
  if (req.method==="OPTIONS") return new Response(null,{status:204,headers});
  if (req.method!=="POST"&&req.method!=="GET") return reply(405,{error:"method"});
  if (!project || !secret) return reply(503,{error:"unavailable"});
  const bearer=req.headers.get("authorization") || "";
  if (!/^Bearer [A-Za-z0-9._-]+$/.test(bearer)) return reply(401,{error:"sign_in"});
  const call = (path:string, body?:Json, userAuth?:string) =>
    fetch(project+path,{method:body?"POST":"GET",headers:{"apikey":secret,"Authorization":userAuth||"Bearer "+secret,...(body?{"Content-Type":"application/json"}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(12000)});
  const rpc=(name:string,body:Json)=>call("/rest/v1/rpc/"+name,body);
  let created=false;
  try {
    const u = await call("/auth/v1/user",undefined,bearer);
    if(!u.ok) return reply(u.status===401||u.status===403?401:503,{error:"sign_in"});
    const actor=(await u.json()).id;
    if(typeof actor!=="string"||!/^[0-9a-f-]{36}$/i.test(actor))return reply(401,{error:"sign_in"});
    const p_actor=actor;
    const auth=await rpc("leave_admin_allowed",{p_actor});
    if(!auth.ok) return reply(503,{error:"unavailable"});
    if((await auth.json())!==true) return reply(403,{error:"admin_only"});
    if(req.method==="GET"){
      const query=new URL(req.url).searchParams, id=query.get("user_id")||"", off=query.get("offset")||"0";
      if(query.get("action")!=="history"||!uuid.test(id)||!/^\d{1,8}$/.test(off))return reply(400,{error:"invalid"});
      const result=await rpc("leave_admin_history_v4",{p_actor,p_target:id,p_offset:Number(off)});
      if(!result.ok){let code="";try{code=(await result.json()).code}catch{};return reply(code==="42501"?403:code==="P0002"?404:503,{error:code==="42501"?"admin_only":code==="P0002"?"not_found":"unavailable"});}
      return reply(200,await result.json());
    }
    const raw=await req.text();if(raw.length>8192)return reply(413,{error:"invalid"});
    let data:Json;try{data=JSON.parse(raw)}catch{return reply(400,{error:"invalid"})}
    if(!data||typeof data!=="object"||Array.isArray(data))return reply(400,{error:"invalid"});
    if(data.action==="check")return reply(200,{ok:true});
    if(data.action==="list"){
      const filter=String(data.filter||"all"),offset=Number(data.offset||0);
      if(!["all","on","off","pending"].includes(filter)||!Number.isInteger(offset)||offset<0||offset>50000)return reply(400,{error:"invalid"});
      const list=await rpc("leave_admin_list_v4",{p_actor,p_input:{query:String(data.query||"").slice(0,254),filter,offset}});
      return list.ok?reply(200,await list.json()):reply(503,{error:"unavailable"});
    }
    const email=typeof data.email==="string"?data.email.trim().toLowerCase():"";
    if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return reply(400,{error:"email"});
    if(data.action==="delete"){
      const confirmation=typeof data.confirmEmail==="string"?data.confirmEmail.trim().toLowerCase():"";
      if(confirmation!==email)return reply(400,{error:"confirm_email"});
      if(typeof data.user_id!=="string"||!uuid.test(data.user_id))return reply(400,{error:"invalid"});
      const call=await rpc("leave_admin_purge_v4",{p_actor,p_target:data.user_id,p_email:email,p_confirmation:confirmation});
      if(!call.ok){
        let code="";try{code=(await call.json()).code}catch{}
        const reason=code==="55000"?"disable_first":code==="42501"?"admin_only":code==="P0002"?"not_found":"unavailable";
        return reply(reason==="not_found"?404:reason==="admin_only"?403:reason==="unavailable"?503:409,{error:reason});
      }
      return reply(200,{ok:true});
    }
    if(data.action==="toggle"){
      if(typeof data.enabled!=="boolean")return reply(400,{error:"invalid"});
      const t=await rpc("leave_admin_roster",{p_actor,p_action:"toggle",p_input:{email,enabled:data.enabled}});
      return t.ok?reply(200,{ok:true}):reply(t.status===403?403:400,{error:"profile"});
    }
    if(data.action!=="profile"&&data.action!=="create")return reply(400,{error:"invalid"});
    const p_input:Json={email};
    for(const [name,max] of [["name",32],["college",60],["counselor",32],["studentAvatar",6],["counselorAvatar",6]] as const){
      const val=typeof data[name]==="string"?(data[name] as string).trim():"";
      if([...val].length>max||(name.endsWith("Avatar")&&!["","male","female"].includes(val)))return reply(400,{error:"profile"});
      p_input[name]=val;
    }
    if(data.action==="create"){
      const pwd=data.password;
      if(typeof pwd!=="string"||pwd.length<12||new TextEncoder().encode(pwd).length>72)return reply(400,{error:"password"});
      const response=await call("/auth/v1/admin/users",{email,password:pwd,email_confirm:true});
      if(!response.ok){
        let duplicate=false;try{duplicate=["email_exists","user_already_exists"].includes((await response.json()).code)}catch{}
        return reply(duplicate?409:response.status===422?422:503,{error:duplicate?"exists":response.status===422?"create_rejected":"unavailable"});
      }
      created=true;
    }
    const save=await rpc("leave_admin_roster",{p_actor,p_action:"profile",p_input});
    if(!save.ok)return reply(created?503:save.status===403?403:400,{error:created?"binding_pending":save.status===403?"admin_only":"profile"});
    return reply(200,{ok:true});
  }catch{
    return reply(503,{error:created?"binding_pending":"unavailable"});
  }
});
