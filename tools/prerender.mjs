// Writes each page's visible text into its HTML, per language, so search engines, link previews and
// readers without JavaScript see the same content visitors see (the scripts still run and refresh it).
// It runs the page's own scripts in jsdom, then saves the rendered <main>, <title> and og:title.
// Run after tools/build-articles.mjs:
//   npm install --prefix /tmp/prerender jsdom@26   (once, outside the repo)
//   PRERENDER_MODULES=/tmp/prerender node tools/prerender.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE = "https://drsallycare.com";
const require = createRequire(path.join(process.env.PRERENDER_MODULES || root, "noop.js"));
const { JSDOM, VirtualConsole, ResourceLoader } = require("jsdom");

// local copies for the site's own scripts; nothing else is fetched
class Local extends ResourceLoader {
  fetch(url, opts) {
    const u = new URL(url);
    if (u.origin === SITE && u.pathname.startsWith("/assets/") && u.pathname.endsWith(".js")) {
      return Promise.resolve(fs.readFileSync(path.join(root, u.pathname)));
    }
    return null;
  }
}

function collect(dir, out = []) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) return out;
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) collect(rel, out);
    else if (e.name === "index.html") out.push(rel);
  }
  return out;
}
const TREES = ["autism", "adhd", "adolescence", "play", "resources", "learn", "stories"];
const base = ["index.html", ...TREES.flatMap(t => collect(t))].filter(p => !p.startsWith("private-"));
const files = [...base, ...base.map(p => "ku/" + p), ...base.map(p => "en/" + p)];

const MAIN = /<main\b[^>]*>[\s\S]*?<\/main>/;
const esc = s => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

function render(html, rel) {
  const url = SITE + "/" + rel.replace(/index\.html$/, "");
  const vc = new VirtualConsole();
  const errors = [];
  vc.on("jsdomError", e => errors.push(String(e.message || e)));
  const dom = new JSDOM(html, {
    url, runScripts: "dangerously", resources: new Local(), virtualConsole: vc, pretendToBeVisual: true,
    beforeParse(w) {
      w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
      w.scrollTo = () => {};
      w.fetch = () => new Promise(() => {}); // live data (stories) stays with the scripts
    },
  });
  return new Promise(resolve => {
    dom.window.addEventListener("load", () => setTimeout(() => {
      const d = dom.window.document;
      const main = d.querySelector("main");
      resolve({ main: main ? main.outerHTML : null, text: main ? main.textContent.replace(/\s+/g, " ").trim() : "",
        title: d.title, errors });
      dom.window.close();
    }, 50));
  });
}

let done = 0, skipped = [];
for (const rel of files) {
  const file = path.join(root, rel);
  if (!fs.existsSync(file)) continue;
  const html = fs.readFileSync(file, "utf8");
  if (!MAIN.test(html)) { skipped.push(rel + " (no <main>)"); continue; }
  const r = await render(html, rel);
  if (!r.main || r.errors.length) { skipped.push(rel + " (" + (r.errors[0] || "no main") + ")"); continue; }
  const withTitle = h => !r.title ? h : h.replace(/<title>[^<]*<\/title>/, `<title>${esc(r.title)}</title>`)
    .replace(/<meta property="og:title" content="[^"]*">/, `<meta property="og:title" content="${esc(r.title)}">`);
  const out = withTitle(html.replace(MAIN, () => r.main));
  // safety: running the scripts again on the new file must give the same page (nothing doubled);
  // if not, keep the page as it was and only set its title
  const again = await render(out, rel);
  if (again.text !== r.text) { skipped.push(rel + " (text kept script-only, title set)"); fs.writeFileSync(file, withTitle(html)); continue; }
  fs.writeFileSync(file, out);
  done++;
}
console.log(`prerendered ${done} pages`);
if (skipped.length) console.log("skipped:\n  " + skipped.join("\n  "));
