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

const productionConfig = JSON.parse(await readFile(new URL("wrangler.production.jsonc", root), "utf8"));
const production = productionConfig.env?.production;

assert.equal(productionConfig.name, "drmcq", "Production config must target the DrMCQ Pages project.");
assert.equal(productionConfig.pages_build_output_dir, undefined,
  "Reference configuration must not override Cloudflare Pages dashboard deployment settings.");
assert.equal(productionConfig.compatibility_date, "2026-10-14");
assert.ok(production, "Production binding reference must exist.");
assert.deepEqual(production.d1_databases, [{
  binding: "DB",
  database_name: "drmcq-production-db",
  database_id: "58fb15bd-fa1c-42ba-9bc7-1b48bacb8d1b"
}], "Production DB must point to the dedicated Production D1 database.");
assert.notEqual(production.d1_databases[0].database_id, preview.d1_databases[0].database_id,
  "Production and Preview must never share a D1 database.");
assert.equal(production.ai?.binding, "AI", "Production Workers AI binding must be named AI.");
assert.deepEqual(production.durable_objects?.bindings, [{
  name: "DRMCQ_DEVICE_REGISTRY",
  class_name: "UserDeviceRegistry",
  script_name: "drmcq-device-registry"
}], "Production must use the existing Production device-registry Worker, not Preview.");

await access(new URL("migrations/0001_production_ai_library.sql", root));



await Promise.all([
  access(new URL("payment-qr/esewa.png", root)),
  access(new URL("payment-qr/khalti.png", root))
]);

console.log("DrMCQ Preview and Production binding references are isolated and verified; Cloudflare Pages dashboard remains deployment source of truth.");
