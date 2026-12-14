export function questionDocumentId(order) {
  if (!Number.isSafeInteger(order) || order < 0 || order >= 100000) {
    throw new RangeError("Question order must be an integer from 0 to 99,999.");
  }
  return "question-" + String(order).padStart(6, "0");
}
