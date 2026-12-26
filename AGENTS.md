# blood-web

Unified web framework for Blood (`pkg/web`): SSG, SSR, streaming, resumable islands, live server-driven UI, and pure SPA from one kernel. See `docs/research.md` for the full design synthesis.

## Invariants

- **Pure core:** `pkg/web` is `caps: []`, zero `unsafe`, zero FFI, and compiles to both native and freestanding `wasm32-unknown-unknown`.
- **Four-noun kernel:** `View<Msg>`, `State` + `Msg` + `on`, `Cell<T, E>`, and `App`/`Route`. No `"use client"`/`"use server"`, no JSX/RSX, no mode-config matrix.
- **One wire format:** `web.Op` (`BWOP` v1) binary opcode stream + single UTF-8 string arena per batch, consumed by `js/blood-dom.js` (zero-import WASM, zero Node/npm/Vite required for apps).
- **One state, one owner:** server owns `.Live` state; browser owns local island/SPA state.
- **Pre-alpha:** no backwards-compatibility shims; keep files concise and under 800 lines.
- **Branches:** `dev` is the default branch (no `main`).

## Commands

```sh
blood test pkg/web/web_tests.blood
blood check pkg/web/ examples/counter/
blood build counter.root -o target/counter.wasm --cdylib --target wasm32-unknown-unknown --opt z
bun js/smoke.mjs target/counter.wasm
```
