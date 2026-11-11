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

  const batches = [];
  let startOrder = 0;
  let currentQuestions = [];
  let currentQuestionsChars = 0;
  let bodyPrefixChars = 0;

  const getPrefixChars = order => {
    const emptyBody = {
      action: "upload-questions",
      bankId,
      startOrder: order,
      questions: []
    };
    return JSON.stringify(emptyBody).length - 2;
  };

  for (let index = 0; index < questions.length; index += 1) {
    const question = questions[index];
    if (!question || typeof question !== "object" || Array.isArray(question)) {
      throw new TypeError("Question " + (index + 1) + " must be an object.");
    }

    const normalized = {
      ...question,
      topic: String(question.topic || topic || "")
    };
    const serializedQuestion = JSON.stringify(normalized);
    const separatorChars = currentQuestions.length ? 1 : 0;
    const candidateChars = bodyPrefixChars + currentQuestionsChars +
      separatorChars + serializedQuestion.length + 2;

    if (currentQuestions.length &&
        (currentQuestions.length >= maxBatchQuestions || candidateChars > maxBodyChars)) {
      batches.push({
        action: "upload-questions",
        bankId,
        startOrder,
        questions: currentQuestions
      });
      startOrder = index;
      currentQuestions = [];
      currentQuestionsChars = 0;
      bodyPrefixChars = getPrefixChars(startOrder);
    } else if (!currentQuestions.length) {
      bodyPrefixChars = getPrefixChars(startOrder);
    }

    const singleOrCurrentChars = bodyPrefixChars + currentQuestionsChars +
      (currentQuestions.length ? 1 : 0) + serializedQuestion.length + 2;
    if (singleOrCurrentChars > maxBodyChars) {
      throw new RangeError(
        "Question " + (index + 1) + " is too large for a safe upload request."
      );
    }

    currentQuestions.push(normalized);
    currentQuestionsChars += (currentQuestions.length > 1 ? 1 : 0) + serializedQuestion.length;
  }

  if (currentQuestions.length) {
    batches.push({
      action: "upload-questions",
      bankId,
      startOrder,
      questions: currentQuestions
    });
  }

  return batches;
}
