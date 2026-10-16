#!/usr/bin/env node
import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

initializeApp({ credential: applicationDefault(), projectId: process.env.FIREBASE_PROJECT_ID || "drmcq-fe509" });
const db = getFirestore();
const banks = await db.collection("questionBanks").get();
let moved = 0, alreadyClean = 0;
for (const bank of banks.docs) {
  let cursor = null;
  const questions = bank.ref.collection("questions");
  while (true) {
    let query = questions.orderBy("__name__").limit(200);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    if (page.empty) break;
    const batch = db.batch();
    let writes = 0;
    for (const question of page.docs) {
      const data = question.data();
      const hasAnswer = Object.hasOwn(data, "correct_option") || Object.hasOwn(data, "explanation");
      if (!hasAnswer) { alreadyClean++; continue; }
      if (!Number.isInteger(data.correct_option) || data.correct_option < 0 ||
          !Array.isArray(data.options) || data.correct_option >= data.options.length) {
        throw new Error("Question " + question.ref.path + " has an invalid correct_option; migration stopped.");
      }
      batch.set(bank.ref.collection("answers").doc(question.id), {
        correct_option: data.correct_option, explanation: String(data.explanation || "")
      }, { merge: true });
      batch.update(question.ref, { correct_option: FieldValue.delete(), explanation: FieldValue.delete() });
      writes++;
    }
    if (writes) { await batch.commit(); moved += writes; }
    cursor = page.docs.at(-1);
    if (page.size < 200) break;
  }
}
console.log("Answer-key migration completed. Moved " + moved + " records; " + alreadyClean + " were already clean.");
