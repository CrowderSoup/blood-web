// Tiny zero-dependency static preview server for `web_build` output directories.
// Usage: bun js/serve.mjs [dir] [port]
import { existsSync, statSync } from "node:fs";
import { join, extname, resolve } from "node:path";

const root = resolve(process.argv[2] || "target/landing-dist");
const port = Number(process.argv[3] || 4173);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

const server = Bun.serve({
  port,
  hostname: "127.0.0.1",
  fetch(req) {
    const url = new URL(req.url);
    const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
    let file = resolve(join(root, rel));
    if (!file.startsWith(root)) return new Response("forbidden", { status: 403 });
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    if (!existsSync(file) && existsSync(join(file, "index.html"))) file = join(file, "index.html");
    if (!existsSync(file)) {
      const nf = join(root, "404.html");
      if (existsSync(nf)) return new Response(Bun.file(nf), { status: 404, headers: { "Content-Type": MIME[".html"] } });
      return new Response("not found", { status: 404 });
    }
    const ct = MIME[extname(file)] || "application/octet-stream";
    return new Response(Bun.file(file), { headers: { "Content-Type": ct } });
  },
});

console.log(`serving ${root} at http://127.0.0.1:${server.port}`);
