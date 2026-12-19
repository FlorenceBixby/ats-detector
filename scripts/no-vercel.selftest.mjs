// Tests for no-vercel.mjs. Each case is a small git repo in a temp folder. Run: node scripts/no-vercel.selftest.mjs
// (Not named *.test.mjs, so a repo's own test runner doesn't pick it up.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "no-vercel.mjs");

// Inside a git hook, GIT_DIR and friends would point these commands at the real repo.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));

/** Commits `files` (path -> text or JSON) to a new repo and runs the check there. `untracked` files are not added. */
function run(files, untracked = {}, extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), "no-vercel-"));
  const write = all => {
    for (const [path, body] of Object.entries(all)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), typeof body === "string" ? body : JSON.stringify(body, null, 2));
    }
  };
  try {
    mkdirSync(join(dir, "scripts"));
    copyFileSync(script, join(dir, "scripts/no-vercel.mjs"));
    write(files);
    execFileSync("git", ["init", "-q"], { cwd: dir, env });
    execFileSync("git", ["add", "-A", "-f"], { cwd: dir, env });
    write(untracked);
    const result = spawnSync(process.execPath, ["scripts/no-vercel.mjs"], { cwd: dir, env: { ...env, ...extraEnv }, encoding: "utf8" });
    return { code: result.status, out: result.stdout + result.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
function fails(files, ...says) {
  const { code, out } = run(files);
  assert.equal(code, 1, `should fail: ${JSON.stringify(files)}\n${out}`);
  for (const text of says) assert.ok(out.includes(text), `should say "${text}":\n${out}`);
}
function passes(files, untracked) {
  const { code, out } = run(files, untracked);
  assert.equal(code, 0, `should pass: ${JSON.stringify(files)}\n${out}`);
  return out;
}
const workflow = run => ({ ".github/workflows/x.yml": `on: push\njobs:\n  a:\n    steps:\n      - run: ${run}\n      - run: echo done\n` });

test("every banned package fails in package.json, and look-alikes pass", () => {
  const bad = ["next", "@next/env", "vercel", "@vercel/og", "@vercel/analytics", "ai", "@ai-sdk/anthropic", "swr", "turbo", "@turbo/gen", "turbo-ignore",
    "create-turbo", "geist", "@fontsource/geist-sans", "v0", "v0-sdk", "create-next-app", "eslint-config-next", "eslint-plugin-next", "styled-jsx", "streamdown",
    "@streamdown/code", "remend", "rehype-harden", "@cloudflare/next-on-pages", "@opennextjs/cloudflare", "@cloudflare/ai-chat", "workers-ai-provider", "ms", "arg"];
  const { code, out } = run({ "package.json": { dependencies: Object.fromEntries(bad.map(name => [name, "1"])) } });
  assert.equal(code, 1);
  for (const name of bad) assert.ok(out.includes(`package.json: package ${name} (dependencies). Use instead: `), name);
  const good = ["agents", "nextgen", "next-themes-like", "ai-gateway", "turbo-stream", "turbolinks", "@vercelish/x", "swrl", "@cloudflare/vite-plugin", "msgpack", "args"];
  passes({ "package.json": { dependencies: Object.fromEntries(good.map(name => [name, "1"])) } });
});

test("every section, alias and override in any package.json is read", () => {
  for (const section of ["devDependencies", "optionalDependencies", "peerDependencies"])
    fails({ "deep/er/package.json": { [section]: { swr: "2" } } }, `deep/er/package.json: package swr (${section})`);
  fails({ "package.json": { bundledDependencies: ["swr"] } }, "package swr");
  fails({ "package.json": { dependencies: { framework: "npm:next@15.5.0" } } }, "package next");
  fails({ "package.json": { dependencies: { env: "npm:@next/env@15.5.0" } } }, "package @next/env");
  fails({ "package.json": { dependencies: { tool: "github:vercel/next.js" } } }, "package @vercel/(GitHub)");
  fails({ "package.json": { dependencies: { tool: "https://registry.npmjs.org/next/-/next-15.5.0.tgz" } } }, "package next");
  for (const overrides of [{ next: "15" }, { "next@>=14": "15" }, { agents: { ai: "6" } }, { x: "npm:swr@2" }]) fails({ "package.json": { overrides } }, "(overrides)");
  fails({ "package.json": { resolutions: { "**/next": "15" } } }, "package next");
  fails({ "package.json": { resolutions: { "foo/swr": "2" } } }, "package swr");
  fails({ "package.json": { pnpm: { overrides: { "foo@1>next": "15" } } } }, "package next");
  fails({ "package.json": { imports: { "#x": "swr" } } }, "package swr");
  fails({ "package.json": "{ broken" }, "unreadable");
});

test("an optional peer that isn't installed passes; a required or installed one fails", () => {
  const peer = { peerDependencies: { ai: "6" }, peerDependenciesMeta: { ai: { optional: true } } };
  passes({ "package.json": peer });
  passes({ "package-lock.json": { lockfileVersion: 3, packages: { "": {}, "node_modules/agents": { version: "0.33.0", ...peer } } } });
  fails({ "package.json": { peerDependencies: { ai: "6" } } }, "package ai");
  fails({ "package-lock.json": { lockfileVersion: 3, packages: { "node_modules/agents": peer, "node_modules/ai": { version: "6.0.0", peer: true, optional: true } } } }, "package ai");
});

test("ms and arg pass when another package brings them in or pins them", () => {
  passes({
    "package.json": { dependencies: { debug: "4" }, overrides: { ms: "2.1.3" } },
    "package-lock.json": { lockfileVersion: 3, packages: { "": { dependencies: { debug: "4" } }, "node_modules/ms": { version: "2.1.3" }, "node_modules/arg": { version: "5" } } },
  });
  fails({ "package.json": { dependencies: { short: "npm:ms@2" } } }, "package ms");
});

test("lockfiles are read at any depth, in every format", () => {
  fails({ "package-lock.json": { lockfileVersion: 3, packages: { "node_modules/a/node_modules/@next/env": { version: "15" } } } }, "package @next/env (node_modules/a/node_modules/@next/env)");
  fails({ "package-lock.json": { packages: { "node_modules/@next/swc-linux-x64-gnu": {} } } }, "package @next/swc-* (node_modules/@next/swc-linux-x64-gnu)");
  fails({ "app/package-lock.json": { packages: { "node_modules/alias": { name: "next", version: "15" } } } }, "app/package-lock.json: package next");
  fails({ "package-lock.json": { packages: { "node_modules/alias": { resolved: "https://registry.npmjs.org/@vercel/og/-/og-1.0.0.tgz" } } } }, "package @vercel/og");
  fails({ "package-lock.json": { lockfileVersion: 1, dependencies: { a: { version: "1", dependencies: { swr: { version: "2" } } } } } }, "package swr");
  fails({ "npm-shrinkwrap.json": { packages: { "node_modules/swr": {} } } }, "package swr");
  fails({ "yarn.lock": '# yarn lockfile v1\n\n"@next/env@15.5.0":\n  version "15.5.0"\n' }, "package @next/env");
  fails({ "yarn.lock": 'x@^1, "framework@npm:next@15":\n  version "15.5.0"\n' }, "package next");
  fails({ "yarn.lock": '"swr@npm:^2.0.0":\n  version: 2.0.0\n  resolution: "swr@npm:2.0.0"\n' }, "package swr");
  fails({ "pnpm-lock.yaml": "lockfileVersion: '9.0'\n\npackages:\n\n  '@next/env@15.5.0':\n    resolution: {integrity: x}\n\n  swr@2.0.0(react@19.0.0):\n    resolution: {}\n" }, "package @next/env", "package swr");
  fails({ "pnpm-lock.yaml": "packages:\n\n  /next/15.5.0_react@19:\n    dev: false\n" }, "package next");
  fails({ "bun.lock": '{\n  "packages": {\n    "a/x": ["swr@2.0.0", "", {}, "sha"],\n  },\n}\n' }, "package swr");
  fails({ "bun.lock": { packages: { fw: ["fw@github:vercel/next.js#abc", {}] } } }, "package @vercel/(GitHub)");
  fails({ "pnpm-lock.yaml": "packages:\n\n  foo@https://codeload.github.com/vercel/next.js/tar.gz/abc:\n    resolution: {}\n" }, "package @vercel/(GitHub)");
  passes({ "package-lock.json": { packages: { "node_modules/ai": { resolved: "packages/ai", link: true }, "packages/ai": { version: "1.0.0" } } } });
  fails({ "bun.lockb": "binary" }, "unreadable");
  fails({ "deno.lock": { version: "4", npm: { "swr@2.0.0_react@19": {} } } }, "package swr");
  passes({
    "yarn.lock": '"nextgen@npm:^15.0.0":\n  resolution: "nextgen@npm:15.0.0"\n  dependencies:\n    ms: 2\n',
    "pnpm-lock.yaml": "packages:\n\n  ms@2.1.3:\n    resolution: {}\n\n  agents@0.33.0:\n    peerDependencies:\n      ai: ^6\n",
  });
});

test("tracked config and output fail; ignored and untracked ones pass", () => {
  for (const file of ["vercel.json", ".vercelignore", "turbo.json", "site/next.config.mjs", "next.config.ts", "next-env.d.ts", "a/.vercel/output/config.json", "public/fonts/Geist-Variable.woff2", "public/GeistMono[wght].ttf"])
    fails({ [file]: "{}" }, file);
  passes({ ".gitignore": ".vercel\n.next/\nvercel.json\n" }, { "vercel.json": "{}", ".vercel/project.json": "{}" });
});

test("imports of banned packages fail in every form", () => {
  for (const line of ["import Link from 'next/link'", 'import type { Metadata } from "next";', 'import {\n  a,\n  b,\n} from "swr"', 'import "geist/font"', 'export * from "ai"', 'const x = await import("@vercel/og")',
    "const x = require('next/server');", "const x = import(/* webpackIgnore: true */ 'swr')", '/** @type {import("next").NextConfig} */', '/// <reference types="next" />', 'a();import{a as b}from"swr";', "/* banner */ import a from 'swr'", "import ms from 'ms'", "import {\n  a, // it's here\n  b\n} from 'swr'", "const re = /['\"]/; import('swr')", 'const u = "https://x"; require("swr")',
    'export const f = s => /[/*]/.test(s);\nimport a from "swr"\n/* z */', 'function f(s){ return /^\\/*$/.test(s) }\nconst a = require("swr")\n/** doc */', 'const f=u=>/^https?:\\/\\//.test(u)?u:require("swr")',
    "<p>Don't</p><input accept='image/*' />\nconst a = require(\"swr\")\n/** doc */", "const f = s => /`/.test(s);\nconst u = `x/*`;\nimport a from 'swr'\n/* z */"])
    fails({ "src/a.tsx": line + "\n" }, "src/a.tsx: import ", "(line ");
  fails({ "public/index.html": '<script type="module">import useSWR from "swr"</script>' }, "import swr");
  fails({ "public/index.html": '<script src="https://unpkg.com/@vercel/analytics@1/dist/x.js"></script>' }, "import @vercel/analytics");
  fails({ "public/index.html": "<script src=//va.vercel-scripts.com/v1/script.js></script>" }, "Vercel analytics");
  fails({ "a.scss": "@import url(//fonts.googleapis.com/css2?family=Geist);" }, "font Geist");
  fails({ "public/index.html": '<script type="module">\nimport x from "https://esm.sh/swr@2"</script>' }, "import swr");
  fails({ "a.css": '@import "geist/style.css";' }, "import geist");
  fails({ "a.scss": "@import '~geist/font.css';" }, "import geist");
  fails({ "a.mdx": "import Link from 'next/link'\n\n# Hi\n" }, "import next");
});

test("Geist fails as a font, however it is asked for", () => {
  for (const [file, text] of [["a.css", "body { font-family: Inter, 'Geist', sans-serif }"], ["a.css", "* { font-family: Geist }"], ["a.css", "#main { font-family: Geist Mono }"], ["a.css", ":root { --font-sans: var(--font-geist-sans); }"],
    ["a.css", "p { font: 12px/1.5 GeistMono, monospace }"], ["a.css", "@font-face { src: url('/fonts/Geist-Regular.woff2') }"], ["a.html", '<link href="https://fonts.googleapis.com/css2?family=Inter&family=Geist+Mono:wght@400&display=swap" rel="stylesheet">'],
    ["a.svg", '<text font-family="Geist, sans-serif">x</text>'], ["a.jsx", "<p style={{ fontFamily: 'Geist' }} />"], ["tailwind.config.js", 'export default { theme: { fontFamily: { sans: ["Inter"],\n mono: ["Geist Mono"] } } }'],
    ["a.tsx", 'ctx.font = "12px Geist"'], ["a.tsx", '<p className="font-[Geist]" />'],
    ["astro.config.mjs", 'export default { fonts: [{ provider: fontProviders.google(), name: "Geist", cssVariable: "--font-body" }] }'], ["og.ts", "new ImageResponse(x, { fonts: [{ name: 'Geist Mono', data }] })"],
    ["a.css", ":root { --sans: 'Geist' }"], ["a.html", '<p style="font-family:&quot;Geist&quot;">'], ["a.ts", 'import { Geist, Inter } from "next/font/google"']])
    fails({ [file]: text }, `${file}: font Geist (line `);
});

test("Vercel analytics scripts fail", () => {
  for (const url of ["https://va.vercel-scripts.com/v1/script.js", "/_vercel/insights/script.js", "/_vercel/speed-insights/script.js", "https://vitals.vercel-insights.com/v1/vitals"])
    fails({ "index.html": `<script defer src="${url}"></script>` }, "index.html: Vercel analytics (line 1)");
});

test("commands that run or install banned tools fail in workflows", () => {
  for (const [command, name] of [["vercel deploy --prod", "vercel"], ["npx vercel@latest pull --yes", "vercel"], ["npx -y @cloudflare/next-on-pages", "@cloudflare/next-on-pages"], ["pnpm dlx turbo run build", "turbo"],
    ["npm exec -- next build", "next"], ["NODE_ENV=production npx next build", "next"], ["npm i -g vercel", "vercel"], ["npm create next-app@latest", "create-next-app"], ["npm --prefix app install swr", "swr"], ["bash -c 'next build'", "next"],
    ["./node_modules/.bin/next build", "next"], ["node node_modules/next/dist/bin/next build", "next"], ["npm ci && (cd app; v0 add x)", "v0"], ["npx --package=vercel -- foo", "vercel"],
    ['|\n          npm ci\n          URL="$(npx vercel deploy)"\n          echo "$URL"', "vercel"], ["|\n          if true; then\n            npx \\\n              turbo build\n          fi", "turbo"], [">-\n          npx\n          turbo build", "turbo"],
    ['"npx vercel deploy --prod" # ship', "vercel"], ['"npm ci &&\n          npx vercel deploy"', "vercel"], ["VERCEL_ORG_ID=${{ secrets.ORG }} npx vercel deploy", "vercel"], ["bun --bun run next dev", "next"], ["yarn run next build", "next"],
    ["dotenv -e .env -- next build", "next"], ["yarn workspace web add next", "next"], ["sudo -u me vercel", "vercel"], ["timeout 60 vercel deploy", "vercel"], ["npm i foo@github:vercel/next.js", "@vercel/(GitHub)"], ["\n          npx vercel", "vercel"], ["node -r dotenv/config node_modules/next/dist/bin/next dev", "next"], ["npx vercel>log", "vercel"], ["'>log npx vercel'", "vercel"], ["npm ci 2>&1 | tee log && npx vercel 2>&1", "vercel"], ["URL=$((npx vercel deploy) | tail -1)", "vercel"], ['echo "$((1 + 2)) $(npx vercel)"', "vercel"], ["bash node_modules/.bin/next build", "next"], ["deploy() { npx vercel; }", "vercel"], ["doppler run -- npx vercel", "vercel"], ["bash -ec 'npx vercel'", "vercel"], ["case $X in next) npx turbo build;; esac", "turbo"]])
    fails(workflow(command), `runs ${name} (line 5)`);
  fails({ ".github/workflows/x.yml": "jobs:\n  a:\n    steps:\n      - uses: amondnet/vercel-action@v25\n" }, "action amondnet/vercel-action (line 4)");
  fails({ ".github/workflows/x.yml": "jobs:\n  a:\n    steps:\n      - { name: Ship, run: npx vercel deploy --prod }\n" }, "runs vercel (line 4)");
  fails({ ".github/workflows/x.yml": "jobs:\n  run:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v5\n      - run: npm ci\n      - run: npx vercel deploy\n" }, "runs vercel (line 7)");
  fails({ ".github/workflows/x.yml": "jobs:\r\n  a:\r\n    steps:\r\n      - name: Ship\r\n        run: |\r\n          npx vercel deploy\r\n" }, "runs vercel (line 5)");
});

test("commands that run banned tools fail in package.json scripts", () => {
  for (const command of ["next dev --turbopack", "PORT=1 next start", "npm run x && next build", 'concurrently "wrangler dev" "next dev"', "yarn next build", "cross-env A=1 next build"])
    fails({ "package.json": { scripts: { go: command } } }, "package.json: script go runs next");
});

test("commands that only mention the words pass", () => {
  for (const command of ["npm ci --prefix ai", "npm install -w ai zod", "pnpm install --filter ai", "bun install --cwd next", "npm i --tag next react", "|\n          case $T in\n            next|vercel) echo hi;;\n          esac",
    "names=(next vercel)", "'[[ $x =~ ^(next|vercel)$ ]] && echo no'", "command -v vercel && exit 1", "test -d node_modules/next", "rm -rf node_modules/next", "concurrently --names next 'wrangler dev'", "./scripts/next", "bash scripts/bump.sh next", "echo $((next + 1))", 'echo "$((next + 1))"', "echo hi > next", "bin/next", "pnpm ai", "npx wrangler pages deploy .vercel/output/static"])
    passes({ ...workflow(command), "package.json": { scripts: { ai: "node ai.mjs" } } });
  passes({ ".github/workflows/x.yml": "# If it fails, run: npx vercel\njobs:\n  a:\n    steps:\n      - name: Merge, run: next\n" });
  passes({ ".github/workflows/x.yml": "jobs:\n  a:\n    uses: ./.github/workflows/no-vercel.yml\n  b:\n    steps:\n      - name: py\n        run: |\n          next(iter(x))\n        shell: python\n      - shell: python\n        run: next(iter(x))\n" });
});

test("text in comments and on show passes", () => {
  passes({
    "src/a.tsx": "const run = x; // replaces import('next/dynamic')\n/*\nimport Link from 'next/link'\n*/\nf(); // was va.vercel-scripts.com\n",
    "a.css": "/*\n  body { font-family: 'Geist'; }\n*/\np { font-family: Inter; /* was Geist */ }\n",
    "a.html": "<!--\n<script src='https://va.vercel-scripts.com/x.js'></script>\n-->\n<pre>\nimport a from 'next'\n</pre>\n<script>let a = 1</script>\n<pre>\nimport a from 'next'\n</pre>",
    "a.py": "x = next(it)  # next\n# font-family: Geist\n", "a.mdx": "Text\n\n```js\nimport Link from 'next/link'\n```\n",
  });
});

test("it can't be misled by a git hook's settings, and a tracked file that is missing fails", () => {
  const { code, out } = run({ "package.json": { dependencies: { swr: "2" } } }, {}, { GIT_DIR: "/nowhere", GIT_INDEX_FILE: "/nowhere/index", GIT_WORK_TREE: "/" });
  assert.equal(code, 1);
  assert.ok(out.includes("package swr"), out);
  assert.notEqual(run({ "package.json": {} }, {}, { PATH: "/nowhere" }).code, 0); // no git
});

test("ordinary uses of the words pass", () => {
  passes({
    "README.md": "Don't use next, Vercel, `ai`, swr or Geist.\n```js\nimport Link from 'next/link'\n```\nDeploy on https://vercel.com with `npx vercel`.\n",
    "docs/vercel.json.md": "vercel.json",
    "src/a.ts": [
      'import { next } from "./next";', 'import ai from "../ai/index.js";', 'import x from "@/ai/prompts";', 'import { Agent } from "agents";', 'const next = iterator.next(); let swr = "stale-while-revalidate", ai = env.AI, turbo = true, arg = 1, ms = 5;',
      'button.textContent = "next"; emit("ai", next); const from = "next"; const v0 = [0, 0];', "// Never import from 'next' or require('swr').", " * import from 'next' is banned", "/* no va.vercel-scripts.com here */",
      'const author = "Geist"; const title = "Der Geist";', 'const env = "vercel"; list.from("next"); Array.from("ai");',
    ].join("\n"),
    "a.css": ".next { color: red } .ai::after { content: 'next' } /* Geist is banned */ .zeitgeist { font-family: Poltergeist, Zeitgeist }\n/* font-family: Geist */\n.card { font-family: Inter; } .geist { color: red }",
    "index.html": '<a rel="next" class="next ai turbo" href="/next">next</a><link rel="next" href="/v0"><!-- vercel -->',
    ...workflow('|\n          # vercel deploy\n          echo "next step: vercel deploy"; echo next && npm run next\n          git commit -m "next: drop turbo"\n          npx wrangler pages deploy .vercel/output/static\n          ls | grep -E "(next|vercel)/"\n          cat <<EOF\n          next build\n          EOF\n          for next in a b; do echo "$next"; done'),
    "package.json": { name: "next-level", keywords: ["ai", "vercel"], scripts: { next: "node next.js", ai: "node ai.mjs", dev: "npm run next", "pages:build": "echo turbo" }, dependencies: { agents: "^0.33.0" } },
  });
});

test("an exception covers one item in one file, and has to go when the item does", () => {
  const list = allow => ({ "scripts/no-vercel.exceptions.json": { allow } });
  const pkg = { "package.json": { scripts: { build: "next build" }, dependencies: { next: "15" } } };
  const allow = { "package.json": ["package next", "script build runs next"] };
  assert.match(passes({ ...pkg, ...list(allow) }), /2 known exception/);
  passes({ "package.json": { scripts: { build: "next build" }, dependencies: { next: "99" } }, ...list(allow) }); // an update to next still passes
  fails({ ...pkg, ...list({ "package.json": ["package next"] }) }, "script build runs next");
  fails({ ...pkg, "app/package.json": { dependencies: { next: "15" } }, ...list(allow) }, "app/package.json: package next");
  fails({ "package.json": { dependencies: { next: "15" } }, ...list(allow) }, '"script build runs next" is listed in no-vercel.exceptions.json but is gone');
  fails({ ...list(allow) }, "is gone");
  assert.notEqual(run({ "scripts/no-vercel.exceptions.json": "{ broken" }).code, 0);
});

test("a skipped path is neither read nor named; a top-level folder can't be skipped", () => {
  const skip = paths => ({ "scripts/no-vercel.exceptions.json": { skip: paths } });
  const files = { "data/sealed/package.json": { dependencies: { swr: "2" } }, "data/open.css": "" };
  const out = passes({ ...files, ...skip(["data/sealed"]) });
  assert.ok(!out.includes("package.json"));
  fails(files, "package swr");
  for (const path of ["data", ".", "", "/data/sealed", "data/../x", "data/*"]) assert.notEqual(run({ ...files, ...skip([path]) }).code, 0, path);
});
