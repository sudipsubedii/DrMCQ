export function createAdminModule(ctx) {
function openAdmin(){refreshUploadSubjects();renderUploadedFiles();ctx.$("#adminDialog").showModal()}

function refreshUploadSubjects(){const p=ctx.$("#uploadProgram").value,yearSelect=ctx.$("#uploadYear"),yearMap=ctx.curriculum[p]||{},availableYears=Object.keys(yearMap).sort((a,b)=>Number(a)-Number(b)),previousYear=yearSelect.value;yearSelect.replaceChildren();availableYears.forEach(y=>{const option=document.createElement("option");option.value=y;option.textContent="Year "+y;yearSelect.append(option)});yearSelect.value=availableYears.includes(previousYear)?previousYear:(availableYears[0]||"");const y=yearSelect.value,select=ctx.$("#uploadSubject");select.replaceChildren();Object.keys(yearMap[y]||{}).forEach(s=>{const o=document.createElement("option");o.value=s;o.textContent=s;select.append(o)});if(ctx.path.program===p&&String(ctx.path.year)===y&&ctx.path.subject&&[...select.options].some(o=>o.value===ctx.path.subject))select.value=ctx.path.subject;ctx.$("#uploadTopic").value=ctx.path.program===p&&String(ctx.path.year)===y&&ctx.path.subject?ctx.path.topic||"":""}

async function parseImport(raw){let data;if(raw.length>262144&&typeof Worker!=="undefined"){data=await new Promise((resolve,reject)=>{const worker=new Worker("./json-import-worker.js",{type:"module"});const timer=setTimeout(()=>{worker.terminate();reject(new Error("Question file parsing timed out. Try a smaller file."))},20000);worker.onmessage=event=>{clearTimeout(timer);worker.terminate();event.data?.error?reject(new Error(event.data.error)):resolve(event.data.data)};worker.onerror=event=>{clearTimeout(timer);worker.terminate();reject(new Error(event.message||"Could not parse question file."))};worker.postMessage(raw)})}else data=JSON.parse(raw);let meta={};let qs;if(Array.isArray(data))qs=data;else if(data&&typeof data==="object"){meta={program:data.program,year:data.year,subject:data.subject,topic:data.topic};qs=data.questions||data.mcqs||data.items}if(!Array.isArray(qs))throw new Error("JSON must be an array or an object containing a questions array.");return {meta,qs}}

async function previewSelectedFile(){
 const file=ctx.$("#jsonFile").files[0],host=ctx.$("#filePicked");
 if(!file){host.textContent="";host.classList.add("hidden");return;}
 host.classList.remove("hidden");host.textContent="Reading JSON preview…";
 try{
  const {meta,qs}=await parseImport(await file.text());
  const program=String(meta.program||ctx.$("#uploadProgram").value).toUpperCase();
  const year=String(meta.year||ctx.$("#uploadYear").value).replace(/\D/g,"");
  const subject=String(meta.subject||ctx.$("#uploadSubject").value);
  const topic=String(meta.topic||ctx.$("#uploadTopic").value||file.name.replace(/\.json$/i,"")).trim();
  const warnings=[];
  const filenameProgram=file.name.match(/(^|[^A-Z])(MBBS|BDS|BSC[_-]?NURSING|BMLT|BPT)(?=[^A-Z]|$)/i);
  if(filenameProgram){const detectedProgram=filenameProgram[2].toUpperCase().replace(/-/g,"_").replace(/^BSCNURSING$/,"BSC_NURSING");if(detectedProgram!==program)warnings.push(`filename says ${detectedProgram}, JSON metadata says ${program}`);}
  let filenameTopic=ctx.slug(file.name.replace(/\.json$/i,""));
  filenameTopic=filenameTopic.replace(/^(mbbs|bds)-year-?\d+-/,"");
  filenameTopic=filenameTopic.replace(new RegExp("^"+ctx.slug(subject)+"-"),"");
  filenameTopic=filenameTopic.replace(/-\d+-mcqs.*$/,"");
  if(filenameTopic&&filenameTopic.includes("-")&&ctx.slug(topic)!==filenameTopic&&!filenameTopic.includes(ctx.slug(topic)))warnings.push(`filename topic suggests "${filenameTopic.replace(/-/g," ")}" but JSON metadata says "${topic}"`);
  const filenameCount=file.name.match(/(?:^|[_\s-])(\d+)[_\s-]*MCQs\b/i);
  if(filenameCount&&Number(filenameCount[1])!==qs.length)warnings.push(`filename suggests ${filenameCount[1]} MCQs but JSON contains ${qs.length}`);
  host.textContent=`Detected: ${program} · Year ${year} · ${subject} · ${topic} · ${qs.length} question${qs.length===1?"":"s"}. JSON metadata determines the destination.${warnings.length?" WARNING: "+warnings.join("; ")+".":""}`;
 }catch(error){host.textContent="JSON preview failed: "+(error.message||"Invalid JSON.");}
}

async function importFile(){
 const file=ctx.$("#jsonFile").files[0],button=ctx.$("#uploadNow");
 if(!file){ctx.$("#uploadMessage").textContent="Choose a JSON file first.";return;}
 button.disabled=true;button.textContent="Publishing to Firebase…";ctx.$("#uploadMessage").textContent="Validating JSON before upload…";
 try{
  const {meta,qs}=await parseImport(await file.text());
  const program=String(meta.program||ctx.$("#uploadProgram").value).toUpperCase();
  const year=String(meta.year||ctx.$("#uploadYear").value).replace(/\D/g,"");
  const subject=String(meta.subject||ctx.$("#uploadSubject").value);
  const topic=String(meta.topic||ctx.$("#uploadTopic").value||file.name.replace(/\.json$/i,"")).trim();
  if(!ctx.curriculum[program])throw new Error("Select a valid DrMCQ programme.");
  if(!ctx.curriculum[program][year])throw new Error(`Year ${year} is not available for ${program}.`);
  if(!ctx.curriculum[program][year][subject])throw new Error(`Subject "${subject}" is not in the ${program} Year ${year} ctx.curriculum.`);
  if(!topic)throw new Error("Enter a topic name.");
  if(!Array.isArray(qs)||!qs.length)throw new Error("The JSON file must contain at least one question.");
  const clean=qs.map((q,i)=>{
   if(!q||typeof q!=="object"||Array.isArray(q))throw new Error(`Question ${i+1} must be a JSON object.`);
   const nq=ctx.normalizeQuestion(q,{topic});
   if(!nq.question.trim())throw new Error(`Question ${i+1}: missing "question" text.`);
   if(nq.options.length<2||nq.options.some(x=>!String(x).trim()))throw new Error(`Question ${i+1}: "options" must contain at least two non-empty choices.`);
   if(!Number.isInteger(nq.correct_option)||nq.correct_option<0||nq.correct_option>=nq.options.length)throw new Error(`Question ${i+1}: "correct_option" must be a zero-based option index within the options array.`);
   if(new Set(nq.options).size!==nq.options.length)throw new Error(`Question ${i+1}: duplicate answer options found.`);
   return {...nq,topic};
  });
  const api=window.drmcqFirestore;
  if(!api?.publishQuestionBank)throw new Error("Firebase question-bank publishing has not initialized yet. Refresh after Cloudflare finishes deploying.");
  const published=await api.publishQuestionBank({program,year:Number(year),subject,topic,filename:file.name,questions:clean});
  ctx.uploadedFiles=ctx.uploadedFiles.filter(f=>f.bankId!==published.id);
  ctx.uploadedFiles.push({id:`cloud-${published.id}`,bankId:published.id,cloud:true,filename:file.name,program,year,subject,topic,questionCount:clean.length,uploadedAt:new Date().toISOString()});
  // Keep only metadata in local storage; the actual MCQs are stored in Firestore.
  ctx.saveUploadedFiles();
  if(!ctx.curriculum[program][year][subject].some(t=>t.toLowerCase()===topic.toLowerCase()))ctx.curriculum[program][year][subject].push(topic);
  await ctx.refreshCloudBanks({rerender:false});
  const publishedBank=ctx.cloudBanks.find(b=>b.id===published.id)||published;
  await ctx.loadCloudBank(publishedBank);
  ctx.$("#uploadMessage").textContent=`Published ${clean.length} question${clean.length===1?"":"s"} to Firebase: ${program} → Year ${year} → ${subject} → ${topic}. Available across devices.`;
  ctx.$("#filePicked").textContent=`✓ ${file.name} · ${clean.length} questions published to Firebase`;
  ctx.$("#filePicked").classList.remove("hidden");ctx.$("#jsonFile").value="";
  renderUploadedFiles();ctx.updateStats();
  if(ctx.path.program===program&&String(ctx.path.year)===year&&ctx.path.subject===subject)ctx.renderTopics(program,year,subject);
  ctx.showToast(`${clean.length} questions published`);
 }catch(error){
  ctx.$("#uploadMessage").textContent=error.message||"Could not publish this JSON file.";
  console.error("DrMCQ JSON publish failed:",{message:error.message||String(error),code:error.code||null});
 }finally{button.disabled=false;button.textContent="Import questions";}
}

function renderUploadedFiles(){
 const host=ctx.$("#uploadedFilesList");if(!host)return;host.replaceChildren();
 const localRecords=ctx.uploadedFiles.filter(f=>!f.cloud&&!f.bankId);
 const sourceBanks=document.documentElement.dataset.drmcqAdmin==="true"?ctx.adminBanks:ctx.cloudBanks;
 const remoteRecords=sourceBanks.map(b=>({id:b.id,bankId:b.id,cloud:true,published:b.published!==false,filename:b.filename||"Question bank",program:b.program,year:b.year,subject:b.subject,topic:b.topic,questionCount:Number(b.questionCount)||0}));
 const records=[...localRecords,...remoteRecords];
 if(!records.length){host.innerHTML='<div class="empty-state">No question banks published yet. Import a JSON file to add one.</div>';return;}
 records.forEach(file=>{
  const row=document.createElement("div");row.className="uploaded-file-row";
  const count=Number(file.questionCount??(file.questions||[]).length)||0;
  const info=document.createElement("div");info.className="uploaded-file-info";
  info.innerHTML=`<strong>${ctx.escapeHTML(file.filename)}</strong><small>${ctx.escapeHTML(file.program)} · Year ${ctx.escapeHTML(file.year)} · ${ctx.escapeHTML(file.subject)} · ${ctx.escapeHTML(file.topic)}<br>${count} questions · ${file.cloud?(file.published?"Published to Firebase":"Unpublished in Firebase"):"Saved in this browser only"}</small>`;
  if(file.cloud){
   if(file.published){const open=document.createElement("button");open.type="button";open.className="button button-outline";open.textContent="Open topic";open.onclick=()=>{closeAdminDialog();ctx.renderTopics(file.program,String(file.year),file.subject);};row.append(info,open)}else row.append(info);
   const toggle=document.createElement("button");toggle.type="button";toggle.className="button button-outline";toggle.textContent=file.published?"Unpublish":"Publish";
   toggle.onclick=async()=>{const action=file.published?"unpublish":"publish";if(!confirm(`${action==="unpublish"?"Unpublish":"Publish"} "${file.filename}"?`))return;toggle.disabled=true;try{await window.drmcqFirestore.setQuestionBankPublished(file.bankId,!file.published);await ctx.refreshCloudBanks({rerender:true});ctx.showToast(action==="unpublish"?"Question bank unpublished":"Question bank published")}catch(error){ctx.showToast(error.message||"Could not change publication status")}finally{toggle.disabled=false}};
   const remove=document.createElement("button");remove.type="button";remove.className="button button-outline remove-file";remove.textContent="Delete permanently";
   remove.onclick=async()=>{if(!confirm(`Permanently delete "${file.filename}" and all ${count} Firestore questions? This cannot be undone.`))return;remove.disabled=true;try{await window.drmcqFirestore.deleteQuestionBank(file.bankId);ctx.uploadedFiles=ctx.uploadedFiles.filter(f=>f.bankId!==file.bankId);ctx.saveUploadedFiles();await ctx.refreshCloudBanks({rerender:true});renderUploadedFiles();ctx.showToast(`Deleted ${count} questions`)}catch(error){ctx.showToast(error.message||"Could not delete this question bank")}finally{remove.disabled=false}};
   row.append(toggle,remove);
  }else{
   const edit=document.createElement("button");edit.type="button";edit.className="button button-outline edit-file";edit.textContent="Edit";edit.onclick=()=>renderFileEditor(file.id,row);
   const remove=document.createElement("button");remove.type="button";remove.className="button button-outline remove-file";remove.textContent="Remove";remove.onclick=()=>{if(!confirm(`Remove "${file.filename}" and its ${count} locally saved questions?`))return;ctx.uploadedFiles=ctx.uploadedFiles.filter(f=>f.id!==file.id);ctx.saveUploadedFiles();renderUploadedFiles();ctx.updateStats();if(ctx.path.program&&ctx.path.year&&ctx.path.subject)ctx.renderTopics(ctx.path.program,String(ctx.path.year),ctx.path.subject);ctx.showToast("Local import removed");};
   row.append(info,edit,remove);
  }
  host.append(row);
 });
}

function closeAdminDialog(){const d=ctx.$("#adminDialog");if(d?.open)d.close();}

function renderFileEditor(fileId,row){
 const f=ctx.uploadedFiles.find(x=>x.id===fileId);if(!f)return;
 const form=document.createElement("div");form.className="manage-edit-form";
 const pOpts=Object.keys(ctx.curriculum).map(p=>`<option ${p===f.program?"selected":""}>${ctx.escapeHTML(p)}</option>`).join("");
 form.innerHTML=`<label>Programme<select class="edit-program">${pOpts}</select></label><label>Year<select class="edit-year">${[1,2,3,4,5].map(y=>`<option value="${y}" ${String(y)===String(f.year)?"selected":""}>Year ${y}</option>`).join("")}</select></label><label class="full">Subject<select class="edit-subject"></select></label><label class="full">Topic<input class="edit-topic" value="${ctx.escapeAttr(f.topic)}" required></label><div class="manage-edit-actions"><button class="button button-outline cancel-edit" type="button">Cancel</button><button class="button button-primary save-edit" type="button">Save changes</button></div>`;
 row.after(form);const pp=form.querySelector(".edit-program"),yy=form.querySelector(".edit-year"),ss=form.querySelector(".edit-subject");
 function subjects(){ss.replaceChildren();Object.keys(ctx.curriculum[pp.value]?.[yy.value]||{}).forEach(s=>{const o=document.createElement("option");o.value=s;o.textContent=s;ss.append(o)});if([...ss.options].some(o=>o.value===f.subject))ss.value=f.subject}
 pp.onchange=subjects;yy.onchange=subjects;subjects();
 form.querySelector(".cancel-edit").onclick=()=>form.remove();
 form.querySelector(".save-edit").onclick=()=>{
  const program=pp.value,year=String(yy.value),subject=ss.value,topic=form.querySelector(".edit-topic").value.trim();
  if(!subject||!topic){ctx.showToast("Choose a subject and enter a topic");return}
  if(!ctx.curriculum[program][year][subject].some(t=>t.toLowerCase()===topic.toLowerCase()))ctx.curriculum[program][year][subject].push(topic);
  f.program=program;f.year=year;f.subject=subject;f.topic=topic;f.questions=f.questions.map(q=>({...q,topic}));
  ctx.saveUploadedFiles();renderUploadedFiles();ctx.updateStats();if(ctx.path.program&&ctx.path.year&&ctx.path.subject)ctx.renderTopics(ctx.path.program,ctx.path.year,ctx.path.subject);ctx.showToast("JSON file routing updated");
 };
}

function downloadSample(){const sample=[{question:"Which chamber of the heart pumps blood into the aorta?",options:["Right atrium","Right ventricle","Left atrium","Left ventricle"],correct_option:3,explanation:"The left ventricle ejects oxygenated blood into the aorta and systemic circulation.",difficulty:"Easy",topic:ctx.$("#uploadTopic").value||"Cardiovascular System"}];const blob=new Blob([JSON.stringify({program:ctx.$("#uploadProgram").value,year:Number(ctx.$("#uploadYear").value),subject:ctx.$("#uploadSubject").value,topic:ctx.$("#uploadTopic").value||"Cardiovascular System",questions:sample},null,2)],{type:"application/json"});const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="drmcq-question-template.json";a.click();URL.revokeObjectURL(a.href)}
 const api = { openAdmin, refreshUploadSubjects, parseImport, previewSelectedFile, importFile, renderUploadedFiles, closeAdminDialog, renderFileEditor, downloadSample };
 Object.assign(ctx, api);
 return api;
}
