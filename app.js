import { installGlobalErrorHandlers, screenLifecycle, startINPMonitoring } from "./runtime.js";
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const STORE_KEY = "drmcq.questions.v1";
const THEME_KEY = "drmcq.theme";
const CUSTOM_TOPICS_KEY = "drmcq.customTopics.v1";
let curriculum = {};
let path = {program:null, year:null, subject:null, topic:null};
let activeQuestions = [];
let questionIndex = 0;
let bulkReviewMode = false;
let bulkAnswersVisible = false;
let chosenIndex = null;
let answered = false;
let practiceAnswers = {};
let score = 0;
let examScoreStatus = "pending";
let questionBank = readBank();
let uploadedFiles = readUploadedFiles();
let cloudBanks = [];
const cloudQuestionsCache = new Map();
const loadedCloudBankIds = new Set();
const cloudBankLoading = new Map();
const topicQuestionCountCache = new Map();
let topicQuestionCountIndexReady = false;
let examHistoryCache = [];
let examStartedAt = null;
let searchRunId = 0;
let searchMode = false;
let examMode = false;
let isExamResult = false;
let examReviewMode = false;
const aiExplanationCache = new Map();
const aiRequestsInFlight = new Set();
let aiRemainingToday = null;
let aiDailyLimit = null;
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
let bookmarkRecords = [];
let bookmarkLoadPromise = null;
let homeDashboardLoadPromise = null;
let homeDashboardLastUid = "";
let homeDashboardLoadedAt = 0;
const HOME_DASHBOARD_CACHE_KEY = "drmcq.home-dashboard.v1";
const HOME_DASHBOARD_CACHE_TTL_MS = 5 * 60 * 1000;
let selectedBookmarkIds = new Set();
let selectedBookmarkPlaylistKeys = new Set();
let activeBookmarkPlaylistKey = null;
let autoNextTimer = null;
let autoNextToken = 0;

let examBookmarkQuestions = [];
let examBookmarkOnly = false;

function readBank(){try{return JSON.parse(localStorage.getItem(STORE_KEY)||"{}")}catch{return {}}}
const FILES_KEY = "drmcq.uploaded-json-files.v1";
function readUploadedFiles(){try{return JSON.parse(localStorage.getItem(FILES_KEY)||"[]")}catch{return []}}
function saveUploadedFiles(){
 invalidateTopicQuestionCounts();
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
function cancelAutoNext(){
 if(autoNextTimer!==null)window.clearTimeout(autoNextTimer);
 autoNextTimer=null;autoNextToken++;
}
function scheduleAutoNext(){
 cancelAutoNext();
 if(!$("#autoNextToggle")?.checked||!answered||examReviewMode||isExamResult||!activeQuestions[questionIndex])return;
 const token=autoNextToken,index=questionIndex,question=activeQuestions[index];
 autoNextTimer=window.setTimeout(()=>{
  if(token!==autoNextToken)return;
  autoNextTimer=null;
  if($("#autoNextToggle")?.checked&&answered&&!examReviewMode&&!isExamResult&&questionIndex===index&&activeQuestions[questionIndex]===question)nextQuestion();
 },1200);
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
 const key=topicKey(p,String(y),s,t);
 if(!topicQuestionCountIndexReady)rebuildTopicQuestionCountIndex();
 return topicQuestionCountCache.get(key)||0;
}
function invalidateTopicQuestionCounts(){topicQuestionCountCache.clear();topicQuestionCountIndexReady=false}
function rebuildTopicQuestionCountIndex(){
 topicQuestionCountCache.clear();
 const add=(key,count)=>{if(count>0)topicQuestionCountCache.set(key,(topicQuestionCountCache.get(key)||0)+count)};
 for(const [key,questions] of Object.entries(questionBank))add(key,Array.isArray(questions)?questions.length:0);
 for(const file of uploadedFiles)if(!file.cloud&&!file.bankId)add(topicKey(file.program,String(file.year),file.subject,file.topic),(file.questions||[]).length);
 for(const bank of cloudBanks)add(topicKey(bank.program,String(bank.year),bank.subject,bank.topic),Number(bank.questionCount)||cloudQuestionsCache.get(topicKey(bank.program,String(bank.year),bank.subject,bank.topic))?.length||0);
 topicQuestionCountIndexReady=true;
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
  if(!(Number(bank.questionCount)>0))invalidateTopicQuestionCounts();
 })();
 cloudBankLoading.set(bank.id,job);
 try{await job}finally{cloudBankLoading.delete(bank.id)}
}
async function loadCloudBanksWithLimit(banks,limit=4){
 let cursor=0;
 const workers=Array.from({length:Math.min(limit,banks.length)},async()=>{
  while(cursor<banks.length){
   const bank=banks[cursor++];
   await loadCloudBank(bank);
  }
 });
 await Promise.all(workers);
}
async function loadCloudForTopic(p,y,s,t){
 await loadCloudBanksWithLimit(cloudBanksForTopic(p,y,s,t));
}
async function loadCloudForSubject(p,y,s){
 const banks=cloudBanks.filter(b=>String(b.program||"")===String(p)&&String(b.year||"")===String(y)&&String(b.subject||"")===String(s));
 await loadCloudBanksWithLimit(banks);
}
let cloudBankRefreshPromise=null;
let cloudBankRefreshRerenderRequested=false;
async function refreshCloudBanks({rerender=false}={}){
 const api=window.drmcqFirestore;if(!api)return;
 if(cloudBankRefreshPromise){
  cloudBankRefreshRerenderRequested=cloudBankRefreshRerenderRequested||rerender;
  await cloudBankRefreshPromise;
  return;
 }
 cloudBankRefreshRerenderRequested=rerender;
 const job=(async()=>{
  cloudBanks=await api.listPublishedBanks();
  invalidateTopicQuestionCounts();
  const publishedIds=new Set(cloudBanks.map(bank=>bank.id));
  for(const id of [...loadedCloudBankIds])if(!publishedIds.has(id))loadedCloudBankIds.delete(id);
  for(const [key,questions] of cloudQuestionsCache)cloudQuestionsCache.set(key,questions.filter(question=>!question.bankId||publishedIds.has(question.bankId)));
  if(document.documentElement.dataset.drmcqAdmin==="true"&&api.listQuestionBanksForAdmin)adminBanks=await api.listQuestionBanksForAdmin();else adminBanks=cloudBanks;
  cloudBanks.forEach(addBankTopic);updateStats();
  if(document.documentElement.dataset.drmcqAdmin==="true")renderUploadedFiles();
 })();
 cloudBankRefreshPromise=job;
 try{await job}catch(error){console.error("DrMCQ could not refresh published question banks:",error);}
 finally{if(cloudBankRefreshPromise===job)cloudBankRefreshPromise=null}
 if(cloudBankRefreshRerenderRequested&&path.program&&path.year&&path.subject&&!$("#browse").classList.contains("hidden")){
  renderTopics(path.program,String(path.year),path.subject);
 }
 cloudBankRefreshRerenderRequested=false;
}
function escapeAttr(v){return escapeHTML(v).replace(/`/g,"&#96;")}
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
const examContext = {
  get examSelected(){return examSelected}, set examSelected(value){examSelected=value},
  get curriculum(){return curriculum}, set curriculum(value){curriculum=value},
  get examSetupLoading(){return examSetupLoading}, set examSetupLoading(value){examSetupLoading=value},
  get examMode(){return examMode}, set examMode(value){examMode=value},
  get examAnswers(){return examAnswers}, set examAnswers(value){examAnswers=value},
  get activeQuestions(){return activeQuestions}, set activeQuestions(value){activeQuestions=value},
  get questionIndex(){return questionIndex}, set questionIndex(value){questionIndex=value},
  get chosenIndex(){return chosenIndex}, set chosenIndex(value){chosenIndex=value},
  get answered(){return answered}, set answered(value){answered=value},
  get score(){return score}, set score(value){score=value},
  get examScoreStatus(){return examScoreStatus}, set examScoreStatus(value){examScoreStatus=value},
  get path(){return path}, set path(value){path=value},
  get isExamResult(){return isExamResult}, set isExamResult(value){isExamResult=value},
  get examReviewMode(){return examReviewMode}, set examReviewMode(value){examReviewMode=value},
  get activeExamResultId(){return activeExamResultId}, set activeExamResultId(value){activeExamResultId=value},
  get examSavePromise(){return examSavePromise}, set examSavePromise(value){examSavePromise=value},
  get reviewAnswerCorrectness(){return reviewAnswerCorrectness}, set reviewAnswerCorrectness(value){reviewAnswerCorrectness=value},
  get examEndReason(){return examEndReason}, set examEndReason(value){examEndReason=value},
  get examStartedAt(){return examStartedAt}, set examStartedAt(value){examStartedAt=value},
  get examDeadline(){return examDeadline}, set examDeadline(value){examDeadline=value},
  get examTimerInterval(){return examTimerInterval}, set examTimerInterval(value){examTimerInterval=value},
  get examHistoryCache(){return examHistoryCache}, set examHistoryCache(value){examHistoryCache=value},
  get examBookmarkQuestions(){return examBookmarkQuestions}, set examBookmarkQuestions(value){examBookmarkQuestions=value},
  setBulkReviewMode: setBulkReviewMode,
  get examBookmarkOnly(){return examBookmarkOnly}, set examBookmarkOnly(value){examBookmarkOnly=value},
  $: $,
  $$: $$,
  topicQuestionCount: topicQuestionCount,
  getSubjectQuestionPool: getSubjectQuestionPool,
  loadCloudForSubject: loadCloudForSubject,
  randomSample: randomSample,
  setActive: setActive,
  makeBreadcrumbs: makeBreadcrumbs,
  goHome: goHome,
  renderYears: renderYears,
  renderSubjects: renderSubjects,
  renderTopics: renderTopics,
  renderQuestion: renderQuestion,
  normalizeQuestion: normalizeQuestion,
  showToast: showToast,
  cancelAutoNext: cancelAutoNext,
  screenLifecycle: screenLifecycle
};
let examModeModulePromise;
let examModeApi;
function loadExamMode(){
 if(!examModeModulePromise){
  examModeModulePromise=import("./exam-mode.js").then(({createExamMode})=>{
   examModeApi=createExamMode(examContext);
   return examModeApi;
  }).catch(error=>{examModeModulePromise=null;console.error("Exam Mode could not be loaded:",error);showToast("Exam Mode could not be loaded. Check your connection and retry.");throw error});
 }
 return examModeModulePromise;
}
function getSelectedExamTopics(...args){return loadExamMode().then(api=>api.getSelectedExamTopics(...args))}
function getSelectedExamPool(...args){return loadExamMode().then(api=>api.getSelectedExamPool(...args))}
function refreshExamTopicSelection(...args){return loadExamMode().then(api=>api.refreshExamTopicSelection(...args))}
function openExamSetup(...args){return loadExamMode().then(api=>api.openExamSetup(...args))}
function beginExam(...args){setBulkReviewMode(false);return loadExamMode().then(api=>api.beginExam(...args))}
function startExamTimer(...args){return loadExamMode().then(api=>api.startExamTimer(...args))}
function updateExamTimer(...args){return loadExamMode().then(api=>api.updateExamTimer(...args))}
function finishExam(...args){return loadExamMode().then(api=>api.finishExam(...args))}
function persistExamResult(...args){return loadExamMode().then(api=>api.persistExamResult(...args))}
function openSavedExam(...args){setBulkReviewMode(false);return loadExamMode().then(api=>api.openSavedExam(...args))}
function previousQuestion(){
 cancelAutoNext();
 if(questionIndex<=0||!activeQuestions.length)return;
 questionIndex--;
 renderQuestion();
}
function cancelCurrentExam(...args){return loadExamMode().then(api=>api.cancelCurrentExam(...args))}
function setActive(section){screenLifecycle.enter(section);["hero","browse","quizSection"].forEach(id=>$("#"+id).classList.toggle("hidden",id!==section));$("#homeStudyDashboard")?.classList.toggle("hidden",section!=="hero");$("#statsRow").classList.toggle("hidden",section==="quizSection");if(section==="hero"&&window.drmcqAuth?.isDeviceAuthorized?.())loadHomeDashboard().catch(error=>console.warn("DrMCQ home dashboard refresh failed:",error));window.scrollTo({top:0,behavior:"smooth"})}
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
 const isAdmin=document.documentElement.dataset.drmcqAdmin==="true";
 const visibleBanks=isAdmin&&adminBanks.length?adminBanks:cloudBanks;
 const localBanks=uploadedFiles.filter(f=>!f.cloud&&!f.bankId);
 $("#bankCount").textContent=visibleBanks.length+localBanks.length;
 const bankQuestionCount=visibleBanks.reduce((n,b)=>n+(Number(b.questionCount)||0),0);
 const localQuestionCount=localBanks.reduce((n,f)=>n+(f.questions||[]).length,0);
 $("#questionTotal").textContent=bankQuestionCount+localQuestionCount+Object.values(questionBank).reduce((n,a)=>n+a.length,0);
}
function crumb(label,callback){const b=document.createElement("button");b.className="crumb";b.textContent=label;b.onclick=callback;return b}
function makeBreadcrumbs(target,parts){target.replaceChildren();parts.forEach((part,i)=>{if(i){const sep=document.createElement("span");sep.textContent="›";target.append(sep)}target.append(crumb(part.label,part.action))})}
function renderYears(program){
  path={program,year:null,subject:null,topic:null};setActive("browse");
  makeBreadcrumbs($("#breadcrumbs"),[{label:"Home",action:goHome},{label:program,action:()=>renderYears(program)}]);
  $("#browseEyebrow").textContent=program+" CURRICULUM";
  $("#browseTitle").textContent="Choose a year";
  $("#browseSubtitle").textContent="Explore the curriculum. Try ten free sample questions, then unlock full practice with Premium.";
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

   const openYear=()=>renderSubjects(program,String(y));
   card.addEventListener("click",openYear);

   const actions=document.createElement("div");actions.className="year-access-actions";
   const action=document.createElement("button");action.type="button";
   action.className="year-cta-button "+(hasAccess?"is-continue":"is-demo");
   action.innerHTML='<span class="year-cta-play" aria-hidden="true">▶</span><span>'+(hasAccess?"Continue":"Preview")+'</span>';
   action.addEventListener("click",event=>{event.stopPropagation();openYear();});
   actions.append(action);
   wrap.append(card,actions);grid.append(wrap);
  });
  $("#browseContent").replaceChildren(grid);updateStats();
}
function createFreeSamplePanel(){
 const panel=document.createElement("section");panel.className="demo-preview-panel free-sample-panel";
 const top=document.createElement("div");top.className="demo-preview-panel-top";
 const copy=document.createElement("div");copy.className="demo-preview-copy";
 const title=document.createElement("strong");title.textContent="Try 10 free sample questions";
 const description=document.createElement("p");description.textContent="Explore a real DrMCQ question bank with the same ten questions every time. Repeat the sample whenever you like.";
 copy.append(title,description);
 const allowance=document.createElement("div");allowance.className="demo-preview-allowance";allowance.textContent="10 questions · Repeat anytime";
 top.append(copy,allowance);
 const pitch=document.createElement("div");pitch.className="demo-premium-pitch";
 const copyText=document.createElement("p");copyText.textContent="Premium unlocks complete question banks, unlimited practice, timed exams, bookmarks and full study reviews.";
 const button=document.createElement("button");button.type="button";button.className="button button-primary";button.textContent="Start free sample →";
 button.addEventListener("click",startFreeSamplePreview);
 pitch.append(copyText,button);
 panel.append(top,pitch);return panel;
}
function renderSubjects(program,year){
 path={program,year:String(year),subject:null,topic:null};setActive("browse");
 makeBreadcrumbs($("#breadcrumbs"),[{label:"Home",action:goHome},{label:program,action:()=>renderYears(program)},{label:"Year "+year,action:()=>renderSubjects(program,year)}]);
 $("#browseEyebrow").textContent=program+" · YEAR "+year;$("#browseTitle").textContent="Explore subjects";
 $("#browseSubtitle").textContent="Browse subjects and topics. Start the free ten-question sample or unlock complete practice.";
 $("#backBtn").textContent="← Years";$("#backBtn").onclick=()=>renderYears(program);
 const host=$("#browseContent");host.replaceChildren();
 host.append(createFreeSamplePanel());
 const grid=document.createElement("div");grid.className="subject-grid";
 const subjects=curriculum[program][String(year)]||{};
 Object.entries(subjects).forEach(([subject,topics],i)=>{
  const b=document.createElement("button");b.className="subject-card";
  b.innerHTML=`<span class="subject-icon">${["✚","◉","⌁","✳","＋","◇"][i%6]}</span><strong>${escapeHTML(subject)}</strong><small>${topics.length} topics · ${topics.reduce((n,t)=>n+topicQuestionCount(program,year,subject,t),0)} questions</small>`;
  b.onclick=()=>renderTopics(program,String(year),subject);grid.append(b);
 });
 host.append(grid);updateStats();
}
function renderTopics(program,year,subject){
 path={program,year:String(year),subject,topic:null};setActive("browse");
 makeBreadcrumbs($("#breadcrumbs"),[{label:"Home",action:goHome},{label:program,action:()=>renderYears(program)},{label:"Year "+year,action:()=>renderSubjects(program,year)},{label:subject,action:()=>renderTopics(program,year,subject)}]);
 $("#browseEyebrow").textContent=program+" · YEAR "+year;$("#browseTitle").textContent=subject;
 const hasAccess=window.drmcqPayments?.hasAccess(program,String(year))===true;
 $("#browseSubtitle").textContent=hasAccess?"Pick a topic to practise, or create a randomized subject-wide exam.":"Try the featured ten-question sample for free. A Premium subscription unlocks every topic in this course and year.";
 $("#backBtn").textContent="← Subjects";$("#backBtn").onclick=()=>renderSubjects(program,year);
 const host=$("#browseContent");host.replaceChildren();
 if(!hasAccess)host.append(createFreeSamplePanel());
 if(hasAccess){
  const toolbar=document.createElement("div");toolbar.className="exam-mode-bar";
  const info=document.createElement("div");const availableCount=(curriculum[program][String(year)]?.[subject]||[]).reduce((n,t)=>n+topicQuestionCount(program,year,subject,t),0);
  info.innerHTML=`<strong>Exam Mode · ${availableCount} available questions</strong><small>Build a timed test using random questions from all topics in this subject and year.</small>`;
  const examBtn=document.createElement("button");examBtn.type="button";examBtn.className="button button-primary exam-mode-btn";examBtn.textContent="Set up Exam Mode →";examBtn.onclick=()=>openExamSetup(program,year,subject);
  const bookmarkBtn=document.createElement("button");bookmarkBtn.type="button";bookmarkBtn.className="button button-outline";bookmarkBtn.textContent="★ My bookmark playlists";bookmarkBtn.onclick=()=>openBookmarks();
  toolbar.append(info,examBtn,bookmarkBtn);host.append(toolbar);
 }
 const grid=document.createElement("div");grid.className=hasAccess?"topic-grid":"demo-topic-list";
 (curriculum[program][String(year)]?.[subject]||[]).forEach(topic=>{
  const total=topicQuestionCount(program,year,subject,topic);
  const button=document.createElement("button");button.type="button";
  button.className=hasAccess?"topic-card":"demo-topic-row is-locked";
  if(hasAccess){
   button.innerHTML=`<span><strong>${escapeHTML(topic)}</strong><br><small>${total?total+" questions":"No published questions yet"}</small></span><span class="topic-arrow">→</span>`;
   button.addEventListener("click",()=>startQuiz(program,year,subject,topic));
  }else{
   const copy=document.createElement("span");copy.className="demo-topic-copy";
   const name=document.createElement("strong");name.textContent=topic;
   const meta=document.createElement("small");meta.textContent=total?total+" questions · Premium":"Premium topic";
   const lock=document.createElement("span");lock.textContent="🔒";
   copy.append(name,meta);button.append(copy,lock);
   button.addEventListener("click",()=>window.drmcqPayments?.openSubscription(program,String(year)));
  }
  grid.append(button);
 });
 if(!grid.children.length)grid.innerHTML='<div class="empty-state">No topics added for this subject yet.</div>';
 host.append(grid);
 if(hasAccess){
  const bookmarkBtn=document.createElement("button");bookmarkBtn.type="button";bookmarkBtn.className="button button-outline demo-bookmark-link";bookmarkBtn.textContent="★ My bookmark playlists";bookmarkBtn.onclick=()=>openBookmarks();host.append(bookmarkBtn);
 }
 updateStats();
}
async function startFreeSamplePreview(){
 if(!window.drmcqAuth?.isDeviceAuthorized?.()){
  $("#authDialog")?.showModal();showToast("Sign in and verify this device to try the free sample.");return;
 }
 setBulkReviewMode(false);searchRunId++;const runId=searchRunId;screenLifecycle.clear("search-debounce");cancelAutoNext();
 screenLifecycle.clear("exam-countdown");examTimerInterval=null;examMode=false;isExamResult=false;examReviewMode=false;bulkReviewMode=false;
 path={program:null,year:null,subject:null,topic:"Free sample",previewOnly:true};
 questionIndex=0;chosenIndex=null;answered=false;practiceAnswers={};score=0;activeQuestions=[];examAnswers={};
 setActive("quizSection");$(".persistent-search").classList.remove("hidden");$("#quizSection").classList.remove("exam-running");
 $("#examTimerPill").classList.add("hidden");$(".auto-next-label").classList.remove("hidden");$("#remainingText").nextElementSibling.textContent="Questions in this set";$("#scoreText").nextElementSibling.textContent="Correct answers";
 $("#quizTitle").textContent="DrMCQ · 10-question free sample";$("#quizMeta").textContent="Loading the featured question set…";
 $("#questionText").textContent="Loading sample questions…";$("#options").replaceChildren();$("#feedback").classList.add("hidden");
 makeBreadcrumbs($("#quizBreadcrumbs"),[{label:"Home",action:goHome},{label:"Free sample",action:()=>{}}]);
 try{
  const result=await window.drmcqFirestore.loadFreeSampleQuestions();
  if(runId!==searchRunId)return;
  const bank=result.bank;
  if(!bank||!Array.isArray(result.questions)||result.questions.length===0){
   showToast("The free sample is not published yet. Please check back soon.");goHome();return;
  }
  path={program:bank.program,year:String(bank.year),subject:bank.subject,topic:bank.topic,previewOnly:true};
  activeQuestions=result.questions.slice(0,10).map(row=>({
   ...normalizeQuestion(row,{topic:row.topic||bank.topic}),
   bankId:row.bankId,questionId:row.id,program:row.program||bank.program,
   year:String(row.year||bank.year),subject:row.subject||bank.subject,topic:row.topic||bank.topic
  }));
  $("#quizTitle").textContent="DrMCQ · Free sample";
  $("#quizMeta").textContent=[bank.program,"Year "+bank.year,bank.subject,bank.topic].filter(Boolean).join(" · ")+" · Repeat anytime";
  $("#questionCount").textContent="QUESTION 1 / "+activeQuestions.length;
  renderQuestion();
 }catch(error){
  console.error("DrMCQ free sample failed:",error);showToast(error.message||"Could not load the free sample.");goHome();
 }
}
function goHome(){setBulkReviewMode(false);searchRunId++;screenLifecycle.clear("search-debounce");cancelAutoNext();if(examMode){if(!confirm("Leave the active exam? Your answers will be discarded."))return;screenLifecycle.clear("exam-countdown");examTimerInterval=null;examMode=false}examReviewMode=false;$(".persistent-search").classList.remove("hidden");isExamResult=false;$("#quizSection").classList.remove("exam-running");$("#examTimerPill").classList.add("hidden");$(".auto-next-label").classList.remove("hidden");path={program:null,year:null,subject:null,topic:null};setActive("hero");updateStats()}
async function startQuiz(program,year,subject,topic){
 setBulkReviewMode(false);searchRunId++;screenLifecycle.clear("search-debounce");cancelAutoNext();
 const currentUser=window.drmcqAuth?.getCurrentUser?.();
 if(currentUser&&!window.drmcqAuth?.isDeviceAuthorized?.()){
  showToast("Your account is still being verified. Please try again in a moment.");
  return;
 }
 if(currentUser&&window.drmcqPayments?.isIdentityResolved?.()!==true){
  try{
   const resolved=await window.drmcqPayments?.ensureIdentity?.();
   if(resolved!==true)throw new Error("Your Premium status could not be verified.");
  }catch(error){
   showToast(error.message||"Could not verify your DrMCQ subscription. Please retry.");
   return;
  }
 }
 const hasPremiumAccess=window.drmcqPayments?.hasAccess?.(program,String(year))===true;
 if(!hasPremiumAccess){
  window.drmcqPayments?.openSubscription(program,String(year));
  showToast("This question bank is Premium. Use the ten-question free sample or subscribe to unlock the full topic.");
  return;
 }
 screenLifecycle.clear("exam-countdown");examTimerInterval=null;examMode=false;isExamResult=false;examReviewMode=false;$("#remainingText").nextElementSibling.textContent="Questions in this set";$(".persistent-search").classList.remove("hidden");
 $("#quizSection").classList.remove("exam-running");$("#examTimerPill").classList.add("hidden");$(".auto-next-label").classList.remove("hidden");$("#nextQuestion").onclick=nextQuestion;$("#prevQuestion").onclick=previousQuestion;
 path={program,year:String(year),subject,topic};const target=topicKey(program,String(year),subject,topic);
 questionIndex=0;chosenIndex=null;answered=false;practiceAnswers={};score=0;activeQuestions=[];setActive("quizSection");
 $("#scoreText").nextElementSibling.textContent="Correct answers";
 $("#quizTitle").textContent=topic;$("#quizMeta").textContent=`${program} · Year ${year} · ${subject}`;
 $("#questionText").textContent="Loading questions…";$("#options").replaceChildren();$("#feedback").classList.add("hidden");
 makeBreadcrumbs($("#quizBreadcrumbs"),[{label:"Home",action:goHome},{label:program,action:()=>renderYears(program)},{label:"Year "+year,action:()=>renderSubjects(program,year)},{label:subject,action:()=>renderTopics(program,year,subject)},{label:topic,action:()=>startQuiz(program,year,subject,topic)}]);
 try{await loadCloudForTopic(program,String(year),subject,topic)}catch(error){console.error("DrMCQ failed to load this topic:",error);showToast("Could not load published questions: "+(error?.message||"check your connection and Firestore permissions."));}
 if(topicKey(path.program,String(path.year),path.subject,path.topic)!==target)return;
 const pool=getQuestions(program,String(year),subject,topic);
 activeQuestions=[...pool];$("#quizMeta").textContent=`${program} · Year ${year} · ${subject} · ${activeQuestions.length} questions`;
 if(!activeQuestions.length){
  $("#questionText").textContent="No questions are available in this topic yet. Import a JSON file with the correct programme, year, subject and topic.";
  $("#options").replaceChildren();$("#questionCount").textContent="NO QUESTIONS";$("#progressBar").style.width="0%";
  $("#nextQuestion").textContent="Back to topics →";$("#nextQuestion").onclick=()=>renderTopics(program,String(year),subject);
  return;
 }
 renderQuestion();
}
function normalizeQuestion(q,defaults={}){const options=Array.isArray(q.options)?q.options:(q.options&&typeof q.options==="object"?Object.values(q.options):[]);let correct=q.correct_option??q.correctAnswer??q.answer??q.correct; if(typeof correct==="string"){const letter=correct.trim().toUpperCase();if(/^[A-Z]$/.test(letter))correct=letter.charCodeAt(0)-65;else if(options.includes(correct))correct=options.indexOf(correct);else if(/^\d+$/.test(correct))correct=Number(correct)}if(typeof correct==="string")correct=Number(correct);return {question:String(q.question??q.text??""),options:options.map(String),correct_option:Number.isFinite(correct)?correct:-1,explanation:String(q.explanation??q.rationale??""),difficulty:String(q.difficulty??"Standard"),topic:String(q.topic??defaults.topic??""),...({source:q.source||undefined})}}
function prepareExamReview(){
 if(reviewAnswerCorrectness.length!==activeQuestions.length)reviewAnswerCorrectness=activeQuestions.map((q,i)=>Object.prototype.hasOwnProperty.call(examAnswers,i)?examAnswers[i]===q.correct_option:null);
 examReviewMode=true;
}
function updateBulkReviewToggle(){
 const button=$("#bulkReviewBtn");
 if(!button)return;
 const available=activeQuestions.length>0&&!examMode&&(!isExamResult||examReviewMode)&&questionIndex<activeQuestions.length;
 button.classList.toggle("hidden",!available);
 button.textContent=bulkReviewMode?"Single-question view":(isExamResult&&examReviewMode?"Bulk answer sheet":"Bulk mode view");
}
function setBulkReviewMode(enabled){
 if(enabled&&(!activeQuestions.length||examMode))return;
 bulkReviewMode=Boolean(enabled);
 $("#quizSection").classList.toggle("bulk-review-active",bulkReviewMode);
 $("#quizLayout").classList.toggle("hidden",bulkReviewMode);
 $("#bulkReviewView").classList.toggle("hidden",!bulkReviewMode);
 if(bulkReviewMode){
  bulkAnswersVisible=Boolean(isExamResult&&examReviewMode);
  renderBulkReview();
  if(!isExamResult||!examReviewMode){
   loadMyBookmarks().then(()=>{if(bulkReviewMode)renderBulkReview()}).catch(error=>console.warn("Bulk-mode bookmarks could not be loaded:",error));
  }
 }else{
  bulkAnswersVisible=false;
  renderQuestion();
 }
 updateBulkReviewToggle();
}
function selectBulkPracticeOption(questionNumber,optionIndex){
 if(examMode||isExamResult||!activeQuestions[questionNumber])return;
 const question=activeQuestions[questionNumber];
 if(!Number.isInteger(optionIndex)||optionIndex<0||optionIndex>=(question.options||[]).length)return;
 practiceAnswers[questionNumber]=optionIndex;
 if(questionNumber===questionIndex){chosenIndex=optionIndex;answered=true;}
 updateQuizStats();
 renderBulkReview();
}
function renderBulkReview(){
 const host=$("#bulkReviewList");
 if(!host)return;
 const isSubmittedReview=isExamResult&&examReviewMode;
 $("#bulkReviewTitle").textContent=isSubmittedReview?"Exam answer sheet":"Bulk mode view";
 $("#bulkReviewMeta").textContent=isSubmittedReview
  ? `${activeQuestions.length} questions · Your answers and correct answers shown`
  : `${activeQuestions.length} questions · Select an option on each card; correct answers appear immediately.`;
 const fragment=document.createDocumentFragment();
 activeQuestions.forEach((q,index)=>{
  const card=document.createElement("article");card.className="bulk-question-card";
  const heading=document.createElement("div");heading.className="bulk-question-heading";
  const number=document.createElement("strong");number.textContent=`Question ${index+1}`;
  const meta=document.createElement("span");meta.textContent=[q.topic||path.topic||"",q.difficulty||"Standard"].filter(Boolean).join(" · ");
  const headingMeta=document.createElement("div");headingMeta.className="bulk-question-heading-meta";
  const saved=bookmarkRecords.some(item=>item.bankId===q.bankId&&item.questionId===q.questionId&&item.program===path.program&&String(item.year)===String(path.year));
  const bookmark=document.createElement("button");bookmark.type="button";bookmark.className="button button-outline bulk-question-bookmark";
  bookmark.textContent=saved?"★ Bookmarked":"☆ Bookmark";
  bookmark.disabled=isSubmittedReview||!q.bankId||!q.questionId||!window.drmcqAuth?.isDeviceAuthorized?.();
  bookmark.title=!q.bankId||!q.questionId?"Only published question-bank items can be bookmarked":(isSubmittedReview?"Bookmarks are managed in practice mode":(!window.drmcqAuth?.isDeviceAuthorized?.()?"Sign in and verify this device to bookmark questions":(saved?"Remove bookmark":"Save this question")));
  bookmark.addEventListener("click",()=>toggleBookmarkForQuestion(q,bookmark));
  headingMeta.append(meta,bookmark);
  heading.append(number,headingMeta);
  const prompt=document.createElement("h3");prompt.className="bulk-question-prompt";prompt.textContent=q.question||"Question text unavailable.";
  const options=document.createElement("div");options.className="bulk-question-options";
  const selected=isSubmittedReview
   ? (Object.prototype.hasOwnProperty.call(examAnswers,index)?examAnswers[index]:null)
   : (Object.prototype.hasOwnProperty.call(practiceAnswers,index)?practiceAnswers[index]:null);
  const correctIndex=Number.isInteger(q.correct_option)?q.correct_option:-1;
  (q.options||[]).forEach((option,optionIndex)=>{
   const row=document.createElement(isSubmittedReview?"div":"button");row.className="bulk-question-option";
   if(!isSubmittedReview){row.type="button";row.setAttribute("aria-pressed",String(selected===optionIndex));row.addEventListener("click",()=>selectBulkPracticeOption(index,optionIndex));}
   const answerRevealed=isSubmittedReview||selected!==null;
   const isCorrect=answerRevealed&&optionIndex===correctIndex;
   if(isCorrect)row.classList.add("is-correct");
   if(selected===optionIndex){
    row.classList.add("is-selected");
    if(correctIndex>=0&&selected!==correctIndex)row.classList.add("is-incorrect");
   }
   const letter=document.createElement("strong");letter.className="bulk-option-letter";letter.textContent=String.fromCharCode(65+optionIndex)+".";
   const textNode=document.createElement("span");textNode.textContent=option;
   row.append(letter,textNode);
   if(isCorrect){const marker=document.createElement("small");marker.className="bulk-option-marker";marker.textContent="Correct";row.append(marker)}
   if(selected===optionIndex){const marker=document.createElement("small");marker.className="bulk-option-marker";marker.textContent="Your answer";row.append(marker)}
   options.append(row);
  });
  card.append(heading,prompt,options);
  if(isSubmittedReview||selected!==null){
   const status=document.createElement("p");status.className="bulk-review-status";
   status.textContent=selected===null?"Your answer: Not answered":(selected===correctIndex?"Your answer: Correct":"Your answer: Incorrect");
   card.append(status);
  }
  fragment.append(card);
 });
 host.replaceChildren(fragment);
}
function aiExplanationKey(q,selected,isReview){
 return JSON.stringify([q?.bankId||"",q?.questionId||"",selected,isReview?activeExamResultId||"":"practice"]);
}
function currentAiExplanationKey(){
 const q=activeQuestions[questionIndex];
 if(!q)return "";
 const selected=isExamResult?(Object.prototype.hasOwnProperty.call(examAnswers,questionIndex)?examAnswers[questionIndex]:null):chosenIndex;
 return aiExplanationKey(q,selected,isExamResult&&examReviewMode);
}
function renderAiExplanation(panel,result){
 panel.replaceChildren();
 const label=document.createElement("small");label.className="ai-explanation-origin";label.textContent=result?.verificationStatus==="approved"?"AI-generated · reviewed by DrMCQ admin":"AI-generated · not faculty verified";
 const text=document.createElement("p");text.textContent=String(result?.explanation||"");panel.append(label,text);
 if(result?.explanationId){
  const actions=document.createElement("div");actions.className="ai-explanation-user-actions";
  const report=document.createElement("button");report.type="button";report.className="auth-text-btn";report.textContent="Report an issue";
  const status=document.createElement("small");status.className="ai-explanation-report-status";status.setAttribute("role","status");status.setAttribute("aria-live","polite");
  report.addEventListener("click",async()=>{
   report.disabled=true;report.textContent="Sending report…";
   try{
    const auth=window.drmcqAuth,token=await auth.getIdToken(),appCheck=await auth.getAppCheckToken();
    if(!appCheck)throw new Error("App Check is unavailable. Try again shortly.");
    const response=await fetch("/api/ai-library",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token,"X-DrMCQ-Device-Credential":auth.getDeviceCredential(),"X-Firebase-AppCheck":appCheck},body:JSON.stringify({action:"report",explanationId:result.explanationId,reason:"incorrect"})});
    const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.message||"Report could not be sent.");
    report.textContent="Issue reported";status.textContent=data.alreadyReported?"You already reported this explanation.":"Thanks. An administrator can review this explanation.";
   }catch(error){report.disabled=false;report.textContent="Report an issue";status.textContent=error.message||"Report could not be sent."}
  });
  actions.append(report,status);panel.append(actions);
 }
}
function renderExamQuestionNavigator(){
 const panel=$("#examQuestionNavigator"),host=$("#examQuestionNavigatorGrid");
 if(!panel||!host)return;
 panel.classList.toggle("hidden",!examMode);
 if(!examMode){host.replaceChildren();return;}
 const answeredCount=Object.keys(examAnswers).length;
 const summary=$("#examQuestionNavigatorSummary");
 if(summary)summary.textContent=answeredCount+" answered · "+Math.max(0,activeQuestions.length-answeredCount)+" unanswered";
 const fragment=document.createDocumentFragment();
 activeQuestions.forEach((question,index)=>{
  const hasAnswer=Object.prototype.hasOwnProperty.call(examAnswers,index),current=index===questionIndex;
  const button=document.createElement("button");button.type="button";
  button.className="exam-question-nav-item "+(hasAnswer?"is-answered":"is-unanswered")+(current?" is-current":"");
  button.setAttribute("aria-label","Question "+(index+1)+", "+(hasAnswer?"answered":"unanswered")+(current?", current question":""));
  button.setAttribute("aria-current",current?"step":"false");
  const number=document.createElement("span");number.className="exam-question-nav-number";number.textContent=String(index+1);
  const status=document.createElement("span");status.className="exam-question-nav-status";status.setAttribute("aria-hidden","true");status.textContent=hasAnswer?"✓":"!";
  button.append(number,status);
  button.addEventListener("click",()=>{if(!examMode)return;cancelAutoNext();questionIndex=index;renderQuestion()});
  fragment.append(button);
 });
 host.replaceChildren(fragment);
}
function renderQuestion(){
 cancelAutoNext();
 renderExamQuestionNavigator();
 if(bulkReviewMode){renderBulkReview();updateBulkReviewToggle();return;}
 updateBulkReviewToggle();
 $("#demoPremiumBtn")?.classList.toggle("hidden",!path.previewOnly);
 const q=activeQuestions[questionIndex];$("#feedback").classList.add("hidden");
 const bookmarkButton=$("#bookmarkQuestionBtn");
 if(bookmarkButton){
  const saved=q&&bookmarkRecords.some(item=>item.bankId===q.bankId&&item.questionId===q.questionId&&item.program===path.program&&String(item.year)===String(path.year));
  bookmarkButton.disabled=!q||!q.bankId||!q.questionId||examMode||examReviewMode||isExamResult||!window.drmcqAuth?.isDeviceAuthorized?.();
  bookmarkButton.textContent=saved?"★ Bookmarked":"☆ Bookmark";
  bookmarkButton.classList.toggle("is-bookmarked",Boolean(saved));
  bookmarkButton.title=(!q||!q.bankId||!q.questionId)?"Only published question-bank items can be bookmarked":(bookmarkButton.disabled?"Sign in and verify your device to bookmark questions":(saved?"Remove bookmark":"Save this question"));
 }
 const reviewActive=Boolean(q)&&isExamResult&&examReviewMode;
 if(examMode||reviewActive){chosenIndex=Object.prototype.hasOwnProperty.call(examAnswers,questionIndex)?examAnswers[questionIndex]:null;answered=chosenIndex!==null;}
 else{const savedAnswer=practiceAnswers[questionIndex];chosenIndex=Number.isInteger(savedAnswer)?savedAnswer:null;answered=chosenIndex!==null;}
 const practiceExplainActive=Boolean(q)&&!examMode&&!isExamResult&&answered;
 const aiPanelActive=reviewActive||practiceExplainActive;
 $("#quizSection").classList.toggle("review-mode",reviewActive);$("#examReviewTools").classList.toggle("hidden",!aiPanelActive);
 if(!q){
  $("#difficulty").textContent="Complete";$("#progressBar").style.width="100%";$("#showAnswer").classList.add("hidden");$("#prevQuestion").classList.add("hidden");$("#examTimerPill").classList.add("hidden");$(".auto-next-label").classList.add("hidden");
  $("#nextQuestion").textContent=path.previewOnly?"Back to courses →":"Back to topics →";
  $("#nextQuestion").onclick=()=>{
   examReviewMode=false;isExamResult=false;$("#quizSection").classList.remove("exam-running","review-mode");
   if(path.previewOnly)goHome();else renderTopics(path.program,path.year,path.subject);
  };
  if(isExamResult){
   const total=activeQuestions.length,answeredCount=Object.keys(examAnswers).length,unanswered=total-answeredCount;
   $("#questionCount").textContent="EXAM COMPLETE";$("#questionText").textContent=examEndReason==="time expired"?"Time is up — exam submitted":"Exam submitted";
   $("#options").innerHTML=`<div class="exam-results"><div class="exam-result-stat"><strong>${examScoreStatus==="verified"?score+"/"+total:examScoreStatus==="pending"?"Verifying…":"Unavailable"}</strong><span>${examScoreStatus==="verified"?"Server-verified score":"Score status"}</span></div><div class="exam-result-stat"><strong>${answeredCount}</strong><span>Answered</span></div><div class="exam-result-stat"><strong>${unanswered}</strong><span>Unanswered</span></div></div><div class="exam-review-note">Review your submitted choices below. Only your selected answer is highlighted: green if correct and red if incorrect.</div><div class="exam-result-actions"><button class="button button-outline" id="reviewExamBtn" type="button">Review one by one →</button><button class="button button-primary" id="bulkAnswerSheetBtn" type="button">View all answers ↓</button></div>`;
   $("#difficulty").textContent="Complete";$("#reviewExamBtn").onclick=()=>{prepareExamReview();bulkReviewMode=false;questionIndex=0;renderQuestion()};$("#bulkAnswerSheetBtn").onclick=()=>{prepareExamReview();setBulkReviewMode(true)};
  }else{$("#questionCount").textContent="SET COMPLETE";$("#questionText").textContent=activeQuestions.length?"You’ve reached the end of this question set.":"No questions available yet";$("#options").innerHTML=`<div class="empty-state">${activeQuestions.length?`Your score: ${score} out of ${activeQuestions.length}. Choose another topic to continue practising.`:"Ask the administrator to import a valid JSON question bank for this topic. Premium practice loads the complete published topic bank. The free sample contains ten repeatable questions; all other question banks require Premium."}</div>`;}
  updateQuizStats();return;
 }
 $("#showAnswer").classList.toggle("hidden",examMode||reviewActive);
 $("#prevQuestion").onclick=previousQuestion;
 $("#prevQuestion").classList.toggle("hidden",questionIndex===0);$("#prevQuestion").disabled=questionIndex===0;
 $(".auto-next-label").classList.toggle("hidden",reviewActive||examMode);$("#examTimerPill").classList.toggle("hidden",!examMode);
 $("#nextQuestion").textContent=examMode?(questionIndex===activeQuestions.length-1?"Submit exam ✓":"Next question →"):(reviewActive?(questionIndex===activeQuestions.length-1?"Back to results →":"Next question →"):(questionIndex===activeQuestions.length-1?"Finish set →":"Next question →"));$("#nextQuestion").onclick=nextQuestion;$("#prevQuestion").disabled=questionIndex===0;
 $("#questionCount").textContent=`QUESTION ${questionIndex+1} / ${activeQuestions.length}`;$("#questionText").textContent=q.question;$("#difficulty").textContent=q.difficulty;$("#options").replaceChildren();
 const selectedIsCorrect=chosenIndex!==null&&(typeof reviewAnswerCorrectness[questionIndex]==="boolean"?reviewAnswerCorrectness[questionIndex]:chosenIndex===q.correct_option);
 q.options.forEach((option,i)=>{const btn=document.createElement("button");btn.className="option";btn.type="button";if(examMode&&chosenIndex===i)btn.classList.add("selected");if(reviewActive&&i===q.correct_option)btn.classList.add("correct");if(reviewActive&&chosenIndex===i){btn.classList.add("selected");if(!selectedIsCorrect)btn.classList.add("incorrect")}btn.innerHTML=`<span class="option-letter">${String.fromCharCode(65+i)}</span><span>${escapeHTML(option)}</span>`;if(reviewActive){btn.disabled=true;btn.setAttribute("aria-disabled","true")}$("#options").append(btn)});
 if(!examMode&&!reviewActive&&answered){$$(".option")[chosenIndex]?.classList.add("selected");showFeedback();}
 if(aiPanelActive){const status=$("#reviewAnswerStatus");status.className="review-answer-status";if(chosenIndex===null){status.textContent=reviewActive?"Not answered":"Answer selected";status.classList.add("unanswered-text")}else if(selectedIsCorrect){status.textContent=reviewActive?"Your selected answer · Correct":"Correct answer";status.classList.add("correct-text")}else{status.textContent=reviewActive?"Your selected answer · Incorrect":"Incorrect — review the green option";status.classList.add("incorrect-text")}
  const cacheKey=aiExplanationKey(q,chosenIndex,isExamResult&&examReviewMode),cached=aiExplanationCache.get(cacheKey),pending=aiRequestsInFlight.has(cacheKey),canExplain=Boolean(q.bankId&&q.questionId),panel=$("#aiExplanation");panel.classList.toggle("hidden",!cached&&!pending);if(cached)renderAiExplanation(panel,cached);else if(pending)panel.textContent="Preparing this explanation in the background. You can continue studying.";else panel.replaceChildren();$("#aiAllowanceText").textContent=!canExplain?"Dr Saab needs a published question bank.":(window.drmcqPayments?.isAdmin?.()?"Unlimited administrator AI access":aiRemainingToday===null?"Dr Saab · Free: 5/day · Premium: 100/day · saved answers free":`${aiRemainingToday} of ${aiDailyLimit||"?"} new AI generations remaining today · saved answers are free`);$("#askChatGPT").disabled=!canExplain||pending;
 }else{$("#aiExplanation").classList.add("hidden");$("#aiExplanation").textContent="";$("#askChatGPT").disabled=false}
 $("#progressBar").style.width=`${(questionIndex+(reviewActive?1:0))/Math.max(1,activeQuestions.length)*100}%`;
 if(reviewActive){$("#questionText").classList.remove("review-page-transition");void $("#questionText").offsetWidth;$("#questionText").classList.add("review-page-transition")}
 updateQuizStats();renderExamQuestionNavigator();
}
async function askChatGPTExplanation(){
 if(examMode){showToast("Dr Saab explanations are disabled during Exam Mode.");return}
 if(!isExamResult&&!answered){showToast("Choose an answer first to get an explanation.");return}
 cancelAutoNext();
 const q=activeQuestions[questionIndex];if(!q)return;
 const selected=isExamResult?(Object.prototype.hasOwnProperty.call(examAnswers,questionIndex)?examAnswers[questionIndex]:null):chosenIndex;
 const isReview=isExamResult&&examReviewMode,cacheKey=aiExplanationKey(q,selected,isReview);
 if(aiExplanationCache.has(cacheKey)){$("#aiExplanation").classList.remove("hidden");renderAiExplanation($("#aiExplanation"),aiExplanationCache.get(cacheKey));return}
 if(aiRequestsInFlight.has(cacheKey))return;
 aiRequestsInFlight.add(cacheKey);
 const aiButton=$("#askChatGPT"),panel=$("#aiExplanation");
 const isCurrent=()=>currentAiExplanationKey()===cacheKey;
 if(isCurrent()){aiButton.disabled=true;aiButton.textContent="Preparing Dr Saab…"}
 panel.classList.remove("hidden");panel.textContent="Checking DrMCQ's shared answer library…";
 try{
  if(!window.drmcqAuth?.getCurrentUser?.())throw new Error("Sign in to use Dr Saab.");
  if(!q.bankId||!q.questionId)throw new Error("Dr Saab needs a published question bank.");
  if(isReview&&!activeExamResultId&&examSavePromise)await examSavePromise;
  if(isReview&&!activeExamResultId)throw new Error("This exam result could not be saved. Publish the updated Firestore rules, then submit another exam.");
  const token=await window.drmcqAuth.getIdToken();
  const deviceCredential=window.drmcqAuth.getDeviceCredential();
  const headers={"Content-Type":"application/json","Authorization":`Bearer ${token}`,"X-DrMCQ-Device-Credential":deviceCredential};
  const appCheckToken=await window.drmcqAuth.getAppCheckToken();
  if(!appCheckToken)throw new Error("Firebase App Check is not configured for AI explanations in this environment.");
  headers["X-Firebase-AppCheck"]=appCheckToken;
  const payload={mode:isReview?"review":"practice",attemptId:isReview?activeExamResultId:null,bankId:q.bankId,questionId:q.questionId,program:path.program,year:path.year,subject:q.subject||path.subject,topic:q.topic||path.topic||"",question:q.question,options:q.options,selectedOption:selected};
  let response=null,data={};
  for(let attempt=0;attempt<4;attempt++){
   response=await fetch("/api/ask-explanation",{method:"POST",headers,body:JSON.stringify(payload)});
   data=await response.json().catch(()=>({}));
   if(response.status!==202||data.status!=="processing")break;
   if(isCurrent())panel.textContent="Another student is generating this shared explanation. You can continue studying while it is prepared…";
   await new Promise(resolve=>setTimeout(resolve,Math.max(700,Math.min(1800,Number(data.retryAfterMs)||1200))));
  }
  if(!response||response.status===202){if(isCurrent())panel.textContent="This explanation is still generating in the background. Keep studying; it will be saved and reused automatically.";return}
  if(response.status===402&&data.error==="PREMIUM_REQUIRED"){
   if(isCurrent()){panel.textContent=data.message||"Unlock this course and year with DrMCQ Premium to generate a new shared explanation.";window.drmcqPayments?.openSubscription(path.program,String(path.year));}
   return;
  }
  if(response.status===429&&data.error==="DAILY_LIMIT_REACHED"&&data.upgradeRequired===true){
   if(isCurrent()){panel.textContent=data.message||"You've used your free daily AI allowance. Premium includes up to 100 new explanations per day.";window.drmcqPayments?.openSubscription(path.program,String(path.year));}
   return;
  }
  if(!response.ok)throw new Error(data.message||data.error||"Dr Saab could not prepare this explanation. Please try again.");
  const explanation=String(data.explanation||"").trim();
  if(!explanation)throw new Error("The shared explanation service returned an empty result. Please try again.");
  const result={explanation,explanationId:data.explanationId||"",verificationStatus:data.verificationStatus||"unreviewed",cached:data.cached===true};
  aiExplanationCache.set(cacheKey,result);
  aiRemainingToday=Number.isInteger(data.remaining)?data.remaining:aiRemainingToday;aiDailyLimit=Number.isInteger(data.limit)?data.limit:aiDailyLimit;
  if(isCurrent()){renderAiExplanation(panel,result);$("#aiAllowanceText").textContent=data.cached?"Saved Dr Saab answer reused · no new generation used":(window.drmcqPayments?.isAdmin?.()?"Unlimited administrator AI explanations":aiRemainingToday===null?"New-generation daily allowance applies":`${aiRemainingToday} new AI generation${aiRemainingToday===1?"":"s"} remaining today · saved answers are free`)}
 }catch(error){if(isCurrent())panel.textContent=error.message||"Could not retrieve a shared explanation. Please try again."}
 finally{aiRequestsInFlight.delete(cacheKey);if(isCurrent()){aiButton.disabled=false;aiButton.innerHTML='<img class="ask-drsaab-icon" src="./assets/icons/dr-saab-icon.svg?v=20261216-practice-controls-2" alt="" width="23" height="23" decoding="async"> Ask Dr Saab'}}
}
function showFeedback(){
 const q=activeQuestions[questionIndex];if(!q)return;
 const host=$("#feedback");if(!host)return;
 const hasSelection=Number.isInteger(chosenIndex)&&chosenIndex>=0;
 const isCorrect=hasSelection&&chosenIndex===q.correct_option;
 const heading=document.createElement("strong");
 heading.textContent=hasSelection?(isCorrect?"Correct!":"Not quite — review the correct answer"):"Correct answer";
 const answer=document.createElement("p");
 const correctIndex=Number.isInteger(q.correct_option)?q.correct_option:-1;
 answer.textContent=correctIndex>=0&&correctIndex<q.options.length
  ? "Correct answer: "+String.fromCharCode(65+correctIndex)+". "+q.options[correctIndex]
  : "The correct answer is not available for this question.";
 host.replaceChildren(heading,answer);
 if(q.explanation){
  const explanation=document.createElement("p");
  explanation.textContent=q.explanation;
  host.append(explanation);
 }
 host.classList.remove("hidden");
 host.setAttribute("role","status");
 host.setAttribute("aria-live","polite");
}
function selectOption(i){
 cancelAutoNext();
 if(examMode){
  examAnswers[questionIndex]=i;chosenIndex=i;answered=true;
  $$(".option").forEach((b,j)=>{b.classList.toggle("selected",j===i);b.classList.remove("correct","incorrect")});
  updateQuizStats();renderExamQuestionNavigator();scheduleAutoNext();
  return;
 }
 const q=activeQuestions[questionIndex];if(!q)return;
 practiceAnswers[questionIndex]=i;
 chosenIndex=i;answered=true;
 score=Object.entries(practiceAnswers).reduce((total,[index,selected])=>{
  const item=activeQuestions[Number(index)];
  return total+(item&&selected===item.correct_option?1:0);
 },0);
 const correct=i===q.correct_option;
 $$(".option").forEach((b,j)=>{b.classList.toggle("selected",j===i);if(j===q.correct_option)b.classList.add("correct");if(j===i&&!correct)b.classList.add("incorrect")});
 showFeedback();updateQuizStats();
 $("#examReviewTools").classList.remove("hidden");
 const status=$("#reviewAnswerStatus");status.className="review-answer-status";status.textContent=correct?"Your selected answer · Correct":"Your selected answer · Incorrect";status.classList.add(correct?"correct-text":"incorrect-text");
 $("#aiExplanation").classList.add("hidden");$("#aiExplanation").textContent="";
 const canExplain=Boolean(q.bankId&&q.questionId),aiKey=aiExplanationKey(q,chosenIndex,isExamResult&&examReviewMode);$("#askChatGPT").disabled=!canExplain||aiRequestsInFlight.has(aiKey);$("#aiAllowanceText").textContent=canExplain?(window.drmcqPayments?.isAdmin?.()?"Unlimited administrator AI explanations":"Dr Saab · Free: 5/day · Premium: 100/day · saved answers free"):"Dr Saab needs a published question bank.";
 if($("#autoNextToggle")?.checked)scheduleAutoNext();
}
function nextQuestion(){
 cancelAutoNext();
 if(examMode){if(questionIndex<activeQuestions.length-1){questionIndex++;renderQuestion()}else{finishExam("submitted")}return}
 if(examReviewMode){if(questionIndex<activeQuestions.length-1){questionIndex++;renderQuestion()}else{questionIndex=activeQuestions.length;renderQuestion()}return}
 if(!activeQuestions.length){renderTopics(path.program,path.year,path.subject);return}
 if(questionIndex<activeQuestions.length-1){questionIndex++;renderQuestion()}else{questionIndex++;renderQuestion()}
}
function updateQuizStats(){
 if(examMode){
  const n=Object.keys(examAnswers).length;$("#scoreText").textContent=`${n} / ${activeQuestions.length}`;$("#scoreText").nextElementSibling.textContent="Answered questions";
  $("#remainingText").textContent=Math.max(0,activeQuestions.length-n);
 }else if(isExamResult){
  $("#scoreText").textContent=`${score} / ${Math.min(questionIndex+(answered?1:0),activeQuestions.length)}`;
  $("#scoreText").nextElementSibling.textContent="Correct answers";
  $("#remainingText").textContent=activeQuestions.length;
 }else{
  const answeredCount=Object.keys(practiceAnswers).length;
  score=Object.entries(practiceAnswers).reduce((total,[index,selected])=>{
   const item=activeQuestions[Number(index)];
   return total+(item&&selected===item.correct_option?1:0);
  },0);
  $("#scoreText").textContent=`${score} / ${answeredCount}`;
  $("#scoreText").nextElementSibling.textContent="Correct answers";
  $("#remainingText").textContent=Math.max(0,activeQuestions.length-answeredCount);
 }
}
async function loadMyBookmarks({force=false}={}){
 if(!window.drmcqAuth?.isDeviceAuthorized?.())return [];
 if(bookmarkLoadPromise&&!force)return bookmarkLoadPromise;
 bookmarkLoadPromise=(async()=>{
  const api=window.drmcqProgress;if(!api?.listMyBookmarks)throw new Error("Bookmark service is not ready. Refresh and try again.");
  bookmarkRecords=await api.listMyBookmarks();return bookmarkRecords;
 })();
 try{return await bookmarkLoadPromise}finally{bookmarkLoadPromise=null}
}
function bookmarkSnapshot(q){
 return {program:String(path.program||""),year:String(path.year||""),subject:String(path.subject||""),topic:String(q.topic||path.topic||""),question:String(q.question||"").slice(0,4000),options:Array.isArray(q.options)?q.options.slice(0,8).map(x=>String(x).slice(0,500)):[],correct_option:Number.isInteger(q.correct_option)?q.correct_option:-1,explanation:String(q.explanation||"").slice(0,4000),difficulty:String(q.difficulty||"Standard").slice(0,40),bankId:String(q.bankId||"").slice(0,160),questionId:String(q.questionId||"").slice(0,160)};
}
async function toggleBookmarkForQuestion(q,button){
 if(!q)return;
 if(!q.bankId||!q.questionId){showToast("Only published question-bank items can be bookmarked.");return}
 if(!window.drmcqAuth?.isDeviceAuthorized?.()){showToast("Sign in and verify this device to save bookmarks.");return}
 if(button)button.disabled=true;
 try{
  await loadMyBookmarks();
  const existing=bookmarkRecords.find(item=>item.bankId===q.bankId&&item.questionId===q.questionId&&item.program===path.program&&String(item.year)===String(path.year));
  if(existing){await window.drmcqProgress.deleteMyBookmark(existing.id);bookmarkRecords=bookmarkRecords.filter(item=>item.id!==existing.id);showToast("Bookmark removed.");}
  else{
   const record=await window.drmcqProgress.saveBookmark(bookmarkSnapshot(q));
   bookmarkRecords.unshift(record);showToast("Question bookmarked.");
  }
  if(bulkReviewMode)renderBulkReview();else renderQuestion();
 }catch(error){console.error("DrMCQ bookmark action failed:",error);showToast(error.message||"Could not update this bookmark. Try again.");}
 finally{if(button?.isConnected)button.disabled=false}
}
async function toggleCurrentBookmark(){
 const q=activeQuestions[questionIndex];if(!q)return;
 await toggleBookmarkForQuestion(q,$("#bookmarkQuestionBtn"));
}
async function openBookmarks(){
 if(!window.drmcqAuth?.isDeviceAuthorized?.()){showToast("Sign in and verify your device to use bookmarks.");$("#authDialog")?.showModal();return}
 const dialog=$("#bookmarkDialog"),host=$("#bookmarkQuestionList");
 $("#bookmarkDialogTitle").textContent="My bookmark playlists";
 $("#bookmarkDialogSubtitle").textContent="Each course, year and subject has its own saved-question playlist. Use Clear to remove every MCQ in one playlist.";
 host.innerHTML='<div class="empty-state">Loading your playlists…</div>';
 $("#bookmarkDialogToolbar").classList.add("hidden");$("#bookmarkPlaylistToolbar").classList.remove("hidden");$("#startBookmarkPlaylistsExamBtn").classList.remove("hidden");$("#startBookmarkPlaylistsExamBtn").disabled=true;$("#startBookmarkedExamBtn").classList.add("hidden");$("#startBookmarkedExamBtn").disabled=true;selectedBookmarkIds.clear();selectedBookmarkPlaylistKeys.clear();activeBookmarkPlaylistKey=null;updateBookmarkPlaylistSelection();dialog.showModal();
 try{await loadMyBookmarks({force:true});renderBookmarkPlaylists();}
 catch(error){console.error("DrMCQ bookmarks could not be loaded:",error);host.innerHTML='<div class="empty-state">'+escapeHTML(error.message||"Could not load bookmarks. Check your connection and try again.")+'</div>';}
}
function bookmarkPlaylistKey(item){return [item.program,String(item.year),item.subject].join("::")}
function renderBookmarkPlaylists(){
 activeBookmarkPlaylistKey=null;
 $("#bookmarkDialogToolbar").classList.add("hidden");$("#bookmarkPlaylistToolbar").classList.remove("hidden");$("#startBookmarkPlaylistsExamBtn").classList.remove("hidden");$("#startBookmarkedExamBtn").classList.add("hidden");updateBookmarkPlaylistSelection();
 $("#bookmarkDialogTitle").textContent="My bookmark playlists";
 $("#bookmarkDialogSubtitle").textContent="Each course, year and subject has its own saved-question playlist.";
 const host=$("#bookmarkQuestionList");host.replaceChildren();
 const groups=new Map();
 bookmarkRecords.forEach(item=>{
  const key=bookmarkPlaylistKey(item);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(item);
 });
 if(!groups.size){host.innerHTML='<div class="empty-state">No bookmarks yet. Open a published question and select ☆ Bookmark to start a playlist.</div>';return}
 [...groups.entries()].sort((a,b)=>a[0].localeCompare(b[0])).forEach(([key,items])=>{
  const first=items[0],row=document.createElement("div");row.className="bookmark-playlist-select-row";
  const checkbox=document.createElement("input");checkbox.type="checkbox";checkbox.checked=selectedBookmarkPlaylistKeys.has(key);checkbox.setAttribute("aria-label","Select "+first.subject+" playlist");checkbox.addEventListener("change",()=>{if(checkbox.checked)selectedBookmarkPlaylistKeys.add(key);else selectedBookmarkPlaylistKeys.delete(key);updateBookmarkPlaylistSelection()});
  const button=document.createElement("button");button.type="button";button.className="bookmark-playlist-card";
  const heading=document.createElement("strong");heading.textContent=first.program+" · Year "+first.year;
  const subject=document.createElement("span");subject.textContent=first.subject;
  const count=document.createElement("small");count.textContent=items.length+" saved question"+(items.length===1?"":"s");
  const arrow=document.createElement("span");arrow.className="bookmark-playlist-arrow";arrow.textContent="→";
  const details=document.createElement("span");details.className="bookmark-playlist-details";details.append(heading,subject,count);
  button.append(details,arrow);button.addEventListener("click",()=>showBookmarkPlaylist(key));
  const clear=document.createElement("button");clear.type="button";clear.className="button button-outline bookmark-clear-button";clear.textContent="Clear";
  clear.addEventListener("click",event=>{event.preventDefault();event.stopPropagation();clearBookmarkPlaylist(first.program,String(first.year),first.subject,clear)});
  row.append(checkbox,button,clear);host.append(row);
 });
}
function showBookmarkPlaylist(key){
 const host=$("#bookmarkQuestionList"),rows=bookmarkRecords.filter(item=>bookmarkPlaylistKey(item)===key);
 if(!rows.length){renderBookmarkPlaylists();return}
 activeBookmarkPlaylistKey=key;selectedBookmarkIds.clear();
 $("#bookmarkPlaylistToolbar").classList.add("hidden");$("#startBookmarkPlaylistsExamBtn").classList.add("hidden");$("#startBookmarkedExamBtn").classList.remove("hidden");
 $("#bookmarkDialogTitle").textContent="Bookmark playlist";
 $("#bookmarkDialogSubtitle").textContent=rows[0].program+" · Year "+rows[0].year+" · "+rows[0].subject;
 $("#bookmarkDialogToolbar").classList.remove("hidden");$("#bookmarkSelectionCount").textContent="0 selected";
 $("#startBookmarkedExamBtn").disabled=true;$("#bookmarkSelectAll").checked=false;$("#bookmarkSelectAll").indeterminate=false;host.replaceChildren();
 rows.forEach(item=>{
  const label=document.createElement("label");label.className="bookmark-row";
  const checkbox=document.createElement("input");checkbox.type="checkbox";checkbox.value=item.id;checkbox.dataset.bookmarkSelect="true";
  const copy=document.createElement("span");copy.className="bookmark-row-copy";
  const question=document.createElement("strong");question.textContent=item.question;
  const meta=document.createElement("small");meta.textContent=[item.topic,item.options?.length?item.options.length+" options":"","Published question bank"].filter(Boolean).join(" · ");
  copy.append(question,meta);label.append(checkbox,copy);host.append(label);
 });
 updateBookmarkExamButton();
}
function updateBookmarkExamButton(){
 const rows=bookmarkRecords.filter(item=>bookmarkPlaylistKey(item)===activeBookmarkPlaylistKey);
 const count=rows.filter(item=>selectedBookmarkIds.has(item.id)).length;
 $("#startBookmarkedExamBtn").disabled=count===0;
 $("#bookmarkSelectionCount").textContent=count+" selected";
 const selectAll=$("#bookmarkSelectAll");
 if(selectAll){selectAll.checked=rows.length>0&&count===rows.length;selectAll.indeterminate=count>0&&count<rows.length;selectAll.disabled=rows.length===0;}
}
function setBookmarkPlaylistSelection(checked){
 const rows=bookmarkRecords.filter(item=>bookmarkPlaylistKey(item)===activeBookmarkPlaylistKey);
 selectedBookmarkIds.clear();
 rows.forEach(item=>{if(checked)selectedBookmarkIds.add(item.id)});
 $("#bookmarkQuestionList").querySelectorAll("[data-bookmark-select]").forEach(input=>{input.checked=checked});
 updateBookmarkExamButton();
}
function updateBookmarkPlaylistSelection(){
 const count=selectedBookmarkPlaylistKeys.size;
 $("#bookmarkPlaylistSelectionCount").textContent=count+" selected";
 $("#startBookmarkPlaylistsExamBtn").disabled=count===0;
 const all=$("#bookmarkPlaylistSelectAll"),keys=[...document.querySelectorAll(".bookmark-playlist-select-row input[type=checkbox]")];
 if(all){all.checked=keys.length>0&&keys.every(input=>input.checked);all.indeterminate=count>0&&!all.checked;}
}
function renderHomeStudyTrend(results){
 const host=$("#homeStudyTrendChart");if(!host)return;
 host.replaceChildren();
 const ordered=results.slice(0,10).slice().reverse();
 const values=ordered.map(item=>{
  if(item.scoreVerified!==true)return null;
  let value=(item.percent===null||item.percent===undefined||item.percent==="")?NaN:Number(item.percent);
  if(!Number.isFinite(value)){
   const correct=Number(item.correctCount),total=Number(item.totalQuestions);
   if(Number.isFinite(correct)&&Number.isFinite(total)&&total>0)value=(correct/total)*100;
  }
  return Number.isFinite(value)?Math.min(100,Math.max(0,value)):null;
 });
 if(!values.some(value=>value!==null)){
  const empty=aiHomeMessage(ordered.length
   ?"Verified percentage scores will appear here as soon as an exam score is verified."
   :"Your exam percentage trend will appear here after your first completed exam.");
  empty.className="home-study-trend-empty";
  host.append(empty);return;
 }
 const ns="http://www.w3.org/2000/svg";
 const svg=document.createElementNS(ns,"svg");
 svg.setAttribute("viewBox","0 0 360 178");
 svg.setAttribute("preserveAspectRatio","xMidYMid meet");
 svg.setAttribute("class","home-study-trend-svg");
 svg.setAttribute("focusable","false");
 const title=document.createElementNS(ns,"title");
 title.textContent="Verified percentage scores across the ten most recent exams";
 svg.append(title);
 const left=43,right=350,top=18,bottom=148;
 const yFor=value=>bottom-(value/100)*(bottom-top);
 [100,50,0].forEach(value=>{
  const y=yFor(value);
  const guide=document.createElementNS(ns,"line");
  guide.setAttribute("x1",String(left));guide.setAttribute("x2",String(right));
  guide.setAttribute("y1",String(y));guide.setAttribute("y2",String(y));
  guide.setAttribute("class","home-study-trend-guide");svg.append(guide);
  const label=document.createElementNS(ns,"text");
  label.setAttribute("x","35");label.setAttribute("y",String(y+3.5));
  label.setAttribute("text-anchor","end");label.setAttribute("class","home-study-trend-y-label");
  label.textContent=value+"%";svg.append(label);
 });
 const points=values.map((value,index)=>({
  x:ordered.length<=1?(left+right)/2:left+(index*(right-left)/(ordered.length-1)),
  y:value===null?null:yFor(value)
 }));
 let segment=[];
 const drawSegment=()=>{
  if(!segment.length)return;
  const path=document.createElementNS(ns,"path");
  const d=segment.length===1
   ?"M "+(segment[0].x-7)+" "+segment[0].y+" L "+(segment[0].x+7)+" "+segment[0].y
   :segment.map((point,index)=>(index?"L":"M")+" "+point.x.toFixed(2)+" "+point.y.toFixed(2)).join(" ");
  path.setAttribute("d",d);path.setAttribute("class","home-study-trend-line");
  svg.append(path);
  segment.forEach(point=>{
   const marker=document.createElementNS(ns,"circle");
   marker.setAttribute("cx",String(point.x));marker.setAttribute("cy",String(point.y));
   marker.setAttribute("r","3.5");marker.setAttribute("class","home-study-trend-point");
   svg.append(marker);
  });
  segment=[];
 };
 points.forEach(point=>{
  if(point.y===null){drawSegment();return}
  segment.push(point);
 });
 drawSegment();
 host.append(svg);
}
function renderHomeStudySummary(results){
 const host=$("#homeStudyProgressSummary");if(!host)return;
 const scored=results.filter(item=>item.scoreVerified===true);
 const answeredCount=scored.reduce((sum,item)=>sum+(Number(item.answeredCount)||0),0);
 const correctCount=scored.reduce((sum,item)=>sum+(Number(item.correctCount)||0),0);
 const accuracy=answeredCount?Math.round(correctCount/answeredCount*100):0;
 const values=[
  [results.length+"/10","Exams saved"],
  [scored.length?accuracy+"%":"—","Verified accuracy"],
  [String(answeredCount),"Questions answered"]
 ];
 host.replaceChildren();
 values.forEach(([value,label])=>{
  const metric=document.createElement("div");metric.className="study-progress-metric";
  const strong=document.createElement("strong");strong.textContent=value;
  const small=document.createElement("span");small.textContent=label;
  metric.append(strong,small);host.append(metric);
 });
 renderHomeStudyTrend(results);
}
function renderHomeExamHistory(results){
 const host=$("#homeExamHistoryList");if(!host)return;
 host.replaceChildren();
 if(!results.length){host.append(aiHomeMessage("No completed exams yet. Finish an Exam Mode session to start tracking your progress."));return}
 results.slice(0,10).forEach(result=>{
  const row=document.createElement("article");row.className="home-exam-row";
  const copy=document.createElement("div");copy.className="home-exam-copy";
  const title=document.createElement("strong");title.textContent=(result.subject||"Exam")+" · "+(result.program||"")+" Year "+(result.year||"");
  const date=result.createdAt?.toDate?result.createdAt.toDate().toLocaleString():(result.createdAt?new Date(result.createdAt).toLocaleString():"Saved exam");
  const detail=document.createElement("small");detail.textContent=result.scoreVerified===true
   ?(Number(result.correctCount)||0)+"/"+(Number(result.totalQuestions)||0)+" correct · "+(Number(result.percent)||0)+"% · "+date
   :"Score unverified · "+date;
  copy.append(title,detail);row.append(copy);
  if(result.reviewAvailable){
   const review=document.createElement("button");review.type="button";review.className="button button-outline";review.textContent="Review";
   review.addEventListener("click",()=>openSavedExam(result.id));row.append(review);
  }
  host.append(row);
 });
}
function aiHomeMessage(message){
 const node=document.createElement("p");node.className="history-empty";node.textContent=message;return node;
}
function renderHomeBookmarks(){
 const host=$("#homeBookmarkPlaylistList");if(!host)return;
 host.replaceChildren();
 if(!window.drmcqAuth?.isDeviceAuthorized?.()){
  host.append(aiHomeMessage("Sign in and verify this device to see your bookmarked MCQs."));return;
 }
 const groups=new Map();
 bookmarkRecords.forEach(item=>{
  const key=bookmarkPlaylistKey(item);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(item);
 });
 if(!groups.size){host.append(aiHomeMessage("No bookmark playlists yet. Bookmark a question while practising to start your library."));return}
 [...groups.entries()].sort((a,b)=>a[0].localeCompare(b[0])).slice(0,5).forEach(([key,items])=>{
  const first=items[0],row=document.createElement("div");row.className="home-bookmark-playlist-row";
  const open=document.createElement("button");open.type="button";open.className="home-bookmark-open";
  const title=document.createElement("strong");title.textContent=first.program+" · Year "+first.year;
  const subject=document.createElement("span");subject.textContent=first.subject;
  const count=document.createElement("small");count.textContent=items.length+" saved MCQ"+(items.length===1?"":"s");
  const copy=document.createElement("span");copy.className="home-bookmark-copy";copy.append(title,subject,count);
  const arrow=document.createElement("span");arrow.className="bookmark-playlist-arrow";arrow.textContent="→";
  open.append(copy,arrow);open.addEventListener("click",()=>openBookmarks());
  const clear=document.createElement("button");clear.type="button";clear.className="button button-outline bookmark-clear-button";clear.textContent="Clear";
  clear.addEventListener("click",()=>clearBookmarkPlaylist(first.program,String(first.year),first.subject,clear));
  row.append(open,clear);host.append(row);
 });
 if(groups.size>5)host.append(aiHomeMessage("Showing 5 of "+groups.size+" playlists. Open your library to see all."));
}
async function loadHomeDashboard({force=false}={}){
 const progressMessage=$("#homeStudyProgressMessage"),bookmarkMessage=$("#homeBookmarkMessage");
 if(!window.drmcqAuth?.isDeviceAuthorized?.()){
  $("#homeStudySignIn")?.classList.remove("hidden");$("#homeBookmarkSignIn")?.classList.remove("hidden");
  if(progressMessage)progressMessage.textContent="Sign in and verify this device to see your personal study progress.";
  if(bookmarkMessage)bookmarkMessage.textContent="Your bookmarked question playlists are saved to your account.";
  renderHomeStudySummary([]);renderHomeExamHistory([]);renderHomeBookmarks();return [];
 }
 const uid=window.drmcqAuth.getCurrentUser?.()?.uid||"";
 if(!force&&homeDashboardLastUid===uid&&homeDashboardLoadedAt&&Date.now()-homeDashboardLoadedAt<HOME_DASHBOARD_CACHE_TTL_MS){
  renderHomeStudySummary(examHistoryCache);renderHomeExamHistory(examHistoryCache);renderHomeBookmarks();
  return examHistoryCache;
 }
 if(!force){
  try{
   const cached=JSON.parse(sessionStorage.getItem(HOME_DASHBOARD_CACHE_KEY)||"null");
   if(cached?.version===1&&cached.uid===uid&&Number.isFinite(cached.expiresAt)&&cached.expiresAt>Date.now()){
    examHistoryCache=Array.isArray(cached.history)?cached.history.slice(0,10):[];
    bookmarkRecords=Array.isArray(cached.bookmarks)?cached.bookmarks:[];
    homeDashboardLastUid=uid;homeDashboardLoadedAt=Number(cached.savedAt)||Date.now();
    renderHomeStudySummary(examHistoryCache);renderHomeExamHistory(examHistoryCache);renderHomeBookmarks();
    if(progressMessage)progressMessage.textContent=examHistoryCache.length?"Your 10 most recent completed exams are included in this summary.":"Your study progress will appear here after your first completed exam.";
    if(bookmarkMessage)bookmarkMessage.textContent=bookmarkRecords.length?bookmarkRecords.length+" bookmarked MCQs across your saved playlists.":"Your bookmark playlists will appear here when you save a question.";
    return examHistoryCache;
   }
  }catch{}
 }
 if(!force&&homeDashboardLoadPromise&&homeDashboardLastUid===uid)return homeDashboardLoadPromise;
 $("#homeStudySignIn")?.classList.add("hidden");$("#homeBookmarkSignIn")?.classList.add("hidden");
 if(progressMessage)progressMessage.textContent="Loading your latest study activity…";
 if(bookmarkMessage)bookmarkMessage.textContent="Loading your saved MCQs…";
 const job=(async()=>{
  const api=window.drmcqProgress;
  if(!api?.listMyExamResults||!api?.listMyBookmarks)throw new Error("Your study library is not ready. Refresh and try again.");
  const [history]=await Promise.all([api.listMyExamResults(),loadMyBookmarks({force:true})]);
  examHistoryCache=(Array.isArray(history)?history:[]).slice(0,10);
  renderHomeStudySummary(examHistoryCache);renderHomeExamHistory(examHistoryCache);renderHomeBookmarks();
  if(progressMessage)progressMessage.textContent=examHistoryCache.length
   ?"Your 10 most recent completed exams are included in this summary."
   :"Your study progress will appear here after your first completed exam.";
  if(bookmarkMessage)bookmarkMessage.textContent=bookmarkRecords.length
   ?bookmarkRecords.length+" bookmarked MCQs across your saved playlists."
   :"Your bookmark playlists will appear here when you save a question.";
  homeDashboardLastUid=uid;
  homeDashboardLoadedAt=Date.now();
  try{
   sessionStorage.setItem(HOME_DASHBOARD_CACHE_KEY,JSON.stringify({
    version:1,uid,savedAt:homeDashboardLoadedAt,
    expiresAt:homeDashboardLoadedAt+HOME_DASHBOARD_CACHE_TTL_MS,
    history:examHistoryCache,bookmarks:bookmarkRecords
   }));
  }catch{}
  return examHistoryCache;
 })();
 homeDashboardLoadPromise=job;
 try{return await job}catch(error){
  if(progressMessage)progressMessage.textContent=error.message||"Could not load study progress.";
  if(bookmarkMessage)bookmarkMessage.textContent=error.message||"Could not load your bookmarks.";
  renderHomeStudySummary([]);renderHomeExamHistory([]);renderHomeBookmarks();throw error;
 }finally{if(homeDashboardLoadPromise===job)homeDashboardLoadPromise=null}
}
async function clearBookmarkPlaylist(program,year,subject,button=null){
 const rows=bookmarkRecords.filter(item=>item.program===program&&String(item.year)===String(year)&&item.subject===subject);
 if(!rows.length){showToast("This bookmark playlist is already empty.");return}
 const count=rows.length;
 const label=program+" · Year "+year+" · "+subject;
 const message="Clear "+count+" bookmarked MCQ"+(count===1?"":"s")+" from "+label+"?\n\nThis removes the questions from this bookmark playlist and deletes the playlist. It does not delete the original question-bank MCQs. This action cannot be undone.";
 if(!window.confirm(message))return;
 if(button){button.disabled=true;button.textContent="Clearing…";}
 try{
  const result=await window.drmcqProgress.clearMyBookmarkPlaylist(program,year,subject);
  bookmarkRecords=bookmarkRecords.filter(item=>!(item.program===program&&String(item.year)===String(year)&&item.subject===subject));
  const bookmarkMessage=$("#homeBookmarkMessage");
  if(bookmarkMessage)bookmarkMessage.textContent=bookmarkRecords.length
   ?bookmarkRecords.length+" bookmarked MCQs across your saved playlists."
   :"Your bookmark playlists will appear here when you save a question.";
  const key=[program,String(year),subject].join("::");
  selectedBookmarkPlaylistKeys.delete(key);
  if(activeBookmarkPlaylistKey===key){activeBookmarkPlaylistKey=null;selectedBookmarkIds.clear();}
  renderHomeBookmarks();updateBookmarkPlaylistSelection();
  if($("#bookmarkDialog")?.open)renderBookmarkPlaylists();
  const deleted=Number(result?.deletedCount)||0;
  showToast(deleted+" bookmarked MCQ"+(deleted===1?"":"s")+" cleared. The playlist has been removed.");
 }catch(error){
  console.error("DrMCQ bookmark playlist clear failed:",error);
  await loadMyBookmarks({force:true}).catch(()=>{});
  renderHomeBookmarks();if($("#bookmarkDialog")?.open)renderBookmarkPlaylists();
  showToast(error.message||"Could not clear this bookmark playlist. Refresh and try again.");
 }finally{if(button?.isConnected){button.disabled=false;button.textContent="Clear";}}
}

async function openBookmarkOnlyExam(chosen){
 if(!chosen.length)return;
 const inaccessible=chosen.find(item=>window.drmcqPayments?.hasAccess&&!window.drmcqPayments.hasAccess(item.program,String(item.year)));
 if(inaccessible){$("#bookmarkDialog").close();window.drmcqPayments.openSubscription({program:inaccessible.program,year:String(inaccessible.year)});return;}
 const first=chosen[0],program=first.program,year=String(first.year),subject=first.subject;
 examBookmarkQuestions=chosen.map(item=>({...item,correct_option:Number(item.correct_option),options:Array.isArray(item.options)?item.options:[]}));
 $("#bookmarkDialog").close();
 try{await openExamSetup(program,year,subject,{bookmarks:examBookmarkQuestions,bookmarkOnly:true,playlistCount:new Set(chosen.map(bookmarkPlaylistKey)).size});}
 catch(error){examBookmarkQuestions=[];showToast(error.message||"Could not open Exam Mode with these bookmarks.");}
}
async function startBookmarkedExam(){
 const chosen=bookmarkRecords.filter(item=>selectedBookmarkIds.has(item.id));
 await openBookmarkOnlyExam(chosen);
}
async function startSelectedBookmarkPlaylistsExam(){
 const chosen=bookmarkRecords.filter(item=>selectedBookmarkPlaylistKeys.has(bookmarkPlaylistKey(item)));
 await openBookmarkOnlyExam(chosen);
}
function showToast(msg){const t=$("#toast");t.textContent=msg;t.setAttribute("role","status");t.setAttribute("aria-live","polite");t.classList.remove("hidden");clearTimeout(showToast.timer);showToast.timer=setTimeout(()=>t.classList.add("hidden"),3600)}
const adminContext = {
  get curriculum(){return curriculum}, set curriculum(value){curriculum=value},
  get path(){return path}, set path(value){path=value},
  get uploadedFiles(){return uploadedFiles}, set uploadedFiles(value){uploadedFiles=value},
  get adminBanks(){return adminBanks}, set adminBanks(value){adminBanks=value},
  get cloudBanks(){return cloudBanks}, set cloudBanks(value){cloudBanks=value},
  $: $,
  $$: $$,
  escapeAttr: escapeAttr,
  escapeHTML: escapeHTML,
  slug: slug,
  normalizeQuestion: normalizeQuestion,
  saveUploadedFiles: saveUploadedFiles,
  refreshCloudBanks: refreshCloudBanks,
  loadCloudBank: loadCloudBank,
  updateStats: updateStats,
  renderTopics: renderTopics,
  showToast: showToast,
  checkAiLibrary: () => window.drmcqFirestore?.checkAiLibrary(),
  listAiExplanations: options => window.drmcqFirestore?.listAiExplanations(options),
  reviewAiExplanation: (id,status) => window.drmcqFirestore?.reviewAiExplanation(id,status),
  editAiExplanation: (id,text) => window.drmcqFirestore?.editAiExplanation(id,text)
};
let adminModulePromise;
function loadAdminModule(){
 if(!adminModulePromise){
  adminModulePromise=import("./admin-tools.js").then(({createAdminModule})=>createAdminModule(adminContext)).catch(error=>{
   adminModulePromise=null;console.error("Admin tools could not be loaded:",error);
   showToast("Admin tools could not be loaded. Check your connection and retry.");throw error;
  });
 }
 return adminModulePromise;
}
function openAdmin(...args){return loadAdminModule().then(api=>api.openAdmin(...args))}
function refreshUploadSubjects(...args){return loadAdminModule().then(api=>api.refreshUploadSubjects(...args))}
function parseImport(...args){return loadAdminModule().then(api=>api.parseImport(...args))}
function previewSelectedFile(...args){return loadAdminModule().then(api=>api.previewSelectedFile(...args))}
function importFile(...args){return loadAdminModule().then(api=>api.importFile(...args))}
function renderUploadedFiles(...args){return loadAdminModule().then(api=>api.renderUploadedFiles(...args))}
function closeAdminDialog(...args){return loadAdminModule().then(api=>api.closeAdminDialog(...args))}
function renderFileEditor(...args){return loadAdminModule().then(api=>api.renderFileEditor(...args))}
function downloadSample(...args){return loadAdminModule().then(api=>api.downloadSample(...args))}

async function doSearch(query){
 const runId=++searchRunId;
 const q=query.trim().toLowerCase();if(!q){goHome();return}
 const topics=allTopics();
 const matches=topics.filter(x=>`${x.program} ${x.year} ${x.subject} ${x.topic}`.toLowerCase().includes(q));
 const questionMatches=[];
 if(q.length>=3){
  for(let i=0;i<topics.length;i++){
   const x=topics[i];
   getQuestions(x.program,x.year,x.subject,x.topic).forEach(question=>{
    if(String(question.question||"").toLowerCase().includes(q))questionMatches.push({...x,matchedQuestion:question.question});
   });
   if(i>0&&i%40===0){
    if(runId!==searchRunId)return;
    await new Promise(resolve=>requestAnimationFrame(resolve));
   }
  }
 }
 if(runId!==searchRunId)return;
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
 for(let i=0;i<allMatches.length;i++){
  const x=allMatches[i],b=document.createElement("button");b.className="topic-card";
  const questionHint=x.matchedQuestion?`<br><small>Question match: ${escapeHTML(x.matchedQuestion)}</small>`:"";
  b.innerHTML=`<span><strong>${escapeHTML(x.topic)}</strong><br><small>${x.program} · Year ${x.year} · ${escapeHTML(x.subject)}</small>${questionHint}</span><span class="topic-arrow">→</span>`;
  b.dataset.searchProgram=x.program;b.dataset.searchYear=String(x.year);b.dataset.searchSubject=x.subject;b.dataset.searchTopic=x.topic;
  grid.append(b);
  if(i>0&&i%40===0){
   if(runId!==searchRunId)return;
   await new Promise(resolve=>requestAnimationFrame(resolve));
  }
 }
 if(!allMatches.length)grid.innerHTML='<div class="empty-state">No matching subjects, topics, or question text. Try a broader search.</div>';
 if(runId!==searchRunId)return;
 $("#browseContent").replaceChildren(grid);
}
installGlobalErrorHandlers(showToast);
startINPMonitoring();
let appInitialized = false;
async function init(){
 if(appInitialized)return;
 appInitialized=true;try{const response=await fetch("./curriculum.json",{cache:"force-cache"});if(!response.ok)throw new Error("Curriculum data is unavailable (HTTP "+response.status+").");curriculum=await response.json()}catch(e){console.error("DrMCQ curriculum could not be loaded:",e);curriculum={}}try{JSON.parse(localStorage.getItem(CUSTOM_TOPICS_KEY)||"[]").forEach(x=>{if(curriculum[x.program]?.[x.year]?.[x.subject]&&!curriculum[x.program][x.year][x.subject].some(t=>t.toLowerCase()===x.topic.toLowerCase()))curriculum[x.program][x.year][x.subject].push(x.topic)})}catch(e){}const savedTheme=localStorage.getItem(THEME_KEY);if(savedTheme==="dark")document.body.classList.add("dark");updateThemeLogoAndIcon();$("#yearNow").textContent=new Date().getFullYear();$$("[data-program]").forEach(b=>b.addEventListener("click",()=>renderYears(b.dataset.program)));$("#homeBtn").onclick=goHome;$("#themeBtn").onclick=()=>{document.body.classList.toggle("dark");localStorage.setItem(THEME_KEY,document.body.classList.contains("dark")?"dark":"light");updateThemeLogoAndIcon()};$("#adminBtn").onclick=openAdmin;$("#uploadProgram").onchange=refreshUploadSubjects;$("#uploadYear").onchange=refreshUploadSubjects;$("#uploadSubject").onchange=refreshUploadSubjects;$("#jsonFile").onchange=previewSelectedFile;$("#uploadNow").onclick=importFile;$("#downloadTemplate").onclick=downloadSample;$("#refreshUploads").onclick=renderUploadedFiles;$("#bookmarkQuestionBtn").onclick=toggleCurrentBookmark;$("#openBookmarksBtn")?.addEventListener("click",()=>openBookmarks(path.program,path.year,path.subject));$("#bookmarkQuestionList")?.addEventListener("change",event=>{if(event.target.matches("[data-bookmark-select]")){const id=event.target.value;if(event.target.checked)selectedBookmarkIds.add(id);else selectedBookmarkIds.delete(id);updateBookmarkExamButton()}});$("#bookmarkSelectAll")?.addEventListener("change",event=>setBookmarkPlaylistSelection(event.target.checked));$("#bookmarkPlaylistSelectAll")?.addEventListener("change",event=>{document.querySelectorAll(".bookmark-playlist-select-row input[type=checkbox]").forEach(input=>{input.checked=event.target.checked;input.dispatchEvent(new Event("change"))})});$("#startBookmarkPlaylistsExamBtn")?.addEventListener("click",startSelectedBookmarkPlaylistsExam);$("#startBookmarkedExamBtn")?.addEventListener("click",startBookmarkedExam);$("#homeOpenBookmarksBtn")?.addEventListener("click",openBookmarks);$("#closeBookmarkDialog")?.addEventListener("click",()=>$("#bookmarkDialog").close());$("#bookmarkBackBtn")?.addEventListener("click",renderBookmarkPlaylists);$("#autoNextToggle").addEventListener("change",event=>{if(!event.target.checked)cancelAutoNext();else if(answered)scheduleAutoNext()});
$("#options").addEventListener("click",event=>{const button=event.target.closest(".option");if(!button||button.disabled)return;const index=[...$("#options").children].indexOf(button);if(index>=0)selectOption(index)});
$("#browseContent").addEventListener("click",event=>{
 const card=event.target.closest("[data-search-program]");if(!card)return;
 startQuiz(card.dataset.searchProgram,card.dataset.searchYear,card.dataset.searchSubject,card.dataset.searchTopic);
});$("#exitQuiz").onclick=()=>{if(examMode&&!confirm("Exit this exam? Your answers will be discarded."))return;cancelCurrentExam()};$("#prevQuestion").onclick=previousQuestion;$("#startExamBtn").onclick=beginExam;$("#cancelExamSetup").onclick=()=>$("#examSetupDialog").close();$("#examSelectAllTopics").addEventListener("change",e=>{$$("#examTopicSelection [data-exam-topic]").forEach(input=>input.checked=e.target.checked);refreshExamTopicSelection()});$("#examTopicSelection").addEventListener("change",e=>{if(e.target.matches("[data-exam-topic]"))refreshExamTopicSelection()});$("#includeBookmarksToggle").addEventListener("change",()=>refreshExamTopicSelection());$("#showAnswer").onclick=()=>{if(!activeQuestions.length)return;showFeedback()};$("#bulkReviewBtn").onclick=()=>setBulkReviewMode(!bulkReviewMode);$("#demoPremiumBtn").onclick=()=>window.drmcqPayments?.openSubscription(path.program,String(path.year));$("#bulkReturnBtn").onclick=()=>{if(isExamResult&&examReviewMode)questionIndex=0;setBulkReviewMode(false)};$("#bulkPrintBtn").onclick=()=>window.print();$("#curriculumNoteBtn").onclick=()=>$("#noteDialog").showModal();$("#footerHomeLink").onclick=e=>{e.preventDefault();goHome()};$("#footerShareBtn").onclick=()=>{const url="https://www.facebook.com/sharer/sharer.php?u="+encodeURIComponent(location.href);window.open(url,"_blank","noopener,noreferrer")};$("#askChatGPT").onclick=askChatGPTExplanation;let reviewTouchStartX=null;$(".question-card").addEventListener("touchstart",e=>{if(examReviewMode)reviewTouchStartX=e.changedTouches[0].clientX},{passive:true});$(".question-card").addEventListener("touchend",e=>{if(!examReviewMode||reviewTouchStartX===null)return;const dx=e.changedTouches[0].clientX-reviewTouchStartX;reviewTouchStartX=null;if(Math.abs(dx)>65){if(dx<0)nextQuestion();else previousQuestion()}},{passive:true});$("#searchInput").addEventListener("input",e=>{$(".persistent-search").classList.remove("hidden");screenLifecycle.clear("search-debounce");const value=e.target.value;screenLifecycle.timeout("search-debounce",()=>value.trim()?doSearch(value):goHome(),160)});document.addEventListener("keydown",e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"){e.preventDefault();$("#searchInput").focus()}if(e.key==="Escape"){$$("#adminDialog[open],#noteDialog[open],#bookmarkDialog[open],#aboutDialog[open]").forEach(d=>d.close())}});refreshUploadSubjects();updateStats();
$("#homeRefreshStudyProgress")?.addEventListener("click",()=>loadHomeDashboard({force:true}).catch(error=>showToast(error.message||"Could not refresh study progress.")));

$("#homeStudySignIn")?.addEventListener("click",()=>$("#authDialog")?.showModal());
$("#homeBookmarkSignIn")?.addEventListener("click",()=>$("#authDialog")?.showModal());
window.addEventListener("drmcq-study-progress-updated",()=>loadHomeDashboard({force:true}).catch(error=>console.warn("DrMCQ home progress refresh failed:",error)));
window.addEventListener("drmcq-auth-session-changed",event=>{
 homeDashboardLastUid="";homeDashboardLoadedAt=0;homeDashboardLoadPromise=null;bookmarkRecords=[];renderHomeBookmarks();
 if(event.detail?.signedIn!==true){try{sessionStorage.removeItem(HOME_DASHBOARD_CACHE_KEY)}catch{}}
});
}
window.addEventListener("drmcq-device-access-ready",()=>{
 loadHomeDashboard().then(()=>{
  if(!$("#quizSection").classList.contains("hidden"))renderQuestion();
  renderHomeBookmarks();
 }).catch(error=>console.warn("DrMCQ home dashboard could not be loaded:",error));
 document.querySelectorAll(".demo-preview-panel").forEach(panel=>panel.refreshPreview?.());
});
window.addEventListener("drmcq-firestore-ready",()=>refreshCloudBanks({rerender:true}));
window.addEventListener("drmcq-admin-status-changed",()=>{
 refreshCloudBanks({rerender:true});
 if(!$("#quizSection")?.classList.contains("hidden"))renderQuestion();
});
window.addEventListener("drmcq-payments-ready",()=>{
 if(path?.program)renderYears(path.program);
 if(!$("#quizSection")?.classList.contains("hidden"))renderQuestion();
 updateStats();
});
window.addEventListener("drmcq-subscription-status-updated",event=>{
 if(!event.detail?.entitlementsChanged||!path?.program)return;
 const program=path.program,year=path.year?String(path.year):"";
 if(!$("#browse")?.classList.contains("hidden")){
  if(!year)renderYears(program);
  else if(path.previewOnly)return;
  else if(!path.subject)renderSubjects(program,year);
  else renderTopics(program,year,path.subject);
  return;
 }
 if(!year||path.previewOnly||examMode||isExamResult||window.drmcqPayments?.hasAccess?.(program,year)===true)return;
 if($("#quizSection")?.classList.contains("hidden"))return;
 const subject=path.subject,topic=path.topic;
 if(!subject||!topic)return;
 showToast("Premium access for "+program+" Year "+year+" has expired. Switching to the available free preview.");
 renderTopics(program,year,subject);
});
init();
