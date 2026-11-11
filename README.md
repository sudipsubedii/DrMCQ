# DrMCQ deployment notes

## Current deployment status

The Preview implementation is hardened and its build/security checks pass. Production must not be switched merely by merging code: the live `main` environment currently uses the legacy OpenAI + KV AI allowance path, while this release uses Cloudflare Workers AI plus a D1-backed shared explanation library, D1-backed API rate limiting/audit, and the registered-device Durable Object. Before the Production cutover, configure separate Production resources and verify them independently. Never reuse the Preview Firebase project, D1 database, or Durable Object namespace in Production. Do not publish the strict Firestore rules until the live client has been verified to use the protected Pages APIs rather than direct protected-collection access.

## Firebase Authentication

In Firebase Console → Authentication → Sign-in method, keep Google enabled and enable **Email/Password**. Phone sign-in is no longer shown in DrMCQ. Existing Google accounts and their UIDs are preserved. A user who previously signed in with Google does not automatically gain an email/password credential; account linking is a separate flow.

## Cloudflare Pages Function: AI explanations

The endpoint is `functions/api/ask-explanation.js`; the browser calls `/api/ask-explanation`. It uses the Cloudflare Workers AI binding named `AI`; it does not call the OpenAI API and does not require an `OPENAI_API_KEY`.

Bind a Cloudflare D1 database as **`DB`** in Preview and Production. The AI library stores question metadata, shared explanations, source references, review queue, per-account daily usage and the global daily neuron budget in D1. The endpoint verifies Firebase identity, registered-device credentials, published question ownership and the matching Premium course/year entitlement before generating an explanation. Free accounts receive five new generations per Nepal calendar day; Premium accounts receive up to 100, subject to the global daily AI budget. Reusing an existing shared explanation does not trigger a new model generation or consume that generation quota.

The application-level daily neuron ceiling does not replace Cloudflare account-level usage monitoring or billing controls. Configure provider usage alerts and budget limits in the Cloudflare dashboard. Keep Preview and Production D1 databases separate.

## App Check, API throttling and browser security headers

The web client initializes Firebase App Check using the Firebase JavaScript SDK's ReCaptchaEnterpriseProvider and a score-based reCAPTCHA Enterprise site key and attaches tokens in the `X-Firebase-AppCheck` header. Protected Pages APIs verify the JWT signature using Google's App Check JWK endpoint and validate the issuer, audience, timestamps and exact expected Firebase App ID. App Check is mandatory on every deployed Cloudflare Pages branch; missing site key, project number or App ID configuration causes the web-config endpoint to return 503. Local development may opt out for isolated testing, but never set `FIREBASE_APPCHECK_REQUIRED=false` in Preview or Production.

For Preview, register the DrMCQ web app in Firebase Console → App Check and configure:
- Variable `FIREBASE_APPCHECK_SITE_KEY`: public reCAPTCHA Enterprise site key.
- Variable `FIREBASE_PROJECT_NUMBER`: numeric Firebase/Google Cloud project number.
- Variable `FIREBASE_APP_ID`: matching Firebase web App ID (or keep it in `FIREBASE_WEB_CONFIG_JSON`).
- Variable `FIREBASE_APPCHECK_REQUIRED=true`: set this explicitly in Preview and Production. Deployed Pages branches require App Check regardless of this flag; the flag also enables enforcement during local testing.

Also configure:
D1 is mandatory for API rate limits and administrator audit. Protected API requests return 503 if D1 rate limiting cannot be applied; privileged payment, question-bank and AI-library changes return 503 if the audit write fails. These controls fail closed by default.
Email verification is required by default on protected APIs and device registration. New email/password sign-ups receive a verification link, and existing users can resend or refresh verification from Account settings. Existing unverified email accounts must verify before using protected features. Never set `DRMCQ_REQUIRE_VERIFIED_EMAIL=false` in Preview or Production.

Payment quote, submission and administrator mutation endpoints have account-based request throttles. Add Cloudflare WAF/rate-limit rules as an IP-based second layer, especially for sign-in, device registration and other high-volume endpoints. Client-side throttling is not a security control.

Security headers are set in `_headers` for static content and `functions/_middleware.js` for Pages Function responses. CSP is **Report-Only** at present. Review browser console reports and test Google sign-in, Firebase auth helpers, App Check, images, AI explanations, payment QR loading and mobile layouts before enforcing a restrictive CSP.

## Two registered devices and server-protected data

The browser loads a public Firebase Web config from `/api/firebase-config`, then uses Firebase Authentication for sign-in. Question banks, question documents, admin actions, and exam progress go through Cloudflare Pages Functions. Each endpoint verifies the Firebase ID token and the browser's registered-device credential before it accesses Firestore through the server-side service account. The browser must not read or write these protected collections directly.

Before deploying the preview backend, configure the Pages **Preview** environment:

- Variable `FIREBASE_API_KEY`: the web API key for the staging Firebase project.
- Variable `FIREBASE_PROJECT_ID`: the staging Firebase project's ID. It is mandatory and must match both `FIREBASE_WEB_CONFIG_JSON.projectId` and `project_id` inside the service-account JSON. Non-`main` Cloudflare branches are also blocked from using the known production Firebase project. The API returns 503 rather than falling back to production if this variable is missing or mismatched.
- Variable `FIREBASE_WEB_CONFIG_JSON`: the staging project's public Web config JSON; its `apiKey` and `projectId` must match the two variables above.
- Secret `FIREBASE_SERVICE_ACCOUNT_JSON`: the complete JSON key for a dedicated Google Cloud service account with the Firestore data permissions required by these endpoints. Create it in Google Cloud IAM, grant only the permissions needed for DrMCQ's Firestore records, and store it only as a Cloudflare secret. Never commit the JSON key to GitHub or paste it into chat.
- Durable Object binding `DRMCQ_DEVICE_REGISTRY`: bind the Preview Pages environment to the `UserDeviceRegistry` namespace of `drmcq-device-registry-preview`. Keep production unbound until separately approved.

The AI feature needs the Cloudflare Workers AI binding `AI` and the shared D1 binding `DB`; it no longer uses an OpenAI key or the old KV quota binding.

**Firestore rules are a required security step, not optional documentation.** Review `firestore.rules`. These rules deny direct client access to `admins`, `questionBanks`, question subcollections, and `users/{uid}/examResults`; the protected Cloudflare API uses the server-side service account instead. A copy of rules in GitHub does not automatically update Firebase.

**Important: Firestore rules are project-wide.** If the live website and Preview use the same Firebase project, publishing these rules will also block the current live site if it still uses direct Firestore reads/writes. Do not publish these rules to a shared production project during preview testing. Use a separate staging Firebase project for Preview, and publish the protected rules there when it is configured; for Production, switch the live Pages code and rules together during an explicitly approved cutover. No Firebase rules have been published or production settings changed as part of this branch.

Question access is served by `GET /api/question-banks`; admin operations use `POST /api/question-banks`; exam history uses `/api/progress`. All require the Firebase bearer token and `X-DrMCQ-Device-Credential`. If device registry verification, Firestore service-account access, or Firebase token verification fails, the API fails closed instead of returning protected data.

## Firebase API key safety

The Firebase Web API key is visible in browsers by design; it is not an authentication credential and must not be treated as a secret. Restrict its allowed APIs in Google Cloud Console and monitor usage. The separate `FIREBASE_SERVER_API_KEY` is used by Pages Functions for Identity Toolkit account lookups and should have API restrictions but no browser referrer restriction. Keep the browser key's HTTP-referrer restrictions separate from the server key. Never put the Firebase service-account private key or any third-party secret in `FIREBASE_WEB_CONFIG_JSON`, HTML, JavaScript bundles or GitHub.

## Administrator account hardening

In Firebase Console → Authentication → Settings, enable **Email enumeration protection** and review the managed password policy. Prefer a minimum password length of at least 12 characters for new or reset passwords, and use notify/gradual enforcement for existing accounts so users are not unexpectedly locked out. The DrMCQ email/password registration flow sends a verification email. The client requires 12 characters for new email/password sign-ups; existing sign-ins retain their current password compatibility. Protected APIs already require verified email by default, including the custom AI endpoint. Test the verification, resend and refresh flow before opening Preview to users.

Protect every administrator identity with multi-factor authentication. Firebase MFA for web apps requires Firebase Authentication with Identity Platform and a client-side second-factor challenge flow; this Preview branch does not yet implement that challenge UI, so do not globally force Firebase MFA until that work is completed. In the meantime, use a Google admin account with Google 2-Step Verification, limit the server-side `DRMCQ_ADMIN_EMAILS` list, and avoid using an ordinary student account as an administrator.

Create Cloudflare WAF rate-limiting rules in addition to D1 account quotas. At minimum, monitor and limit bursts on `/api/devices`, `/api/ask-explanation`, `/api/payments`, and authentication helper routes. Free-plan rule fields and IP counting are limited; treat WAF controls as an IP-based complement rather than a replacement for authenticated per-user limits.

Cloudflare Turnstile is **not yet wired into DrMCQ forms or API actions**. App Check provides Firebase app attestation, while WAF rules provide the additional IP-level layer. Do not set a Turnstile enforcement flag or create secrets for it until a client challenge flow and server Siteverify check have been added and tested. Never treat a browser-only challenge as authoritative; Cloudflare requires server-side token validation.

### Console-only operational controls still required

These cannot be configured by GitHub commits:
1. **Firebase Authentication:** enable email-enumeration protection; set and enforce the password policy in Firebase Console/Identity Platform; add all Preview hostnames to Authorized domains.
2. **Admin identity:** enable Google 2-Step Verification on every Google account in `DRMCQ_ADMIN_EMAILS`. Native Firebase TOTP/SMS MFA enforcement is not enabled by this branch; it requires Identity Platform and a second-factor sign-in/enrollment flow, which is not implemented yet.
3. **Firebase App Check:** register the Preview web app, add reCAPTCHA Enterprise, and set the four Preview values above. Once the site key is set, token verification is enforced by default. Test valid token traffic and every protected endpoint before opening Preview to users.
4. **Cloudflare bindings:** bind the Preview D1 database as `DB`, Workers AI as `AI`, the Preview device Durable Object as `DRMCQ_DEVICE_REGISTRY`, and the Pages static assets `payment-qr/esewa.png` and `payment-qr/khalti.png`. Verify the D1 binding and schema before enabling Preview traffic; rate limiting and audit writes fail closed if D1 is absent or unavailable.
5. **Payment setup:** keep the two student-facing QR images at `payment-qr/esewa.png` and `payment-qr/khalti.png`. No R2 bucket or wallet Secret is required.
6. **WAF and budgets:** add Cloudflare IP-based rate limits for device registration, authentication helper routes, AI generation and payment submission. Configure Workers AI usage/budget alerts; the app's daily neuron ceiling is not a Cloudflare account billing cap.
7. **Firestore backup and restore:** schedule regular Firestore exports to a separately secured Google Cloud Storage bucket, define retention/lifecycle rules, and periodically test a restore. Keep production and Preview backups separated.
8. **API key restrictions:** restrict the Firebase browser API key to the required Firebase APIs and approved website origins after testing both browser and Pages Function Identity Toolkit calls. It is public configuration, not a secret.
9. **GitHub branch protection:** add a ruleset for `main` that requires pull requests and successful security checks, blocks force pushes and branch deletion, and prevents direct pushes to Production. Keep Preview work on `feature/personal-qr-payments` until explicitly approved.

The source branch can prepare the app for these controls, but a settings value shown in this document is not proof that the corresponding dashboard control has been enabled.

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

### Pages Production bindings (tracked in GitHub)

The Production binding reference is stored separately in `wrangler.production.jsonc`. It is not the root `wrangler.jsonc`, and does not change Cloudflare Pages' dashboard-managed bindings by itself. It records:
- `DB` → `drmcq-production-db` (`58fb15bd-fa1c-42ba-9bc7-1b48bacb8d1b`).
- `AI` → Workers AI.
- `DRMCQ_DEVICE_REGISTRY` → existing Production Worker `drmcq-device-registry`.

The separate schema file is `migrations/0001_production_ai_library.sql`. Apply it only to the Production database after the Pages Production `DB` and `AI` bindings have been added and verified. The Preview checker verifies that the two D1 IDs and the two device-registry Worker names remain different.

### Pages Preview bindings (tracked in GitHub)

The Preview binding reference is stored in `wrangler.preview.jsonc` so the binding names and target resources are visible and reviewable in GitHub. It deliberately does not use the reserved root `wrangler.jsonc` filename or set `pages_build_output_dir`; Cloudflare Pages Git deployments therefore continue to use the already-configured dashboard bindings as their source of truth. The `env.preview` configuration maps:
- `DB` to the existing isolated `drmcq-preview-db` database.
- `AI` to Workers AI.
- `DRMCQ_DEVICE_REGISTRY` to the existing `drmcq-device-registry-preview` Worker and `UserDeviceRegistry` class.

The reference retains the Preview compatibility date and is validated by `scripts/check-pages-config.mjs` during every CI check. Do not rename it to `wrangler.jsonc` or add `pages_build_output_dir` until the full Production and Preview binding configuration has been downloaded from Cloudflare and reviewed.

**Preview-only scope:** this branch intentionally does not define `env.production`. Do not merge this Wrangler configuration into the Production branch until the live Production D1 database and Durable Object bindings have been separately verified and explicitly added to a reviewed Production configuration. Firebase service-account credentials and other secrets remain encrypted Cloudflare secrets; never put secret values in this file.

### Payment QR images and wallet configuration

No R2 bucket, additional storage subscription or wallet Secret is required. The two student-facing QR images are version-controlled Pages static assets at `payment-qr/esewa.png` and `payment-qr/khalti.png`. The wallet holder and ID match the existing Production checkout: Sandeep Subedi, 9745997040. These are intentionally public payment details and QR codes; use only QR images intended to be shared with students.

The browser displays the static QR asset directly. Payment submission remains protected by Firebase authentication, registered-device verification, transaction-reference checks and administrator approval. Subscription prices must still be saved separately in the administrator settings.

Admin email allowlisting is handled through the Cloudflare `DRMCQ_ADMIN_EMAILS` variable. Never rely on a client-side admin email list.

### Subscription scope and terms

A subscription is specific to one programme and one academic year. Supported programmes and current year counts are:
- MBBS: Years 1–5.
- BDS: Years 1–5.
- B.Sc. Nursing: Years 1–4.
- BMLT: Years 1–4.
- BPT: Years 1–4.

The student chooses their programme, year and one of three terms: 1 month, 6 months or 12 months. Each term has a separate administrator-configurable NPR price. The `feature/personal-qr-payments` Preview branch can use test prices from NPR 1. Every other Pages branch enforces a minimum of NPR 100. `DRMCQ_MIN_PRICE_NPR` can raise the minimum but cannot lower the deployment's built-in floor. Never configure test prices in Production. Expiry is calculated using calendar months. The backend stores the entitlement in `users/{uid}.subscriptions[]` with programme, year, term, start and expiry dates. The previous single `users/{uid}.subscription` property remains readable for legacy accounts.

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
- Variable `DRMCQ_ADMIN_EMAILS`: comma-separated administrator email allowlist. Each allowlisted account must be email-verified.
- Variable `FIREBASE_API_KEY`: the browser Firebase Web API key, matching the `apiKey` in `FIREBASE_WEB_CONFIG_JSON`.
- Secret `FIREBASE_SERVER_API_KEY`: a separate API key for Cloudflare Functions' Firebase `accounts:lookup` calls. Restrict it to the Firebase Authentication / Identity Toolkit API; do not apply browser HTTP-referrer restrictions to this server-side key.
- Variable `FIREBASE_PROJECT_ID` for the same Firebase project.
- Variable `FIREBASE_WEB_CONFIG_JSON` containing that project's public Web config (`apiKey`, `authDomain`, `projectId`, `messagingSenderId`, `appId`, plus optional storage and measurement fields).
- Secret `FIREBASE_SERVICE_ACCOUNT_JSON` for the same Firestore project.
- Durable Object binding `DRMCQ_DEVICE_REGISTRY` to the Preview `UserDeviceRegistry` namespace from Worker `drmcq-device-registry-preview`.

Do not use the Production Durable Object namespace for Preview. The Preview Firebase variables previously configured in this workspace point to `drmcq-fe509`; unless a separate staging project is configured, payment/settings/request data is stored in that same Firestore project. Do not treat it as isolated test data.

### Test checklist

1. Verify Firebase web config, App Check token issuance, and registered-device verification on the current branch Preview.
2. Sign in with the verified administrator account and open Payment requests.
3. Configure Preview-only test prices in the admin panel; confirm they persist after refresh. Verify payment submission stays blocked until all three prices and private QR assets are configured.
4. Create and test percentage, fixed and free coupons, including expiry, redemption limits and disable/enable.
5. Configure the Pages QR assets and wallet metadata first. Submit a scoped payment claim for one test programme/year/term and confirm it appears under Awaiting approval.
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


## Production cutover checklist (required before switching main)

The checked-in `wrangler.preview.jsonc` is a reference for the isolated Preview bindings only. It is intentionally not named `wrangler.jsonc`, so Cloudflare Pages Git deployments keep the existing dashboard-managed binding configuration.

Before merging/deploying this release to Production, verify all of the following in the **Production** environment of the DrMCQ Pages project:

1. **D1:** use the dedicated Production database `drmcq-production-db` (ID `58fb15bd-fa1c-42ba-9bc7-1b48bacb8d1b`, never `drmcq-preview-db`), bind it as `DB`, and apply `migrations/0001_production_ai_library.sql`. Back up/retain any existing production AI data before changing the AI storage path.
2. **Workers AI:** bind the Production Workers AI service as `AI`.
3. **Device registry:** bind `DRMCQ_DEVICE_REGISTRY` to the existing Production `UserDeviceRegistry` Durable Object namespace served by `drmcq-device-registry`. Do not point it at the Preview Worker.
4. **Firebase:** verify `FIREBASE_PROJECT_ID=drmcq-fe509`, the matching Production `FIREBASE_WEB_CONFIG_JSON`, `FIREBASE_API_KEY`, the matching `FIREBASE_SERVICE_ACCOUNT_JSON`, and App Check values for the Production web app. Never copy Preview credentials or secrets to Production.
5. **Administrator and payments:** verify Production administrator allowlisting and payment configuration, and confirm the Firestore `paymentSettings/default` prices are the intended public prices. Validate eSewa/Khalti QR assets and wallet details.
6. **Firestore rules and access:** inspect the current live UI/network behaviour, take a Firestore backup, then schedule rules deployment only as part of the coordinated cutover. The rules in this repository deny direct client access to protected collections and must not be deployed ahead of the new API-backed client.
7. **Smoke tests:** validate signup/login, registered-device enforcement, question-bank read and upload, Premium full access vs ten-question demo, payment request and admin approval, AI generation and shared-library reuse, quota enforcement, history, and mobile/desktop rendering on the Production hostname.

If any binding, secret, migration, rule, or backup check is missing, do not merge for automatic Production deployment yet. Keep the current live site available while completing the cutover prerequisites.
