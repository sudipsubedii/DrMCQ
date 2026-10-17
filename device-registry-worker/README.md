# DrMCQ registered-device backend

This directory contains a separate Cloudflare Worker that owns the SQLite-backed Durable Object used to enforce the two-registered-device limit.

## Architecture

- Firebase Authentication remains responsible for Google sign-in.
- The Pages endpoint `functions/api/devices.js` verifies a Firebase ID token with Firebase Identity Toolkit and derives the UID server-side.
- The Pages project must bind the Durable Object namespace as `DRMCQ_DEVICE_REGISTRY`. Device operations are routed to one Durable Object per Firebase UID.
- The Durable Object stores SHA-256 hashes of device credentials, never the raw credentials. It does not store IP addresses or hardware serial numbers.
- A registered device may list devices and remove another registered device. It cannot remove itself through this endpoint.
- Each account has a hard limit of two records. Registration decisions use synchronous SQLite transactions, so simultaneous requests cannot both claim the last slot.
- The public Worker exposes only `/health`; management requests are accepted through the Durable Object binding, not the Worker URL.

## Preview Worker (safe default)

The default `wrangler.jsonc` targets the separate Worker name `drmcq-device-registry-preview`, so a plain deploy command does not deploy the production Worker.

```sh
npm install
npx wrangler login
npx wrangler deploy
```

After deploying the preview Worker, open the DrMCQ **Pages project → Settings → Bindings → Add → Durable Object** and add:

- Variable name: `DRMCQ_DEVICE_REGISTRY`
- Durable Object namespace: `UserDeviceRegistry` exported by `drmcq-device-registry-preview`

Configure this binding for the **Preview** environment only for now. Verify that `FIREBASE_API_KEY` is available in the Pages Preview environment, because the Pages function uses it to validate Firebase ID tokens. Redeploy the Pages preview for the binding to take effect.

## Production Worker (do not deploy until preview passes and production is approved)

`wrangler.production.jsonc` targets the separate Worker name `drmcq-device-registry`. It has its own Durable Object namespace, separate from preview.

```sh
npx wrangler deploy --config wrangler.production.jsonc
```

Do not run that production command until preview testing is complete and production deployment is explicitly approved. Later, bind `DRMCQ_DEVICE_REGISTRY` in the Pages **Production** environment to the namespace exported by `drmcq-device-registry`; keep the Preview binding attached to `drmcq-device-registry-preview` so testing cannot affect live users.

## Frontend integration (implemented on the feature branch)

The DrMCQ sign-in flow now stores a random 256-bit browser credential in local storage under a Firebase-UID-specific key and sends it to `/api/devices`. The app remains behind the access gate until the device registry confirms registration. The account panel lists devices and allows the current trusted device to remove the other device. Removing a device records a credential tombstone so the same saved credential cannot immediately register again.

The built-in AI endpoint also checks the device registry; the browser sends the `X-DrMCQ-Device-Credential` header. A revoked or unregistered browser cannot use the built-in AI endpoint.

This is still a preview-stage integration. The existing Firestore client rules allow direct reads of published question-bank data, and a determined user with browser developer-tools may tamper with client-side UI checks. Do not claim the feature is a complete server-side firewall for all direct Firebase requests until question-bank access and any other protected data operations are made to enforce device registration server-side. Validate the intended threat model before production release.

## API contract (same-origin Pages endpoint)

All calls use `Authorization: Bearer <Firebase ID token>` and `X-DrMCQ-Device-Credential: <random 32-byte base64url credential>`.

- `GET /api/devices` lists devices only if the current browser is registered.
- `POST /api/devices` with `{"action":"register","label":"Chrome on Windows"}` registers a device if a slot is available.
- `POST /api/devices` with `{"action":"remove","deviceId":"<other device ID>"}` removes another device only when the caller is already registered.

The frontend must create each device credential using 32 cryptographically random bytes, encode it as base64url, and persist it per browser installation. Logging out must not delete it or release the registered slot. Clearing browser data makes that browser look like a new device; the other registered device can remove the stale record.

## Checks

```sh
npm install
npm run check
node --check ../functions/api/devices.js
```

This backend work does not alter the visible interface and does not authorize production deployment. The next step is to integrate the frontend sign-in flow and device-management UI, then test registration, rejection of a third device, removal, revocation, and logout behavior on a preview deployment.
