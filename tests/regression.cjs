const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const html = fs.readFileSync("index.html", "utf8");
const js = fs.readFileSync("src/main.js", "utf8");
const allIds = [...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
assert.equal(new Set(allIds).size, allIds.length, "duplicate HTML IDs");
const ids = new Set(allIds);
assert.ok(!ids.has("staffEmail"), "no visible staff email field");
assert.ok(html.includes('name="loginRole" value="admin"') && html.includes('name="loginRole" value="nurse"'));
assert.ok(ids.has("staffPassword"));
for (const m of js.matchAll(/(?:getElementById|\bev)\(["']([^"']+)["']\)/g)) assert.ok(ids.has(m[1]), "missing element: "+m[1]);
const nodes = new Map();
function getElementById(id) {
  assert.ok(ids.has(id), "missing element: "+id);
  if(!nodes.has(id)) nodes.set(id,{value:"",style:{},classList:{add(){},remove(){}},addEventListener(){},querySelector(){return {disabled:false}},textContent:"",innerHTML:""});
  return nodes.get(id);
}
const calls=[];
const sample={id:42,reg:"00001/2026",name:"Test Patient",visit_date:"2026-12-01",medicine:"Test",tablets:"2",dosage:"1",next_date:"2026-12-03",completed:false};
const supabase={from(name){
 assert.equal(name,"followups");
 return {update(patch){calls.push(["update",patch]);return {eq(key,id){assert.equal(key,"id");assert.equal(id,42);return {select(){return {single:async()=>({data:{...sample,...patch}})}}}}}}};
}};
const context=vm.createContext({document:{getElementById,querySelector:()=>null},window:{},console,supabase,configurationError:"Mock mode",Date,Map,Set,Promise,assert});
vm.runInContext(js.replace(/^import .*?;\n/,"").replaceAll("import.meta.env", "({})"),context);
(async()=>{
 await vm.runInContext(`(async()=>{
 staffRole="nurse";supabaseUser={id:"test-user"};
 historyCache=[visitFromRow(${JSON.stringify(sample)})];
 const copy=getHistory();copy[0].completed=true;
 assert.equal(historyCache[0].completed,false,"cache not mutated by read");
 await writeVisit("complete",historyCache[0]);
 assert.equal(historyCache[0].completed,true,"completed status saved");
 let pages=0;const rows=await readAll(()=>({range:async(start,end)=>({data:[...[1,2,3].slice(start,start+2)],error:null})}));
 assert.equal(rows.length,3,"all server pages fetched");
 renderDashboard();renderHistory();showDueAndOverdue();
 })()`,context);
 assert.deepEqual(JSON.parse(JSON.stringify(calls)),[["update",{completed:true}]]);
 console.log("PASS: HTML IDs, initial rendering, dashboard rendering, paginated reads, detached history cache and persisted completion (mock database).");
})().catch(err=>{console.error(err);process.exitCode=1});
