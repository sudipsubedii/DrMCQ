export function scoreVerifiedExam(answers, questions) {
  if (!Array.isArray(answers) || !Array.isArray(questions) || answers.length === 0 || answers.length !== questions.length) {
    throw new TypeError("A complete set of source questions is required to verify this score.");
  }
  let answeredCount = 0;
  let correctCount = 0;
  const verifiedAnswers = answers.map((answer, index) => {
    const question = questions[index];
    const selectedOption = answer.selectedOption;
    const optionCount = Number(question?.optionCount);
    const correctOption = Number(question?.correctOption);
    if (!Number.isInteger(optionCount) || optionCount < 2 || optionCount > 10 ||
        !Number.isInteger(correctOption) || correctOption < 0 || correctOption >= optionCount ||
        !(selectedOption === null || (Number.isInteger(selectedOption) && selectedOption >= 0 && selectedOption < optionCount))) {
      throw new TypeError("An exam answer does not match its stored question.");
    }
    const correct = selectedOption !== null && selectedOption === correctOption;
    if (selectedOption !== null) answeredCount++;
    if (correct) correctCount++;
    return { ...answer, correct };
  });
  const totalQuestions = answers.length;
  return {
    answers: verifiedAnswers,
    totalQuestions,
    answeredCount,
    correctCount,
    incorrectCount: answeredCount - correctCount,
    unansweredCount: totalQuestions - answeredCount,
    percent: Math.round(correctCount / totalQuestions * 100),
    scoreVerified: true
  };
}
