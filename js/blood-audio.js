// blood-audio.js — dependency-free BWAU v1 coarse-buffer PCM Web Audio applier.
// Mirrors pkg/web/audio.blood byte-for-byte. Registers window.__bw_caps.audio.

const MAGIC = 0x55415742; // "BWAU" LE

let ctx = null;
let master = null;
let masterGainValue = 1;
let muted = false;
let resumeAfterHidden = false;
let visibilityHooked = false;

const buffers = new Map(); // sample id -> AudioBuffer
const voices = new Map(); // voice id -> { voiceId, id, src, gain, panner, retired }

function audioCtor() {
  if (typeof window !== "undefined") {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) return AC;
  }
  if (typeof globalThis !== "undefined") {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (AC) return AC;
  }
  return null;
}

function hookVisibility() {
  if (visibilityHooked) return;
  if (typeof document === "undefined" || typeof document.addEventListener !== "function") return;
  visibilityHooked = true;
  document.addEventListener("visibilitychange", () => {
    if (!ctx) return;
    if (document.visibilityState === "hidden") {
      if (ctx.state === "running" && typeof ctx.suspend === "function") {
        resumeAfterHidden = true;
        const p = ctx.suspend();
        if (p && typeof p.catch === "function") p.catch(() => {});
      }
    } else if (resumeAfterHidden) {
      resumeAfterHidden = false;
      if (typeof ctx.resume === "function") {
        const p = ctx.resume();
        if (p && typeof p.catch === "function") p.catch(() => {});
      }
    }
  });
}

function ensureContext() {
  if (ctx) return ctx;
  const AC = audioCtor();
  if (!AC) return null;
  try {
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : masterGainValue;
    master.connect(ctx.destination);
    hookVisibility();
  } catch {
    ctx = null;
    master = null;
    return null;
  }
  return ctx;
}

function unlockAudio() {
  const c = ensureContext();
  if (!c) return;
  if (c.state === "suspended" && typeof c.resume === "function") {
    const p = c.resume();
    if (p && typeof p.catch === "function") p.catch(() => {});
  }
}

function setMuted(m) {
  muted = !!m;
  if (master) master.gain.value = muted ? 0 : masterGainValue;
}

function setMasterGain(gain) {
  masterGainValue = Number.isFinite(gain) ? gain : 1;
  if (master) master.gain.value = muted ? 0 : masterGainValue;
}

function loadPcm(id, sampleRate, channels, sampleCount, dataOff, bytes, opsEnd, dv) {
  const ch = channels > 0 ? Math.min(32, channels) : 1;
  let sr = sampleRate > 0 ? sampleRate : 48000;
  if (sr < 8000) sr = 8000;
  else if (sr > 96000) sr = 96000;
  const base = opsEnd + dataOff;
  if (base > bytes.byteLength) return;
  const availSamples = Math.floor((bytes.byteLength - base) / 4);
  let frames = Math.floor(sampleCount / ch);
  const maxFrames = Math.floor(availSamples / ch);
  if (frames > maxFrames) frames = maxFrames;
  if (frames <= 0) return;
  const c = ensureContext();
  if (!c) return;
  let buf;
  try {
    buf = c.createBuffer(ch, frames, sr);
  } catch {
    return;
  }
  for (let c0 = 0; c0 < ch; c0++) {
    const dst = buf.getChannelData(c0);
    for (let f = 0; f < frames; f++) {
      dst[f] = dv.getFloat32(base + (f * ch + c0) * 4, true);
    }
  }
  buffers.set(id, buf);
}

function retireVoice(v) {
  if (!v || v.retired) return;
  v.retired = true;
  try { v.src.disconnect(); } catch {}
  try { v.gain.disconnect(); } catch {}
  try { v.panner?.disconnect(); } catch {}
  const cur = voices.get(v.voiceId);
  if (cur && cur.src === v.src) voices.delete(v.voiceId);
}

function setParam(param, value, rampS, now) {
  if (!param) return;
  if (Number.isFinite(rampS) && rampS > 0) {
    try {
      if (typeof param.cancelAndHoldAtTime === "function") {
        param.cancelAndHoldAtTime(now);
      } else if (typeof param.cancelScheduledValues === "function") {
        param.cancelScheduledValues(now);
        param.setValueAtTime(param.value, now);
      }
      param.linearRampToValueAtTime(value, now + rampS);
      return;
    } catch {}
  }
  try {
    if (typeof param.cancelScheduledValues === "function") param.cancelScheduledValues(now);
  } catch {}
  param.value = value;
}

function clampRate(rate) {
  if (!Number.isFinite(rate) || rate <= 0) return 1;
  return Math.max(0.01, Math.min(16, rate));
}

function stopVoice(voiceId, fadeS) {
  const v = voices.get(voiceId);
  if (!v) return;
  voices.delete(voiceId);
  const fade = Number.isFinite(fadeS) && fadeS > 0 ? fadeS : 0;
  const c = ctx;
  if (fade > 0.001 && c) {
    const now = c.currentTime;
    setParam(v.gain.gain, 0, fade, now);
    try {
      v.src.stop(now + fade + 0.02);
    } catch {
      retireVoice(v);
    }
  } else {
    try { v.src.stop(); } catch {}
    retireVoice(v);
  }
}

function playSound(id, voiceId, gain, rate, pan, loopOn, delayS) {
  const c = ensureContext();
  if (!c) return;
  const buf = buffers.get(id);
  if (!buf) return;
  if (voices.has(voiceId)) stopVoice(voiceId, 0);
  const src = c.createBufferSource();
  src.buffer = buf;
  src.loop = !!loopOn;
  try { src.playbackRate.value = clampRate(rate); } catch {}
  const g = c.createGain();
  g.gain.value = Number.isFinite(gain) ? Math.max(0, gain) : 1;
  let panner = null;
  if (pan !== 0 && typeof c.createStereoPanner === "function") {
    panner = c.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, Number.isFinite(pan) ? pan : 0));
  }
  src.connect(g);
  if (panner) {
    g.connect(panner);
    panner.connect(master);
  } else {
    g.connect(master);
  }
  const voice = { voiceId, id, src, gain: g, panner, retired: false };
  src.onended = () => retireVoice(voice);
  voices.set(voiceId, voice);
  const delay = Number.isFinite(delayS) && delayS > 0 ? delayS : 0;
  try {
    src.start(c.currentTime + delay);
  } catch {
    retireVoice(voice);
  }
}

function setVoiceGain(voiceId, gain, rampS) {
  const v = voices.get(voiceId);
  if (!v || !ctx) return;
  const g = Number.isFinite(gain) ? Math.max(0, gain) : 1;
  setParam(v.gain.gain, g, rampS, ctx.currentTime);
}

function setVoiceRate(voiceId, rate, rampS) {
  const v = voices.get(voiceId);
  if (!v || !ctx) return;
  setParam(v.src.playbackRate, clampRate(rate), rampS, ctx.currentTime);
}

function unloadSample(id) {
  buffers.delete(id);
  const victims = [];
  for (const [vid, v] of voices) {
    if (v.id === id) victims.push(vid);
  }
  for (const vid of victims) stopVoice(vid, 0);
}

export function applyAudio(bytes) {
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 16 || dv.getUint32(0, true) !== MAGIC) {
    throw new Error("blood-audio: bad BWAU header");
  }
  const ver = dv.getUint16(4, true);
  if (ver !== 1) throw new Error(`blood-audio: unsupported BWAU v${ver}`);
  const opsLen = dv.getUint32(8, true);
  const dataLen = dv.getUint32(12, true);
  const opsEnd = 16 + opsLen;
  if (opsEnd + dataLen > bytes.byteLength) throw new Error("blood-audio: truncated frame");

  let p = 16;
  const u = () => {
    let v = 0, s = 0, b;
    do { b = bytes[p++]; v |= (b & 127) << s; s += 7; } while (b & 128);
    return v >>> 0;
  };
  const f = () => { const v = dv.getFloat32(p, true); p += 4; return v; };
  const u8 = () => bytes[p++];

  let count = 0;
  while (p < opsEnd) {
    const op = bytes[p++];
    count++;
    switch (op) {
      case 1: // unlock
        unlockAudio();
        break;
      case 2: // set_muted
        setMuted(u8() !== 0);
        break;
      case 3: // set_master_gain
        setMasterGain(f());
        break;
      case 4: { // load_pcm_f32
        const id = u(), sr = u(), ch = u(), n = u(), off = u();
        loadPcm(id, sr, ch, n, off, bytes, opsEnd, dv);
        break;
      }
      case 5: { // play
        const id = u(), voiceId = u(), gain = f(), rate = f(), pan = f();
        const loopOn = u8() !== 0;
        const delay = f();
        playSound(id, voiceId, gain, rate, pan, loopOn, delay);
        break;
      }
      case 6: { // stop
        const voiceId = u(), fade = f();
        stopVoice(voiceId, fade);
        break;
      }
      case 7: { // set_voice_gain
        const voiceId = u(), gain = f(), ramp = f();
        setVoiceGain(voiceId, gain, ramp);
        break;
      }
      case 8: { // set_voice_rate
        const voiceId = u(), rate = f(), ramp = f();
        setVoiceRate(voiceId, rate, ramp);
        break;
      }
      case 9: // unload
        unloadSample(u());
        break;
      default:
        throw new Error("blood-audio: unknown BWAU op " + op);
    }
  }
  return count;
}

if (typeof window !== "undefined") {
  window.__bw_caps = window.__bw_caps || {};
  window.__bw_caps.audio = applyAudio;
}
