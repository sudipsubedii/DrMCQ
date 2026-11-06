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


## Premium subscriptions, course/year access, and personal QR payments

The feature branch `feature/personal-qr-payments` adds subscription checkout, payment approval, coupon cards, course/year entitlements, ten-question previews and a gold liquid-glass Premium button.

### Personal wallet details

- eSewa and Khalti QR files are stored in `assets/payments/`.
- Account holder shown to users: `Sandeep Subedi`.
- Wallet ID shown to users: `9745997040`.
- Admin WhatsApp click-to-chat destinations: `+977 9740261041` and `+977 9745997040`.
- Admin email allowlist: `sudipsubedi1024@gmail.com`.

### Subscription scope and terms

A subscription is specific to one programme and one academic year. Supported programmes and current year counts are:
- MBBS: Years 1–5.
- BDS: Years 1–5.
- B.Sc. Nursing: Years 1–4.
- BMLT: Years 1–4.
- BPT: Years 1–4.

The student chooses their programme, year and one of three terms: 1 month, 6 months or 12 months. Each term has a separate administrator-configurable NPR price. The initial test price for each term is NPR 1. Expiry is calculated using calendar months. The backend stores the entitlement in `users/{uid}.subscriptions[]` with programme, year, term, start and expiry dates. The previous single `users/{uid}.subscription` property remains readable for legacy accounts.

Approving a wallet payment adds or renews only that matching programme/year entitlement. The Premium tick appears beside the student's greeting when they have at least one active subscription. Other programme/year combinations remain locked.

### Preview and server-side access

- Year cards show the access state and offer `Preview 10 questions`.
- The preview is served by `GET /api/question-banks?action=preview-year&program=...&year=...` and is capped at ten published question records across that course/year.
- Full question-bank reads require an active entitlement for the exact bank programme/year (or administrator access).
- Direct question reads also require the matching entitlement. Unpaid preview access is limited to the ten-question preview endpoint.
- AI explanation requests enforce the same course/year entitlement before spending the daily AI allowance.
- The global Premium requirement is controlled by `paymentSettings/default.premiumRequired`; the admin dashboard defaults it to enabled. Admin accounts bypass the gate.

### Administrator settings and coupon cards

The Payment requests dashboard includes:
- Plan name and separate 1-, 6- and 12-month prices.
- A switch for enforcing Premium access.
- Coupon cards with percentage, fixed-NPR or free discounts.
- Optional expiry and maximum redemptions, plus enable/disable control.
- A payment review queue separated into `Awaiting approval` and `Reviewed requests`.

A 100% coupon creates the scoped entitlement immediately. Partial discounts still require the remaining wallet amount and admin verification. Coupon redemption is reserved on claim submission and decremented if the payment request is rejected.

### Payment approval and WhatsApp

Students scan the personal eSewa/Khalti QR, pay the exact amount, and submit the wallet transaction reference. Admins must verify receipt in the wallet before approving. Approval updates the request status and creates/renews the scoped entitlement in the same Firestore commit. Transaction references are locked against reuse while pending/approved; rejecting releases the reference lock.

WhatsApp currently opens a prefilled click-to-chat message for one of the two admin numbers. The sender still has to press Send. Automatic server-side WhatsApp delivery requires a WhatsApp Business Cloud API setup and is not included. Payment-receipt screenshot upload is not included because no private storage binding has been configured.

### Preview environment setup

Configure Cloudflare Pages **Preview** variables/secrets/bindings:
- Variable `DRMCQ_ADMIN_EMAILS=sudipsubedi1024@gmail.com`. The allowlisted Firebase account must be email-verified.
- Variable `FIREBASE_API_KEY` for the same Firebase project as the browser config.
- Variable `FIREBASE_PROJECT_ID` for the same Firebase project.
- Variable `FIREBASE_WEB_CONFIG_JSON` containing that project's public Web config (`apiKey`, `authDomain`, `projectId`, `messagingSenderId`, `appId`, plus optional storage and measurement fields).
- Secret `FIREBASE_SERVICE_ACCOUNT_JSON` for the same Firestore project.
- Durable Object binding `DRMCQ_DEVICE_REGISTRY` to the Preview `UserDeviceRegistry` namespace from Worker `drmcq-device-registry-preview`.

Do not use the Production Durable Object namespace for Preview. The Preview Firebase variables previously configured in this workspace point to `drmcq-fe509`; unless a separate staging project is configured, payment/settings/request data is stored in that same Firestore project. Do not treat it as isolated test data.

### Test checklist

1. Verify the Firebase web config endpoint and registered-device verification on the current branch Preview.
2. Sign in with the verified administrator account and open Payment requests.
3. Confirm the three term prices default to NPR 1; change each price and confirm it persists after refresh.
4. Create and test percentage, fixed and free coupons, including expiry, redemption limits and disable/enable.
5. Submit a scoped payment claim for one test programme/year/term. Confirm it appears under Awaiting approval.
6. Approve it and confirm it moves to Reviewed requests, then verify the student sees the gold tick and only that programme/year opens.
7. Confirm a different year/course remains locked; confirm its ten-question preview returns no more than ten questions.
8. Verify AI explanations also require the matching course/year entitlement.
9. Test rejection, duplicate transaction-reference prevention, subscription renewal and expiry.
10. Keep Production untouched until Preview end-to-end testing passes and the database has been deliberately separated or confirmed safe for the test.

No Production branch merge or live-site deployment is performed by this feature branch.


## Firebase Google sign-in on Cloudflare Pages

Cloudflare Pages Preview and Production are not hosted on `firebaseapp.com`. For browser-safe Firebase redirect sign-in, the Pages Functions proxy at `/__/auth/*` forwards Firebase Auth helper requests to the original Firebase Hosting auth domain, while `/api/firebase-config` returns the active Pages hostname as the browser `authDomain`.

For every DrMCQ Pages hostname used for sign-in, add that hostname under Firebase Console → Authentication → Settings → Authorized domains. Also open the Google OAuth 2.0 Web client used by Firebase Authentication and add its callback URI under Authorized redirect URIs:
- `https://drmcq.pages.dev/__/auth/handler`
- `https://feature-personal-qr-payments.drmcq.pages.dev/__/auth/handler`

Keep the existing `https://drmcq-fe509.firebaseapp.com/__/auth/handler` URI as well. Preview aliases with different hostnames need their own callback URI. The Firebase Web config stored in Cloudflare must continue to contain the original Firebase `authDomain` (for the upstream proxy); the Pages Function overrides only the browser-facing config response. See Firebase's redirect best-practices guide for the cross-origin storage issue and proxy setup.


## Production launch safety for Premium pricing

Subscription checkout remains disabled until an administrator explicitly enters and saves all three live prices (1, 6 and 12 months) in Payment requests → Subscription settings. Existing Preview/test prices are not treated as production-approved prices. The backend enforces this with `pricingConfigured=true`; payment requests and coupon redemption cannot activate an entitlement until the administrator saves pricing. Do not leave test prices such as NPR 1 in a live configuration.
