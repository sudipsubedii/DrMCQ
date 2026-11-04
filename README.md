# DrMCQ deployment notes

## Current deployment status

The two-device registry and server-protected question/progress APIs have been merged to `main`. Cloudflare Pages is configured to deploy `main` automatically. Do not publish the restrictive Firestore rules until the updated production Pages deployment is confirmed healthy, because those rules apply to the entire Firebase project.

## Firebase Authentication

In Firebase Console → Authentication → Sign-in method, keep Google enabled and enable **Email/Password**. Phone sign-in is no longer shown in DrMCQ. Existing Google accounts and their UIDs are preserved. A user who previously signed in with Google does not automatically gain an email/password credential; account linking is a separate flow.

## Cloudflare Pages Function: Ask ChatGPT

The endpoint is `functions/api/ask-explanation.js`; the browser calls `/api/ask-explanation`. The OpenAI secret must never be included in `index.html`, `firebase-auth.js`, or any GitHub file.

In Cloudflare Dashboard → Workers & Pages → your DrMCQ Pages project → Settings → Variables and Secrets, add:

- **Secret** `OPENAI_API_KEY`: the replacement OpenAI API key, stored server-side.
- **Variable** `FIREBASE_API_KEY`: the Firebase Web API key for the same Firebase project used by that Pages environment. This is a public client configuration value and is also used to verify ID tokens through Firebase's account lookup endpoint. Do not put an OpenAI key here.
- **Variable** `FIREBASE_PROJECT_ID`: the Firebase project ID used by that Pages environment.
- **Variable** `FIREBASE_WEB_CONFIG_JSON`: JSON containing that project's public Firebase Web config (`apiKey`, `authDomain`, `projectId`, `messagingSenderId`, `appId`, and optionally `storageBucket`/`measurementId`). This is served by `/api/firebase-config` and can differ between Preview and Production; do not put service-account keys in it.

Create a Workers KV namespace for daily AI usage and bind it in Cloudflare Pages:

1. Open Workers & Pages → KV and create a namespace, for example `drmcq-ai-limits`.
2. In the DrMCQ Pages project, open Settings → Bindings → Add → KV namespace.
3. Set the binding name to **`DRMCQ_AI_LIMITS`** and select that namespace.
4. Configure production and preview environments as appropriate, then redeploy.

The first version limits each authenticated Firebase UID to five AI explanations per Nepal calendar day. It supports both practice mode (after the student chooses an answer) and post-exam review, but never during a timed exam. Practice requests are checked against a published Firestore question; review requests are checked against a saved exam result owned by the signed-in user and the matching published question/options. KV is eventually consistent; it is a lightweight limit and can allow edge-case overages during simultaneous requests. Set a budget/usage alert in the OpenAI platform as well. A daily app limit does not replace provider-side billing controls. OpenAI API usage is billed separately from a ChatGPT subscription.

## Two registered devices and server-protected data

The browser loads a public Firebase Web config from `/api/firebase-config`, then uses Firebase Authentication for sign-in. Question banks, question documents, admin actions, and exam progress go through Cloudflare Pages Functions. Each endpoint verifies the Firebase ID token and the browser's registered-device credential before it accesses Firestore through the server-side service account. The browser must not read or write these protected collections directly.

Before deploying the preview backend, configure the Pages **Preview** environment:

- Variable `FIREBASE_API_KEY`: the web API key for the staging Firebase project.
- Variable `FIREBASE_PROJECT_ID`: the staging Firebase project's ID.
- Variable `FIREBASE_WEB_CONFIG_JSON`: the staging project's public Web config JSON; its `apiKey` and `projectId` must match the two variables above.
- Secret `FIREBASE_SERVICE_ACCOUNT_JSON`: the complete JSON key for a dedicated Google Cloud service account with the Firestore data permissions required by these endpoints. Create it in Google Cloud IAM, grant only the permissions needed for DrMCQ's Firestore records, and store it only as a Cloudflare secret. Never commit the JSON key to GitHub or paste it into chat.
- Durable Object binding `DRMCQ_DEVICE_REGISTRY`: bind the Preview Pages environment to the `UserDeviceRegistry` namespace of `drmcq-device-registry-preview`. Keep production unbound until separately approved.

The protected API also needs the existing `OPENAI_API_KEY` secret and `DRMCQ_AI_LIMITS` KV binding for the AI explanation feature. Configure these in Preview as well if that feature is included in the preview test.

**Firestore rules are a required security step, not optional documentation.** Review `firestore.rules`. These rules deny direct client access to `admins`, `questionBanks`, question subcollections, and `users/{uid}/examResults`; the protected Cloudflare API uses the server-side service account instead. A copy of rules in GitHub does not automatically update Firebase.

**Important: Firestore rules are project-wide.** If the live website and Preview use the same Firebase project, publishing these rules will also block the current live site if it still uses direct Firestore reads/writes. Do not publish these rules to a shared production project during preview testing. Use a separate staging Firebase project for Preview, and publish the protected rules there when it is configured; for Production, switch the live Pages code and rules together during an explicitly approved cutover. No Firebase rules have been published or production settings changed as part of this branch.

Question access is served by `GET /api/question-banks`; admin operations use `POST /api/question-banks`; exam history uses `/api/progress`. All require the Firebase bearer token and `X-DrMCQ-Device-Credential`. If device registry verification, Firestore service-account access, or Firebase token verification fails, the API fails closed instead of returning protected data.

## OpenAI key safety

A key previously pasted into the ChatGPT conversation should be revoked in the OpenAI API platform. Create a fresh key and store it only as the Cloudflare `OPENAI_API_KEY` secret. Do not send the replacement key in chat.

## Social links

Facebook and Instagram links currently open their general sites because official DrMCQ profile URLs were not provided. Update the URLs in `index.html` when those profile links are available. WhatsApp is currently a share link for the DrMCQ homepage.

## Before merging to production

- Prepare a separate staging Firebase project for Preview; do not run destructive admin tests against the live question-bank database.
- Configure and deploy only the Preview Durable Object Worker and Pages bindings/secrets, and make sure the Preview web app uses the staging project's public Firebase web configuration.
- Publish the reviewed Firestore rules to the staging project's Firestore database; confirm direct browser queries to protected collections are denied.
- Test sign-in and device registration on Preview. Register two browsers, confirm a third is blocked, remove a device from a remaining trusted browser, confirm the removed browser is denied, then register its replacement.
- Test question-bank browsing, AI explanations, exam-history saving/loading/deletion, admin upload/publish/unpublish/deletion, logout, page refresh, and temporary backend outage behavior.
- Inspect browser network requests and confirm question data is served through `/api/question-banks`, not the Firebase client SDK.
- Only after the Preview tests pass, request explicit approval before any Production binding or deployment changes.
- Confirm privacy/terms content and social profile URLs are accurate.


## Personal QR payments (manual admin approval)

The feature branch `feature/personal-qr-payments` adds an authenticated payment-claim flow using the personal eSewa and Khalti QR codes in `assets/payments/`. Students submit a wallet transaction reference; the protected Pages API stores the request in Firestore. An allowlisted administrator reviews it in the DrMCQ payment queue. Approval writes an active subscription record to `users/{uid}.subscription` with a start and expiry timestamp.

### Required Cloudflare Pages variables

Configure these in the Preview environment first, then in Production only when you intentionally deploy the feature:

- `DRMCQ_ADMIN_EMAILS`: comma-separated list of verified administrator email addresses. For this setup: `sudipsubedi1024@gmail.com`.
- `DRMCQ_PREMIUM_PRICE_NPR`: the actual price in NPR. This must be set before students can submit requests.
- `DRMCQ_PREMIUM_DURATION_DAYS`: subscription length in days (defaults to 30 if omitted).
- `DRMCQ_PREMIUM_PLAN_NAME`: optional display name (defaults to DrMCQ Premium).

The payment API also depends on the existing protected-API bindings/secrets: `FIREBASE_API_KEY`, `FIREBASE_PROJECT_ID`, `FIREBASE_SERVICE_ACCOUNT_JSON`, and `DRMCQ_DEVICE_REGISTRY`. The service account remains in Cloudflare Secrets only; never commit it to GitHub.

### What the current QR flow does and does not do

- It records user-submitted payment details and prevents a transaction reference already used by a pending/approved request from being reused.
- An administrator must verify receipt in the personal wallet before approving. Approval sets the student's subscription expiry from the approval timestamp.
- WhatsApp links are click-to-chat links to `+977 9740261041` and `+977 9745997040`. They open a prefilled message; the student must press Send. Automatic WhatsApp delivery requires WhatsApp Business Cloud API credentials and approved messaging setup, which are not included.
- Receipt-image upload is not included in this first version because the current project has no configured private file-storage binding. The transaction reference is stored instead.
- Subscription status is recorded, but the existing question-bank API has not yet been changed to block free accounts. Decide which content/features are Premium before enabling a paywall.
- Firestore records are accessed only by the protected Cloudflare API. No client-side service-account credential or wallet secret is used.

Test this on a separate Preview Firebase project and Preview device-registry binding before production. This project already documents that Firestore rules and backend bindings can affect the live site; do not change Production bindings or publish rules as part of this feature test.
