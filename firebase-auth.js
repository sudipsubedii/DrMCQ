import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithPhoneNumber,
  RecaptchaVerifier, onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { getFirestore, doc, getDoc, collection, getDocs, query, where, setDoc, writeBatch, serverTimestamp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const $ = selector => document.querySelector(selector);
const dialog = $("#authDialog");
const message = $("#authMessage");
let auth = null, db = null, recaptcha = null, confirmation = null;

function msg(text, error = false) {
  message.textContent = text || "";
  message.classList.toggle("error", Boolean(error));
}
function explain(error) {
  const map = {
    "auth/popup-closed-by-user": "Google sign-in was cancelled. Try again when ready.",
    "auth/popup-blocked": "The browser blocked the Google sign-in window. Allow pop-ups for this site and try again.",
    "auth/unauthorized-domain": "This hostname is not authorized. Add the exact site hostname in Firebase Console → Authentication → Settings → Authorized domains.",
    "auth/invalid-phone-number": "That phone number format is not valid. Use a Nepal mobile number such as 98XXXXXXXX, or include +977.",
    "auth/missing-phone-number": "Enter your phone number first.",
    "auth/invalid-app-credential": "Firebase could not verify this browser's reCAPTCHA. Check that this exact hostname is authorized in Firebase Authentication, then check API-key restrictions and retry.",
    "auth/captcha-check-failed": "The reCAPTCHA check failed. Refresh the challenge and try again. If it repeats, check authorized domains and Google Cloud API-key restrictions.",
    "auth/too-many-requests": "Firebase temporarily limited verification attempts. Wait before requesting another SMS.",
    "auth/quota-exceeded": "The SMS quota has been reached. Check Firebase Authentication usage and billing.",
    "auth/operation-not-allowed": "Enable this provider in Firebase Console → Authentication → Sign-in method.",
    "auth/invalid-verification-code": "The SMS verification code is incorrect.",
    "auth/code-expired": "This verification code has expired. Request a new one.",
    "auth/network-request-failed": "A network request failed. Check your connection and try again.",
    "auth/invalid-credential": "Firebase rejected this sign-in credential. Retry, or check the provider configuration.",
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
  $("#accountContact").textContent = user.email || user.phoneNumber || "Signed in with a linked account";
  const providers = (user.providerData || []).map(item => item.providerId)
    .filter((value, index, values) => values.indexOf(value) === index)
    .map(value => ({"google.com": "Google", phone: "Phone number", password: "Email and password"}[value] || value));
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
    msg("Sign in with Google or verify your phone number to begin.");
    setAdminStatus("Sign in to check whether this account has administrator access.", "checking");
    return;
  }

  const name = (user.displayName || user.email?.split("@")[0] || user.phoneNumber || "Student").trim();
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

async function listPublishedBanks() {
  if (!db) return [];
  // Query only published docs so Firestore rules can safely authorize the result set.
  const snapshot = await getDocs(query(collection(db, "questionBanks"), where("published", "==", true)));
  return snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
}

async function loadBankQuestions(bankId) {
  if (!db || !bankId) throw new Error("Question bank connection is not ready.");
  const snapshot = await getDocs(collection(db, "questionBanks", bankId, "questions"));
  return snapshot.docs
    .map(item => ({ id: item.id, ...item.data() }))
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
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
    } else {
      setAdminStatus("No active admin record matches this signed-in UID. The upload button stays locked. In Firestore, check admins/" + user.uid + " and its role=admin, active=true fields.", "inactive");
    }
  } catch (error) {
    document.documentElement.dataset.drmcqAdmin = "false";
    button.classList.add("hidden");
    button.setAttribute("aria-hidden", "true");
    setAdminStatus("Could not verify administrator access. Check Firestore rules and network access, then retry.", "inactive");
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

function normalizePhoneNumber(raw) {
  let phone = String(raw || "").trim().replace(/[\s().-]/g, "");
  if (phone.startsWith("00")) phone = "+" + phone.slice(2);
  if (phone.startsWith("+")) return phone;
  if (phone.startsWith("977")) return "+" + phone;
  if (phone.startsWith("0")) phone = phone.slice(1);
  // DrMCQ is currently aimed at students in Nepal: accept a local mobile number too.
  if (/^(9[678]\d{8})$/.test(phone)) return "+977" + phone;
  return phone;
}
async function clearRecaptcha() {
  if (recaptcha) {
    try { recaptcha.clear(); } catch {}
    recaptcha = null;
  }
  const container = $("#recaptcha-container");
  if (container) container.replaceChildren();
}
async function resetRecaptchaAfterFailure() {
  if (!recaptcha) return;
  try {
    const widgetId = await recaptcha.render();
    if (window.grecaptcha && typeof window.grecaptcha.reset === "function") {
      window.grecaptcha.reset(widgetId);
    } else {
      await clearRecaptcha();
    }
  } catch {
    await clearRecaptcha();
  }
}
async function getRecaptcha() {
  if (recaptcha) {
    try { await recaptcha.render(); return recaptcha; }
    catch { await clearRecaptcha(); }
  }
  recaptcha = new RecaptchaVerifier(auth, "recaptcha-container", {
    size: "normal",
    callback: () => msg("Security check completed."),
    "expired-callback": () => msg("The security check expired. Complete it again.", true)
  });
  await recaptcha.render();
  return recaptcha;
}

$("#sendOtpBtn").addEventListener("click", async event => {
  const button = event.currentTarget;
  busy(button, true, "Preparing verification…");
  msg("");
  try {
    if (!auth) throw new Error("Firebase setup is incomplete. Check firebase-config.js.");
    const phone = normalizePhoneNumber($("#authPhone").value);
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
      throw new Error("Enter a valid Nepal mobile number, such as 98XXXXXXXX, or an international number beginning with +country code.");
    }
    $("#authPhone").value = phone;
    confirmation = await signInWithPhoneNumber(auth, phone, await getRecaptcha());
    $("#otpStage").classList.remove("hidden");
    msg("Verification code sent. Check your SMS.");
    $("#authOtp").focus();
  } catch (error) {
    const codeLabel = error?.code ? ` [${error.code}]` : "";
    msg(explain(error) + codeLabel, true);
    console.error("DrMCQ phone verification failed:", {
      code: error?.code || "unknown",
      message: error?.message || String(error),
      customData: error?.customData || null
    });
    if (["auth/invalid-app-credential", "auth/captcha-check-failed", "auth/invalid-argument"].includes(error?.code)) {
      await resetRecaptchaAfterFailure();
    }
  } finally {
    busy(button, false);
  }
});
$("#verifyOtpBtn").addEventListener("click", async event => {
  const button = event.currentTarget;
  const code = $("#authOtp").value.trim();
  if (!confirmation) return msg("Request an SMS code first.", true);
  if (!/^\d{4,8}$/.test(code)) return msg("Enter the numeric verification code from your SMS.", true);
  busy(button, true, "Verifying…");
  msg("");
  try {
    await confirmation.confirm(code);
    confirmation = null;
    $("#authOtp").value = "";
    $("#otpStage").classList.add("hidden");
    dialog.close();
    await clearRecaptcha();
  } catch (error) {
    msg(explain(error), true);
    if (["auth/invalid-verification-code", "auth/code-expired"].includes(error?.code)) {
      $("#authOtp").focus();
    }
  } finally {
    busy(button, false);
  }
});
$("#signOutBtn").addEventListener("click", async () => {
  try {
    await signOut(auth);
    confirmation = null;
    $("#otpStage").classList.add("hidden");
    await clearRecaptcha();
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
  window.drmcqFirestore = { listPublishedBanks, loadBankQuestions, publishQuestionBank };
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
