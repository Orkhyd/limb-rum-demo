import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const OUT = join(ROOT, "dist-demo");
const base = process.env.DEMO_BASE ?? "/";

if (base !== "/") {
  console.error(`demo:build: DEMO_BASE must be "/" (got "${base}")`);
  process.exit(1);
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, "media"), { recursive: true });

async function bundle(entry: string, naming: string): Promise<void> {
  const built = await Bun.build({
    entrypoints: [join(ROOT, entry)],
    outdir: OUT,
    naming,
    target: "browser",
    format: "esm",
    minify: true,
  });
  if (!built.success) {
    for (const log of built.logs) console.error(log);
    process.exit(1);
  }
}

await bundle("demo/room-main.ts", "room-demo.js");
await bundle("demo/host-main.ts", "host-demo.js");

cpSync(join(ROOT, "public/room.css"), join(OUT, "room.css"));
cpSync(join(ROOT, "public/host.css"), join(OUT, "host.css"));
cpSync(join(ROOT, "public/tokens.css"), join(OUT, "tokens.css"));
cpSync(join(ROOT, "public/fonts"), join(OUT, "fonts"), { recursive: true });
cpSync(join(ROOT, "demo/demo.css"), join(OUT, "demo.css"));
cpSync(join(ROOT, "demo/media"), join(OUT, "media"), { recursive: true });

const wasm = join(ROOT, "node_modules/sql.js/dist/sql-wasm.wasm");
if (!existsSync(wasm)) {
  console.error("demo:build: missing sql.js/dist/sql-wasm.wasm, run bun install");
  process.exit(1);
}
cpSync(wasm, join(OUT, "sql-wasm.wasm"));

function stripPwaLinks(html: string): string {
  return html.replace(/<link[^>]*href="\/(?:api|w)\/[^"]*"[^>]*>\s*/g, "").replace(/<meta name="robots"[^>]*>\s*/g, "");
}

function buildRoomHtml(): string {
  let html = stripPwaLinks(readFileSync(join(ROOT, "public/room.html"), "utf8"));
  const replacements: [string, string][] = [
    [
      '<link rel="stylesheet" href="./room.css" />',
      '<link rel="stylesheet" href="/room.css" />\n    <link rel="stylesheet" href="/demo.css" />',
    ],
    ['<script type="module" src="./room-main.ts"></script>', '<script type="module" src="/room-demo.js"></script>'],
  ];
  for (const [from, to] of replacements) {
    if (!html.includes(from)) throw new Error(`demo:build: public/room.html missing ${from}`);
    html = html.replace(from, to);
  }
  return html;
}

function buildHostHtml(): string {
  let html = stripPwaLinks(readFileSync(join(ROOT, "public/index.html"), "utf8"));
  const replacements: [string, string][] = [
    [
      '<link rel="stylesheet" href="./host.css" />',
      '<link rel="stylesheet" href="/host.css" />\n    <link rel="stylesheet" href="/demo.css" />',
    ],
    // The demo's database is WebAssembly, which the real page's policy has no reason to allow.
    ["script-src 'self'", "script-src 'self' 'wasm-unsafe-eval'"],
    ['<script type="module" src="./host-main.ts"></script>', '<script type="module" src="/host-demo.js"></script>'],
  ];
  for (const [from, to] of replacements) {
    if (!html.includes(from)) throw new Error(`demo:build: public/index.html missing ${from}`);
    html = html.replace(from, to);
  }
  return html;
}

const roomHtml = buildRoomHtml();
writeFileSync(join(OUT, "index.html"), roomHtml);
writeFileSync(join(OUT, "404.html"), roomHtml);
writeFileSync(join(OUT, "host.html"), buildHostHtml());

console.log(`demo:build: ${OUT}`);
