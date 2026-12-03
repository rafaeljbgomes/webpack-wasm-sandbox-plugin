// Builds eval-memsafety/browser/entry.mjs into browser/dist/ms.js (browser bundle).
const path = require("path"); const webpack = require("webpack");
const repo = path.resolve(__dirname, "..", "..");
webpack({
  mode: "production", target: ["web", "es2022"], devtool: false, cache: false,
  context: __dirname, entry: "./entry.mjs",
  output: { filename: "ms.js", path: path.join(__dirname, "dist"), clean: true, publicPath: "/dist/" },
  experiments: { topLevelAwait: true, asyncWebAssembly: true },
  resolve: { modules: [path.join(repo, "node_modules")], fallback: { path: false, fs: false, url: false },
    alias: { "quickjs-emscripten-sync": path.join(repo, "node_modules/quickjs-emscripten-sync/dist/quickjs-emscripten-sync.js") } },
  module: { rules: [{ test: /\.m?js$/, resolve: { fullySpecified: false } }] },
  performance: { hints: false }, stats: "errors-warnings",
}, (e, s) => { if (e) throw e; console.log(s.toString({ all: false, errors: true, warnings: true }) || "ok"); });
