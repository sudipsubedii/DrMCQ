import {
  commitExamResult, decodeDocument, getDocument, getOwnedExamResult, jsonResponse, patchDocument, verifyFirebaseUser, dailyKeySuffix
} from "../_lib/firestore-admin.js";

const ID = /^[A-Za-z0-9_-]{10,64}$/;
const MAX_QUESTIONS = 100;
function nepalDay(now) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kathmandu", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return values.year + "-" + values.month + "-" + values.day;
}
function validSelection(value, optionCount) {
  return value === null || (Number.isInteger(value) && value >= 0 && value < optionCount);
}
async function getRequestUser(request, env) {
  const header = request.headers.get("Authorization") || "";
  if (!header) return { user: null };
  const match = header.match(/^Bearer\s+([A-Za-z0-9._~-]+)$/);
  if (!match) return { error: jsonResponse({ error: "Invalid authentication token." }, 401) };
  try {
    const user = await verifyFirebaseUser(match[1], env);
    return user ? { user } : { error: jsonResponse({ error: "Your sign-in session is invalid or expired." }, 401) };
  } catch {
    return { error: jsonResponse({ error: "Account verification is temporarily unavailable." }, 503) };
  }
}
async function increment(kv, key, maximum, ttl) {
  if (!kv) return false;
  const used = Number(await kv.get(key)) || 0;
  if (used >= maximum) return false;
  await kv.put(key, String(used + 1), { expirationTtl: ttl });
  return true;
}
async function ownsSession(session, user, request) {
  if (session.uid) return Boolean(user && user.uid === session.uid);
  if (user) return false;
  const ip = await dailyKeySuffix(request.headers.get("CF-Connecting-IP") || "unknown-ip");
  return session.ipHash === ip;
}
function safeGrade(question, selectedIndex) {
  return {
    bankId: question.bankId, questionId: question.questionId, selectedOption: selectedIndex,
    correct: selectedIndex === null ? null : selectedIndex === question.correctOption,
    correctOption: question.correctOption, explanation: question.explanation || ""
  };
}
async function readSession(path, sessionId) {
  const raw = await getDocument(path + "/" + sessionId, env);
}
export async function onRequestPost({ request, env }) {
  const origin = request.headers.get("Origin"), url = new URL(request.url);
  if (!origin || new URL(origin).origin !== url.origin) return jsonResponse({ error: "Request origin is not allowed." }, 403);
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON || !env.DRMCQ_AI_LIMITS) return jsonResponse({ error: "Configure FIREBASE_SERVICE_ACCOUNT_JSON and DRMCQ_AI_LIMITS in Cloudflare Pages." }, 503);
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) return jsonResponse({ error: "Send JSON." }, 415);
  const rawBody = await request.text();
  if (rawBody.length > 24000) return jsonResponse({ error: "Request is too large." }, 413);
  let body;
  try { body = JSON.parse(rawBody); } catch { return jsonResponse({ error: "Invalid JSON." }, 400); }
  const auth = await getRequestUser(request, env);
  if (auth.error) return auth.error;
  const user = auth.user;

  if (body.mode === "practice") {
    if (!ID.test(body.sessionId || "") || !ID.test(body.questionId || "") ||
        !Number.isInteger(body.selectedIndex) || body.selectedIndex < 0 || body.selectedIndex > 5) {
      return jsonResponse({ error: "Question session, ID or answer selection is invalid." }, 400);
    }
    const ipHash = await dailyKeySuffix(request.headers.get("CF-Connecting-IP") || "unknown-ip");
    const identity = user ? "uid:" + user.uid : "ip:" + ipHash;
    const now = new Date();
    if (!await increment(env.DRMCQ_AI_LIMITS, "checks:" + identity + ":" + nepalDay(now), user ? 500 : 100, 172800) ||
        !await increment(env.DRMCQ_AI_LIMITS, "checks-minute:" + identity + ":" + Math.floor(now.getTime() / 60000), user ? 60 : 20, 120)) {
      return jsonResponse({ error: "Answer-checking limit reached. Try again later." }, 429);
    }
    const rawSession = await getDocument("practiceSessions/" + body.sessionId, env);
    const session = decodeDocument(rawSession);
    const path = "practiceSessions/" + body.sessionId;
    if (!session || session.mode !== "practice" || session.status !== "active" ||
        Date.parse(session.expiresAt || "") <= Date.now() || !(await ownsSession(session, user, request))) {
      return jsonResponse({ error: "This practice session expired or does not belong to this browser/account." }, 403);
    }
    const questions = session.questions;
    const index = Array.isArray(questions) ? questions.findIndex(question => question.questionId === body.questionId) : -1;
    if (index < 0) return jsonResponse({ error: "This question is not part of the active practice session." }, 403);
    const question = questions[index];
    if (!validSelection(body.selectedIndex, question.options.length)) return jsonResponse({ error: "Selected option is outside the question." }, 400);
    if (Number.isInteger(question.selectedIndex)) {
      if (question.selectedIndex !== body.selectedIndex) return jsonResponse({ error: "This question has already been answered in this session." }, 409);
      return jsonResponse({ correct: question.correct === true, correctOption: question.correctOption, explanation: question.explanation || "", alreadyChecked: true });
    }
    questions[index] = { ...question, selectedIndex: body.selectedIndex, correct: body.selectedIndex === question.correctOption, answeredAt: new Date().toISOString() };
    try {
      await patchDocument(path, { questions }, rawSession.updateTime, env);
    } catch {
      const latestRaw = await getDocument(path, env);
      const latest = decodeDocument(latestRaw);
      const previous = latest && latest.questions ? latest.questions.find(item => item.questionId === body.questionId) : null;
      if (previous && previous.selectedIndex === body.selectedIndex) {
        return jsonResponse({ correct: previous.correct === true, correctOption: previous.correctOption, explanation: previous.explanation || "", alreadyChecked: true });
      }
      return jsonResponse({ error: "Answer session changed. Refresh and try again." }, 409);
    }
    return jsonResponse({ correct: questions[index].correct === true, correctOption: question.correctOption, explanation: question.explanation || "" });
  }

  if (body.mode === "exam") {
    if (!user || !user.emailVerified) return jsonResponse({ error: "Verify your email before submitting an exam." }, 403);
    if (!ID.test(body.sessionId || "") || !Array.isArray(body.answers) || body.answers.length < 1 || body.answers.length > MAX_QUESTIONS) {
      return jsonResponse({ error: "Exam session or answer list is invalid." }, 400);
    }
    const rawSession = await getDocument("examSessions/" + body.sessionId, env);
    const session = decodeDocument(rawSession);
    if (!session || session.mode !== "exam" || session.uid !== user.uid) return jsonResponse({ error: "Exam session was not found for this account." }, 404);
    if (session.status === "submitted" && session.resultId) {
      const prior = await getOwnedExamResult(user.uid, session.resultId, env);
      if (prior) return jsonResponse(prior);
    }
    if (session.status !== "active") return jsonResponse({ error: "Exam session is not active." }, 409);
    if (Date.parse(session.expiresAt || "") < Date.now()) return jsonResponse({ error: "The server-verified exam deadline has passed." }, 410);
    if (body.answers.length !== session.questions.length) return jsonResponse({ error: "Submitted question count does not match the server-created exam." }, 400);
    const submitted = new Map();
    for (const answer of body.answers) {
      if (!ID.test(answer.questionId || "") || !(answer.selectedIndex === null || (Number.isInteger(answer.selectedIndex) && answer.selectedIndex >= 0 && answer.selectedIndex <= 5)) || submitted.has(answer.questionId)) {
        return jsonResponse({ error: "The submitted answers contain an invalid or duplicate question." }, 400);
      }
      submitted.set(answer.questionId, answer.selectedIndex);
    }
    const gradedAnswers = [];
    for (const question of session.questions) {
      if (!submitted.has(question.questionId)) return jsonResponse({ error: "A server-selected exam question is missing." }, 400);
      const selectedIndex = submitted.get(question.questionId);
      if (!validSelection(selectedIndex, question.options.length)) return jsonResponse({ error: "Selected answer is outside a question's options." }, 400);
      const graded = safeGrade(question, selectedIndex);
      gradedAnswers.push({ ...graded, question: question.question, options: question.options, difficulty: question.difficulty, topic: question.topic });
    }
    const totalQuestions = gradedAnswers.length;
    const answeredCount = gradedAnswers.filter(answer => answer.selectedOption !== null).length;
    const correctCount = gradedAnswers.filter(answer => answer.correct === true).length;
    const incorrectCount = answeredCount - correctCount;
    const unansweredCount = totalQuestions - answeredCount;
    const result = {
      uid: user.uid, sessionId: body.sessionId,
      program: session.program, year: session.year, subject: session.subject,
      totalQuestions, answeredCount, correctCount, incorrectCount, unansweredCount,
      percent: Math.round(100 * correctCount / Math.max(1, totalQuestions)),
      endReason: Date.now() >= Date.parse(session.expiresAt) ? "time expired" : (body.endReason === "time expired" ? "time expired" : "submitted"),
      durationSeconds: Math.min(session.durationSeconds || 0, Math.round((Date.now() - Date.parse(session.createdAt)) / 1000)),
      reviewAvailable: true, answers: gradedAnswers.map(({ bankId, questionId, selectedOption, correct }) => ({ bankId, questionId, selectedOption, correct })),
      createdAt: new Date().toISOString()
    };
    try {
      await commitExamResult(body.sessionId, rawSession, user.uid, result, env);
      return jsonResponse({ ...result, id: body.sessionId, answers: gradedAnswers });
    } catch (error) {
      const previous = await getOwnedExamResult(user.uid, body.sessionId, env);
      if (previous) return jsonResponse(previous);
      return jsonResponse({ error: error.message || "Exam submission could not be committed. Retry once." }, 409);
    }
  }

  if (body.mode === "review") {
    if (!user || !user.emailVerified) return jsonResponse({ error: "Verify your email before reviewing exams." }, 403);
    if (!ID.test(body.attemptId || "")) return jsonResponse({ error: "Saved exam reference is invalid." }, 400);
    const result = await getOwnedExamResult(user.uid, body.attemptId, env);
    if (!result || result.sessionId !== body.attemptId || result.reviewAvailable !== true) return jsonResponse({ error: "Saved exam is unavailable to this account." }, 404);
    const rawSession = await getDocument("examSessions/" + result.sessionId, env);
    const session = decodeDocument(rawSession);
    if (!session || session.uid !== user.uid || session.status !== "submitted" || !Array.isArray(session.questions)) {
      return jsonResponse({ error: "This exam has not been securely submitted." }, 403);
    }
    return jsonResponse({
      id: body.attemptId,
      answers: session.questions.map(question => ({
        bankId: question.bankId, questionId: question.questionId, question: question.question,
        options: question.options, difficulty: question.difficulty, topic: question.topic,
        selectedOption: question.selectedIndex, correct: question.correct,
        correctOption: question.correctOption, explanation: question.explanation || ""
      }))
    });
  }
  return jsonResponse({ error: "Unsupported checking mode." }, 400);
}
