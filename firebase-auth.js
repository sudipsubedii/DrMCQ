import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, sendPasswordResetEmail
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { getFirestore, doc, getDoc, collection, getDocs, query, where, setDoc, updateDoc, deleteDoc, addDoc, orderBy, documentId, limit, writeBatch, serverTimestamp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const $ = selector => document.querySelector(selector);
const dialog = $("#authDialog");
const message = $("#authMessage");
let auth = null, db = null, authMode = "signin";

function msg(text, error = false) {
  message.textContent = text || "";
  message.classList.toggle("error", Boolean(error));
}
function explain(error) {
  const map = {
    "auth/popup-closed-by-user": "Google sign-in was cancelled. Try again when ready.",
    "auth/popup-blocked": "The browser blocked the Google sign-in window. Allow pop-ups for this site and try again.",
    "auth/unauthorized-domain": "This hostname is not authorized. Add it in Firebase Console → Authentication → Settings → Authorized domains.",
    "auth/operation-not-allowed": "Enable Google and Email/Password providers in Firebase Console → Authentication → Sign-in method.",
    "auth/invalid-email": "Enter a valid email address.",
    "auth/weak-password": "Choose a stronger password with at least 8 characters.",
    "auth/email-already-in-use": "An account already exists with this email. Sign in instead, or reset the password.",
    "auth/user-not-found": "No account was found for that email. Check the address or create an account.",
    "auth/wrong-password": "That email/password combination was not accepted. Check your password or reset it.",
    "auth/invalid-credential": "That email/password combination was not accepted. Check your details or reset your password.",
    "auth/too-many-requests": "Firebase temporarily limited sign-in attempts. Wait before trying again.",
    "auth/network-request-failed": "A network request failed. Check your connection and try again.",
    "permission-denied": "Your account is signed in, but Firestore denied this request. Check the published Firestore rules and the signed-in UID."
  };
  return map[error?.code] || error?.message || "Authentication failed. Please try again.";
}
function busy(button, isBusy, label) {
  if (!button) return;
  if (isBusy) {
    button.dataset.savedMarkup ||= button.innerHTML;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = label;
  } else {
    button.disabled = false;
    button.removeAttribute("aria-busy");
    if (button.dataset.savedMarkup) {
      button.innerHTML = button.dataset.savedMarkup;
      delete button.dataset.savedMarkup;
    }
  }
}
function setAuthButtonLabel(text) {
  const label = $("#authOpenLabel");
  if (label) label.textContent = text;
  else $("#authOpenBtn").textContent = text;
}
function setAdminStatus(text, state = "checking") {
  const status = $("#accountAdminStatus");
  if (!status) return;
  status.textContent = text;
  status.dataset.state = state;
}
function showAccountDetails(user) {
  const panel = $("#signedInActions");
  const signInPanel = $("#authSignInPanel");
  panel.classList.remove("hidden");
  signInPanel.classList.add("hidden");
  $("#accountDisplayName").textContent = user.displayName || "DrMCQ student";
  $("#accountContact").textContent = user.email || "Signed in with a linked account";
  const providers = (user.providerData || []).map(item => item.providerId)
    .filter((value, index, values) => values.indexOf(value) === index)
    .map(value => ({"google.com": "Google", password: "Email and password"}[value] || value));
  $("#accountProvider").textContent = providers.length ? providers.join(" · ") : "Firebase account";
  $("#accountUid").textContent = user.uid || "";
}
function showUser(user) {
  const greeting = $("#studyGreeting");
  const title = $("#studyGreetingTitle");
  const chip = $("#authUserChip");
  const open = $("#authOpenBtn");
  const closeButton = $("#authCloseBtn");

  if (!user) {
    greeting.classList.add("hidden");
    chip.classList.add("hidden");
    setAuthButtonLabel("Sign in");
    $("#signedInActions").classList.add("hidden");
    $("#authSignInPanel").classList.remove("hidden");
    $("#authDialogTitle").textContent = "Welcome to DrMCQ";
    $("#authDialogSubtitle").textContent = "Sign in to continue your study journey.";
    closeButton.hidden = true;
    if (!dialog.open) dialog.showModal();
    setAuthMode("signin");
    msg("Sign in with Google or email and password to begin.");
    setAdminStatus("Sign in to check whether this account has administrator access.", "checking");
    return;
  }

  const name = (user.displayName || user.email?.split("@")[0] || "Student").trim();
  title.textContent = `HEY ${name.toLocaleUpperCase()}`;
  greeting.classList.remove("hidden");
  chip.textContent = name;
  chip.title = name;
  chip.classList.remove("hidden");
  setAuthButtonLabel("Account");
  showAccountDetails(user);
  $("#authDialogTitle").textContent = "Your account";
  $("#authDialogSubtitle").textContent = "Review your sign-in details and account access.";
  closeButton.hidden = false;
  if (dialog.open) dialog.close();
}

async function verifyAdminForWrite() {
  if (!auth?.currentUser || !db) throw new Error("Sign in with the administrator account before publishing questions.");
  const user = auth.currentUser;
  const snapshot = await getDoc(doc(db, "admins", user.uid));
  const record = snapshot.exists() ? snapshot.data() : null;
  if (record?.role !== "admin" || record?.active !== true) {
    throw new Error("This signed-in account is not an active DrMCQ administrator. Check the document admins/" + user.uid + " in Firestore.");
  }
  return user;
}

async function assertActiveAdmin() {
  return verifyAdminForWrite();
}
async function listQuestionBanksForAdmin() {
  await assertActiveAdmin();
  const snapshot = await getDocs(collection(db, "questionBanks"));
  return snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
}
async function setQuestionBankPublished(bankId, published) {
  await assertActiveAdmin();
  if (!bankId) throw new Error("Question bank ID is required.");
  await updateDoc(doc(db, "questionBanks", bankId), { published: Boolean(published), updatedAt: serverTimestamp() });
  return { id: bankId, published: Boolean(published) };
}
async function deleteQuestionBank(bankId) {
  await assertActiveAdmin();
  if (!bankId) throw new Error("Question bank ID is required.");
  const bankRef = doc(db, "questionBanks", bankId);
  const bankSnapshot = await getDoc(bankRef);
  if (!bankSnapshot.exists()) throw new Error("This question bank no longer exists.");
  // Unpublish first; page through children in bounded batches to avoid loading
  // a very large bank into browser memory. The parent is removed only afterward.
  await updateDoc(bankRef, { published: false, updatedAt: serverTimestamp() });
  let deletedQuestions = 0;
  const questionsRef = collection(db, "questionBanks", bankId, "questions");
  while (true) {
    const page = await getDocs(query(questionsRef, orderBy(documentId()), limit(400)));
    if (page.empty) break;
    const batch = writeBatch(db);
    page.docs.forEach(row => batch.delete(row.ref));
    await batch.commit();
    deletedQuestions += page.size;
  }
  await deleteDoc(bankRef);
  return { id: bankId, deletedQuestions };
}

async function listPublishedBanks() {
  if (!db) return [];
  // Query only published docs so Firestore rules can safely authorize the result set.
  const snapshot = await getDocs(query(collection(db, "questionBanks"), where("published", "==", true)));
  return snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
}

async function loadBankQuestions(bankId) {
  if (!db || !bankId) throw new Error("Question bank connection is not ready.");
  const snapshot = await getDocs(collection(db, "questionBanks", bankId, "questions"));
  return snapshot.docs.map(item => ({ id: item.id, bankId, ...item.data() }))
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
}
async function loadBankQuestionById(bankId, questionId) {
  if (!db || !bankId || !questionId) throw new Error("Saved question reference is incomplete.");
  const snapshot = await getDoc(doc(db, "questionBanks", bankId, "questions", questionId));
  if (!snapshot.exists()) throw new Error("A question from this old exam is no longer available in its original bank.");
  return { id: snapshot.id, bankId, ...snapshot.data() };
}
async function saveExamResult(result) {
  const user = auth?.currentUser;
  if (!user || !db) throw new Error("Sign in to save exam progress.");
  if (!result || !Number.isInteger(result.totalQuestions) || result.totalQuestions < 1) throw new Error("Exam result data is invalid.");
  const answers = Array.isArray(result.answers) ? result.answers.slice(0, 200).map(item => ({
    bankId: typeof item.bankId === "string" ? item.bankId.slice(0, 160) : "",
    questionId: typeof item.questionId === "string" ? item.questionId.slice(0, 160) : "",
    selectedOption: Number.isInteger(item.selectedOption) ? item.selectedOption : null,
    correct: typeof item.correct === "boolean" ? item.correct : null
  })) : [];
  const record = {
    uid: user.uid,
    program: String(result.program || "").slice(0, 10),
    year: Number(result.year) || 0,
    subject: String(result.subject || "").slice(0, 120),
    totalQuestions: result.totalQuestions,
    answeredCount: Number(result.answeredCount) || 0,
    correctCount: Number(result.correctCount) || 0,
    incorrectCount: Number(result.incorrectCount) || 0,
    unansweredCount: Number(result.unansweredCount) || 0,
    percent: Number(result.percent) || 0,
    endReason: String(result.endReason || "submitted").slice(0, 30),
    durationSeconds: Math.max(0, Number(result.durationSeconds) || 0),
    reviewAvailable: result.reviewAvailable === true && answers.every(item => item.bankId && item.questionId),
    answers,
    createdAt: serverTimestamp()
  };
  const saved = await addDoc(collection(db, "users", user.uid, "examResults"), record);
  return { id: saved.id, ...record };
}
async function listMyExamResults() {
  const user = auth?.currentUser;
  if (!user || !db) throw new Error("Sign in to see study progress.");
  const snapshot = await getDocs(query(collection(db, "users", user.uid, "examResults"), orderBy("createdAt", "desc"), limit(20)));
  return snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
}
async function deleteMyExamResult(resultId) {
  const user = auth?.currentUser;
  if (!user || !db) throw new Error("Sign in to manage study progress.");
  await deleteDoc(doc(db, "users", user.uid, "examResults", resultId));
  return true;
}

async function publishQuestionBank({ program, year, subject, topic, filename, questions }) {
  const user = await verifyAdminForWrite();
  if (!Array.isArray(questions) || questions.length < 1) throw new Error("The JSON file contains no questions to publish.");

  const bankRef = doc(collection(db, "questionBanks"));
  const bankId = bankRef.id;
  const baseRecord = {
    program: String(program),
    year: Number(year),
    subject: String(subject),
    topic: String(topic),
    filename: String(filename || "question-bank.json"),
    questionCount: questions.length,
    published: false,
    createdBy: user.uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };

  // Keep the bank hidden until every batch succeeds, so students never read a partial import.
  await setDoc(bankRef, baseRecord);
  const batchSize = 400;
  for (let start = 0; start < questions.length; start += batchSize) {
    const batch = writeBatch(db);
    const chunk = questions.slice(start, start + batchSize);
    chunk.forEach((question, offset) => {
      const order = start + offset;
      const questionRef = doc(collection(db, "questionBanks", bankId, "questions"));
      const row = {
        question: String(question.question || ""),
        options: Array.isArray(question.options) ? question.options.map(String) : [],
        correct_option: Number(question.correct_option),
        explanation: String(question.explanation || ""),
        difficulty: String(question.difficulty || "Standard"),
        topic: String(question.topic || topic),
        order
      };
      if (question.source) row.source = String(question.source);
      batch.set(questionRef, row);
    });
    await batch.commit();
  }

  await setDoc(bankRef, { published: true, updatedAt: serverTimestamp() }, { merge: true });
  return {
    id: bankId,
    ...baseRecord,
    createdAt: null,
    updatedAt: null,
    published: true
  };
}

async function updateAdminVisibility(user) {
  const button = $("#adminBtn");
  button.classList.add("hidden");
  button.setAttribute("aria-hidden", "true");
  document.documentElement.dataset.drmcqAdmin = "false";

  if (!user || !db) {
    setAdminStatus("Sign in to check administrator access.", "checking");
    window.dispatchEvent(new CustomEvent("drmcq-admin-status-changed", { detail: { isAdmin: false } }));
    return;
  }

  setAdminStatus("Checking administrator access for this account…", "checking");
  try {
    const snapshot = await getDoc(doc(db, "admins", user.uid));
    const record = snapshot.exists() ? snapshot.data() : null;
    const allowed = record?.role === "admin" && record?.active === true;

    document.documentElement.dataset.drmcqAdmin = allowed ? "true" : "false";
    button.classList.toggle("hidden", !allowed);
    button.setAttribute("aria-hidden", allowed ? "false" : "true");
    button.title = allowed ? "Upload question bank (admin)" : "Admin access is not enabled for this account";

    if (allowed) {
      setAdminStatus("Administrator access is active for this account.", "active");
      window.dispatchEvent(new CustomEvent("drmcq-admin-status-changed", { detail: { isAdmin: true } }));
    } else {
      setAdminStatus("No active admin record matches this signed-in UID. The upload button stays locked. In Firestore, check admins/" + user.uid + " and its role=admin, active=true fields.", "inactive");
      window.dispatchEvent(new CustomEvent("drmcq-admin-status-changed", { detail: { isAdmin: false } }));
    }
  } catch (error) {
    document.documentElement.dataset.drmcqAdmin = "false";
    button.classList.add("hidden");
    button.setAttribute("aria-hidden", "true");
    setAdminStatus("Could not verify administrator access. Check Firestore rules and network access, then retry.", "inactive");
    window.dispatchEvent(new CustomEvent("drmcq-admin-status-changed", { detail: { isAdmin: false } }));
    // Avoid a noisy stack trace for an account-state check; the dialog presents the actionable status.
  }
}

$("#authOpenBtn").addEventListener("click", () => {
  if (!dialog.open) dialog.showModal();
  if (auth?.currentUser) {
    showAccountDetails(auth.currentUser);
    msg("");
    updateAdminVisibility(auth.currentUser);
  } else {
    $("#authSignInPanel").classList.remove("hidden");
    $("#signedInActions").classList.add("hidden");
    msg("");
  }
});
$("#authCloseBtn").addEventListener("click", () => {
  if (auth?.currentUser) dialog.close();
  else msg("Please sign in to begin using DrMCQ.", true);
});
dialog.addEventListener("cancel", event => {
  if (!auth?.currentUser) {
    event.preventDefault();
    msg("Sign-in is required to begin using DrMCQ.", true);
  }
});
dialog.addEventListener("click", event => {
  if (event.target === dialog) {
    if (auth?.currentUser) dialog.close();
    else msg("Please sign in to begin using DrMCQ.", true);
  }
});

$("#googleSignInBtn").addEventListener("click", async event => {
  const button = event.currentTarget;
  busy(button, true, "Connecting to Google…");
  msg("");
  try {
    if (!auth) throw new Error("Firebase setup is incomplete. Check firebase-config.js.");
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    await signInWithPopup(auth, provider);
    dialog.close();
  } catch (error) {
    msg(explain(error), true);
  } finally {
    busy(button, false);
  }
});


function setAuthMode(mode) {
  authMode = mode === "signup" ? "signup" : "signin";
  $("#emailAuthBtn").textContent = authMode === "signup" ? "Create account" : "Sign in with email";
  $("#authModeToggleBtn").textContent = authMode === "signup" ? "Already have an account? Sign in" : "Create an account";
  $("#forgotPasswordBtn").classList.toggle("hidden", authMode === "signup");
  $("#authPassword").autocomplete = authMode === "signup" ? "new-password" : "current-password";
  $("#authDialogTitle").textContent = authMode === "signup" ? "Create your DrMCQ account" : (auth?.currentUser ? "Your account" : "Welcome to DrMCQ");
  $("#authDialogSubtitle").textContent = authMode === "signup" ? "Create an account to save your study progress." : "Sign in to continue your study journey.";
}
$("#authModeToggleBtn").addEventListener("click", () => { setAuthMode(authMode === "signup" ? "signin" : "signup"); msg(""); });
$("#emailAuthBtn").addEventListener("click", async event => {
  const button = event.currentTarget, email = $("#authEmail").value.trim(), password = $("#authPassword").value;
  if (!email) { $("#authEmail").focus(); return msg("Enter your email address first.", true); }
  if (!password || password.length < 8) { $("#authPassword").focus(); return msg("Enter a password with at least 8 characters.", true); }
  busy(button, true, authMode === "signup" ? "Creating account…" : "Signing in…");
  msg("");
  try {
    if (!auth) throw new Error("Firebase setup is incomplete. Check firebase-config.js.");
    if (authMode === "signup") await createUserWithEmailAndPassword(auth, email, password);
    else await signInWithEmailAndPassword(auth, email, password);
    $("#authPassword").value = "";
    dialog.close();
  } catch (error) {
    msg(explain(error), true);
  } finally {
    busy(button, false);
  }
});
$("#forgotPasswordBtn").addEventListener("click", async () => {
  const email = $("#authEmail").value.trim();
  if (!email) { $("#authEmail").focus(); return msg("Enter your email address, then choose Forgot password.", true); }
  try {
    if (!auth) throw new Error("Firebase setup is incomplete. Check firebase-config.js.");
    await sendPasswordResetEmail(auth, email);
    msg("If an account uses that address, a password-reset email has been sent. Check your inbox and spam folder.");
  } catch (error) { msg(explain(error), true); }
});
$("#signOutBtn").addEventListener("click", async () => {
  try {
    await signOut(auth);
    $("#authPassword").value = "";
    setAuthMode("signin");
    msg("You have signed out.");
  } catch (error) {
    msg(explain(error), true);
  }
});
$("#copyUidBtn").addEventListener("click", async event => {
  const button = event.currentTarget;
  const uid = $("#accountUid").textContent.trim();
  if (!uid) return;
  try {
    await navigator.clipboard.writeText(uid);
    button.textContent = "Copied";
    setTimeout(() => { button.textContent = "Copy UID"; }, 1500);
  } catch {
    msg("Select and copy the UID shown above.", true);
  }
});

try {
  if (!firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith("PASTE_") ||
      !firebaseConfig.messagingSenderId || firebaseConfig.messagingSenderId.startsWith("PASTE_") ||
      !firebaseConfig.appId || firebaseConfig.appId.startsWith("PASTE_")) {
    throw new Error("Firebase config is incomplete. Paste the values from Firebase Console into firebase-config.js.");
  }
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
  window.drmcqFirestore = { listPublishedBanks, listQuestionBanksForAdmin, loadBankQuestions, loadBankQuestionById, publishQuestionBank, setQuestionBankPublished, deleteQuestionBank };
  window.drmcqProgress = { saveExamResult, listMyExamResults, deleteMyExamResult };
  window.drmcqAuth = { getCurrentUser: () => auth?.currentUser || null, getIdToken: async () => { if (!auth?.currentUser) throw new Error("Sign in first."); return auth.currentUser.getIdToken(); } };
  window.dispatchEvent(new Event("drmcq-firestore-ready"));
  onAuthStateChanged(auth, async user => {
    showUser(user);
    await updateAdminVisibility(user);
  }, error => {
    document.documentElement.dataset.drmcqAdmin = "false";
    $("#adminBtn").classList.add("hidden");
    setAdminStatus("Could not load the account session. Refresh and try again.", "inactive");
    msg(explain(error), true);
  });
} catch (error) {
  $("#authOpenBtn").title = "Firebase setup required";
  $("#authOpenBtn").addEventListener("click", () => msg(explain(error), true));
}
