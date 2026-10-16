# DrMCQ security release — deployment notes

## Critical: data migration before deployment

Published question documents may still contain correct_option and explanation. Firestore rules cannot hide individual fields. Back up Firestore and finish the one-time migration before deploying this frontend/rules release. The migration moves those fields to questionBanks/{bankId}/answers/{questionId} and removes them from public question documents.

1. From a trusted computer, run npm install.
2. Authenticate the Admin SDK using Application Default Credentials (for example, gcloud auth application-default login) or GOOGLE_APPLICATION_CREDENTIALS pointing to a local service-account key. Never add that key to this repo.
3. Run FIREBASE_PROJECT_ID=drmcq-fe509 node scripts/migrate-answer-keys.js. Verify sampled question documents no longer contain correct_option or explanation.
4. Publish firestore.rules in Firebase Console → Firestore Database → Rules.
5. Set the admin custom claim.
6. Deploy a Cloudflare Pages preview and test with both admin and non-admin users before production rollout.

## Cloudflare Pages secrets and variables

Set these in Workers & Pages → DrMCQ Pages → Settings → Variables and Secrets for production and preview:

- Secret OPENAI_API_KEY — OpenAI API key.
- Secret FIREBASE_SERVICE_ACCOUNT_JSON — full JSON contents of a dedicated Firebase service-account key. Never commit it or put it in browser code. Grant the required Firestore access and rotate/revoke it if exposed.
- Variable FIREBASE_API_KEY — Firebase Web API key from firebase-config.js.
- Variable FIREBASE_PROJECT_ID — drmcq-fe509.

Create a Cloudflare Workers KV namespace and bind it under the exact name DRMCQ_AI_LIMITS. It stores AI/day, session/day, answer-check/day and shared explanation-cache keys. Configure both production and preview. KV counters are eventually consistent, not a transactional billing meter.

## Assign or revoke admin

Get the intended administrator's Firebase UID. In a trusted terminal authenticated with Firebase Admin credentials, run:

    FIREBASE_PROJECT_ID=drmcq-fe509 node scripts/set-admin.js <UID> true

Revoke with node scripts/set-admin.js <UID> false. The admin UI is fetched and inserted only after a refreshed Firebase ID token has admin === true. Existing admins/{uid} documents no longer grant admin access. The user must refresh their token or sign in again after claim changes.

## Server endpoints

- /api/exam-session: server selects and stores a fixed set of practice/exam questions, private keys and expiry. The browser receives question text/options and a random session ID only.
- /api/check: checks a question from a server-created practice session once, grades only a server-created exam session, saves the score from authoritative grading, and releases full review only after submission to the owner.
- /api/explain: verifies ownership of a submitted practice answer or completed exam, calls OpenAI server-side, and caches an explanation by question ID/version. Each user request counts toward five explanations/day, including cache hits.

The server uses FIREBASE_SERVICE_ACCOUNT_JSON for trusted Firestore REST access. Firestore rules deny client access to sessions and answer records; trusted Pages Functions use server credentials.

## Email verification and App Check

Email/password sign-up sends a verification email. Exam creation/submission and saved-exam review require emailVerified. In Firebase Console → Authentication, set a minimum password length of at least eight and enable email-enumeration protection where available.

To enable Firebase App Check: Firebase Console → App Check → select the DrMCQ web app → register reCAPTCHA Enterprise → copy the public site key into the `firebase-app-check-site-key` meta tag in `index.html` → deploy a preview → monitor metrics → enable enforcement for Firestore after validating traffic. App Check supplements, but never replaces, Firestore Security Rules.

## Rollout checklist

- [ ] Back up Firestore and migrate answer keys before deploying.
- [ ] Verify public questions/{id} documents contain no answer fields.
- [ ] Publish firestore.rules.
- [ ] Set FIREBASE_SERVICE_ACCOUNT_JSON, FIREBASE_API_KEY, FIREBASE_PROJECT_ID, OPENAI_API_KEY and bind DRMCQ_AI_LIMITS.
- [ ] Set the intended administrator's custom claim.
- [ ] Test non-admin DOM absence and denied bank writes.
- [ ] Test session ownership, session expiry, practice one-answer-per-question, exam deadline, replay, owner-only review and AI quotas on a Pages preview.
