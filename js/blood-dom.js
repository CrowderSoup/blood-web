// blood-dom.js — dependency-free BWOP v1 DOM-patch microkernel,
// Tier 1 declarative ClientOps, Tier 2 lazy zero-import WASM islands, and Live SSE client.
const MAGIC = 0x504f5742; // "BWOP" LE
const SVG_NS = "http://www.w3.org/2000/svg";
const EVENTS = { 1: "click", 2: "input", 3: "submit", 4: "change", 5: "keydown", 6: "focus", 7: "blur" };
const td = new TextDecoder("utf-8");
const te = new TextEncoder();

export function decodeBase64(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function eventPayload(kind, ev) {
  const t = ev?.target;
  if (kind === 2 || kind === 4) {
    if (t && t.type === "checkbox") return t.checked ? "1" : "0";
    return t && typeof t.value === "string" ? t.value : "";
  }
  if (kind === 5) return ev?.key || "";
  if (kind === 3 && t && typeof FormData !== "undefined" && t.tagName === "FORM") {
    try { return new URLSearchParams(new FormData(t)).toString(); } catch { return ""; }
  }
  return "";
}

export function createHost(root, onEvent, doc = root.ownerDocument) {
  const nodes = new Map([[0, root]]);
  const listeners = new Map(); // nodeId -> Map(kind, slot)
  const attached = new Set();

  function ensureDelegated(kind) {
    if (attached.has(kind)) return;
    const name = EVENTS[kind];
    if (!name) return;
    attached.add(kind);
    const capture = kind === 6 || kind === 7;
    root.addEventListener(name, (ev) => {
      let cur = ev.target;
      while (cur && cur !== root.parentNode) {
        const id = cur.__bid;
        if (id !== undefined) {
          const m = listeners.get(id);
          if (m && m.has(kind)) {
            if (kind === 3 && ev.preventDefault) ev.preventDefault();
            onEvent(m.get(kind), kind, eventPayload(kind, ev), ev);
            return;
          }
        }
        cur = cur.parentNode;
      }
    }, capture);
  }

  function apply(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.byteLength < 16 || dv.getUint32(0, true) !== MAGIC) {
      throw new Error("blood-dom: bad BWOP header");
    }
    const ver = dv.getUint16(4, true);
    if (ver !== 1) throw new Error(`blood-dom: unsupported BWOP v${ver}`);
    const opsLen = dv.getUint32(8, true);
    const strLen = dv.getUint32(12, true);
    const opsEnd = 16 + opsLen;
    if (opsEnd + strLen > bytes.byteLength) throw new Error("blood-dom: truncated frame");
    const strBytes = bytes.subarray(opsEnd, opsEnd + strLen);
    const str = (off, len) => (len === 0 ? "" : td.decode(strBytes.subarray(off, off + len)));

    let p = 16;
    const u = () => {
      let v = 0, s = 0, b;
      do { b = bytes[p++]; v |= (b & 127) << s; s += 7; } while (b & 128);
      return v >>> 0;
    };

    let count = 0;
    while (p < opsEnd) {
      const op = bytes[p++];
      count++;
      switch (op) {
        case 1: { // CREATE_EL
          const id = u(), el = doc.createElement(str(u(), u()));
          el.__bid = id; nodes.set(id, el); break;
        }
        case 2: { // CREATE_TEXT
          const id = u(), tn = doc.createTextNode(str(u(), u()));
          tn.__bid = id; nodes.set(id, tn); break;
        }
        case 3: { // SET_TEXT
          const n = nodes.get(u()), text = str(u(), u());
          if (n) n.textContent = text; break;
        }
        case 4: { // SET_ATTR
          const n = nodes.get(u()), k = str(u(), u()), v = str(u(), u());
          if (n) n.setAttribute(k, v); break;
        }
        case 5: { // REMOVE_ATTR
          const n = nodes.get(u()), k = str(u(), u());
          if (n) n.removeAttribute(k); break;
        }
        case 6: { // APPEND
          const par = nodes.get(u()), ch = nodes.get(u());
          if (par && ch) par.appendChild(ch); break;
        }
        case 7: { // INSERT_BEFORE (uses state-preserving moveBefore when supported)
          const par = nodes.get(u()), ch = nodes.get(u()), ref = nodes.get(u());
          if (par && ch) {
            if (par.moveBefore && ch.isConnected && ref?.isConnected) par.moveBefore(ch, ref);
            else par.insertBefore(ch, ref || null);
          }
          break;
        }
        case 8: { // REMOVE
          const id = u(), n = nodes.get(id);
          if (n && n.parentNode) n.parentNode.removeChild(n);
          nodes.delete(id); listeners.delete(id); break;
        }
        case 9: { // BIND_EVENT
          const id = u(), kind = bytes[p++], slot = u();
          let m = listeners.get(id);
          if (!m) { m = new Map(); listeners.set(id, m); }
          m.set(kind, slot);
          ensureDelegated(kind); break;
        }
        case 10: { // UNBIND_EVENT
          const id = u(), kind = bytes[p++];
          listeners.get(id)?.delete(kind); break;
        }
        case 11: { // SET_PROP_BOOL
          const n = nodes.get(u()), k = str(u(), u()), v = bytes[p++] !== 0;
          if (n && n[k] !== v) n[k] = v; break;
        }
        case 12: { // CLEAR_ROOT
          root.textContent = "";
          nodes.clear(); nodes.set(0, root); listeners.clear(); break;
        }
        case 13: { // ADOPT
          const id = u();
          const el = root.querySelector(`[data-b="${id}"]`);
          if (el) { el.__bid = id; nodes.set(id, el); }
          break;
        }
        case 14: { // CREATE_SVG
          const id = u(), el = doc.createElementNS(SVG_NS, str(u(), u()));
          el.__bid = id; nodes.set(id, el); break;
        }
        case 15: { // SET_PROP_STR
          const n = nodes.get(u()), k = str(u(), u()), v = str(u(), u());
          if (n && n[k] !== v) n[k] = v; break;
        }
        case 16: { // SET_HTML_TRUSTED
          const n = nodes.get(u()), html = str(u(), u());
          if (n) n.innerHTML = html; break;
        }
        case 17: { // SET_BOOL_ATTR
          const n = nodes.get(u()), k = str(u(), u());
          if (n) n.setAttribute(k, ""); break;
        }
        default:
          throw new Error(`blood-dom: unknown op ${op}`);
      }
    }
    return count;
  }

  return { apply, nodes };
}

const moduleCache = new Map();

async function loadModule(srcOrBytes) {
  if (typeof srcOrBytes !== "string") {
    return srcOrBytes instanceof WebAssembly.Module ? srcOrBytes : WebAssembly.compile(srcOrBytes);
  }
  if (!moduleCache.has(srcOrBytes)) {
    moduleCache.set(srcOrBytes, (async () => {
      const res = await fetch(srcOrBytes);
      if (WebAssembly.compileStreaming) {
        try { return await WebAssembly.compileStreaming(res.clone()); } catch {}
      }
      return WebAssembly.compile(await res.arrayBuffer());
    })());
  }
  return moduleCache.get(srcOrBytes);
}

export async function mountWasm(srcOrBytes, root, { state = "", resume = false, doc, initialOutCap = 4096 } = {}) {
  const mod = await loadModule(srcOrBytes);
  const imports = WebAssembly.Module.imports(mod);
  if (imports.length !== 0) throw new Error(`blood-dom: expected 0 imports, got ${imports.length}`);
  const inst = await WebAssembly.instantiate(mod, {});
  const ex = inst.exports;
  if (ex.__wasm_call_ctors) ex.__wasm_call_ctors();

  let outCap = initialOutCap;
  let outPtr = ex.blood_alloc(outCap, 16) >>> 0;
  let inCap = 256;
  let inPtr = ex.blood_alloc(inCap, 16) >>> 0;

  const writeIn = (s) => {
    const raw = typeof s === "string" ? te.encode(s) : s;
    if (raw.byteLength > inCap) {
      ex.blood_free(inPtr, inCap);
      inCap = Math.max(raw.byteLength, inCap * 2);
      inPtr = ex.blood_alloc(inCap, 16) >>> 0;
    }
    if (raw.byteLength > 0) new Uint8Array(ex.memory.buffer, inPtr, raw.byteLength).set(raw);
    return raw.byteLength;
  };

  let handle;
  const callOut = (fn) => {
    let need = fn(outPtr, outCap) >>> 0;
    if (need > outCap) {
      ex.blood_free(outPtr, outCap);
      outCap = Math.max(need, outCap * 2);
      outPtr = ex.blood_alloc(outCap, 16) >>> 0;
      need = (ex.bw_flush ? ex.bw_flush(handle, outPtr, outCap) : fn(outPtr, outCap)) >>> 0;
    }
    return new Uint8Array(ex.memory.buffer, outPtr, need);
  };

  const sLen = writeIn(String(state ?? ""));
  handle = ex.bw_open(inPtr, sLen);
  let lastOps = 0;
  let lastBytes = 0;

  const host = createHost(root, (slot, _kind, payload) => {
    const pLen = writeIn(payload);
    const frame = callOut((p, c) => ex.bw_event(handle, slot, inPtr, pLen, p, c));
    lastBytes = frame.byteLength;
    if (lastBytes > 0) lastOps = host.apply(frame);
  }, doc);

  const initFrame = callOut((p, c) => (resume ? ex.bw_resume(handle, p, c) : ex.bw_mount(handle, p, c)));
  lastBytes = initFrame.byteLength;
  lastOps = lastBytes > 0 ? host.apply(initFrame) : 0;

  return {
    host,
    get lastOps() { return lastOps; },
    get lastBytes() { return lastBytes; },
    close() {
      ex.bw_close(handle);
      ex.blood_free(outPtr, outCap);
      ex.blood_free(inPtr, inCap);
    },
  };
}

// Live server-driven mode: receives base64-encoded BWOP frames over SSE, POSTs events back.
export function connectLive(streamUrl, eventUrl, root, { doc } = {}) {
  const host = createHost(root, (slot, kind, value) => {
    fetch(eventUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slot, kind, value }),
    }).catch(() => {});
  }, doc);
  const es = new EventSource(streamUrl);
  es.addEventListener("bw-op", (e) => host.apply(decodeBase64(e.data)));
  es.addEventListener("bw-resync", () => {
    fetch(`${eventUrl}?resync=1`, { method: "POST" }).catch(() => {});
  });
  return { host, close: () => es.close() };
}

// ── Tier 1 declarative ClientOps (0 KB WASM) ─────────────────────────────────

export function selectTab(doc, group, id) {
  const tabs = doc.querySelectorAll(`[data-bw-tab^="${group}:"]`);
  for (const t of tabs) {
    const on = t.getAttribute("data-bw-tab") === `${group}:${id}`;
    t.setAttribute("aria-selected", on ? "true" : "false");
    t.setAttribute("tabindex", on ? "0" : "-1");
    if (on) t.setAttribute("data-active", "true"); else t.removeAttribute("data-active");
  }
  const panels = doc.querySelectorAll(`[data-bw-panel^="${group}:"]`);
  for (const p of panels) {
    const on = p.getAttribute("data-bw-panel") === `${group}:${id}`;
    if (on) p.removeAttribute("hidden"); else p.setAttribute("hidden", "");
  }
}

export function guessPlatform(ua = "") {
  const s = ua.toLowerCase();
  if (s.includes("win")) return "windows";
  if (s.includes("linux") || s.includes("x11")) return "linux";
  return "mac";
}

function flashCopied(el) {
  const label = el.getAttribute("data-bw-copied");
  if (el.__bwTimer) clearTimeout(el.__bwTimer);
  if (label && el.__bwOrig === undefined) el.__bwOrig = el.textContent;
  el.setAttribute("data-copied", "true");
  if (label) el.textContent = label;
  el.__bwTimer = setTimeout(() => {
    el.removeAttribute("data-copied");
    if (label && el.__bwOrig !== undefined) el.textContent = el.__bwOrig;
  }, 1600);
}

export function initClientOps(doc = document, win = window) {
  // Auto-select visitor platform tab when requested.
  const ua = win.navigator?.userAgentData?.platform || win.navigator?.userAgent || "";
  for (const el of doc.querySelectorAll("[data-bw-platform]")) {
    const group = el.getAttribute("data-bw-platform");
    const plat = guessPlatform(ua);
    if (doc.querySelector(`[data-bw-tab="${group}:${plat}"]`)) selectTab(doc, group, plat);
  }

  doc.addEventListener("click", (ev) => {
    const t = ev.target?.closest?.("[data-bw-copy],[data-bw-tab],[data-bw-toggle-class],[data-bw-toggle-hidden],[data-bw-theme],[data-bw-dialog-open],[data-bw-dialog-close],[data-bw-share],[data-bw-scroll]");
    if (!t) return;

    if (t.hasAttribute("data-bw-copy")) {
      const text = t.getAttribute("data-bw-copy") || "";
      const p = win.navigator?.clipboard?.writeText?.(text);
      if (p?.then) p.then(() => flashCopied(t)).catch(() => {});
      else flashCopied(t);
    }
    if (t.hasAttribute("data-bw-tab")) {
      const [g, id] = (t.getAttribute("data-bw-tab") || "").split(":");
      if (g && id) selectTab(doc, g, id);
    }
    if (t.hasAttribute("data-bw-toggle-class")) {
      const [sel, cls] = (t.getAttribute("data-bw-toggle-class") || "").split("|");
      if (sel && cls) for (const n of doc.querySelectorAll(sel)) n.classList.toggle(cls);
    }
    if (t.hasAttribute("data-bw-toggle-hidden")) {
      const sel = t.getAttribute("data-bw-toggle-hidden");
      if (sel) for (const n of doc.querySelectorAll(sel)) {
        if (n.hasAttribute("hidden")) n.removeAttribute("hidden"); else n.setAttribute("hidden", "");
      }
    }
    if (t.hasAttribute("data-bw-theme")) {
      const root = doc.documentElement;
      const cur = root.getAttribute("data-theme") || "dark";
      const next = cur === "dark" ? "light" : "dark";
      root.setAttribute("data-theme", next);
      try { win.localStorage?.setItem("bw-theme", next); } catch {}
    }
    if (t.hasAttribute("data-bw-dialog-open")) {
      const d = doc.getElementById(t.getAttribute("data-bw-dialog-open"));
      if (d && !d.open && d.showModal) d.showModal();
    }
    if (t.hasAttribute("data-bw-dialog-close")) {
      const d = doc.getElementById(t.getAttribute("data-bw-dialog-close"));
      if (d && d.open && d.close) d.close();
    }
    if (t.hasAttribute("data-bw-share")) {
      const url = win.location?.href || "";
      const title = t.getAttribute("data-bw-share") || doc.title || "";
      if (win.navigator?.share) win.navigator.share({ title, url }).catch(() => {});
      else win.navigator?.clipboard?.writeText?.(url)?.then?.(() => flashCopied(t));
    }
    if (t.hasAttribute("data-bw-scroll")) {
      doc.querySelector(t.getAttribute("data-bw-scroll"))?.scrollIntoView?.({ behavior: "smooth" });
    }
  });

  // Keyboard arrow navigation for accessible tablists.
  doc.addEventListener("keydown", (ev) => {
    if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
    const t = ev.target?.closest?.("[data-bw-tab]");
    if (!t) return;
    const [g] = (t.getAttribute("data-bw-tab") || "").split(":");
    const tabs = [...doc.querySelectorAll(`[data-bw-tab^="${g}:"]`)];
    const i = tabs.indexOf(t);
    if (i < 0) return;
    const next = tabs[(i + (ev.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
    const [, id] = next.getAttribute("data-bw-tab").split(":");
    selectTab(doc, g, id);
    next.focus?.();
    ev.preventDefault?.();
  });
}

// ── Tier 2 lazy WASM island hydration + early-event replay ───────────────────

export function initIslands(doc = document, win = window) {
  const booting = new WeakMap();
  const boot = (el) => {
    if (booting.has(el)) return booting.get(el);
    const src = el.getAttribute("data-bw-src");
    if (!src) return Promise.resolve(null);
    const state = el.getAttribute("data-bw-state") || "";
    const resume = el.getAttribute("data-bw-mode") !== "mount";
    const p = mountWasm(src, el, { state, resume, doc }).then((app) => {
      el.setAttribute("data-bw-hydrated", "true");
      return app;
    });
    booting.set(el, p);
    return p;
  };

  for (const el of doc.querySelectorAll("[data-bw-island]")) {
    const on = el.getAttribute("data-bw-on") || "visible";
    if (on === "load") {
      boot(el);
    } else if (on === "idle") {
      (win.requestIdleCallback || ((fn) => setTimeout(fn, 200)))(() => boot(el));
    } else if (on === "visible" && typeof win.IntersectionObserver !== "undefined") {
      const io = new win.IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) { io.disconnect(); boot(el); }
      }, { rootMargin: "200px" });
      io.observe(el);
    } else if (on === "interact") {
      const prefetch = () => { const s = el.getAttribute("data-bw-src"); if (s) loadModule(s).catch(() => {}); };
      el.addEventListener("pointerenter", prefetch, { once: true });
      const once = (ev) => {
        if (el.hasAttribute("data-bw-hydrated")) return;
        const target = ev.target;
        el.removeEventListener("click", once, true);
        boot(el).then(() => target?.click?.());
      };
      el.addEventListener("click", once, true);
    } else {
      boot(el);
    }
  }

  // Replay any clicks captured before blood-dom.js finished loading.
  win.__bw_ready = true;
  const q = win.__bw_q || [];
  win.__bw_q = [];
  for (const [el, target] of q) {
    boot(el).then(() => target?.click?.());
  }
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  const start = () => { initClientOps(document, window); initIslands(document, window); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
}
