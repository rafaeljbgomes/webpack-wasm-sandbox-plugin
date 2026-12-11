// Corruption campaign in Chrome: same configurations and seeds as
// run-campaign.mjs, one fresh page per trial, 15 s timeout.
//   node eval-memsafety/browser/build.cjs && (cd <repo> && npm run build:bundles)
//   node eval-memsafety/browser/run-campaign-browser.mjs [trialsPerConfig]
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(new URL("../../eval-case-mlp/package.json", import.meta.url));
const { chromium } = require("playwright-core");
const here = path.dirname(new URL(import.meta.url).pathname);
const repo = path.resolve(here, "..", "..");
const N = Number(process.argv[2] ?? 100);
const TIMEOUT_MS = 15000;
const configs = [];
for (const victim of ["strip-ansi", "lodash", "marked"])
  for (const bytes of [1, 16, 256, 4096, "all"])
    for (let i = 0; i < (bytes === "all" ? Math.max(5, N / 5) : N); i++) configs.push({ victim, bytes, seed: 1000 * configs.length + 7 });

const types = { ".js": "text/javascript", ".wasm": "application/wasm", ".html": "text/html" };
const server = http.createServer((req, res) => {
  let f;
  if (req.url === "/") { res.setHeader("content-type", "text/html"); return res.end('<!doctype html><script src="/dist/ms.js"></script>'); }
  if (req.url.startsWith("/dist/")) f = path.join(here, "dist", req.url.slice(6));
  else if (req.url.startsWith("/libs/")) f = path.join(repo, "dist", req.url.slice(6));
  if (!f || !fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
  res.setHeader("content-type", types[path.extname(f)] ?? "application/octet-stream");
  res.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ channel: "chrome", headless: true });
const version = browser.version();

async function runOne(cfg) {
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.__ms, null, { timeout: 10000 });
    return await Promise.race([
      page.evaluate((c) => window.__ms.runTrial(c), cfg),
      new Promise((r) => setTimeout(() => r({ ...cfg, aWorst: "hang", bOk: null, hostOk: null }), TIMEOUT_MS)),
    ]);
  } catch (e) {
    return { ...cfg, aWorst: "page-error", error: String(e?.message ?? e).slice(0, 200) };
  } finally { await ctx.close().catch(() => {}); }
}
const results = []; let next = 0;
await Promise.all(Array.from({ length: 4 }, async () => { while (next < configs.length) results.push(await runOne(configs[next++])); }));
const summary = {};
for (const r of results) {
  const s = (summary[`${r.victim}|${r.bytes}`] ??= { trials: 0, A: {}, bOk: 0, hostOk: 0, bMemUnchanged: 0, warmFail: 0 });
  s.trials++; s.A[r.aWorst] = (s.A[r.aWorst] ?? 0) + 1;
  if (r.bOk) s.bOk++; if (r.hostOk) s.hostOk++; if (r.bMemoryUnchanged) s.bMemUnchanged++;
  if (r.warmA === false || r.warmB === false) s.warmFail++;
}
const out = { chrome: version, trialsPerConfig: N, timeoutMs: TIMEOUT_MS, summary, results };
fs.writeFileSync(path.join(here, "campaign-results-chrome.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ chrome: version, summary }, null, 1));
await browser.close(); server.close();
