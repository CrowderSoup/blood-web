// blood-dom.js — dependency-free BWOP v1 DOM-patch microkernel + zero-import WASM host.
const MAGIC = 0x504f5742; // "BWOP" LE
const EVENTS = { 1: "click", 2: "input", 3: "submit", 4: "change" };
const td = new TextDecoder("utf-8");

export function createHost(root, onEvent, doc = root.ownerDocument) {
  const nodes = new Map([[0, root]]);
  const listeners = new Map(); // nodeId -> Map(kind, slot)
  const attached = new Set();

  function ensureDelegated(kind) {
    if (attached.has(kind)) return;
    const name = EVENTS[kind];
    if (!name) return;
    attached.add(kind);
    root.addEventListener(name, (ev) => {
      let cur = ev.target;
      while (cur && cur !== root.parentNode) {
        const id = cur.__bid;
        if (id !== undefined) {
          const m = listeners.get(id);
          if (m && m.has(kind)) {
            if (kind === 3) ev.preventDefault();
            onEvent(m.get(kind), kind, ev);
            return;
          }
        }
        cur = cur.parentNode;
      }
    });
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
    const strBase = opsEnd;
    if (strBase + strLen > bytes.byteLength) throw new Error("blood-dom: truncated frame");
    // Single UTF-8 decode per batch when ASCII; slice raw bytes for exact byte offsets.
    const strBytes = bytes.subarray(strBase, strBase + strLen);
    const str = (off, len) => td.decode(strBytes.subarray(off, off + len));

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
        case 7: { // INSERT_BEFORE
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
        default:
          throw new Error(`blood-dom: unknown op ${op}`);
      }
    }
    return count;
  }

  return { apply, nodes };
}

export async function mountWasm(wasmBytes, root, { initial = 0, resume = false, doc } = {}) {
  const mod = await WebAssembly.compile(wasmBytes);
  const imports = WebAssembly.Module.imports(mod);
  if (imports.length !== 0) throw new Error(`blood-dom: expected 0 imports, got ${imports.length}`);
  const inst = await WebAssembly.instantiate(mod, {});
  const ex = inst.exports;
  if (ex.__wasm_call_ctors) ex.__wasm_call_ctors();

  let cap = 4096;
  let ptr = ex.blood_alloc(cap, 16) >>> 0;
  const call = (fn) => {
    let need = fn(ptr, cap) >>> 0;
    if (need > cap) {
      ex.blood_free(ptr, cap);
      cap = Math.max(need, cap * 2);
      ptr = ex.blood_alloc(cap, 16) >>> 0;
      need = fn(ptr, cap) >>> 0;
    }
    return new Uint8Array(ex.memory.buffer, ptr, need);
  };

  const handle = ex.bw_open(initial);
  let lastOps = 0;
  let lastBytes = 0;
  const host = createHost(root, (slot) => {
    const frame = call((p, c) => ex.bw_event(handle, slot, p, c));
    lastBytes = frame.byteLength;
    lastOps = host.apply(frame);
  }, doc);

  const initFrame = call((p, c) => (resume ? ex.bw_resume(handle, p, c) : ex.bw_mount(handle, p, c)));
  lastBytes = initFrame.byteLength;
  lastOps = host.apply(initFrame);

  return {
    host,
    get lastOps() { return lastOps; },
    get lastBytes() { return lastBytes; },
    close() { ex.bw_close(handle); ex.blood_free(ptr, cap); },
  };
}
