const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const STORE_KEY = "drmcq.questions.v1";
const THEME_KEY = "drmcq.theme";
const CUSTOM_TOPICS_KEY = "drmcq.customTopics.v1";
let curriculum = {};
let path = {program:null, year:null, subject:null, topic:null};
let activeQuestions = [];
let questionIndex = 0;
let chosenIndex = null;
let answered = false;
let score = 0;
let questionBank = readBank();
let uploadedFiles = readUploadedFiles();
let cloudBanks = [];
const cloudQuestionsCache = new Map();
const loadedCloudBankIds = new Set();
const cloudBankLoading = new Map();
let examHistoryCache = [];
let examStartedAt = null;
let autoNextTimer = null;
let searchMode = false;
let examMode = false;
let isExamResult = false;
let examReviewMode = false;
let aiRequestPending = false;
const aiExplanationCache = new Map();
let aiRemainingToday = null;
let reviewAnswerCorrectness = [];
let activeExamResultId = null;
let examSavePromise = null;
let adminBanks = [];
let examAnswers = {};
let examDeadline = null;
let examTimerInterval = null;
let examEndReason = "submitted";
let examSelected = {program:null,year:null,subject:null,topics:[]};
let examSetupLoading = false;

function readBank(){try{return JSON.parse(localStorage.getItem(STORE_KEY)||"{}")}catch{return {}}}
const FILES_KEY = "drmcq.uploaded-json-files.v1";
function readUploadedFiles(){try{return JSON.parse(localStorage.getItem(FILES_KEY)||"[]")}catch{return []}}
function saveUploadedFiles(){
 const compactCloudRecord=file=>{const {questions,...metadata}=file;return {...metadata,questionCount:Number(file.questionCount??(questions||[]).length)||0};};
 try{
  localStorage.setItem(FILES_KEY,JSON.stringify(uploadedFiles.map(file=>(file.cloud||file.bankId)?compactCloudRecord(file):file)));
 }catch(error){
  // Keep a successful Firestore publish successful even when old browser-only imports have filled localStorage.
  const compact=uploadedFiles.map(file=>{
   if(file.cloud||file.bankId)return compactCloudRecord(file);
   const count=(file.questions||[]).length;
   return {...file,questions:[],questionCount:count,localContentMissing:true};
  });
  try{localStorage.setItem(FILES_KEY,JSON.stringify(compact));showToast("Published to Firebase. Browser storage was full; earlier browser-only question files may need to be reimported.");}
  catch(storageError){console.warn("DrMCQ local metadata cache is full; Firestore upload may still have succeeded.",storageError);}
 }
}
function randomSample(items,count){const a=[...items];for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a.slice(0,Math.min(count,a.length))}
function allTopicQuestions(p,y,s,t){
 const key=topicKey(p,y,s,t);
 const legacy=questionBank[key]||[];
 const uploaded=uploadedFiles.filter(f=>!f.cloud&&!f.bankId&&f.program===p&&String(f.year)===String(y)&&f.subject===s&&f.topic===t).flatMap(f=>f.questions||[]);
 const remote=cloudQuestionsCache.get(key)||[];
 return [...legacy,...uploaded,...remote];
}
function cloudBanksForTopic(p,y,s,t){
 return cloudBanks.filter(b=>String(b.program||"")===String(p)&&String(b.year||"")===String(y)&&String(b.subject||"")===String(s)&&String(b.topic||"")===String(t));
}
function topicQuestionCount(p,y,s,t){
 return getQuestions(p,y,s,t).length+cloudBanksForTopic(p,y,s,t).filter(b=>!loadedCloudBankIds.has(b.id)).reduce((n,b)=>n+(Number(b.questionCount)||0),0);
}
function addBankTopic(bank){
 const topics=curriculum[bank.program]?.[String(bank.year)]?.[bank.subject];
 if(!topics||!bank.topic)return;
 if(!topics.some(t=>String(t).toLowerCase()===String(bank.topic).toLowerCase()))topics.push(String(bank.topic));
}
async function loadCloudBank(bank){
 if(loadedCloudBankIds.has(bank.id))return;
 if(cloudBankLoading.has(bank.id))return cloudBankLoading.get(bank.id);
 const api=window.drmcqFirestore;
 if(!api)throw new Error("Firebase question-bank service is not ready. Refresh the page and try again.");
 const job=(async()=>{
  const rows=await api.loadBankQuestions(bank.id);
  const key=topicKey(bank.program,String(bank.year),bank.subject,bank.topic);
  const normalized=rows.map(row=>({...normalizeQuestion(row,{topic:bank.topic}),questionId:row.id,bankId:bank.id}));
  cloudQuestionsCache.set(key,(cloudQuestionsCache.get(key)||[]).concat(normalized));
  loadedCloudBankIds.add(bank.id);
 })();
 cloudBankLoading.set(bank.id,job);
 try{await job}finally{cloudBankLoading.delete(bank.id)}
}
async function loadCloudForTopic(p,y,s,t){
 for(const bank of cloudBanksForTopic(p,y,s,t))await loadCloudBank(bank);
}
async function loadCloudForSubject(p,y,s){
 const banks=cloudBanks.filter(b=>String(b.program||"")===String(p)&&String(b.year||"")===String(y)&&String(b.subject||"")===String(s));
 for(const bank of banks)await loadCloudBank(bank);
}
async function refreshCloudBanks({rerender=false}={}){
 const api=window.drmcqFirestore;if(!api)return;
 try{
  cloudBanks=await api.listPublishedBanks();
  const publishedIds=new Set(cloudBanks.map(bank=>bank.id));
  for(const id of [...loadedCloudBankIds])if(!publishedIds.has(id))loadedCloudBankIds.delete(id);
  for(const [key,questions] of cloudQuestionsCache)cloudQuestionsCache.set(key,questions.filter(question=>!question.bankId||publishedIds.has(question.bankId)));
  if(document.documentElement.dataset.drmcqAdmin==="true"&&api.listQuestionBanksForAdmin)adminBanks=await api.listQuestionBanksForAdmin();else adminBanks=cloudBanks;
  cloudBanks.forEach(addBankTopic);updateStats();renderUploadedFiles();
  if(rerender&&path.program&&path.year&&path.subject&&!$("#browse").classList.contains("hidden"))renderTopics(path.program,String(path.year),path.subject);
 }catch(error){console.error("DrMCQ could not refresh published question banks:",error);}
}
function escapeAttr(v){return escapeHTML(v).replace(/`/g,"&#96;")}
function saveBank(){localStorage.setItem(STORE_KEY,JSON.stringify(questionBank))}
function escapeHTML(v){return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
function slug(v){return String(v||"").toLowerCase().trim().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"")}
function allTopics(){let list=[];for(const program of Object.keys(curriculum))for(const year of Object.keys(curriculum[program]))for(const subject of Object.keys(curriculum[program][year]))for(const topic of curriculum[program][year][subject])list.push({program,year,subject,topic});return list}
function topicKey(p,y,s,t){return [p,y,slug(s),slug(t)].join("/")}
function getQuestions(p,y,s,t){return allTopicQuestions(p,y,s,t)}

function getSubjectQuestionPool(p,y,s){
 const topics=curriculum[p]?.[String(y)]?.[s]||[];
 const pool=[];
 topics.forEach(topic=>getQuestions(p,String(y),s,topic).forEach(q=>pool.push({...q,topic:q.topic||topic})));
 return pool;
}
function getSelectedExamTopics(){
 return $$("#examTopicSelection [data-exam-topic]:checked").map(input=>input.value);
}
function getSelectedExamPool(){
 const {program,year,subject}=examSelected;
 const selected=new Set(getSelectedExamTopics());
 return getSubjectQuestionPool(program,year,subject).filter(question=>selected.has(question.topic));
}
function refreshExamTopicSelection(){
 const {program,year,subject}=examSelected;
 const allTopics=curriculum[program]?.[String(year)]?.[subject]||[];
 const selected=getSelectedExamTopics();
 examSelected.topics=selected;
 const selectAll=$("#examSelectAllTopics");
 if(selectAll){
  selectAll.checked=allTopics.length>0&&selected.length===allTopics.length;
  selectAll.indeterminate=selected.length>0&&selected.length<allTopics.length;
  selectAll.disabled=allTopics.length===0;
 }
 $$("#examTopicSelection [data-exam-topic]").forEach(input=>{
  const count=topicQuestionCount(program,year,subject,input.value);
  const countLabel=input.closest(".exam-topic-option")?.querySelector("small");
  if(countLabel)countLabel.textContent=`${count} ${count===1?"question":"questions"}`;
 });
 const pool=getSelectedExamPool();
 const countInput=$("#examQuestionCount");
 countInput.max=String(Math.max(1,pool.length));
 const current=Number(countInput.value)||30;
 if(pool.length&&current>pool.length)countInput.value=String(pool.length);
 else if(!Number.isFinite(current)||current<1)countInput.value="1";
 const startButton=$("#startExamBtn");
 startButton.disabled=examSetupLoading||selected.length===0||pool.length===0;
 if(!selected.length){
  $("#examAvailable").textContent="No topics selected. Select at least one topic to continue.";
  $("#examSetupMessage").textContent="Select one or more topics for this exam.";
 }else if(!pool.length){
  $("#examAvailable").textContent=`No questions are currently available across the ${selected.length} selected ${selected.length===1?"topic":"topics"}.`;
  $("#examSetupMessage").textContent="Upload question banks for at least one selected topic before starting this exam.";
 }else{
  $("#examAvailable").textContent=`${pool.length} question${pool.length===1?"":"s"} available across ${selected.length} of ${allTopics.length} selected topics.`;
  if(!examSetupLoading)$("#examSetupMessage").textContent="";
 }
}
async function openExamSetup(program,year,subject){
 if(window.drmcqPayments?.hasAccess && !window.drmcqPayments.hasAccess(program,String(year))){
  window.drmcqPayments.openSubscription({program,year:String(year)});
  return;
 }
 const topics=curriculum[program]?.[String(year)]?.[subject]||[];
 examSelected={program,year:String(year),subject,topics:[...topics]};
 $("#examSetupDescription").textContent=`${program} · Year ${year} · ${subject}. All topics are included by default. Choose one, several, or keep the whole subject.`;
 $("#examAvailable").textContent="Loading published questions…";
 $("#examQuestionCount").value="30";$("#examDurationMinutes").value="30";$("#examSetupMessage").textContent="";
 const topicHost=$("#examTopicSelection");topicHost.replaceChildren();
 topics.forEach(topic=>{
  const label=document.createElement("label");label.className="exam-topic-option";
  const input=document.createElement("input");input.type="checkbox";input.checked=true;input.value=topic;input.dataset.examTopic="true";
  const name=document.createElement("span");name.className="exam-topic-name";name.textContent=topic;
  const count=document.createElement("small");const total=topicQuestionCount(program,String(year),subject,topic);count.textContent=`${total} ${total===1?"question":"questions"}`;
  label.append(input,name,count);topicHost.append(label);
 });
 $("#examSelectAllTopics").checked=true;$("#examSelectAllTopics").indeterminate=false;
 examSetupLoading=true;refreshExamTopicSelection();
 $("#examSetupDialog").showModal();
 try{
  await loadCloudForSubject(program,String(year),subject);
 }catch(error){
  console.error("DrMCQ exam question loading failed:",error);
  $("#examSetupMessage").textContent="Some published questions could not be loaded. Check your connection and retry.";
 }finally{
  examSetupLoading=false;
  refreshExamTopicSelection();
 }
}
async function beginExam(){
 const {program,year,subject}=examSelected;
 if(window.drmcqPayments?.hasAccess && !window.drmcqPayments.hasAccess(program,String(year))){
  $("#examSetupDialog").close();
  window.drmcqPayments.openSubscription({program,year:String(year)});
  return;
 }
 const startButton=$("#startExamBtn");startButton.disabled=true;startButton.textContent="Loading questions…";
 try{
  await loadCloudForSubject(program,String(year),subject);
 }catch(error){
  console.error("DrMCQ exam question loading failed:",error);
  $("#examSetupMessage").textContent="Could not load questions from Firebase. Check Firestore rules and retry.";
  startButton.disabled=false;startButton.textContent="Start exam →";return;
 }
 const selectedTopics=getSelectedExamTopics();
 const selectedSet=new Set(selectedTopics);
 const pool=getSubjectQuestionPool(program,year,subject).filter(question=>selectedSet.has(question.topic));
 startButton.disabled=false;startButton.textContent="Start exam →";
 const count=Number($("#examQuestionCount").value);
 const minutes=Number($("#examDurationMinutes").value);
 if(!selectedTopics.length){$("#examSetupMessage").textContent="Select at least one topic for this exam.";return}
 if(!pool.length){$("#examSetupMessage").textContent="No questions are available in the selected topics. Choose other topics or upload question banks first.";return}
 if(!Number.isInteger(count)||count<1||count>pool.length){$("#examSetupMessage").textContent=`Enter a question count from 1 to ${pool.length}, the number currently available in the selected topics.`;return}
 if(!Number.isFinite(minutes)||!Number.isInteger(minutes)||minutes<1||minutes>240){$("#examSetupMessage").textContent="Enter a whole-number time limit from 1 to 240 minutes.";return}
 examSelected.topics=selectedTopics;
 $("#examSetupDialog").close();
 path={program,year:String(year),subject,topic:null};
 activeQuestions=randomSample(pool,count);questionIndex=0;chosenIndex=null;answered=false;score=0;
 examAnswers={};examMode=true;isExamResult=false;examReviewMode=false;activeExamResultId=null;examSavePromise=null;reviewAnswerCorrectness=[];examEndReason="submitted";examStartedAt=Date.now();examDeadline=Date.now()+minutes*60*1000;$("#remainingText").nextElementSibling.textContent="Remaining questions";
 setActive("quizSection");$(".persistent-search").classList.add("hidden");$("#quizSection").classList.add("exam-running");
 makeBreadcrumbs($("#quizBreadcrumbs"),[{label:"Home",action:goHome},{label:program,action:()=>renderYears(program)},{label:"Year "+year,action:()=>renderSubjects(program,String(year))},{label:subject,action:()=>renderTopics(program,String(year),subject)},{label:"Exam Mode",action:()=>{}}]);
 $("#quizTitle").textContent=`${subject} Exam`;
 const allTopics=curriculum[program]?.[String(year)]?.[subject]||[];
 const topicScope=selectedTopics.length===allTopics.length?"All topics":selectedTopics.length===1?selectedTopics[0]:selectedTopics.length+" selected topics";
 $("#quizMeta").textContent=`${program} · Year ${year} · ${topicScope} · ${count} random questions · ${minutes} minutes`;
 $("#showAnswer").classList.add("hidden");$(".auto-next-label").classList.add("hidden");
 $("#examTimerPill").classList.remove("hidden");
 $("#scoreText").nextElementSibling.textContent="Answered questions";
 $("#nextQuestion").textContent=count===1?"Submit exam":"Next question →";
 renderQuestion();startExamTimer();
}
function startExamTimer(){
 clearInterval(examTimerInterval);updateExamTimer();
 examTimerInterval=setInterval(()=>{if(!examMode){clearInterval(examTimerInterval);return}updateExamTimer();if(Date.now()>=examDeadline)finishExam("time expired")},250);
}
function updateExamTimer(){
 const remaining=Math.max(0,Math.ceil((examDeadline-Date.now())/1000));
 const m=String(Math.floor(remaining/60)).padStart(2,"0"),sec=String(remaining%60).padStart(2,"0");
 const el=$("#examTimerPill");if(el){el.textContent=`${m}:${sec}`;el.classList.toggle("warning",remaining<=300)}
}
function finishExam(reason="submitted"){
 if(!examMode)return;
 clearInterval(examTimerInterval);examTimerInterval=null;
 examEndReason=reason;
 score=activeQuestions.reduce((n,q,i)=>n+(examAnswers[i]===q.correct_option?1:0),0);
 activeExamResultId=null;examSavePromise=persistExamResult(reason,score);
 examMode=false;isExamResult=true;examReviewMode=false;questionIndex=activeQuestions.length;chosenIndex=null;answered=false;$(".persistent-search").classList.remove("hidden");
 $("#quizSection").classList.remove("exam-running");
 $(".auto-next-label").classList.remove("hidden");
 $("#examTimerPill").classList.add("hidden");
 $("#scoreText").nextElementSibling.textContent="Correct answers";$("#remainingText").nextElementSibling.textContent="Questions in this set";
 renderQuestion();
}

async function persistExamResult(reason, correctCount){
 try{
  const answeredCount=Object.keys(examAnswers).length,total=activeQuestions.length,unansweredCount=total-answeredCount;
  const compactAnswers=activeQuestions.map((q,i)=>({bankId:q.bankId||"",questionId:q.questionId||"",selectedOption:Object.prototype.hasOwnProperty.call(examAnswers,i)?examAnswers[i]:null,correct:Object.prototype.hasOwnProperty.call(examAnswers,i)?examAnswers[i]===q.correct_option:null}));
  const reviewAvailable=compactAnswers.length===total&&compactAnswers.every(a=>a.bankId&&a.questionId);
  const saved=await window.drmcqProgress?.saveExamResult?.({program:path.program,year:path.year,subject:path.subject,totalQuestions:total,answeredCount,correctCount,incorrectCount:Math.max(0,answeredCount-correctCount),unansweredCount,percent:Math.round(correctCount/Math.max(1,total)*100),endReason:reason,durationSeconds:examStartedAt?Math.round((Date.now()-examStartedAt)/1000):0,reviewAvailable,answers:reviewAvailable?compactAnswers:[]});
  if(saved){activeExamResultId=saved.id;showToast("Exam result saved to your study history");return saved;}
  return null;
 }catch(error){console.warn("DrMCQ could not save exam history:",error);const permissionsDenied=error.code==="permission-denied"||/insufficient permissions/i.test(error.message||"");showToast(permissionsDenied?"Firestore blocked saving exam history. Publish the users/{UID}/examResults rule from GitHub main/firestore.rules in Firebase Console → Firestore Database → Rules, then try another exam.":"Exam finished, but progress could not be saved: "+(error.message||"check your connection and Firestore rules."));return null;}
}
async function loadExamHistory(){
 const host=$("#examHistoryList");host.innerHTML='<p class="history-empty">Loading your exam history…</p>';
 try{
  if(!window.drmcqProgress)throw new Error("Study progress is not ready. Refresh and try again.");
  examHistoryCache=await window.drmcqProgress.listMyExamResults();
  if(!examHistoryCache.length){host.innerHTML='<p class="history-empty">No completed exams yet. Finish an Exam Mode session to build your history.</p>';return}
  host.replaceChildren();
  examHistoryCache.forEach(result=>{
   const row=document.createElement("article");row.className="exam-history-row";
   const summary=document.createElement("div");summary.className="exam-history-summary";
   const title=document.createElement("strong");title.textContent=`${result.subject||"Exam"} · ${result.program||""} Year ${result.year||""}`;
   const date=result.createdAt?.toDate?result.createdAt.toDate().toLocaleString():(result.createdAt?new Date(result.createdAt).toLocaleString():"Saved exam");
   const details=document.createElement("small");details.textContent=`${result.correctCount||0}/${result.totalQuestions||0} correct · ${Number(result.percent)||0}% · ${date}`;
   summary.append(title,details);
   const actions=document.createElement("div");actions.className="exam-history-actions";
   if(result.reviewAvailable){const review=document.createElement("button");review.className="button button-outline";review.type="button";review.textContent="Review";review.onclick=()=>openSavedExam(result.id);actions.append(review)}
   const remove=document.createElement("button");remove.className="button button-outline";remove.type="button";remove.textContent="Delete";remove.onclick=()=>deleteSavedExam(result.id);actions.append(remove);
   row.append(summary,actions);host.append(row);
  });
 }catch(error){host.replaceChildren();const p=document.createElement("p");p.className="history-empty";p.textContent=error.code==="permission-denied"||/insufficient permissions/i.test(error.message||"")?"Firestore blocked access to exam history. Publish the current firestore.rules from GitHub main in Firebase Console → Firestore Database → Rules, then click Publish and Refresh here.":(error.message||"Could not load exam history.");host.append(p)}
}
async function openSavedExam(resultId){
 const result=examHistoryCache.find(item=>item.id===resultId);if(!result||!result.reviewAvailable)return showToast("This saved result contains scores only; answer review is unavailable.");
 const api=window.drmcqFirestore;if(!api?.loadBankQuestionById)return showToast("Question-bank access is not ready.");
 try{
  showToast("Loading saved exam review…");
  const hydrated=await Promise.all(result.answers.map(async answer=>({...normalizeQuestion(await api.loadBankQuestionById(answer.bankId,answer.questionId)),bankId:answer.bankId,questionId:answer.questionId})));
  activeQuestions=hydrated;examAnswers={};result.answers.forEach((answer,i)=>{if(Number.isInteger(answer.selectedOption))examAnswers[i]=answer.selectedOption});
  score=Number(result.correctCount)||0;reviewAnswerCorrectness=result.answers.map(answer=>typeof answer.correct==="boolean"?answer.correct:null);path={program:result.program,year:String(result.year),subject:result.subject,topic:null};examEndReason=result.endReason||"submitted";activeExamResultId=result.id;examSavePromise=Promise.resolve(result);examMode=false;isExamResult=true;examReviewMode=true;questionIndex=0;chosenIndex=null;answered=false;
  $("#authDialog").close();$(".persistent-search").classList.add("hidden");$("#quizSection").classList.remove("exam-running");
  $("#quizTitle").textContent=`${result.subject} Exam Review`;$("#quizMeta").textContent=`${result.program} · Year ${result.year} · Saved result · ${result.percent||0}%`;
  makeBreadcrumbs($("#quizBreadcrumbs"),[{label:"Home",action:goHome},{label:"Study progress",action:()=>{setActive("hero");$("#authDialog").showModal();$("#signedInActions").classList.remove("hidden");$("#studyProgressPanel").classList.remove("hidden");loadExamHistory()}},{label:"Saved exam review",action:()=>{}}]);
  setActive("quizSection");renderQuestion();
 }catch(error){showToast(error.message||"This saved exam can no longer be reviewed. Its question bank may have been removed.");}
}
async function deleteSavedExam(resultId){
 if(!confirm("Delete this saved exam result from your study history?"))return;
 try{await window.drmcqProgress.deleteMyExamResult(resultId);await loadExamHistory();showToast("Exam result deleted")}
 catch(error){showToast(error.message||"Could not delete exam result")}
}
function previousQuestion(){if((examMode||examReviewMode)&&questionIndex>0){questionIndex--;renderQuestion()}}
function cancelCurrentExam(){
 clearInterval(examTimerInterval);examTimerInterval=null;examMode=false;isExamResult=false;$(".persistent-search").classList.remove("hidden");
 $("#quizSection").classList.remove("exam-running");$("#examTimerPill").classList.add("hidden");
 $(".auto-next-label").classList.remove("hidden");renderTopics(path.program,path.year,path.subject);
}

function setActive(section){["hero","browse","quizSection"].forEach(id=>$("#"+id).classList.toggle("hidden",id!==section));$("#statsRow").classList.toggle("hidden",section==="quizSection");window.scrollTo({top:0,behavior:"smooth"})}
function updateThemeLogoAndIcon(){
 const dark=document.body.classList.contains("dark");
 const icon=$("#themeIcon");
 if(icon)icon.innerHTML=dark
  ?'<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/></svg>'
  :'<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.9 13A8.5 8.5 0 0 1 11 3.1 8.5 8.5 0 1 0 20.9 13Z"/></svg>';
 ["brandLogo","footerBrandLogo"].forEach(id=>{
  const logo=document.getElementById(id);
  if(logo&&logo.dataset.darkSrc){
   logo.dataset.lightSrc ||= logo.getAttribute("src");
   logo.src=dark?logo.dataset.darkSrc:logo.dataset.lightSrc;
  }
 });
 const faviconPath="./assets/logos/app-icon.svg?v=3";
 ["themeFavicon","themeFaviconShortcut"].forEach(id=>{const link=document.getElementById(id);if(link)link.href=faviconPath;});
}
function updateStats(){
 let subjects=0,topics=0;
 for(const p of Object.keys(curriculum))for(const y of Object.keys(curriculum[p])){subjects+=Object.keys(curriculum[p][y]).length;topics+=Object.values(curriculum[p][y]).reduce((n,a)=>n+a.length,0)}
 $("#subjectCount").textContent=subjects;$("#topicCount").textContent=topics;
 $("#questionTotal").textContent=Object.values(questionBank).reduce((n,a)=>n+a.length,0)+uploadedFiles.reduce((n,f)=>n+(!f.cloud&&!f.bankId?(f.questions||[]).length:0),0)+cloudBanks.reduce((n,b)=>n+(Number(b.questionCount)||0),0);
}
function crumb(label,callback){const b=document.createElement("button");b.className="crumb";b.textContent=label;b.onclick=callback;return b}
function makeBreadcrumbs(target,parts){target.replaceChildren();parts.forEach((part,i)=>{if(i){const sep=document.createElement("span");sep.textContent="›";target.append(sep)}target.append(crumb(part.label,part.action))})}
function renderYears(program){
  path={program,year:null,subject:null,topic:null};setActive("browse");
  makeBreadcrumbs($("#breadcrumbs"),[{label:"Home",action:goHome},{label:program,action:()=>renderYears(program)}]);
  $("#browseEyebrow").textContent=program+" CURRICULUM";
  $("#browseTitle").textContent="Choose a year";
  $("#browseSubtitle").textContent="Continue with an unlocked year, or try a short demo first.";
  $("#backBtn").textContent="← Home";$("#backBtn").onclick=goHome;
  const grid=document.createElement("div");grid.className="year-grid";
  const years=Object.keys(curriculum[program]||{}).sort((a,b)=>Number(a)-Number(b));
  years.forEach(y=>{
   const subjects=curriculum[program][y]||{};
   const periodLabel=program==="BSC_NURSING"?"Annual papers":(["BPT","BMLT"].includes(program)?["Sem I–II","Sem III–IV","Sem V–VI","Sem VII–VIII"][Number(y)-1]:"");
   const wrap=document.createElement("div");wrap.className="year-access-card";
   const card=document.createElement("button");card.type="button";card.className="year-card";
   const title=document.createElement("span");title.className="year-number";title.textContent="0"+y;
   const label=document.createElement("span");label.className="year-label";label.textContent="Year "+y;
   const sub=document.createElement("span");sub.className="year-sub";
   sub.textContent=(periodLabel?periodLabel+" · ":"")+Object.keys(subjects).length+" subjects · "+Object.values(subjects).reduce((n,a)=>n+a.length,0)+" topics";
   const hasAccess=window.drmcqPayments?.hasAccess(program,y)===true;
   const status=document.createElement("span");
   status.className="year-access-status "+(hasAccess?"is-unlocked":"is-locked");
   status.setAttribute("role","img");status.setAttribute("aria-label",hasAccess?"Unlocked":"Locked");
   status.title=hasAccess?"Unlocked":"Locked";
   status.innerHTML=hasAccess?"<svg class=\"year-access-icon\" viewBox=\"0 0 32 32\" aria-hidden=\"true\"><defs><linearGradient id=\"yearUnlockGold\" x1=\"5\" y1=\"2\" x2=\"27\" y2=\"30\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0\" stop-color=\"#fff8ce\"/><stop offset=\".28\" stop-color=\"#f3d16d\"/><stop offset=\".62\" stop-color=\"#c58a1c\"/><stop offset=\"1\" stop-color=\"#87570b\"/></linearGradient><linearGradient id=\"yearUnlockBody\" x1=\"5\" y1=\"14\" x2=\"27\" y2=\"30\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0\" stop-color=\"#ffeaa0\"/><stop offset=\".5\" stop-color=\"#d69a22\"/><stop offset=\"1\" stop-color=\"#9a640d\"/></linearGradient></defs><path d=\"M9 15V9.2a7 7 0 0 1 14 0v-4.5l3.2-2.4\" fill=\"none\" stroke=\"#8b5d0b\" stroke-width=\"3.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/><path d=\"M9 15V9.2a7 7 0 0 1 14 0v-4.5l3.2-2.4\" fill=\"none\" stroke=\"url(#yearUnlockGold)\" stroke-width=\"2.3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/><rect x=\"4\" y=\"14\" width=\"24\" height=\"16\" rx=\"3\" fill=\"url(#yearUnlockBody)\" stroke=\"#8b5d0b\" stroke-width=\"1.2\"/><path d=\"M6.5 16h19\" stroke=\"#fff3bd\" stroke-width=\"1.1\" stroke-linecap=\"round\" opacity=\".9\"/><circle cx=\"16\" cy=\"21\" r=\"2\" fill=\"#70470a\"/><path d=\"M16 22.7v3\" stroke=\"#70470a\" stroke-width=\"2\" stroke-linecap=\"round\"/></svg>":"<svg class=\"year-access-icon\" viewBox=\"0 0 32 32\" aria-hidden=\"true\"><defs><linearGradient id=\"yearLockGold\" x1=\"5\" y1=\"2\" x2=\"27\" y2=\"30\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0\" stop-color=\"#fff8ce\"/><stop offset=\".28\" stop-color=\"#f3d16d\"/><stop offset=\".62\" stop-color=\"#c58a1c\"/><stop offset=\"1\" stop-color=\"#87570b\"/></linearGradient><linearGradient id=\"yearLockBody\" x1=\"5\" y1=\"14\" x2=\"27\" y2=\"30\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0\" stop-color=\"#ffeaa0\"/><stop offset=\".5\" stop-color=\"#d69a22\"/><stop offset=\"1\" stop-color=\"#9a640d\"/></linearGradient></defs><path d=\"M9 15V9.2a7 7 0 0 1 14 0V15\" fill=\"none\" stroke=\"#8b5d0b\" stroke-width=\"3.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/><path d=\"M9 15V9.2a7 7 0 0 1 14 0V15\" fill=\"none\" stroke=\"url(#yearLockGold)\" stroke-width=\"2.3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/><rect x=\"4\" y=\"14\" width=\"24\" height=\"16\" rx=\"3\" fill=\"url(#yearLockBody)\" stroke=\"#8b5d0b\" stroke-width=\"1.2\"/><path d=\"M6.5 16h19\" stroke=\"#fff3bd\" stroke-width=\"1.1\" stroke-linecap=\"round\" opacity=\".9\"/><circle cx=\"16\" cy=\"21\" r=\"2\" fill=\"#70470a\"/><path d=\"M16 22.7v3\" stroke=\"#70470a\" stroke-width=\"2\" stroke-linecap=\"round\"/></svg>";
   card.append(title,label,sub,status);

   const openYear=async()=>{
    try{await window.drmcqPayments?.refresh?.()}catch{}
    if(window.drmcqPayments?.hasAccess(program,y)===true)renderSubjects(program,String(y));
    else startYearPreview(program,String(y));
   };
   card.addEventListener("click",openYear);

   const actions=document.createElement("div");actions.className="year-access-actions";
   const action=document.createElement("button");action.type="button";
   action.className="year-cta-button "+(hasAccess?"is-continue":"is-demo");
   action.innerHTML='<span class="year-cta-play" aria-hidden="true">▶</span><span>'+(hasAccess?"Continue":"Demo")+'</span>';
   action.addEventListener("click",event=>{event.stopPropagation();openYear();});
   actions.append(action);
   wrap.append(card,actions);grid.append(wrap);
  });
  $("#browseContent").replaceChildren(grid);updateStats();
}
async function startYearPreview(program,year){
 if(!window.drmcqAuth?.isDeviceAuthorized?.()){
  $("#authDialog")?.showModal();showToast("Sign in and verify this device to start the 10-question preview.");return;
 }
 clearInterval(examTimerInterval);examTimerInterval=null;examMode=false;isExamResult=false;examReviewMode=false;
 $(".persistent-search").classList.remove("hidden");$("#quizSection").classList.remove("exam-running");
 $("#examTimerPill").classList.add("hidden");$(".auto-next-label").classList.remove("hidden");
 $("#nextQuestion").onclick=nextQuestion;$("#prevQuestion").onclick=previousQuestion;
 path={program,year:String(year),subject:"Year preview",topic:"10 sample questions",previewOnly:true};
 questionIndex=0;chosenIndex=null;answered=false;score=0;activeQuestions=[];
 setActive("quizSection");$("#scoreText").nextElementSibling.textContent="Correct answers";
 $("#quizTitle").textContent=program+" · Year "+year+" Preview";
 $("#quizMeta").textContent="10 sample questions · Full access unlocks only after subscription approval";
 $("#questionText").textContent="Loading preview questions…";$("#options").replaceChildren();
 $("#feedback").classList.add("hidden");$("#nextQuestion").onclick=nextQuestion;
 makeBreadcrumbs($("#quizBreadcrumbs"),[
  {label:"Home",action:goHome},
  {label:program,action:()=>renderYears(program)},
  {label:"Year "+year+" preview",action:()=>startYearPreview(program,String(year))}
 ]);
 try{
  const rows=await window.drmcqFirestore.previewYearQuestions(program,year);
  activeQuestions=rows.slice(0,10).map(row=>normalizeQuestion(row,{topic:row.topic||"Preview"}));
 }catch(error){
  console.error("DrMCQ year preview failed:",error);showToast(error.message||"Could not load preview questions.");
 }
 if(!activeQuestions.length){
  $("#questionText").textContent="No published sample questions are available for this course and year yet.";
  $("#questionCount").textContent="NO PREVIEW QUESTIONS";$("#progressBar").style.width="0%";
  $("#options").replaceChildren();$("#nextQuestion").textContent="Back to years →";
  $("#nextQuestion").onclick=()=>renderYears(program);return;
 }
 renderQuestion();
}
function renderSubjects(program,year){path={program,year,subject:null,topic:null};setActive("browse");makeBreadcrumbs($("#breadcrumbs"),[{label:"Home",action:goHome},{label:program,action:()=>renderYears(program)},{label:"Year "+year,action:()=>renderSubjects(program,year)}]);$("#browseEyebrow").textContent=program+" · YEAR "+year;$("#browseTitle").textContent="Explore subjects";$("#browseSubtitle").textContent="Choose a subject to see its study topics.";$("#backBtn").textContent="← Years";$("#backBtn").onclick=()=>renderYears(program);const grid=document.createElement("div");grid.className="subject-grid";const subjects=curriculum[program][year]||{};Object.entries(subjects).forEach(([subject,topics],i)=>{const b=document.createElement("button");b.className="subject-card";b.innerHTML=`<span class="subject-icon">${["✚","◉","⌁","✳","＋","◇"][i%6]}</span><strong>${escapeHTML(subject)}</strong><small>${topics.length} topics · ${topics.reduce((n,t)=>n+topicQuestionCount(program,year,subject,t),0)} questions</small>`;b.onclick=()=>renderTopics(program,year,subject);grid.append(b)});$("#browseContent").replaceChildren(grid);updateStats()}
function renderTopics(program,year,subject){
 path={program,year,subject,topic:null};setActive("browse");
 makeBreadcrumbs($("#breadcrumbs"),[{label:"Home",action:goHome},{label:program,action:()=>renderYears(program)},{label:"Year "+year,action:()=>renderSubjects(program,year)},{label:subject,action:()=>renderTopics(program,year,subject)}]);
 $("#browseEyebrow").textContent=program+" · YEAR "+year;$("#browseTitle").textContent=subject;$("#browseSubtitle").textContent="Pick a topic to practise, or create a randomized subject-wide exam.";
 $("#backBtn").textContent="← Subjects";$("#backBtn").onclick=()=>renderSubjects(program,year);
 const toolbar=document.createElement("div");toolbar.className="exam-mode-bar";
 const info=document.createElement("div");
 const availableCount=(curriculum[program][year]?.[subject]||[]).reduce((n,t)=>n+topicQuestionCount(program,year,subject,t),0);
 info.innerHTML=`<strong>Exam Mode · ${availableCount} available questions</strong><small>Build a timed test using random questions from all topics in this subject and year.</small>`;
 const examBtn=document.createElement("button");examBtn.type="button";examBtn.className="button button-primary exam-mode-btn";examBtn.textContent="Set up Exam Mode →";examBtn.onclick=()=>openExamSetup(program,year,subject);
 toolbar.append(info,examBtn);
 const grid=document.createElement("div");grid.className="topic-grid";
 (curriculum[program][year]?.[subject]||[]).forEach(topic=>{
  const count=topicQuestionCount(program,year,subject,topic);
  const b=document.createElement("button");b.className="topic-card";
  b.innerHTML=`<span><strong>${escapeHTML(topic)}</strong><br><small>${count?count+" questions":"No published questions yet"}</small></span><span class="topic-arrow">→</span>`;
  b.onclick=()=>startQuiz(program,year,subject,topic);grid.append(b);
 });
 if(!grid.children.length)grid.innerHTML='<div class="empty-state">No topics added for this subject yet.</div>';
 $("#browseContent").replaceChildren(toolbar,grid);updateStats();
}
function goHome(){if(examMode){if(!confirm("Leave the active exam? Your answers will be discarded."))return;clearInterval(examTimerInterval);examTimerInterval=null;examMode=false}examReviewMode=false;$(".persistent-search").classList.remove("hidden");isExamResult=false;$("#quizSection").classList.remove("exam-running");$("#examTimerPill").classList.add("hidden");$(".auto-next-label").classList.remove("hidden");path={program:null,year:null,subject:null,topic:null};setActive("hero");updateStats()}
async function startQuiz(program,year,subject,topic){
 if(window.drmcqPayments?.hasAccess && !window.drmcqPayments.hasAccess(program,String(year))){
  window.drmcqPayments.openSubscription({program,year:String(year)});
  return;
 }
 clearInterval(examTimerInterval);examTimerInterval=null;examMode=false;isExamResult=false;examReviewMode=false;$("#remainingText").nextElementSibling.textContent="Questions in this set";$(".persistent-search").classList.remove("hidden");
 $("#quizSection").classList.remove("exam-running");$("#examTimerPill").classList.add("hidden");$(".auto-next-label").classList.remove("hidden");$("#nextQuestion").onclick=nextQuestion;$("#prevQuestion").onclick=previousQuestion;
 path={program,year:String(year),subject,topic};const target=topicKey(program,String(year),subject,topic);
 questionIndex=0;chosenIndex=null;answered=false;score=0;activeQuestions=[];setActive("quizSection");
 $("#scoreText").nextElementSibling.textContent="Correct answers";
 $("#quizTitle").textContent=topic;$("#quizMeta").textContent=`${program} · Year ${year} · ${subject}`;
 $("#questionText").textContent="Loading questions…";$("#options").replaceChildren();$("#feedback").classList.add("hidden");
 makeBreadcrumbs($("#quizBreadcrumbs"),[{label:"Home",action:goHome},{label:program,action:()=>renderYears(program)},{label:"Year "+year,action:()=>renderSubjects(program,year)},{label:subject,action:()=>renderTopics(program,year,subject)},{label:topic,action:()=>startQuiz(program,year,subject,topic)}]);
 try{await loadCloudForTopic(program,String(year),subject,topic)}catch(error){console.error("DrMCQ failed to load this topic:",error);showToast("Could not load published questions. Check Firestore rules and refresh.");}
 if(topicKey(path.program,String(path.year),path.subject,path.topic)!==target)return;
 const pool=getQuestions(program,String(year),subject,topic);
 activeQuestions=randomSample(pool,10);
 if(!activeQuestions.length){
  $("#questionText").textContent="No questions are available in this topic yet. Import a JSON file with the correct programme, year, subject and topic.";
  $("#options").replaceChildren();$("#questionCount").textContent="NO QUESTIONS";$("#progressBar").style.width="0%";
  $("#nextQuestion").textContent="Back to topics →";$("#nextQuestion").onclick=()=>renderTopics(program,String(year),subject);
  return;
 }
 renderQuestion();
}
function normalizeQuestion(q,defaults={}){const options=Array.isArray(q.options)?q.options:(q.options&&typeof q.options==="object"?Object.values(q.options):[]);let correct=q.correct_option??q.correctAnswer??q.answer??q.correct; if(typeof correct==="string"){const letter=correct.trim().toUpperCase();if(/^[A-Z]$/.test(letter))correct=letter.charCodeAt(0)-65;else if(options.includes(correct))correct=options.indexOf(correct);else if(/^\d+$/.test(correct))correct=Number(correct)}if(typeof correct==="string")correct=Number(correct);return {question:String(q.question??q.text??""),options:options.map(String),correct_option:Number.isFinite(correct)?correct:-1,explanation:String(q.explanation??q.rationale??""),difficulty:String(q.difficulty??"Standard"),topic:String(q.topic??defaults.topic??""),...({source:q.source||undefined})}}
function renderQuestion(){
 const q=activeQuestions[questionIndex];$("#feedback").classList.add("hidden");
 const reviewActive=Boolean(q)&&isExamResult&&examReviewMode;const practiceExplainActive=Boolean(q)&&!examMode&&!isExamResult&&answered;const aiPanelActive=reviewActive||practiceExplainActive;$("#quizSection").classList.toggle("review-mode",reviewActive);$("#examReviewTools").classList.toggle("hidden",!aiPanelActive);
 if(!q){
  $("#difficulty").textContent="Complete";$("#progressBar").style.width="100%";$("#showAnswer").classList.add("hidden");$("#prevQuestion").classList.add("hidden");$("#examTimerPill").classList.add("hidden");$(".auto-next-label").classList.add("hidden");
  $("#nextQuestion").textContent=path.previewOnly?"Back to years →":"Back to topics →";
  $("#nextQuestion").onclick=()=>{
   examReviewMode=false;isExamResult=false;$("#quizSection").classList.remove("exam-running","review-mode");
   if(path.previewOnly)renderYears(path.program);else renderTopics(path.program,path.year,path.subject);
  };
  if(isExamResult){
   const total=activeQuestions.length,answeredCount=Object.keys(examAnswers).length,unanswered=total-answeredCount;
   $("#questionCount").textContent="EXAM COMPLETE";$("#questionText").textContent=examEndReason==="time expired"?"Time is up — exam submitted":"Exam submitted";
   $("#options").innerHTML=`<div class="exam-results"><div class="exam-result-stat"><strong>${score}/${total}</strong><span>Correct answers</span></div><div class="exam-result-stat"><strong>${answeredCount}</strong><span>Answered</span></div><div class="exam-result-stat"><strong>${unanswered}</strong><span>Unanswered</span></div></div><div class="exam-review-note">Review your submitted choices below. Only your selected answer is highlighted: green if correct and red if incorrect.</div><div class="exam-result-actions"><button class="button button-primary" id="reviewExamBtn" type="button">See your answers →</button></div>`;
   $("#difficulty").textContent="Complete";$("#reviewExamBtn").onclick=()=>{if(reviewAnswerCorrectness.length!==activeQuestions.length)reviewAnswerCorrectness=activeQuestions.map((q,i)=>Object.prototype.hasOwnProperty.call(examAnswers,i)?examAnswers[i]===q.correct_option:null);examReviewMode=true;questionIndex=0;renderQuestion()};
  }else{$("#questionCount").textContent="SET COMPLETE";$("#questionText").textContent=activeQuestions.length?"You’ve reached the end of this question set.":"No questions available yet";$("#options").innerHTML=`<div class="empty-state">${activeQuestions.length?`Your score: ${score} out of ${activeQuestions.length}. Choose another topic to continue practising.`:"Ask the administrator to import a valid JSON question bank for this topic. Each quiz randomly selects up to 10 questions from the imported pool."}</div>`;}
  updateQuizStats();return;
 }
 if(examMode||reviewActive){chosenIndex=Object.prototype.hasOwnProperty.call(examAnswers,questionIndex)?examAnswers[questionIndex]:null;answered=chosenIndex!==null}else{chosenIndex=null;answered=false}
 $("#showAnswer").classList.toggle("hidden",examMode||reviewActive);$("#prevQuestion").classList.toggle("hidden",!examMode&&!reviewActive);$(".auto-next-label").classList.toggle("hidden",examMode||reviewActive);$("#examTimerPill").classList.toggle("hidden",!examMode);
 $("#nextQuestion").textContent=examMode?(questionIndex===activeQuestions.length-1?"Submit exam ✓":"Next question →"):(reviewActive?(questionIndex===activeQuestions.length-1?"Back to results →":"Next question →"):(questionIndex===activeQuestions.length-1?"Finish set →":"Next question →"));$("#nextQuestion").onclick=nextQuestion;$("#prevQuestion").disabled=questionIndex===0;
 $("#questionCount").textContent=`QUESTION ${questionIndex+1} / ${activeQuestions.length}`;$("#questionText").textContent=q.question;$("#difficulty").textContent=q.difficulty;$("#options").replaceChildren();
 const selectedIsCorrect=chosenIndex!==null&&(typeof reviewAnswerCorrectness[questionIndex]==="boolean"?reviewAnswerCorrectness[questionIndex]:chosenIndex===q.correct_option);
 q.options.forEach((option,i)=>{const btn=document.createElement("button");btn.className="option";btn.type="button";if(examMode&&chosenIndex===i)btn.classList.add("selected");if(reviewActive&&i===q.correct_option)btn.classList.add("correct");if(reviewActive&&chosenIndex===i){btn.classList.add("selected");if(!selectedIsCorrect)btn.classList.add("incorrect")}btn.innerHTML=`<span class="option-letter">${String.fromCharCode(65+i)}</span><span>${escapeHTML(option)}</span>`;if(reviewActive){btn.disabled=true;btn.setAttribute("aria-disabled","true")}else btn.onclick=()=>selectOption(i);$("#options").append(btn)});
 if(!examMode&&!reviewActive&&answered)$$(".option")[chosenIndex]?.classList.add("selected");
 if(aiPanelActive){const status=$("#reviewAnswerStatus");status.className="review-answer-status";if(chosenIndex===null){status.textContent=reviewActive?"Not answered":"Answer selected";status.classList.add("unanswered-text")}else if(selectedIsCorrect){status.textContent=reviewActive?"Your selected answer · Correct":"Correct answer";status.classList.add("correct-text")}else{status.textContent=reviewActive?"Your selected answer · Incorrect":"Incorrect — review the green option";status.classList.add("incorrect-text")}
  const cacheKey=`${questionIndex}:${q.question}:${chosenIndex}`,cached=aiExplanationCache.get(cacheKey),canExplain=Boolean(q.bankId&&q.questionId);$("#aiExplanation").classList.toggle("hidden",!cached);$("#aiExplanation").textContent=cached||"";$("#aiAllowanceText").textContent=!canExplain?"AI explanations require a published Firebase question bank.":(aiRemainingToday===null?"5 quick explanations per day":`${aiRemainingToday} quick explanation${aiRemainingToday===1?"":"s"} remaining today`);$("#askChatGPT").disabled=aiRequestPending||!canExplain;
 }else{$("#aiExplanation").classList.add("hidden");$("#aiExplanation").textContent="";$("#askChatGPT").disabled=false}
 $("#progressBar").style.width=`${(questionIndex+(reviewActive?1:0))/Math.max(1,activeQuestions.length)*100}%`;
 if(reviewActive){$("#questionText").classList.remove("review-page-transition");void $("#questionText").offsetWidth;$("#questionText").classList.add("review-page-transition")}updateQuizStats();
}
async function askChatGPTExplanation(){
 if(examMode){showToast("AI explanations are disabled during Exam Mode.");return}
 if(!isExamResult&&!answered){showToast("Choose an answer first to get an explanation.");return}
 if(aiRequestPending)return;
 clearTimeout(autoNextTimer);autoNextTimer=null;
 const q=activeQuestions[questionIndex];if(!q)return;const selected=isExamResult?(Object.prototype.hasOwnProperty.call(examAnswers,questionIndex)?examAnswers[questionIndex]:null):chosenIndex;const cacheKey=`${questionIndex}:${q.question}:${selected}`;
 if(aiExplanationCache.has(cacheKey)){$("#aiExplanation").classList.remove("hidden");$("#aiExplanation").textContent=aiExplanationCache.get(cacheKey);return}
 const aiButton=$("#askChatGPT"),panel=$("#aiExplanation");
 aiRequestPending=true;aiButton.disabled=true;aiButton.textContent="Preparing explanation…";panel.classList.remove("hidden");panel.textContent="Generating a quick explanation…";
 try{
  if(!window.drmcqAuth?.getCurrentUser?.())throw new Error("Sign in to use AI explanations.");
  if(!q.bankId||!q.questionId)throw new Error("AI explanations require a published Firebase question bank.");
  const isReview=isExamResult&&examReviewMode;
  if(isReview&&!activeExamResultId&&examSavePromise)await examSavePromise;
  if(isReview&&!activeExamResultId)throw new Error("This exam result could not be saved. Publish the updated Firestore rules, then submit another exam.");
  const token=await window.drmcqAuth.getIdToken();const deviceCredential=window.drmcqAuth.getDeviceCredential();const payload={mode:isReview?"review":"practice",attemptId:isReview?activeExamResultId:null,bankId:q.bankId,questionId:q.questionId,program:path.program,year:path.year,subject:path.subject,topic:q.topic||path.topic||"",question:q.question,options:q.options,selectedOption:selected};
  const response=await fetch("/api/ask-explanation",{method:"POST",headers:{"Content-Type":"application/json","Authorization":`Bearer ${token}`,"X-DrMCQ-Device-Credential":deviceCredential},body:JSON.stringify(payload)});
  const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||"AI explanation could not be generated. Please try again.");const explanation=String(data.explanation||"").trim();if(!explanation)throw new Error("The AI service returned an empty explanation. Please try again.");
  aiExplanationCache.set(cacheKey,explanation);aiRemainingToday=Number.isInteger(data.remaining)?data.remaining:aiRemainingToday;panel.textContent=explanation;$("#aiAllowanceText").textContent=aiRemainingToday===null?"Daily allowance applies":`${aiRemainingToday} quick explanation${aiRemainingToday===1?"":"s"} remaining today`;
 }catch(error){panel.textContent=error.message||"Could not generate an explanation. Please try again."}
 finally{aiRequestPending=false;aiButton.disabled=false;aiButton.innerHTML='<span aria-hidden="true">✦</span> Ask ChatGPT'}
}
function selectOption(i){
 if(examMode){
  examAnswers[questionIndex]=i;chosenIndex=i;answered=true;
  $$(".option").forEach((b,j)=>{b.classList.toggle("selected",j===i);b.classList.remove("correct","incorrect")});
  updateQuizStats();return;
 }
 if(answered)return;chosenIndex=i;answered=true;
 const q=activeQuestions[questionIndex];const correct=i===q.correct_option;if(correct)score++;
 $$(".option").forEach((b,j)=>{b.classList.toggle("selected",j===i);if(j===q.correct_option)b.classList.add("correct");if(j===i&&!correct)b.classList.add("incorrect")});
 showFeedback(correct);updateQuizStats();
 $("#examReviewTools").classList.remove("hidden");
 const status=$("#reviewAnswerStatus");status.className="review-answer-status";status.textContent=correct?"Your selected answer · Correct":"Your selected answer · Incorrect";status.classList.add(correct?"correct-text":"incorrect-text");
 $("#aiExplanation").classList.add("hidden");$("#aiExplanation").textContent="";
 const canExplain=Boolean(q.bankId&&q.questionId);$("#askChatGPT").disabled=!canExplain||aiRequestPending;$("#aiAllowanceText").textContent=canExplain?"5 quick explanations per day":"AI explanations require a published Firebase question bank.";
 if($("#autoNextToggle")?.checked){clearTimeout(autoNextTimer);autoNextTimer=setTimeout(nextQuestion,1400)}
}
function nextQuestion(){
 if(examMode){if(questionIndex<activeQuestions.length-1){questionIndex++;renderQuestion()}else{finishExam("submitted")}return}
 if(examReviewMode){if(questionIndex<activeQuestions.length-1){questionIndex++;renderQuestion()}else{questionIndex=activeQuestions.length;renderQuestion()}return}
 if(!activeQuestions.length){renderTopics(path.program,path.year,path.subject);return}
 if(questionIndex<activeQuestions.length-1){questionIndex++;renderQuestion()}else{questionIndex++;renderQuestion()}
}
function updateQuizStats(){
 if(examMode){
  const n=Object.keys(examAnswers).length;$("#scoreText").textContent=`${n} / ${activeQuestions.length}`;$("#scoreText").nextElementSibling.textContent="Answered questions";
  $("#remainingText").textContent=Math.max(0,activeQuestions.length-n);
 }else{
  $("#scoreText").textContent=`${score} / ${Math.min(questionIndex+(answered?1:0),activeQuestions.length)}`;
  $("#scoreText").nextElementSibling.textContent="Correct answers";
  $("#remainingText").textContent=isExamResult?activeQuestions.length:Math.max(0,activeQuestions.length-questionIndex);
 }
}
function openAdmin(){refreshUploadSubjects();$("#adminDialog").showModal()}
function refreshUploadSubjects(){const p=$("#uploadProgram").value,yearSelect=$("#uploadYear"),yearMap=curriculum[p]||{},availableYears=Object.keys(yearMap).sort((a,b)=>Number(a)-Number(b)),previousYear=yearSelect.value;yearSelect.replaceChildren();availableYears.forEach(y=>{const option=document.createElement("option");option.value=y;option.textContent="Year "+y;yearSelect.append(option)});yearSelect.value=availableYears.includes(previousYear)?previousYear:(availableYears[0]||"");const y=yearSelect.value,select=$("#uploadSubject");select.replaceChildren();Object.keys(yearMap[y]||{}).forEach(s=>{const o=document.createElement("option");o.value=s;o.textContent=s;select.append(o)});if(path.program===p&&String(path.year)===y&&path.subject&&[...select.options].some(o=>o.value===path.subject))select.value=path.subject;$("#uploadTopic").value=path.program===p&&String(path.year)===y&&path.subject?path.topic||"":""}
function showToast(msg){const t=$("#toast");t.textContent=msg;t.classList.remove("hidden");clearTimeout(showToast.timer);showToast.timer=setTimeout(()=>t.classList.add("hidden"),2600)}
function parseImport(raw){let data=JSON.parse(raw);let meta={};let qs;if(Array.isArray(data))qs=data;else if(data&&typeof data==="object"){meta={program:data.program,year:data.year,subject:data.subject,topic:data.topic};qs=data.questions||data.mcqs||data.items}if(!Array.isArray(qs))throw new Error("JSON must be an array or an object containing a questions array.");return {meta,qs}}
async function previewSelectedFile(){
 const file=$("#jsonFile").files[0],host=$("#filePicked");
 if(!file){host.textContent="";host.classList.add("hidden");return;}
 host.classList.remove("hidden");host.textContent="Reading JSON preview…";
 try{
  const {meta,qs}=parseImport(await file.text());
  const program=String(meta.program||$("#uploadProgram").value).toUpperCase();
  const year=String(meta.year||$("#uploadYear").value).replace(/\D/g,"");
  const subject=String(meta.subject||$("#uploadSubject").value);
  const topic=String(meta.topic||$("#uploadTopic").value||file.name.replace(/\.json$/i,"")).trim();
  const warnings=[];
  const filenameProgram=file.name.match(/(^|[^A-Z])(MBBS|BDS|BSC[_-]?NURSING|BMLT|BPT)(?=[^A-Z]|$)/i);
  if(filenameProgram){const detectedProgram=filenameProgram[2].toUpperCase().replace(/-/g,"_").replace(/^BSCNURSING$/,"BSC_NURSING");if(detectedProgram!==program)warnings.push(`filename says ${detectedProgram}, JSON metadata says ${program}`);}
  let filenameTopic=slug(file.name.replace(/\.json$/i,""));
  filenameTopic=filenameTopic.replace(/^(mbbs|bds)-year-?\d+-/,"");
  filenameTopic=filenameTopic.replace(new RegExp("^"+slug(subject)+"-"),"");
  filenameTopic=filenameTopic.replace(/-\d+-mcqs.*$/,"");
  if(filenameTopic&&filenameTopic.includes("-")&&slug(topic)!==filenameTopic&&!filenameTopic.includes(slug(topic)))warnings.push(`filename topic suggests "${filenameTopic.replace(/-/g," ")}" but JSON metadata says "${topic}"`);
  const filenameCount=file.name.match(/(?:^|[_\s-])(\d+)[_\s-]*MCQs\b/i);
  if(filenameCount&&Number(filenameCount[1])!==qs.length)warnings.push(`filename suggests ${filenameCount[1]} MCQs but JSON contains ${qs.length}`);
  host.textContent=`Detected: ${program} · Year ${year} · ${subject} · ${topic} · ${qs.length} question${qs.length===1?"":"s"}. JSON metadata determines the destination.${warnings.length?" WARNING: "+warnings.join("; ")+".":""}`;
 }catch(error){host.textContent="JSON preview failed: "+(error.message||"Invalid JSON.");}
}
async function importFile(){
 const file=$("#jsonFile").files[0],button=$("#uploadNow");
 if(!file){$("#uploadMessage").textContent="Choose a JSON file first.";return;}
 button.disabled=true;button.textContent="Publishing to Firebase…";$("#uploadMessage").textContent="Validating JSON before upload…";
 try{
  const {meta,qs}=parseImport(await file.text());
  const program=String(meta.program||$("#uploadProgram").value).toUpperCase();
  const year=String(meta.year||$("#uploadYear").value).replace(/\D/g,"");
  const subject=String(meta.subject||$("#uploadSubject").value);
  const topic=String(meta.topic||$("#uploadTopic").value||file.name.replace(/\.json$/i,"")).trim();
  if(!curriculum[program])throw new Error("Select a valid DrMCQ programme.");
  if(!curriculum[program][year])throw new Error(`Year ${year} is not available for ${program}.`);
  if(!curriculum[program][year][subject])throw new Error(`Subject "${subject}" is not in the ${program} Year ${year} curriculum.`);
  if(!topic)throw new Error("Enter a topic name.");
  if(!Array.isArray(qs)||!qs.length)throw new Error("The JSON file must contain at least one question.");
  const clean=qs.map((q,i)=>{
   if(!q||typeof q!=="object"||Array.isArray(q))throw new Error(`Question ${i+1} must be a JSON object.`);
   const nq=normalizeQuestion(q,{topic});
   if(!nq.question.trim())throw new Error(`Question ${i+1}: missing "question" text.`);
   if(nq.options.length<2||nq.options.some(x=>!String(x).trim()))throw new Error(`Question ${i+1}: "options" must contain at least two non-empty choices.`);
   if(!Number.isInteger(nq.correct_option)||nq.correct_option<0||nq.correct_option>=nq.options.length)throw new Error(`Question ${i+1}: "correct_option" must be a zero-based option index within the options array.`);
   if(new Set(nq.options).size!==nq.options.length)throw new Error(`Question ${i+1}: duplicate answer options found.`);
   return {...nq,topic};
  });
  const api=window.drmcqFirestore;
  if(!api?.publishQuestionBank)throw new Error("Firebase question-bank publishing has not initialized yet. Refresh after Cloudflare finishes deploying.");
  const published=await api.publishQuestionBank({program,year:Number(year),subject,topic,filename:file.name,questions:clean});
  uploadedFiles=uploadedFiles.filter(f=>f.bankId!==published.id);
  uploadedFiles.push({id:`cloud-${published.id}`,bankId:published.id,cloud:true,filename:file.name,program,year,subject,topic,questionCount:clean.length,uploadedAt:new Date().toISOString()});
  // Keep only metadata in local storage; the actual MCQs are stored in Firestore.
  saveUploadedFiles();
  if(!curriculum[program][year][subject].some(t=>t.toLowerCase()===topic.toLowerCase()))curriculum[program][year][subject].push(topic);
  await refreshCloudBanks({rerender:false});
  const publishedBank=cloudBanks.find(b=>b.id===published.id)||published;
  await loadCloudBank(publishedBank);
  $("#uploadMessage").textContent=`Published ${clean.length} question${clean.length===1?"":"s"} to Firebase: ${program} → Year ${year} → ${subject} → ${topic}. Available across devices.`;
  $("#filePicked").textContent=`✓ ${file.name} · ${clean.length} questions published to Firebase`;
  $("#filePicked").classList.remove("hidden");$("#jsonFile").value="";
  renderUploadedFiles();updateStats();
  if(path.program===program&&String(path.year)===year&&path.subject===subject)renderTopics(program,year,subject);
  showToast(`${clean.length} questions published`);
 }catch(error){
  $("#uploadMessage").textContent=error.message||"Could not publish this JSON file.";
  console.error("DrMCQ JSON publish failed:",{message:error.message||String(error),code:error.code||null});
 }finally{button.disabled=false;button.textContent="Import questions";}
}
function renderUploadedFiles(){
 const host=$("#uploadedFilesList");if(!host)return;host.replaceChildren();
 const localRecords=uploadedFiles.filter(f=>!f.cloud&&!f.bankId);
 const sourceBanks=document.documentElement.dataset.drmcqAdmin==="true"?adminBanks:cloudBanks;
 const remoteRecords=sourceBanks.map(b=>({id:b.id,bankId:b.id,cloud:true,published:b.published!==false,filename:b.filename||"Question bank",program:b.program,year:b.year,subject:b.subject,topic:b.topic,questionCount:Number(b.questionCount)||0}));
 const records=[...localRecords,...remoteRecords];
 if(!records.length){host.innerHTML='<div class="empty-state">No question banks published yet. Import a JSON file to add one.</div>';return;}
 records.forEach(file=>{
  const row=document.createElement("div");row.className="uploaded-file-row";
  const count=Number(file.questionCount??(file.questions||[]).length)||0;
  const info=document.createElement("div");info.className="uploaded-file-info";
  info.innerHTML=`<strong>${escapeHTML(file.filename)}</strong><small>${escapeHTML(file.program)} · Year ${escapeHTML(file.year)} · ${escapeHTML(file.subject)} · ${escapeHTML(file.topic)}<br>${count} questions · ${file.cloud?(file.published?"Published to Firebase":"Unpublished in Firebase"):"Saved in this browser only"}</small>`;
  if(file.cloud){
   if(file.published){const open=document.createElement("button");open.type="button";open.className="button button-outline";open.textContent="Open topic";open.onclick=()=>{closeAdminDialog();renderTopics(file.program,String(file.year),file.subject);};row.append(info,open)}else row.append(info);
   const toggle=document.createElement("button");toggle.type="button";toggle.className="button button-outline";toggle.textContent=file.published?"Unpublish":"Publish";
   toggle.onclick=async()=>{const action=file.published?"unpublish":"publish";if(!confirm(`${action==="unpublish"?"Unpublish":"Publish"} "${file.filename}"?`))return;toggle.disabled=true;try{await window.drmcqFirestore.setQuestionBankPublished(file.bankId,!file.published);await refreshCloudBanks({rerender:true});showToast(action==="unpublish"?"Question bank unpublished":"Question bank published")}catch(error){showToast(error.message||"Could not change publication status")}finally{toggle.disabled=false}};
   const remove=document.createElement("button");remove.type="button";remove.className="button button-outline remove-file";remove.textContent="Delete permanently";
   remove.onclick=async()=>{if(!confirm(`Permanently delete "${file.filename}" and all ${count} Firestore questions? This cannot be undone.`))return;remove.disabled=true;try{await window.drmcqFirestore.deleteQuestionBank(file.bankId);uploadedFiles=uploadedFiles.filter(f=>f.bankId!==file.bankId);saveUploadedFiles();await refreshCloudBanks({rerender:true});renderUploadedFiles();showToast(`Deleted ${count} questions`)}catch(error){showToast(error.message||"Could not delete this question bank")}finally{remove.disabled=false}};
   row.append(toggle,remove);
  }else{
   const edit=document.createElement("button");edit.type="button";edit.className="button button-outline edit-file";edit.textContent="Edit";edit.onclick=()=>renderFileEditor(file.id,row);
   const remove=document.createElement("button");remove.type="button";remove.className="button button-outline remove-file";remove.textContent="Remove";remove.onclick=()=>{if(!confirm(`Remove "${file.filename}" and its ${count} locally saved questions?`))return;uploadedFiles=uploadedFiles.filter(f=>f.id!==file.id);saveUploadedFiles();renderUploadedFiles();updateStats();if(path.program&&path.year&&path.subject)renderTopics(path.program,String(path.year),path.subject);showToast("Local import removed");};
   row.append(info,edit,remove);
  }
  host.append(row);
 });
}
function closeAdminDialog(){const d=$("#adminDialog");if(d?.open)d.close();}
function renderFileEditor(fileId,row){
 const f=uploadedFiles.find(x=>x.id===fileId);if(!f)return;
 const form=document.createElement("div");form.className="manage-edit-form";
 const pOpts=Object.keys(curriculum).map(p=>`<option ${p===f.program?"selected":""}>${escapeHTML(p)}</option>`).join("");
 form.innerHTML=`<label>Programme<select class="edit-program">${pOpts}</select></label><label>Year<select class="edit-year">${[1,2,3,4,5].map(y=>`<option value="${y}" ${String(y)===String(f.year)?"selected":""}>Year ${y}</option>`).join("")}</select></label><label class="full">Subject<select class="edit-subject"></select></label><label class="full">Topic<input class="edit-topic" value="${escapeAttr(f.topic)}" required></label><div class="manage-edit-actions"><button class="button button-outline cancel-edit" type="button">Cancel</button><button class="button button-primary save-edit" type="button">Save changes</button></div>`;
 row.after(form);const pp=form.querySelector(".edit-program"),yy=form.querySelector(".edit-year"),ss=form.querySelector(".edit-subject");
 function subjects(){ss.replaceChildren();Object.keys(curriculum[pp.value]?.[yy.value]||{}).forEach(s=>{const o=document.createElement("option");o.value=s;o.textContent=s;ss.append(o)});if([...ss.options].some(o=>o.value===f.subject))ss.value=f.subject}
 pp.onchange=subjects;yy.onchange=subjects;subjects();
 form.querySelector(".cancel-edit").onclick=()=>form.remove();
 form.querySelector(".save-edit").onclick=()=>{
  const program=pp.value,year=String(yy.value),subject=ss.value,topic=form.querySelector(".edit-topic").value.trim();
  if(!subject||!topic){showToast("Choose a subject and enter a topic");return}
  if(!curriculum[program][year][subject].some(t=>t.toLowerCase()===topic.toLowerCase()))curriculum[program][year][subject].push(topic);
  f.program=program;f.year=year;f.subject=subject;f.topic=topic;f.questions=f.questions.map(q=>({...q,topic}));
  saveUploadedFiles();renderUploadedFiles();updateStats();if(path.program&&path.year&&path.subject)renderTopics(path.program,path.year,path.subject);showToast("JSON file routing updated");
 };
}
function downloadSample(){const sample=[{question:"Which chamber of the heart pumps blood into the aorta?",options:["Right atrium","Right ventricle","Left atrium","Left ventricle"],correct_option:3,explanation:"The left ventricle ejects oxygenated blood into the aorta and systemic circulation.",difficulty:"Easy",topic:$("#uploadTopic").value||"Cardiovascular System"}];const blob=new Blob([JSON.stringify({program:$("#uploadProgram").value,year:Number($("#uploadYear").value),subject:$("#uploadSubject").value,topic:$("#uploadTopic").value||"Cardiovascular System",questions:sample},null,2)],{type:"application/json"});const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="drmcq-question-template.json";a.click();URL.revokeObjectURL(a.href)}
function doSearch(query){
 if(examMode)return;
 const q=query.trim().toLowerCase();if(!q){goHome();return}
 const topics=allTopics();
 const matches=topics.filter(x=>`${x.program} ${x.year} ${x.subject} ${x.topic}`.toLowerCase().includes(q));
 const questionMatches=[];
 topics.forEach(x=>getQuestions(x.program,x.year,x.subject,x.topic).forEach(question=>{
  if(String(question.question||"").toLowerCase().includes(q))questionMatches.push({...x,matchedQuestion:question.question});
 }));
 const distinctQuestionTopics=new Map();
 questionMatches.forEach(x=>{const k=topicKey(x.program,x.year,x.subject,x.topic);if(!distinctQuestionTopics.has(k))distinctQuestionTopics.set(k,x)});
 const questionTopicMatches=[...distinctQuestionTopics.values()].filter(x=>!matches.some(m=>topicKey(m.program,m.year,m.subject,m.topic)===topicKey(x.program,x.year,x.subject,x.topic)));
 const allMatches=[...matches,...questionTopicMatches];
 setActive("browse");
 makeBreadcrumbs($("#breadcrumbs"),[{label:"Home",action:goHome},{label:"Search",action:()=>doSearch(query)}]);
 $("#browseEyebrow").textContent="SEARCH RESULTS";$("#browseTitle").textContent=`Results for “${query}”`;
 $("#browseSubtitle").textContent=`${allMatches.length} matching topics${questionMatches.length?` · ${questionMatches.length} matching question${questionMatches.length===1?"":"s"}`:""}`;
 $("#backBtn").textContent="← Home";$("#backBtn").onclick=goHome;
 const grid=document.createElement("div");grid.className="topic-grid";
 allMatches.forEach(x=>{
  const b=document.createElement("button");b.className="topic-card";
  const questionHint=x.matchedQuestion?`<br><small>Question match: ${escapeHTML(x.matchedQuestion)}</small>`:"";
  b.innerHTML=`<span><strong>${escapeHTML(x.topic)}</strong><br><small>${x.program} · Year ${x.year} · ${escapeHTML(x.subject)}</small>${questionHint}</span><span class="topic-arrow">→</span>`;
  b.onclick=()=>startQuiz(x.program,x.year,x.subject,x.topic);grid.append(b);
 });
 if(!allMatches.length)grid.innerHTML='<div class="empty-state">No matching subjects, topics, or question text. Try a broader search.</div>';
 $("#browseContent").replaceChildren(grid);
}
async function init(){try{curriculum=JSON.parse(document.getElementById("curriculum-data").textContent)}catch(e){curriculum={}}try{JSON.parse(localStorage.getItem(CUSTOM_TOPICS_KEY)||"[]").forEach(x=>{if(curriculum[x.program]?.[x.year]?.[x.subject]&&!curriculum[x.program][x.year][x.subject].some(t=>t.toLowerCase()===x.topic.toLowerCase()))curriculum[x.program][x.year][x.subject].push(x.topic)})}catch(e){}const savedTheme=localStorage.getItem(THEME_KEY);if(savedTheme==="dark")document.body.classList.add("dark");updateThemeLogoAndIcon();$("#yearNow").textContent=new Date().getFullYear();$$("[data-program]").forEach(b=>b.addEventListener("click",()=>renderYears(b.dataset.program)));$("#homeBtn").onclick=goHome;$("#themeBtn").onclick=()=>{document.body.classList.toggle("dark");localStorage.setItem(THEME_KEY,document.body.classList.contains("dark")?"dark":"light");updateThemeLogoAndIcon()};$("#adminBtn").onclick=openAdmin;$("#uploadProgram").onchange=refreshUploadSubjects;$("#uploadYear").onchange=refreshUploadSubjects;$("#jsonFile").onchange=previewSelectedFile;$("#uploadNow").onclick=importFile;$("#downloadTemplate").onclick=downloadSample;$("#refreshUploads").onclick=renderUploadedFiles;renderUploadedFiles();$("#exitQuiz").onclick=()=>{if(examMode&&!confirm("Exit this exam? Your answers will be discarded."))return;cancelCurrentExam()};$("#prevQuestion").onclick=previousQuestion;$("#startExamBtn").onclick=beginExam;$("#cancelExamSetup").onclick=()=>$("#examSetupDialog").close();$("#examSelectAllTopics").addEventListener("change",e=>{$$("#examTopicSelection [data-exam-topic]").forEach(input=>input.checked=e.target.checked);refreshExamTopicSelection()});$("#examTopicSelection").addEventListener("change",e=>{if(e.target.matches("[data-exam-topic]"))refreshExamTopicSelection()});$("#showAnswer").onclick=()=>{if(!activeQuestions.length)return;showFeedback(true)};$("#curriculumNoteBtn").onclick=()=>$("#noteDialog").showModal();$("#viewProgressBtn").onclick=()=>{$("#studyProgressPanel").classList.toggle("hidden");if(!$("#studyProgressPanel").classList.contains("hidden"))loadExamHistory()};$("#refreshExamHistory").onclick=loadExamHistory;$("#footerHomeLink").onclick=e=>{e.preventDefault();goHome()};$("#footerAboutLink").onclick=e=>{e.preventDefault();goHome()};$("#footerShareBtn").onclick=()=>{const url="https://www.facebook.com/sharer/sharer.php?u="+encodeURIComponent(location.href);window.open(url,"_blank","noopener,noreferrer")};$("#askChatGPT").onclick=askChatGPTExplanation;let reviewTouchStartX=null;$(".question-card").addEventListener("touchstart",e=>{if(examReviewMode)reviewTouchStartX=e.changedTouches[0].clientX},{passive:true});$(".question-card").addEventListener("touchend",e=>{if(!examReviewMode||reviewTouchStartX===null)return;const dx=e.changedTouches[0].clientX-reviewTouchStartX;reviewTouchStartX=null;if(Math.abs(dx)>65){if(dx<0)nextQuestion();else previousQuestion()}},{passive:true});$("#searchInput").addEventListener("input",e=>{$(".persistent-search").classList.remove("hidden");clearTimeout(doSearch.timer);const value=e.target.value;doSearch.timer=setTimeout(()=>value.trim()?doSearch(value):goHome(),220)});document.addEventListener("keydown",e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"){e.preventDefault();$("#searchInput").focus()}if(e.key==="Escape"){$$("#adminDialog[open],#noteDialog[open]").forEach(d=>d.close())}});refreshUploadSubjects();updateStats()}
window.addEventListener("drmcq-firestore-ready",()=>refreshCloudBanks({rerender:true}));
window.addEventListener("drmcq-admin-status-changed",()=>refreshCloudBanks({rerender:true}));
window.addEventListener("drmcq-payments-ready",()=>{if(path?.program)renderYears(path.program);updateStats()});
init();
