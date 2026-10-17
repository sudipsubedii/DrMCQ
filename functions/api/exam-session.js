import { createDocument, decodeDocument, decodeIdFromName, getQuestion, jsonResponse, listDocuments, verifyFirebaseUser, dailyKeySuffix } from "../_lib/firestore-admin.js";

const MAX_POOL_QUESTIONS = 2500;
const MAX_QUESTIONS = 100;
const ID = /^[A-Za-z0-9_-]{10,64}$/;

function dateParts(now) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kathmandu", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return fields.year + "-" + fields.month + "-" + fields.day;
}
async function requestUser(request, env) {
  const header = request.headers.get("Authorization") || "";
  if (!header) return { user: null };
  const match = header.match(/^Bearer\s+([A-Za-z0-9._~-]+)$/);
  if (!match) return { error: jsonResponse({ error: "Invalid sign-in token." }, 401) };
  try {
    const user = await verifyFirebaseUser(match[1], env);
    return user ? { user } : { error: jsonResponse({ error: "Sign-in session is invalid or expired." }, 401) };
  } catch {
    return { error: jsonResponse({ error: "Account verification is temporarily unavailable." }, 503) };
  }
}
async function consumeLimit(kv, key, maximum, ttl) {
  if (!kv) return false;
  const used = Number(await kv.get(key)) || 0;
  if (used >= maximum) return false;
  await kv.put(key, String(used + 1), { expirationTtl: ttl });
  return true;
}
async function requestIpHash(request) {
  return dailyKeySuffix(request.headers.get("CF-Connecting-IP") || "unknown-ip");
}
function randomSample(items, count) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, Math.min(count, copy.length));
}
function safeQuestion(bankId, questionId, entry) {
  return {
    bankId, questionId, id: questionId,
    question: entry.question.question, options: entry.question.options,
    difficulty: entry.question.difficulty, topic: entry.question.topic
  };
}
export async function onRequestPost({ request, env }) {
  const origin = request.headers.get("Origin"), url = new URL(request.url);
  if (!origin || new URL(origin).origin !== url.origin) return jsonResponse({ error: "Request origin is not allowed." }, 403);
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON || !env.DRMCQ_AI_LIMITS) return jsonResponse({ error: "Configure FIREBASE_SERVICE_ACCOUNT_JSON and DRMCQ_AI_LIMITS in Cloudflare Pages." }, 503);
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) return jsonResponse({ error: "Send JSON." }, 415);
  const raw = await request.text();
  if (raw.length > 5000) return jsonResponse({ error: "Request is too large." }, 413);
  let body;
  try { body = JSON.parse(raw); } catch { return jsonResponse({ error: "Invalid JSON." }, 400); }
  const mode = body && body.mode;
  if (!["practice", "exam"].includes(mode)) return jsonResponse({ error: "Session mode is invalid." }, 400);
  const auth = await requestUser(request, env);
  if (auth.error) return auth.error;
  const user = auth.user;
  if (mode === "exam" && (!user || !user.emailVerified)) return jsonResponse({ error: "Sign in and verify your email before starting an exam." }, 403);
  if (!/^(MBBS|BDS)$/.test(body.program || "") || !Number.isInteger(Number(body.year)) ||
      Number(body.year) < 1 || Number(body.year) > 5 || typeof body.subject !== "string" ||
      body.subject.length < 1 || body.subject.length > 120 ||
      (body.topic !== undefined && (typeof body.topic !== "string" || body.topic.length > 160))) {
    return jsonResponse({ error: "Programme, year, subject or topic is invalid." }, 400);
  }
  const requestedCount = Number(body.questionCount);
  if (!Number.isInteger(requestedCount) || requestedCount < 1 || requestedCount > (mode === "practice" ? 10 : MAX_QUESTIONS)) {
    return jsonResponse({ error: "Invalid question count. Maximum is " + (mode === "practice" ? 10 : MAX_QUESTIONS) + ".", }, 400);
  }
  const durationSeconds = mode === "exam" ? Number(body.durationSeconds) : 1800;
  if (mode === "exam" && (!Number.isInteger(durationSeconds) || durationSeconds < 60 || durationSeconds > 14400)) {
    return jsonResponse({ error: "Exam duration must be between 1 and 240 minutes." }, 400);
  }
  const now = new Date(), ipHash = await requestIpHash(request);
  const identity = user ? "uid:" + user.uid : "ip:" + ipHash;
  const daily = dateParts(now), sessionLimit = mode === "exam" ? (user ? 5 : 0) : (user ? 25 : 10);
  if (!await consumeLimit(env.DRMCQ_AI_LIMITS, "sessions:" + identity + ":" + daily, sessionLimit, 172800)) {
    return jsonResponse({ error: "Daily session limit reached. Try again tomorrow." }, 429);
  }
  const minute = Math.floor(now.getTime() / 60000);
  if (!await consumeLimit(env.DRMCQ_AI_LIMITS, "session-minute:" + identity + ":" + minute, 8, 120)) {
    return jsonResponse({ error: "Too many sessions started in a short time. Wait a minute and retry." }, 429);
  }
  try {
    const banksRaw = await listDocuments("questionBanks", env, 100, 2000);
    const banks = banksRaw.map(rawBank => ({ id: decodeIdFromName(rawBank.name), data: decodeDocument(rawBank) }))
      .filter(bank => bank.id && bank.data && bank.data.published === true &&
        bank.data.program === body.program && Number(bank.data.year) === Number(body.year) &&
        bank.data.subject === body.subject && (!body.topic || bank.data.topic === body.topic));
    const candidates = [];
    let scanned = 0;
    for (const bank of banks) {
      if (candidates.length >= MAX_POOL_QUESTIONS || scanned >= MAX_POOL_QUESTIONS) break;
      const remaining = MAX_POOL_QUESTIONS - scanned;
      const rawQuestions = await listDocuments("questionBanks/" + bank.id + "/questions", env, 100, Math.min(remaining, 1000));
      for (const rawQuestion of rawQuestions) {
        if (candidates.length >= MAX_POOL_QUESTIONS) break;
        const questionId = decodeIdFromName(rawQuestion.name), question = decodeDocument(rawQuestion);
        if (!questionId || !question || !Array.isArray(question.options) || question.options.length < 2 || question.options.length > 6) continue;
        candidates.push({ bankId: bank.id, questionId }); scanned++;
      }
    }
    if (!candidates.length) return jsonResponse({ error: "No published questions match this topic yet." }, 404);
    if (mode === "exam" && candidates.length < requestedCount) return jsonResponse({ error: "Only " + candidates.length + " usable questions are available. Choose a smaller exam question count." }, 400);
    const selected = randomSample(candidates, requestedCount);
    const questions = [];
    for (let offset = 0; offset < selected.length; offset += 8) {
      const batch = selected.slice(offset, offset + 8);
      const hydrated = await Promise.all(batch.map(async reference => {
        const item = await getQuestion(reference.bankId, reference.questionId, env);
        if (!item) throw new Error("A selected question is missing its private answer key. Complete the one-time answer-key migration before deploying this version.");
        return {
          ...safeQuestion(reference.bankId, reference.questionId, item),
          correctOption: item.answer.correct_option, explanation: item.answer.explanation,
          selectedIndex: null, correct: null, answeredAt: null, version: item.version
        };
      }));
      questions.push(...hydrated);
    }
    const sessionId = crypto.randomUUID().replaceAll("-", "");
    const expiresAt = new Date(now.getTime() + (mode === "exam" ? durationSeconds * 1000 : 30 * 60 * 1000)).toISOString();
    const session = {
      uid: user ? user.uid : "", mode, status: "active", ipHash: user ? "" : ipHash,
      program: body.program, year: Number(body.year), subject: body.subject, topic: body.topic || "",
      createdAt: now.toISOString(), expiresAt, durationSeconds: mode === "exam" ? durationSeconds : 1800,
      questions
    };
    await createDocument(mode === "exam" ? "examSessions" : "practiceSessions", sessionId, session, env);
    return jsonResponse({
      sessionId, mode, expiresAt, durationSeconds: session.durationSeconds, availableCount: candidates.length,
      questions: questions.map(question => ({
        id: question.questionId, questionId: question.questionId, bankId: question.bankId,
        question: question.question, options: question.options, difficulty: question.difficulty, topic: question.topic
      }))
    });
  } catch (error) {
    return jsonResponse({ error: error.message || "Could not create a secure question session." }, 503);
  }
}
