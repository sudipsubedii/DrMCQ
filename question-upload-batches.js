export const MAX_QUESTION_UPLOAD_BATCH_QUESTIONS = 400;
export const MAX_QUESTION_UPLOAD_BODY_CHARS = 1_800_000;

export function buildQuestionUploadBatches({
  bankId,
  questions,
  topic,
  maxBatchQuestions = MAX_QUESTION_UPLOAD_BATCH_QUESTIONS,
  maxBodyChars = MAX_QUESTION_UPLOAD_BODY_CHARS
}) {
  if (typeof bankId !== "string" || !bankId.trim()) {
    throw new TypeError("A question-bank ID is required to build upload batches.");
  }
  if (!Array.isArray(questions) || questions.length < 1) {
    throw new TypeError("At least one question is required to build upload batches.");
  }
  if (!Number.isInteger(maxBatchQuestions) || maxBatchQuestions < 1 ||
      !Number.isInteger(maxBodyChars) || maxBodyChars < 1) {
    throw new RangeError("Question upload batch limits must be positive integers.");
  }

  const encoder = new TextEncoder();
  const batches = [];
  let startOrder = 0;
  let currentQuestions = [];

  const makeBatch = (offset, rows) => ({
    action: "upload-questions",
    bankId,
    startOrder: offset,
    questions: rows
  });
  const bodyBytes = (offset, rows) =>
    encoder.encode(JSON.stringify(makeBatch(offset, rows))).byteLength;

  for (let index = 0; index < questions.length; index += 1) {
    const question = questions[index];
    if (!question || typeof question !== "object" || Array.isArray(question)) {
      throw new TypeError("Question " + (index + 1) + " must be an object.");
    }

    const normalized = {
      ...question,
      topic: String(question.topic || topic || "")
    };
    const candidate = [...currentQuestions, normalized];
    const exceedsCount = candidate.length > maxBatchQuestions;
    const exceedsBytes = bodyBytes(startOrder, candidate) > maxBodyChars;

    if (currentQuestions.length && (exceedsCount || exceedsBytes)) {
      batches.push(makeBatch(startOrder, currentQuestions));
      startOrder = index;
      currentQuestions = [normalized];
      if (bodyBytes(startOrder, currentQuestions) > maxBodyChars) {
        throw new RangeError(
          "Question " + (index + 1) + " is too large for a safe upload request."
        );
      }
      continue;
    }

    if (!currentQuestions.length && exceedsBytes) {
      throw new RangeError(
        "Question " + (index + 1) + " is too large for a safe upload request."
      );
    }
    currentQuestions = candidate;
  }

  if (currentQuestions.length) {
    batches.push(makeBatch(startOrder, currentQuestions));
  }

  return batches;
}
