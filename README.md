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


## Premium subscriptions, personal QR payments and coupon cards

The feature branch `feature/personal-qr-payments` contains a student checkout and protected Cloudflare Pages API for the personal eSewa and Khalti QR codes. The QR patterns are embedded in `payments.js` and were regenerated from the wallet data decoded from the uploaded QR images:
- eSewa / Khalti wallet ID: `9745997040`
- Account holder displayed to students: `Sandeep Subedi`

### Default test plan

- Initial price: **NPR 1**.
- Initial validity: **30 days**.
- The administrator can change the plan name, price and duration from the Payment requests → Plan settings section.
- Premium content enforcement is **off by default** to avoid unexpectedly blocking existing students. Turn on “Require Premium for published question banks” only when the intended paywall behavior is ready. When enabled, the server checks `users/{uid}.subscription` on both published-bank listing and question access. Admin accounts retain access through their `admins/{uid}` record.

### Admin access and Cloudflare setup

In Cloudflare Pages → Settings → Variables and Secrets, configure this in the **Preview** environment first:
- Variable `DRMCQ_ADMIN_EMAILS` = `sudipsubedi1024@gmail.com` (comma-separated list if additional verified admin emails are added).
- The allowlisted email must be verified in Firebase Authentication.
- Existing protected-API variables/secrets/bindings are also required: `FIREBASE_API_KEY`, `FIREBASE_PROJECT_ID`, `FIREBASE_SERVICE_ACCOUNT_JSON`, and `DRMCQ_DEVICE_REGISTRY`.

The price is initialized from a server-side default of NPR 1 and is persisted in Firestore under `paymentSettings/default` after the administrator saves settings. There is no need to set `DRMCQ_PREMIUM_PRICE_NPR` for this version. Admin settings and coupon creation are performed only through the authenticated protected API.

### Coupon cards

Admins can create:
- Percentage coupons (for example, 20% off).
- Fixed NPR discounts.
- 100% / free subscription coupons.

Each coupon has a title, unique code, optional expiry date, maximum redemption count (0 = unlimited), and active/disabled state. A coupon that reduces the payable amount to zero activates the subscription immediately; partial discounts still require a wallet payment and admin approval. Coupon usage is reserved when a payment claim is submitted and is released if that claim is rejected. Coupon validation and redemption are performed server-side.

### Payment flow and limitations

- Students sign in, choose eSewa or Khalti, scan the personal QR, pay the displayed amount, then submit the wallet transaction reference.
- An admin checks the actual wallet transaction before approving. A payment reference or WhatsApp claim is not proof by itself.
- Approval writes or renews `users/{uid}.subscription` with an expiry timestamp.
- A transaction reference is locked against duplicate use while a claim is pending or approved; rejecting the request releases the reference lock.
- WhatsApp links prefill a message to `+977 9740261041` or `+977 9745997040`. They are click-to-chat links: the user must press Send. Automatic WhatsApp delivery needs WhatsApp Business Cloud API configuration and is not included.
- Receipt screenshot upload is not included because no private object-storage binding has been configured.
- The paywall toggle currently protects all published question banks as a single group; there are no per-bank free/premium categories yet.

### Preview testing checklist

1. Configure Preview secrets/bindings above and deploy the feature branch to a Cloudflare Pages Preview environment linked to a separate staging Firebase project and device-registry namespace.
2. Sign in with the allowlisted verified admin email and confirm the Payment requests button appears.
3. Confirm the default NPR 1 / 30-day plan; change price and duration and refresh to confirm settings persist.
4. Create a percentage coupon, a fixed NPR coupon, and a free coupon. Test expiry, redemption limits, disable/enable, partial discount and 100% redemption.
5. Test a student payment claim, duplicate reference rejection, admin approval, expiry date and rejection.
6. Toggle the paywall on and confirm a non-subscribed test account receives a Premium-required response while an active subscription and admin account can access the published question banks.
7. Keep the paywall off until the premium/free content policy is agreed and the test is complete.

Do not merge or deploy to Production until Preview testing passes. No production Cloudflare settings, Firebase rules or live deployment have been changed by this feature branch.
