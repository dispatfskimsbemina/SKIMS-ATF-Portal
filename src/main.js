import { supabase, configurationError } from "./supabaseClient.js";
let staffRole=null;
const isAdmin=()=>staffRole==="admin";
const isStaff=()=>staffRole!==null;
// Supabase-backed in-memory cache. No patient or visit data is stored in localStorage.
const patients = Object.create(null);
let historyCache = [];
let supabaseUser = null;


function patientFromRow(row) {
  return { name: row.name || "", father: row.father || "", address: row.address || "", phone: row.phone || "" };
}
function patientToRow(reg, p) {
  return { reg, name: p.name || "", father: p.father || "", address: p.address || "", phone: p.phone || "" };
}
function visitFromRow(row) {
  return { id: Number(row.id), reg: row.reg, name: row.name || "", date: row.visit_date,
    medicine: row.medicine || "", tablets: row.tablets || "", dosage: row.dosage || "",
    advice: row.advice || "", nextDate: row.next_date || "", completed: !!row.completed };
}
function visitToRow(x) {
  return { id: x.id, reg: x.reg, name: x.name || "", visit_date: x.date,
    medicine: x.medicine || "", tablets: String(x.tablets || ""), dosage: String(x.dosage || ""),
    advice: x.advice || "", next_date: x.nextDate || null, completed: !!x.completed };
}
// Supabase returns a limited page by default. Use stable ordering and fetch all pages.
async function readAll(queryFactory) {
  const rows = [], pageSize = 500;
  for (let offset = 0; ; ) {
    const { data, error } = await queryFactory().range(offset, offset + pageSize - 1);
    if (error) throw error;
    if (!data?.length) break;
    rows.push(...data);
    offset += data.length;
  }
  return rows;
}
async function loadRemoteData() {
  const [patientRows, visitRows] = await Promise.all([
    readAll(() => supabase.from("patients").select("*").order("reg")),
    readAll(() => supabase.from("followups").select("*").order("visit_date", { ascending: false }).order("id", {ascending: false}))
  ]);
  for (const key of Object.keys(patients)) delete patients[key];
  patientRows.forEach(row => { patients[row.reg] = patientFromRow(row); });
  historyCache = visitRows.map(visitFromRow);
}
async function savePatientRemote(reg, patient) {
  const { error } = await supabase.from("patients").insert(patientToRow(reg, patient));
  if (error) throw error;
  patients[reg] = patientFromRow(patient);
}
async function removePatientRemote(reg) {
  const { error } = await supabase.from("patients").delete().eq("reg", reg);
  if (error) throw error;
  delete patients[reg];
}

function esc(v){return String(v ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));}
function norm(v){return String(v ?? "").trim().replace(/\s+/g," ").toLowerCase();}
function localToday(){const d=new Date();return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");}
function daysBetween(a,b){return Math.round((new Date(a+"T00:00:00")-new Date(b+"T00:00:00"))/86400000)*-1;}

function getHistory(){ return historyCache.map(x => ({...x})); }
// Apply only the requested record change; never synchronize or delete an entire stale cache.
let visitWritePending = false;
async function writeVisit(action, item) {
  if (!isStaff()) throw new Error("Sign in as authorized staff.");
  if (visitWritePending) throw new Error("Another follow-up is being saved. Please wait.");
  visitWritePending = true;
  try {
    const table = supabase.from("followups");
    let result;
    if (action === "insert") {
      result = await table.insert({...visitToRow(item), created_by: supabaseUser.id}).select("*").single();
    } else if (action === "complete") {
      result = await table.update({completed:true}).eq("id", item.id).select("*").single();
    } else if (action === "edit") {
      const {visit_date,medicine,tablets,dosage,advice,next_date} = visitToRow(item);
      result = await table.update({visit_date,medicine,tablets,dosage,advice,next_date}).eq("id",item.id).select("*").single();
    } else if (action === "delete") {
      result = await table.delete().eq("id",item.id).select("id").single();
    } else throw new Error("Unknown follow-up action.");
    if (result.error) throw result.error;
    if (!result.data) throw new Error("Record not found or permission denied.");
    historyCache = historyCache.filter(x => x.id !== item.id);
    if (action !== "delete") historyCache.push(visitFromRow(result.data));
  } finally { visitWritePending = false; }
}
function getAllPatients(){ return Object.assign(Object.create(null), patients); }
function findPatient(reg){
  const db=getAllPatients(), q=norm(canonicalReg(reg));
  if(!q) return null;
  const k=Object.keys(db).find(x=>norm(canonicalReg(x))===q);
  return k?{reg:k,...db[k]}:null;
}

document.getElementById("headerDateBadge").textContent = new Date().toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });

function updateEarlyFollowupAlert(){
 const banner=document.getElementById("earlyFollowupAlert");
 const dateLabel=document.getElementById("earlyFollowupScheduledDate");
 banner.hidden=true; dateLabel.textContent="";
 const reg=document.getElementById("regNo").value;
 const visitDate=document.getElementById("followDate").value || localToday();
 if(!reg)return;
 const latest=getHistory().filter(x=>norm(x.reg)===norm(reg)).sort((a,b)=>String(b.date).localeCompare(String(a.date))||Number(b.id)-Number(a.id))[0];
 if(!latest||latest.completed||!latest.nextDate||latest.nextDate<=visitDate)return;
 const scheduled=new Date(latest.nextDate+"T00:00:00");
 if(!Number.isFinite(scheduled.getTime()))return;
 const formatted=scheduled.toLocaleDateString("en-GB",{day:"2-digit",month:"long",year:"numeric"});
 dateLabel.textContent=formatted;
 banner.hidden=false;
}

function clearSelectedPatient(){
 for(const id of ["regNo","patientName","prescribedMedicine","tabletsTaken","dailyDosage","advice","nextFollowDate"]) document.getElementById(id).value="";
 document.getElementById("patientDetails").style.display="none";
 document.getElementById("earlyFollowupAlert").hidden=true;
 checkSundayOnNextDate();
 renderHistory(null,true);
}
function loadPatient(reg){if(!isStaff())return;
 const p=findPatient(reg);
 if(!p){clearSelectedPatient();alert("No record found for Registration No.: "+reg+"\nPlease upload Excel data or click '+ Add New Patient'.");return;}
 document.getElementById("regSearch").value=p.reg; document.getElementById("regNo").value=p.reg; document.getElementById("patientName").value=p.name||"";
 document.getElementById("detailName").textContent=p.name||""; document.getElementById("detailFather").textContent=p.father ? `(S/O: ${p.father}${p.gender ? ", " + p.gender : ""})` : (p.gender ? `(${p.gender})` : ""); document.getElementById("detailReg").textContent=p.reg;
 document.getElementById("detailAddress").textContent=p.address||"—";
 document.getElementById("detailPhone").textContent=p.phone||"—";
 const h=getHistory().filter(x=>norm(x.reg)===norm(p.reg)).sort((a,b)=>String(b.date).localeCompare(String(a.date)) || Number(b.id)-Number(a.id));
 document.getElementById("detailLastDate").textContent=h[0]?.date||"No previous follow-up";
 // Only carry forward the latest recorded dosage for a new visit.
 document.getElementById("prescribedMedicine").value="";
 document.getElementById("tabletsTaken").value="";
 document.getElementById("dailyDosage").value=h[0]?.dosage||"";
 document.getElementById("advice").value="";
 document.getElementById("nextFollowDate").value="";
 checkSundayOnNextDate();
 updateEarlyFollowupAlert();
 document.getElementById("patientDetails").style.display="block"; renderHistory(p.reg,true);
}



let historyFilter=null,historyPage=1,historyPageSize=8,historyPages=1,historyQuery="";
function historyDisplayDate(value){
 const raw=String(value||"");
 if(!/^\d{4}-\d{2}-\d{2}$/.test(raw))return raw||"—";
 const d=new Date(raw+"T00:00:00");
 return Number.isFinite(d.getTime())?d.toLocaleDateString("en-GB",{day:"2-digit",month:"long",year:"numeric"}):raw;
}
function renderHistory(filterReg=null,reset=false){
 if(reset||filterReg!==historyFilter){
   historyPage=1;historyQuery="";historyPageSize=8;
   document.getElementById("historySearch").value="";
   document.getElementById("historyPageSize").value="8";
 }
 historyFilter=filterReg;
 const h=getHistory().slice().sort((a,b)=>String(b.date).localeCompare(String(a.date))||Number(b.id)-Number(a.id));
 const scope=filterReg?h.filter(x=>norm(x.reg)===norm(filterReg)):h;
 const selectedReg=document.getElementById("regNo").value;
 const patientTotal=selectedReg?h.filter(x=>norm(x.reg)===norm(selectedReg)).length:0;
 document.getElementById("patientVisitCount").innerHTML='<i class="bi bi-clock-history"></i> '+patientTotal+' Follow-up'+(patientTotal===1?'':'s');
 const latestByReg=new Map();
 h.forEach(x=>{const key=norm(x.reg);if(!latestByReg.has(key))latestByReg.set(key,x.id);});
 const term=norm(historyQuery);
 const rows=term?scope.filter(x=>norm([x.name,x.reg,x.medicine,x.accompanied,x.advice,x.date,x.nextDate,historyDisplayDate(x.date),historyDisplayDate(x.nextDate)].join(" ")).includes(term)):scope;
 const size=historyPageSize==="all"?Math.max(1,rows.length):historyPageSize;
 historyPages=Math.max(1,Math.ceil(rows.length/size));
 historyPage=Math.min(historyPages,Math.max(1,historyPage));
 const start=(historyPage-1)*size,end=Math.min(start+size,rows.length);
 const visible=rows.slice(start,end);
 const tb=document.getElementById("followupTable");
 document.getElementById("historyRecordCount").textContent=scope.length+(scope.length===1?" Record":" Records");
 document.getElementById("historyRange").textContent=rows.length?"Showing "+(start+1)+"–"+end+" of "+rows.length+(term?" matching":"")+" visits":"0 matching visits";
 const pageSelect=document.getElementById("historyPageSelect");
 pageSelect.innerHTML=Array.from({length:historyPages},(_,i)=>'<option value="'+(i+1)+'">Page '+(i+1)+' / '+historyPages+'</option>').join("");
 pageSelect.value=String(historyPage);
 pageSelect.disabled=historyPages<=1;
 document.getElementById("historyFirst").disabled=document.getElementById("historyPrev").disabled=historyPage<=1;
 document.getElementById("historyNext").disabled=document.getElementById("historyLast").disabled=historyPage>=historyPages;
 document.getElementById("historyViewAll").disabled=historyPageSize==="all";
 tb.innerHTML=visible.length?visible.map(x=>{
   const latest=latestByReg.get(norm(x.reg))===x.id;
   return `<article class="visit-history-card">
     <header class="visit-card-header">
       <div>
         <div class="visit-card-date"><i class="bi bi-calendar-event me-1"></i> ${esc(historyDisplayDate(x.date))}</div>
         <div class="visit-card-name">${esc(x.name||"—")}</div>
         <div class="visit-card-reg">ATF Reg No.: ${esc(x.reg||"—")}</div>
       </div>
       <div class="visit-card-badges">
         ${latest?'<span class="badge bg-success-subtle text-success border border-success-subtle">Latest Visit</span>':''}
         <span class="badge bg-light text-secondary border"><i class="bi bi-lock-fill me-1"></i>Recorded</span>
       </div>
     </header>
     <div class="visit-card-details">
       <div class="visit-card-medicine"><div class="visit-card-label">Prescribed Medicine</div><div class="visit-card-value">${esc(x.medicine||x.accompanied||"—")}</div></div>
       <div><div class="visit-card-label">Tablets Taken</div><div class="visit-card-value visit-card-number">${esc(x.tablets||"—")}</div></div>
       <div><div class="visit-card-label">Dosage (Tabs/Day)</div><div class="visit-card-value visit-card-number">${esc(x.dosage||"—")}</div></div>
     </div>
     <div class="visit-card-next">
       <div class="visit-card-label"><i class="bi bi-calendar-check me-1"></i>Next Follow-up Date</div>
       <div class="visit-card-next-date">${esc(historyDisplayDate(x.nextDate))}</div>
     </div>
     ${x.advice?`<details class="visit-card-notes"><summary>Doctor Advised / Clinical Notes</summary><div class="visit-card-value">${esc(x.advice)}</div></details>`:''}
     <div class="visit-card-actions">
       <button type="button" class="btn btn-sm btn-outline-primary" onclick="editVisit(${Number(x.id)})"><i class="bi bi-pencil"></i> Edit</button>
       <button type="button" class="btn btn-sm btn-outline-danger" onclick="deleteVisit(${Number(x.id)})"><i class="bi bi-trash"></i> Delete</button>
     </div>
   </article>`;
 }).join(""):'<div class="visit-card-empty">'+(term?"No matching follow-up records":"No follow-up records available")+'</div>';
 document.getElementById("historyScroll").scrollTop=0;
}
function openPatientHistory(){
 if(!isStaff())return;
 const reg=document.getElementById("regNo").value;
 renderHistory(reg||null,true);
 document.getElementById("historyCard").scrollIntoView({behavior:"smooth",block:"start"});
}
function setHistoryPage(n){historyPage=n;renderHistory(historyFilter);}
document.getElementById("patientVisitCount").addEventListener("click",openPatientHistory);
document.getElementById("historySearch").addEventListener("input",e=>{historyQuery=e.target.value;historyPage=1;renderHistory(historyFilter);});
document.getElementById("historyPageSize").addEventListener("change",e=>{historyPageSize=e.target.value==="all"?"all":Number(e.target.value);historyPage=1;renderHistory(historyFilter);});
document.getElementById("historyViewAll").addEventListener("click",()=>{historyPageSize="all";historyPage=1;document.getElementById("historyPageSize").value="all";renderHistory(historyFilter);});
document.getElementById("historyFirst").addEventListener("click",()=>setHistoryPage(1));
document.getElementById("historyPrev").addEventListener("click",()=>setHistoryPage(historyPage-1));
document.getElementById("historyNext").addEventListener("click",()=>setHistoryPage(historyPage+1));
document.getElementById("historyLast").addEventListener("click",()=>setHistoryPage(historyPages));
document.getElementById("historyPageSelect").addEventListener("change",e=>setHistoryPage(Number(e.target.value)));

function renderMedicineReport(){
  const from=document.getElementById("medicineReportFrom").value;
  const to=document.getElementById("medicineReportTo").value;
  const rows=getHistory().filter(x=>x.date&&(!from||x.date>=from)&&(!to||x.date<=to)&&String(x.medicine||"").trim());
  const grouped=new Map();
  rows.forEach(x=>{
    const key=x.date+"||"+String(x.medicine).trim();
    if(!grouped.has(key))grouped.set(key,{date:x.date,medicine:String(x.medicine).trim(),patients:new Set(),visits:0,tablets:0});
    const item=grouped.get(key);
    item.patients.add(norm(x.reg));
    item.visits++;
    const qty=Number(x.tablets);
    if(Number.isFinite(qty))item.tablets+=qty;
  });
  const summary=[...grouped.values()].sort((a,b)=>b.date.localeCompare(a.date)||a.medicine.localeCompare(b.medicine));
  const total=summary.reduce((sum,x)=>sum+x.tablets,0);
  document.getElementById("medicineReportTotal").textContent=Number.isInteger(total)?String(total):total.toFixed(1);
  document.getElementById("medicineReportTable").innerHTML=summary.length?summary.map(x=>{
    const qty=Number.isInteger(x.tablets)?String(x.tablets):x.tablets.toFixed(1);
    return '<tr><td>'+esc(x.date)+'</td><td class="fw-semibold">'+esc(x.medicine)+'</td><td>'+x.patients.size+' patients / '+x.visits+' visits</td><td class="fw-bold">'+qty+'</td></tr>';
  }).join(""):'<tr><td colspan="4" class="text-center text-muted">No medicine records for selected dates.</td></tr>';
}

function renderDashboard(){
  const h=getHistory(), now=new Date(), ym=now.getFullYear()+"-"+String(now.getMonth()+1).padStart(2,"0"), month=h.filter(x=>String(x.date).slice(0,7)===ym);
  document.getElementById("statPatients").textContent=Object.keys(getAllPatients()).length;
  document.getElementById("statFollowups").textContent=h.length;
  document.getElementById("statMonth").textContent=month.length;
  document.getElementById("statPending").textContent=h.filter(x=>x.nextDate&&x.nextDate<localToday()&&!x.completed).length;
  renderMedicineReport();
}

function showDueAndOverdue(){
 const today=localToday(),h=getHistory(); const due=h.filter(x=>x.nextDate===today&&!x.completed); const overdue=h.filter(x=>x.nextDate&&x.nextDate<today&&!x.completed).sort((a,b)=>String(a.nextDate).localeCompare(String(b.nextDate)));
 document.getElementById("dueTodayPanel").style.display=due.length?"block":"none";document.getElementById("overduePanel").style.display=overdue.length?"block":"none";document.getElementById("dueTodayCount").textContent=due.length;document.getElementById("overdueCount").textContent=overdue.length;
 document.getElementById("dueTodayTable").innerHTML=due.map(x=>`<tr class="due-row"><td class="fw-bold">${esc(x.name)}</td><td>${esc(x.reg)}</td><td>${esc(x.nextDate)}</td><td><span class="badge bg-warning text-dark">Today</span></td><td><button class="btn btn-sm btn-primary me-1" data-open-reg="${esc(x.reg)}">Open</button><button class="btn btn-sm btn-success" onclick="completeFollowup(${x.id})">Done</button></td></tr>`).join("");
 document.getElementById("overdueTable").innerHTML=overdue.map(x=>{const n=daysBetween(x.nextDate,today);return `<tr class="overdue-row"><td class="fw-bold">${esc(x.name)}</td><td>${esc(x.reg)}</td><td>${esc(x.nextDate)}</td><td><span class="badge bg-danger">${n}d</span></td><td><button class="btn btn-sm btn-primary me-1" data-open-reg="${esc(x.reg)}">Open</button><button class="btn btn-sm btn-success" onclick="completeFollowup(${x.id})">Done</button></td></tr>`}).join("");
}
for (const tableId of ["dueTodayTable","overdueTable"]) {
  document.getElementById(tableId).addEventListener("click", e => {
    const button=e.target.closest("[data-open-reg]");
    if(button && isStaff()) loadPatient(button.dataset.openReg);
  });
}
window.completeFollowup=async function(id){if(!isStaff())return;const h=getHistory(),x=h.find(z=>z.id===id);if(!x)return;try{await writeVisit("complete",x);}catch(e){alert("Unable to update follow-up: "+e.message);return;}renderDashboard();showDueAndOverdue();renderHistory();updateEarlyFollowupAlert();alert("Follow-up marked as completed.");};

// Daily medicine report filters
document.getElementById("medicineReportFrom").value=localToday().slice(0,8)+"01";
document.getElementById("medicineReportTo").value=localToday();
document.getElementById("medicineReportApply").addEventListener("click",renderMedicineReport);

// Events
document.getElementById("followDate").value=localToday();
async function searchPatientFromDatabase(){
 if(!isStaff())return;
 const enteredReg=String(document.getElementById("regSearch").value||"").trim();
 clearSelectedPatient();
 const reg=canonicalReg(enteredReg);
 if(!validReg(reg)){alert("Enter a valid Registration No.");return;}
 const button=document.getElementById("getInfo");
 button.disabled=true;
 try{
  // Confirm the Supabase Auth session before querying protected patient data.
  let {data:sessionData,error:sessionError}=await supabase.auth.getSession();
  if(sessionError)throw new Error("Login session check failed: "+sessionError.message);
  let session=sessionData?.session;
  if(!session?.access_token){
   const refreshed=await supabase.auth.refreshSession();
   if(refreshed.error)throw new Error("Admin/Nurse login session expired. Please login again.");
   session=refreshed.data?.session;
  }
  if(!session?.access_token)throw new Error("Admin/Nurse login session nahi mila. Please login again.");
  const cached=findPatient(reg);
  const lookupRegs=[...new Set([enteredReg,reg,cached?.reg].filter(Boolean))];
  let patientRow=null;
  for(const lookupReg of lookupRegs){
   const {data,error}=await supabase.from("patients").select("*").eq("reg",lookupReg).maybeSingle();
   if(error)throw new Error("Patient database search failed: "+error.message);
   if(data){patientRow=data;break;}
  }
  if(!patientRow){
   document.getElementById("patientDetails").style.display="none";
   alert("Patient not found in database for Registration No.: "+enteredReg);
   return;
  }
  if(String(document.getElementById("regSearch").value||"").trim()!==enteredReg)return;
  patients[patientRow.reg]=patientFromRow(patientRow);
  const visitRows=await readAll(() => supabase.from("followups").select("*").eq("reg",patientRow.reg).order("visit_date",{ascending:false}).order("id",{ascending:false}));
  if(String(document.getElementById("regSearch").value||"").trim()!==enteredReg)return;
  historyCache=historyCache.filter(x=>norm(x.reg)!==norm(patientRow.reg)).concat((visitRows||[]).map(visitFromRow));
  loadPatient(patientRow.reg);
 }catch(err){console.error("Database patient search error:",err);alert(err.message||"Unable to fetch patient from database.");}
 finally{button.disabled=false;}
}
document.getElementById("regSearch").addEventListener("input",clearSelectedPatient);
document.getElementById("getInfo").addEventListener("click",searchPatientFromDatabase);
document.getElementById("regSearch").addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();searchPatientFromDatabase();}});
document.getElementById("addPatientBtn").addEventListener("click",()=>{if(!isStaff())return;document.getElementById("patientModalTitle").textContent="Add New Patient";document.getElementById("editOriginalReg").value="";document.getElementById("newPatientReg").value="";document.getElementById("newPatientName").value="";document.getElementById("newPatientFather").value="";document.getElementById("newPatientAddress").value="";document.getElementById("newPatientPhone").value="";bootstrap.Modal.getOrCreateInstance(document.getElementById("patientModal")).show();});
document.getElementById("savePatientBtn").addEventListener("click",async()=>{if(!isStaff())return;const reg=canonicalReg(document.getElementById("newPatientReg").value),name=document.getElementById("newPatientName").value.trim(),orig=document.getElementById("editOriginalReg").value.trim();if(!validReg(reg)||!name){alert("Please enter both Registration Number and Patient Name.");return;}if(!orig&&!findPatient(reg)){/* new record */}else if(!orig&&findPatient(reg)){alert("This Registration Number already exists.");return;}const patient={name,father:document.getElementById("newPatientFather").value.trim(),address:document.getElementById("newPatientAddress").value.trim(),phone:document.getElementById("newPatientPhone").value.trim()};try{if(orig){const {data,error}=await supabase.from("patients").update(patientToRow(reg,patient)).eq("reg",orig).select("reg").single();if(error)throw error;if(!data)throw new Error("Patient update was denied.");delete patients[orig];patients[reg]=patient;}else{await savePatientRemote(reg,patient);}}catch(e){alert("Unable to save patient: "+(e.message||"Database error"));return;}bootstrap.Modal.getOrCreateInstance(document.getElementById("patientModal")).hide();document.getElementById("regSearch").value=reg;loadPatient(reg);renderDashboard();});
// Read Excel .xlsx locally (ZIP + Office XML); no external upload or parser CDN.
function canonicalReg(value){
 const s=String(value??"").trim().replace(/\s*\/\s*/g,"/");
 return /^\d+\/\d{4}$/.test(s)?s.split("/")[0].padStart(5,"0")+"/"+s.split("/")[1]:s;
}
function validReg(value){
 return value.length>0&&value.length<=100&&!/[\u0000-\u001f<>"'\\]/.test(value)&&!["__proto__","prototype","constructor"].includes(value.toLowerCase());
}
function parseCSV(text){
 text=text.replace(/^\uFEFF/,"");
 const rows=[];let row=[],field="",quoted=false;
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(quoted){if(c==='"'&&text[i+1]==='"'){field+='"';i++;}else if(c==='"'){quoted=false;}else{field+=c;}}
  else if(c==='"'&&field===""){quoted=true;}
  else if(c===","){row.push(field);field="";}
  else if(c==="\n"||c==="\r"){if(c==="\r"&&text[i+1]==="\n")i++;row.push(field);rows.push(row);row=[];field="";}
  else field+=c;
 }
 if(quoted)throw Error("The CSV contains an unclosed quoted field.");
 if(field!==""||row.length){row.push(field);rows.push(row);}
 return rows;
}
function xmlDoc(text){
 const doc=new DOMParser().parseFromString(text,"application/xml");
 if(doc.getElementsByTagName("parsererror").length)throw Error("The Excel workbook contains invalid XML.");
 return doc;
}
function xmlEls(node,name){return Array.from(node.getElementsByTagNameNS("*",name));}
function xmlText(node,name){return xmlEls(node,name).map(x=>x.textContent||"").join("");}
async function readXlsxZip(buffer){
 const bytes=new Uint8Array(buffer),v=new DataView(buffer),entries=new Map();
 let eocd=-1;
 for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--){if(v.getUint32(i,true)===0x06054b50&&i+22+v.getUint16(i+20,true)===bytes.length){eocd=i;break;}}
 if(eocd<0)throw Error("Invalid .xlsx file. Save the workbook as Excel (.xlsx) and try again.");
 if(v.getUint16(eocd+4,true)||v.getUint16(eocd+6,true))throw Error("Split ZIP workbooks are not supported.");
 let p=v.getUint32(eocd+16,true),count=v.getUint16(eocd+10,true);
 if(count===65535||p===0xffffffff)throw Error("This workbook is too large.");
 const decoder=new TextDecoder();
 for(let i=0;i<count;i++){
  if(p+46>bytes.length||v.getUint32(p,true)!==0x02014b50)throw Error("Invalid Excel ZIP directory.");
  const flag=v.getUint16(p+8,true),method=v.getUint16(p+10,true),compressed=v.getUint32(p+20,true),size=v.getUint32(p+24,true);
  const nameLen=v.getUint16(p+28,true),extra=v.getUint16(p+30,true),comment=v.getUint16(p+32,true),offset=v.getUint32(p+42,true);
  if(p+46+nameLen+extra+comment>bytes.length)throw Error("Truncated Excel ZIP directory.");
  const path=decoder.decode(bytes.subarray(p+46,p+46+nameLen));
  entries.set(path,{flag,method,compressed,size,offset});p+=46+nameLen+extra+comment;
 }
 return async path=>{
  const z=entries.get(path);if(!z)throw Error("Workbook is missing "+path);
  if(z.flag&1)throw Error("Password-protected Excel workbooks are not supported.");
  if(z.size>32*1024*1024)throw Error("A worksheet is too large; split the workbook and import in batches.");
  if(z.offset+30>bytes.length||v.getUint32(z.offset,true)!==0x04034b50)throw Error("Invalid Excel ZIP entry.");
  const at=z.offset+30+v.getUint16(z.offset+26,true)+v.getUint16(z.offset+28,true);
  if(at+z.compressed>bytes.length)throw Error("Truncated Excel ZIP entry.");
  const raw=bytes.slice(at,at+z.compressed);let output;
  if(z.method===0)output=raw;
  else if(z.method===8){
   if(typeof DecompressionStream==="undefined")throw Error("Use an updated browser, or save the workbook as CSV.");
   const reader=new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
   const chunks=[];let total=0;
   try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>z.size||total>32*1024*1024)throw Error("Excel ZIP entry exceeds its declared size.");chunks.push(value);}}finally{await reader.cancel().catch(()=>{});}
   output=new Uint8Array(total);let pos=0;for(const chunk of chunks){output.set(chunk,pos);pos+=chunk.length;}
  }else throw Error("Unsupported Excel compression. Save as .xlsx again.");
  if(output.length!==z.size)throw Error("Invalid Excel ZIP entry size.");
  return decoder.decode(output);
 };
}
function colIndex(ref){
 const letters=/^[A-Z]+/i.exec(ref||"")?.[0]||"";let n=0;
 for(const c of letters.toUpperCase())n=n*26+c.charCodeAt(0)-64;
 return n?n-1:-1;
}
async function parseXlsx(buffer){
 const get=await readXlsxZip(buffer);
 const wb=xmlDoc(await get("xl/workbook.xml"));
 const sheet=xmlEls(wb,"sheet")[0];if(!sheet)throw Error("The workbook has no worksheet.");
 const rid=sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships","id")||sheet.getAttribute("r:id");
 const rels=xmlDoc(await get("xl/_rels/workbook.xml.rels"));
 const relationships=xmlEls(rels,"Relationship");
 function resolve(target){
  const segments=(target.startsWith("/")?target.slice(1):"xl/"+target).split("/");
  const result=[];for(const part of segments){if(part==="..")result.pop();else if(part&&part!==".")result.push(part);}
  return result.join("/");
 }
 const sheetRel=relationships.find(x=>x.getAttribute("Id")===rid);
 if(!sheetRel||sheetRel.getAttribute("TargetMode")==="External")throw Error("First worksheet cannot be opened.");
 const sharedRel=relationships.find(x=>(x.getAttribute("Type")||"").endsWith("/sharedStrings"));
 let strings=[];
 if(sharedRel)strings=xmlEls(xmlDoc(await get(resolve(sharedRel.getAttribute("Target")))),"si").map(x=>xmlText(x,"t"));
 const worksheet=xmlDoc(await get(resolve(sheetRel.getAttribute("Target"))));
 return xmlEls(worksheet,"row").map(row=>{
  const values=[];let pos=0;
  for(const c of xmlEls(row,"c")){
   const idx=colIndex(c.getAttribute("r"));if(idx>=0)pos=idx;
   const type=c.getAttribute("t");const raw=xmlText(c,"v");
   values[pos++]=type==="s"?(strings[Number(raw)]??""):type==="inlineStr"?xmlText(c,"t"):type==="e"?"":raw;
  }
  return values;
 });
}
const headerAliases={
 reg:["regno","reg","registrationno","registrationnumber","atfregno","atfreg","atfregistrationno","atfregistrationnumber","regnumber"],
 name:["name","patientname","fullname","nameofpatient"],
 father:["so","sonof","fathername","fathersname","father","parentage","parentsname","parentname","guardian","guardianname"],
 address:["address","residentialaddress","residence","patientaddress","permanentaddress"],
 phone:["phoneno","phone","phonenumber","mobileno","mobile","mobilenumber","contact","contactno","contactnumber","telephone"]
};
function normalizedHeader(v){return String(v??"").toLowerCase().replace(/[^a-z0-9]/g,"");}
function preparePatientImport(rows,existing){
 const headerAt=rows.findIndex((row,i)=>i<20&&row.some(v=>headerAliases.reg.includes(normalizedHeader(v)))&&row.some(v=>headerAliases.name.includes(normalizedHeader(v))));
 if(headerAt<0)throw Error("Required column headings not found. Use Reg No, Name, S/O, Address, Phone No.");
 const header=rows[headerAt].map(normalizedHeader),columns={};
 for(const [key,aliases] of Object.entries(headerAliases))columns[key]=header.findIndex(v=>aliases.includes(v));
 const known=new Set(Object.keys(existing).map(x=>norm(canonicalReg(x))));
 const records=Object.create(null);let duplicate=0,invalid=0,added=0;
 for(const row of rows.slice(headerAt+1)){
  if(!row.some(v=>String(v??"").trim()))continue;
  const read=key=>columns[key]>=0?String(row[columns[key]]??"").trim():"";
  const reg=canonicalReg(read("reg")),name=read("name"),key=norm(reg);
  if(!validReg(reg)||!name){invalid++;continue;}
  if(known.has(key)){duplicate++;continue;}
  known.add(key);records[reg]={name,father:read("father"),address:read("address"),phone:read("phone")};added++;
 }
 return {records,added,duplicate,invalid};
}
async function importPatientFile(file){
 if(!isStaff()||!file)return;
 const status=document.getElementById("patientImportStatus"),button=document.getElementById("importPatientsBtn");
 button.disabled=true;status.textContent="Reading file…";status.className="small text-muted mb-2";
 try{
  if(file.size>20*1024*1024)throw Error("Maximum file size is 20 MB. Split large files into batches.");
  const lower=file.name.toLowerCase();
  const rows=lower.endsWith(".xlsx")?await parseXlsx(await file.arrayBuffer()):lower.endsWith(".csv")?parseCSV(await file.text()):null;
  if(!rows)throw Error("Choose an Excel .xlsx or CSV file. Save older .xls files as .xlsx first.");
  if(!isStaff())return;
  const existing=getAllPatients(), result=preparePatientImport(rows,existing);
  if(result.added){
   const payload=Object.entries(result.records).map(([reg,p])=>patientToRow(reg,p));
   const { error } = await supabase.from("patients").upsert(payload,{onConflict:"reg",ignoreDuplicates:true});
   if(error)throw error;
   Object.assign(patients,result.records);renderDashboard();
  }
  status.className="small "+(result.added?"text-success":"text-warning-emphasis")+" mb-2";
  status.textContent=result.added+" patients imported · "+result.duplicate+" duplicates skipped · "+result.invalid+" invalid rows skipped.";
 }catch(e){status.className="small text-danger mb-2";status.textContent=e.message||"Import failed. No new data was saved.";}
 finally{button.disabled=false;document.getElementById("patientImportFile").value="";}
}
document.getElementById("importPatientsBtn").addEventListener("click",()=>{if(isStaff())document.getElementById("patientImportFile").click();});
document.getElementById("patientImportFile").addEventListener("change",e=>importPatientFile(e.target.files?.[0]));
document.getElementById("patientTemplateBtn").addEventListener("click",()=>{
 if(!isStaff())return;
 const url=URL.createObjectURL(new Blob(["Reg No,Name,S/O,Address,Phone No\r\n"],{type:"text/csv;charset=utf-8"}));
 const link=document.createElement("a");link.href=url;link.download="ATF_Patient_Import_Template.csv";link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
});

function isSundayDate(dateStr) {
  if (!dateStr) return false;
  const d = new Date(dateStr + "T00:00:00");
  return !isNaN(d) && d.getDay() === 0;
}

function checkSundayOnNextDate() {
  const nextEl = document.getElementById("nextFollowDate");
  const warnEl = document.getElementById("sundayWarning");
  const submitBtn = document.querySelector('#followupForm button[type="submit"]');
  const val = nextEl.value;
  if (isSundayDate(val)) {
    nextEl.classList.add("is-invalid", "border-danger");
    warnEl.style.display = "block";
    warnEl.innerHTML = `<i class="bi bi-exclamation-octagon-fill me-1"></i> The selected next follow-up date (${val}) falls on a Sunday! Entry is disabled on Sundays — please select another Next Follow-up Date.`;
    if (submitBtn) submitBtn.disabled = true;
    return true;
  } else {
    nextEl.classList.remove("is-invalid", "border-danger");
    warnEl.style.display = "none";
    warnEl.innerHTML = "";
    if (submitBtn) submitBtn.disabled = false;
    return false;
  }
}

function calculateAutoNextFollowup() {
  const baseDateStr = document.getElementById("followDate").value || localToday();
  const tabs = parseFloat(document.getElementById("tabletsTaken").value);
  const dose = parseFloat(document.getElementById("dailyDosage").value);
  if (!baseDateStr || !Number.isFinite(tabs) || !Number.isFinite(dose) || tabs <= 0 || dose <= 0) {
    document.getElementById("nextFollowDate").value = "";
    checkSundayOnNextDate();
    return;
  }
  const daysSupply = Math.floor(tabs / dose);
  const d = new Date(baseDateStr + "T00:00:00");
  d.setDate(d.getDate() + daysSupply);
  const nextStr = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  document.getElementById("nextFollowDate").value = nextStr;
  checkSundayOnNextDate();
}

document.getElementById("followDate").addEventListener("change", ()=>{
 calculateAutoNextFollowup();
 updateEarlyFollowupAlert();
});
document.getElementById("tabletsTaken").addEventListener("input", calculateAutoNextFollowup);
document.getElementById("dailyDosage").addEventListener("input", calculateAutoNextFollowup);
document.getElementById("nextFollowDate").addEventListener("change", checkSundayOnNextDate);

document.getElementById("followupForm").addEventListener("submit",async e=>{
  e.preventDefault();
  if(!isStaff())return;
  if(!e.currentTarget.reportValidity())return;
  if (checkSundayOnNextDate()) {
    alert("Follow-up entry is disabled on Sundays! Please select Monday or another working day.");
    return;
  }
  const p=findPatient(document.getElementById("regNo").value);
  if(!p){alert("Please search or add a valid patient first.");return;}
  const date=document.getElementById("followDate").value||localToday();
  const tablets=document.getElementById("tabletsTaken").value.trim();
  const dosage=document.getElementById("dailyDosage").value.trim();
  const newVisit={id:Date.now(),reg:p.reg,name:p.name||"",date,medicine:document.getElementById("prescribedMedicine").value,tablets,dosage,advice:document.getElementById("advice").value.trim(),nextDate:document.getElementById("nextFollowDate").value||"",completed:false};
  try{await writeVisit("insert",newVisit);}catch(err){alert("Unable to save follow-up: "+err.message);return;}renderHistory();renderDashboard();showDueAndOverdue();loadPatient(p.reg);alert("Follow-up registered successfully.");
});
document.getElementById("listBtn").addEventListener("click",openPatientHistory);



let editingVisitId=null, editingSnapshot=null;
const ev=id=>document.getElementById(id);
function refreshVisitViews(){const filter=historyFilter;const reg=ev('regNo').value;if(reg){const h=getHistory().filter(x=>norm(x.reg)===norm(reg)).sort((a,b)=>String(b.date).localeCompare(String(a.date)));ev('detailLastDate').textContent=h[0]?.date||'No previous follow-up';}renderHistory(filter);renderDashboard();showDueAndOverdue();updateEarlyFollowupAlert();}
function editVisit(id){if(!isStaff())return;const x=getHistory().find(z=>z.id===id);if(!x)return;editingVisitId=id;editingSnapshot=JSON.stringify(x);ev('editVisitPatient').textContent=x.reg+' — '+x.name;ev('editDate').value=x.date;ev('editMedicine').innerHTML=ev('prescribedMedicine').innerHTML;const rawMed=String(x.medicine||x.accompanied||'').trim();const med=rawMed==='-'?'':rawMed;if(med&&!Array.from(ev('editMedicine').options).some(o=>o.value===med))ev('editMedicine').add(new Option(med,med));ev('editMedicine').value=med;ev('editTabs').value=x.tablets||'';ev('editDose').value=x.dosage||'';ev('editAdvice').value=x.advice||'';if(x.nextDate){ev('editNext').value=x.nextDate;validateEditNext();}else{calcEditNext();}bootstrap.Modal.getOrCreateInstance(ev('visitEditModal')).show();}
function calcEditNext(){const date=ev('editDate').value,t=Number(ev('editTabs').value),d=Number(ev('editDose').value);ev('editNext').value='';ev('editWarning').textContent='';if(!date||t<=0||d<=0)return false;const n=new Date(date+'T00:00:00');n.setDate(n.getDate()+Math.floor(t/d));if(!Number.isFinite(n.getTime()))return false;ev('editNext').value=n.getFullYear()+'-'+String(n.getMonth()+1).padStart(2,'0')+'-'+String(n.getDate()).padStart(2,'0');return validateEditNext();}
function validateEditNext(){ev('editWarning').textContent='';if(isSundayDate(ev('editNext').value)){ev('editWarning').textContent='Next follow-up falls on Sunday. Select another next follow-up date.';return false;}if(!ev('editNext').value){ev('editWarning').textContent='Please select a next follow-up date.';return false;}return true;}
ev('editNext').addEventListener('change',validateEditNext);
['editDate','editTabs','editDose'].forEach(id=>ev(id).addEventListener('input',calcEditNext));
ev('visitEditForm').addEventListener('submit',async e=>{e.preventDefault();if(!isStaff())return;if(!e.currentTarget.reportValidity()||!validateEditNext())return;const h=getHistory(),i=h.findIndex(z=>z.id===editingVisitId);if(i<0||JSON.stringify(h[i])!==editingSnapshot){alert('Record changed. Reopen the entry.');return;}h[i]={...h[i],date:ev('editDate').value,medicine:ev('editMedicine').value,tablets:ev('editTabs').value,dosage:ev('editDose').value,advice:ev('editAdvice').value.trim(),nextDate:ev('editNext').value};try{await writeVisit("edit",h[i]);}catch(e){alert('Unable to save changes: '+e.message);return;}bootstrap.Modal.getOrCreateInstance(ev('visitEditModal')).hide();refreshVisitViews();});
async function deleteVisit(id){if(!isStaff())return;const h=getHistory(),i=h.findIndex(z=>z.id===id);if(i<0)return;if(!confirm('Delete this follow-up dated '+h[i].date+'? This will not delete the patient registration.'))return;const latest=getHistory(),j=latest.findIndex(z=>z.id===id);if(j<0||JSON.stringify(latest[j])!==JSON.stringify(h[i])){alert('Record changed. Please try again.');return;}try{await writeVisit("delete",latest[j]);}catch(e){alert('Unable to delete record: '+e.message);return;}refreshVisitViews();}

window.editVisit=editVisit;
window.deleteVisit=deleteVisit;

function staffStart(){renderDashboard();renderHistory();showDueAndOverdue();
const due=getHistory().filter(x=>x.nextDate===localToday()&&!x.completed);if(due.length){const list=due.map(x=>`<li class="list-group-item d-flex justify-content-between align-items-center"><strong>${esc(x.name)}</strong><span class="badge bg-primary rounded-pill">${esc(x.reg)}</span></li>`).join("");document.getElementById("morningDueList").innerHTML=list;bootstrap.Modal.getOrCreateInstance(document.getElementById("morningDueModal")).show();}}

ev('staffLoginForm').addEventListener('submit',async e=>{
  e.preventDefault();
  const requestedRole=new FormData(e.currentTarget).get('loginRole');
  const roleEmails={
    admin: import.meta.env.VITE_ADMIN_EMAIL || "irfan@atfskmis.in",
    nurse: import.meta.env.VITE_NURSE_EMAIL || "khusbhoo@atfskims.in"
  };
  const email=roleEmails[requestedRole];
  if(!email || !["admin","nurse"].includes(requestedRole)){ev("loginError").textContent="Select Admin or Nurse.";return;}
  if(configurationError){ev("loginError").textContent=configurationError;return;}
  const password=ev('staffPassword').value;
  ev('loginError').textContent='';
  const submit=e.currentTarget.querySelector('button[type="submit"]');
  submit.disabled=true;
  try {
    const {data:authData,error:authError}=await supabase.auth.signInWithPassword({email,password});
    if(authError)throw authError;
    supabaseUser=authData.user;
    const {data:profile,error:profileError}=await supabase.from('profiles').select('role,display_name').eq('id',supabaseUser.id).single();
    if(profileError)throw new Error('Staff role is not configured. Ask the system administrator to assign an Admin or Nurse role.');
    if(!['admin','nurse'].includes(profile.role))throw new Error('This account does not have portal access.');
    if(requestedRole!==profile.role)throw new Error('Choose the role assigned to this staff account.');
    staffRole=profile.role;
    await loadRemoteData();
    ev('staffLoginForm').reset();
    ev('loginError').textContent='';
    ev('staffLogin').hidden=true;
    ev('staffApp').hidden=false;
    ev('staffBadge').textContent=profile.display_name || (staffRole==='admin'?'Admin':'Nurse');
    ev('adminPatientActions').hidden=!isStaff();
    ev('patientImportStatus').hidden=!isStaff();
    staffStart();
  } catch(err) {
    await supabase.auth.signOut().catch(()=>{});
    clearStaffState();
    ev('loginError').textContent=err.message||'Sign-in failed. Check your credentials and staff role.';
  } finally { submit.disabled=false; }
});
ev('togglePassword').addEventListener('click',()=>{const p=ev('staffPassword'),show=p.type==='password';p.type=show?'text':'password';ev('togglePassword').setAttribute('aria-label',show?'Hide password':'Show password');ev('togglePassword').innerHTML=show?'<i class="bi bi-eye-slash"></i>':'<i class="bi bi-eye"></i>';});
function clearStaffState(){
  staffRole=null;supabaseUser=null;historyCache=[];
  for(const key of Object.keys(patients)) delete patients[key];
  ev('staffApp').hidden=true;ev('staffLogin').hidden=false;
}
ev('staffLogout').addEventListener('click',async()=>{
  const {error}=await supabase.auth.signOut();
  if(error){alert("Sign-out failed. Try again.");return;}
  clearStaffState();location.reload();
});
if(configurationError){ev('loginError').textContent=configurationError;ev('staffLoginForm').querySelector('button[type=submit]').disabled=true;}
else supabase.auth.getSession().then(async ({data,error})=>{
  if(error)throw error;
  if(data.session){
    const {data:profile}=await supabase.from('profiles').select('role,display_name').eq('id',data.session.user.id).single();
    if(profile&&['admin','nurse'].includes(profile.role)){
      try{supabaseUser=data.session.user;staffRole=profile.role;await loadRemoteData();ev('staffLogin').hidden=true;ev('staffApp').hidden=false;ev('staffBadge').textContent=profile.display_name||(staffRole==='admin'?'Admin':'Nurse');ev('adminPatientActions').hidden=!isStaff();ev('patientImportStatus').hidden=!isStaff();staffStart();}
      catch(err){clearStaffState();await supabase.auth.signOut();ev("loginError").textContent="Unable to load portal data. Please sign in again.";}
    } else { await supabase.auth.signOut(); }
  }
}).catch(()=>{clearStaffState();ev("loginError").textContent="Unable to restore staff session. Please sign in again.";});
