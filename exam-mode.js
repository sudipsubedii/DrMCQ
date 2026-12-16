export function createExamMode(ctx) {
let timeoutAudioContext = null;
function prepareTimeoutChime(){
 const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
 if(!AudioContextConstructor)return;
 try{
  if(!timeoutAudioContext)timeoutAudioContext = new AudioContextConstructor();
  if(timeoutAudioContext.state === "suspended") timeoutAudioContext.resume().catch(()=>{});
 }catch(error){console.warn("DrMCQ timeout chime is unavailable:",error);}
}
function playTimeoutChime(){
 const context = timeoutAudioContext;
 if(!context || context.state === "closed")return;
 const play = () => {
  const start = context.currentTime + 0.025;
  [1046.5,1318.5,1568].forEach((frequency,index)=>{
   const oscillator = context.createOscillator();
   const gain = context.createGain();
   const onset = start + index * 0.105;
   oscillator.type = "sine";
   oscillator.frequency.setValueAtTime(frequency,onset);
   gain.gain.setValueAtTime(0.0001,onset);
   gain.gain.exponentialRampToValueAtTime(0.085,onset+0.025);
   gain.gain.exponentialRampToValueAtTime(0.0001,onset+0.68);
   oscillator.connect(gain);gain.connect(context.destination);
   oscillator.start(onset);oscillator.stop(onset+0.72);
  });
 };
 if(context.state === "suspended")context.resume().then(play).catch(()=>{});
 else play();
}
function getSelectedExamTopics(){
 return ctx.$$("#examTopicSelection [data-exam-topic]:checked").map(input=>input.value);
}
function getSelectedExamPool(){
 if(ctx.examBookmarkOnly)return ctx.examBookmarkQuestions.slice();
 const {program,year,subject}=ctx.examSelected;
 const selected=new Set(getSelectedExamTopics());
 const published=ctx.getSubjectQuestionPool(program,year,subject).filter(question=>selected.has(question.topic));
 const includeBookmarks=ctx.$("#includeBookmarksToggle")?.checked===true;
 if(!includeBookmarks||!ctx.examBookmarkQuestions.length)return published;
 const known=new Set(published.map(q=>q.bankId+"::"+q.questionId));
 const saved=ctx.examBookmarkQuestions.filter(q=>selected.has(q.topic)&&!known.has(q.bankId+"::"+q.questionId));
 return published.concat(saved);
}
function refreshExamTopicSelection(){
 const {program,year,subject}=ctx.examSelected;
 const allTopics=ctx.curriculum[program]?.[String(year)]?.[subject]||[];
 const selected=getSelectedExamTopics();
 const selectedSet=new Set(selected);
 ctx.examSelected.topics=selected;
 const selectAll=ctx.$("#examSelectAllTopics");
 if(selectAll){
  selectAll.checked=allTopics.length>0&&selected.length===allTopics.length;
  selectAll.indeterminate=selected.length>0&&selected.length<allTopics.length;
  selectAll.disabled=allTopics.length===0;
 }
 ctx.$$("#examTopicSelection [data-exam-topic]").forEach(input=>{
  const count=ctx.topicQuestionCount(program,year,subject,input.value);
  const countLabel=input.closest(".exam-topic-option")?.querySelector("small");
  if(countLabel)countLabel.textContent=`${count} ${count===1?"question":"questions"}`;
 });
 const pool=getSelectedExamPool();
 const countInput=ctx.$("#examQuestionCount");
 countInput.max=String(Math.min(100,Math.max(1,pool.length)));
 const current=Number(countInput.value)||30;
 if(pool.length&&current>pool.length)countInput.value=String(pool.length);
 else if(!Number.isFinite(current)||current<1)countInput.value="1";
 const startButton=ctx.$("#startExamBtn");
 if(ctx.examBookmarkOnly){
  startButton.disabled=ctx.examSetupLoading||pool.length===0;
  ctx.$("#examAvailable").textContent=pool.length?`${pool.length} bookmarked question${pool.length===1?"":"s"} available across ${ctx.examBookmarkPlaylistCount||1} selected playlist${(ctx.examBookmarkPlaylistCount||1)===1?"":"s"}.`:"No bookmarked questions are available.";
  if(!pool.length)ctx.$("#examSetupMessage").textContent="Select at least one bookmark playlist before starting.";
  else if(!ctx.examSetupLoading)ctx.$("#examSetupMessage").textContent="";
  return;
 }
 startButton.disabled=ctx.examSetupLoading||selected.length===0||pool.length===0;
 if(!selected.length){
  ctx.$("#examAvailable").textContent="No topics selected. Select at least one topic to continue.";
  ctx.$("#examSetupMessage").textContent="Select one or more topics for this exam.";
 }else if(!pool.length){
  ctx.$("#examAvailable").textContent=`No questions are currently available across the ${selected.length} selected ${selected.length===1?"topic":"topics"}.`;
  ctx.$("#examSetupMessage").textContent="Upload question banks for at least one selected topic before starting this exam.";
 }else{
  const bookmarkCount=ctx.$("#includeBookmarksToggle")?.checked?ctx.examBookmarkQuestions.filter(q=>selectedSet.has(q.topic)).length:0;
  ctx.$("#examAvailable").textContent=`${pool.length} question${pool.length===1?"":"s"} available across ${selected.length} of ${allTopics.length} selected topics${bookmarkCount?` · includes ${bookmarkCount} bookmarked`:""}.`;
  if(!ctx.examSetupLoading)ctx.$("#examSetupMessage").textContent="";
 }
}
async function openExamSetup(program,year,subject,options={}){
 if(window.drmcqPayments?.hasAccess && !window.drmcqPayments.hasAccess(program,String(year))){
  window.drmcqPayments.openSubscription({program,year:String(year)});
  return;
 }
 const topics=ctx.curriculum[program]?.[String(year)]?.[subject]||[];
 ctx.examBookmarkQuestions=Array.isArray(options.bookmarks)?options.bookmarks:[];
 ctx.examBookmarkOnly=options.bookmarkOnly===true;
 ctx.examBookmarkPlaylistCount=Number(options.playlistCount)||1;
 ctx.examSelected={program,year:String(year),subject,topics:ctx.examBookmarkOnly?[]:[...topics]};
 ctx.$("#examTopicPicker").classList.toggle("hidden",ctx.examBookmarkOnly);
 ctx.$("#examSetupDescription").textContent=ctx.examBookmarkOnly?`${ctx.examBookmarkQuestions.length} saved questions from ${ctx.examBookmarkPlaylistCount} selected bookmark playlist${ctx.examBookmarkPlaylistCount===1?"":"s"}. Choose your question count and time limit.`:`${program} · Year ${year} · ${subject}. All topics are included by default. Choose one, several, or keep the whole subject.`;
 ctx.$("#examAvailable").textContent="Loading published questions…";
 ctx.$("#examQuestionCount").value=String(ctx.examBookmarkQuestions.length?Math.min(100,ctx.examBookmarkQuestions.length):30);ctx.$("#examDurationMinutes").value="30";ctx.$("#examSetupMessage").textContent="";
 const topicHost=ctx.$("#examTopicSelection");topicHost.replaceChildren();
 topics.forEach(topic=>{
  const label=document.createElement("label");label.className="exam-topic-option";
  const input=document.createElement("input");input.type="checkbox";input.checked=true;input.value=topic;input.dataset.examTopic="true";
  const name=document.createElement("span");name.className="exam-topic-name";name.textContent=topic;
  const count=document.createElement("small");const total=ctx.topicQuestionCount(program,String(year),subject,topic);count.textContent=`${total} ${total===1?"question":"questions"}`;
  label.append(input,name,count);topicHost.append(label);
 });
 ctx.$("#examSelectAllTopics").checked=!ctx.examBookmarkOnly;ctx.$("#examSelectAllTopics").indeterminate=false;
 const bookmarkToggle=ctx.$("#includeBookmarksToggle");bookmarkToggle.checked=ctx.examBookmarkQuestions.length>0;bookmarkToggle.disabled=ctx.examBookmarkQuestions.length===0;
 ctx.$("#includeBookmarksCount").textContent=ctx.examBookmarkQuestions.length+" selected bookmark"+(ctx.examBookmarkQuestions.length===1?"":"s");
 ctx.examSetupLoading=true;refreshExamTopicSelection();
 ctx.$("#examSetupDialog").showModal();
 if(ctx.examBookmarkOnly){ctx.examSetupLoading=false;refreshExamTopicSelection();return;}
 try{
  if(!ctx.examBookmarkOnly)await ctx.loadCloudForSubject(program,String(year),subject);
 }catch(error){
  console.error("DrMCQ exam question loading failed:",error);
  ctx.$("#examSetupMessage").textContent="Some published questions could not be loaded. Check your connection and retry.";
 }finally{
  ctx.examSetupLoading=false;
  refreshExamTopicSelection();
 }
}
async function beginExam(){
 // Prime Web Audio directly from the student's Start Exam click so a browser
 // can play the chime later when the countdown reaches zero.
 prepareTimeoutChime();
 const {program,year,subject}=ctx.examSelected;
 if(window.drmcqPayments?.hasAccess && !window.drmcqPayments.hasAccess(program,String(year))){
  ctx.$("#examSetupDialog").close();
  window.drmcqPayments.openSubscription({program,year:String(year)});
  return;
 }
 const startButton=ctx.$("#startExamBtn");startButton.disabled=true;startButton.textContent="Loading questions…";
 try{
  if(!ctx.examBookmarkOnly)await ctx.loadCloudForSubject(program,String(year),subject);
 }catch(error){
  console.error("DrMCQ exam question loading failed:",error);
  ctx.$("#examSetupMessage").textContent="Could not load questions from Firebase. Check Firestore rules and retry.";
  startButton.disabled=false;startButton.textContent="Start exam →";return;
 }
 const selectedTopics=getSelectedExamTopics();
 const selectedSet=new Set(selectedTopics);
 const pool=getSelectedExamPool();
 const includeBookmarks=ctx.$("#includeBookmarksToggle")?.checked===true;
 const selectedBookmarks=ctx.examBookmarkOnly?ctx.examBookmarkQuestions.slice():(includeBookmarks?ctx.examBookmarkQuestions.filter(q=>selectedSet.has(q.topic)):[]);
 startButton.disabled=false;startButton.textContent="Start exam →";
 const count=Number(ctx.$("#examQuestionCount").value);
 const minutes=Number(ctx.$("#examDurationMinutes").value);
 if(!ctx.examBookmarkOnly&&!selectedTopics.length){ctx.$("#examSetupMessage").textContent="Select at least one topic for this exam.";return}
 if(!pool.length){ctx.$("#examSetupMessage").textContent="No questions are available in the selected topics. Choose other topics or upload question banks first.";return}
 if(ctx.examBookmarkQuestions.length>100){ctx.$("#examSetupMessage").textContent="Select up to 100 bookmarked questions for one exam. You can create another exam for the remaining questions.";return}
 if(!Number.isInteger(count)||count<1||count>pool.length){ctx.$("#examSetupMessage").textContent=`Enter a question count from 1 to ${pool.length}, the number currently available in the selected topics.`;return}
 if(count<selectedBookmarks.length){ctx.$("#examSetupMessage").textContent=`Your exam must include all ${selectedBookmarks.length} selected bookmarked questions. Increase the question count or remove some bookmarks.`;return}
 if(!Number.isFinite(minutes)||!Number.isInteger(minutes)||minutes<1||minutes>240){ctx.$("#examSetupMessage").textContent="Enter a whole-number time limit from 1 to 240 minutes.";return}
 ctx.examSelected.topics=selectedTopics;
 ctx.$("#examSetupDialog").close();
 const selectedPlaylistCount=ctx.examBookmarkOnly?(ctx.examBookmarkPlaylistCount||1):0;
 ctx.path={program,year:String(year),subject:ctx.examBookmarkOnly?"Bookmark Exam":subject,topic:null};
 const bookmarkedKeys=new Set(selectedBookmarks.map(q=>q.bankId+"::"+q.questionId));
 const regularPool=pool.filter(q=>!bookmarkedKeys.has(q.bankId+"::"+q.questionId));
 const remainingCount=count-selectedBookmarks.length;
 ctx.activeQuestions=ctx.randomSample([...selectedBookmarks,...ctx.randomSample(regularPool,remainingCount)],count);ctx.questionIndex=0;ctx.chosenIndex=null;ctx.answered=false;ctx.score=0;
 ctx.examAnswers={};ctx.examMode=true;ctx.isExamResult=false;ctx.examReviewMode=false;ctx.activeExamResultId=null;ctx.examSavePromise=null;ctx.reviewAnswerCorrectness=[];ctx.examEndReason="submitted";ctx.examStartedAt=Date.now();ctx.examDeadline=Date.now()+minutes*60*1000;ctx.$("#remainingText").nextElementSibling.textContent="Remaining questions";
 ctx.setActive("quizSection");ctx.$(".persistent-search").classList.add("hidden");ctx.$("#quizSection").classList.add("exam-running");
 ctx.makeBreadcrumbs(ctx.$("#quizBreadcrumbs"),[{label:"Home",action:ctx.goHome},{label:program,action:()=>ctx.renderYears(program)},{label:"Year "+year,action:()=>ctx.renderSubjects(program,String(year))},{label:subject,action:()=>ctx.renderTopics(program,String(year),subject)},{label:"Exam Mode",action:()=>{}}]);
 ctx.$("#quizTitle").textContent=`${subject} Exam`;
 const allTopics=ctx.curriculum[program]?.[String(year)]?.[subject]||[];
 const topicScope=ctx.examBookmarkOnly?`${selectedBookmarks.length} saved questions · ${selectedPlaylistCount} playlist${selectedPlaylistCount===1?"":"s"}`:(selectedTopics.length===allTopics.length?"All topics":selectedTopics.length===1?selectedTopics[0]:selectedTopics.length+" selected topics");
 ctx.$("#quizTitle").textContent=ctx.examBookmarkOnly?"Bookmark Exam":`${subject} Exam`;
 ctx.$("#quizMeta").textContent=ctx.examBookmarkOnly?`${topicScope} · ${count} random questions · ${minutes} minutes`:`${program} · Year ${year} · ${topicScope} · ${count} random questions · ${minutes} minutes`;
 ctx.$("#showAnswer").classList.add("hidden");ctx.$(".auto-next-label").classList.add("hidden");
 ctx.$("#examTimerPill").classList.remove("hidden");
 ctx.$("#scoreText").nextElementSibling.textContent="Answered questions";
 ctx.$("#nextQuestion").textContent=count===1?"Submit exam":"Next question →";
 ctx.renderQuestion();startExamTimer();
}
function startExamTimer(){
 ctx.screenLifecycle.clear("exam-countdown");updateExamTimer();
 ctx.examTimerInterval=ctx.screenLifecycle.interval("exam-countdown",()=>{if(!ctx.examMode){ctx.screenLifecycle.clear("exam-countdown");return}updateExamTimer();if(Date.now()>=ctx.examDeadline)finishExam("time expired")},1000);
}
function updateExamTimer(){
 const remaining=Math.max(0,Math.ceil((ctx.examDeadline-Date.now())/1000));
 const m=String(Math.floor(remaining/60)).padStart(2,"0"),sec=String(remaining%60).padStart(2,"0");
 const el=ctx.$("#examTimerPill");if(el){el.textContent=`${m}:${sec}`;el.classList.toggle("warning",remaining<=300)}
}
function finishExam(reason="submitted"){
 if(!ctx.examMode)return;
 if(reason === "time expired")playTimeoutChime();
 ctx.cancelAutoNext?.();
 ctx.screenLifecycle.clear("exam-countdown");ctx.examTimerInterval=null;
 ctx.examEndReason=reason;
  const localScore=ctx.activeQuestions.reduce((n,q,i)=>n+(ctx.examAnswers[i]===q.correct_option?1:0),0);
  ctx.examScoreStatus="pending";ctx.score=localScore;
  ctx.activeExamResultId=null;ctx.examSavePromise=persistExamResult(reason,localScore);
 ctx.examMode=false;ctx.isExamResult=true;ctx.examReviewMode=false;ctx.questionIndex=ctx.activeQuestions.length;ctx.chosenIndex=null;ctx.answered=false;ctx.$(".persistent-search").classList.remove("hidden");
 ctx.$("#quizSection").classList.remove("exam-running");
 ctx.$(".auto-next-label").classList.remove("hidden");
 ctx.$("#examTimerPill").classList.add("hidden");
 ctx.$("#scoreText").nextElementSibling.textContent="Correct answers";ctx.$("#remainingText").nextElementSibling.textContent="Questions in this set";
 ctx.renderQuestion();
}

async function persistExamResult(reason, correctCount){
 try{
  const answeredCount=Object.keys(ctx.examAnswers).length,total=ctx.activeQuestions.length,unansweredCount=total-answeredCount;
  const compactAnswers=ctx.activeQuestions.map((q,i)=>({bankId:q.bankId||"",questionId:q.questionId||"",selectedOption:Object.prototype.hasOwnProperty.call(ctx.examAnswers,i)?ctx.examAnswers[i]:null,correct:Object.prototype.hasOwnProperty.call(ctx.examAnswers,i)?ctx.examAnswers[i]===q.correct_option:null}));
  const reviewAvailable=compactAnswers.length===total&&compactAnswers.every(a=>a.bankId&&a.questionId);
  const saved=await window.drmcqProgress?.saveExamResult?.({program:ctx.path.program,year:ctx.path.year,subject:ctx.path.subject,totalQuestions:total,answeredCount,correctCount,incorrectCount:Math.max(0,answeredCount-correctCount),unansweredCount,percent:Math.round(correctCount/Math.max(1,total)*100),endReason:reason,durationSeconds:ctx.examStartedAt?Math.round((Date.now()-ctx.examStartedAt)/1000):0,reviewAvailable,answers:reviewAvailable?compactAnswers:[]});
  if(saved){ctx.activeExamResultId=saved.id;ctx.examScoreStatus=saved.scoreVerified===false?"unavailable":"verified";ctx.score=saved.scoreVerified===false?null:(Number(saved.correctCount)||0);if(ctx.isExamResult)ctx.renderQuestion();window.dispatchEvent(new Event("drmcq-study-progress-updated"));if(saved.retentionApplied===false)ctx.showToast(saved.retentionWarning||"Exam saved, but older history could not be cleaned up yet.");else ctx.showToast(saved.scoreVerified===false?"Exam saved; its score could not be verified against published questions.":"Exam saved and its score verified.");return saved;}
  return null;
 }catch(error){console.warn("DrMCQ could not save exam history:",error);ctx.examScoreStatus="unavailable";ctx.score=null;if(ctx.isExamResult)ctx.renderQuestion();const permissionsDenied=error.code==="permission-denied"||/insufficient permissions/i.test(error.message||"");ctx.showToast(permissionsDenied?"Firestore blocked saving exam history. Publish the users/{UID}/examResults rule from GitHub main/firestore.rules in Firebase Console → Firestore Database → Rules, then try another exam.":"Exam finished, but progress could not be saved: "+(error.message||"check your connection and Firestore rules."));return null;}
}
function renderStudyProgressSummary(results){
 const host=ctx.$("#studyProgressSummary");
 if(!host)return;
 const total=results.length;
 const scored=results.filter(item=>item.scoreVerified===true);
 const answered=scored.reduce((sum,item)=>sum+(Number(item.answeredCount)||0),0);
 const correct=scored.reduce((sum,item)=>sum+(Number(item.correctCount)||0),0);
 const accuracy=answered?Math.round(correct/answered*100):0;
 const metrics=[
  ["Exams saved",`${total}/10`],
  ["Verified accuracy",scored.length?`${accuracy}%`:"—"],
  ["Questions answered",String(answered)]
 ];
 host.replaceChildren();
 metrics.forEach(([label,value])=>{
  const card=document.createElement("div");card.className="study-progress-metric";
  const strong=document.createElement("strong");strong.textContent=value;
  const caption=document.createElement("span");caption.textContent=label;
  card.append(strong,caption);host.append(card);
 });
}
async function loadExamHistory(){
 const host=ctx.$("#examHistoryList");host.innerHTML='<p class="history-empty">Loading your exam history…</p>';
 try{
  if(!window.drmcqProgress)throw new Error("Study progress is not ready. Refresh and try again.");
  ctx.examHistoryCache=(await window.drmcqProgress.listMyExamResults()).slice(0,10);
  renderStudyProgressSummary(ctx.examHistoryCache);
  if(!ctx.examHistoryCache.length){host.innerHTML='<p class="history-empty">No completed exams yet. Finish an Exam Mode session to build your history.</p>';return}
  host.replaceChildren();
  ctx.examHistoryCache.forEach(result=>{
   const row=document.createElement("article");row.className="exam-history-row";
   const summary=document.createElement("div");summary.className="exam-history-summary";
   const title=document.createElement("strong");title.textContent=`${result.subject||"Exam"} · ${result.program||""} Year ${result.year||""}`;
   const date=result.createdAt?.toDate?result.createdAt.toDate().toLocaleString():(result.createdAt?new Date(result.createdAt).toLocaleString():"Saved exam");
   const details=document.createElement("small");details.textContent=result.scoreVerified===true?`${result.correctCount||0}/${result.totalQuestions||0} correct · ${Number(result.percent)||0}% · ${date}`:`Score unverified · ${date}`;
   summary.append(title,details);
   const actions=document.createElement("div");actions.className="exam-history-actions";
   if(result.reviewAvailable){const review=document.createElement("button");review.className="button button-outline";review.type="button";review.textContent="Review";review.onclick=()=>openSavedExam(result.id);actions.append(review)}
   const remove=document.createElement("button");remove.className="button button-outline";remove.type="button";remove.textContent="Delete";remove.onclick=()=>deleteSavedExam(result.id);actions.append(remove);
   row.append(summary,actions);host.append(row);
  });
 }catch(error){host.replaceChildren();renderStudyProgressSummary([]);const p=document.createElement("p");p.className="history-empty";p.textContent=error.code==="permission-denied"||/insufficient permissions/i.test(error.message||"")?"Firestore blocked access to exam history. Publish the current firestore.rules from the Preview branch in Firebase Console → Firestore Database → Rules, then click Publish and Refresh here.":(error.message||"Could not load exam history.");host.append(p)}
}
async function openSavedExam(resultId){
 const result=ctx.examHistoryCache.find(item=>item.id===resultId);if(!result||!result.reviewAvailable)return ctx.showToast("This saved result contains scores only; answer review is unavailable.");
 const api=window.drmcqFirestore;if(!api?.loadBankQuestionById)return ctx.showToast("Question-bank access is not ready.");
 try{
  ctx.showToast("Loading saved exam review…");
  const hydrated=await Promise.all(result.answers.map(async answer=>({...ctx.normalizeQuestion(await api.loadBankQuestionById(answer.bankId,answer.questionId)),bankId:answer.bankId,questionId:answer.questionId})));
  ctx.activeQuestions=hydrated;ctx.examAnswers={};result.answers.forEach((answer,i)=>{if(Number.isInteger(answer.selectedOption))ctx.examAnswers[i]=answer.selectedOption});
  ctx.score=Number(result.correctCount)||0;ctx.reviewAnswerCorrectness=result.answers.map(answer=>typeof answer.correct==="boolean"?answer.correct:null);ctx.path={program:result.program,year:String(result.year),subject:result.subject,topic:null};ctx.examEndReason=result.endReason||"submitted";ctx.activeExamResultId=result.id;ctx.examSavePromise=Promise.resolve(result);ctx.examMode=false;ctx.isExamResult=true;ctx.examReviewMode=true;ctx.questionIndex=0;ctx.chosenIndex=null;ctx.answered=false;
  ctx.$("#authDialog").close();ctx.$(".persistent-search").classList.add("hidden");ctx.$("#quizSection").classList.remove("exam-running");
  ctx.$("#quizTitle").textContent=`${result.subject} Exam Review`;ctx.$("#quizMeta").textContent=`${result.program} · Year ${result.year} · Saved result · ${result.percent||0}%`;
  ctx.makeBreadcrumbs(ctx.$("#quizBreadcrumbs"),[{label:"Home",action:ctx.goHome},{label:"Study progress",action:()=>{ctx.setActive("hero");ctx.$("#authDialog").showModal();ctx.$("#signedInActions").classList.remove("hidden");ctx.$("#studyProgressPanel").classList.remove("hidden");loadExamHistory()}},{label:"Saved exam review",action:()=>{}}]);
  ctx.setActive("quizSection");ctx.renderQuestion();
 }catch(error){ctx.showToast(error.message||"This saved exam can no longer be reviewed. Its question bank may have been removed.");}
}
async function deleteSavedExam(resultId){
 if(!confirm("Delete this saved exam result from your study history?"))return;
 try{await window.drmcqProgress.deleteMyExamResult(resultId);await loadExamHistory();window.dispatchEvent(new Event("drmcq-study-progress-updated"));ctx.showToast("Exam result deleted")}
 catch(error){ctx.showToast(error.message||"Could not delete exam result")}
}
function previousQuestion(){ctx.cancelAutoNext?.();if((ctx.examMode||ctx.examReviewMode)&&ctx.questionIndex>0){ctx.questionIndex--;ctx.renderQuestion()}}
function cancelCurrentExam(){
 ctx.cancelAutoNext?.();
 ctx.screenLifecycle.clear("exam-countdown");ctx.examTimerInterval=null;ctx.examMode=false;ctx.isExamResult=false;ctx.$(".persistent-search").classList.remove("hidden");
 ctx.$("#quizSection").classList.remove("exam-running");ctx.$("#examTimerPill").classList.add("hidden");
 ctx.$(".auto-next-label").classList.remove("hidden");ctx.renderTopics(ctx.path.program,ctx.path.year,ctx.path.subject);
}

  const api = { getSelectedExamTopics, getSelectedExamPool, refreshExamTopicSelection, openExamSetup, beginExam, startExamTimer, updateExamTimer, finishExam, persistExamResult, loadExamHistory, openSavedExam, deleteSavedExam, previousQuestion, cancelCurrentExam };
  Object.assign(ctx, api);
  return api;
}
