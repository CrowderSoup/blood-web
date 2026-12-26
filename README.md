# blood-web

Exploratory unified web framework for [Blood](https://github.com/anomalyco/blood) — one small kernel from a 0 KB static landing page to a fast client-side SPA.

See [`docs/research.md`](docs/research.md) for the 20-track research synthesis and architecture.

## Spike #1: WASM island size floor (measured Dec 26, 2026)

Built with `blood 0.0.18` (`--cdylib --target wasm32-unknown-unknown --opt z`), **zero host imports**, **no `wasm-opt`**, and **unminified** `blood-dom.js`:

| Artifact | Raw | Gzip (-9) | Brotli (-11) |
| --- | ---: | ---: | ---: |
| `counter.wasm` | 38,593 B | 16,267 B (15.9 KiB) | 13,843 B (13.5 KiB) |
| `blood-dom.js` | 5,854 B | 2,083 B (2.0 KiB) | 1,820 B (1.8 KiB) |
| **Total** | **44,447 B** | **18,350 B (17.9 KiB)** | **15,663 B (15.3 KiB)** |

- Initial mount: 19 `BWOP` ops, 131 bytes.
- Each `+` / `-` click: **1 op** (`OP_SET_TEXT`), 21–22 bytes (including the 16-byte frame header).

## Layout

- `pkg/web/` — pure Blood core (`caps: []`): `View<Msg>`, `Cell`, `Cmds`, `OpBuf` (`BWOP` v1 binary DOM-patch wire format), XSS-safe SSR HTML renderer, `mount_ops`, `resume_ops`, and `diff`.
- `js/blood-dom.js` — dependency-free `BWOP` v1 DOM-patch microkernel and zero-import WASM host.
- `js/smoke.mjs` — headless verification + raw/gzip/brotli size report for `counter.wasm` and `blood-dom.js`.
- `examples/counter/` — Spike #1: freestanding, zero-import `wasm32-unknown-unknown` counter island.

## Build & test

```sh
blood test pkg/web/web_tests.blood
mkdir -p target
blood build counter.root -o target/counter.wasm --cdylib --target wasm32-unknown-unknown --opt z
bun js/smoke.mjs target/counter.wasm
```
