#!/usr/bin/env node
import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

const args = process.argv.slice(2);
const unknownArgs = args.filter((arg) => arg !== "--apply");
if (unknownArgs.length) {
  console.error("Usage: node scripts/migrate-answer-keys.js [--apply]");
  process.exit(2);
}

const applyChanges = args.includes("--apply");
const projectId = process.env.FIREBASE_PROJECT_ID || "drmcq-fe509";
if (applyChanges && (
  projectId !== "drmcq-fe509" ||
  process.env.CONFIRM_DRMCQ_PRODUCTION_MIGRATION !== "YES"
)) {
  console.error(
    "For production changes, set FIREBASE_PROJECT_ID=drmcq-fe509 and " +
    "CONFIRM_DRMCQ_PRODUCTION_MIGRATION=YES after verifying a completed Firestore export."
  );
  process.exit(2);
}

initializeApp({ credential: applicationDefault(), projectId });
const db = getFirestore();
const banks = await db.collection("questionBanks").get();
const plannedChanges = [];
let questionCount = 0;
let alreadyMigrated = 0;
let answerRecordsToCreate = 0;

function validPrivateKey(value, options) {
  return Number.isInteger(value) && value >= 0 &&
    Array.isArray(options) && value < options.length;
}

// Read-only preflight of every question and corresponding answer document.
// No writes occur until the whole database passes this validation.
for (const bank of banks.docs) {
  let cursor = null;
  const questions = bank.ref.collection("questions");
  while (true) {
    let query = questions.orderBy("__name__").limit(200);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    if (page.empty) break;

    const answerRefs = page.docs.map((question) =>
      bank.ref.collection("answers").doc(question.id)
    );
    const answerSnapshots = await db.getAll(...answerRefs);

    for (let index = 0; index < page.docs.length; index++) {
      const question = page.docs[index];
      const data = question.data();
      const answerSnapshot = answerSnapshots[index];
      const privateAnswer = answerSnapshot.exists ? answerSnapshot.data() : null;
      const hasPublicAnswerFields =
        Object.hasOwn(data, "correct_option") ||
        Object.hasOwn(data, "explanation");
      questionCount++;

      if (hasPublicAnswerFields) {
        if (!validPrivateKey(data.correct_option, data.options)) {
          throw new Error(
            "Invalid public correct_option at " + question.ref.path +
            "; preflight stopped before making any changes."
          );
        }

        const publicExplanation = String(data.explanation || "");
        if (privateAnswer) {
          if (!validPrivateKey(privateAnswer.correct_option, data.options)) {
            throw new Error(
              "Invalid private answer record at " + answerSnapshot.ref.path +
              "; preflight stopped before making any changes."
            );
          }
          if (privateAnswer.correct_option !== data.correct_option) {
            throw new Error(
              "Public/private answer-key conflict at " + question.ref.path +
              "; resolve it manually before migration."
            );
          }
          if (Object.hasOwn(data, "explanation") &&
              String(privateAnswer.explanation || "") !== publicExplanation) {
            throw new Error(
              "Public/private explanation conflict at " + question.ref.path +
              "; resolve it manually before migration."
            );
          }
        } else {
          answerRecordsToCreate++;
        }

        plannedChanges.push({
          questionRef: question.ref,
          answerRef: answerRefs[index],
          answerData: privateAnswer ? null : {
            correct_option: data.correct_option,
            explanation: publicExplanation
          }
        });
      } else {
        if (!privateAnswer) {
          throw new Error(
            "Missing both public answer fields and private answer record for " +
            question.ref.path + "; preflight stopped before making any changes."
          );
        }
        if (!validPrivateKey(privateAnswer.correct_option, data.options)) {
          throw new Error(
            "Invalid private answer record at " + answerSnapshot.ref.path +
            "; preflight stopped before making any changes."
          );
        }
        alreadyMigrated++;
      }
    }

    cursor = page.docs.at(-1);
    if (page.size < 200) break;
  }
}

console.log("Project: " + projectId);
console.log("Question banks checked: " + banks.size);
console.log("Questions checked: " + questionCount);
console.log("Questions already migrated: " + alreadyMigrated);
console.log("Private answer records to create: " + answerRecordsToCreate);
console.log("Questions requiring public answer-field removal: " + plannedChanges.length);

if (!applyChanges) {
  console.log("DRY RUN ONLY: no Firestore documents were changed.");
  console.log("After a completed backup and successful preflight, rerun with --apply.");
  process.exit(0);
}

for (let start = 0; start < plannedChanges.length; start += 200) {
  const chunk = plannedChanges.slice(start, start + 200);
  const batch = db.batch();
  for (const change of chunk) {
    if (change.answerData) batch.set(change.answerRef, change.answerData);
    batch.update(change.questionRef, {
      correct_option: FieldValue.delete(),
      explanation: FieldValue.delete()
    });
  }
  await batch.commit();
  console.log("Applied batch: " + Math.min(start + chunk.length, plannedChanges.length) +
    " of " + plannedChanges.length + " questions.");
}

for (const change of plannedChanges) {
  const [questionSnapshot, answerSnapshot] = await Promise.all([
    change.questionRef.get(),
    change.answerRef.get()
  ]);
  const question = questionSnapshot.data() || {};
  const answer = answerSnapshot.data() || {};
  if (Object.hasOwn(question, "correct_option") ||
      Object.hasOwn(question, "explanation") ||
      !validPrivateKey(answer.correct_option, question.options)) {
    throw new Error(
      "Post-migration verification failed for " + change.questionRef.path +
      ". Keep the maintenance window active and inspect the backup before retrying."
    );
  }
}

console.log(
  "Migration and post-write verification completed successfully for " +
  plannedChanges.length + " questions."
);
