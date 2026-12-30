// Zero-import, single-instance Cloudflare Workers adapter for blood-web (`pkg/cf`).
// Executes step-based `CALL` actions (D1, R2, Crypto, Vars, Wait) and resumes the WASM handler.
import { createWorker } from "./blood-worker.js";

const enc = new TextEncoder();
const dec = new TextDecoder();

class Out {
  constructor(n = 256) { this.b = new Uint8Array(n); this.v = new DataView(this.b.buffer); this.n = 0; }
  room(k) {
    if (this.n + k <= this.b.length) return;
    const b = new Uint8Array(Math.max(this.b.length * 2, this.n + k));
    b.set(this.b.subarray(0, this.n));
    this.b = b;
    this.v = new DataView(b.buffer);
  }
  u8(x) { this.room(1); this.b[this.n++] = x; return this; }
  u32(x) { this.room(4); this.v.setUint32(this.n, x, true); this.n += 4; return this; }
  i64(x) { this.room(8); this.v.setBigInt64(this.n, BigInt(x), true); this.n += 8; return this; }
  u64(x) { this.room(8); this.v.setBigUint64(this.n, BigInt(x), true); this.n += 8; return this; }
  f64(x) { this.room(8); this.v.setFloat64(this.n, x, true); this.n += 8; return this; }
  bytes(x) { this.u32(x.length); this.room(x.length); this.b.set(x, this.n); this.n += x.length; return this; }
  str(s) {
    this.room(4 + 3 * s.length);
    const w = s.length ? enc.encodeInto(s, this.b.subarray(this.n + 4)).written : 0;
    this.v.setUint32(this.n, w, true);
    this.n += 4 + w;
    return this;
  }
  done() { return this.b.subarray(0, this.n); }
}

function hdr(headers, name) {
  for (const [k, v] of headers) if (k === name) return v;
  return "";
}

function decodeValues(b, from = { at: 0 }) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let { at } = from;
  const n = v.getUint32(at, true); at += 4;
  const out = [];
  for (let i = 0; i < n; i++) {
    const tag = b[at++];
    if (tag === 0) out.push(null);
    else if (tag === 1) { out.push(Number(v.getBigInt64(at, true))); at += 8; }
    else if (tag === 2) { out.push(v.getFloat64(at, true)); at += 8; }
    else {
      const len = v.getUint32(at, true); at += 4;
      const bytes = b.slice(at, at + len); at += len;
      out.push(tag === 3 ? dec.decode(bytes) : bytes);
    }
  }
  from.at = at;
  return out;
}

function decodeD1Call(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const len = v.getUint32(0, true);
  const sql = dec.decode(b.subarray(4, 4 + len));
  const from = { at: 4 + len };
  return [sql, decodeValues(b, from)];
}

function decodeStatements(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const from = { at: 4 };
  return Array.from({ length: v.getUint32(0, true) }, () => {
    const start = from.at + 4, end = start + v.getUint32(from.at, true);
    from.at = end;
    return [dec.decode(b.slice(start, end)), decodeValues(b, from)];
  });
}

function decodeKeys(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let at = 0;
  const n = v.getUint32(at, true); at += 4;
  const keys = [];
  for (let i = 0; i < n; i++) {
    const len = v.getUint32(at, true); at += 4;
    keys.push(dec.decode(b.subarray(at, at + len))); at += len;
  }
  return keys;
}

function decodeR2Items(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let at = 0;
  const bytes = () => { const n = v.getUint32(at, true); at += 4; const s = b.slice(at, at + n); at += n; return s; };
  const str = () => dec.decode(bytes());
  const n = v.getUint32(at, true); at += 4;
  return Array.from({ length: n }, () => ({ key: str(), contentType: str(), body: bytes() }));
}

function decodeParts(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let at = 0;
  const n = v.getUint32(at, true); at += 4;
  const parts = [];
  for (let i = 0; i < n; i++) {
    const len = v.getUint32(at, true); at += 4;
    parts.push(b.slice(at, at + len)); at += len;
  }
  return parts;
}

function decodeRequest(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let at = 0;
  const bytes = () => { const n = v.getUint32(at, true); at += 4; const s = b.slice(at, at + n); at += n; return s; };
  const str = () => dec.decode(bytes());
  const method = str(), url = str();
  const n = v.getUint32(at, true); at += 4;
  const headers = [];
  for (let i = 0; i < n; i++) headers.push([str(), str()]);
  return { method, url, headers, body: bytes() };
}

const SIGN_ALGS = {
  RS256: { import: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, verify: { name: "RSASSA-PKCS1-v1_5" }, kty: "RSA" },
  ES256: { import: { name: "ECDSA", namedCurve: "P-256" }, verify: { name: "ECDSA", hash: "SHA-256" }, kty: "EC" },
};
async function aesKey(raw, usage) {
  if (raw.length !== 32) throw new Error("the key must be 32 bytes");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, [usage]);
}
async function hmacKey(raw, usage) {
  if (raw.length < 32) throw new Error("the key must be 32 bytes or longer");
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}
const CRYPTO = {
  async sha256(data) { return new Uint8Array(await crypto.subtle.digest("SHA-256", data)); },
  async hmac(key, data) { return new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(key, "sign"), data)); },
  async hmac_ok(key, mac, data) { return new Uint8Array([(await crypto.subtle.verify("HMAC", await hmacKey(key, "verify"), mac, data)) ? 1 : 0]); },
  async verify(algBytes, jwkBytes, sig, data) {
    const alg = SIGN_ALGS[dec.decode(algBytes)];
    if (!alg) throw new Error("unknown signing algorithm");
    const jwk = JSON.parse(dec.decode(jwkBytes));
    if (jwk.kty !== alg.kty) throw new Error("the key isn't for this algorithm");
    const pub = alg.kty === "RSA" ? { kty: "RSA", n: jwk.n, e: jwk.e } : { kty: "EC", crv: jwk.crv, x: jwk.x, y: jwk.y };
    const key = await crypto.subtle.importKey("jwk", pub, alg.import, false, ["verify"]);
    return new Uint8Array([(await crypto.subtle.verify(alg.verify, key, sig, data)) ? 1 : 0]);
  },
  async seal(key, about, data) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: about }, await aesKey(key, "encrypt"), data));
    const out = new Uint8Array(12 + ct.length);
    out.set(iv, 0);
    out.set(ct, 12);
    return out;
  },
  async open(key, about, sealed) {
    if (sealed.length < 28) throw new Error("too short");
    const iv = sealed.subarray(0, 12), ct = sealed.subarray(12);
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: about }, await aesKey(key, "decrypt"), ct));
  },
};

function encodeValue(o, x) {
  if (x === null || x === undefined) o.u8(0);
  else if (typeof x === "bigint" || (typeof x === "number" && Number.isInteger(x))) o.u8(1).i64(x);
  else if (typeof x === "number") o.u8(2).f64(x);
  else if (typeof x === "string") o.u8(3).str(x);
  else o.u8(4).bytes(x instanceof ArrayBuffer ? new Uint8Array(x) : new Uint8Array(x.buffer ?? x, x.byteOffset ?? 0, x.byteLength ?? x.length));
}

function encodeRows(columns, rows) {
  const o = new Out();
  o.u32(columns.length);
  for (const c of columns) o.str(c);
  o.u32(rows.length);
  for (const r of rows) for (const x of r) encodeValue(o, x);
  return o.done();
}

const encodeRun = (changes, last) => new Out(16).u64(changes).i64(last).done();

function r2ContentType(x) {
  if (x.httpMetadata?.contentType) return x.httpMetadata.contentType;
  if (typeof x.writeHttpMetadata === "function") {
    try {
      const h = new Headers();
      x.writeHttpMetadata(h);
      if (h.get("content-type")) return h.get("content-type");
    } catch {}
  }
  return "application/octet-stream";
}

function encodeInfo(o, x) {
  return o.str(x.key).str(x.etag ?? "").str(r2ContentType(x)).u64(x.size ?? 0).u64(x.uploaded ? x.uploaded.getTime() : 0);
}

function encodeR2Page(page) {
  const o = new Out();
  const objs = page.objects ?? [];
  o.u32(objs.length);
  for (const x of objs) encodeInfo(o, x);
  const prefs = page.delimitedPrefixes ?? [];
  o.u32(prefs.length);
  for (const p of prefs) o.str(p);
  o.u8(page.truncated ? 1 : 0);
  o.str(page.truncated ? (page.cursor ?? "") : "");
  return o.done();
}

async function handleCfCall(action, env, ctx, customOnCall) {
  const { target, op, headers, body } = action;
  try {
    if (target === "d1") {
      const name = hdr(headers, "binding");
      const db = env?.[name];
      if (typeof db?.prepare !== "function") return { status: 500, body: enc.encode(`no D1 database bound as ${name}`) };
      if (op === "query" || op === "run") {
        const [sql, params] = decodeD1Call(body);
        const stmt = db.prepare(sql).bind(...params);
        if (op === "query") {
          const [columns = [], ...found] = await stmt.raw({ columnNames: true });
          return { status: 200, body: encodeRows(columns, found) };
        }
        const { meta } = await stmt.run();
        return { status: 200, body: encodeRun(meta?.changes ?? 0, meta?.last_row_id ?? 0) };
      }
      if (op === "batch") {
        const all = decodeStatements(body);
        if (all.length) await db.batch(all.map(([sql, params]) => db.prepare(sql).bind(...params)));
        return { status: 204, body: new Uint8Array(0) };
      }
      return { status: 400, body: enc.encode(`unknown d1 op: ${op}`) };
    }
    if (target === "r2") {
      const name = hdr(headers, "binding");
      const bucket = env?.[name];
      if (typeof bucket?.head !== "function") return { status: 500, body: enc.encode(`no R2 bucket bound as ${name}`) };
      if (op === "head") {
        const o = await bucket.head(hdr(headers, "key"));
        return o ? { status: 200, body: encodeInfo(new Out(), o).done() } : { status: 404, body: new Uint8Array(0) };
      }
      if (op === "get") {
        const o = await bucket.get(hdr(headers, "key"));
        return o ? { status: 200, body: encodeInfo(new Out(), o).bytes(new Uint8Array(await o.arrayBuffer())).done() } : { status: 404, body: new Uint8Array(0) };
      }
      if (op === "range") {
        const offset = Number(hdr(headers, "offset") || 0);
        const length = Number(hdr(headers, "length") || 0);
        const o = await bucket.get(hdr(headers, "key"), length > 0 ? { range: { offset, length } } : undefined);
        return o ? { status: 200, body: new Uint8Array(await o.arrayBuffer()) } : { status: 404, body: new Uint8Array(0) };
      }
      if (op === "put") {
        const o = await bucket.put(hdr(headers, "key"), body.slice(), { httpMetadata: { contentType: hdr(headers, "content-type") || "application/octet-stream" } });
        return { status: 200, body: encodeInfo(new Out(), o).done() };
      }
      if (op === "put_all") {
        const items = decodeR2Items(body);
        let next = 0, stopped = null;
        const worker = async () => {
          while (!stopped && next < items.length) {
            const item = items[next++];
            try {
              await bucket.put(item.key, item.body, { httpMetadata: { contentType: item.contentType } });
            } catch (e) {
              stopped ??= e;
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(6, items.length) }, worker));
        if (stopped) throw stopped;
        return { status: 204, body: new Uint8Array(0) };
      }
      if (op === "delete") {
        await bucket.delete(hdr(headers, "key"));
        return { status: 204, body: new Uint8Array(0) };
      }
      if (op === "delete_many") {
        const keys = decodeKeys(body);
        if (keys.length > 0) await bucket.delete(keys);
        return { status: 204, body: new Uint8Array(0) };
      }
      if (op === "list") {
        const opts = {};
        const prefix = hdr(headers, "prefix"), cursor = hdr(headers, "cursor"), delimiter = hdr(headers, "delimiter"), limit = Number(hdr(headers, "limit") || 0);
        if (prefix) opts.prefix = prefix;
        if (cursor) opts.cursor = cursor;
        if (delimiter) opts.delimiter = delimiter;
        if (limit > 0) opts.limit = limit;
        const page = await bucket.list(opts);
        return { status: 200, body: encodeR2Page(page) };
      }
      return { status: 400, body: enc.encode(`unknown r2 op: ${op}`) };
    }
    if (target === "crypto") {
      if (op === "random") {
        const len = Number(hdr(headers, "n") || 0);
        if (!Number.isInteger(len) || len < 1 || len > 1024) return { status: 400, body: enc.encode("random: 1 to 1024 bytes") };
        return { status: 200, body: crypto.getRandomValues(new Uint8Array(len)) };
      }
      if (Object.hasOwn(CRYPTO, op)) {
        const out = await CRYPTO[op](...decodeParts(body));
        return { status: 200, body: out instanceof Uint8Array ? out : new Uint8Array(out) };
      }
      return { status: 400, body: enc.encode(`unknown crypto op: ${op}`) };
    }
    if (target === "fetch" && op === "send") {
      const r = decodeRequest(body);
      const res = await globalThis.fetch(r.url, { method: r.method, headers: r.headers, body: r.body.length ? r.body : undefined });
      const lines = [...res.headers].map(([k, v]) => `${k}: ${v}\n`).join("");
      return { status: 200, body: new Out().u32(res.status).str(lines).bytes(new Uint8Array(await res.arrayBuffer())).done() };
    }
    if (target === "var" && op === "get") {
      const v = env?.[hdr(headers, "name")];
      return typeof v === "string" ? { status: 200, body: enc.encode(v) } : { status: 404, body: new Uint8Array(0) };
    }
    if (target === "wait" && op === "ms") {
      const ms = Number(hdr(headers, "ms") || 0);
      if (!Number.isFinite(ms) || ms < 0 || ms > 10000) return { status: 400, body: enc.encode("wait: 0 to 10000 ms") };
      await new Promise((r) => setTimeout(r, ms));
      return { status: 204, body: new Uint8Array(0) };
    }
    if (typeof customOnCall === "function") {
      return await customOnCall(action, env, ctx);
    }
    return { status: 400, body: enc.encode(`unhandled call ${target}.${op}`) };
  } catch (e) {
    return { status: 500, body: enc.encode(String(e?.message ?? e)) };
  }
}

/** Zero-import Cloudflare Workers `fetch` handler for a `blood-web` WASM module. */
export function cloudflare(module, options = {}) {
  const worker = createWorker(module, {
    maxRequestBytes: options.maxRequestBytes ?? Number.MAX_SAFE_INTEGER,
    maxSteps: options.maxSteps ?? 1024,
    onCall: (action, env, ctx) => handleCfCall(action, env, ctx, options.onCall),
  });
  return async (request, env, ctx) => {
    try {
      return await worker.fetch(request, env, ctx);
    } catch (e) {
      console.error("blood-cloudflare: worker failed:", e?.stack ?? e);
      return new Response("Internal Server Error\n", { status: 500 });
    }
  };
}
