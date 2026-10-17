# DrMCQ security release — deployment notes

## Production release: required safety sequence

The production project is `drmcq-fe509`. Do not run a migration, publish the new Firestore rules, or merge this release until a full Firestore export has completed. The current production frontend may still depend on answer fields embedded in question documents; removing those fields before the new backend is deployed can interrupt answer checking.

### 1. Back up live Firestore first

1. Open the [Google Cloud Console](https://console.cloud.google.com/firestore/databases?project=drmcq-fe509) and confirm the selected project is `drmcq-fe509`.
2. Select the `(default)` Firestore database and open **Import/Export**.
3. Choose **Export → Export entire database**.
4. Choose an existing private Cloud Storage bucket, or create one near the Firestore database location. Do not make the bucket public.
5. Start the export and wait until its status is **Completed**. Confirm the export metadata is present in the bucket.

Managed Firestore export requires billing to be enabled and incurs document-read and Cloud Storage costs. If the console asks you to enable billing, create a bucket, or grant permissions and you are unsure, stop and confirm those details before proceeding. See the [official Firestore export guide](https://firebase.google.com/docs/firestore/manage-data/export-import).

### 2. Prepare a local copy of this branch

In Windows Command Prompt, from the folder where you want the repository, run:

    git clone --branch fix/security-batch-1 https://github.com/sudipsubedii/DrMCQ.git
    cd DrMCQ
    npm install

If you already have a clone, change to that repository directory instead. This repository is private, so GitHub may ask you to authenticate. Do not paste an access token into chat.

Authenticate the Firebase Admin SDK as an account with the required production permissions, for example by using Google Cloud CLI Application Default Credentials. Never add a service-account JSON file to this repository.

### 3. Run a read-only migration preflight

In PowerShell, from the repository root:

    $env:FIREBASE_PROJECT_ID = "drmcq-fe509"
    gcloud auth application-default login
    gcloud config set project drmcq-fe509
    node scripts/migrate-answer-keys.js

The script defaults to a read-only preflight. It checks each question against its private answer record and stops before making changes if keys are missing, invalid, or inconsistent. Review the counts and resolve any error before continuing.

### 4. Apply the migration only after backup and clean preflight

Only after the export status is **Completed** and the preflight finishes without errors, keep the maintenance window active and run:

    $env:CONFIRM_DRMCQ_PRODUCTION_MIGRATION = "YES"
    node scripts/migrate-answer-keys.js --apply

The script revalidates the full data set before writing, moves answer keys into `questionBanks/{bankId}/answers/{questionId}`, removes `correct_option` and `explanation` from question documents, and verifies every changed question afterward. The extra confirmation variable and `--apply` flag are required for production writes.

### 5. Coordinated cutover

1. Pause admin question-bank uploads and announce the maintenance window.
2. Complete the migration and verify its post-write checks.
3. Publish the `firestore.rules` from this branch in Firebase Console → Firestore Database → Rules.
4. Confirm Cloudflare Production has the required environment values and `DRMCQ_AI_LIMITS` binding for `drmcq-fe509`.
5. Confirm the intended admin custom claim is set and refresh that account's token.
6. Merge PR #3 to `main` only after the migration and rule publication are confirmed; verify Cloudflare's production deployment succeeds.
7. Smoke-test sign-in, question loading, practice grading, timed exam submission, saved review, AI explanations, and admin upload.

Do not leave the old frontend live after removing embedded answer fields. The code release and database migration must be coordinated in one maintenance window. If migration or verification fails, stop the cutover and use the backup/recovery procedure rather than continuing blindly.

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
