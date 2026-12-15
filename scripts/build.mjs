import { build } from "esbuild";
import { optimize } from "svgo";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const generated = path.join(dist, "assets", "build");
const publicFiles = [
  "index.html", "about.html", "privacy.html", "terms.html", "offline.html", "manifest.webmanifest", "json-import-worker.js",
  "_headers", "sw.js", "curriculum.json", "service-worker-register.js", "functions", "assets", "payment-qr"
];

await rm(dist, { recursive: true, force: true });
await mkdir(generated, { recursive: true });
for (const entry of publicFiles) {
  await cp(path.join(root, entry), path.join(dist, entry), { recursive: true });
}

async function optimizeSvgDirectory(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) await optimizeSvgDirectory(file);
    else if (entry.isFile() && entry.name.toLowerCase().endsWith(".svg")) {
      const source = await readFile(file, "utf8");
      const result = optimize(source, { path: file, multipass: true, plugins: ["preset-default"] });
      await writeFile(file, result.data);
    }
  }
}
await optimizeSvgDirectory(path.join(dist, "assets"));

const result = await build({
  absWorkingDir: root,
  entryPoints: {
    app: "app.js",
    "firebase-auth": "firebase-auth.js",
    "payments-loader": "payments-loader.js",
    "app-styles": "styles.css"
  },
  outdir: generated,
  entryNames: "[name]-[hash]",
  chunkNames: "chunks/[name]-[hash]",
  bundle: true,
  splitting: true,
  format: "esm",
  target: ["es2022"],
  minify: true,
  treeShaking: true,
  sourcemap: false,
  metafile: true,
  external: ["https://www.gstatic.com/*"]
});

const outputs = result.metafile.outputs;
const entryFile = name => {
  const item = Object.entries(outputs).find(([file, meta]) => meta.entryPoint === name);
  if (!item) throw new Error("Missing generated entry: " + name);
  return "./" + path.relative(dist, path.join(root, item[0])).split(path.sep).join("/");
};
let html = await readFile(path.join(dist, "index.html"), "utf8");
const stylesLinkPattern = /<link\s+rel=["']stylesheet["']\s+href=["']\.\/styles\.css(?:\?[^"']*)?["']\s*>/i;
if (!stylesLinkPattern.test(html)) throw new Error("index.html must reference styles.css exactly once.");
html = html.replace(stylesLinkPattern, '<link rel="stylesheet" href="' + entryFile("styles.css") + '">');
const appScriptPattern = /<script\s+type=["']module["']\s+src=["']\.\/app\.js(?:\?[^"']*)?["']\s*>\s*<\/script>/i;
if (!appScriptPattern.test(html)) throw new Error("index.html must reference app.js exactly once.");
html = html.replace(appScriptPattern, '<script type="module" src="' + entryFile("app.js") + '"></script>');
const authScriptPattern = /(<script\b[^>]*\bsrc=["'])\.\/firebase-auth\.js(?:\?[^"']*)?(["'][^>]*><\/script>)/i;
if (!authScriptPattern.test(html)) throw new Error("index.html must reference firebase-auth.js exactly once.");
html = html.replace(authScriptPattern, "$1" + entryFile("firebase-auth.js") + "$2");
html = html.replace('<script src="./payments-loader.js"></script>',
  '<script type="module" src="' + entryFile("payments-loader.js") + '"></script>');
await writeFile(path.join(dist, "index.html"), html);

const precache = new Set();
const addStaticDependencies = output => {
  if (precache.has(output)) return;
  precache.add(output);
  for (const dependency of outputs[output]?.imports || []) {
    if (dependency.kind === "dynamic-import") continue;
    addStaticDependencies(path.posix.normalize(path.posix.join(path.posix.dirname(output), dependency.path)));
  }
};
for (const [file, meta] of Object.entries(outputs)) {
  if (meta.entryPoint) addStaticDependencies(file);
}
const appShell = [
  "/", "/index.html", "/about.html", "/privacy.html", "/terms.html", "/offline.html", "/manifest.webmanifest", "/curriculum.json",
  ...[...precache].map(file => "/" + path.relative(dist, path.join(root, file)).split(path.sep).join("/"))
];
const swPath = path.join(dist, "sw.js");
let sw = await readFile(swPath, "utf8");
sw = sw.replace(/const APP_SHELL = \[[\s\S]*?\];/,
  "const APP_SHELL = " + JSON.stringify([...new Set(appShell)]) + ";");
await writeFile(swPath, sw);

console.log("DrMCQ production build complete: " + Object.keys(outputs).length + " hashed JavaScript files.");
