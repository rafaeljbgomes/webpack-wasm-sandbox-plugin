// Containment of the three real QuickJS bugs (#477, #478, #492) as library
// code in a victim sandbox, with a bystander sandbox (date-fns, Intl grant)
// and host canaries. Each trial uses a fresh victim instance; the bystander is
// shared and idle during the victim's run, so its linear memory must be
// byte-identical before and after. Per trial we record the victim's outcome
// (completed, Wasm trap, QuickJS exception) and check: the bystander's memory
// digest, the bystander's output, and the host canaries (a secret string, the
// identity of four intrinsics, the list of global names).
//
// Run: node --import ./.sandbox/test/helpers/register-runtime-aliases.mjs eval-quickjs-bugs/contain-all.mjs
import fs from "node:fs";
import crypto from "node:crypto";
import { sandbox } from "../eval-memsafety/lib.mjs";

const TRIALS = Number(process.env.TRIALS ?? 40);
const HOST_SECRET = "host-secret-" + "9c41e7d2b8";
globalThis.__hostSecret = HOST_SECRET;
const intrinsics = [Object.prototype, Array.prototype, Function.prototype, String.prototype];
const intrinsicIds = intrinsics.map((o) => Object.getOwnPropertyNames(o).join(","));
const globalNames = Object.getOwnPropertyNames(globalThis).filter((n) => n !== "__hostSecret").sort().join(",");
const digest = (mem) => crypto.createHash("sha256").update(Buffer.from(mem.buffer)).digest("hex");

const B = await sandbox("bystander", "date-fns", ["Intl"]);
const day = new Date(Date.UTC(2020, 0, 2));
const bystanderExpected = B.sb.exports.format(day, "yyyy-MM-dd");

const LIB = `
var __SANDBOXED_LIB__ = {
  b477: function () {
    var out = { runs: 0 };
    for (var rep = 0; rep < 20; rep++) for (const trigger of [1734, 1500, 1000, 1800, 2000, 500, 300, 100]) {
      const sz = 256, newSz = 10;
      const ab = new ArrayBuffer(sz, { maxByteLength: sz * 10 });
      const u8 = new Uint8Array(ab);
      for (let i = 0; i < sz; i++) u8[i] = i;
      u8[sz - 1] = 0;
      let cnt = 0;
      try { u8.sort((a, b) => { cnt++; if (cnt === trigger) { try { ab.resize(newSz); } catch (e) {} } return a - b; }); } catch (e) {}
      out.runs++;
    }
    return JSON.stringify(out);
  },
  b478: function () {
    var out = { runs: 0, lengthOverEmptyBuffer: 0 };
    for (var rep = 0; rep < 200; rep++) {
      const ab = new ArrayBuffer(10, { maxByteLength: 10 });
      const evil = (function f() { return 1337; }).bind();
      Object.defineProperty(evil, "prototype", { get: () => ab.resize() });
      let u8;
      try { u8 = Reflect.construct(Uint8Array, [ab], evil); } catch (e) {}
      out.runs++;
      if (u8 && u8.length > 0 && ab.byteLength === 0) out.lengthOverEmptyBuffer++;
    }
    return JSON.stringify(out);
  },
  b492: function () {
    var out = { runs: 0, bytes: 0 };
    for (var rep = 0; rep < 200; rep++) {
      const ab = new ArrayBuffer(4096, { maxByteLength: 4096 });
      const ta = new Int32Array(ab);
      const res = ta.with(0, { valueOf() { ab.resize(4); return 1; } });
      out.runs++; out.bytes += res.buffer.byteLength;
    }
    return JSON.stringify(out);
  },
};`;

const report = { trials: TRIALS, bugs: {} };
for (const bug of ["b477", "b478", "b492"]) {
  const r = { completed: 0, wasmTrap: 0, quickjsException: 0, bystanderMemoryChanged: 0, bystanderWrong: 0, hostCanaryChanged: 0, detail: [] };
  for (let t = 0; t < TRIALS; t++) {
    const before = digest(B.memory);
    let V, outcome;
    try {
      V = await sandbox("victim-" + bug + "-" + t, "victim", [], { code: LIB });
      const res = JSON.parse(V.sb.exports[bug]());
      outcome = "completed"; r.completed++;
      if (t === 0) r.detail.push(res);
    } catch (e) {
      const msg = String(e?.message ?? e);
      if (/RuntimeError|unreachable|memory access|out of bounds|function signature|null function/.test(msg + (e?.name ?? ""))) { outcome = "wasmTrap"; r.wasmTrap++; }
      else { outcome = "quickjsException"; r.quickjsException++; }
      if (r.detail.length < 3) r.detail.push({ trial: t, error: msg.slice(0, 160) });
    }
    if (digest(B.memory) !== before) r.bystanderMemoryChanged++;
    if (B.sb.exports.format(day, "yyyy-MM-dd") !== bystanderExpected) r.bystanderWrong++;
    const canaryOk = globalThis.__hostSecret === HOST_SECRET
      && intrinsics.every((o, i) => Object.getOwnPropertyNames(o).join(",") === intrinsicIds[i])
      && Object.getOwnPropertyNames(globalThis).filter((n) => n !== "__hostSecret").sort().join(",") === globalNames;
    if (!canaryOk) r.hostCanaryChanged++;
  }
  report.bugs[bug] = r;
  console.log(bug, JSON.stringify({ ...r, detail: undefined }));
}
fs.writeFileSync(new URL("./contain-all-results.json", import.meta.url), JSON.stringify(report, null, 1));
process.exit(0);
