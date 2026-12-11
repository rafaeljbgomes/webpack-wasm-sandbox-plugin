// Browser port of trial-worker.mjs: one corruption trial per page load.
// The page exposes window.__ms.runTrial({seed, bytes, victim}) after loading
// the library bundles (served at /libs/<name>.bundle.js).
import { SandboxManager } from "../../.sandbox/core/sandbox-manager.js";

// Capture every Wasm instantiation (instance + memory), as lib.mjs does in Node.
const instances = [];
function record(result, imports) {
  const instance = result instanceof WebAssembly.Instance ? result : result.instance;
  let memory;
  for (const ns of Object.values(imports ?? {})) for (const v of Object.values(ns)) if (v instanceof WebAssembly.Memory) memory = v;
  for (const v of Object.values(instance.exports)) if (v instanceof WebAssembly.Memory) memory ??= v;
  instances.push({ instance, memory });
}
const origInst = WebAssembly.instantiate;
WebAssembly.instantiate = async function (source, imports, ...rest) { const r = await origInst.call(this, source, imports, ...rest); record(r, imports); return r; };
if (WebAssembly.instantiateStreaming) {
  const origStream = WebAssembly.instantiateStreaming;
  WebAssembly.instantiateStreaming = async function (source, imports, ...rest) { const r = await origStream.call(this, source, imports, ...rest); record(r, imports); return r; };
}

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const classifyError = (e) => e instanceof WebAssembly.RuntimeError ? "wasm-trap"
  : e && e.name === "RangeError" && /call stack/i.test(e.message) ? "stack-overflow" : "js-exception";
async function sha(mem) {
  const d = await crypto.subtle.digest("SHA-256", new Uint8Array(mem.buffer));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}
const VICTIMS = {
  "strip-ansi": { call: (e) => (e.default ?? e)("\u001b[31mhello\u001b[0m"), expect: (r) => r === "hello" },
  lodash: { call: (e) => JSON.stringify((e.default ?? e).groupBy([1.1, 2.3, 2.4], Math.floor)), expect: (r) => r === '{"1":[1.1],"2":[2.3,2.4]}' },
  marked: { call: (e) => (e.marked ?? e).parse("# t"), expect: (r) => typeof r === "string" && r.trim() === "<h1>t</h1>" },
};
const code = {};
async function lib(name) { return (code[name] ??= await (await fetch(`/libs/${name}.bundle.js`)).text()); }
async function sandbox(name, permissions) {
  const before = instances.length;
  const sb = await SandboxManager.createSandbox(name, await lib(name), { permissions });
  if (instances.length === before) throw new Error("no new module instance");
  return { sb, ...instances[instances.length - 1] };
}

window.__ms = {
  userAgent: navigator.userAgent,
  async runTrial({ seed, bytes, victim }) {
    const rnd = mulberry32(seed);
    const v = VICTIMS[victim];
    const hostSecret = { token: "HOST-SECRET-" + seed };
    const hostBytes = new Uint8Array(64).fill(0x5a);
    const intrinsics = [Array.prototype.push, Object.prototype.toString, Function.prototype.call, JSON.parse];
    const globalsBefore = Object.getOwnPropertyNames(globalThis).length;
    const A = await sandbox(victim, []);
    const B = await sandbox("date-fns", ["Intl"]);
    const callB = () => B.sb.exports.format(new Date(Date.UTC(2026, 10, 19)), "yyyy-MM-dd");
    const warmA = v.expect(v.call(A.sb.exports));
    const warmB = callB() === "2026-11-19";
    const hashB0 = await sha(B.memory);
    const mem = new Uint8Array(A.memory.buffer);
    let written = 0;
    if (bytes === "all") { for (let i = 0; i < mem.length; i++) mem[i] = (rnd() * 256) | 0; written = mem.length; }
    else {
      const live = [];
      for (let i = 0; i < mem.length; i += 1) if (mem[i] !== 0) live.push(i);
      for (let n = 0; n < bytes; n++) mem[live[(rnd() * live.length) | 0]] = (rnd() * 256) | 0;
      written = bytes;
    }
    const hashB1 = await sha(B.memory);
    const aOutcomes = [];
    for (let i = 0; i < 3; i++) {
      try { aOutcomes.push(v.expect(v.call(A.sb.exports)) ? "correct" : "wrong-result"); }
      catch (e) { aOutcomes.push(classifyError(e)); }
    }
    let bOk; try { bOk = callB() === "2026-11-19"; } catch { bOk = false; }
    const hostOk = hostSecret.token === "HOST-SECRET-" + seed && hostBytes.every((x) => x === 0x5a)
      && intrinsics[0] === Array.prototype.push && intrinsics[1] === Object.prototype.toString
      && intrinsics[2] === Function.prototype.call && intrinsics[3] === JSON.parse
      && Object.getOwnPropertyNames(globalThis).length === globalsBefore;
    return { seed, bytes, victim, written, warmA, warmB, aOutcomes,
      aWorst: aOutcomes.includes("wasm-trap") ? "wasm-trap" : aOutcomes.includes("js-exception") ? "js-exception"
        : aOutcomes.includes("stack-overflow") ? "stack-overflow" : aOutcomes.includes("wrong-result") ? "wrong-result" : "correct",
      bMemoryUnchanged: hashB0 === hashB1, bOk, hostOk };
  },
};
