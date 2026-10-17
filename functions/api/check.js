import { commitExamResult, decodeDocument, getDocument, getOwnedExamResult, jsonResponse, patchDocument, verifyFirebaseUser, dailyKeySuffix } from "../_lib/firestore-admin.js";
const ID=/^[A-Za-z0-9_-]{10,64}$/;
function dayKey(date){const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kathmandu",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(date),values=Object.fromEntries(parts.map(p=>[p.type,p.value]));return values.year+"-"+values.month+"-"+values.day}
async function requestUser(request,env){const header=request.headers.get("Authorization")||"";if(!header)return {user:null};const match=header.match(/^Bearer\s+([A-Za-z0-9._~-]+)$/);if(!match)return {error:jsonResponse({error:"Invalid authentication token."},401)};try{const user=await verifyFirebaseUser(match[1],env);return user?{user}:{error:jsonResponse({error:"Your sign-in session is invalid or expired."},401)}}catch{return {error:jsonResponse({error:"Account verification is temporarily unavailable."},503)}}}
async function bump(kv,key,max,ttl){if(!kv)return false;const n=Number(await kv.get(key))||0;if(n>=max)return false;await kv.put(key,String(n+1),{expirationTtl:ttl});return true}
async function owns(session,user,request){if(session.uid)return Boolean(user&&user.uid===session.uid);if(user)return false;return session.ipHash===await dailyKeySuffix(request.headers.get("CF-Connecting-IP")||"unknown-ip")}
function validChoice(value,count){return value===null||(Number.isInteger(value)&&value>=0&&value<count)}
function graded(question,selectedIndex){return {bankId:question.bankId,questionId:question.questionId,question:question.question,options:question.options,difficulty:question.difficulty,topic:question.topic,selectedOption:selectedIndex,correct:selectedIndex===null?null:selectedIndex===question.correctOption,correctOption:question.correctOption,explanation:question.explanation||""}}
function reviewRecord(question){
 const selectedOption=Object.prototype.hasOwnProperty.call(question,"selectedOption")
  ? question.selectedOption
  : (Object.prototype.hasOwnProperty.call(question,"selectedIndex") ? question.selectedIndex : null);
 return {bankId:question.bankId,questionId:question.questionId,question:question.question,options:question.options,difficulty:question.difficulty,topic:question.topic,selectedOption,correct:question.correct,correctOption:question.correctOption,explanation:question.explanation||""};
}
export async function onRequestPost({request,env}){
 const origin=request.headers.get("Origin"),url=new URL(request.url);if(!origin||new URL(origin).origin!==url.origin)return jsonResponse({error:"Request origin is not allowed."},403);
 if(!env.FIREBASE_SERVICE_ACCOUNT_JSON||!env.DRMCQ_AI_LIMITS)return jsonResponse({error:"Configure FIREBASE_SERVICE_ACCOUNT_JSON and DRMCQ_AI_LIMITS in Cloudflare Pages."},503);
 if(!(request.headers.get("Content-Type")||"").toLowerCase().includes("application/json"))return jsonResponse({error:"Send JSON."},415);
 const raw=await request.text();if(raw.length>24000)return jsonResponse({error:"Request is too large."},413);let body;try{body=JSON.parse(raw)}catch{return jsonResponse({error:"Invalid JSON."},400)}
 const auth=await requestUser(request,env);if(auth.error)return auth.error;const user=auth.user;
 if(body.mode==="practice"){
  if(!ID.test(body.sessionId||"")||!ID.test(body.questionId||"")||!Number.isInteger(body.selectedIndex)||body.selectedIndex<0||body.selectedIndex>5)return jsonResponse({error:"Invalid practice session or answer selection."},400);
  const now=new Date(),identity=user?"uid:"+user.uid:"ip:"+await dailyKeySuffix(request.headers.get("CF-Connecting-IP")||"unknown-ip");
  if(!await bump(env.DRMCQ_AI_LIMITS,"answer-check:"+identity+":"+dayKey(now),user?500:100,172800)||!await bump(env.DRMCQ_AI_LIMITS,"answer-check-minute:"+identity+":"+Math.floor(now.getTime()/60000),user?60:20,120))return jsonResponse({error:"Answer-checking limit reached. Try later."},429);
  const path="practiceSessions/"+body.sessionId,rawSession=await getDocument(path,env),session=decodeDocument(rawSession);
  if(!session||session.mode!=="practice"||session.status!=="active"||Date.parse(session.expiresAt||"")<=Date.now()||!await owns(session,user,request))return jsonResponse({error:"This practice session expired or does not belong to this browser/account."},403);
  const questions=Array.isArray(session.questions)?session.questions:[],index=questions.findIndex(q=>q.questionId===body.questionId);if(index<0)return jsonResponse({error:"Question is not part of this server-created session."},403);
  const question=questions[index];if(!Array.isArray(question.options)||!validChoice(body.selectedIndex,question.options.length)||body.selectedIndex===null)return jsonResponse({error:"Selected answer is invalid."},400);
  if(Number.isInteger(question.selectedIndex)){if(question.selectedIndex!==body.selectedIndex)return jsonResponse({error:"This question has already been answered in this session."},409);return jsonResponse({correct:question.correct===true,correctOption:question.correctOption,explanation:question.explanation||"",alreadyChecked:true})}
  questions[index]={...question,selectedIndex:body.selectedIndex,correct:body.selectedIndex===question.correctOption,answeredAt:new Date().toISOString()};
  try{await patchDocument(path,{questions},rawSession.updateTime,env)}catch{const latest=decodeDocument(await getDocument(path,env)),previous=(latest?.questions||[]).find(q=>q.questionId===body.questionId);if(previous&&previous.selectedIndex===body.selectedIndex)return jsonResponse({correct:previous.correct===true,correctOption:previous.correctOption,explanation:previous.explanation||"",alreadyChecked:true});return jsonResponse({error:"Answer session changed. Refresh and try again."},409)}
  return jsonResponse({correct:questions[index].correct===true,correctOption:question.correctOption,explanation:question.explanation||""});
 }
 if(body.mode==="exam"){
  if(!user||!user.emailVerified)return jsonResponse({error:"Verify your email before submitting an exam."},403);if(!ID.test(body.sessionId||"")||!Array.isArray(body.answers)||body.answers.length<1||body.answers.length>100)return jsonResponse({error:"Invalid exam session or answer list."},400);
  const rawSession=await getDocument("examSessions/"+body.sessionId,env),session=decodeDocument(rawSession);if(!session||session.mode!=="exam"||session.uid!==user.uid)return jsonResponse({error:"Exam session was not found for this account."},404);
  if(session.status==="submitted"&&session.resultId){const prior=await getOwnedExamResult(user.uid,session.resultId,env);if(prior)return jsonResponse({...prior,id:body.sessionId,answers:(session.questions||[]).map(reviewRecord)})}
  if(session.status!=="active")return jsonResponse({error:"Exam session is not active."},409);const expiry=Date.parse(session.expiresAt||"");if(!Number.isFinite(expiry)||Date.now()>expiry+900000)return jsonResponse({error:"Exam submission grace period has passed."},410);
  if(body.answers.length!==(session.questions||[]).length)return jsonResponse({error:"Submitted question count does not match the server-created exam."},400);const submitted=new Map();
  for(const answer of body.answers){if(!ID.test(answer.questionId||"")||!(answer.selectedIndex===null||(Number.isInteger(answer.selectedIndex)&&answer.selectedIndex>=0&&answer.selectedIndex<=5))||submitted.has(answer.questionId))return jsonResponse({error:"Invalid or duplicate submitted answer."},400);submitted.set(answer.questionId,answer.selectedIndex)}
  const gradedAnswers=[];for(const question of session.questions){if(!submitted.has(question.questionId))return jsonResponse({error:"A server-selected exam question is missing."},400);const selected=submitted.get(question.questionId);if(!Array.isArray(question.options)||!validChoice(selected,question.options.length))return jsonResponse({error:"Selected answer is outside a question's options."},400);gradedAnswers.push(graded(question,selected))}
  const totalQuestions=gradedAnswers.length,answeredCount=gradedAnswers.filter(a=>a.selectedOption!==null).length,correctCount=gradedAnswers.filter(a=>a.correct===true).length,incorrectCount=answeredCount-correctCount,unansweredCount=totalQuestions-answeredCount,created=Date.parse(session.createdAt||"");
  const result={uid:user.uid,sessionId:body.sessionId,program:session.program,year:session.year,subject:session.subject,totalQuestions,answeredCount,correctCount,incorrectCount,unansweredCount,percent:Math.round(100*correctCount/Math.max(1,totalQuestions)),endReason:Date.now()>=expiry||body.endReason==="time expired"?"time expired":"submitted",durationSeconds:Math.min(Number(session.durationSeconds)||0,Number.isFinite(created)?Math.max(0,Math.round((Date.now()-created)/1000)):86400),reviewAvailable:true,answers:gradedAnswers.map(a=>({bankId:a.bankId,questionId:a.questionId,selectedOption:a.selectedOption,correct:a.correct})),createdAt:new Date().toISOString()};
  try{await commitExamResult(body.sessionId,rawSession,user.uid,result,gradedAnswers,env);return jsonResponse({...result,id:body.sessionId,answers:gradedAnswers})}
  catch(error){const latest=decodeDocument(await getDocument("examSessions/"+body.sessionId,env)),prior=await getOwnedExamResult(user.uid,body.sessionId,env);if(prior&&latest&&latest.status==="submitted")return jsonResponse({...prior,id:body.sessionId,answers:(latest.questions||[]).map(reviewRecord)});return jsonResponse({error:error.message||"Exam submission could not be committed. Retry once."},409)}
 }
 if(body.mode==="review"){
  if(!user||!user.emailVerified)return jsonResponse({error:"Verify your email before reviewing exams."},403);if(!ID.test(body.attemptId||""))return jsonResponse({error:"Saved exam reference is invalid."},400);
  const result=await getOwnedExamResult(user.uid,body.attemptId,env);if(!result||result.sessionId!==body.attemptId||result.reviewAvailable!==true)return jsonResponse({error:"Saved exam is unavailable to this account."},404);
  const session=decodeDocument(await getDocument("examSessions/"+body.attemptId,env));if(!session||session.uid!==user.uid||session.mode!=="exam"||session.status!=="submitted")return jsonResponse({error:"This exam has not been securely submitted."},403);return jsonResponse({id:body.attemptId,answers:(session.questions||[]).map(reviewRecord)});
 }
 return jsonResponse({error:"Unsupported checking mode."},400);
}
