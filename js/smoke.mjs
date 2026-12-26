import { readFileSync } from "node:fs";
import { gzipSync, brotliCompressSync, constants } from "node:zlib";
import { mountWasm } from "./blood-dom.js";

// Minimal fake DOM for headless verification.
class FakeNode {
  constructor(tag, text = "") {
    this.tag = tag;
    this._text = text;
    this.attrs = new Map();
    this.children = [];
    this.parentNode = null;
    this.handlers = new Map();
  }
  get textContent() {
    if (this.tag === "#text") return this._text;
    return this.children.map((c) => c.textContent).join("");
  }
  set textContent(v) {
    if (this.tag === "#text") this._text = v;
    else { this.children = v ? [new FakeNode("#text", v)] : []; }
  }
  setAttribute(k, v) { this.attrs.set(k, v); }
  removeAttribute(k) { this.attrs.delete(k); }
  appendChild(ch) { ch.parentNode = this; this.children.push(ch); }
  insertBefore(ch, ref) {
    ch.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i >= 0) this.children.splice(i, 0, ch); else this.children.push(ch);
  }
  removeChild(ch) { this.children = this.children.filter((c) => c !== ch); ch.parentNode = null; }
  addEventListener(name, fn) { this.handlers.set(name, fn); }
  querySelector(sel) {
    const m = sel.match(/\[data-b="(\d+)"\]/);
    if (!m) return null;
    const want = m[1];
    const walk = (n) => {
      if (n.attrs.get("data-b") === want) return n;
      for (const c of n.children) { const r = walk(c); if (r) return r; }
      return null;
    };
    return walk(this);
  }
  dispatch(name, target = this) {
    const fn = this.handlers.get(name);
    if (fn) fn({ target, preventDefault() {} });
  }
}

const fakeDoc = {
  createElement: (t) => new FakeNode(t),
  createTextNode: (t) => new FakeNode("#text", t),
};

function reportSize(label, buf) {
  const gz = gzipSync(buf, { level: 9 }).byteLength;
  const br = brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).byteLength;
  console.log(`${label.padEnd(20)} raw=${String(buf.byteLength).padStart(7)} B  gzip=${String(gz).padStart(6)} B  brotli=${String(br).padStart(6)} B`);
}

const wasmPath = process.argv[2] || "target/counter.wasm";
const wasmBytes = readFileSync(wasmPath);
const jsBytes = readFileSync(new URL("./blood-dom.js", import.meta.url));

reportSize("counter.wasm", wasmBytes);
reportSize("blood-dom.js", jsBytes);

const root = new FakeNode("div");
const app = await mountWasm(wasmBytes, root, { initial: 10, doc: fakeDoc });
console.log(`mount: ops=${app.lastOps} bytes=${app.lastBytes} text="${root.textContent}"`);
if (root.textContent !== "-10+") throw new Error(`unexpected mount text: ${root.textContent}`);

const counterDiv = root.children[0];
const [decBtn, , incBtn] = counterDiv.children;

root.dispatch("click", incBtn);
console.log(`click +: ops=${app.lastOps} bytes=${app.lastBytes} text="${root.textContent}"`);
if (root.textContent !== "-11+" || app.lastOps !== 1) throw new Error("expected 1-op increment to 11");

root.dispatch("click", decBtn);
root.dispatch("click", decBtn);
console.log(`click - -: ops=${app.lastOps} bytes=${app.lastBytes} text="${root.textContent}"`);
if (root.textContent !== "-9+" || app.lastOps !== 1) throw new Error("expected 1-op decrement to 9");

app.close();
console.log("PASS: zero-import WASM mount + 1-op diff verified");
