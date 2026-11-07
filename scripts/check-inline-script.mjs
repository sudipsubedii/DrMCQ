import fs from "node:fs";
import vm from "node:vm";

const html = fs.readFileSync("index.html", "utf8");
const app = fs.readFileSync("app.js", "utf8");
new vm.Script(app, { filename: "app.js" });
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
