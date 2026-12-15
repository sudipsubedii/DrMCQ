export function createAdminModule(ctx) {
const importQueue=[];
let adminEventsBound=false;
let isUploading=false;
let aiLibraryState={level:"programmes",program:"",year:0,subject:"",topic:"",offset:0,hasMore:false};
let aiLibraryRenderRun=0;
const MAX_FILES=30,MAX_FILE_BYTES=20*1024*1024,MAX_TOTAL_BYTES=100*1024*1024;
function programLabel(p){return ({MBBS:"MBBS",BDS:"BDS",BSC_NURSING:"B.Sc. Nursing",BMLT:"BMLT / B.Sc. Laboratory Medicine",BPT:"BPT"})[p]||p;}
function normalizeProgram(v){const raw=String(v||"").trim().toUpperCase();if(/B\.?\s*SC\.?\s*NURSING/.test(raw)||raw.replace(/[^A-Z]/g,"")==="BSCNURSING")return "BSC_NURSING";const p=raw.replace(/[.\s-]+/g,"_");return p==="BSCNURSING"?"BSC_NURSING":p;}
function setAdminTab(tab){
 const valid=["upload","manager","ai-library"].includes(tab)?tab:"upload";
 ctx.$("#adminUploadPanel").classList.toggle("hidden",valid!=="upload");
 ctx.$("#adminManagerPanel").classList.toggle("hidden",valid!=="manager");
 ctx.$("#adminAiLibraryPanel").classList.toggle("hidden",valid!=="ai-library");
 ctx.$$("#adminTabButtons [data-admin-tab]").forEach(b=>{const active=b.dataset.adminTab===valid;b.classList.toggle("active",active);b.setAttribute("aria-selected",String(active));});
 if(valid==="manager")renderUploadedFiles();
 if(valid==="ai-library")renderAiLibrary();
}
function resetAiLibraryFolders(){
 aiLibraryState={level:"programmes",program:"",year:0,subject:"",topic:"",offset:0,hasMore:false};
}
function aiLibraryNode(tag,className,text){
 const node=document.createElement(tag);
 if(className)node.className=className;
 if(text!==undefined)node.textContent=String(text);
 return node;
}
function renderAiLibraryBreadcrumbs(){
 const host=ctx.$("#aiLibraryBreadcrumbs");
 if(!host)return;
 host.replaceChildren();
 const crumbs=[{label:"All programmes",level:"programmes"}];
 if(aiLibraryState.program)crumbs.push({label:programLabel(aiLibraryState.program),level:"years"});
 if(aiLibraryState.year)crumbs.push({label:"Year "+aiLibraryState.year,level:"subjects"});
 if(aiLibraryState.subject)crumbs.push({label:aiLibraryState.subject,level:"topics"});
 if(aiLibraryState.topic)crumbs.push({label:aiLibraryState.topic,level:"questions"});
 crumbs.forEach((crumb,index)=>{
  if(index){
   const sep=aiLibraryNode("span","ai-library-crumb-separator","›");
   host.append(sep);
  }
  const button=aiLibraryNode("button","ai-library-crumb",crumb.label);
  button.type="button";
  button.dataset.aiCrumb=crumb.level;
  button.disabled=index===crumbs.length-1;
  host.append(button);
 });
}
function renderAiFolderCards(rows){
 const host=ctx.$("#aiLibraryList");
 host.replaceChildren();
 const level=aiLibraryState.level;
 let current=rows;
 if(level==="years")current=rows.filter(row=>row.program===aiLibraryState.program);
 if(level==="subjects")current=rows.filter(row=>row.program===aiLibraryState.program&&Number(row.year)===Number(aiLibraryState.year));
 if(level==="topics")current=rows.filter(row=>row.program===aiLibraryState.program&&Number(row.year)===Number(aiLibraryState.year)&&row.subject===aiLibraryState.subject);
 let folders=[];
 if(level==="programmes"){
  const groups=new Map();
  current.forEach(row=>{const key=row.program;if(!key)return;if(!groups.has(key))groups.set(key,{key,label:programLabel(key),total:0,unreviewed:0,approved:0,rejected:0});const item=groups.get(key);["total","unreviewed","approved","rejected"].forEach(k=>item[k]+=Number(row[k])||0)});
  folders=[...groups.values()].sort((a,b)=>a.label.localeCompare(b.label));
 }else if(level==="years"){
  const groups=new Map();
  current.forEach(row=>{const key=Number(row.year);if(!key)return;if(!groups.has(key))groups.set(key,{key,label:"Year "+key,total:0,unreviewed:0,approved:0,rejected:0});const item=groups.get(key);["total","unreviewed","approved","rejected"].forEach(k=>item[k]+=Number(row[k])||0)});
  folders=[...groups.values()].sort((a,b)=>Number(a.key)-Number(b.key));
 }else if(level==="subjects"){
  const groups=new Map();
  current.forEach(row=>{const key=row.subject;if(!key)return;if(!groups.has(key))groups.set(key,{key,label:key,total:0,unreviewed:0,approved:0,rejected:0});const item=groups.get(key);["total","unreviewed","approved","rejected"].forEach(k=>item[k]+=Number(row[k])||0)});
  folders=[...groups.values()].sort((a,b)=>a.label.localeCompare(b.label));
 }else{
  folders=current.map(row=>({key:row.topic,label:row.topic,total:Number(row.total)||0,unreviewed:Number(row.unreviewed)||0,approved:Number(row.approved)||0,rejected:Number(row.rejected)||0})).sort((a,b)=>a.label.localeCompare(b.label));
 }
 if(!folders.length){
  const empty=aiLibraryNode("div","empty-state",ctx.$("#aiLibrarySearch")?.value.trim()?"No matching folders or explanations were found.":"There are no explanations in this folder yet.");
  host.append(empty);return;
 }
 const grid=aiLibraryNode("div","ai-library-folder-grid");
 folders.forEach(folder=>{
  const button=aiLibraryNode("button","ai-library-folder");
  button.type="button";
  button.dataset.aiFolder=String(folder.key);
  const icon=aiLibraryNode("span","ai-library-folder-icon","▰");
  const copy=aiLibraryNode("span","ai-library-folder-copy");
  const title=aiLibraryNode("strong","",folder.label);
  const meta=aiLibraryNode("small","",folder.total+" explanation"+(folder.total===1?"":"s"));
  const pending=aiLibraryNode("small","ai-library-folder-pending",folder.unreviewed+" published, not reviewed");
  copy.append(title,meta,pending);
  const count=aiLibraryNode("span","ai-library-folder-count",String(folder.total));
  const arrow=aiLibraryNode("span","ai-library-folder-arrow","›");
  button.append(icon,copy,count,arrow);
  grid.append(button);
 });
 host.append(grid);
}
function renderAiExplanationCard(item){
 const card=aiLibraryNode("article","ai-explanation-card");
 card.dataset.explanationId=item.explanationId;
 const header=aiLibraryNode("div","ai-explanation-card-head");
 const identity=aiLibraryNode("div","ai-explanation-identity");
 const scope=aiLibraryNode("small","",[programLabel(item.program),"Year "+item.year,item.subject,item.topic].filter(Boolean).join(" · "));
 const model=aiLibraryNode("small","",String(item.model||"Workers AI")+" · "+String(item.createdAt||"").replace("T"," ").slice(0,16));
 identity.append(scope,model);
 const badge=aiLibraryNode("span","ai-review-badge",item.verificationStatus==="approved"?"Admin reviewed":item.verificationStatus==="rejected"?"Withdrawn":"AI-published");
 badge.dataset.status=item.verificationStatus;
 header.append(identity,badge);
 const question=aiLibraryNode("h4","ai-explanation-question",item.question||"Question text unavailable.");
 const options=aiLibraryNode("ol","ai-explanation-options");
 (Array.isArray(item.options)?item.options:[]).forEach((option,index)=>{
  const optionRow=aiLibraryNode("li","",String.fromCharCode(65+index)+". "+option);
  if(index===Number(item.correctOption))optionRow.classList.add("is-correct");
  options.append(optionRow);
 });
 const answer=aiLibraryNode("p","ai-explanation-correct","Stored answer: "+(item.correctAnswer||"Option "+String.fromCharCode(65+(Number(item.correctOption)||0))));
 const explanation=aiLibraryNode("div","ai-explanation-content",item.text||"No explanation text was saved.");
 const reportPanel=aiLibraryNode("section","ai-student-reports");
 const reportHeading=aiLibraryNode("strong","","Student reports ("+(Number(item.reportCount)||0)+")");
 reportPanel.append(reportHeading);
 (Array.isArray(item.reports)?item.reports:[]).forEach(report=>{
  const reportRow=aiLibraryNode("div","ai-student-report");
  const reasonLabel=({incorrect:"Incorrect or misleading",unclear:"Unclear explanation",unsafe:"Potentially unsafe"})[report.reason]||String(report.reason||"Student report");
  const reason=aiLibraryNode("strong","",reasonLabel);
  reportRow.append(reason);
  if(report.details)reportRow.append(aiLibraryNode("p","",report.details));
  const date=String(report.createdAt||"").replace("T"," ").slice(0,16);
  if(date)reportRow.append(aiLibraryNode("small","",date));
  reportPanel.append(reportRow);
 });
 if(!item.reports?.length)reportPanel.append(aiLibraryNode("small","","No report details were returned."));
 const editPanel=aiLibraryNode("div","ai-explanation-edit hidden");
 const editLabel=aiLibraryNode("label","ai-explanation-edit-label","Edit the explanation text");
 const editor=document.createElement("textarea");editor.className="ai-explanation-edit-input";editor.dataset.aiEditText="true";editor.rows=8;editor.maxLength=5000;editor.value=String(item.text||"");editor.setAttribute("aria-label","Edit Dr Saab explanation text");
 editLabel.append(editor);
 const editActions=aiLibraryNode("div","ai-explanation-review-actions");
 const saveEdit=aiLibraryNode("button","button button-primary","Save edit");saveEdit.type="button";saveEdit.dataset.aiSaveEdit="true";
 const cancelEdit=aiLibraryNode("button","button button-outline","Cancel");cancelEdit.type="button";cancelEdit.dataset.aiCancelEdit="true";
 editActions.append(saveEdit,cancelEdit);editPanel.append(editLabel,editActions);
 const footer=aiLibraryNode("div","ai-explanation-card-footer");
 footer.append(aiLibraryNode("small","", "Question fingerprint: "+String(item.questionHash||"").slice(0,16)+"…"));
 const actions=aiLibraryNode("div","ai-explanation-review-actions");
 const edit=aiLibraryNode("button","button button-outline","Edit explanation");edit.type="button";edit.dataset.aiEdit="true";actions.append(edit);
 const approve=aiLibraryNode("button","button button-primary","Approve & keep visible");approve.type="button";approve.dataset.aiReview="approved";actions.append(approve);
 const withdraw=aiLibraryNode("button","button button-outline","Withdraw");withdraw.type="button";withdraw.dataset.aiReview="rejected";actions.append(withdraw);
 footer.append(actions);
 card.append(header,question,options,answer,explanation,reportPanel,editPanel,footer);
 return card;
}
async function renderAiLibrary({append=false}={}){
 const host=ctx.$("#aiLibraryList");
 if(!host)return;
 const renderRun=++aiLibraryRenderRun;
 const status=ctx.$("#aiLibraryStatusFilter")?.value||"reported";
 const query=ctx.$("#aiLibrarySearch")?.value||"";
 renderAiLibraryBreadcrumbs();
 const hint=ctx.$("#aiLibraryFolderHint");
 if(hint){
  const labels={
   programmes:"Browse programmes. Open MBBS, BDS or another course to see its years.",
   years:"Programme: "+programLabel(aiLibraryState.program)+" · Choose an academic year.",
   subjects:programLabel(aiLibraryState.program)+" · Year "+aiLibraryState.year+" · Choose a subject.",
   topics:programLabel(aiLibraryState.program)+" · Year "+aiLibraryState.year+" · "+aiLibraryState.subject+" · Choose a topic.",
   questions:programLabel(aiLibraryState.program)+" · Year "+aiLibraryState.year+" · "+aiLibraryState.subject+" · "+aiLibraryState.topic
  };
  hint.textContent=labels[aiLibraryState.level]||labels.programmes;
 }
 if(!append){
  host.replaceChildren();
  host.append(aiLibraryNode("div","empty-state",aiLibraryState.level==="questions"?"Loading explanations in this topic…":"Loading library folders…"));
 }
 try{
  const isTopic=aiLibraryState.level==="questions";
  const result=await ctx.listAiExplanations({
   status,query,limit:30,offset:append?aiLibraryState.offset:0,
   program:aiLibraryState.program,year:aiLibraryState.year,
   subject:aiLibraryState.subject,topic:aiLibraryState.topic
  });
  if(renderRun!==aiLibraryRenderRun)return;
  const summary=result.summary||{};
  [["#aiCountTotal","total"],["#aiCountPending","unreviewed"],["#aiCountApproved","approved"],["#aiCountRejected","rejected"],["#aiCountReported","reported"]].forEach(([selector,key])=>{const node=ctx.$(selector);if(node)node.textContent=String(Number(summary[key])||0)});
  if(!isTopic){
   renderAiFolderCards(Array.isArray(result.folders)?result.folders:[]);
   return;
  }
  if(!append)host.replaceChildren();
  const rows=Array.isArray(result.explanations)?result.explanations:[];
  rows.forEach(item=>host.append(renderAiExplanationCard(item)));
  aiLibraryState.offset=(Number(result.offset)||0)+rows.length;
  aiLibraryState.hasMore=result.hasMore===true;
  if(!rows.length&&!append)host.append(aiLibraryNode("div","empty-state",query?"No explanations match this search in this topic.":"No explanations are saved in this topic yet."));
  const oldMore=host.querySelector("[data-ai-load-more]");
  oldMore?.remove();
  if(aiLibraryState.hasMore){
   const more=aiLibraryNode("button","button button-outline ai-library-load-more","Load more Dr Saab explanations");
   more.type="button";more.dataset.aiLoadMore="true";
   host.append(more);
  }
 }catch(error){
  if(renderRun!==aiLibraryRenderRun)return;
  if(!append){
   host.replaceChildren();
   host.append(aiLibraryNode("div","empty-state",error.message||"Could not load the Dr Saab explanation library."));
  }else{
   const more=host.querySelector("[data-ai-load-more]");
   if(more){more.disabled=false;more.textContent="Retry loading more";}
   host.append(aiLibraryNode("div","empty-state",error.message||"Could not load more Dr Saab explanations."));
  }
 }
}

function bindAdminEvents(){
 if(adminEventsBound)return;adminEventsBound=true;
 ctx.$$("#adminTabButtons [data-admin-tab]").forEach(b=>b.addEventListener("click",()=>setAdminTab(b.dataset.adminTab)));
 const queue=ctx.$("#uploadQueueList");
 queue.addEventListener("change",e=>{
  const row=e.target.closest("[data-queue-index]");if(!row)return;
  const item=importQueue[Number(row.dataset.queueIndex)];if(!item)return;
  const field=e.target.dataset.routeField;if(!field)return;
  item.route[field]=e.target.value;
  if(field==="program"){
   const years=Object.keys(ctx.curriculum[item.route.program]||{}).sort((a,b)=>Number(a)-Number(b));
   if(!years.includes(item.route.year))item.route.year=years[0]||"";
  }
  if(field==="program"||field==="year"){
   const subjects=Object.keys(ctx.curriculum[item.route.program]?.[item.route.year]||{});
   if(!subjects.includes(item.route.subject))item.route.subject=subjects[0]||"";
  }
  renderUploadQueue();
 });
 queue.addEventListener("input",e=>{
  if(e.target.dataset.routeField!=="topic")return;
  const row=e.target.closest("[data-queue-index]");if(!row)return;
  const item=importQueue[Number(row.dataset.queueIndex)];if(!item)return;
  item.route.topic=e.target.value;const target=row.querySelector("[data-route-preview]");
  if(target)target.textContent=routeLabel(item.route);updatePublishButton();
 });
 queue.addEventListener("click",e=>{
  const b=e.target.closest("[data-queue-action]");if(!b||isUploading)return;
  const row=b.closest("[data-queue-index]");if(!row)return;
  if(b.dataset.queueAction==="remove"){importQueue.splice(Number(row.dataset.queueIndex),1);renderUploadQueue();}
 });
 ctx.$("#clearUploadQueue").addEventListener("click",()=>{
  if(isUploading)return;
  for(let i=importQueue.length-1;i>=0;i--)if(importQueue[i].status==="published")importQueue.splice(i,1);
  renderUploadQueue();
 });
 const aiSearch=ctx.$("#aiLibrarySearch");
 const aiFilter=ctx.$("#aiLibraryStatusFilter");
 let aiSearchTimer=null;
 aiSearch?.addEventListener("input",()=>{
  clearTimeout(aiSearchTimer);
  aiSearchTimer=setTimeout(()=>{resetAiLibraryFolders();renderAiLibrary();},250);
 });
 aiFilter?.addEventListener("change",()=>{resetAiLibraryFolders();renderAiLibrary();});
 ctx.$("#refreshAiLibrary")?.addEventListener("click",()=>renderAiLibrary());
 ctx.$("#aiLibraryBreadcrumbs")?.addEventListener("click",event=>{
  const crumb=event.target.closest("[data-ai-crumb]");
  if(!crumb)return;
  const level=crumb.dataset.aiCrumb;
  if(level==="programmes")resetAiLibraryFolders();
  else if(level==="years"){aiLibraryState.level="years";aiLibraryState.year=0;aiLibraryState.subject="";aiLibraryState.topic="";}
  else if(level==="subjects"){aiLibraryState.level="subjects";aiLibraryState.subject="";aiLibraryState.topic="";}
  else if(level==="topics"){aiLibraryState.level="topics";aiLibraryState.topic="";}
  else if(level==="questions")aiLibraryState.level="questions";
  aiLibraryState.offset=0;renderAiLibrary();
 });
 ctx.$("#aiLibraryList")?.addEventListener("click",async event=>{
  const crumb=event.target.closest("[data-ai-crumb]");
  if(crumb){
   const level=crumb.dataset.aiCrumb;
   if(level==="programmes")resetAiLibraryFolders();
   else if(level==="years"){aiLibraryState.level="years";aiLibraryState.year=0;aiLibraryState.subject="";aiLibraryState.topic="";}
   else if(level==="subjects"){aiLibraryState.level="subjects";aiLibraryState.subject="";aiLibraryState.topic="";}
   else if(level==="topics"){aiLibraryState.level="topics";aiLibraryState.topic="";}
   else if(level==="questions")aiLibraryState.level="questions";
   aiLibraryState.offset=0;renderAiLibrary();return;
  }
  const folder=event.target.closest("[data-ai-folder]");
  if(folder){
   const key=folder.dataset.aiFolder;
   if(aiLibraryState.level==="programmes"){aiLibraryState.program=key;aiLibraryState.level="years";}
   else if(aiLibraryState.level==="years"){aiLibraryState.year=Number(key);aiLibraryState.level="subjects";}
   else if(aiLibraryState.level==="subjects"){aiLibraryState.subject=key;aiLibraryState.level="topics";}
   else if(aiLibraryState.level==="topics"){aiLibraryState.topic=key;aiLibraryState.level="questions";}
   aiLibraryState.offset=0;aiLibraryState.hasMore=false;renderAiLibrary();return;
  }
  const more=event.target.closest("[data-ai-load-more]");
  if(more){more.disabled=true;more.textContent="Loading…";await renderAiLibrary({append:true});return;}
  const card=event.target.closest("[data-explanation-id]");
  if(!card)return;
  const explanationId=card.dataset.explanationId;
  const editButton=event.target.closest("[data-ai-edit]");
  if(editButton){
   const panel=card.querySelector(".ai-explanation-edit");
   panel?.classList.toggle("hidden");
   panel?.querySelector("[data-ai-edit-text]")?.focus();
   return;
  }
  const cancelEdit=event.target.closest("[data-ai-cancel-edit]");
  if(cancelEdit){card.querySelector(".ai-explanation-edit")?.classList.add("hidden");return;}
  const saveEdit=event.target.closest("[data-ai-save-edit]");
  if(saveEdit){
   const editor=card.querySelector("[data-ai-edit-text]");
   const text=editor?.value?.trim()||"";
   if(text.length<30||text.length>5000){ctx.showToast("The edited explanation must contain between 30 and 5,000 characters.");editor?.focus();return;}
   saveEdit.disabled=true;saveEdit.textContent="Saving…";
   try{
    await ctx.editAiExplanation(explanationId,text);
    ctx.showToast("Dr Saab explanation updated. It remains visible to students unless you withdraw it.");
    await renderAiLibrary();
   }catch(error){ctx.showToast(error.message||"Could not save this explanation.");saveEdit.disabled=false;saveEdit.textContent="Save edit";}
   return;
  }
  const button=event.target.closest("[data-ai-review]");
  if(!button)return;
  const status=button.dataset.aiReview;
  if(!["approved","rejected"].includes(status))return;
  if(status==="rejected"&&!confirm("Withdraw this explanation from student access? Students will no longer see it. Continue?"))return;
  button.disabled=true;button.textContent=status==="approved"?"Approving…":"Withdrawing…";
  try{
   await ctx.reviewAiExplanation(explanationId,status);
   ctx.showToast(status==="approved"?"Reported explanation approved.":"Reported explanation withdrawn from students.");
   await renderAiLibrary();
  }catch(error){ctx.showToast(error.message||"Could not update this explanation.");button.disabled=false;button.textContent=status==="approved"?"Approve & keep visible":"Withdraw";}
 });
 const aiCheckButton=ctx.$("#checkAiLibraryBtn");
 const aiStatus=ctx.$("#aiLibraryStatus");
 aiCheckButton?.addEventListener("click",async()=>{
  if(aiCheckButton.disabled)return;
  aiCheckButton.disabled=true;aiCheckButton.textContent="Checking…";
  aiStatus.textContent="Checking the Preview Worker, D1 binding and required tables…";
  aiStatus.dataset.state="checking";
  try{
   const result=await ctx.checkAiLibrary();
   if(result.ok){
    aiStatus.textContent="Connected. D1 is reachable and all six AI library tables are present.";
    aiStatus.dataset.state="success";
    aiCheckButton.textContent="Connection verified";
   }else{
    const missing=Array.isArray(result.missingTables)?result.missingTables:[];
    aiStatus.textContent=missing.length?"D1 is reachable, but tables are missing: "+missing.join(", "):"D1 responded, but its AI library configuration row is missing.";
    aiStatus.dataset.state="warning";
    aiCheckButton.textContent="Check again";
   }
  }catch(error){
   aiStatus.textContent=error.message||"Could not verify the D1 connection. Check the Preview binding and registered-device access.";
   aiStatus.dataset.state="error";
   aiCheckButton.textContent="Retry connection";
  }finally{aiCheckButton.disabled=false;}
 });
 ctx.$("#managerSearch").addEventListener("input",renderUploadedFiles);
 ctx.$("#refreshUploads").addEventListener("click",async()=>{const button=ctx.$("#refreshUploads");button.disabled=true;button.textContent="Refreshing…";try{await ctx.refreshCloudBanks({rerender:false});renderUploadedFiles();}finally{button.disabled=false;button.textContent="Refresh";}});
}
function openAdmin(){bindAdminEvents();refreshUploadSubjects();renderUploadQueue();setAdminTab("upload");ctx.$("#adminDialog").showModal();}
function refreshUploadSubjects(){
 const ps=ctx.$("#uploadProgram"),ys=ctx.$("#uploadYear"),ss=ctx.$("#uploadSubject");
 const prevP=ps.value,programs=Object.keys(ctx.curriculum);ps.replaceChildren();
 programs.forEach(p=>{const o=document.createElement("option");o.value=p;o.textContent=programLabel(p);ps.append(o);});
 ps.value=programs.includes(prevP)?prevP:(programs[0]||"");
 const yearMap=ctx.curriculum[ps.value]||{},prevY=ys.value,years=Object.keys(yearMap).sort((a,b)=>Number(a)-Number(b));ys.replaceChildren();
 years.forEach(y=>{const o=document.createElement("option");o.value=y;o.textContent="Year "+y;ys.append(o);});
 ys.value=years.includes(prevY)?prevY:(years[0]||"");
 const prevS=ss.value;ss.replaceChildren();
 Object.keys(yearMap[ys.value]||{}).forEach(s=>{const o=document.createElement("option");o.value=s;o.textContent=s;ss.append(o);});
 ss.value=[...ss.options].some(o=>o.value===prevS)?prevS:(ss.options[0]?.value||"");
}
async function parseImport(raw){
 let data;
 if(raw.length>262144&&typeof Worker!=="undefined"){
  data=await new Promise((resolve,reject)=>{
   const worker=new Worker("./json-import-worker.js",{type:"module"});
   const timer=setTimeout(()=>{worker.terminate();reject(new Error("Question file parsing timed out. Try a smaller file."))},30000);
   worker.onmessage=e=>{clearTimeout(timer);worker.terminate();e.data?.error?reject(new Error(e.data.error)):resolve(e.data.data);};
   worker.onerror=e=>{clearTimeout(timer);worker.terminate();reject(new Error(e.message||"Could not parse question file."));};
   worker.postMessage(raw);
  });
 }else data=JSON.parse(raw);
 let meta={},questions;
 if(Array.isArray(data))questions=data;
 else if(data&&typeof data==="object"){meta={program:data.program,year:data.year,subject:data.subject,topic:data.topic};questions=data.questions||data.mcqs||data.items;}
 if(!Array.isArray(questions))throw new Error("JSON must be an array or an object containing a questions array.");
 return {meta,questions};
}
function suggestTopic(file,subject){
 let name=file.name.replace(/\.json$/i,"").replace(/[_-]+/g," ").trim();
 name=name.replace(/\b(MBBS|BDS|BMLT|BPT|BSC NURSING|BSCNURSING)\b/ig," ");
 name=name.replace(/\b(?:YEAR\s*)?Y?\s*[1-9]\b/ig," ");
 const subjectName=String(subject||"").trim();
 if(subjectName){const lower=name.toLowerCase(),needle=subjectName.toLowerCase(),at=lower.indexOf(needle);if(at>=0)name=name.slice(0,at)+" "+name.slice(at+needle.length);}
 name=name.replace(/\s+\d+\s*(?:MCQs?|QUESTIONS?)?$/i," ");
 name=name.replace(/\s+/g," ").replace(/^[\s_-]+|[\s_-]+$/g,"").trim();
 return name||file.name.replace(/\.json$/i,"");
}
function defaultRoute(){return {program:ctx.$("#uploadProgram").value,year:ctx.$("#uploadYear").value,subject:ctx.$("#uploadSubject").value,topic:""};}
async function previewSelectedFile(){
 const files=[...(ctx.$("#jsonFile").files||[])];if(!files.length)return;
 const currentBytes=importQueue.reduce((n,x)=>n+x.file.size,0);
 if(importQueue.length+files.length>MAX_FILES){ctx.$("#uploadMessage").textContent="A queue can contain up to "+MAX_FILES+" files. Publish or clear the current queue first.";ctx.$("#jsonFile").value="";return;}
 if(currentBytes+files.reduce((n,f)=>n+f.size,0)>MAX_TOTAL_BYTES){ctx.$("#uploadMessage").textContent="The combined queue size cannot exceed 100 MB. Add fewer files at a time.";ctx.$("#jsonFile").value="";return;}
 const oversized=files.filter(f=>f.size>MAX_FILE_BYTES);
 if(oversized.length){ctx.$("#uploadMessage").textContent=oversized.map(f=>f.name).join(", ")+": each JSON file must be 20 MB or smaller.";ctx.$("#jsonFile").value="";return;}
 ctx.$("#uploadMessage").textContent="Reading and validating "+files.length+" file"+(files.length===1?"":"s")+"…";
 const fallback=defaultRoute(),parsed=[];let cursor=0;
 async function worker(){
  while(cursor<files.length){
   const index=cursor++,file=files[index],item={file,route:{...fallback},questions:null,status:"reading",message:"Reading JSON…",warnings:[]};
   try{
    const result=await parseImport(await file.text()),meta=result.meta,questions=result.questions;item.questions=questions;
    const rawProgram=meta.program?normalizeProgram(meta.program):fallback.program;
    const rawYear=meta.year!==undefined&&meta.year!==null?String(meta.year).replace(/\D/g,""):fallback.year;
    const rawSubject=String(meta.subject||fallback.subject);
    if(meta.program&&!ctx.curriculum[rawProgram])item.warnings.push("Unknown programme in JSON metadata; choose the correct destination.");
    item.route.program=ctx.curriculum[rawProgram]?rawProgram:fallback.program;
    const years=Object.keys(ctx.curriculum[item.route.program]||{}).sort((a,b)=>Number(a)-Number(b));
    item.route.year=years.includes(rawYear)?rawYear:(years.includes(fallback.year)?fallback.year:(years[0]||""));
    if(meta.year!==undefined&&!years.includes(rawYear))item.warnings.push("Year in JSON is not available for this programme.");
    const subjects=Object.keys(ctx.curriculum[item.route.program]?.[item.route.year]||{});
    item.route.subject=subjects.includes(rawSubject)?rawSubject:(subjects.includes(fallback.subject)?fallback.subject:(subjects[0]||""));
    if(meta.subject&&!subjects.includes(rawSubject))item.warnings.push("Subject in JSON is not available for this course and year.");
    const questionTopics=[...new Set(questions.map(q=>String(q?.topic||"").trim()).filter(Boolean))];
    if(questionTopics.length>1)item.warnings.push("This JSON contains more than one topic label. Split it into one file per topic.");
    item.route.topic=String(meta.topic|| (questionTopics.length===1?questionTopics[0]:"") ||suggestTopic(file,item.route.subject)).trim();
    const match=file.name.match(/(^|[^A-Z])(MBBS|BDS|BSC[_-]?NURSING|BMLT|BPT)(?=[^A-Z]|$)/i);
    if(match&&normalizeProgram(match[2])!==item.route.program)item.warnings.push("Filename suggests "+normalizeProgram(match[2])+"; check the destination.");
    const count=file.name.match(/(?:^|[_\s-])(\d+)[_\s-]*MCQs\b/i);
    if(count&&Number(count[1])!==questions.length)item.warnings.push("Filename suggests "+count[1]+" questions but JSON contains "+questions.length+".");
    item.status="ready";item.message=questions.length+" questions parsed.";
   }catch(error){item.status="invalid";item.message=error.message||"Could not parse this JSON file.";}
   parsed[index]=item;
  }
 }
 await Promise.all(Array.from({length:Math.min(3,files.length)},worker));
 importQueue.push(...parsed);ctx.$("#jsonFile").value="";
 ctx.$("#uploadMessage").textContent=parsed.length+" file"+(parsed.length===1?"":"s")+" added. Review every destination before publishing.";
 renderUploadQueue();
}
function routeLabel(r){return [programLabel(r.program),"Year "+r.year,r.subject,r.topic||"Topic not assigned"].join(" → ");}
function createSelect(field,options,selected){
 const select=document.createElement("select");select.dataset.routeField=field;
 options.forEach(([value,label])=>{const o=document.createElement("option");o.value=value;o.textContent=label;select.append(o);});
 if(options.some(([value])=>value===String(selected)))select.value=String(selected);
 return select;
}
function renderUploadQueue(){
 const host=ctx.$("#uploadQueueList");host.replaceChildren();
 if(!importQueue.length)host.innerHTML='<div class="empty-state">Choose one or more JSON files to build your upload queue.</div>';
 else importQueue.forEach((item,index)=>{
  const row=document.createElement("article");row.className="import-queue-card";row.dataset.queueIndex=String(index);
  const head=document.createElement("div");head.className="import-queue-card-head";
  const info=document.createElement("div");info.className="import-file-info";
  const name=document.createElement("strong");name.textContent=item.file.name;
  const size=document.createElement("small");size.textContent=(item.file.size/1024/1024).toFixed(2)+" MB";info.append(name,size);
  const status=document.createElement("span");status.className="import-status status-"+item.status;
  status.textContent=({reading:"Reading",ready:"Ready",uploading:"Uploading",published:"Published",invalid:"Invalid",failed:"Failed"})[item.status]||item.status;
  head.append(info,status);row.append(head);
  if(item.questions){
   const grid=document.createElement("div");grid.className="import-route-grid";
   const programs=Object.keys(ctx.curriculum).map(p=>[p,programLabel(p)]);
   const years=Object.keys(ctx.curriculum[item.route.program]||{}).sort((a,b)=>Number(a)-Number(b)).map(y=>[y,"Year "+y]);
   const subjects=Object.keys(ctx.curriculum[item.route.program]?.[item.route.year]||{}).map(s=>[s,s]);
   [["Programme","program",programs],["Year","year",years],["Subject","subject",subjects]].forEach(([label,field,options])=>{
    const wrap=document.createElement("label");wrap.textContent=label;wrap.append(createSelect(field,options,item.route[field]));grid.append(wrap);
   });
   const topicWrap=document.createElement("label");topicWrap.className="topic-route-field";topicWrap.textContent="Topic";
   const topic=document.createElement("input");topic.type="text";topic.required=true;topic.maxLength=160;topic.value=item.route.topic;topic.dataset.routeField="topic";topic.placeholder="Enter the topic for this file";
   topicWrap.append(topic);grid.append(topicWrap);row.append(grid);
   const preview=document.createElement("small");preview.className="import-route-preview";preview.dataset.routePreview="true";preview.textContent=routeLabel(item.route);row.append(preview);
  }
  const message=document.createElement("p");message.className="import-file-message";message.textContent=[item.message,...item.warnings].filter(Boolean).join(" · ");row.append(message);
  if(!isUploading&&item.status!=="published"){const remove=document.createElement("button");remove.type="button";remove.className="button button-outline import-remove";remove.dataset.queueAction="remove";remove.textContent="Remove from queue";row.append(remove);}
  host.append(row);
 });
 updatePublishButton();
}
function updatePublishButton(){
 const ready=importQueue.filter(x=>x.status==="ready").length;
 const published=importQueue.filter(x=>x.status==="published").length;
 const failed=importQueue.filter(x=>x.status==="failed"||x.status==="invalid").length;
 const button=ctx.$("#uploadNow");button.disabled=isUploading||ready===0;
 button.textContent=isUploading?"Publishing files…":ready?"Publish "+ready+" ready file"+(ready===1?"":"s"):"No files ready";
 ctx.$("#uploadQueueSummary").textContent=importQueue.length?ready+" ready · "+published+" published · "+failed+" need attention":"No files selected";
 ctx.$("#clearUploadQueue").disabled=isUploading||(!published&&!failed&&!ready);
}
function cleanQuestions(item){
 if(!Array.isArray(item.questions)||!item.questions.length)throw new Error("The JSON file must contain at least one question.");
 if(item.questions.length>100000)throw new Error("This file contains more than 100,000 questions.");
 const topics=new Set(item.questions.map(q=>String(q?.topic||"").trim()).filter(Boolean));
 if(topics.size>1)throw new Error("This file contains multiple topic labels. Split it into one JSON file per topic.");
 return item.questions.map((q,index)=>{
  if(!q||typeof q!=="object"||Array.isArray(q))throw new Error("Question "+(index+1)+" must be a JSON object.");
  const normalized=ctx.normalizeQuestion(q,{topic:item.route.topic});
  if(!normalized.question.trim())throw new Error("Question "+(index+1)+": missing question text.");
  if(normalized.options.length<2||normalized.options.some(x=>!String(x).trim()))throw new Error("Question "+(index+1)+": options must contain at least two non-empty choices.");
  if(!Number.isInteger(normalized.correct_option)||normalized.correct_option<0||normalized.correct_option>=normalized.options.length)throw new Error("Question "+(index+1)+": correct_option must be a zero-based option index.");
  if(new Set(normalized.options).size!==normalized.options.length)throw new Error("Question "+(index+1)+": duplicate answer options found.");
  return {...normalized,topic:item.route.topic};
 });
}
function validateRoute(item){
 const r=item.route;
 if(!ctx.curriculum[r.program])throw new Error("Choose a valid programme.");
 if(!ctx.curriculum[r.program]?.[String(r.year)])throw new Error("Choose a valid year for "+r.program+".");
 if(!ctx.curriculum[r.program][String(r.year)][r.subject])throw new Error("Choose a subject in "+r.program+" Year "+r.year+".");
 if(!r.topic||!r.topic.trim()||r.topic.length>160)throw new Error("Enter a topic name of 1–160 characters for "+item.file.name+".");
}
async function importFile(){
 if(isUploading)return;
 const ready=importQueue.filter(x=>x.status==="ready");
 if(!ready.length){ctx.$("#uploadMessage").textContent="Add valid JSON files to the queue first.";return;}
 const prepared=[];
 let successes=0,failures=0;
 for(const item of ready){
  try{validateRoute(item);prepared.push({item,questions:cleanQuestions(item)});}
  catch(error){item.status="failed";item.message=error.message||"Validation failed.";failures++;}
 }
 renderUploadQueue();
 if(!prepared.length){
  ctx.$("#uploadMessage").textContent=failures+" file"+(failures===1?"":"s")+" need attention. Correct the destination or remove the invalid files, then retry.";
  return;
 }
 isUploading=true;updatePublishButton();ctx.$("#uploadMessage").textContent="Publishing "+prepared.length+" valid file"+(prepared.length===1?"":"s")+"…";
 let cursor=0;
 async function worker(){
  while(cursor<prepared.length){
   const entry=prepared[cursor++],item=entry.item;item.status="uploading";item.message="Publishing "+entry.questions.length+" questions…";renderUploadQueue();
   try{
    const api=window.drmcqFirestore;if(!api?.publishQuestionBank)throw new Error("Firebase question-bank publishing is not ready. Refresh and try again.");
    item.publishedBank=await api.publishQuestionBank({program:item.route.program,year:Number(item.route.year),subject:item.route.subject,topic:item.route.topic.trim(),filename:item.file.name,questions:entry.questions});
    item.status="published";item.message="Published "+entry.questions.length+" questions.";successes++;
   }catch(error){item.status="failed";item.message=error.message||"Could not publish this file.";failures++;console.error("DrMCQ JSON batch import failed:",{file:item.file.name,message:item.message});}
   renderUploadQueue();
  }
 }
 await Promise.all(Array.from({length:Math.min(2,prepared.length)},worker));
 isUploading=false;
 if(successes){
  await ctx.refreshCloudBanks({rerender:false});ctx.updateStats();
  if(ctx.path.program&&ctx.path.year&&ctx.path.subject)ctx.renderTopics(ctx.path.program,String(ctx.path.year),ctx.path.subject);
  renderUploadedFiles();
 }
 ctx.$("#uploadMessage").textContent=successes+" file"+(successes===1?"":"s")+" published successfully"+(failures?"; "+failures+" file"+(failures===1?" needs":"s need")+" attention. Failed uploads with an existing draft remain unpublished and can be deleted from Manager.":"; all selected files completed.");
 ctx.showToast(successes+" JSON file"+(successes===1?"":"s")+" published");renderUploadQueue();
}
function detailsBlock(title,meta,level,open=false){
 const details=document.createElement("details");details.className="bank-tree-level bank-level-"+level;details.open=open;
 const summary=document.createElement("summary"),name=document.createElement("strong"),info=document.createElement("small");
 name.textContent=title;info.textContent=meta;summary.append(name,info);details.append(summary);return details;
}
function renderBankRow(file){
 const row=document.createElement("article");row.className="uploaded-file-row manager-file-row";
 const info=document.createElement("div");info.className="uploaded-file-info";
 const title=document.createElement("strong");title.textContent=file.filename||"Question bank";
 const small=document.createElement("small");small.textContent=(Number(file.questionCount)||0)+" questions · "+(file.published?"Published":"Unpublished")+(file.createdAt?" · "+new Date(file.createdAt).toLocaleDateString():"");
 info.append(title,small);row.append(info);
 if(file.cloud){
  if(file.published){const open=document.createElement("button");open.type="button";open.className="button button-outline";open.textContent="Open topic";open.onclick=()=>{closeAdminDialog();ctx.renderTopics(file.program,String(file.year),file.subject);};row.append(open);}
  const toggle=document.createElement("button");toggle.type="button";toggle.className="button button-outline";toggle.textContent=file.published?"Unpublish":"Publish";
  toggle.onclick=async()=>{if(!confirm((file.published?"Unpublish ":"Publish ")+JSON.stringify(file.filename||"Question bank")+"?"))return;toggle.disabled=true;try{await window.drmcqFirestore.setQuestionBankPublished(file.bankId,!file.published);await ctx.refreshCloudBanks({rerender:false});renderUploadedFiles();ctx.showToast(file.published?"Question bank unpublished":"Question bank published");}catch(error){ctx.showToast(error.message||"Could not change publication status");}finally{toggle.disabled=false;}};
  row.append(toggle);
  const remove=document.createElement("button");remove.type="button";remove.className="button button-outline remove-file";remove.textContent="Delete";remove.title="Delete this JSON file and all its questions";
  remove.onclick=async()=>{if(!confirm("Permanently delete "+JSON.stringify(file.filename)+" and all "+(Number(file.questionCount)||0)+" questions? This cannot be undone."))return;remove.disabled=true;try{await window.drmcqFirestore.deleteQuestionBank(file.bankId);ctx.uploadedFiles=ctx.uploadedFiles.filter(x=>x.bankId!==file.bankId);ctx.saveUploadedFiles();await ctx.refreshCloudBanks({rerender:false});renderUploadedFiles();ctx.showToast("Question bank deleted");}catch(error){ctx.showToast(error.message||"Could not delete this question bank");}finally{remove.disabled=false;}};
  row.append(remove);
 }else{
  const edit=document.createElement("button");edit.type="button";edit.className="button button-outline edit-file";edit.textContent="Edit route";edit.onclick=()=>renderFileEditor(file.id,row);row.append(edit);
  const remove=document.createElement("button");remove.type="button";remove.className="button button-outline remove-file";remove.textContent="Remove";remove.onclick=()=>{if(!confirm("Remove this browser-only file?"))return;ctx.uploadedFiles=ctx.uploadedFiles.filter(x=>x.id!==file.id);ctx.saveUploadedFiles();renderUploadedFiles();ctx.updateStats();ctx.showToast("Local import removed");};row.append(remove);
 }
 return row;
}
function renderUploadedFiles(){
 const host=ctx.$("#uploadedFilesList");if(!host)return;host.replaceChildren();
 const local=ctx.uploadedFiles.filter(x=>!x.cloud&&!x.bankId);
 const source=document.documentElement.dataset.drmcqAdmin==="true"?ctx.adminBanks:ctx.cloudBanks;
 const remote=source.map(b=>({id:b.id,bankId:b.id,cloud:true,published:b.published!==false,filename:b.filename||"Question bank",program:b.program,year:String(b.year),subject:b.subject,topic:b.topic,questionCount:Number(b.questionCount)||0,createdAt:b.createdAt}));
 const records=[...local,...remote].filter(x=>x.program&&x.year&&x.subject&&x.topic);
 const query=String(ctx.$("#managerSearch")?.value||"").trim().toLowerCase();
 const filtered=records.filter(x=>!query||[x.program,x.year,x.subject,x.topic,x.filename].some(v=>String(v||"").toLowerCase().includes(query)));
 if(!filtered.length){host.innerHTML='<div class="empty-state">'+(query?"No files match this search.":"No question banks found. Publish JSON files from the Upload section.")+"</div>";return;}
 const tree=new Map();
 filtered.forEach(file=>{
  if(!tree.has(file.program))tree.set(file.program,new Map());const years=tree.get(file.program);
  if(!years.has(String(file.year)))years.set(String(file.year),new Map());const subjects=years.get(String(file.year));
  if(!subjects.has(file.subject))subjects.set(file.subject,new Map());const topics=subjects.get(file.subject);
  if(!topics.has(file.topic))topics.set(file.topic,[]);topics.get(file.topic).push(file);
 });
 const compare=(a,b)=>String(a).localeCompare(String(b));
 for(const [program,years] of [...tree.entries()].sort((a,b)=>compare(a[0],b[0]))){
  const pFiles=[...years.values()].flatMap(subjects=>[...subjects.values()].flatMap(topics=>[...topics.values()].flat()));
  const pNode=detailsBlock(programLabel(program),pFiles.length+" files · "+pFiles.reduce((n,x)=>n+(Number(x.questionCount)||0),0)+" questions","program",true);
  for(const [year,subjects] of [...years.entries()].sort((a,b)=>Number(a[0])-Number(b[0]))){
   const yFiles=[...subjects.values()].flatMap(topics=>[...topics.values()].flat());
   const yNode=detailsBlock("Year "+year,yFiles.length+" files · "+yFiles.reduce((n,x)=>n+(Number(x.questionCount)||0),0)+" questions","year",Boolean(query));
   for(const [subject,topics] of [...subjects.entries()].sort((a,b)=>compare(a[0],b[0]))){
    const sFiles=[...topics.values()].flat(),sNode=detailsBlock(subject,sFiles.length+" files · "+sFiles.reduce((n,x)=>n+(Number(x.questionCount)||0),0)+" questions","subject",Boolean(query));
    for(const [topic,files] of [...topics.entries()].sort((a,b)=>compare(a[0],b[0]))){
     const tNode=detailsBlock(topic,files.length+" file"+(files.length===1?"":"s")+" · "+files.reduce((n,x)=>n+(Number(x.questionCount)||0),0)+" questions","topic",Boolean(query));
     files.sort((a,b)=>compare(a.filename,b.filename)).forEach(file=>tNode.append(renderBankRow(file)));
     sNode.append(tNode);
    }
    yNode.append(sNode);
   }
   pNode.append(yNode);
  }
  host.append(pNode);
 }
}
function closeAdminDialog(){const dialog=ctx.$("#adminDialog");if(dialog?.open)dialog.close();}
function renderFileEditor(id,row){
 const file=ctx.uploadedFiles.find(x=>x.id===id);if(!file)return;
 const form=document.createElement("div");form.className="manage-edit-form";
 const programs=Object.keys(ctx.curriculum);
 const programOptions=programs.map(p=>'<option value="'+ctx.escapeAttr(p)+'" '+(p===file.program?"selected":"")+'>'+ctx.escapeHTML(programLabel(p))+"</option>").join("");
 const years=Object.keys(ctx.curriculum[file.program]||{});
 form.innerHTML='<label>Programme<select class="edit-program">'+programOptions+'</select></label><label>Year<select class="edit-year">'+years.map(y=>'<option value="'+ctx.escapeAttr(y)+'" '+(String(y)===String(file.year)?"selected":"")+'>Year '+ctx.escapeHTML(y)+"</option>").join("")+'</select></label><label class="full">Subject<select class="edit-subject"></select></label><label class="full">Topic<input class="edit-topic" value="'+ctx.escapeAttr(file.topic)+'" required></label><div class="manage-edit-actions"><button class="button button-outline cancel-edit" type="button">Cancel</button><button class="button button-primary save-edit" type="button">Save changes</button></div>';
 row.after(form);const p=form.querySelector(".edit-program"),y=form.querySelector(".edit-year"),s=form.querySelector(".edit-subject");
 function fill(){s.replaceChildren();Object.keys(ctx.curriculum[p.value]?.[y.value]||{}).forEach(name=>{const o=document.createElement("option");o.value=name;o.textContent=name;s.append(o);});if([...s.options].some(o=>o.value===file.subject))s.value=file.subject;}
 p.onchange=()=>{y.replaceChildren();Object.keys(ctx.curriculum[p.value]||{}).forEach(value=>{const o=document.createElement("option");o.value=value;o.textContent="Year "+value;y.append(o);});fill();};y.onchange=fill;fill();
 form.querySelector(".cancel-edit").onclick=()=>form.remove();
 form.querySelector(".save-edit").onclick=()=>{const program=p.value,year=String(y.value),subject=s.value,topic=form.querySelector(".edit-topic").value.trim();if(!subject||!topic){ctx.showToast("Choose a subject and enter a topic.");return;}if(!ctx.curriculum[program][year][subject].some(t=>t.toLowerCase()===topic.toLowerCase()))ctx.curriculum[program][year][subject].push(topic);file.program=program;file.year=year;file.subject=subject;file.topic=topic;file.questions=(file.questions||[]).map(q=>({...q,topic}));ctx.saveUploadedFiles();renderUploadedFiles();ctx.updateStats();ctx.showToast("Local file route updated.");};
}
function downloadSample(){
 const topic="Basic Concept",question={question:"Which chamber of the heart pumps blood into the aorta?",options:["Right atrium","Right ventricle","Left atrium","Left ventricle"],correct_option:3,explanation:"The left ventricle ejects oxygenated blood into the aorta and systemic circulation.",difficulty:"Easy",topic};
 const blob=new Blob([JSON.stringify({program:ctx.$("#uploadProgram").value,year:Number(ctx.$("#uploadYear").value),subject:ctx.$("#uploadSubject").value,topic,questions:[question]},null,2)],{type:"application/json"});
 const url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download="drmcq-question-template.json";link.click();URL.revokeObjectURL(url);
}
const api={openAdmin,refreshUploadSubjects,parseImport,previewSelectedFile,importFile,renderUploadedFiles,closeAdminDialog,renderFileEditor,downloadSample};
Object.assign(ctx,api);return api;
}
