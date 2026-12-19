#!/usr/bin/env node
// Fails when something from the Vercel stack is in this repo. The rule: docs/AGENT_RULES.md.
//
//   node scripts/no-vercel.mjs
//
// It reads tracked files only and needs no packages. It is the same file in every repo.
// What a repo already had when the rule arrived is listed in no-vercel.exceptions.json beside
// this file. That list may only get shorter: a new item fails, and so does a listed item that is gone.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------- what is banned

const SITE = "Astro on Cloudflare Workers for a site, or a Vite-based framework such as React Router (with Hono for the API) for an app";
const AI = "the Anthropic SDK (@anthropic-ai/sdk) or Cloudflare's `agents`";
const FONT = "another font, hosted in the repo";
const MARKDOWN = "react-markdown or marked, with a sanitizer";
const TASKS = "npm workspaces and npm scripts";
const HOST = "Cloudflare Workers, with wrangler";
const LINT = "eslint with typescript-eslint";
const ANALYTICS = "Cloudflare Web Analytics";

/** [pattern for the whole package name, what to use instead] */
const BANNED = [
  [/^next$|^@next\/|^create-next-app$|^styled-jsx$|^next-on-pages$|^@cloudflare\/next-on-pages$|^@opennextjs\//, SITE],
  [/^eslint-(config|plugin)-next$/, LINT],
  [/^@vercel\/(analytics|speed-insights)$/, ANALYTICS],
  [/^vercel$|^@vercel\//, HOST],
  [/^ai$|^@ai-sdk\/|^@cloudflare\/ai-chat$|^workers-ai-provider$/, AI],
  [/^swr$/, "the framework's own data loading, or fetch"],
  // turbo-stream is not Vercel's: it belongs to the Remix and React Router world.
  [/^turbo$|^@turbo\/|^turbo-(?!stream$)|^create-turbo$|^eslint-(config|plugin)-turbo$/, TASKS],
  [/^geist$|^@fontsource(-variable)?\/geist/, FONT],
  [/^v0$|^v0-sdk$|^@v0-sdk\//, "code written for this repo"],
  [/^streamdown$|^@streamdown\/|^remend$|^rehype-harden$/, MARKDOWN],
];
/** Vercel's too, but tiny and buried in other people's packages: banned only when we ask for them ourselves. */
const BANNED_DIRECT = [[/^(ms|arg)$/, "a few lines of your own (for arg: parseArgs from node:util)"]];

const lookUp = (list, name) => list.find(([re]) => re.test(name))?.[1];
const banned = name => lookUp(BANNED, name);
const bannedDirect = name => banned(name) ?? lookUp(BANNED_DIRECT, name);

/** Programs that may not run, by command name, and the package each belongs to. */
const COMMANDS = {
  next: "next", vercel: "vercel", vc: "vercel", turbo: "turbo", v0: "v0", "next-on-pages": "@cloudflare/next-on-pages",
  "create-next-app": "create-next-app", "create-turbo": "create-turbo", "opennextjs-cloudflare": "@opennextjs/cloudflare",
};

/** "next/link", "next@15", "npm:next@15" and "@next/env/x" -> the package name. "" for a path or a built-in. */
function packageOf(spec) {
  const s = spec.replace(/^npm:|^~(?=[@\w])/, "");
  if (/^[./#~]|^\w+:/.test(s)) return "";
  return /^(@[^/@\s]+\/[^/@\s?#]+|[^/@\s?#]+)/.exec(s)?.[1] ?? "";
}

/** The package behind a version such as "npm:next@15", "github:vercel/ms" or a registry address. "" for a plain version. */
function packageInVersion(v) {
  if (typeof v !== "string") return "";
  if (v.startsWith("npm:")) return packageOf(v);
  const fromRegistry = /^https?:\/\/[^/]+\/((?:@[^/]+(?:\/|%2f))?[^/]+)\/-\//i.exec(v);
  if (fromRegistry) return decodeURIComponent(fromRegistry[1]);
  if (/^(github:|git@github\.com:|git\+ssh:\/\/git@github\.com\/|(git\+)?https?:\/\/(www\.|codeload\.)?github\.com\/|git:\/\/github\.com\/)?vercel\//i.test(v)) return "@vercel/(GitHub)";
  return "";
}

// ---------------------------------------------------------------- package files

const DEPENDENCIES = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

function checkPackageJson(text, report) {
  const pkg = parseJson(text);
  const add = (name, where) => {
    const instead = bannedDirect(name);
    if (instead) report(`package ${name}`, where, instead);
  };
  for (const section of DEPENDENCIES)
    for (const [name, version] of Object.entries(pkg[section] ?? {})) {
      // An optional peer is only a note that the package could be used. If it gets installed, the lockfile shows it.
      if (section === "peerDependencies" && pkg.peerDependenciesMeta?.[name]?.optional) continue;
      add(name, section);
      add(packageInVersion(version), `${section}, as "${name}"`);
    }
  for (const section of ["bundledDependencies", "bundleDependencies"])
    if (Array.isArray(pkg[section])) for (const name of pkg[section]) add(name, section);
  // Overrides nest, and a key can be "next", "next@15", "**/next" or "parent>next". Pinning ms or arg here is fine:
  // that is how a package somebody else brings in gets a security fix.
  const overrides = (node, where) => {
    for (const [key, value] of Object.entries(node ?? {})) {
      const asked = key.split(/(?<=\w)>(?=[@\w])/).pop().replace(/^.*\*\*?\//, "");
      const names = [packageOf(asked), packageOf(asked.replace(/^(@[^/]+\/)?[^/@]+\/(?=[^/])/, "")), packageInVersion(value)];
      for (const name of new Set(names)) if (banned(name)) report(`package ${name}`, where, banned(name));
      if (value && typeof value === "object") overrides(value, where);
    }
  };
  overrides(pkg.overrides, "overrides");
  overrides(pkg.resolutions, "resolutions");
  overrides(pkg.pnpm?.overrides, "pnpm.overrides");
  const catalogs = [pkg.catalog, pkg.workspaces?.catalog, ...Object.values(pkg.catalogs ?? {}), ...Object.values(pkg.workspaces?.catalogs ?? {})];
  for (const catalog of catalogs) overrides(catalog, "catalog");
  for (const target of JSON.stringify(pkg.imports ?? {}).matchAll(/"([^"]+)"/g)) add(packageOf(target[1]), "imports");

  for (const [script, command] of Object.entries(pkg.scripts ?? {}))
    for (const name of commandsIn(String(command))) report(`script ${script} runs ${name}`, "scripts", bannedDirect(name));
}

/** Every package a lockfile installs, at any depth: [name, where]. */
const LOCKFILES = {
  "package-lock.json": npmLock,
  "npm-shrinkwrap.json": npmLock,
  "yarn.lock": text => text.split("\n").flatMap(line => {
    if (/^\S.*:\s*$/.test(line) && !line.startsWith("#"))
      return line.replace(/:\s*$/, "").replace(/"/g, "").split(/,\s*/).flatMap(entry => {
        const at = entry.indexOf("@", 1);
        return [entry.slice(0, at < 0 ? undefined : at), packageInVersion(entry.slice(at + 1))];
      });
    const from = /^\s+resolv(?:ed|ution):?\s+"?([^"\s]+)/.exec(line)?.[1] ?? "";
    return [packageInVersion(from) || packageOf(from)];
  }).map(name => [name, ""]),
  "pnpm-lock.yaml": text => {
    const found = [];
    let section = "";
    for (const line of text.split("\n")) {
      if (/^\S/.test(line)) section = line;
      const key = /^(?:packages|snapshots):/.test(section) && /^ {2}(['"]?)\/?([^\s'"].*?)\1:(?:\s*\{.*)?\s*$/.exec(line)?.[2];
      if (key) found.push([packageOf(key), key], [packageInVersion(key.slice(key.indexOf("@", 1) + 1)), key]);
    }
    return found;
  },
  "bun.lock": text => Object.entries(parseJson(text).packages ?? {}).flatMap(([key, value]) => [[packageOf(String(value?.[0] ?? "")), key], [packageInVersion(String(value?.[0] ?? "").replace(/^@?[^@]+@/, "")), key]]),
  "deno.lock": text => {
    const lock = parseJson(text);
    return Object.keys({ ...lock.npm, ...lock.packages?.npm }).map(key => [packageOf(key), key]);
  },
  "bun.lockb": () => { throw new Error("is binary, so it can't be checked: use bun's text lockfile (bun.lock)"); },
};

/** "@next/swc-linux-x64-gnu" -> "@next/swc-*": which platforms a package is built for changes with ordinary updates. */
const anyPlatform = name => name.replace(/-(darwin|linux|win32|windows|freebsd|android|webcontainers|wasm)(-.*)?$/, "-*");

function npmLock(text) {
  const lock = parseJson(text), found = [];
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (!path.includes("node_modules/") || entry.link) continue; // our own folders; their package.json is checked
    found.push([path.split("node_modules/").pop(), path], [entry.name ?? "", path], [packageInVersion(entry.resolved), path]);
  }
  const old = (dependencies, parent) => { // lockfile version 1
    for (const [name, entry] of Object.entries(dependencies ?? {})) {
      found.push([name, parent + name], [packageInVersion(entry.version), parent + name], [packageInVersion(entry.resolved), parent + name]);
      old(entry.dependencies, `${parent}${name} > `);
    }
  };
  old(lock.dependencies, "");
  return found;
}

/** JSON, also with comments and trailing commas. */
function parseJson(text) {
  const clean = text.replace(/^\uFEFF/, "");
  try { return JSON.parse(clean); } catch { /* try again without comments and trailing commas */ }
  const bare = clean.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, string) => string ?? "");
  return JSON.parse(bare.replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, (_, string) => string ?? ""));
}

// ---------------------------------------------------------------- tracked config and output

const CONFIG = [
  [/(^|\/)\.vercel(\/|$)/, ".vercel", HOST],
  [/(^|\/)(vercel\.json|\.vercelignore)$/, "", HOST],
  [/(^|\/)turbo\.jsonc?$/, "", TASKS],
  [/(^|\/)(next\.config\.\w+|next-env\.d\.ts)$/, "", SITE],
  [/(^|\/)geist[^/]*\.(woff2?|ttf|otf|eot|ttc)$/i, "", FONT],
];

// ---------------------------------------------------------------- source, HTML and CSS

const SOURCE = /\.([cm]?[jt]sx?|mdx|vue|svelte|astro|html?|css|scss|sass|less|styl|svg|ejs|hbs|njk|liquid|php|py)$|^_headers$/i;

const QUOTED = `(["'\`])([^"'\`\\n]+)\\1`;
const START = "(?:^|[;{}>])[ \\t]*"; // a statement, so that the words "import" and "from" in a sentence don't count
const IMPORT_FROM = new RegExp(`${START}(?:import|export)\\b([^"'\`;]{0,5000}?)\\bfrom\\s*(["'])([^"'\\n]+)\\2`, "gm");
const IMPORTS = [
  new RegExp(`${START}import\\s*${QUOTED}`, "gm"),
  new RegExp(`\\b(?:import|require|require\\.resolve)\\s*\\(\\s*${QUOTED}`, "g"),
  /^[ \t]*\/\/\/[ \t]*<reference[ \t]+types[ \t]*=[ \t]*(["'])([^"'\n]+)\1/gm,
];
const STYLE_IMPORTS = /@import\s+(?:url\(\s*)?(["']?)([^"')\s;]+)\1/g;
const CDN_IMPORTS = /\b(?:esm\.sh|esm\.run|unpkg\.com|cdn\.skypack\.dev|cdn\.jsdelivr\.net\/npm|ga\.jspm\.io)\/(v\d+\/)?((?:npm:)?(?:@[\w.-]{1,100}\/)?[\w.-]{1,100})/g;

const GEIST = "(?<![A-Za-z])Geist(?=Sans|Mono|Pixel|Variable|VF|[^A-Za-z]|$)";
const FONT_SETTING = "\\b(?:cssVariable|provider|data|src|weights?|styles?)\\b";
const GEIST_USES = [
  `font-family["']?\\s{0,20}[:=][^;{}]{0,400}?${GEIST}`, // CSS, and the HTML and SVG attribute
  `fontFamily["']?\\s{0,20}[:=]\\s{0,20}(?:\\{[^}]{0,2000}?|[^;{}\\n]{0,400}?)${GEIST}`, // React and Tailwind
  `--[\\w-]{1,80}["']?\\s{0,20}:[^;{}]{0,400}?${GEIST}`, // a CSS variable
  `(?<![\\w-])font["']?\\s{0,20}[:=][^;{}\\n]{0,200}?${GEIST}`,
  `font-\\[["']?${GEIST}`,
  `FontFace\\(\\s{0,20}["'\`]${GEIST}`,
  `\\bname["']?\\s{0,20}:\\s{0,20}["'\`]${GEIST}(?=[\\s\\S]{0,300}?${FONT_SETTING})`, // Astro's fonts setting, share images
  `(?<=${FONT_SETTING}[^;]{0,300})\\bname["']?\\s{0,20}:\\s{0,20}["'\`]${GEIST}`,
  `fonts\\.(?:googleapis|gstatic|bunny)\\.[^"'\\s)]{0,2000}?${GEIST}`,
  `${GEIST}[\\w\\[\\],.%-]{0,80}\\.(?:woff2?|ttf|otf|eot)`,
].map(re => new RegExp(re, "gi"));

const ANALYTICS_USES = /(?:\bvercel-scripts\.com|\/_vercel\/(?:speed-)?insights|\bvercel-insights\.com)/gi;

const blank = text => text.replace(/[^\n]/g, " ");
const MARKUP = /\.(html?|svg|ejs|hbs|njk|liquid|php)$/i;

/** Blanks out comments, so that prose about the rule doesn't break it. When unsure it leaves the text in, and it gets checked. */
function withoutComments(text, name) {
  if (/\.py$|^_headers$/i.test(name)) return text.replace(/^[ \t]*#.*$/gm, line => (/^[ \t]*#[\w-]+[^{\n]*\{/.test(line) ? line : blank(line)));
  if (/\.mdx$/i.test(name)) text = text.replace(/^[ \t]*(```+|~~~+)[\s\S]*?^[ \t]*\1[ \t]*$/gm, blank);
  // Strings and regular expressions are matched first, and a comment has to follow a space or the end of something,
  // so that "https://x", image/* and /[/*]/ are not taken for comments.
  const parts = [`"(?:\\\\.|[^"\\\\\\n])*"`, `'(?:\\\\.|[^'\\\\\\n])*'`, "`(?:\\\\[\\s\\S]|[^`\\\\])*`",
    `(?<=(?:[(,=:\\[!&|?{};>]|\\b(?:return|typeof|case|in|of))\\s{0,5})/(?![*/])(?:\\\\.|\\[(?:\\\\.|[^\\]\\\\\\n])*\\]|[^/\\\\\\n\\[])+/`, "(?<![^\\s;{}(),>])/\\*[\\s\\S]*?\\*/"];
  if (!/\.css$/i.test(name)) parts.push("(?<![^\\s;{}),>])//[^\\n]*");
  if (MARKUP.test(name) || /\.(vue|svelte|astro)$/i.test(name)) parts.unshift("<!--[\\s\\S]*?-->");
  return text.replace(new RegExp(parts.join("|"), "g"), part => {
    if (part.startsWith("<!--")) return blank(part);
    if (part.startsWith("/*")) return /\{[^}]*import\(/.test(part) ? part : blank(part); // "@type {import('next')...}" is a real use
    if (!part.startsWith("//") || part.startsWith("///") || part.length > 1000) return part;
    return blank(part);
  });
}

function checkSource(raw, report, name) {
  const text = withoutComments(raw, name).replace(/&(quot|apos|#34|#39);/g, "'");
  const line = match => `line ${text.slice(0, match.index + match[0].search(/\S/)).split("\n").length}`;
  const importOf = (match, spec) => {
    const pkg = packageOf(spec);
    if (bannedDirect(pkg)) report(`import ${pkg}`, line(match), bannedDirect(pkg));
  };
  if (!/\.py$|^_headers$/i.test(name)) {
    // In a page, only what is inside <script> is code; the rest can be an example on show.
    const code = MARKUP.test(name) ? text.replace(/(^|<\/script\s*>)([\s\S]*?)(?=<script\b|$(?![\s\S]))/gi, blank) : text;
    for (const match of code.matchAll(IMPORT_FROM)) {
      importOf(match, match[3]);
      if (/^@?next\/font/.test(match[3]) && new RegExp(GEIST, "i").test(match[1])) report("font Geist", line(match), FONT);
    }
    for (const re of IMPORTS) for (const match of code.matchAll(re)) importOf(match, match[2]);
  }
  for (const re of [STYLE_IMPORTS, CDN_IMPORTS]) for (const match of text.matchAll(re)) importOf(match, match[2]);
  for (const re of GEIST_USES) for (const match of text.matchAll(re)) report("font Geist", line(match), FONT);
  for (const match of text.matchAll(ANALYTICS_USES)) report("Vercel analytics", line(match), ANALYTICS);
}

// ---------------------------------------------------------------- commands

const WORKFLOW = /^\.github\/(workflows\/[^/]+|actions\/.+\/action)\.ya?ml$/;

function checkWorkflow(text, report) {
  const lineAt = index => `line ${text.slice(0, index).split("\n").length}`;
  for (const match of text.matchAll(/^([^#\n]*?[\s{,-]|)["']?uses["']?[ \t]*:[ \t]*["']?([^\s"'#,}]+)/gm)) {
    const action = match[2].split("@")[0];
    if (!action.startsWith("./") && !action.endsWith("/no-vercel.yml") && /vercel|^[^/]+\/(turborepo|next-on-pages)\b/i.test(action)) report(`action ${action}`, lineAt(match.index), HOST);
  }
  // "run:" as a step's key, or inside { }. The other keys are cloudflare/wrangler-action's.
  const key = /(?:^([ \t]*(?:-[ \t]+)*)|[{,][ \t]*)(["']?)(?:run|command|preCommands|postCommands)\2[ \t]*:(?=\s)[ \t]*/gm;
  for (let match; (match = key.exec(text)); ) {
    const from = match.index + match[0].length, inBraces = match[1] === undefined, indent = match[1]?.length ?? 0;
    const line = text.slice(text.lastIndexOf("\n", match.index - 1) + 1, match.index + 1);
    if (inBraces && !/^[ \t]*(-[ \t]+|[\w-]+:[ \t]*)*(\[[ \t]*)?\{[^#]*$/.test(line)) continue; // words in a comment or a name
    if (/^[ \t]*(#.*)?\n\s*(-[ \t]|#|["']?[\w-]+["']?[ \t]*:(\s|$))/.test(text.slice(from, from + 2000))) continue; // a job or a setting called "run"; its steps come next
    const { script, end } = yamlText(text, from, indent, inBraces);
    key.lastIndex = Math.max(end, from);
    if (!inBraces && /^[ \t]*shell[ \t]*:[ \t]*["']?(python|node|ruby|perl)/m.test(sameStep(text, match.index, end, indent))) continue;
    for (const name of commandsIn(script)) report(`runs ${name}`, lineAt(match.index), bannedDirect(name));
  }
}

/** The text value that starts at `from`: quoted, a | or > block, or plain. */
function yamlText(text, from, indent, inBraces) {
  const quoted = /"((?:\\[\s\S]|[^"\\])*)"|'((?:''|[^'])*)'/y;
  quoted.lastIndex = from;
  const q = quoted.exec(text);
  if (q) {
    const value = (q[1] ?? q[2]).replace(/[ \t]*\n[ \t]*/g, " ");
    return { script: q[1] === undefined ? value.replace(/''/g, "'") : value.replace(/\\([\s\S])/g, (_, c) => (c === "n" ? "\n" : c === "t" ? " " : c)), end: from + q[0].length };
  }
  if (inBraces) {
    const value = /(?:\$\{\{.*?\}\}|[^,}\n])*/y;
    value.lastIndex = from;
    return { script: value.exec(text)[0], end: value.lastIndex };
  }
  const lines = text.slice(from).split("\n"), body = [];
  let end = from + lines[0].length;
  for (const line of lines.slice(1)) {
    if (line.trim() && /^[ \t]*/.exec(line)[0].length <= indent) break;
    body.push(line);
    end += line.length + 1;
  }
  const block = /^([|>])[-+\d]*[ \t]*(#.*)?$/.exec(lines[0])?.[1];
  if (block === "|") return { script: body.join("\n"), end };
  if (block) return { script: body.map(line => line.trim() || "\n").join(" "), end };
  return { script: [lines[0], ...body].map(line => line.replace(/(^|\s)#.*$/, "")).join(" ").trim().replace(/^(["'])([\s\S]*)\1$/, "$2"), end };
}

/** The rest of the step around a `run` key: the lines before and after it that are indented at least as far. */
function sameStep(text, start, end, indent) {
  const deep = line => !line.trim() || /^[ \t]*/.exec(line)[0].length >= indent;
  const before = text.slice(0, start).split("\n").slice(0, -1), after = text.slice(end).split("\n").slice(1), step = [];
  if (!/^[ \t]*-/.test(text.slice(start))) while (before.length) {
    const line = before.pop();
    step.push(line.replace(/^([ \t]*)- /, "$1  "));
    if (!deep(line)) break;
  }
  for (const line of after) if (deep(line)) step.push(line); else break;
  return step.join("\n");
}

/** Names of the scripts in this repo's package.json files: "yarn next" runs one of those first, and it is checked there. */
const ownScripts = new Set();

/** The banned packages a shell script runs or installs. Words that are only arguments ("echo next") don't count. */
function commandsIn(script) {
  const found = new Set();
  for (const words of shellCommands(script.replace(/\$\{\{.*?\}\}/gs, "_"))) {
    const name = programIn(words, found);
    if (name) found.add(name);
  }
  return found;
}

const SKIP = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "time", "exec", "command", "nohup", "cross-env", "corepack"]);
/** Programs that run the command after them, and which of their options take a value. */
const WRAPPERS = { sudo: /^-[ugpC]$/, env: /^-[uC]$/, xargs: /^-[nIPLds]$/, timeout: /^-[ks]$/, dotenv: /^-[epvc]$/, "env-cmd": /^-[fre]$/ };
/** Programs whose arguments are commands themselves, in quotes. */
const TAKES_COMMANDS = { eval: /^$/, "cross-env-shell": /^$/, "start-server-and-test": /^$/, nodemon: /^(-w|--watch|-e|--ext|-i|--ignore)$/,
  concurrently: /^(-n|--names|-c|--prefix-colors|-p|--prefix|-m|--max-processes|-s|--success)$/ };
const VALUE_OPTIONS = /^(--prefix|--dir|--cwd|--filter|--workspace|--tag|--registry|--cache|--userconfig|-C|-F)$/;

function programIn(words, found) {
  let i = 0;
  const skipAssignments = () => { while (i < words.length && (SKIP.has(words[i]) || /^\w+\+?=/.test(words[i]))) i++; };
  const skipOptions = takesValue => {
    for (; words[i]?.startsWith("-"); i++) {
      if (/^(-p|--package)(=|$)/.test(words[i]) && !takesValue.test("-p")) {
        const pkg = packageOf(words[i].split("=")[1] ?? words[++i] ?? "");
        if (bannedDirect(pkg)) found.add(pkg);
      } else if (takesValue.test(words[i])) i++;
    }
  };
  skipAssignments();
  if (words[i - 1] === "command" && /^-[vV]/.test(words[i] ?? "")) return ""; // asks whether it exists
  while (Object.hasOwn(WRAPPERS, words[i] ?? "")) {
    const takesValue = WRAPPERS[words[i++]];
    skipOptions(takesValue);
    if (/^\d+(\.\d+)?[smhd]?$/.test(words[i] ?? "")) i++; // timeout 60
    skipAssignments();
  }
  let word = words[i] ?? "";
  if (/^(dotenvx|doppler|op|infisical)$/.test(word)) return words.includes("--", i) ? programIn(words.slice(words.indexOf("--", i) + 1), found) : "";
  if (Object.hasOwn(TAKES_COMMANDS, word)) {
    for (let at = i + 1; at < words.length; at++) {
      if (TAKES_COMMANDS[word].test(words[at])) at++;
      else for (const name of commandsIn(words[at])) found.add(name);
    }
    return "";
  }
  const inModules = path => {
    const at = /node_modules\/(?:\.bin\/([\w-]+)|(@[^/\s]+\/[^/\s]+|[^/\s.@][^/\s]*))/.exec(path ?? "");
    const name = at && (at[1] ? COMMANDS[at[1]] : at[2]);
    return name && banned(name) ? name : "";
  };
  if (/^(bash|sh|zsh|su)$/.test(word)) { // only bash -c "..." holds a command; bash x.sh next doesn't
    const at = words.findIndex((w, n) => n > i && /^-\w*c$/.test(w));
    if (at > 0) for (const name of commandsIn(words[at + 1] ?? "")) found.add(name);
    return inModules(words[i + 1]);
  }
  if (/^(node|tsx|ts-node|deno)$/.test(word)) return inModules(words.slice(i + 1).find((w, n, rest) => !w.startsWith("-") && w !== "run" && !/^(-r|--require|--import|--loader|-C)$/.test(rest[n - 1] ?? "")));
  if (/^(npm|pnpm|yarn|bun)$/.test(word)) {
    const manager = word, takesValue = manager === "npm" ? /^(--prefix|--workspace|--tag|--registry|--cache|--userconfig|-w|-C)$/ : VALUE_OPTIONS;
    i++;
    skipOptions(takesValue);
    if (manager === "yarn" && words[i] === "workspace") { i += 2; skipOptions(takesValue); }
    if (words[i] === "global") i++;
    word = words[i] ?? "";
    if (/^(install|i|add|ci|update|up|upgrade|create|init|link)$/.test(word)) {
      const creates = /^(create|init)$/.test(word);
      for (let at = i + 1; at < words.length; at++) {
        if (takesValue.test(words[at])) { at++; continue; }
        const name = packageOf(words[at]), full = creates ? `create-${name}` : name;
        for (const pkg of [full, packageInVersion(words[at]), packageInVersion(words[at].replace(/^@?[^@]+@/, ""))]) if (bannedDirect(pkg)) found.add(pkg);
      }
      return "";
    }
    if (/^(exec|x|dlx)$/.test(word)) i++;
    else { // a package.json script or, for all but npm, an installed program
      if (word === "run") { i++; skipOptions(takesValue); }
      word = words[i] ?? "";
      return manager === "npm" || ownScripts.has(word) ? "" : COMMANDS[word] ?? inModules(word);
    }
  } else if (/^(npx|bunx|pnpx)$/.test(word)) i++;
  else if (word.includes("/")) return inModules(word) || (/(^|\/)\.bin\/[^/]+$|^\/.*\/bin\/[^/]+$/.test(word) ? COMMANDS[word.split("/").pop()] ?? "" : "");
  else return COMMANDS[word] ?? "";
  skipOptions(VALUE_OPTIONS);
  skipAssignments();
  word = words[i] ?? "";
  if (/^(bash|sh|zsh|dotenvx)$/.test(word) || Object.hasOwn(TAKES_COMMANDS, word) || Object.hasOwn(WRAPPERS, word)) return programIn(words.slice(i), found);
  const name = packageOf(word);
  return COMMANDS[name] ?? (bannedDirect(name) ? name : "");
}

/** Splits a shell script into commands, each a list of words. Quoted text stays one word. */
function shellCommands(script) {
  const commands = [[]], inner = [];
  const s = script.replace(/\\\n/g, " ").replace(/<<-?[ \t]*(["']?)(\w+)\1([^\n]*)\n(?:[^\n]*\n)*?[ \t]*\2(?=\s|$)/g, "$3"); // joined lines; heredocs dropped
  let word = null, open = 0, piped = 0; // piped: how many commands back the current line of a | b | c starts
  const endWord = () => { if (word !== null) commands.at(-1).push(word); word = null; };
  const closing = from => { let at = from; for (let depth = 1; at < s.length && (depth += s[at] === "(" ? 1 : s[at] === ")" ? -1 : 0); at++); return at; };
  /** Where $((...)) or ((...)) ends when a sum starts at `from`, its first bracket. 0 if it holds commands. */
  const sumEnd = from => { const end = closing(from + 1); return s[from + 1] === "(" && closing(from + 2) === end - 1 ? end : 0; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") word = (word ?? "") + (s[++i] ?? "");
    else if (c === "'") {
      const end = s.indexOf("'", i + 1);
      word = (word ?? "") + s.slice(i + 1, end < 0 ? undefined : end);
      i = end < 0 ? s.length : end;
    } else if (c === '"') {
      word ??= "";
      for (i++; i < s.length && s[i] !== '"'; i++) {
        if (s[i] === "\\") word += s[++i] ?? "";
        else if (s[i] === "$" && s[i + 1] === "(" && sumEnd(i + 1)) i = sumEnd(i + 1);
        else if (s[i] === "`" || (s[i] === "$" && s[i + 1] === "(")) { // a command inside the quotes
          const start = s[i] === "`" ? i + 1 : i + 2, tick = s.indexOf("`", start);
          const end = s[i] === "`" ? (tick < 0 ? s.length : tick) : closing(start);
          inner.push(...shellCommands(s.slice(start, end)));
          i = end;
        } else word += s[i];
      }
    } else if (c === "#" && word === null) { while (i + 1 < s.length && s[i + 1] !== "\n") i++; }
    else if (c === "[" && s[i + 1] === "[" && word === null && s.includes("]]", i)) { word = "[["; i = s.indexOf("]]", i) + 1; } // a test, not commands
    else if (c === "(" && (word === null || word.endsWith("$")) && sumEnd(i)) i = sumEnd(i);
    else if (c === "(" && word?.endsWith("=")) i = closing(i + 1); // a list: names=(a b)
    else if (c === ")" && !open) { // the end of a pattern in "case": next|vercel)
      word = null;
      commands.length -= piped;
      commands[commands.length - 1] = [];
      piped = 0;
    } else if (/[\n;&|()`]/.test(c)) {
      if (c === "(") { open++; if (word?.endsWith("$")) word = null; }
      if (c === ")") open--;
      endWord();
      piped = c === "|" ? piped + 1 : 0;
      commands.push([]);
    } else if (/[<>]/.test(c)) { // 2>&1, >log, < file: not part of the command
      if (/^\d+$/.test(word ?? "")) word = null;
      endWord();
      const target = /[<>&|]*[ \t]*(?:(?!\()[^\s;&|()<>`"']+)?/y;
      target.lastIndex = i;
      target.test(s);
      i = target.lastIndex - 1;
    } else if (/\s/.test(c)) endWord();
    else word = (word ?? "") + c;
  }
  endWord();
  return [...commands, ...inner].filter(words => words.length);
}

// ---------------------------------------------------------------- the run

const here = fileURLToPath(import.meta.url);
// Inside a git hook, GIT_DIR and friends would point git somewhere else.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
const git = (...args) => execFileSync("git", args, { cwd: dirname(here), env, encoding: "utf8", maxBuffer: 1 << 28 });

/** Reads the exceptions file: { allow: { file: [item] }, skip: [path] }. */
function readExceptions() {
  const path = join(dirname(here), "no-vercel.exceptions.json");
  if (!existsSync(path)) return { allow: {}, skip: [] };
  const { allow = {}, skip = [] } = JSON.parse(readFileSync(path, "utf8"));
  for (const p of skip) if (!/^[\w.-]+(\/[\w.-]+)+$/.test(p) || p.split("/").includes("..")) throw new Error(`no-vercel.exceptions.json: "${p}" can't be skipped. Give the full path of one file or folder that isn't at the top level.`);
  return { allow, skip };
}

function main() {
  const root = git("rev-parse", "--show-toplevel").trim();
  const { allow, skip } = readExceptions();
  // Skipped paths are left out of the list itself, so they are never opened or named.
  const tracked = git("ls-files", "-z", "--full-name", "--", ":/", ...skip.map(p => `:(top,exclude,literal)${p}`)).split("\0").filter(Boolean);
  if (!tracked.length) throw new Error("git lists no tracked files, so nothing was checked");

  /** file -> item -> { where, instead } */
  const found = new Map();
  const own = git("rev-parse", "--show-prefix").trim(); // this script's folder, such as "scripts/"
  const ours = new Set(["no-vercel.mjs", "no-vercel.selftest.mjs", "no-vercel.exceptions.json"].map(f => own + f));

  for (const file of tracked.filter(f => basename(f) === "package.json"))
    try { for (const script of Object.keys(parseJson(readFileSync(join(root, file), "utf8")).scripts ?? {})) ownScripts.add(script); } catch { /* reported below */ }

  for (const file of tracked) {
    if (ours.has(file)) continue;
    const report = (item, where, instead) => {
      const items = found.get(file) ?? found.set(file, new Map()).get(file);
      if (!items.has(item)) items.set(item, { where, instead });
    };
    for (const [re, item, instead] of CONFIG) if (re.test(file)) report(`file ${item || basename(file)}`, "", instead);

    const name = basename(file);
    const check = name === "package.json" ? checkPackageJson
      : Object.hasOwn(LOCKFILES, name) ? (text, rep) => { for (const [pkg, where] of LOCKFILES[name](text)) if (pkg && banned(pkg)) rep(`package ${anyPlatform(pkg)}`, where, banned(pkg)); }
      : WORKFLOW.test(file) ? checkWorkflow
      : SOURCE.test(name) ? checkSource : null;
    const path = join(root, file);
    if (!check) continue;
    try {
      if (statSync(path).isFile()) check(readFileSync(path, "utf8").replace(/\r\n/g, "\n"), report, name);
    } catch (error) { report(`unreadable: ${error.message}`, "", "a file this check can read"); }
  }

  const problems = [];
  for (const [file, items] of found)
    for (const [item, { where, instead }] of items)
      if (!allow[file]?.includes(item)) problems.push(`${file}: ${item}${where ? ` (${where})` : ""}. Use instead: ${instead}.`);
  let allowed = 0;
  for (const [file, items] of Object.entries(allow))
    for (const item of items)
      if (found.get(file)?.has(item)) allowed++;
      else problems.push(`${file}: "${item}" is listed in no-vercel.exceptions.json but is gone. Remove it from the list.`);

  if (skip.length) console.log(`Not checked, by path: ${skip.join(", ")}`);
  if (problems.length) {
    console.error(`No Vercel stack: ${problems.length} problem(s). The rule is in docs/AGENT_RULES.md.\n`);
    for (const problem of problems) console.error(`  ${problem}`);
    console.error("\nExceptions may only be removed, never added.");
    process.exitCode = 1;
  } else console.log(`No Vercel stack: clean, ${tracked.length} tracked files${allowed ? `, ${allowed} known exception(s) left to remove` : ""}.`);
}

main();
