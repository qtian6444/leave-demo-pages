"use strict";
// Dependency-free renderer regression; intentionally not a browser or live Auth test.
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const dir=__dirname,html=fs.readFileSync(path.join(dir,"index.html"),"utf8");
const source=html.match(/<script>([\s\S]*?)<\/script>/)[1];
for(const file of ["account.js","sw.js"])new vm.Script(fs.readFileSync(path.join(dir,file),"utf8"));
function env(){
  const elements=new Map(),select=id=>{if(!elements.has(id)){const row={};elements.set(id,{id,closest:()=>row,addEventListener(){}})}return elements.get(id)};
  const ctx={document:{getElementById:select,addEventListener(){}},navigator:{},console};
  vm.createContext(ctx);vm.runInContext(source,ctx);
  return{select,exec:s=>vm.runInContext(s,ctx),ctx};
}
const examples=[
  {name:"测试甲",college:"演示学院甲",approverName:"测试教师甲",campus:"是",studentAvatar:"female",phone:"1234567"},
  {name:"测试乙",college:"演示学院乙",approverName:"测试教师乙",campus:"否",studentAvatar:"male"},
  {name:"历史丙",college:"演示学院丙",approverName:"测试教师丙",campus:"否"}
];
for(const data of examples){
  let {exec,ctx}=env();ctx.data=data;
  const stored=exec('JSON.stringify({...fresh(),...data,...identityFor(data)})');
  let record=JSON.parse(stored);
  if(!data.studentAvatar){delete record.studentAvatar;delete record.phone}
  exec('profile={...identityFor(data),name:"修改后的名字",studentAvatar:"female"}');
  for(let i=0;i<2;i++){
    const run=env();run.ctx.record=JSON.parse(JSON.stringify(record));run.exec("drawDetail(record)");
    const el=run.select;
    assert.equal(el("dcampus").textContent,data.campus);assert.notEqual(el("dcampusse").hidden,true);
    for(const id of ["ddestination","daddress","dcontact","dphone"])assert.equal(el(id).closest().hidden,data.campus!=="是");
    assert.equal(el("dstudent").textContent,data.name);assert.equal(el("dinitiator").textContent,data.name);
    assert.equal(el("dsummaryAvatar").src,el("dinitiatorAvatar").src);
    assert.equal(el("dsummaryAvatar").src,data.studentAvatar==="female"?"./student-female.svg":"./student.svg");
  }
}
assert(html.includes('演示记录 · 本地模拟，不代表真实审批'));assert(html.includes('id="dcampusse"><h2>请假去向</h2>'));
console.log("PASS: 3 synthetic records rendered twice in fresh VM contexts; campus groups, snapshot names, both avatars, legacy fallback, disclaimer; account.js / sw.js parse. Not a browser or remote Auth test.");
