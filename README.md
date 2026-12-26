# blood-web

Unified web framework for [Blood](https://github.com/anomalyco/blood) — one small kernel from a 0 KB static landing page to a fast client-side SPA.

- **Design synthesis (20 tracks):** [`docs/research.md`](docs/research.md)
- **Landing-page migration guide:** [`docs/migrating-a-landing-page.md`](docs/migrating-a-landing-page.md)

## Measured sizes (Dec 26, 2026)

Built with `blood 0.0.18` (`--cdylib --target wasm32-unknown-unknown --opt z`), **zero host imports**, **zero `unsafe`**, and **no `wasm-opt`**:

| Artifact | Raw | Gzip (-9) | Brotli (-11) |
| --- | ---: | ---: | ---: |
| `blood-dom.min.js` (full Tier 1 + Tier 2 + SSE runtime) | 9,742 B | 3,713 B (3.6 KiB) | **3,307 B (3.2 KiB)** |
| `counter.wasm` (full keyed `Reconciler` + `IslandHost` + `std.hot`) | 61,699 B | 25,385 B (24.8 KiB) | **21,573 B (21.1 KiB)** |
| `counter.wasm` (initial flat-diff Spike #1, `3ddf5a7`) | 38,593 B | 16,267 B (15.9 KiB) | **13,843 B (13.5 KiB)** |
| `todo.wasm` (keyed list, `View.scope`, `form_parse`, events) | 85,804 B | 33,544 B (32.8 KiB) | **28,052 B (27.4 KiB)** |

Example multi-page build (`examples/landing` → `target/landing-dist`):

| Route | Tier | JS | WASM |
| --- | --- | --- | --- |
| `/` | `1 (ops)` | `blood-dom.<hash>.js` (3.2 KiB br) | **0 B** |
| `/demo` | `2 (wasm)` | `blood-dom.<hash>.js` (3.2 KiB br) | 2 lazy islands (`interact` + `visible`) |
| `/privacy` | `0 (static)` | **0 B** (no `<script>` tag) | **0 B** |
| `/404.html` | `0 (static)` | **0 B** (no `<script>` tag) | **0 B** |

## Packages & layout

- `pkg/web/` (`caps: []`, pure Blood, native + `wasm32`)
  - `op.blood` — `BWOP` v1 binary DOM-patch encoder (LEB128 operands, UTF-8 string arena, SVG, props, `ADOPT`, `base64_encode`)
  - `safe.blood` — sealed `SafeHtml`, `SafeUrl`, `Secret<T>`, HTML escaping, `escape_script_json`, safe attribute/URL checks (allows `:` in `data-*`)
  - `view.blood` — `Tier`, `Cell<T, E>`, `CellScope`, `Event`, `Cmds<Msg>` (+ `Cmds.scope`), `IslandSpec`, `View<Msg>` (+ `View.scope`, `View.island`, `View.hole`, `View.cell`, `key`, `rev`)
  - `html.blood` — HTML5 + SVG + attribute helpers, Tier 0 native browser helpers (`popover`, `command`), Tier 1 `ClientOp`s (`client_copy`, `client_tab`, `client_platform_tabs`, `client_theme_toggle`, `client_toggle_class`, `client_toggle_hidden`, `client_dialog_open`/`close`, `client_share`, `client_scroll_to`)
  - `diff.blood` — `render_html` (`.Static` / `.Resumable`), `mount_ops`, `resume_ops`, keyed `Reconciler<Msg>` with `rev` subtree memoization
  - `island.blood` — `IslandHost<State, Msg>` (`std.Storable` WASM host wrapper with retry-safe `flush`)
  - `doc.blood` — full HTML5 `Document` & SEO `Head` (OG, Twitter, JSON-LD, font preloads, favicons, import maps, View Transitions, no-FOUC theme init, automatic Tier 0/1/2 script emission)
  - `route.blood` — `Router` (static > `:param` > `*wildcard`, `base_path`), `join_base`, percent encode/decode, `form_parse`/`form_encode`, default-deny `check_csrf`
  - `stream.blood` — out-of-order streaming SSR (`stream_chunk`), `LiveSession<State, Msg>`, SSE frames (`sse_bwop`, `sse_resync`, `sse_keepalive`), BLAKE3 `content_hash`/`etag`, `mime_type`, `cloudflare_headers`
- `pkg/web_build/` (`caps: [.Fs, .Stdio]`) — pure Blood SSG (`Site`): BLAKE3 content-hashed assets, recursive `public/` copy, conditional `blood-dom.<hash>.js` emission, `sitemap.xml`, `robots.txt`, `_headers`, `build-manifest.json`, and per-route `BuildReport` (tested in-memory with `std.sys.MemFs`).
- `js/` — `blood-dom.js` (and `blood-dom.min.js`), `test.mjs` (headless E2E + size report), `serve.mjs` (local preview server).
- `examples/` — `counter/` (Spike #1), `todo/` (Spike #2: one app across `service` load, SSG, no-JS form POST, streaming `Cell`, Live SSE, and WASM), `landing/` (Hex-style multi-page site).

## Build & test

```sh
# Blood unit & integration tests (12 tests)
blood test pkg/web/web_tests.blood pkg/web_build/build_tests.blood examples/todo/todo_tests.blood

# Build zero-import WASM islands
mkdir -p target
blood build counter.root -o target/counter.wasm --cdylib --target wasm32-unknown-unknown --opt z
blood build todo.root -o target/todo.wasm --cdylib --target wasm32-unknown-unknown --opt z

# Build example landing site -> target/landing-dist/
blood build landing.main -o target/landing-build
./target/landing-build

# Run JS/WASM E2E checks + size report (and optionally preview)
bun js/test.mjs
bun js/serve.mjs target/landing-dist 4173
```
