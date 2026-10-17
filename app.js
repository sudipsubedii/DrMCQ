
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
let examSubmitting = false;
let examGradingFailed = false;
let isExamResult = false;
let examReviewMode = false;
let aiRequestPending = false;
const aiExplanationCache = new Map();
let aiRemainingToday = null;
let reviewAnswerCorrectness = [];
let activeExamResultId = null;
let activeSessionId = null;
let examSavePromise = null;
let adminBanks = [];
let examAnswers = {};
let examDeadline = null;
let examTimerInterval = null;
let examEndReason = "submitted";
let examSelected = {program:null,year:null,subject:null};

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
async function postDrmcqApi(endpoint,payload,{requireUser=false}={}){
 const headers={"Content-Type":"application/json"};
 const user=window.drmcqAuth?.getCurrentUser?.();
 if(requireUser&&!user)throw new Error("Sign in to continue.");
 if(user)headers.Authorization="Bearer "+await window.drmcqAuth.getIdToken();
 const response=await fetch(endpoint,{method:"POST",headers,credentials:"same-origin",body:JSON.stringify(payload)});
 const data=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(data.error||"The secure server request failed.");
 return data;
}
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
async function openExamSetup(program,year,subject){
 examSelected={program,year:String(year),subject};
 $("#examSetupDescription").textContent=`${program} · Year ${year} · ${subject}. Questions will be picked randomly across all ${subject} topics for this year.`;
 $("#examAvailable").textContent="Loading published questions…";
 $("#examQuestionCount").value="30";$("#examDurationMinutes").value="30";$("#examSetupMessage").textContent="";
 $("#examSetupDialog").showModal();
 try{await loadCloudForSubject(program,String(year),subject)}catch(error){console.error("DrMCQ exam question loading failed:",error);$("#examSetupMessage").textContent="Could not load published question banks. Refresh and try again.";}
 const pool=getSubjectQuestionPool(program,String(year),subject);
 $("#examAvailable").textContent=`${pool.length} question${pool.length===1?"":"s"} available across ${curriculum[program][String(year)]?.[subject]?.length||0} topics.`;
 const countInput=$("#examQuestionCount");countInput.max="100";countInput.value=String(pool.length?Math.min(30,pool.length):30);
}
async function beginExam(){
 const currentUser=window.drmcqAuth?.getCurrentUser?.();
 if(!currentUser){showToast("Sign in and verify your email before Exam Mode.");return}
 if(!currentUser.emailVerified){showToast("Verify your email before Exam Mode.");return}
 const {program,year,subject}=examSelected;
 const startButton=$("#startExamBtn"),count=Number($("#examQuestionCount").value),minutes=Number($("#examDurationMinutes").value);
 if(!Number.isInteger(count)||count<1||count>100){$("#examSetupMessage").textContent="Enter a whole-number question count from 1 to 100.";return}
 if(!Number.isInteger(minutes)||minutes<1||minutes>240){$("#examSetupMessage").textContent="Enter a whole-number time limit from 1 to 240 minutes.";return}
 startButton.disabled=true;startButton.textContent="Starting securely…";$("#examSetupMessage").textContent="";
 try{
  const session=await postDrmcqApi("/api/exam-session",{mode:"exam",program,year:Number(year),subject,questionCount:count,durationSeconds:minutes*60},{requireUser:true});
  if(!session.sessionId||!Array.isArray(session.questions)||!session.questions.length)throw new Error("The server did not create a usable exam session.");
  activeSessionId=session.sessionId;path={program,year:String(year),subject,topic:null};
  activeQuestions=session.questions.map(item=>({id:item.id||item.questionId,questionId:item.questionId||item.id,bankId:item.bankId,question:String(item.question||""),options:Array.isArray(item.options)?item.options.map(String):[],difficulty:String(item.difficulty||"Standard"),topic:String(item.topic||""),correct_option:-1,explanation:""}));
  if(activeQuestions.some(question=>!question.questionId||!question.bankId||question.options.length<2))throw new Error("The server returned an incomplete exam question.");
  questionIndex=0;chosenIndex=null;answered=false;score=0;examAnswers={};examMode=true;isExamResult=false;examReviewMode=false;
  activeExamResultId=null;examSavePromise=null;reviewAnswerCorrectness=[];examEndReason="submitted";examStartedAt=Date.now();examDeadline=Date.parse(session.expiresAt);
  if(!Number.isFinite(examDeadline)||examDeadline<=Date.now())throw new Error("The server returned an invalid exam deadline.");
  $("#examSetupDialog").close();examSubmitting=false;examGradingFailed=false;setActive("quizSection");$(".persistent-search").classList.add("hidden");$("#quizSection").classList.add("exam-running");
  makeBreadcrumbs($("#quizBreadcrumbs"),[{label:"Home",action:goHome},{label:program,action:()=>renderYears(program)},{label:"Year "+year,action:()=>renderSubjects(program,String(year))},{label:subject,action:()=>renderTopics(program,String(year),subject)},{label:"Exam Mode",action:()=>{}}]);
  $("#quizTitle").textContent=subject+" Exam";$("#quizMeta").textContent=program+" · Year "+year+" · "+activeQuestions.length+" random questions · "+minutes+" minutes";
  $("#showAnswer").classList.add("hidden");$(".auto-next-label").classList.add("hidden");$("#examTimerPill").classList.remove("hidden");$("#scoreText").nextElementSibling.textContent="Answered questions";
  $("#nextQuestion").textContent=activeQuestions.length===1?"Submit exam":"Next question →";renderQuestion();startExamTimer();
 }catch(error){activeSessionId=null;$("#examSetupMessage").textContent=error.message||"Could not create a secure exam session."}
 finally{startButton.disabled=false;startButton.textContent="Start exam →"}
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

async function finishExam(reason="submitted"){
 if(!examMode||examSubmitting)return;
 if(!activeSessionId){showToast("This exam has no secure server session. Restart Exam Mode.");return}
 examSubmitting=true;clearInterval(examTimerInterval);examTimerInterval=null;examEndReason=reason;$("#nextQuestion").disabled=true;$("#nextQuestion").textContent="Grading exam…";
 try{
  const saved=await persistExamResult(reason);if(!saved||!Array.isArray(saved.answers))throw new Error("The server could not grade and save this exam.");
  activeExamResultId=saved.id||activeSessionId;activeSessionId=activeExamResultId;score=Number(saved.correctCount)||0;examAnswers={};
  saved.answers.forEach((answer,i)=>{if(Number.isInteger(answer.selectedOption))examAnswers[i]=answer.selectedOption;if(activeQuestions[i]){activeQuestions[i].correct_option=answer.correctOption;activeQuestions[i].explanation=answer.explanation||""}});
  reviewAnswerCorrectness=saved.answers.map(answer=>typeof answer.correct==="boolean"?answer.correct:null);examGradingFailed=false;
 }catch(error){examGradingFailed=true;showToast(error.message||"Could not verify exam results. Reconnect and try again.")}
 finally{
  examSubmitting=false;examMode=false;isExamResult=true;examReviewMode=false;questionIndex=activeQuestions.length;chosenIndex=null;answered=false;
  $(".persistent-search").classList.remove("hidden");$("#quizSection").classList.remove("exam-running");$(".auto-next-label").classList.remove("hidden");$("#examTimerPill").classList.add("hidden");
  $("#nextQuestion").disabled=false;$("#scoreText").nextElementSibling.textContent="Correct answers";$("#remainingText").nextElementSibling.textContent="Questions in this set";renderQuestion();
 }
}
async function persistExamResult(reason){
 const user=window.drmcqAuth?.getCurrentUser?.();if(!user)throw new Error("Sign in to submit and grade an exam.");
 if(!user.emailVerified)throw new Error("Verify your email before using Exam Mode.");if(!activeSessionId)throw new Error("The secure exam session has expired. Restart Exam Mode.");
 const answers=activeQuestions.map((question,index)=>({questionId:question.questionId||question.id,selectedIndex:Object.prototype.hasOwnProperty.call(examAnswers,index)?examAnswers[index]:null}));
 if(!answers.length||answers.some(answer=>typeof answer.questionId!=="string"||!answer.questionId))throw new Error("The exam question list is incomplete.");
 return window.drmcqProgress.saveExamResult({sessionId:activeSessionId,endReason:reason,answers});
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
   const date=result.createdAt?.toDate?result.createdAt.toDate().toLocaleString():"Saved exam";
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
 const result=examHistoryCache.find(item=>item.id===resultId);if(!result||!result.reviewAvailable)return showToast("This saved result has no answer review.");
 try{
  showToast("Loading saved exam review…");const response=await window.drmcqProgress.loadExamAnswerKey(result.id);
  if(!Array.isArray(response.answers)||!response.answers.length)throw new Error("The server returned no saved exam answers.");
  activeQuestions=response.answers.map(answer=>({id:answer.questionId,bankId:answer.bankId,questionId:answer.questionId,question:String(answer.question||""),options:Array.isArray(answer.options)?answer.options.map(String):[],difficulty:String(answer.difficulty||"Standard"),topic:String(answer.topic||""),correct_option:Number.isInteger(answer.correctOption)?answer.correctOption:-1,explanation:String(answer.explanation||"")}));
  if(activeQuestions.some(question=>!question.questionId||!question.bankId||question.options.length<2))throw new Error("A saved exam question is incomplete.");
  examAnswers={};response.answers.forEach((answer,i)=>{if(Number.isInteger(answer.selectedOption))examAnswers[i]=answer.selectedOption});
  score=Number(result.correctCount)||0;reviewAnswerCorrectness=response.answers.map(answer=>typeof answer.correct==="boolean"?answer.correct:null);
  path={program:result.program,year:String(result.year),subject:result.subject,topic:null};examEndReason=result.endReason||"submitted";activeExamResultId=result.id;activeSessionId=result.id;
  examMode=false;isExamResult=true;examReviewMode=true;questionIndex=0;chosenIndex=null;answered=false;
  $("#authDialog").close();$(".persistent-search").classList.add("hidden");$("#quizSection").classList.remove("exam-running");
  $("#quizTitle").textContent=result.subject+" Exam Review";$("#quizMeta").textContent=result.program+" · Year "+result.year+" · Saved result · "+(result.percent||0)+"%";
  makeBreadcrumbs($("#quizBreadcrumbs"),[{label:"Home",action:goHome},{label:"Study progress",action:()=>{setActive("hero");$("#authDialog").showModal();$("#signedInActions").classList.remove("hidden");$("#studyProgressPanel").classList.remove("hidden");loadExamHistory()}},{label:"Saved exam review",action:()=>{}}]);
  setActive("quizSection");renderQuestion();
 }catch(error){showToast(error.message||"Saved exam review could not be loaded.");}
}
async function deleteSavedExam(resultId){
 if(!confirm("Delete this saved exam result from your study history?"))return;
 try{await window.drmcqProgress.deleteMyExamResult(resultId);await loadExamHistory();showToast("Exam result deleted")}
 catch(error){showToast(error.message||"Could not delete exam result")}
}
function previousQuestion(){if((examMode||examReviewMode)&&questionIndex>0){questionIndex--;renderQuestion()}}
function cancelCurrentExam(){
 clearInterval(examTimerInterval);examTimerInterval=null;examMode=false;isExamResult=false;activeSessionId=null;$(".persistent-search").classList.remove("hidden");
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
 const logo=$("#brandLogo");
 if(logo&&logo.dataset.darkSrc){logo.dataset.lightSrc ||= logo.src;logo.src=dark?logo.dataset.darkSrc:logo.dataset.lightSrc;}
}
function updateStats(){
 let subjects=0,topics=0;
 for(const p of Object.keys(curriculum))for(const y of Object.keys(curriculum[p])){subjects+=Object.keys(curriculum[p][y]).length;topics+=Object.values(curriculum[p][y]).reduce((n,a)=>n+a.length,0)}
 $("#subjectCount").textContent=subjects;$("#topicCount").textContent=topics;
 $("#questionTotal").textContent=Object.values(questionBank).reduce((n,a)=>n+a.length,0)+uploadedFiles.reduce((n,f)=>n+(!f.cloud&&!f.bankId?(f.questions||[]).length:0),0)+cloudBanks.reduce((n,b)=>n+(Number(b.questionCount)||0),0);
}
function crumb(label,callback){const b=document.createElement("button");b.className="crumb";b.textContent=label;b.onclick=callback;return b}
function makeBreadcrumbs(target,parts){target.replaceChildren();parts.forEach((part,i)=>{if(i){const sep=document.createElement("span");sep.textContent="›";target.append(sep)}target.append(crumb(part.label,part.action))})}
function renderYears(program){path={program,year:null,subject:null,topic:null};setActive("browse");makeBreadcrumbs($("#breadcrumbs"),[{label:"Home",action:goHome},{label:program,action:()=>renderYears(program)}]);$("#browseEyebrow").textContent=program+" CURRICULUM";$("#browseTitle").textContent="Choose a year";$("#browseSubtitle").textContent="Select a year to explore subjects and topics.";$("#backBtn").textContent="← Home";$("#backBtn").onclick=goHome;const grid=document.createElement("div");grid.className="year-grid";for(let y=1;y<=5;y++){const subjects=curriculum[program][String(y)]||{};const b=document.createElement("button");b.className="year-card";b.innerHTML=`<span class="year-number">0${y}</span><span class="year-label">Year ${y}</span><span class="year-sub">${Object.keys(subjects).length} subjects · ${Object.values(subjects).reduce((n,a)=>n+a.length,0)} topics</span>`;b.onclick=()=>renderSubjects(program,String(y));grid.append(b)}$("#browseContent").replaceChildren(grid);updateStats()}
function renderSubjects(program,year){path={program,year,subject:null,topic:null};setActive("browse");makeBreadcrumbs($("#breadcrumbs"),[{label:"Home",action:goHome},{label:program,action:()=>renderYears(program)},{label:"Year "+year,action:()=>renderSubjects(program,year)}]);$("#browseEyebrow").textContent=program+" · YEAR "+year;$("#browseTitle").textContent="Explore subjects";$("#browseSubtitle").textContent="Choose a subject to see its study topics.";$("#backBtn").textContent="← Years";$("#backBtn").onclick=()=>renderYears(program);const grid=document.createElement("div");grid.className="subject-grid";const subjects=curriculum[program][year]||{};Object.entries(subjects).forEach(([subject,topics],i)=>{const b=document.createElement("button");b.className="subject-card";b.innerHTML=`<span class="subject-icon">${["✚","◉","⌁","✳","＋","◇"][i%6]}</span><strong>${escapeHTML(subject)}</strong><small>${topics.length} topics · ${topics.reduce((n,t)=>n+topicQuestionCount(program,year,subject,t),0)} questions</small>`;b.onclick=()=>renderTopics(program,year,subject);grid.append(b)});$("#browseContent").replaceChildren(grid);updateStats()}
function renderTopics(program,year,subject){
 path={program,year,subject,topic:null};setActive("browse");
 makeBreadcrumbs($("#breadcrumbs"),[{label:"Home",action:goHome},{label:program,action:()=>renderYears(program)},{label:"Year "+year,action:()=>renderSubjects(program,year)},{label:subject,action:()=>renderTopics(program,year,subject)}]);
 $("#browseEyebrow").textContent=program+" · YEAR "+year;$("#browseTitle").textContent=subject;$("#browseSubtitle").textContent="Pick a topic to practise, or create a randomized subject-wide exam.";
 $("#backBtn").textContent="← Subjects";$("#backBtn").onclick=()=>renderSubjects(program,year);
 const toolbar=document.createElement("div");toolbar.className="exam-mode-bar";
 const info=document.createElement("div");
 const availableCount=(curriculum[program][year]?.[subject]||[]).reduce((n,t)=>n+topicQuestionCount(program,year,subject,t),0);
 const infoTitle=document.createElement("strong");infoTitle.textContent=`Exam Mode · ${availableCount} available questions`;const infoDetail=document.createElement("small");infoDetail.textContent="Build a timed test using random questions from all topics in this subject and year.";info.append(infoTitle,infoDetail);
 const examBtn=document.createElement("button");examBtn.type="button";examBtn.className="button button-primary exam-mode-btn";examBtn.textContent="Set up Exam Mode →";examBtn.onclick=()=>openExamSetup(program,year,subject);
 toolbar.append(info,examBtn);
 const grid=document.createElement("div");grid.className="topic-grid";
 (curriculum[program][year]?.[subject]||[]).forEach(topic=>{
  const count=topicQuestionCount(program,year,subject,topic);
  const b=document.createElement("button");b.className="topic-card";
  const topicInfo=document.createElement("span"),topicName=document.createElement("strong"),topicCount=document.createElement("small"),arrow=document.createElement("span");topicName.textContent=topic;topicCount.textContent=count?count+" questions":"No published questions yet";topicInfo.append(topicName,document.createElement("br"),topicCount);arrow.className="topic-arrow";arrow.textContent="→";b.replaceChildren(topicInfo,arrow);
  b.onclick=()=>startQuiz(program,year,subject,topic);grid.append(b);
 });
 if(!grid.children.length){const empty=document.createElement("div");empty.className="empty-state";empty.textContent="No topics added for this subject yet.";grid.append(empty)}
 $("#browseContent").replaceChildren(toolbar,grid);updateStats();
}
function goHome(){if(examMode){if(!confirm("Leave the active exam? Your answers will be discarded."))return;clearInterval(examTimerInterval);examTimerInterval=null;examMode=false}activeSessionId=null;examReviewMode=false;$(".persistent-search").classList.remove("hidden");isExamResult=false;$("#quizSection").classList.remove("exam-running");$("#examTimerPill").classList.add("hidden");$(".auto-next-label").classList.remove("hidden");path={program:null,year:null,subject:null,topic:null};setActive("hero");updateStats()}
async function startQuiz(program,year,subject,topic){
 clearInterval(examTimerInterval);examTimerInterval=null;examMode=false;isExamResult=false;examReviewMode=false;activeSessionId=null;
 $("#remainingText").nextElementSibling.textContent="Questions in this set";$(".persistent-search").classList.remove("hidden");$("#quizSection").classList.remove("exam-running","review-mode");$("#examTimerPill").classList.add("hidden");$(".auto-next-label").classList.remove("hidden");
 $("#showAnswer").classList.add("hidden");$("#nextQuestion").onclick=nextQuestion;$("#prevQuestion").onclick=previousQuestion;
 path={program,year:String(year),subject,topic};const target=topicKey(program,String(year),subject,topic);questionIndex=0;chosenIndex=null;answered=false;score=0;activeQuestions=[];examAnswers={};setActive("quizSection");
 $("#scoreText").nextElementSibling.textContent="Correct answers";$("#quizTitle").textContent=topic;$("#quizMeta").textContent=program+" · Year "+year+" · "+subject;
 $("#questionText").textContent="Creating a secure practice session…";$("#options").replaceChildren();$("#feedback").classList.add("hidden");$("#questionCount").textContent="LOADING QUESTIONS";
 makeBreadcrumbs($("#quizBreadcrumbs"),[{label:"Home",action:goHome},{label:program,action:()=>renderYears(program)},{label:"Year "+year,action:()=>renderSubjects(program,year)},{label:subject,action:()=>renderTopics(program,year,subject)},{label:topic,action:()=>startQuiz(program,year,subject,topic)}]);
 try{
  const session=await postDrmcqApi("/api/exam-session",{mode:"practice",program,year:Number(year),subject,topic,questionCount:10});
  if(topicKey(path.program,String(path.year),path.subject,path.topic)!==target)return;
  if(!session.sessionId||!Array.isArray(session.questions)||!session.questions.length)throw new Error("No published questions are available for this topic.");
  activeSessionId=session.sessionId;activeQuestions=session.questions.map(item=>({id:item.id||item.questionId,questionId:item.questionId||item.id,bankId:item.bankId,question:String(item.question||""),options:Array.isArray(item.options)?item.options.map(String):[],difficulty:String(item.difficulty||"Standard"),topic:String(item.topic||topic),correct_option:-1,explanation:""}));
  if(activeQuestions.some(question=>!question.questionId||!question.bankId||question.options.length<2))throw new Error("The server returned an incomplete practice question.");
  $("#quizMeta").textContent=program+" · Year "+year+" · "+subject+" · "+activeQuestions.length+" server-selected questions";renderQuestion();
 }catch(error){
  if(topicKey(path.program,String(path.year),path.subject,path.topic)!==target)return;
  activeSessionId=null;activeQuestions=[];$("#questionCount").textContent="QUESTIONS UNAVAILABLE";$("#questionText").textContent=error.message||"Could not create a secure practice session. Try again.";
  $("#options").replaceChildren();$("#feedback").classList.add("hidden");$("#showAnswer").classList.add("hidden");$("#nextQuestion").disabled=false;$("#nextQuestion").textContent="Back to topics →";$("#nextQuestion").onclick=()=>renderTopics(program,String(year),subject);showToast(error.message||"Could not create a secure practice session.");
 }
}
function normalizeQuestion(q,defaults={}){const options=Array.isArray(q.options)?q.options:(q.options&&typeof q.options==="object"?Object.values(q.options):[]);let correct=q.correct_option??q.correctOption??q.correctAnswer??q.answer??q.correct; if(typeof correct==="string"){const letter=correct.trim().toUpperCase();if(/^[A-Z]$/.test(letter))correct=letter.charCodeAt(0)-65;else if(options.includes(correct))correct=options.indexOf(correct);else if(/^\d+$/.test(correct))correct=Number(correct)}if(typeof correct==="string")correct=Number(correct);return {question:String(q.question??q.text??""),options:options.map(String),correct_option:Number.isFinite(correct)?correct:-1,explanation:String(q.explanation??q.rationale??""),difficulty:String(q.difficulty??"Standard"),topic:String(q.topic??defaults.topic??""),...({source:q.source||undefined})}}
function renderQuestion(){
 const q=activeQuestions[questionIndex];$("#feedback").classList.add("hidden");
 const reviewActive=Boolean(q)&&isExamResult&&examReviewMode;const practiceExplainActive=Boolean(q)&&!examMode&&!isExamResult&&answered;const aiPanelActive=reviewActive||practiceExplainActive;$("#quizSection").classList.toggle("review-mode",reviewActive);$("#examReviewTools").classList.toggle("hidden",!aiPanelActive);
 if(!q){
  $("#difficulty").textContent="Complete";$("#progressBar").style.width="100%";$("#showAnswer").classList.add("hidden");$("#prevQuestion").classList.add("hidden");$("#examTimerPill").classList.add("hidden");$(".auto-next-label").classList.add("hidden");
  $("#nextQuestion").textContent="Back to topics →";$("#nextQuestion").onclick=()=>{examReviewMode=false;isExamResult=false;$("#quizSection").classList.remove("exam-running","review-mode");renderTopics(path.program,path.year,path.subject)};
  if(isExamResult){
   if(examGradingFailed){
    $("#questionCount").textContent="RESULT UNAVAILABLE";$("#questionText").textContent="Your answers could not be verified. Reconnect and take the exam again.";
    $("#options").replaceChildren();const retry=document.createElement("button");retry.className="button button-primary";retry.textContent="Back to topics";retry.onclick=()=>renderTopics(path.program,path.year,path.subject);$("#options").append(retry);
   }else{
    const total=activeQuestions.length,answeredCount=Object.keys(examAnswers).length,unanswered=total-answeredCount;
   $("#questionCount").textContent="EXAM COMPLETE";$("#questionText").textContent=examEndReason==="time expired"?"Time is up — exam submitted":"Exam submitted";
   $("#options").innerHTML=`<div class="exam-results"><div class="exam-result-stat"><strong>${score}/${total}</strong><span>Correct answers</span></div><div class="exam-result-stat"><strong>${answeredCount}</strong><span>Answered</span></div><div class="exam-result-stat"><strong>${unanswered}</strong><span>Unanswered</span></div></div><div class="exam-review-note">Review your submitted choices below. Only your selected answer is highlighted: green if correct and red if incorrect.</div><div class="exam-result-actions"><button class="button button-primary" id="reviewExamBtn" type="button">See your answers →</button></div>`;
   $("#difficulty").textContent="Complete";$("#reviewExamBtn").onclick=()=>{if(reviewAnswerCorrectness.length!==activeQuestions.length)reviewAnswerCorrectness=activeQuestions.map((q,i)=>Object.prototype.hasOwnProperty.call(examAnswers,i)?examAnswers[i]===q.correct_option:null);examReviewMode=true;questionIndex=0;renderQuestion()};
  }}else{$("#questionCount").textContent="SET COMPLETE";$("#questionText").textContent=activeQuestions.length?"You’ve reached the end of this question set.":"No questions available yet";$("#options").innerHTML=`<div class="empty-state">${activeQuestions.length?`Your score: ${score} out of ${activeQuestions.length}. Choose another topic to continue practising.`:"Ask the administrator to import a valid JSON question bank for this topic. Each quiz randomly selects up to 10 questions from the imported pool."}</div>`;}
  updateQuizStats();return;
 }
 if(examMode||reviewActive){chosenIndex=Object.prototype.hasOwnProperty.call(examAnswers,questionIndex)?examAnswers[questionIndex]:null;answered=chosenIndex!==null}else{chosenIndex=null;answered=false}
 $("#showAnswer").classList.toggle("hidden",examMode||reviewActive||!answered);$("#prevQuestion").classList.toggle("hidden",!examMode&&!reviewActive);$(".auto-next-label").classList.toggle("hidden",examMode||reviewActive);$("#examTimerPill").classList.toggle("hidden",!examMode);
 $("#nextQuestion").textContent=examMode?(questionIndex===activeQuestions.length-1?"Submit exam ✓":"Next question →"):(reviewActive?(questionIndex===activeQuestions.length-1?"Back to results →":"Next question →"):(questionIndex===activeQuestions.length-1?"Finish set →":"Next question →"));$("#nextQuestion").onclick=nextQuestion;$("#prevQuestion").disabled=questionIndex===0;
 $("#questionCount").textContent=`QUESTION ${questionIndex+1} / ${activeQuestions.length}`;$("#questionText").textContent=q.question;$("#difficulty").textContent=q.difficulty;$("#options").replaceChildren();
 const selectedIsCorrect=chosenIndex!==null&&(typeof reviewAnswerCorrectness[questionIndex]==="boolean"?reviewAnswerCorrectness[questionIndex]:chosenIndex===q.correct_option);
 q.options.forEach((option,i)=>{const btn=document.createElement("button");btn.className="option";btn.type="button";if(examMode&&chosenIndex===i)btn.classList.add("selected");if(reviewActive&&i===q.correct_option)btn.classList.add("correct");if(reviewActive&&chosenIndex===i){btn.classList.add("selected");if(!selectedIsCorrect)btn.classList.add("incorrect")}const letter=document.createElement("span");letter.className="option-letter";letter.textContent=String.fromCharCode(65+i);const choice=document.createElement("span");choice.textContent=option;btn.replaceChildren(letter,choice);if(reviewActive){btn.disabled=true;btn.setAttribute("aria-disabled","true")}else btn.onclick=()=>selectOption(i);$("#options").append(btn)});
 if(!examMode&&!reviewActive&&answered)$$(".option")[chosenIndex]?.classList.add("selected");
 if(aiPanelActive){const status=$("#reviewAnswerStatus");status.className="review-answer-status";if(chosenIndex===null){status.textContent=reviewActive?"Not answered":"Answer selected";status.classList.add("unanswered-text")}else if(selectedIsCorrect){status.textContent=reviewActive?"Your selected answer · Correct":"Correct answer";status.classList.add("correct-text")}else{status.textContent=reviewActive?"Your selected answer · Incorrect":"Incorrect — review the green option";status.classList.add("incorrect-text")}
  const cacheKey=`${questionIndex}:${q.question}:${chosenIndex}`,cached=aiExplanationCache.get(cacheKey),canExplain=Boolean(activeSessionId&&q.bankId&&q.questionId&&Number.isInteger(chosenIndex));$("#aiExplanation").classList.toggle("hidden",!cached);$("#aiExplanation").textContent=cached||"";$("#aiAllowanceText").textContent=!canExplain?"AI explanations require a published Firebase question bank.":(aiRemainingToday===null?"5 quick explanations per day":`${aiRemainingToday} quick explanation${aiRemainingToday===1?"":"s"} remaining today`);$("#askChatGPT").disabled=aiRequestPending||!canExplain;
 }else{$("#aiExplanation").classList.add("hidden");$("#aiExplanation").textContent="";$("#askChatGPT").disabled=false}
 $("#progressBar").style.width=`${(questionIndex+(reviewActive?1:0))/Math.max(1,activeQuestions.length)*100}%`;
 if(reviewActive){$("#questionText").classList.remove("review-page-transition");void $("#questionText").offsetWidth;$("#questionText").classList.add("review-page-transition")}updateQuizStats();
}
async function askChatGPTExplanation(){
 if(examMode){showToast("AI explanations are disabled during Exam Mode.");return}
 if(!isExamResult&&!answered){showToast("Choose an answer first to get an explanation.");return}
 if(aiRequestPending)return;clearTimeout(autoNextTimer);autoNextTimer=null;
 const q=activeQuestions[questionIndex];if(!q)return;
 const selected=isExamResult?(Object.prototype.hasOwnProperty.call(examAnswers,questionIndex)?examAnswers[questionIndex]:null):chosenIndex;
 if(!Number.isInteger(selected)){showToast("Choose an answer before requesting an explanation.");return}
 const cacheKey=questionIndex+":"+q.question+":"+selected;
 if(aiExplanationCache.has(cacheKey)){$("#aiExplanation").classList.remove("hidden");$("#aiExplanation").textContent=aiExplanationCache.get(cacheKey);return}
 const aiButton=$("#askChatGPT"),panel=$("#aiExplanation");aiRequestPending=true;aiButton.disabled=true;aiButton.textContent="Preparing explanation…";panel.classList.remove("hidden");panel.textContent="Generating a quick explanation…";
 try{
  if(!window.drmcqAuth?.getCurrentUser?.())throw new Error("Sign in to use AI explanations.");
  if(!activeSessionId||!q.questionId)throw new Error("This question has no secure server session. Start the topic again.");
  const isReview=isExamResult&&examReviewMode;if(isReview&&!activeExamResultId)throw new Error("This exam result is not available for review.");
  const token=await window.drmcqAuth.getIdToken(),payload={mode:isReview?"review":"practice",attemptId:isReview?activeExamResultId:undefined,sessionId:isReview?activeExamResultId:activeSessionId,questionId:q.questionId,selectedIndex:selected};
  const response=await fetch("/api/explain",{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+token},credentials:"same-origin",body:JSON.stringify(payload)});
  const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||"AI explanation could not be generated. Please try again.");
  const explanation=String(data.explanation||"").trim();if(!explanation)throw new Error("The AI service returned an empty explanation. Please try again.");
  aiExplanationCache.set(cacheKey,explanation);aiRemainingToday=Number.isInteger(data.remaining)?data.remaining:aiRemainingToday;panel.textContent=explanation;
  $("#aiAllowanceText").textContent=aiRemainingToday===null?"Daily allowance applies":aiRemainingToday+" quick explanation"+(aiRemainingToday===1?"":"s")+" remaining today";
 }catch(error){panel.textContent=error.message||"Could not generate an explanation. Please try again."}
 finally{aiRequestPending=false;aiButton.disabled=false;aiButton.textContent="Ask ChatGPT"}
}
async function selectOption(i){
 if(examSubmitting)return;
 if(examMode){examAnswers[questionIndex]=i;chosenIndex=i;answered=true;$("#showAnswer").classList.add("hidden");$$(".option").forEach((button,j)=>{button.classList.toggle("selected",j===i);button.classList.remove("correct","incorrect")});updateQuizStats();return}
 if(answered)return;
 const q=activeQuestions[questionIndex];if(!q||!activeSessionId||!q.questionId)return;
 chosenIndex=i;answered=true;$("#showAnswer").classList.add("hidden");const buttons=$$(".option");buttons.forEach((button,j)=>{button.classList.toggle("selected",j===i);button.disabled=true});
 $("#feedback").classList.remove("hidden");$("#feedback").textContent="Checking your answer…";
 try{
  const data=await postDrmcqApi("/api/check",{mode:"practice",sessionId:activeSessionId,questionId:q.questionId,selectedIndex:i});
  q.correct_option=data.correctOption;q.explanation=data.explanation||"";const correct=data.correct===true;if(correct)score++;
  buttons.forEach((button,j)=>{button.classList.toggle("correct",j===q.correct_option);button.classList.toggle("incorrect",j===i&&!correct)});
  showFeedback(correct);updateQuizStats();$("#examReviewTools").classList.remove("hidden");
  const status=$("#reviewAnswerStatus");status.className="review-answer-status";status.textContent=correct?"Your selected answer · Correct":"Your selected answer · Incorrect";status.classList.add(correct?"correct-text":"incorrect-text");
  $("#aiExplanation").classList.add("hidden");$("#aiExplanation").textContent="";$("#askChatGPT").disabled=!(q.bankId&&q.questionId)||aiRequestPending;$("#aiAllowanceText").textContent="5 quick explanations per day";$("#showAnswer").classList.remove("hidden");
  if($("#autoNextToggle")?.checked){clearTimeout(autoNextTimer);autoNextTimer=setTimeout(nextQuestion,1400)}
 }catch(error){answered=false;chosenIndex=null;buttons.forEach(button=>{button.disabled=false;button.classList.remove("selected","correct","incorrect")});$("#feedback").classList.add("hidden");$("#showAnswer").classList.add("hidden");showToast(error.message||"Could not check your answer.")}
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
function openAdmin(){const dialog=$("#adminDialog");if(!dialog){showToast("Administrator access is required.");return}refreshUploadSubjects();dialog.showModal()}
function refreshUploadSubjects(){const pInput=$("#uploadProgram"),yInput=$("#uploadYear"),select=$("#uploadSubject");if(!pInput||!yInput||!select)return;const p=pInput.value,y=yInput.value;select.replaceChildren();Object.keys(curriculum[p]?.[y]||{}).forEach(s=>{const o=document.createElement("option");o.value=s;o.textContent=s;select.append(o)});if(path.program===p&&path.year===y&&path.subject&&[...select.options].some(o=>o.value===path.subject))select.value=path.subject;$("#uploadTopic").value=path.program===p&&path.year===y&&path.subject?path.topic||"":""}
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
  const filenameProgram=file.name.match(/(^|[^A-Z])(MBBS|BDS)(?=[^A-Z]|$)/i);
  if(filenameProgram&&filenameProgram[2].toUpperCase()!==program)warnings.push(`filename says ${filenameProgram[2].toUpperCase()}, JSON metadata says ${program}`);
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
  if(!curriculum[program])throw new Error("Programme must be MBBS or BDS.");
  if(!curriculum[program][year])throw new Error("Year must be between 1 and 5.");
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
 if(!records.length){const empty=document.createElement("div");empty.className="empty-state";empty.textContent="No question banks published yet. Import a JSON file to add one.";host.append(empty);return;}
 records.forEach(file=>{
  const row=document.createElement("div");row.className="uploaded-file-row";
  const count=Number(file.questionCount??(file.questions||[]).length)||0;
  const info=document.createElement("div");info.className="uploaded-file-info";
  const fileTitle=document.createElement("strong"),fileDetail=document.createElement("small");fileTitle.textContent=file.filename||"Question bank";fileDetail.textContent=`${file.program} · Year ${file.year} · ${file.subject} · ${file.topic} · ${count} questions · ${file.cloud?(file.published?"Published to Firebase":"Unpublished in Firebase"):"Saved in this browser only"}`;info.append(fileTitle,fileDetail);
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
  const resultInfo=document.createElement("span"),resultTopic=document.createElement("strong"),resultMeta=document.createElement("small"),arrow=document.createElement("span");resultTopic.textContent=x.topic;resultMeta.textContent=`${x.program} · Year ${x.year} · ${x.subject}`;resultInfo.append(resultTopic,document.createElement("br"),resultMeta);if(x.matchedQuestion){const match=document.createElement("small");match.textContent="Question match: "+x.matchedQuestion;resultInfo.append(document.createElement("br"),match)}arrow.className="topic-arrow";arrow.textContent="→";b.replaceChildren(resultInfo,arrow);
  b.onclick=()=>startQuiz(x.program,x.year,x.subject,x.topic);grid.append(b);
 });
 if(!allMatches.length){const empty=document.createElement("div");empty.className="empty-state";empty.textContent="No matching subjects, topics, or question text. Try a broader search.";grid.append(empty)}
 $("#browseContent").replaceChildren(grid);
}
let adminPanelMounted=false;
let adminMountPromise=null;
async function mountAdminDialog(){
 if(document.documentElement.dataset.drmcqAdmin!=="true")return;
 if(adminPanelMounted&&$("#adminDialog")&&$("#adminBtn"))return;
 if(adminMountPromise)return adminMountPromise;
 const job=(async()=>{
  const response=await fetch("./admin-panel.html",{cache:"no-store",credentials:"same-origin"});
  if(!response.ok)throw new Error("Admin panel file is unavailable ("+response.status+").");
  const markup=await response.text();if(markup.length>80000)throw new Error("Admin panel markup is unexpectedly large.");
  const parsed=new DOMParser().parseFromString(markup,"text/html"),sourceButton=parsed.querySelector("#adminBtn"),sourceDialog=parsed.querySelector("#adminDialog"),slot=$("#adminButtonSlot");
  if(!sourceButton||!sourceDialog||!slot)throw new Error("Admin panel markup is incomplete.");
  if(document.documentElement.dataset.drmcqAdmin!=="true")return;
  const button=document.importNode(sourceButton,true),dialog=document.importNode(sourceDialog,true);
  button.classList.remove("hidden");button.removeAttribute("aria-hidden");slot.replaceChildren(button);document.body.append(dialog);adminPanelMounted=true;button.onclick=openAdmin;
  $("#uploadProgram").onchange=refreshUploadSubjects;$("#uploadYear").onchange=refreshUploadSubjects;$("#jsonFile").onchange=previewSelectedFile;$("#uploadNow").onclick=importFile;
  $("#downloadTemplate").onclick=downloadSample;$("#refreshUploads").onclick=renderUploadedFiles;refreshUploadSubjects();renderUploadedFiles();
 })();
 adminMountPromise=job;
 try{await job}
 catch(error){console.error("DrMCQ admin panel could not load:",error);if(document.documentElement.dataset.drmcqAdmin==="true")showToast("Administrator panel could not load. Refresh and retry.")}
 finally{if(adminMountPromise===job)adminMountPromise=null}
}
function unmountAdminDialog(){
 const dialog=$("#adminDialog");if(dialog&&dialog.open)dialog.close();if(dialog)dialog.remove();
 const button=$("#adminBtn");if(button)button.remove();adminPanelMounted=false;
}
window.drmcqMountAdminDialog=mountAdminDialog;
window.drmcqUnmountAdminDialog=unmountAdminDialog;
function init(){try{curriculum=JSON.parse(document.getElementById("curriculum-data").textContent)}catch(e){curriculum={}}try{JSON.parse(localStorage.getItem(CUSTOM_TOPICS_KEY)||"[]").forEach(x=>{if(curriculum[x.program]?.[x.year]?.[x.subject]&&!curriculum[x.program][x.year][x.subject].some(t=>t.toLowerCase()===x.topic.toLowerCase()))curriculum[x.program][x.year][x.subject].push(x.topic)})}catch(e){}const savedTheme=localStorage.getItem(THEME_KEY);if(savedTheme==="dark")document.body.classList.add("dark");updateThemeLogoAndIcon();$("#yearNow").textContent=new Date().getFullYear();$$("[data-program]").forEach(b=>b.addEventListener("click",()=>renderYears(b.dataset.program)));$("#homeBtn").onclick=goHome;$("#themeBtn").onclick=()=>{document.body.classList.toggle("dark");localStorage.setItem(THEME_KEY,document.body.classList.contains("dark")?"dark":"light");updateThemeLogoAndIcon()};$("#exitQuiz").onclick=()=>{if(examMode&&!confirm("Exit this exam? Your answers will be discarded."))return;cancelCurrentExam()};$("#prevQuestion").onclick=previousQuestion;$("#startExamBtn").onclick=beginExam;$("#cancelExamSetup").onclick=()=>$("#examSetupDialog").close();$("#showAnswer").onclick=()=>{if(!activeQuestions.length)return;showFeedback(true)};$("#curriculumNoteBtn").onclick=()=>$("#noteDialog").showModal();$("#viewProgressBtn").onclick=()=>{$("#studyProgressPanel").classList.toggle("hidden");if(!$("#studyProgressPanel").classList.contains("hidden"))loadExamHistory()};$("#refreshExamHistory").onclick=loadExamHistory;$("#footerHomeLink").onclick=e=>{e.preventDefault();goHome()};$("#footerShareBtn").onclick=()=>{const url="https://www.facebook.com/sharer/sharer.php?u="+encodeURIComponent(location.href);window.open(url,"_blank","noopener,noreferrer")};$("#askChatGPT").onclick=askChatGPTExplanation;let reviewTouchStartX=null;$(".question-card").addEventListener("touchstart",e=>{if(examReviewMode)reviewTouchStartX=e.changedTouches[0].clientX},{passive:true});$(".question-card").addEventListener("touchend",e=>{if(!examReviewMode||reviewTouchStartX===null)return;const dx=e.changedTouches[0].clientX-reviewTouchStartX;reviewTouchStartX=null;if(Math.abs(dx)>65){if(dx<0)nextQuestion();else previousQuestion()}},{passive:true});$("#searchInput").addEventListener("input",e=>{$(".persistent-search").classList.remove("hidden");clearTimeout(doSearch.timer);const value=e.target.value;doSearch.timer=setTimeout(()=>value.trim()?doSearch(value):goHome(),220)});document.addEventListener("keydown",e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"){e.preventDefault();$("#searchInput").focus()}if(e.key==="Escape"){$$("#adminDialog[open],#noteDialog[open]").forEach(d=>d.close())}});updateStats()}
window.addEventListener("drmcq-firestore-ready",()=>refreshCloudBanks({rerender:true}));
window.addEventListener("drmcq-admin-status-changed",event=>{if(event.detail?.isAdmin)mountAdminDialog();else unmountAdminDialog();refreshCloudBanks({rerender:true})});
init();
