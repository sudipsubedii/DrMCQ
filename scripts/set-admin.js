#!/usr/bin/env node
import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

const [uid, value = "true"] = process.argv.slice(2);
if (!uid || !["true", "false"].includes(value)) {
  console.error("Usage: node scripts/set-admin.js <firebase-uid> [true|false]");
  process.exit(1);
}
initializeApp({ credential: applicationDefault(), projectId: process.env.FIREBASE_PROJECT_ID || "drmcq-fe509" });
const auth = getAuth();
const user = await auth.getUser(uid);
const claims = { ...(user.customClaims || {}) };
if (value === "true") claims.admin = true;
else delete claims.admin;
await auth.setCustomUserClaims(uid, claims);
console.log("Set admin=" + value + " for UID " + uid + ". The user must refresh their ID token or sign in again.");
