# DrMCQ — Firebase Authentication Starter for Cloudflare Pages

This package uses the uploaded DrMCQ HTML as its baseline and adds Google sign-in, phone/SMS OTP sign-in, and the personalized greeting `HEY [FIRST NAME]` / `How's your study going?`. It is intended to be deployed on Cloudflare Pages at `https://drmcq.pages.dev`.

## Files
- `index.html` — the updated DrMCQ page, preserving its existing design, quiz browsing, search, dark mode, question upload UI, and Exam Mode.
- `firebase-auth.js` — Google and phone OTP client authentication. An unauthenticated visitor is shown the sign-in dialog immediately and cannot dismiss it before signing in.
- `firebase-config.js` — populated with the Firebase Web configuration provided for project `drmcq-fe509`.
- `manifest.webmanifest` — initial Progressive Web App metadata.

## 1. Firebase prerequisites
1. Open https://console.firebase.google.com/ and select `drmcq-fe509`.
2. Authentication → Sign-in method: ensure **Google** and **Phone** show Enabled.
3. Authentication → Settings → **Authorized domains**: add `drmcq.pages.dev`. Add any custom domain you later attach to Cloudflare Pages. For local development, add `localhost` if it is not already present.
4. Authentication → Settings → **SMS region policy**: allow Nepal (+977) if Nepal-based users need OTP.
5. New Firebase projects may have a small daily SMS quota. Check the quota before testing repeatedly with real numbers. Firebase's phone flow uses reCAPTCHA on web.

The Firebase Web SDK config is a client-side config, not a password. Never add service-account JSON files, private keys, or Firebase Admin credentials to this package or repository.

## 2. Deploy on Cloudflare Pages (GitHub-backed)
1. Commit these files to the root of your GitHub repository: `index.html`, `firebase-auth.js`, `firebase-config.js`, and `manifest.webmanifest`. You may also commit this README.
2. Open https://dash.cloudflare.com/ and go to **Workers & Pages**.
3. Choose **Create application** → **Pages** → **Connect to Git** (the labels may vary slightly).
4. Select the DrMCQ GitHub repository and its production branch.
5. For this plain static site, use no build command and set the build output directory to `.` (repository root). Do not set a framework preset that expects a build step.
6. Deploy and confirm that `https://drmcq.pages.dev` serves `index.html` over HTTPS.
7. In Firebase Authentication → Settings → Authorized domains, add `drmcq.pages.dev` exactly (hostname only, without `https://` or a path).

If `drmcq.pages.dev` is already configured in Cloudflare Pages for the existing project, deploy the new files into that existing Pages project rather than creating a duplicate project/domain.

## 3. Test authentication
1. Open `https://drmcq.pages.dev` after deployment.
2. Click **Sign in** → **Continue with Google**. Complete Google sign-in; the home page should display `HEY [FIRST NAME]` and `How's your study going?`.
3. Sign out from Account and verify the greeting disappears.
4. Test Phone OTP with a complete international number such as `+97798XXXXXXXX`; complete the reCAPTCHA and enter the SMS code.
5. If phone verification fails, inspect the Firebase error shown in the modal and the SMS quota/region configuration in Firebase Console.

For local testing, run `python -m http.server 8000` in this directory and open `http://localhost:8000`. Do not open the file directly as `file://`; JavaScript modules and Firebase flows require a web server.

## 4. Not included yet: secure session/device enforcement
This starter implements client-side authentication UI only. It does **not** enforce a maximum of two registered devices, one active session across browsers/apps, backend session revocation, protected admin upload operations, or secure Firestore data access. Those features require Cloud Functions or another trusted backend, transactional device/session records, and Firestore Security Rules. Do not consider device limits active until that backend is deployed and tested. The current sign-in screen gates the UI, but UI gating alone is not data security.

## 5. Android and iOS readiness
The manifest is a first step, not a complete PWA release: proper icons and PWA/browser testing still remain. The same HTTPS site can be installed from Safari as a web app on iPhone/iPad. Android can later use a WebView, Trusted Web Activity, or hybrid wrapper. Native app sign-in may need a platform-specific OAuth flow; a Google popup inside every WebView is not guaranteed to work.

## 6. Test existing features
Also verify question browsing, search, dark mode, upload UI, and Exam Mode after deployment. This package has not been deployed to your Cloudflare project and cannot verify real Google/SMS flows until the project is deployed and its domain is authorized.


## Admin button visibility (current stage)

The Admin Upload button starts hidden. After Firebase Authentication confirms a user, the page reads only that user's document at `admins/{Firebase UID}`. It displays the button only when `role` is the string `admin` and `active` is boolean `true`. If Firestore cannot be reached or the record is missing, the button stays hidden.

The Firestore rules must allow a signed-in user to read their own admin record and must deny client writes to the `admins` collection. The rules published during setup do this.

**Important:** this currently gates the interface, not the upload data itself. The existing import/edit/remove flow uses browser `localStorage`, so it is not shared between devices and should not be treated as a secure publishing system. The next step is to connect question imports to Firestore and rely on the published Firestore rules for server-side enforcement.
