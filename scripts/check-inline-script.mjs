import fs from "node:fs";
import vm from "node:vm";
import { spawnSync } from "node:child_process";

const html = fs.readFileSync("index.html", "utf8");
const app = fs.readFileSync("app.js", "utf8");
new vm.Script(app, { filename: "app.js" });
for (const file of ["app.js", "exam-mode.js", "admin-tools.js", "payments-loader.js", "firebase-auth.js", "runtime.js", "json-import-worker.js"]) {
  const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (result.status !== 0) throw new Error("Syntax check failed for " + file + ": " + (result.stderr || result.stdout));
}

let checked = 0;
for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
  const attributes = match[1] || "";
  const source = match[2] || "";
  if (/\bsrc\s*=/.test(attributes)) continue;
  if (/\btype\s*=\s*["']application\/json["']/i.test(attributes)) continue;
  new vm.Script(source, { filename: "index.html:inline-script-" + (++checked) });
}
if (!checked) console.log("No inline JavaScript scripts remain; app.js syntax checked separately.");
console.log(`Checked syntax for ${checked} inline JavaScript script(s).`);
