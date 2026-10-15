# DrMCQ deployment notes

## Current feature branch

This work is prepared on `feature/exam-review-ai-auth`. Do not merge to the production branch until the Firebase and Cloudflare configuration steps below are complete and the preview has been tested.

## Firebase Authentication

In Firebase Console → Authentication → Sign-in method, keep Google enabled and enable **Email/Password**. Phone sign-in is no longer shown in DrMCQ. Existing Google accounts and their UIDs are preserved. A user who previously signed in with Google does not automatically gain an email/password credential; account linking is a separate flow.

## Cloudflare Pages Function: Ask ChatGPT

The endpoint is `functions/api/ask-explanation.js`; the browser calls `/api/ask-explanation`. The OpenAI secret must never be included in `index.html`, `firebase-auth.js`, or any GitHub file.

In Cloudflare Dashboard → Workers & Pages → your DrMCQ Pages project → Settings → Variables and Secrets, add:

- **Secret** `OPENAI_API_KEY`: the replacement OpenAI API key, stored server-side.
- **Variable** `FIREBASE_API_KEY`: the Firebase Web API key from `firebase-config.js`. This is a public Firebase client configuration value, used here to verify Firebase ID tokens through Firebase's account lookup endpoint. Do not put an OpenAI key here.
- Optional **Variable** `FIREBASE_PROJECT_ID`: `drmcq-fe509` (the code falls back to this project ID if the variable is omitted).

Create a Workers KV namespace for daily AI usage and bind it in Cloudflare Pages:

1. Open Workers & Pages → KV and create a namespace, for example `drmcq-ai-limits`.
2. In the DrMCQ Pages project, open Settings → Bindings → Add → KV namespace.
3. Set the binding name to **`DRMCQ_AI_LIMITS`** and select that namespace.
4. Configure production and preview environments as appropriate, then redeploy.

The first version limits each authenticated Firebase UID to five AI explanations per Nepal calendar day. It supports both practice mode (after the student chooses an answer) and post-exam review, but never during a timed exam. Practice requests are checked against a published Firestore question; review requests are checked against a saved exam result owned by the signed-in user and the matching published question/options. KV is eventually consistent; it is a lightweight limit and can allow edge-case overages during simultaneous requests. Set a budget/usage alert in the OpenAI platform as well. A daily app limit does not replace provider-side billing controls. OpenAI API usage is billed separately from a ChatGPT subscription.

## Firestore exam history rules

The new `firestore.rules` file preserves the existing admin/question-bank rules and adds owner-only access to `users/{uid}/examResults/{attemptId}`. **Rules in a repository file do not automatically publish to Firebase.** In Firebase Console → Firestore Database → Rules, review and publish this file's rules before expecting exam history to save or load. The existing question-bank import/read rules should be retained.

Exam history stores a compact score summary and, when every exam question has a Firestore document reference, selected option indexes and references rather than a duplicate copy of the question text. If a question bank is deleted, its saved review may no longer load; summary scores remain.

## OpenAI key safety

A key previously pasted into the ChatGPT conversation should be revoked in the OpenAI API platform. Create a fresh key and store it only as the Cloudflare `OPENAI_API_KEY` secret. Do not send the replacement key in chat.

## Social links

Facebook and Instagram links currently open their general sites because official DrMCQ profile URLs were not provided. Update the URLs in `index.html` when those profile links are available. WhatsApp is currently a share link for the DrMCQ homepage.

## Before merging to production

- Test Google sign-in, email sign-in, account creation, and password reset on the Cloudflare preview hostname.
- Test Exam Mode timeout, manual submission, review colours, Previous/Next, swipes, and the AI daily limit.
- Test publishing/unpublishing/deleting a bank using the admin account only.
- Verify exam-history saving after Firestore rules are published.
- Set Cloudflare secrets and the KV binding, then redeploy.
- Confirm privacy/terms content and social profile URLs are accurate.
