import { authorizeRegisteredRequest, firestoreFetch, json } from "../_shared/security.js";

function decodeValue(value) {
  if (!value || typeof value !== "object") return undefined;
  if (Object.prototype.hasOwnProperty.call(value, "nullValue")) return null;
  if (typeof value.stringValue === "string") return value.stringValue;
  if (typeof value.booleanValue === "boolean") return value.booleanValue;
  if (value.integerValue !== undefined) return Number(value.integerValue);
  if (value.doubleValue !== undefined) return Number(value.doubleValue);
  if (typeof value.timestampValue === "string") return value.timestampValue;
  if (Array.isArray(value.arrayValue?.values)) return value.arrayValue.values.map(decodeValue);
  if (value.mapValue?.fields) return decodeFields(value.mapValue.fields);
  return undefined;
}
function decodeFields(fields = {}) { return Object.fromEntries(Object.entries(fields).map(([key,value])=>[key,decodeValue(value)])); }
function decodeDocument(document) { return { id:String(document?.name||"").split("/").pop(), ...decodeFields(document?.fields) }; }
function encodeValue(value) {
  if (value === null || value === undefined) return { nullValue:null };
  if (typeof value === "string") return { stringValue:value };
  if (typeof value === "boolean") return { booleanValue:value };
  if (typeof value === "number") return Number.isInteger(value)?{integerValue:String(value)}:{doubleValue:value};
  if (Array.isArray(value)) return { arrayValue:{values:value.map(encodeValue)} };
  if (typeof value === "object") return { mapValue:{fields:encodeFields(value)} };
  return { stringValue:String(value) };
}
function encodeFields(fields) {
  return Object.fromEntries(Object.entries(fields).map(([key,value])=>[key,
    key==="createdAt"&&typeof value==="string"?{timestampValue:value}:encodeValue(value)]));
}
async function authorize(request,env) {
  const auth=await authorizeRegisteredRequest(request,env);
  if(auth.response)return {response:auth.response};
  if(!env.FIREBASE_SERVICE_ACCOUNT_JSON)return {response:json({error:"SERVER_CONFIGURATION_ERROR",message:"Protected Firestore server access is not configured."},503)};
  return auth;
}
async function readBody(request) {
  const raw=await request.text();
  if(raw.length>16000)throw Object.assign(new Error("REQUEST_TOO_LARGE"),{status:413});
  try { const value=JSON.parse(raw); if(!value||typeof value!=="object"||Array.isArray(value))throw new Error(); return value; }
  catch { throw Object.assign(new Error("INVALID_JSON"),{status:400}); }
}
export async function onRequestGet({request,env}) {
  const auth=await authorize(request,env);if(auth.response)return auth.response;
  try {
    const result=await firestoreFetch(env,`users/${encodeURIComponent(auth.user.uid)}/bookmarks?pageSize=500`);
    return json({bookmarks:(result?.documents||[]).map(decodeDocument)});
  } catch(error) { console.error("DrMCQ bookmark read failed:",error); return json({error:"BOOKMARK_READ_FAILED",message:"Could not load bookmarks from the study library."},502); }
}
export async function onRequestPost({request,env}) {
  const auth=await authorize(request,env);if(auth.response)return auth.response;
  let body;try{body=await readBody(request)}catch(error){return json({error:error.message,message:error.status===413?"Bookmark data is too large.":"Send a valid bookmark."},error.status||400)}
  if(body.action!=="save"||!body.bookmark||typeof body.bookmark!=="object")return json({error:"INVALID_BOOKMARK"},400);
  const b=body.bookmark;
  const program=String(b.program||"").slice(0,20),year=String(b.year||"").slice(0,8),subject=String(b.subject||"").slice(0,120),topic=String(b.topic||"").slice(0,160);
  const question=String(b.question||"").trim(),options=Array.isArray(b.options)?b.options.slice(0,8).map(x=>String(x).slice(0,500)):[];
  const correct=Number(b.correct_option);
  const bankId=String(b.bankId||'').trim(),questionId=String(b.questionId||'').trim();
  if(!bankId||!questionId||bankId.length>160||questionId.length>160)return json({error:'INVALID_BOOKMARK_SOURCE',message:'Only questions from a published question bank can be bookmarked.'},400);
  if(!["MBBS","BDS","BSC_NURSING","BMLT","BPT"].includes(program)||!year||!subject||!topic||!question||question.length>4000||options.length<2||!Number.isInteger(correct)||correct<0||correct>=options.length)
    return json({error:"INVALID_BOOKMARK",message:"The question data is incomplete or invalid."},400);
  const id=crypto.randomUUID().replace(/-/g,"");
  const record={program,year,subject,topic,question,options,correct_option:correct,explanation:String(b.explanation||"").slice(0,4000),difficulty:String(b.difficulty||"Standard").slice(0,40),bankId,questionId,createdAt:new Date().toISOString()};
  try {
    await firestoreFetch(env,`users/${encodeURIComponent(auth.user.uid)}/bookmarks?documentId=${encodeURIComponent(id)}`,{method:"POST",body:{fields:encodeFields(record)}});
    return json({id,...record},201);
  } catch(error) { console.error("DrMCQ bookmark save failed:",error); return json({error:"BOOKMARK_SAVE_FAILED",message:"Could not save this bookmark. Try again."},502); }
}
export async function onRequestDelete({request,env}) {
  const auth=await authorize(request,env);if(auth.response)return auth.response;
  const url=new URL(request.url);
  if(url.searchParams.get("clearPlaylist")==="true"){
    const program=String(url.searchParams.get("program")||"");
    const year=Number(url.searchParams.get("year"));
    const subject=String(url.searchParams.get("subject")||"");
    if(!["MBBS","BDS","BSC_NURSING","BMLT","BPT"].includes(program)||
       !Number.isInteger(year)||year<1||year>8||!subject||subject.length>120){
      return json({error:"INVALID_BOOKMARK_PLAYLIST",message:"Choose a valid bookmark playlist to clear."},400);
    }
    try{
      const collectionPath=`users/${encodeURIComponent(auth.user.uid)}/bookmarks`;
      const documents=[];
      let pageToken=null;
      do{
        const params=new URLSearchParams({pageSize:"1000"});
        if(pageToken)params.set("pageToken",pageToken);
        const page=await firestoreFetch(env,collectionPath+"?"+params.toString());
        documents.push(...(page?.documents||[]));
        pageToken=page?.nextPageToken||null;
      }while(pageToken);
      const matching=documents.filter(document=>{
        const fields=decodeFields(document?.fields||{});
        return String(fields.program||"")===program&&
          Number(fields.year)===year&&String(fields.subject||"")===subject;
      });
      for(let offset=0;offset<matching.length;offset+=450){
        const batch=matching.slice(offset,offset+450);
        await firestoreFetch(env,":commit",{
          method:"POST",
          body:{writes:batch.map(document=>({delete:document.name}))}
        });
      }
      return json({ok:true,deletedCount:matching.length,playlist:{program,year,subject}});
    }catch(error){
      console.error("DrMCQ bookmark playlist clear failed:",error);
      return json({error:"BOOKMARK_PLAYLIST_CLEAR_FAILED",message:"Could not clear this playlist completely. Refresh your bookmarks and check which questions remain."},502);
    }
  }
  const id=url.searchParams.get("bookmarkId")||"";
  if(!/^[A-Za-z0-9_-]{1,100}$/.test(id))return json({error:"INVALID_BOOKMARK_ID"},400);
  try {
    await firestoreFetch(env,`users/${encodeURIComponent(auth.user.uid)}/bookmarks/${encodeURIComponent(id)}`,{method:"DELETE"});
    return json({ok:true});
  } catch(error) { console.error("DrMCQ bookmark delete failed:",error); return json({error:"BOOKMARK_DELETE_FAILED",message:"Could not remove this bookmark."},error.status===404?404:502); }
}
