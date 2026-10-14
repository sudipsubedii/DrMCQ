import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithPhoneNumber, RecaptchaVerifier, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { getFirestore, doc, getDoc } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const $ = s => document.querySelector(s);
const dialog = $("#authDialog"), message = $("#authMessage");
let auth = null, db = null, recaptcha = null, confirmation = null;

function msg(text, error=false) {
  message.textContent = text || "";
  message.classList.toggle("error", error);
}
function explain(e) {
  const map = {
    "auth/popup-closed-by-user":"Google sign-in was cancelled.",
    "auth/popup-blocked":"The browser blocked the sign-in popup. Allow pop-ups and try again.",
    "auth/unauthorized-domain":"Add this website hostname under Firebase Authentication → Settings → Authorized domains.",
    "auth/invalid-phone-number":"Enter a valid international number, e.g. +97798XXXXXXXX.",
    "auth/too-many-requests":"Too many attempts. Wait before trying again.",
    "auth/quota-exceeded":"The SMS quota has been reached. Check your Firebase quota and billing settings.",
    "auth/operation-not-allowed":"This sign-in provider is not enabled in Firebase.",
    "auth/invalid-verification-code":"The SMS verification code is incorrect.",
    "auth/code-expired":"The code expired. Request a new SMS.",
    "auth/network-request-failed":"Network error. Check your connection."
  };
  return map[e?.code] || e?.message || "Authentication failed.";
}
function busy(button, value, label) {
  if (value) { button.dataset.label ||= button.textContent; button.disabled=true; button.textContent=label; }
  else { button.disabled=false; button.textContent=button.dataset.label || button.textContent; }
}
function showUser(user) {
  const greeting=$("#studyGreeting"), title=$("#studyGreetingTitle"), chip=$("#authUserChip"), open=$("#authOpenBtn");
  const closeButton=$("#authCloseBtn");
  if (!user) {
    greeting.classList.add("hidden");
    chip.classList.add("hidden");
    open.textContent="Sign in";
    $("#signedInActions").classList.add("hidden");
    $("#authDialogTitle").textContent="Welcome to DrMCQ";
    closeButton.hidden=true;
    if (!dialog.open) dialog.showModal();
    msg("Sign in with Google or verify your phone number to begin.");
    return;
  }
  const name=(user.displayName || user.email?.split("@")[0] || user.phoneNumber || "Student").trim();
  title.textContent=`HEY ${name.toLocaleUpperCase()}`;
  greeting.classList.remove("hidden");
  chip.textContent=name;
  chip.title=name;
  chip.classList.remove("hidden");
  open.textContent="Account";
  $("#signedInActions").classList.remove("hidden");
  $("#authDialogTitle").textContent=`Welcome, ${name}`;
  closeButton.hidden=false;
  if (dialog.open) dialog.close();
}
async function updateAdminVisibility(user) {
  const button = $("#adminBtn");
  // Fail closed: remain hidden until Firestore confirms the caller's admin record.
  button.classList.add("hidden");
  button.setAttribute("aria-hidden", "true");
  document.documentElement.dataset.drmcqAdmin = "false";

  if (!user || !db) return;

  try {
    const adminRef = doc(db, "admins", user.uid);
    const adminSnap = await getDoc(adminRef);
    const record = adminSnap.exists() ? adminSnap.data() : null;
    const allowed = record?.role === "admin" && record?.active === true;

    document.documentElement.dataset.drmcqAdmin = allowed ? "true" : "false";
    button.classList.toggle("hidden", !allowed);
    button.setAttribute("aria-hidden", allowed ? "false" : "true");
    button.title = allowed ? "Upload question bank (admin)" : "Admin access is not enabled for this account";
    if (!allowed) console.info("DrMCQ: Admin Upload remains hidden; no active admin record for this account.");
  } catch (error) {
    // No privilege is granted when the admin check fails.
    document.documentElement.dataset.drmcqAdmin = "false";
    button.classList.add("hidden");
    console.error("DrMCQ admin verification failed; upload button remains hidden.", error);
  }
}

$("#authOpenBtn").addEventListener("click", () => {
  if (!dialog.open) dialog.showModal();
  if (auth?.currentUser) msg(`Signed in as ${auth.currentUser.displayName || auth.currentUser.email || auth.currentUser.phoneNumber || "your account"}.`);
  else msg("");
});
$("#authCloseBtn").addEventListener("click", () => {
  if (auth?.currentUser) dialog.close();
  else msg("Please sign in to begin using DrMCQ.", true);
});
dialog.addEventListener("cancel", e => {
  if (!auth?.currentUser) {
    e.preventDefault();
    msg("Sign in is required to begin using DrMCQ.", true);
  }
});
dialog.addEventListener("click", e => {
  if (e.target===dialog) {
    if (auth?.currentUser) dialog.close();
    else msg("Please sign in to begin using DrMCQ.", true);
  }
});

$("#googleSignInBtn").addEventListener("click", async e => {
  const b=e.currentTarget; busy(b,true,"Connecting to Google…"); msg("");
  try {
    if (!auth) throw new Error("Firebase setup is incomplete. Edit firebase-config.js first.");
    const provider=new GoogleAuthProvider(); provider.setCustomParameters({prompt:"select_account"});
    await signInWithPopup(auth,provider); dialog.close();
  } catch(err) { msg(explain(err),true); } finally { busy(b,false); }
});
async function getRecaptcha() {
  if (recaptcha) { try { await recaptcha.render(); return recaptcha; } catch { try {recaptcha.clear();} catch{} recaptcha=null; } }
  recaptcha=new RecaptchaVerifier(auth,"recaptcha-container",{
    size:"normal",
    callback:()=>msg("Security check completed."),
    "expired-callback":()=>msg("Security check expired. Complete it again.",true)
  });
  await recaptcha.render(); return recaptcha;
}
$("#sendOtpBtn").addEventListener("click", async e => {
  const b=e.currentTarget; busy(b,true,"Preparing verification…"); msg("");
  try {
    if (!auth) throw new Error("Firebase setup is incomplete. Edit firebase-config.js first.");
    const phone=$("#authPhone").value.trim().replace(/[\s()-]/g,"");
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new Error("Enter an international number, e.g. +97798XXXXXXXX.");
    confirmation=await signInWithPhoneNumber(auth,phone,await getRecaptcha());
    $("#otpStage").classList.remove("hidden"); msg("Verification code sent. Check your SMS.");
    $("#authOtp").focus();
  } catch(err) {
    msg(explain(err),true);
    if (["auth/invalid-app-credential","auth/captcha-check-failed"].includes(err?.code)) { try{recaptcha?.clear();}catch{} recaptcha=null; }
  } finally { busy(b,false); }
});
$("#verifyOtpBtn").addEventListener("click", async e => {
  const b=e.currentTarget, code=$("#authOtp").value.trim();
  if (!confirmation) return msg("Request an SMS code first.",true);
  if (!code) return msg("Enter the SMS code.",true);
  busy(b,true,"Verifying…"); msg("");
  try { await confirmation.confirm(code); confirmation=null; $("#authOtp").value=""; $("#otpStage").classList.add("hidden"); dialog.close(); }
  catch(err) { msg(explain(err),true); }
  finally { busy(b,false); }
});
$("#signOutBtn").addEventListener("click", async () => {
  try {
    await signOut(auth);
    confirmation=null;
    $("#otpStage").classList.add("hidden");
    msg("You have signed out. Sign in again to continue.");
  } catch(err) { msg(explain(err),true); }
});
try {
  if (!firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith("PASTE_") || !firebaseConfig.messagingSenderId || firebaseConfig.messagingSenderId.startsWith("PASTE_") || !firebaseConfig.appId || firebaseConfig.appId.startsWith("PASTE_")) throw new Error("Firebase config is incomplete. Paste the values from Firebase Console into firebase-config.js.");
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
  onAuthStateChanged(auth, async user => {
    showUser(user);
    await updateAdminVisibility(user);
  }, err => {
    document.documentElement.dataset.drmcqAdmin = "false";
    $("#adminBtn").classList.add("hidden");
    msg(explain(err), true);
  });
} catch(err) {
  console.error("DrMCQ Firebase:",err);
  $("#authOpenBtn").title="Firebase setup required";
  $("#authOpenBtn").addEventListener("click",()=>msg(err.message,true));
}
