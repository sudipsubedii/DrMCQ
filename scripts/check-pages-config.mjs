import assert from "node:assert/strict";
import { readFile, access } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const config = JSON.parse(await readFile(new URL("wrangler.preview.jsonc", root), "utf8"));
const preview = config.env?.preview;

assert.equal(config.name, "drmcq", "Wrangler config must target the DrMCQ Pages project.");
assert.equal(config.pages_build_output_dir, undefined, "This reference config must not opt Pages Git deployments into Wrangler source-of-truth mode.");
assert.equal(config.compatibility_date, "2026-10-14", "Keep the current Preview compatibility date.");

assert.ok(preview, "Preview-only bindings must be explicitly declared.");
assert.equal(preview.d1_databases?.length, 1, "Preview must expose exactly one D1 binding.");
assert.deepEqual(preview.d1_databases[0], {
  binding: "DB",
  database_name: "drmcq-preview-db",
  database_id: "baf34f0e-a4d8-4a15-83f5-d1dab3a64699"
}, "DB must point to the existing isolated Preview database.");

assert.equal(preview.ai?.binding, "AI", "Preview Workers AI binding must remain named AI.");
assert.equal(preview.durable_objects?.bindings?.length, 1, "Preview must expose the existing device registry.");
assert.deepEqual(preview.durable_objects.bindings[0], {
  name: "DRMCQ_DEVICE_REGISTRY",
  class_name: "UserDeviceRegistry",
  script_name: "drmcq-device-registry-preview"
}, "Device registry must target the existing Preview Durable Object Worker.");

assert.equal(config.env?.production, undefined,
  "Do not add a production environment binding configuration in the Preview-only branch.");

await Promise.all([
  access(new URL("payment-qr/esewa.png", root)),
  access(new URL("payment-qr/khalti.png", root))
]);

console.log("DrMCQ Preview binding reference and QR assets verified; Cloudflare Pages dashboard remains deployment source of truth.");
