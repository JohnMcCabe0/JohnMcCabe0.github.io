// The editor: project state, undo, preview playback, timeline, settings panel, export dialog.
'use strict';
{
const E = Engine, $ = id => document.getElementById(id), { clamp, clipLen } = E;
const esc = s => String(s).replace(/[&<>"']/g, m => `&#${m.charCodeAt(0)};`);
const uid = () => Math.random().toString(36).slice(2, 9);
const fmt = (t, cs = true) => { t = Math.max(0, cs ? Math.round(t * 100) / 100 : t); const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${cs ? s.toFixed(2).padStart(5, '0') : String(Math.floor(s)).padStart(2, '0')}`; };
const parseTime = s => { const p = String(s).trim().split(':').map(Number); return p.length && p.every(n => isFinite(n)) && s.trim() ? p.reduce((a, b) => a * 60 + b, 0) : NaN; };
const MIN = .05; // shortest clip, in timeline seconds

let S = { ratio: 'auto', bg: 'black', clips: [], overlays: [], audio: [], texts: [] };
const sources = new Map();
let sel = null;          // {type:'clips'|'overlays'|'audio'|'texts', id}
let tab = 'Trim', T = 0, pps = 40, fitted = true, hold = false, shift = null, cropRatio = 'free';
const item = () => sel && S[sel.type].find(x => x.id === sel.id);
const clip = () => sel?.type === 'clips' || sel?.type === 'overlays' ? item() : null; // anything with a picture
const isTop = c => S.overlays.includes(c);
const lenOf = x => x.end !== undefined ? x.end - x.start : x.speed ? clipLen(x) : x.out - x.in;
const total = () => E.total(S);
// The clip at time t, plus n, the one fading in over it, while a transition runs.
const at = t => {
  const st = E.starts(S); let i = st.findIndex((s, k) => t < s + clipLen(S.clips[k]) - 1e-6); if (i < 0) i = st.length - 1;
  const two = i >= 0 && i + 1 < st.length && t >= st[i + 1] - 1e-6; return { i, c: S.clips[i], start: st[i] || 0, n: two ? S.clips[i + 1] : null, nstart: st[i + 1] };
};
const startOf = c => isTop(c) ? c.start : E.starts(S)[S.clips.indexOf(c)], within = c => T >= startOf(c) - 1e-6 && T <= startOf(c) + clipLen(c) + 1e-6;
const newClip = (src, a, b, more) => ({ id: uid(), src, in: a, out: b, ...structuredClone(E.CLIP), ...more });

let toastTimer;
function toast(msg, ms = 4500) { $('toast').textContent = msg; $('toast').classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('show'), ms); }

// ---------- undo and keeping work between visits ----------

let hist = [JSON.stringify(S)], hi = 0;
function commit() {
  placeCaptions(true);
  const j = JSON.stringify(S);
  if (j !== hist[hi]) { hist.length = ++hi; hist.push(j); if (hist.length > 200) { hist.shift(); hi--; } store(); }
  refresh();
}
function travel(d) {
  if (!hist[hi + d]) return;
  pause(); hi += d; S = JSON.parse(hist[hi]); if (!item()) sel = null;
  T = Math.min(T, total()); store(); refresh(); seek(T);
}

const idb = new Promise(ok => { try { const r = indexedDB.open('cutting-room', 1); r.onupgradeneeded = () => { r.result.createObjectStore('files'); r.result.createObjectStore('state'); }; r.onsuccess = () => ok(r.result); r.onerror = r.onblocked = () => ok(null); } catch { ok(null); } });
const dbDo = async (name, mode, fn) => { const db = await idb; if (!db) return undefined; return new Promise(ok => { try { const tx = db.transaction(name, mode), r = fn(tx.objectStore(name)); tx.oncomplete = () => ok(r.result); tx.onerror = tx.onabort = () => ok(undefined); } catch { ok(undefined); } }); };
let storeTimer;
function store() { clearTimeout(storeTimer); storeTimer = setTimeout(() => { if (!usesSample()) dbDo('state', 'readwrite', s => s.put(JSON.stringify(S), 'project')); }, 300); }
const pathsIn = P => new Set((P.overlays || []).filter(o => o.follow).map(o => o.follow.path));
const filesIn = P => new Set([...P.clips, ...(P.overlays || []), ...P.audio].flatMap(x => x.rev ? [x.src, x.rev.src] : [x.src]));
const used = () => filesIn(S);
const usesSample = () => [...used()].some(id => sources.get(id)?.sample);

// ---------- adding media ----------

async function addSource(id, file, sample) {
  const src = await E.probe(file); src.id = id; src.sample = sample; sources.set(id, src);
  const alive = () => sources.get(id) === src, redraw = () => drawLanes();
  (async () => { if (src.v) await E.makeThumbs(src, redraw, alive); if (src.a) await E.makePeaks(src, redraw, alive); })().catch(e => console.warn('Timeline pictures:', e));
  return src;
}
async function importFiles(files, onTop, photo) {
  files = [...files]; if (!files.length) return;
  pause(); toast(files.length > 1 ? `Opening ${files.length} files…` : `Opening ${files[0].name}…`, 60000);
  const bad = []; let added = 0, last = null;
  for (const f of files) {
    try {
      const id = uid(), src = await addSource(id, f);
      if (src.kind === 'audio' && !S.clips.length) { sources.delete(id); bad.push(`${f.name}: add a video or photo first, then music to go with it.`); continue; }
      if (src.kind !== 'audio' && onTop && S.clips.length) {
        const start = total() - T > .5 ? T : 0, len = Math.min(src.kind === 'image' ? 4 : src.dur, total() - start);
        last = { id: uid(), src: id, ...structuredClone(E.OVERLAY), start, in: 0, out: len, x: .5, y: .5, fresh: true }; if (src.clear) Object.assign(last, { shape: 'free', shadow: false });
        if (onTop === 'sticker') last.size = 30; else corner(last, 'br'); S.overlays.push(last); sel = { type: 'overlays', id: last.id }; tab = onTop === 'cut' ? 'Cut out' : 'Place'; lasso = onTop === 'cut';
      } else if (src.kind !== 'audio') {
        const mine = x => !sources.get(x.src)?.sample;
        if (S.clips.some(c => !mine(c))) { S.clips = S.clips.filter(mine); S.overlays = S.overlays.filter(mine); S.audio = S.audio.filter(mine); S.texts = S.texts.filter(x => !x.sample); T = 0; }
        last = newClip(id, 0, src.kind === 'image' ? 4 : src.dur, src.kind === 'image' ? { move: 'in', fit: 'fill' } : {}); S.clips.push(last); sel = { type: 'clips', id: last.id };
      } else {
        const room = total() - T > .5 ? T : 0;
        last = { id: uid(), src: id, start: room, in: 0, out: Math.min(src.dur, total() - room), vol: 1, mute: false, fi: 0, fo: 1, ...(onTop?.lib ? { lib: onTop.lib, vol: .6, fo: Math.min(2, total() - room) } : {}) };
        S.audio.push(last); sel = { type: 'audio', id: last.id };
      }
      if (photo) last.photo = photo; added++; dbDo('files', 'readwrite', s => s.put(f, id));
    } catch (e) { bad.push(`${f.name}: ${e.message || e}`); }
  }
  if (added) { fitted = true; commit(); seek(sel.type === 'clips' ? E.starts(S)[S.clips.indexOf(last)] : T); }
  bad.length ? toast(bad.join('\n'), 9000) : lasso ? toast('Draw round the part you want to keep.', 6000) : toast(added > 1 ? `Added ${added} files` : 'Added', 1500);
}
// Puts an overlay in a corner, the middle, or over the whole frame.
function corner(o, where) {
  if (where === 'full') { o.size = 100; o.x = o.y = .5; return; }
  const [W, H] = E.frameSize(S, sources), [w, h] = E.overlayBox(W, H, o, sources.get(o.src)), m = .04 * Math.min(W, H), l = (m + w / 2) / W, t = (m + h / 2) / H;
  o.x = where === 'mid' ? .5 : where[1] === 'l' ? l : 1 - l; o.y = where === 'mid' ? .5 : where[0] === 't' ? t : 1 - t;
}
async function loadSample() {
  toast('Loading the sample clips…', 60000);
  try {
    const get = async (n, type) => { const r = await fetch(n); if (!r.ok) throw new Error(n); return new File([await r.blob()], n.replace('sample-', '').replace(/^./, m => m.toUpperCase()), { type }); };
    const [a, b, m] = await Promise.all([get('sample-sea.mp4', 'video/mp4'), get('sample-train.mp4', 'video/mp4'), get('sample-music.mp3', 'audio/mpeg')]);
    await addSource('s-sea', a, true); await addSource('s-train', b, true); await addSource('s-music', m, true);
    const c1 = newClip('s-sea', 1, 7, { vol: .5, fi: .5 }), c2 = newClip('s-train', 0, 3.5, { vol: .4, tr: { type: 'circle', dur: 1 } }), c3 = newClip('s-train', 3.5, 7.5, { vol: .4, speed: .5, fo: 1, vfo: 1, look: 'seventies', fx: { film: 60 } });
    S = { ratio: 'auto', bg: 'black', clips: [c1, c2, c3], overlays: [], audio: [{ id: uid(), src: 's-music', start: 0, in: 0, out: 16.5, vol: .8, mute: false, fi: 0, fo: 2 }],
      texts: [{ id: uid(), sample: true, text: 'A day by the sea', start: .6, end: 4, x: .5, y: .86, size: 11, color: '#ffffff', style: 'shadow', font: 'Barlow', anim: 'rise' }] };
    sel = { type: 'clips', id: c1.id }; hist = [JSON.stringify(S)]; hi = 0; fitted = true;
    refresh(); seek(1.4); toast('Sample clips. Add your own video to replace them.', 5000);
  } catch (e) { console.warn(e); $('toast').classList.remove('show'); refresh(); }
}
async function boot() { await openProject(); PhotoEditor.tidy(editedPhotos()); }
const editedPhotos = () => [...S.clips, ...S.overlays].map(c => c.photo).filter(Boolean);
async function openProject() {
  const saved = await dbDo('state', 'readonly', s => s.get('project'));
  if (saved) try {
    const P = JSON.parse(saved), ids = filesIn(P);
    if (P.clips.length) {
      for (const id of ids) { const f = await dbDo('files', 'readonly', s => s.get(id)); if (!f) throw new Error('missing file'); await addSource(id, f); }
      for (const id of pathsIn(P)) { const p = await dbDo('files', 'readonly', s => s.get(id)); if (p) E.paths.set(id, p); ids.add(id); }
      S = E.tidy(P); hist = [JSON.stringify(S)]; refresh(); seek(0); toast('Picked up where you left off', 2500);
      const keys = await dbDo('files', 'readonly', s => s.getAllKeys());
      for (const k of keys || []) if (!ids.has(k) && !String(k).startsWith('p-')) dbDo('files', 'readwrite', s => s.delete(k));
      return;
    }
  } catch (e) { console.warn('Could not restore:', e); sources.clear(); }
  loadSample();
}

// ---------- preview ----------

// Two players take turns: P[cur] shows the clip under the playhead, the other one waits with the
// next clip, and both run during a transition. A player holds either a video element or a photo.
const view = $('view'), vctx = view.getContext('2d', { alpha: false });
let playing = false, cur = 0, ac = null, out = null, pi = 0, lastNow = 0;
function makePlayer() {
  const v = document.createElement('video'), p = { v, src: null, img: null, want: null, sent: null, busy: false, ready: null, live: false };
  Object.assign(v, { preload: 'auto', playsInline: true }); v.setAttribute('playsinline', '');
  v.style.cssText = 'position:fixed;width:2px;height:2px;opacity:0;pointer-events:none;left:0;top:0'; document.body.append(v);
  const settle = () => { p.busy = false; if (p.img) return; if (p.want !== p.sent) kick(p); else if (!playing) { draw(); looksSoon(); } };
  v.addEventListener('seeked', settle); v.addEventListener('loadeddata', settle);
  if (v.requestVideoFrameCallback) { const see = (_, m) => { p.mt = m.mediaTime; v.requestVideoFrameCallback(see); }; v.requestVideoFrameCallback(see); } // the exact frame on show, so what follows it doesn't lag
  return p;
}
const P = [makePlayer(), makePlayer()];
// Each overlay has a player of its own, kept in step with the main video.
const TP = new Map();
const topPlayer = o => { if (!TP.has(o.id)) TP.set(o.id, makePlayer()); return TP.get(o.id); };
const topsAt = t => S.overlays.filter(o => t >= o.start - 1e-6 && t < o.start + clipLen(o) - 1e-6);
const wire = p => { if (p.g || !ac) return; p.g = ac.createGain(); p.g.gain.value = 0; ac.createMediaElementSource(p.v).connect(p.g).connect(out); };
function dropTops() { for (const [id, p] of TP) if (!S.overlays.some(o => o.id === id)) { p.v.pause(); p.v.removeAttribute('src'); p.v.load(); p.v.remove(); TP.delete(id); } }
function syncTops() {
  for (const o of S.overlays) {
    const p = topPlayer(o), local = T - o.start, len = clipLen(o); wire(p);
    if (local >= 0 && local < len) {
      if (still(o)) aim(p, o); else {
        const want = srcTime(o, local);
        if (p.v.paused || p.src !== o.src) run(p, o, want); else if (!p.v.seeking && Math.abs(p.v.currentTime - want) > .15 * Math.max(1, o.speed)) p.v.currentTime = want;
      }
      p.g.gain.value = o.mute ? 0 : o.vol * E.fadeAt(local, len, o.fi, o.fo);
    } else { p.g.gain.value = 0; if (!p.v.paused && p.unlocked !== 'now') p.v.pause(); if (local < 0 && local > -1.5 && (p.src !== o.src || p.want !== clamp(o.in, 0, sources.get(o.src).dur - .01))) aim(p, o, o.in); }
  }
}
function kick(p) { p.busy = true; p.since = performance.now(); p.sent = p.want; p.v.currentTime = p.want; }
const setRate = (v, c) => { v.playbackRate = v.defaultPlaybackRate = c.speed; v.preservesPitch = v.webkitPreservesPitch = c.pitch; };
const still = c => E.isImage(sources.get(c?.src));
const srcTime = (c, local) => Math.min(c.out - .02, c.in + Math.max(0, local) * c.speed);
function aim(p, c, time) {
  const src = sources.get(c.src);
  if (still(c)) { p.v.pause(); p.src = c.src; p.img = src.img; p.busy = false; if (!playing) draw(); return; }
  p.img = null;
  if (p.src !== c.src) { p.src = c.src; p.sent = null; p.busy = false; p.v.src = src.url; }
  setRate(p.v, c); p.want = clamp(time, 0, src.dur - .01);
  if (!p.busy || performance.now() - p.since > 1500) { if (Math.abs(p.v.currentTime - p.want) < .002 && p.v.readyState >= 2 && !p.v.seeking) { p.sent = p.want; if (!playing) draw(); } else kick(p); }
}
const shows = (p, c) => p.src !== c.src ? null : p.img || (p.v.readyState >= 2 ? p.v : null);
let lasso = false, aimBox = null; // drawing round something to cut it out; boxing something to follow
const cropping = () => (tab === 'Crop' || lasso) && clip() && !playing;
// The main clips showing now, as the engine wants them, and where an overlay sits among them.
const mains = () => { const a = at(T), f = (p, c, start) => { const s = sources.get(c.src); return { c, local: Math.max(0, T - start), img: shows(p, c), iw: s.w, ih: s.h, st: playing && p.src === c.src && Math.abs(p.mt - p.v.currentTime) < .2 ? p.mt : undefined }; }; return a.c ? [f(P[cur], a.c, a.start), ...(a.n ? [f(P[1 - cur], a.n, a.nstart)] : [])] : []; };
const frame = () => { const [W, H] = E.frameSize(S, sources), k = 1280 / Math.max(W, H); return [W * k, H * k]; };
const spot = o => { const s = sources.get(o.src); return E.placed(...frame(), o, s.w, s.h, mains()); };
function put(o, p) { const s = sources.get(o.src), { x, y, size, ang } = p; Object.assign(o, { x, y, size, ang }); if (o.follow) E.attach(...frame(), o, s.w, s.h, mains(), { x, y, size, ang }); }
function seek(t) {
  T = clamp(t, 0, total()); if (playing) return pause();
  const a = at(T); moveHead(); if (!a.c) return draw();
  if (P[cur].src !== a.c.src && P[1 - cur].src === a.c.src) cur = 1 - cur;
  if (a.n) aim(P[1 - cur], a.n, srcTime(a.n, T - a.nstart));
  aim(P[cur], a.c, srcTime(a.c, T - a.start));
  const show = topsAt(T), c = cropping() && clip(); if (c && isTop(c) && !show.includes(c)) show.push(c);
  for (const o of show) aim(topPlayer(o), o, srcTime(o, T - o.start));
}
function fitStage() {
  const box = $('stage').getBoundingClientRect(), a = view.width / view.height, w = Math.min(box.width - 32, (box.height - 32) * a);
  $('frame').style.width = Math.max(40, w) + 'px'; $('frame').style.height = Math.max(40, w) / a + 'px';
}
function draw() {
  const a = at(T), raw = cropping() ? clip() : null, rs = raw && sources.get(raw.src);
  let [w, h] = raw ? (E.rotated(raw) ? [rs.h, rs.w] : [rs.w, rs.h]) : E.frameSize(S, sources);
  const k = Math.min(1, 1280 / Math.max(w, h)); w = Math.max(2, Math.round(w * k)); h = Math.max(2, Math.round(h * k));
  let layers = mains().filter(l => !raw || l.c === raw);
  const top = o => ({ c: o, local: Math.max(0, T - o.start), img: shows(topPlayer(o), o), iw: sources.get(o.src).w, ih: sources.get(o.src).h });
  let tops = raw ? [] : topsAt(T).filter(o => !aimBox || o !== clip()).map(top); if (raw && isTop(raw)) layers = [top(raw)];
  const both = layers.length > 1; if (playing && both && layers[0].img && !layers[1].img) layers.pop();
  if (a.c && !(layers.every(l => l.img) && (playing || tops.every(l => l.img))) && view.width === w && view.height === h) { overlay(); return; } // hold the last picture while the next loads
  if (view.width !== w || view.height !== h) { view.width = w; view.height = h; fitStage(); }
  if (raw) layers = layers.slice(0, 1).map(l => ({ ...l, c: { ...raw, crop: E.CLIP.crop, vfi: 0, vfo: 0, move: 'none', fx: {}, key: null, cut: null, follow: null } }));
  E.drawFrame(vctx, w, h, raw ? { ...S, texts: [] } : S, T, layers, layers.length > 1 && { type: a.n.tr.type, p: (T - a.nstart) / (a.start + clipLen(a.c) - a.nstart) }, tops);
  overlay();
}

function audioOn() {
  if (!ac) {
    ac = new (window.AudioContext || window.webkitAudioContext)(); out = ac.createGain(); out.connect(ac.destination);
    P.forEach(wire);
  }
  if (ac.state !== 'running') ac.resume();
}
const music = new Map();
function syncMusic() {
  for (const [id, m] of music) if (!S.audio.some(x => x.id === id)) { m.el.pause(); music.delete(id); }
  for (const x of S.audio) {
    let m = music.get(x.id);
    if (!m || m.src !== x.src) { m?.el.pause(); const el = new Audio(sources.get(x.src).url); el.preload = 'auto'; m = { el, src: x.src, g: ac.createGain() }; ac.createMediaElementSource(el).connect(m.g).connect(out); music.set(x.id, m); }
    const local = T - x.start, len = x.out - x.in, on = playing && local >= 0 && local < len && !x.mute && (P[cur].img || !P[cur].v.seeking);
    if (on) {
      const want = x.in + local;
      if (m.el.paused) { m.el.currentTime = want; m.el.play().catch(() => {}); } else if (!m.el.seeking && Math.abs(m.el.currentTime - want) > .18) m.el.currentTime = want;
      m.g.gain.value = x.vol * E.fadeAt(local, len, x.fi, x.fo);
    } else if (!m.el.paused) m.el.pause();
  }
}
// Clips that carry straight on in the same file need no change of player.
const joined = i => { const a = S.clips[i], b = S.clips[i + 1]; return a && b && !still(a) && a.src === b.src && Math.abs(a.out - b.in) < .004 && !E.trLen(S, i + 1); };
function run(p, c, time) {
  p.ready = null; if (still(c)) return aim(p, c);
  if (p.src !== c.src || p.img || Math.abs(p.v.currentTime - time) > .06) aim(p, c, time);
  setRate(p.v, c); p.v.play().catch(e => { if (e.name !== 'AbortError') pause(); });
}
function prep(i) {
  const c = S.clips[i], q = P[1 - cur]; if (!c || joined(i - 1)) return;
  aim(q, c, c.in); q.ready = c.id;
  if (!q.unlocked && !q.img) { q.unlocked = true; q.v.play().then(() => { if (P[cur] !== q && !q.live || !playing) { q.v.pause(); q.v.currentTime = q.want; } }).catch(() => {}); } // phones only let a tap start media
}
function play() {
  if (!S.clips.length) return;
  if (T >= total() - .03) T = 0;
  audioOn(); playing = true; lastNow = performance.now(); $('playicon').setAttribute('d', 'M6 4h4v16H6zM14 4h4v16h-4z'); $('play').setAttribute('aria-label', 'Pause');
  const a = at(T); pi = a.i; P.forEach(p => { p.ready = null; p.live = false; }); P[cur].unlocked = true;
  run(P[cur], a.c, srcTime(a.c, T - a.start));
  if (a.n) { P[1 - cur].live = P[1 - cur].unlocked = true; run(P[1 - cur], a.n, srcTime(a.n, T - a.nstart)); } else prep(pi + 1);
  for (const o of S.overlays) { const p = topPlayer(o); if (p.unlocked || still(o)) continue; wire(p); if (p.src !== o.src) aim(p, o, o.in); p.unlocked = 'now'; p.v.play().then(() => { p.unlocked = true; if (!playing || !topsAt(T).includes(o)) p.v.pause(); }).catch(() => { p.unlocked = true; }); }
  overlay(); requestAnimationFrame(tick);
}
function pause() {
  if (rec?.on) { const was = playing; finishTake(); if (!was) return; }
  if (!playing) return;
  playing = false; P.forEach(p => { p.v.pause(); p.ready = null; p.live = false; }); for (const p of TP.values()) p.v.pause(); for (const m of music.values()) m.el.pause();
  $('playicon').setAttribute('d', 'M7 4v16l13-8z'); $('play').setAttribute('aria-label', 'Play');
  seek(T);
}
function tick(now) {
  if (!playing) return;
  const dt = clamp((now - lastNow) / 1000, 0, .1), c = S.clips[pi]; lastNow = now; if (!c) return pause();
  const st = E.starts(S), end = st[pi] + clipLen(c), p = P[cur], v = p.v, nx = S.clips[pi + 1];
  if (still(c)) T = Math.min(end, T + dt);
  else if (!v.seeking && p.src === c.src && v.readyState >= 2) T = v.ended || v.currentTime >= c.out - .008 ? end : clamp(st[pi] + (v.currentTime - c.in) / c.speed, st[pi], end);
  const q = P[1 - cur], over = nx && E.trLen(S, pi + 1) > 0 && T >= st[pi + 1];
  if (over && !q.live) { q.live = true; run(q, nx, nx.in + (T - st[pi + 1]) * nx.speed); }
  if (T >= end - 1e-4) {
    if (!nx) { T = total(); return pause(); }
    if (joined(pi) && !v.ended) setRate(v, nx);
    else { v.pause(); if (p.g) p.g.gain.value = 0; cur = 1 - cur; if (!P[cur].live) run(P[cur], nx, nx.in); P[0].live = P[1].live = false; }
    pi++; prep(pi + 1);
  }
  P[cur].g.gain.value = E.soundGain(S, pi, T - st[pi]); P[1 - cur].g.gain.value = P[1 - cur].live ? E.soundGain(S, pi + 1, T - st[pi + 1]) : 0;
  if (rec?.on) follower();
  syncMusic(); syncTops(); draw(); moveHead(true); requestAnimationFrame(tick);
}

// Handles drawn over the preview: crop box, box round something to follow, outline being drawn, or boxes round text and overlays.
const boxed = r => { const pos = `left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%`;
  return `<div class="shade"><div style="${pos}"></div></div><div class="crop" style="${pos}">${[['nw', 0, 0], ['n', 50, 0], ['ne', 100, 0], ['e', 100, 50], ['se', 100, 100], ['s', 50, 100], ['sw', 0, 100], ['w', 0, 50]].map(([d, x, y]) => `<b data-d="${d}" style="left:${x}%;top:${y}%;cursor:${d}-resize"></b>`).join('')}</div>`; };
function overlay() {
  const o = $('over'), c = clip(); let html = '';
  if (cropping()) {
    if (lasso) html = `<svg viewBox="0 0 1 1" preserveAspectRatio="none"><path id="loop" d="${c.cut ? 'M' + c.cut.pts.map(p => E.mapping(1, 1, { ...c, crop: E.CLIP.crop, move: 'none', fx: {} }, 0, 1, 1, false).to(...p).map(v => v.toFixed(4)).join(' ')).join('L') + 'Z' : ''}"/></svg>`;
    else {
    html = boxed(c.crop); }
  } else if (aimBox && !playing) html = boxed(aimBox).replace('class="crop"', 'class="crop aim"');
  else if (!playing) {
    for (const o of topsAt(T)) { const q = spot(o); if (!q) continue; const [w, h] = E.overlayBox(view.width, view.height, { ...o, size: q.size }, sources.get(o.src)), on = sel?.id === o.id; html += `<div class="tx ${on ? 'on' : ''}" data-id="${o.id}" data-top="1" style="left:${q.x * 100}%;top:${q.y * 100}%;width:${w / view.width * 100}%;height:${h / view.height * 100}%;transform:translate(-50%,-50%) rotate(${q.ang}deg)">${on ? '<b></b>' : ''}</div>`; }
    for (const x of S.texts) if (T >= x.start && T < x.end) {
    const L = E.layoutText(vctx, view.width, view.height, x);
    html += `<div class="tx ${sel?.id === x.id ? 'on' : ''}" data-id="${x.id}" style="left:${x.x * 100}%;top:${x.y * 100}%;width:${L.w / view.width * 100}%;height:${L.h / view.height * 100}%">${sel?.id === x.id ? '<b></b>' : ''}</div>`;
  } }
  if (o.dataset.h !== html) { o.innerHTML = html; o.dataset.h = html; }
}

// Follow one pointer from press to release.
function drag(e, move, end) {
  e.preventDefault(); hold = true; const id = e.pointerId, x0 = e.clientX, y0 = e.clientY;
  const mv = ev => { if (ev.pointerId === id) move(ev.clientX - x0, ev.clientY - y0, ev); };
  const up = ev => { if (ev.pointerId !== id) return; for (const [n, f] of [['pointermove', mv], ['pointerup', up], ['pointercancel', up]]) window.removeEventListener(n, f); hold = false; end?.(ev); };
  for (const [n, f] of [['pointermove', mv], ['pointerup', up], ['pointercancel', up]]) window.addEventListener(n, f);
}
// The crop ratio in crop units, where the box is a fraction of the rotated source.
function cropAspect(c) {
  if (cropRatio === 'free') return 0;
  const s = sources.get(c.src), [w, h] = E.rotated(c) ? [s.h, s.w] : [s.w, s.h];
  const r = cropRatio === 'original' ? w / h : cropRatio.split(':').reduce((a, b) => a / b);
  return r * h / w;
}
$('over').addEventListener('pointerdown', e => {
  const box = $('frame').getBoundingClientRect(), t = e.target;
  if (picking) { e.preventDefault(); return pickColour((e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height); }
  if (lasso && cropping()) return drawRound(e, box);
  if (t.closest('.crop')) {
    const c = clip(), r0 = { ...(aimBox || c.crop) }, d = t.dataset.d || '', k = aimBox ? 0 : cropAspect(c), m = aimBox ? .02 : .04;
    drag(e, (px, py) => {
      const dx = px / box.width, dy = py / box.height; let { x, y, w, h } = r0;
      if (!d) { x = clamp(x + dx, 0, 1 - w); y = clamp(y + dy, 0, 1 - h); }
      else {
        const L = d.includes('w'), R = d.includes('e'), U = d.includes('n'), D = d.includes('s');
        if (L) w = clamp(r0.w - dx, m, r0.x + r0.w); if (R) w = clamp(r0.w + dx, m, 1 - r0.x);
        if (U) h = clamp(r0.h - dy, m, r0.y + r0.h); if (D) h = clamp(r0.h + dy, m, 1 - r0.y);
        if (k) {
          if (L || R) h = w / k; else w = h * k;
          const mw = L ? r0.x + r0.w : 1 - r0.x, mh = U ? r0.y + r0.h : 1 - r0.y, s = Math.min(1, mw / w, mh / h); w *= s; h *= s;
        }
        if (L) x = r0.x + r0.w - w; if (U) y = r0.y + r0.h - h;
      }
      if (aimBox) Object.assign(aimBox, { x, y, w, h }); else c.crop = { x, y, w, h }; overlay(); cropNote();
    }, () => { if (!aimBox) commit(); });
  } else if (t.closest('.tx')) {
    const id = t.closest('.tx').dataset.id, ty = t.closest('.tx').dataset.top ? 'overlays' : 'texts', it = S[ty].find(q => q.id === id); select(ty, id);
    const x = ty === 'overlays' ? { ...spot(it) } : it, s0 = { x: x.x, y: x.y, size: x.size }, cx = box.left + x.x * box.width, cy = box.top + x.y * box.height, d0 = Math.hypot(e.clientX - cx, e.clientY - cy);
    const scale = t.tagName === 'B';
    drag(e, (px, py, ev) => {
      if (scale) x.size = clamp(s0.size * Math.hypot(ev.clientX - cx, ev.clientY - cy) / d0, ty === 'texts' ? 2 : 5, ty === 'texts' ? 60 : 400);
      else { const snap = v => Math.abs(v - .5) < .015 ? .5 : v; x.x = snap(clamp(s0.x + px / box.width, 0, 1)); x.y = snap(clamp(s0.y + py / box.height, 0, 1)); }
      if (x !== it) { delete it.fresh; put(it, x); } draw(); const o = $('o-size'); if (o) { o.textContent = Math.round(x.size); $('f-size').value = x.size; }
    }, () => { shareStyle(it); commit(); });
  }
});
// Cutting out: one line drawn round the part to keep.
function drawRound(e, box) {
  const c = clip(), src = sources.get(c.src), pts = [], add = ev => { const x = clamp((ev.clientX - box.left) / box.width, 0, 1), y = clamp((ev.clientY - box.top) / box.height, 0, 1), l = pts.at(-1); if (!l || Math.hypot((x - l[0]) * box.width, (y - l[1]) * box.height) > 3) pts.push([x, y]); $('loop')?.setAttribute('d', 'M' + pts.map(p => p.join(' ')).join('L')); };
  $('over').dataset.h = ''; add(e);
  drag(e, (x, y, ev) => add(ev), () => {
    const area = Math.abs(pts.reduce((a, p, i) => { const q = pts[(i + 1) % pts.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
    if (pts.length < 8 || area < .001) { toast('Press and draw all the way round the part you want to keep.'); return overlay(); }
    const [vw, vh] = E.rotated(c) ? [src.h, src.w] : [src.w, src.h], map = E.mapping(vw, vh, { ...c, crop: E.CLIP.crop, move: 'none', fx: {} }, 0, src.w, src.h, false), xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), pad = .025 * Math.sqrt(area);
    c.cut = { pts: pts.map(p => map.from(p[0] * vw, p[1] * vh).map(v => +v.toFixed(5))), soft: c.cut?.soft ?? 12 };
    const x0 = Math.max(0, Math.min(...xs) - pad), y0 = Math.max(0, Math.min(...ys) - pad); c.crop = { x: x0, y: y0, w: Math.min(1, Math.max(...xs) + pad) - x0, h: Math.min(1, Math.max(...ys) + pad) - y0 };
    cropRatio = 'free'; if (!c.follow) c.shadow = false; c.shape = 'free'; lasso = false; commit(); seek(T); toast('Cut out. Use Follow to stick it to something that moves.', 5000);
  });
}
$('over').addEventListener('dblclick', e => { if (e.target.closest('.tx')) $('f-text')?.focus(); });
function cropNote() { const c = clip(), n = $('cropsize'); if (n && c) n.textContent = E.croppedSize(c, sources.get(c.src)).map(Math.round).join(' × ') + ' pixels'; }

// ---------- timeline ----------

const PAD = 18, RULER = 28, TH = 28, OH = 54, VH = 76, AH = 44, GAP = 6, tl = $('tl'), lanes = $('lanes'), lctx = lanes.getContext('2d');
const X = t => PAD + t * pps;
const fitPps = () => Math.max(.5, (tl.clientWidth - PAD * 2 - 8) / Math.max(1, total()));
const maxPps = 240;
// Overlapping music or text goes on extra rows.
function rows(list, end) { const ends = []; return list.map(x => { if (end(x) <= x.start) return 0; let r = ends.findIndex(v => v <= x.start + 1e-6); if (r < 0) r = ends.length; ends[r] = end(x); return r; }); }
function layout() {
  const tr = rows(S.texts, x => x.end), ar = rows(S.audio, x => x.start + x.out - x.in);
  const or = rows(S.overlays, o => o.start + clipLen(o)), nt = Math.max(1, ...tr.map(r => r + 1)), oy = RULER + nt * (TH + 4) + 2, no = Math.max(0, ...or.map(r => r + 1)), vy = oy + no * (OH + 4) + (no ? 2 : 0), ay = vy + VH + GAP;
  return { tr, ar, or, oy, no, vy, ay, h: ay + Math.max(1, ...ar.map(r => r + 1)) * (AH + 4) + 8 };
}
const clipX = (i, st) => X(st[i]) + (shift && i >= shift.i ? shift.sec * pps : 0);
function timeline() {
  placeCaptions();
  if (fitted && !hold) pps = fitPps(); // the scale stays put while something is dragged
  $('zoom').value = 100 * Math.log(pps / fitPps()) / Math.log(maxPps / fitPps()) || 0;
  const L = layout(), st = E.starts(S), here = x => x.end > x.start, on = (t, x) => sel?.type === t && sel.id === x.id ? ' on' : '', H = '<i class="l"></i><i class="r"></i>';
  const box = (t, x, l, y, w, h, name, cls = '') => `<div class="it ${cls}${on(t, x)}" data-t="${t}" data-id="${x.id}" style="left:${l}px;top:${y}px;width:${Math.max(3, w)}px;height:${h}px">${name ? `<span>${esc(name)}</span>` : ''}${H}</div>`;
  $('items').innerHTML =
    S.texts.map((x, i) => !here(x) ? '' : box('texts', x, X(x.start), RULER + L.tr[i] * (TH + 4), (x.end - x.start) * pps, TH, x.text, 'text')).join('') +
    S.clips.map((c, i) => box('clips', c, clipX(i, st) + 1, L.vy, clipLen(c) * pps - 2, VH, clipLen(c) * pps > 46 && [sources.get(c.src).name, c.speed !== 1 && +c.speed.toFixed(2) + '×', c.mute && 'muted'].filter(Boolean).join(', '))).join('') +
    S.overlays.map((o, i) => box('overlays', o, X(o.start), L.oy + L.or[i] * (OH + 4), clipLen(o) * pps, OH, clipLen(o) * pps > 46 && sources.get(o.src).name)).join('') +
    S.audio.map((x, i) => box('audio', x, X(x.start), L.ay + L.ar[i] * (AH + 4), (x.out - x.in) * pps, AH, sources.get(x.src).name)).join('') + S.clips.map((c, i) => { // a button on every join
      const tr = E.trLen(S, i), mid = clipX(i, st) + tr * pps / 2; if (!i || Math.min(clipLen(c), clipLen(S.clips[i - 1])) * pps < 34 || shift) return '';
      return `<button class="join" data-join="${c.id}" aria-pressed="${tr > 0}" aria-label="Transition into this clip" title="${tr ? E.TRANSITIONS.find(t => t[0] === c.tr.type)[1] : 'Add a transition'}" style="left:${mid}px;top:${L.vy + VH - 24}px"><svg viewBox="0 0 24 24"><path d="${tr ? 'M4 5v14l16-14v14z' : 'M12 5v14M5 12h14'}"/></svg></button>`; }).join('');
  $('inner').style.width = Math.max(tl.clientWidth, X(total()) + (fitted ? 0 : tl.clientWidth * .4)) + 'px'; $('inner').style.height = L.h + 'px';
  drawLanes(); moveHead();
}
let laneQueued = false;
function drawLanes() { if (!laneQueued) { laneQueued = true; requestAnimationFrame(() => { laneQueued = false; paintLanes(); }); } }
function paintLanes() {
  const W = tl.clientWidth, L = layout(), H = Math.max(L.h, tl.clientHeight), d = Math.min(2, devicePixelRatio || 1), sx = tl.scrollLeft, g = lctx;
  if (lanes.width !== Math.round(W * d) || lanes.height !== Math.round(H * d)) { lanes.width = Math.round(W * d); lanes.height = Math.round(H * d); lanes.style.width = W + 'px'; lanes.style.height = H + 'px'; }
  g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, W, H);
  const ink = getComputedStyle(lanes).color;
  // ruler
  const step = [.1, .25, .5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800].find(s => s * pps >= 64) || 3600;
  g.font = '500 13px Barlow,Arial,sans-serif'; g.fillStyle = ink; g.textBaseline = 'middle';
  for (let k = Math.max(0, Math.floor((sx - PAD) / pps / step)), t; X(t = k * step) - sx < W; k++) {
    g.fillRect(X(t) - sx, 0, 1, 9); for (let q = 1; q < 5; q++) g.fillRect(X(t + step * q / 5) - sx, 0, 1, 4);
    g.fillText(step < 1 ? fmt(t) : fmt(t, false), X(t) - sx + 5, 15);
  }
  g.globalAlpha = .1; for (const [y, h] of [[RULER, L.oy - RULER - 6], ...(L.no ? [[L.oy, L.vy - L.oy - 6]] : []), [L.vy, VH], [L.ay, L.h - L.ay - 12]]) g.fillRect(0, y, W, h); g.globalAlpha = 1;
  if (!S.texts.length && S.clips.length) g.fillText('Text', 18, RULER + TH / 2 + 1);
  if (!S.audio.length && S.clips.length) g.fillText('Music and voice', 18, L.ay + AH / 2 + 1);
  const wave = (x, src, l, w, mid, half, speed, both) => { // level at each pixel, with volume and fades applied
    if (!src.peaks) return; const len = (x.out - x.in) / speed; g.beginPath();
    for (let px = Math.max(0, Math.floor(-l)); px < w && l + px < W; px += 2) {
      const a = (x.in + px / pps * speed) * E.PEAKS, b = (x.in + (px + 2) / pps * speed) * E.PEAKS; let v = 0;
      for (let k = Math.floor(a); k <= Math.max(a, b - 1); k++) v = Math.max(v, src.peaks[k] || 0);
      v = Math.min(1, v ** .6 * (x.mute ? 0 : x.vol) * E.fadeAt(px / pps, len, x.fi, x.fo)) * half;
      g.rect(l + px, mid - v - .5, 1.5, (both ? v * 2 : v) + 1);
    }
    g.fill();
  };
  const st = E.starts(S);
  const strip = (c, l, y, w, h, wh) => { // filmstrip with its sound underneath
    const src = sources.get(c.src), FH = h - wh; if (l > W || l + w < 0 || w <= 0) return;
    g.save(); g.beginPath(); g.roundRect(l, y, w, h, 5); g.clip(); g.fillStyle = '#34312d'; g.fillRect(l, y, w, h);
    const tw = FH * src.w / src.h, n = src.thumbs.length;
    if (n) for (let x = Math.max(0, Math.floor(-l / tw)) * tw; x < w && l + x < W; x += tw) {
      const k = clamp(Math.floor((c.in + (x + tw / 2) / pps * c.speed) / src.dur * n), 0, n - 1); let im = null;
      for (let o = 0; o < n && !im; o++) im = src.thumbs[k - o] || src.thumbs[k + o]; if (im) g.drawImage(im, l + x, y, tw + .5, FH);
    }
    g.fillStyle = '#d9d4ca'; if (src.a) wave(c, src, l, w, y + h - 2, wh - 5, c.speed, false);
    g.restore();
  };
  S.overlays.forEach((o, i) => strip(o, X(o.start) - sx, L.oy + L.or[i] * (OH + 4), clipLen(o) * pps, OH, 14));
  S.clips.forEach((c, i) => strip(c, clipX(i, st) + 1 - sx, L.vy, clipLen(c) * pps - 2, VH, 24));
  S.clips.forEach((c, i) => { const tr = E.trLen(S, i) * pps, l = clipX(i, st) - sx; if (tr > 0 && l < W && l + tr > 0) { g.fillStyle = 'rgba(255,255,255,.42)'; g.beginPath(); g.moveTo(l, L.vy); g.lineTo(l + tr, L.vy); g.lineTo(l, L.vy + VH); g.fill(); g.fillStyle = 'rgba(0,0,0,.3)'; g.beginPath(); g.moveTo(l + tr, L.vy); g.lineTo(l + tr, L.vy + VH); g.lineTo(l, L.vy + VH); g.fill(); } });
  S.audio.forEach((x, i) => {
    const l = X(x.start) - sx, w = (x.out - x.in) * pps, y = L.ay + L.ar[i] * (AH + 4); if (l > W || l + w < 0) return;
    g.save(); g.beginPath(); g.roundRect(l, y, w, AH, 5); g.clip(); g.fillStyle = '#1c7a7b'; g.fillRect(l, y, w, AH); g.fillStyle = '#b9e6e1'; wave(x, sources.get(x.src), l, w, y + AH / 2, AH / 2 - 3, 1, true); g.restore();
  });
}
function moveHead(follow) {
  $('head').style.transform = `translateX(${X(T)}px)`; $('clock').textContent = fmt(T); $('length').textContent = '/ ' + fmt(total());
  if (follow) { const x = X(T) - tl.scrollLeft; if (x > tl.clientWidth * .85 || x < 0) tl.scrollLeft = X(T) - tl.clientWidth * .15; }
}
function zoomTo(p, anchor = X(T) - tl.scrollLeft) {
  const lo = fitPps(), t = (tl.scrollLeft + anchor - PAD) / pps; pps = clamp(p, lo, Math.max(lo, maxPps)); fitted = pps <= lo * 1.001;
  timeline(); tl.scrollLeft = X(t) - anchor;
}
tl.addEventListener('scroll', drawLanes);
tl.addEventListener('wheel', e => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoomTo(pps * Math.exp(-e.deltaY * .004), e.clientX - tl.getBoundingClientRect().left); } }, { passive: false });
$('zoom').addEventListener('input', e => zoomTo(fitPps() * Math.pow(maxPps / fitPps(), e.target.value / 100)));
$('fit').addEventListener('click', () => { fitted = true; timeline(); tl.scrollLeft = 0; });

function select(type, id) {
  if (rec) closeMic();
  sel = type ? { type, id } : null;
  const c = clip();
  if (c && ['Crop', 'Effects', 'Colour'].includes(tab) && !within(c)) { refresh(); return seek(startOf(c) + E.trLen(S, S.clips.indexOf(c)) + .01); }
  refresh(); if (!playing) draw();
}
// Pull a time toward the playhead and clip edges when close.
function snap(t, skip) { const near = [0, T, ...E.starts(S), total(), ...S.texts.filter(x => x !== skip && x.end > x.start).flatMap(x => [x.start, x.end])]; let b = t, d = 8 / pps; for (const n of near) if (Math.abs(n - t) < d) { d = Math.abs(n - t); b = n; } return b; }

$('inner').addEventListener('pointerdown', e => {
  if (e.button) return;
  const box = $('inner').getBoundingClientRect(), y = e.clientY - box.top, el = e.target.closest('.it'), time = ev => (ev.clientX - $('inner').getBoundingClientRect().left - PAD) / pps;
  const join = e.target.closest('.join'); if (join) return; // handled on click
  tl.focus({ preventScroll: true });
  if (!el) { // ruler or empty space: scrub
    if (e.pointerType === 'touch' && y > RULER) { const sl = tl.scrollLeft; const up = ev => { window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); if (ev.type === 'pointerup' && Math.abs(tl.scrollLeft - sl) < 4) { select(null); seek(time(ev)); } }; window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up); return; }
    if (y > RULER) select(null);
    pause(); seek(time(e)); return drag(e, (x, y2, ev) => seek(time(ev)));
  }
  const type = el.dataset.t, id = el.dataset.id, was = sel?.id === id, handle = e.target.classList.contains('l') ? 'l' : e.target.classList.contains('r') ? 'r' : '';
  pause();
  const x = S[type].find(q => q.id === id), o = structuredClone(x), i = S.clips.indexOf(x), st = E.starts(S);
  if (handle) return drag(e, dx => { trimBy(type, x, o, handle, dx / pps, i, st); timeline(); }, () => { shift = null; commit(); });
  if (e.pointerType === 'touch' && !was) { // first tap selects, so a swipe still scrolls
    const up = ev => { window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); if (ev.type === 'pointerup') select(type, id); };
    window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up); return;
  }
  if (!was) select(type, id);
  let moved = false, to = i;
  drag(e, (dx, dy, ev) => {
    if (!moved && Math.abs(dx) < 5) return; moved = true;
    if (type === 'clips') {
      const node = $('items').querySelector(`[data-id="${id}"]`); node.classList.add('drag'); node.style.transform = `translateX(${dx}px)`;
      const t = time(ev); to = S.clips.filter(c => c !== x).length; let k = 0;
      for (const c of S.clips) { if (c === x) continue; const s = st[S.clips.indexOf(c)]; if (t < s + clipLen(c) / 2) { to = k; break; } k++; }
      const rest = S.clips.filter(c => c !== x), mx = to < rest.length ? X(st[S.clips.indexOf(rest[to])]) : X(total());
      let m = $('mark'); if (!m) { m = document.createElement('div'); m.id = 'mark'; $('items').append(m); } m.style.cssText = `left:${mx - 2}px;top:${layout().vy - 4}px;height:${VH + 8}px`;
    } else {
      const len = lenOf(o); let s = o.start + dx / pps; const a = snap(s, x), b = snap(s + len, x) - len;
      s = Math.max(0, Math.abs(a - s) > 1e-9 ? a : b); x.start = s; if (type === 'texts') { x.end = s + len; if (x.cl) anchor(x); } timeline();
    }
  }, () => {
    if (moved && type === 'clips') { S.clips = S.clips.filter(c => c !== x); S.clips.splice(to, 0, x); commit(); seek(E.starts(S)[to]); }
    else if (moved) { commit(); seek(T); } else if (was || e.pointerType !== 'touch') seek(time(e));
  });
});
$('items').addEventListener('click', e => { const j = e.target.closest('.join'); if (!j) return; pause(); tab = 'Transition'; select('clips', j.dataset.join); });
function trimBy(type, x, o, h, d, i, st) {
  if (type === 'clips') {
    const dur = sources.get(x.src).dur, s = o.speed;
    if (h === 'l' && still(x)) { x.out = Math.max(MIN, o.out - d); shift = { i, sec: o.out - x.out }; T = st[i]; return; } // a photo only has a length
    if (h === 'l') { x.in = clamp(o.in + d * s, 0, o.out - MIN * s); shift = { i, sec: (x.in - o.in) / s }; if (x.in === o.in) shift = null; T = st[i] + E.trLen(S, i); aim(P[cur], x, x.in); }
    else { x.out = clamp(o.out + d * s, o.in + MIN * s, dur); T = st[i] + clipLen(x); aim(P[cur], x, x.out - .03); }
  } else if (type === 'overlays') {
    const dur = sources.get(x.src).dur, s = o.speed, end = o.start + clipLen(o);
    if (h === 'l') { const a = clamp(snap(o.start + d, x) - o.start, Math.max(still(x) ? -1e9 : -o.in / s, -o.start), clipLen(o) - MIN); x.start = o.start + a; if (still(x)) x.out = o.out - a; else x.in = o.in + a * s; T = x.start; }
    else { x.out = clamp(o.in + (snap(end + d, x) - o.start) * s, o.in + MIN * s, still(x) ? 600 : dur); T = clamp(x.start + clipLen(x) - .03, 0, total()); }
    aim(topPlayer(x), x, srcTime(x, T - x.start));
  } else if (type === 'audio') {
    const dur = sources.get(x.src).dur;
    if (h === 'l') { const a = clamp(snap(o.start + d, x) - o.start, Math.max(-o.in, -o.start), o.out - o.in - MIN); x.in = o.in + a; x.start = o.start + a; }
    else x.out = clamp(snap(o.start + o.out - o.in + d, x) - o.start + o.in, o.in + MIN, dur);
  } else if (h === 'l') x.start = clamp(snap(o.start + d, x), 0, o.end - .1); else x.end = Math.max(o.start + .1, snap(o.end + d, x));
  if (x.cl) anchor(x);
}

// ---------- actions ----------

// The frame under the playhead, at full size.
async function frameFile() {
    if (!S.clips.length) return null; pause(); await new Promise(r => setTimeout(r, 120));
    const [w, h] = E.outputSize(S, sources), cv = Object.assign(document.createElement('canvas'), { width: w, height: h }), a = at(T);
    const layer = (p, c, start) => ({ c, local: T - start, img: shows(p, c), iw: sources.get(c.src).w, ih: sources.get(c.src).h });
    await E.loadFonts(S); E.drawFrame(cv.getContext('2d'), w, h, S, T, [layer(P[cur], a.c, a.start), ...(a.n ? [layer(P[1 - cur], a.n, a.nstart)] : [])], a.n && { type: a.n.tr.type, p: (T - a.nstart) / E.trLen(S, a.i + 1) }, topsAt(T).map(o => layer(topPlayer(o), o, o.start)));
    return new File([await new Promise(ok => cv.toBlob(ok, 'image/png'))], `Frame ${fmt(T).replace(/[:.]/g, '-')}.png`, { type: 'image/png' });
}
// A picture back from the photo editor: into the clip it came from, or as a new one.
async function takePhoto(file, photo, at, clear) {
  const c = at && S[at.type].find(c => c.id === at.id); if (!c) return importFiles([file], clear && S.clips.length ? 'sticker' : false, photo);
  const was = sources.get(c.src), id = uid(), now = await addSource(id, file, was.sample); dbDo('files', 'readwrite', s => s.put(file, id));
  if (Math.abs(was.w / was.h / (now.w / now.h) - 1) > .01) { c.crop = { ...E.CLIP.crop }; c.cut = null; } if (isTop(c) && now.clear && !was.clear) Object.assign(c, { shape: 'free', shadow: false });
  c.src = id; c.photo = photo; sel = { type: at.type, id: c.id }; commit(); seek(within(c) ? T : startOf(c)); toast('Put back in the video. Undo brings the old one back.', 3000);
}
const ACT = {
  split() {
    pause(); const x = item();
    if (sel && sel.type !== 'clips' && x) {
      const end = x.start + lenOf(x); if (T <= x.start + MIN || T >= end - MIN) return toast('Move the playhead over the selected item to split it');
      const b = { ...structuredClone(x), id: uid(), start: T };
      if (sel.type === 'texts') x.end = T; else { if (still(x)) { const k = T - x.start; b.out = x.out - k; x.out = x.in + k; } else { b.in = x.in + (T - x.start) * (x.speed || 1); x.out = b.in; } x.fo = b.fi = 0; if (x.speed) x.vfo = b.vfi = 0; }
      S[sel.type].push(b); sel.id = b.id; return commit();
    }
    const { i, c, start, n } = at(T); if (!c) return; const k = T - start;
    if (n) return toast('Move the playhead out of the transition to split');
    if (k < MIN || k > clipLen(c) - MIN) return toast('Move the playhead inside a clip to split it');
    const b = { ...structuredClone(c), id: uid(), in: c.in + k * c.speed }; c.out = b.in; b.fi = b.vfi = 0; c.fo = c.vfo = 0; b.tr = { ...E.CLIP.tr };
    for (const x of S.texts) if (x.cl === c.id && x.a >= b.in) x.cl = b.id;
    S.clips.splice(i + 1, 0, b); sel = { type: 'clips', id: b.id }; commit(); seek(T);
  },
  del() { const x = item(); if (!x) return; pause(); const i = S[sel.type].indexOf(x), ty = sel.type; S[ty].splice(i, 1); const n = ty === 'clips' && (S.clips[i] || S.clips[i - 1]); sel = n ? { type: ty, id: n.id } : null; T = Math.min(T, total()); commit(); seek(T); },
  dup() {
    const x = item(); if (!x) return; pause(); const b = { ...structuredClone(x), id: uid() }, len = sel.type === 'clips' ? 0 : lenOf(x);
    if (sel.type !== 'clips') { b.start = x.start + len; if (sel.type === 'texts') b.end = b.start + len; }
    S[sel.type].splice(S[sel.type].indexOf(x) + 1, 0, b); sel.id = b.id; commit();
  },
  async freeze() {
    const { c, start, n } = at(T); if (!c) return; if (n) return toast('Move the playhead out of the transition first'); if (still(c)) return toast('This is already a still picture');
    pause(); await new Promise(ok => setTimeout(ok, 150)); const src = sources.get(c.src), cv = Object.assign(document.createElement('canvas'), { width: src.w, height: src.h }); cv.getContext('2d').drawImage(P[cur].v, 0, 0, src.w, src.h);
    const file = new File([await new Promise(ok => cv.toBlob(ok, 'image/png'))], 'Freeze frame.png', { type: 'image/png' }), id = uid(); await addSource(id, file, src.sample); dbDo('files', 'readwrite', s => s.put(file, id));
    const k = T - start, i = S.clips.indexOf(c), mid = { ...structuredClone(c), id: uid(), src: id, in: 0, out: 2, speed: 1, rev: null, move: 'none', fi: 0, fo: 0, vfi: 0, vfo: 0, tr: { ...E.CLIP.tr } };
    if (k > MIN && k < clipLen(c) - MIN) { const b = { ...structuredClone(c), id: uid(), in: c.in + k * c.speed, fi: 0, vfi: 0, tr: { ...E.CLIP.tr } }; c.out = b.in; c.fo = c.vfo = 0; for (const x of S.texts) if (x.cl === c.id && x.a >= b.in) x.cl = b.id; S.clips.splice(i + 1, 0, mid, b); }
    else S.clips.splice(k <= MIN ? i : i + 1, 0, mid);
    sel = { type: 'clips', id: mid.id }; commit(); seek(startOf(mid)); toast('Froze this frame for 2 seconds. Drag its end to change that.');
  },
  captions() { pause(); $('cinfo').className = 'note'; $('cinfo').textContent = 'Speech is turned into text on this device. The first time, this downloads the speech model.' + (S.texts.some(x => x.cl) ? ' New captions replace the ones you have.' : ''); $('cfrom').querySelector('[value=clips]').selected = true; show('capset'); $('dlg').showModal(); },
  addtext() {
    if (!S.clips.length) return; pause(); if (T > total() - .5) T = Math.max(0, total() - 3);
    const x = { id: uid(), text: 'Your text', start: T, end: Math.max(T + .5, Math.min(total(), T + 3)), x: .5, y: .5, size: 11, color: '#ffffff', style: 'shadow', font: 'Barlow', anim: 'none' };
    S.texts.push(x); sel = { type: 'texts', id: x.id }; commit(); seek(T); $('f-text')?.select();
  },
  addsticker() { pause(); show('stickset'); $('dlg').showModal(); },
  addtop() { pick('video/*,image/*,.mkv,.mov', true); },
  addmusic() { pause(); show('musicset'); $('dlg').showModal(); library(); }, add() { pick('video/*,audio/*,image/*,.mkv,.mov,.m4a'); }, add2() { ACT.add(); }, sample: loadSample,
  voice() { pause(); rec ? closeMic() : openMic(); refresh(); },
  undo: () => travel(-1), redo: () => travel(1), play: () => rec?.count ? micClick('stop') : playing || rec?.on ? pause() : play(), export: openExport,
  async saveframe() { const f = await frameFile(); if (f) saveFile(f.name, f); },
  photo() { pause(); PhotoEditor.open(); },
};
for (const k of Object.keys(ACT)) $(k)?.addEventListener('click', () => ACT[k]());
let pickTop = false;
function pick(accept, top = false) { pickTop = top; $('file').accept = accept; $('file').value = ''; $('file').click(); }
$('file').addEventListener('change', e => importFiles(e.target.files, pickTop));

// ---------- settings panel ----------

const range = (k, label, min, max, step, val, show) => `<label><span class="head">${label}<output id="o-${k}">${show}</output></span><input id="f-${k}" data-k="${k}" type="range" min="${min}" max="${max}" step="${step}" value="${val}"></label>`;
const check = (k, label, on) => `<label class="check"><input id="f-${k}" data-k="${k}" type="checkbox" ${on ? 'checked' : ''}>${label}</label>`;
const btns = (k, list, now) => `<div class="row">${list.map(([v, l]) => `<button data-set="${k}" data-v="${v}" aria-pressed="${String(now) === String(v)}">${l}</button>`).join('')}</div>`;
const choose = (k, label, list, now) => `<label>${label}<select id="f-${k}" data-k="${k}">${list.map(([v, l]) => `<option value="${v}" ${String(v) === String(now) ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`;
const pc = v => Math.round(v * 100) + '%', sec = v => (+v).toFixed(1) + ' s', sgn = v => (v > 0 ? '+' : '') + Math.round(v), times = v => +(+v).toFixed(2) + '×';
const wrap = a => ((a % 360) + 540) % 360 - 180, deg = a => Math.round(wrap(a)) + '°', SHOW = { ang: deg, cutsoft: v => v, opacity: v => Math.round(v) + '%', border: v => v, trdur: sec, lookAmt: v => Math.round(v), moveAmt: v => v + '%', vol: pc, fi: sec, fo: sec, vfi: sec, vfo: sec, bri: sgn, con: sgn, sat: sgn, warm: sgn, speedlog: v => times(2 ** v), size: v => Math.round(v) };
const maxFade = x => Math.max(.1, Math.min(10, (x.speed ? clipLen(x) : x.out - x.in)));
const sound = x => range('vol', 'Volume', 0, 2, .01, x.vol, pc(x.vol)) + check('mute', 'Mute', x.mute) + range('fi', 'Fade in', 0, maxFade(x), .1, x.fi, sec(x.fi)) + range('fo', 'Fade out', 0, maxFade(x), .1, x.fo, sec(x.fo));
const inout = x => `<div class="two"><label>Start<input id="f-tin" data-k="tin" type="text" value="${fmt(x.in)}"></label><label>End<input id="f-tout" data-k="tout" type="text" value="${fmt(x.out)}"></label></div>`;
const RATIOS = [['auto', 'Match first clip'], ['16:9', '16:9 wide'], ['9:16', '9:16 tall'], ['1:1', '1:1 square'], ['4:5', '4:5 portrait'], ['4:3', '4:3 classic'], ['21:9', '21:9 cinema']];
const frameTab = () => choose('ratio', 'Shape of the finished video', RATIOS, S.ratio) + choose('bg', 'Behind clips that don’t fill it', [['black', 'Black'], ['white', 'White'], ['blur', 'Blurred copy of the clip']], S.bg)
  + `<p class="note">${E.outputSize(S, sources).join(' × ')} pixels at full size</p><div class="row"><button data-act="clear">Start a new project</button></div>`;
const TABS = {
  Trim: c => still(c) ? `<label>Show this picture for, in seconds<input id="f-len" data-k="len" type="text" inputmode="decimal" value="${clipLen(c).toFixed(2)}"></label>${btns('hold', [2, 3, 4, 6, 10].map(v => [v, v + ' s']), +clipLen(c).toFixed(2))}<p class="note">You can also drag its ends on the timeline. Movement is under Effects.</p>` : `${inout(c)}<div class="row"><button data-act="inhere">Start at playhead</button><button data-act="outhere">End at playhead</button></div>
    <p class="note">Using ${fmt(c.out - c.in)} of ${fmt(sources.get(c.src).dur)}. You can also drag the ends of the clip on the timeline.</p><div class="row"><button data-act="whole">Use the whole clip</button></div>`,
  Crop: c => `<label>Crop shape</label>${btns('cropRatio', [['free', 'Free'], ['original', 'Original'], ['16:9', '16:9'], ['9:16', '9:16'], ['1:1', '1:1'], ['4:5', '4:5'], ['4:3', '4:3']], cropRatio)}
    <p class="note" id="cropsize"></p><div class="row"><button data-act="left">Rotate left</button><button data-act="right">Rotate right</button></div>
    <div class="row"><button data-act="fh" aria-pressed="${c.fh}">Flip sideways</button><button data-act="fv" aria-pressed="${c.fv}">Flip upside down</button></div>
    ${isTop(c) ? '' : `<label>In the finished frame</label>${btns('fit', [['fit', 'Show all of it'], ['fill', 'Fill the frame']], c.fit)}`}<div class="row"><button data-act="uncrop">Reset crop</button></div>`,
  Speed: c => still(c) ? '<p class="note">A photo has no speed. Set how long it shows under Trim.</p>' : `${range('speedlog', 'Speed', -3.3219, 3, .01, Math.log2(c.speed), times(c.speed))}${btns('speed', [.25, .5, 1, 1.5, 2, 4].map(v => [v, v + '×']), +c.speed.toFixed(2))}
    <label>Or set the length, in seconds<input id="f-len" data-k="len" type="text" inputmode="decimal" value="${clipLen(c).toFixed(2)}"></label>${check('pitch', 'Keep voices at their normal pitch', c.pitch)}
    <p class="note" id="speednote"></p><div class="row"><button data-do="reverse" aria-pressed="${!!c.rev}">${c.rev ? 'Play forwards again' : 'Play backwards'}</button></div>`,
  Audio: c => sources.get(c.src).a ? sound(c) : '<p class="note">This clip has no sound. Use Music to add a soundtrack.</p>',
  Transition: c => { const i = S.clips.indexOf(c); return !i ? '<p class="note">This is the first clip, so nothing comes before it. Select a later clip, or press the + where two clips meet.</p>' : `<label>From ${esc(sources.get(S.clips[i - 1].src).name)} into this clip</label>${btns('tr', E.TRANSITIONS, c.tr.type)}` + (c.tr.type === 'none' ? '' : range('trdur', 'Length', .2, 3, .1, c.tr.dur, sec(c.tr.dur))) + `<p class="note">The two clips overlap while it runs, so the video gets a little shorter. Their sound crosses over too.</p><div class="row"><button data-act="alltr">Use between every clip</button></div>`; },
  Effects: c => `<label>Look</label><div class="looks">${Object.entries(E.LOOKS).map(([k, v]) => `<button data-set="look" data-v="${k}" aria-pressed="${c.look === k}"><canvas data-look="${k}" width="96" height="54"></canvas>${v[0]}</button>`).join('')}</div>${c.look === 'none' ? '' : range('lookAmt', 'Look strength', 0, 100, 1, c.lookAmt, Math.round(c.lookAmt))}
    <label>Effects</label><div class="row chips">${E.EFFECTS.map(([k, l]) => `<button data-fx="${k}" aria-pressed="${!!c.fx[k]}">${l}</button>`).join('')}</div>${E.EFFECTS.filter(([k]) => c.fx[k] && k !== 'mirror').map(([k, l]) => range('fx-' + k, l, 1, 100, 1, c.fx[k], Math.round(c.fx[k]))).join('')}
    <label>Movement</label>${btns('move', E.MOVES, c.move)}${c.move === 'none' ? '' : range('moveAmt', 'How much it moves', 4, 60, 1, c.moveAmt, c.moveAmt + '%')}
    <div class="row"><button data-act="nofx">Remove all</button><button data-act="allfx">Use on every clip</button></div>`,
  Colour: c => range('bri', 'Brightness', -100, 100, 1, c.bri, sgn(c.bri)) + range('con', 'Contrast', -100, 100, 1, c.con, sgn(c.con)) + range('sat', 'Colour strength', -100, 100, 1, c.sat, sgn(c.sat)) + range('warm', 'Warmth', -100, 100, 1, c.warm, sgn(c.warm))
    + range('vfi', isTop(c) ? 'Fade in' : 'Fade from black', 0, maxFade(c), .1, c.vfi, sec(c.vfi)) + range('vfo', isTop(c) ? 'Fade out' : 'Fade to black', 0, maxFade(c), .1, c.vfo, sec(c.vfo)) + '<div class="row"><button data-act="uncolour">Reset colour</button><button data-act="allcolour">Use on every clip</button></div>',
  Frame: c => frameTab() + '<div class="row"><button data-act="lift">Turn this clip into an overlay</button></div>',
  Place: c => `<label>Position</label>${btns('corner', [['tl', 'Top left'], ['tr', 'Top right'], ['bl', 'Bottom left'], ['br', 'Bottom right'], ['mid', 'Middle'], ['full', 'Whole frame']], '')}
    ${range('size', 'Size', 5, 200, 1, (spot(c) || c).size, Math.round((spot(c) || c).size))}${range('ang', 'Tilt', -180, 180, 1, wrap((spot(c) || c).ang), deg((spot(c) || c).ang))}${range('opacity', 'Opacity', 0, 100, 1, c.opacity, Math.round(c.opacity) + '%')}
    <label>Shape</label>${btns('shape', [['rect', 'Square corners'], ['round', 'Rounded'], ['circle', 'Circle'], ['free', 'Its own outline']], c.shape)}
    ${range('border', 'Border', 0, 10, .5, c.border, c.border)}${c.border ? `<label>Border colour<input id="f-edge" data-k="edge" type="color" value="${c.edge}"></label>` : ''}${check('shadow', 'Soft shadow', c.shadow)}
    ${S.overlays.length > 1 ? '<div class="row"><button data-act="forward">Bring forward</button><button data-act="back">Send back</button></div>' : ''}<div class="row"><button data-act="settle">Move to the main video</button></div><p class="note">Drag it on the preview to move it, or pull its corner to resize.</p>`,
  Follow: c => { const f = c.follow, seen = f && spot(c);
    if (aimBox) return `<p class="note">${aimBox.fix ? 'Put the box back on it, the same way round as before.' : 'Move the box so it fits closely round what you want to follow, such as a head.'}</p>${aimBox.fix || still(at(T).c) ? '' : `<label>Follow it for</label>${btns('span', [['all', 'The whole clip'], ['here', 'While this shows']], aimBox.all ? 'all' : 'here')}`}<div class="row"><button data-do="aim">Cancel</button><button data-do="follow" class="main">${aimBox.fix ? 'Follow from here' : 'Start following'}</button></div>`;
    return f ? `<p class="note">${seen ? 'It sticks to what you boxed. Drag it, resize it or tilt it and it keeps to the new place.' : 'What it follows isn’t in the picture at the playhead, so it is hidden here.'}</p>${seen ? range('ang', 'Tilt', -180, 180, 1, wrap(seen.ang), deg(seen.ang)) : ''}${check('turn', 'Tilt with it', f.turn)}${check('grow', 'Grow and shrink with it', f.grow)}
      <p class="note">If it slips off, move the playhead to where that starts and put it right from there.</p><div class="row"><button data-do="refix">Fix from here</button></div><div class="row"><button data-do="aim">Follow something else</button><button data-act="unfollow">Stop following</button></div>`
      : `<p class="note">Sticks this to something moving in the main video, such as a head, a hand or a car. Move the playhead to where you can see it clearly first.</p><div class="row"><button data-do="aim" class="main">Choose what to follow</button></div>`; },
  'Cut out': c => `${lasso ? `<p class="note">Press and draw all the way round the part you want to keep, then let go.</p><div class="row"><button data-do="lasso">Cancel</button></div>` : `<div class="row"><button data-do="lasso" class="${c.cut ? '' : 'main'}">${c.cut ? 'Draw it again' : 'Draw round a part'}</button>${c.cut ? '<button data-act="uncut">Show the whole picture</button>' : ''}</div>${c.cut ? range('cutsoft', 'Soft edge', 0, 100, 1, c.cut.soft, c.cut.soft) : `<p class="note">Keeps a face or an object and hides the rest${still(c) ? '' : '. The outline stays still, so it suits something that doesn’t move much'}.</p>`}`}
    ${check('keyon', 'Remove the background colour', c.key.on)}${!c.key.on ? '<p class="note">For a picture with a plain background, such as a green screen. The colour is found for you and the main video shows through.</p>' : `<div class="two"><label>Colour to remove<input id="f-keycolor" data-k="keycolor" type="color" value="${c.key.color}"></label><div class="row end"><button data-do="pick" aria-pressed="${picking}">Pick from picture</button></div></div>
    ${range('key-tol', 'How much to remove', 1, 100, 1, c.key.tol, c.key.tol)}${range('key-soft', 'Soft edges', 0, 100, 1, c.key.soft, c.key.soft)}${range('key-spill', 'Clean up coloured edges', 0, 100, 1, c.key.spill, c.key.spill)}<p class="note">${picking ? 'Click the background on the preview.' : 'If parts of the person vanish, remove less. If the background still shows, remove more. An evenly lit screen works best.'}</p>`}`,
};
const TOPTABS = ['Place', 'Follow', 'Cut out', 'Trim', 'Crop', 'Effects', 'Colour', 'Speed', 'Audio'], tabsFor = c => !isTop(c) ? MAINTABS : still(c) ? TOPTABS.slice(0, 7) : TOPTABS, MAINTABS = ['Trim', 'Crop', 'Speed', 'Audio', 'Transition', 'Effects', 'Colour', 'Frame'];
// Green screen: read the colour straight from the footage, before any adjustments.
let picking = false;
function footage(c) { const p = isTop(c) ? topPlayer(c) : P[cur], im = shows(p, c), src = sources.get(c.src); if (!im) return null; const cv = document.createElement('canvas'); cv.width = 160; cv.height = Math.max(2, Math.round(160 * src.h / src.w)); const g = cv.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0, cv.width, cv.height); return g; }
const hexOf = d => { const n = d.length / 4, s = [0, 0, 0]; for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) s[k] += d[i + k] / n; return '#' + s.map(v => Math.round(v).toString(16).padStart(2, '0')).join(''); };
function findScreen(c) { // the more colourful of the two top corners
  const g = footage(c); if (!g) return; const W = g.canvas.width, best = [3, W - 15].map(x => hexOf(g.getImageData(x, 3, 12, 12).data)).map(h => [h, Math.max(...[1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16))) - Math.min(...[1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)))]).sort((a, b) => b[1] - a[1])[0];
  c.key.color = best[0]; if (best[1] < 40) toast('The corners of this clip aren’t a strong colour. Use Pick from picture to choose the background.', 6000);
}
function pickColour(x, y) {
  picking = false; $('stage').classList.remove('picking'); const c = clip(); if (!c) return refresh();
  const k = Math.min(1, 1280 / Math.max(view.width, view.height)), cv = document.createElement('canvas'); cv.width = view.width * k; cv.height = view.height * k; const src = sources.get(c.src), g = cv.getContext('2d', { willReadFrequently: true });
  E.drawFrame(g, cv.width, cv.height, { ...S, texts: [] }, T, [], null, [{ c: { ...c, key: null, bri: 0, con: 0, sat: 0, warm: 0, look: 'none', fx: {}, opacity: 100, vfi: 0, vfo: 0, border: 0, shadow: false, cut: null, ...spot(c), follow: null }, local: T - startOf(c), img: shows(topPlayer(c), c), iw: src.w, ih: src.h }]);
  const d = g.getImageData(clamp(Math.round(x * cv.width) - 2, 0, cv.width - 5), clamp(Math.round(y * cv.height) - 2, 0, cv.height - 5), 5, 5).data; c.key.color = hexOf(d); commit();
}
function speedNote() { const c = clip(), n = $('speednote'); if (!n || !c) return; n.textContent = `${(c.out - c.in).toFixed(1)} s of footage plays in ${clipLen(c).toFixed(1)} s.` + (c.speed < .5 ? ' Footage filmed at 60 or 120 frames a second looks smoothest this slow.' : ''); if (document.activeElement !== $('f-len')) $('f-len').value = clipLen(c).toFixed(2); }
function panel() {
  $('over').classList.toggle('lasso', lasso);
  const x = item(), el = $('panel'); if (x && clip()) { const ok = tabsFor(x); if (!ok.includes(tab)) tab = ok[0]; }
  const focus = document.activeElement?.id; let h = '';
  if (!S.clips.length) h = '<p class="name">Nothing to edit yet</p><p class="note">Settings for the clip you select appear here.</p>';
  else if (rec) h = micPanel();
  else if (!x) h = `<p class="name">Whole video</p>${frameTab()}<p class="note">Select a clip, some text or music on the timeline to change it.</p>`;
  else if (sel.type !== 'audio' && sel.type !== 'texts') h = `<p class="name">${esc(sources.get(x.src).name)}</p>${still(x) ? '<div class="row"><button data-do="photo">Edit this photo</button></div>' : ''}<div class="tabs" role="tablist">${tabsFor(x).map(t => `<button role="tab" id="tab-${t}" data-tab="${t}" aria-selected="${t === tab}">${t}</button>`).join('')}</div>${TABS[tab](x)}`;
  else if (sel.type === 'audio') h = `<p class="name">${esc(sources.get(x.src).name)}</p>${sound(x)}${inout(x)}<p class="note">Drag it along the timeline to change when it starts. Sound past the end of the last clip is left out.</p>${x.lib ? `<p class="note">By Kevin MacLeod. It’s free to use as long as you credit it where you share the video.</p><div class="row"><button data-credit>Copy the credit</button></div>` : ''}${x.voice ? '<div class="row"><button data-mic="again">Record this again</button></div>' : ''}`;
  else h = `<p class="name">${x.cl ? 'Caption' : 'Text'}</p><label>Words<textarea id="f-text" data-k="text" rows="2">${esc(x.text)}</textarea></label>${range('size', 'Size', 2, 60, .5, x.size, Math.round(x.size))}
    <div class="two">${choose('font', 'Typeface', [['Barlow', 'Barlow'], ['Anton', 'Anton'], ['Playfair Display', 'Playfair'], ['Permanent Marker', 'Marker']], x.font)}${choose('style', 'Style', [['plain', 'Plain'], ['shadow', 'Shadow'], ['outline', 'Outline'], ['box', 'Box']], x.style)}</div>
    <label>Colour<input id="f-color" data-k="color" type="color" value="${x.color}"></label>${choose('anim', 'Animation', E.ANIMS, x.anim)}${x.cl ? check('capall', 'Change the style of every caption', capAll) : ''}<p class="note">Drag the words on the preview to place them.${x.cl ? ' Captions follow their clip when you edit it.' : ''}</p>${x.cl ? '<div class="row"><button data-act="nocaps">Delete every caption</button></div>' : ''}`;
  el.innerHTML = h; if (focus && el.querySelector('#' + CSS.escape(focus))) $(focus).focus({ preventScroll: true });
  cropNote(); speedNote(); looksSoon();
}
// Shows each look on the current picture.
let looksWait = 0;
function looksSoon() { if (tab !== 'Effects' || looksWait) return; looksWait = setTimeout(() => {
  looksWait = 0; const c = clip(); if (!c || playing) return; const p = [...P, ...TP.values()].find(q => shows(q, c)); if (!p) return; const src = sources.get(c.src), cv = document.createElement('canvas'); cv.width = 96; cv.height = 54;
  const k = Math.max(96 / src.w, 54 / src.h); cv.getContext('2d').drawImage(shows(p, c), (96 - src.w * k) / 2, (54 - src.h * k) / 2, src.w * k, src.h * k);
  for (const el of $('panel').querySelectorAll('[data-look]')) el.getContext('2d').drawImage(E.process(cv, 96, 54, { ...E.CLIP, look: el.dataset.look }, 0), 0, 0);
}, 60); }
let capAll = true; const STYLE = ['x', 'y', 'size', 'font', 'style', 'color', 'anim'];
const shareStyle = x => { if (x?.cl && capAll) for (const o of S.texts) if (o.cl && o !== x) for (const k of STYLE) o[k] = x[k]; };
$('panel').addEventListener('input', e => {
  if (e.target.dataset.rec) return micSet(e.target);
  const k = e.target.dataset.k, x = item(); if (!k || ['tin', 'tout', 'len'].includes(k)) return;
  const v = e.target.type === 'checkbox' ? e.target.checked : e.target.type === 'range' ? +e.target.value : e.target.value;
  if (k === 'ratio' || k === 'bg') S[k] = v; else if (!x) return;
  else if (k === 'keyon') { x.key.on = v; if (v) findScreen(x); } else if (k === 'keycolor') x.key.color = v; else if (k.startsWith('key-')) x.key[k.slice(4)] = v;
  else if ((k === 'size' || k === 'ang') && isTop(x)) { delete x.fresh; put(x, { ...(spot(x) || x), [k]: v }); } else if (k === 'turn' || k === 'grow') { const p = spot(x); x.follow[k] = v; if (p) put(x, p); } else if (k === 'cutsoft') x.cut.soft = v;
  else if (k === 'capall') { capAll = v; return; } else if (k === 'trdur') x.tr.dur = v; else if (k.startsWith('fx-')) x.fx[k.slice(3)] = v;
  else if (k === 'speedlog') { const near = [.1, .25, .5, 1, 2, 4, 8].find(s => Math.abs(Math.log2(s) - v) < .06); setSpeed(x, near || 2 ** v); } else x[k] = v;
  if (STYLE.includes(k)) shareStyle(x);
  const o = $('o-' + k); if (o) o.textContent = k === 'speedlog' ? times(x.speed) : /^(fx|key)-/.test(k) ? Math.round(v) : SHOW[k](v);
  if (k === 'font' || k === 'text') E.loadFonts(S).then(draw);
  timeline(); speedNote(); if (!playing) draw();
});
$('panel').addEventListener('change', e => {
  const k = e.target.dataset.k, x = item(); if (!k) return;
  if (k === 'tin' || k === 'tout') {
    const v = parseTime(e.target.value), d = sources.get(x.src).dur, m = MIN * (x.speed || 1);
    if (isNaN(v)) { toast('Write times like 12.5 or 1:05.20'); panel(); return; }
    if (k === 'tin') x.in = clamp(v, 0, x.out - m); else x.out = clamp(v, x.in + m, d);
  }
  if (k === 'len') { const v = parseTime(e.target.value); if (!(v > 0)) { toast('Write a length in seconds, such as 8'); panel(); return; } still(x) ? x.out = clamp(v, .1, 600) : setSpeed(x, (x.out - x.in) / v); }
  commit(); if (!playing) seek(T);
});
// Playback pauses nothing: changing speed mid-play keeps the same source moment under the playhead.
function setSpeed(c, v) {
  const inside = within(c), start = startOf(c), k = inside ? (T - start) * c.speed : 0; c.speed = clamp(v, .1, 8);
  for (const f of ['fi', 'fo', 'vfi', 'vfo']) c[f] = Math.min(c[f], clipLen(c));
  if (isTop(c)) return; // the main video keeps its place
  if (inside) { T = startOf(c) + k / c.speed; if (S.clips[pi] === c) P[cur].v.playbackRate = c.speed; }
  T = Math.min(T, total());
}
function setCropShape(c) {
  const k = cropAspect(c); if (!k) return; const r = c.crop, cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  let w = 1, h = 1 / k; if (h > 1) { h = 1; w = k; } c.crop = { w, h, x: clamp(cx - w / 2, 0, 1 - w), y: clamp(cy - h / 2, 0, 1 - h) };
}
function turn(c, d) { // the crop box turns with the picture
  const r = c.crop; c.rot = (c.rot + d + 360) % 360; c.crop = d > 0 ? { x: 1 - r.y - r.h, y: r.x, w: r.h, h: r.w } : { x: r.y, y: 1 - r.x - r.w, w: r.h, h: r.w };
  [c.fh, c.fv] = [c.fv, c.fh]; cropRatio = 'free';
}
const PACT = {
  inhere: c => { if (!within(c)) return toast('Move the playhead over this clip first'); const k = Math.min(T - startOf(c), clipLen(c) - MIN); if (isTop(c)) c.start += k; if (still(c)) c.out = Math.max(MIN, c.out - k); else c.in = clamp(c.in + k * c.speed, 0, c.out - MIN * c.speed); T = startOf(c); },
  outhere: c => { if (!within(c)) return toast('Move the playhead over this clip first'); c.out = clamp(c.in + (T - startOf(c)) * c.speed, c.in + MIN * c.speed, c.out); T = startOf(c) + clipLen(c) - .001; },
  whole: c => { c.in = 0; c.out = sources.get(c.src).dur; }, left: c => turn(c, -90), right: c => turn(c, 90),
  fh: c => { c.fh = !c.fh; c.crop.x = 1 - c.crop.x - c.crop.w; }, fv: c => { c.fv = !c.fv; c.crop.y = 1 - c.crop.y - c.crop.h; },
  uncrop: c => { c.crop = { ...E.CLIP.crop }; c.rot = 0; c.fh = c.fv = false; cropRatio = 'free'; },
  uncolour: c => { c.bri = c.con = c.sat = c.warm = 0; }, allcolour: c => { for (const o of S.clips) for (const k of ['bri', 'con', 'sat', 'warm']) o[k] = c[k]; toast('Colour copied to every clip', 1800); },
  forward: c => { const i = S.overlays.indexOf(c), l = S.overlays; if (i < l.length - 1) [l[i], l[i + 1]] = [l[i + 1], l[i]]; }, back: c => { const i = S.overlays.indexOf(c), l = S.overlays; if (i > 0) [l[i], l[i - 1]] = [l[i - 1], l[i]]; },
  lift: c => {
    if (S.clips.length < 2) return toast('An overlay needs a main video under it. Add another clip first.');
    const start = startOf(c), i = S.clips.indexOf(c); S.clips.splice(i, 1); const o = { ...structuredClone(E.OVERLAY), ...structuredClone(c), start: Math.min(start, Math.max(0, total() - 1)) }; corner(o, 'br'); S.overlays.push(o); sel = { type: 'overlays', id: o.id }; tab = 'Place'; T = o.start;
  },
  uncut: c => { c.cut = null; c.crop = { ...E.CLIP.crop }; if (!sources.get(c.src).clear) c.shape = 'rect'; }, unfollow: c => { const p = spot(c); c.follow = null; if (p) put(c, p); },
  settle: o => { const i = at(T).i, c = { ...structuredClone(E.CLIP), ...structuredClone(o), fit: 'fit' }; for (const k of Object.keys(E.OVERLAY)) if (!(k in E.CLIP)) delete c[k]; S.overlays.splice(S.overlays.indexOf(o), 1); S.clips.splice(i + 1, 0, c); sel = { type: 'clips', id: c.id }; T = startOf(c); },
  alltr: c => { for (const o of S.clips.slice(1)) o.tr = { ...c.tr }; toast('Transition used between every clip', 1800); },
  nofx: c => { c.look = 'none'; c.fx = {}; c.move = 'none'; }, allfx: c => { for (const o of S.clips) { o.look = c.look; o.lookAmt = c.lookAmt; o.fx = { ...c.fx }; } toast('Look and effects copied to every clip', 1800); },
  nocaps: () => { S.texts = S.texts.filter(x => !x.cl); sel = null; },
  clear: () => { S = { ratio: 'auto', bg: 'black', clips: [], overlays: [], audio: [], texts: [] }; sel = null; T = 0; toast('Cleared. Undo brings it back.'); },
};
$('panel').addEventListener('click', e => {
  const b = e.target.closest('button'), c = item(); if (!b) return; const d = b.dataset;
  if (d.mic) return micClick(d.mic);
  if ('credit' in d) return copyText(credit(item().lib), null, toast);
  if (d.tab) { pause(); tab = d.tab; select(sel.type, sel.id); return; }
  pause();
  if (d.do === 'photo') return PhotoEditor.open({ edit: c.photo, file: sources.get(c.src).file, target: { type: sel.type, id: c.id } });
  if (d.do === 'reverse') return reverseClip(c);
  if (d.do === 'pick') { picking = !picking; $('stage').classList.toggle('picking', picking); return panel(); }
  if (d.do === 'lasso') { lasso = !lasso; panel(); return seek(T); }
  if (d.do === 'aim' || d.do === 'refix') { aimAt(c, d.do === 'refix'); panel(); return seek(T); }
  if (d.do === 'follow') return follow(c);
  if (d.set === 'span') { aimBox.all = d.v === 'all'; return panel(); }
  if (d.set === 'corner') { const p = { ...c, ...spot(c) }; corner(p, d.v); delete c.fresh; put(c, p); } if (d.set === 'shape') c.shape = d.v;
  if (d.fx) { if (c.fx[d.fx]) delete c.fx[d.fx]; else c.fx[d.fx] = { mirror: 100, shake: 40, blur: 35 }[d.fx] || 50; }
  if (d.set === 'look' || d.set === 'move') c[d.set] = d.v; if (d.set === 'hold') c.out = c.in + +d.v;
  if (d.set === 'tr') { c.tr.type = d.v; commit(); const i = S.clips.indexOf(c); return seek(d.v === 'none' ? startOf(c) : startOf(c) + E.trLen(S, i) * .5); }
  if (d.act) PACT[d.act](c);
  if (d.set === 'speed') setSpeed(c, +d.v); if (d.set === 'fit') c.fit = d.v;
  if (d.set === 'cropRatio') { cropRatio = d.v; setCropShape(c); }
  commit(); seek(T);
});

// Reversing makes a backwards copy of the part in use, so it plays and trims like any clip. rev remembers the original.
async function reverseClip(c) {
  const flip = (c, o, src, len) => { const a = c.in, b = c.out; c.src = src; c.in = Math.max(0, o + len - b); c.out = o + len - a; };
  S.texts = S.texts.filter(x => x.cl !== c.id);
  if (c.rev) { const { src, a, len } = c.rev; flip(c, a, src, len); c.rev = null; commit(); return seek(startOf(c)); }
  const src = sources.get(c.src), a = c.in, b = c.out, orig = c.src, id = uid(); let file;
  if (!await busy('Reversing the clip', async (report, signal) => { file = await E.reverse(src, a, b, { signal, progress: v => report(v) }); await addSource(id, file, src.sample); })) return;
  dbDo('files', 'readwrite', s => s.put(file, id)); const made = sources.get(id); c.src = id; c.in = 0; c.out = Math.min(made.dur, b - a); c.rev = { src: orig, a, len: b - a }; $('dlg').close(); commit(); seek(startOf(c));
}

// ---------- following ----------

// Shows the box to put round something: over the sticker to begin with, or where the thing was last seen when putting it right.
function aimAt(o, fix) {
  if (aimBox) { aimBox = null; return; }
  const [W, H] = frame(), f = o.follow, L = mains()[0]; if (!L) return;
  if (fix) {
    const p = E.paths.get(f.path), t = L.c.in + L.local * L.c.speed; if (L.c.src !== f.src || still(L.c)) return toast('Move the playhead to the clip with the thing it follows first.');
    const q = p.reduce((a, b) => Math.abs(b[0] - t) < Math.abs(a[0] - t) ? b : a), m = E.mapping(W, H, L.c, L.local, L.iw, L.ih, L.c.fit === 'fill'), [x, y] = m.to(q[1], q[2]); let w = f.w * L.iw * q[3] * m.k / W, h = f.h * L.ih * q[3] * m.k / H; if (E.rotated(L.c)) [w, h] = [h * H / W, w * W / H];
    aimBox = { id: o.id, fix: true, x: clamp(x / W - w / 2, 0, .95), y: clamp(y / H - h / 2, 0, .95), w: Math.min(w, 1), h: Math.min(h, 1), w0: w / q[3], h0: h / q[3], r: q[4] };
  } else {
    const p = spot(o) || o, [bw, bh] = E.overlayBox(W, H, { ...o, size: p.size }, sources.get(o.src)), w = clamp(bw / W, .05, .6), h = clamp(bh / H, .08, .8); aimBox = { id: o.id, all: f ? f.all : true, x: clamp(p.x - w / 2, 0, 1 - w), y: clamp(p.y - h / 2, 0, 1 - h), w, h };
  }
}
async function follow(o) {
  const b = aimBox, [W, H] = frame(), L = mains()[0], c = L?.c; if (!c) return;
  const src = sources.get(c.src), m = E.mapping(W, H, c, L.local, L.iw, L.ih, c.fit === 'fill'), [x, y] = m.from((b.x + b.w / 2) * W, (b.y + b.h / 2) * H), old = b.fix && o.follow;
  let w = b.w * W / m.k / L.iw, h = b.h * H / m.k / L.ih; if (E.rotated(c)) { w = b.h * H / m.k / L.iw; h = b.w * W / m.k / L.ih; }
  const t = c.in + L.local * c.speed, cs = startOf(c), all = old ? old.all : b.all, lo = all ? c.in : Math.max(c.in, c.in + (o.start - cs) * c.speed), hi = all ? c.out : Math.min(c.out, c.in + (o.start + lenOf(o) - cs) * c.speed);
  let got = { path: [[0, x, y, 1, 0]], end: null, start: null, t0: t };
  if (!still(c)) {
    let box = { x, y, w, h }, from = lo, to = hi, prev = null;
    if (old) { // keep what was right, and redo only the side that is further from the first box
      prev = E.paths.get(old.path) || []; box = { x, y, w: old.w, h: old.h, s: Math.sqrt(b.w * b.h / (b.w0 * b.h0)), r: b.r };
      if (t >= old.t0) { prev = prev.filter(p => p[0] < t - 1e-3); from = prev.length ? prev.at(-1)[0] + 1e-3 : lo; } else { prev = prev.filter(p => p[0] > t + 1e-3); to = prev.length ? prev[0][0] - 1e-3 : hi; }
    }
    const pic = $('xview'), done = await busy('Following it through the clip', async (report, signal) => {
      got = await E.track(src, box, t, from, Math.max(to, t), { signal, progress: (v, cv) => { report(v); if (pic.width !== cv.width || pic.height !== cv.height) { pic.width = cv.width; pic.height = cv.height; } pic.getContext('2d').drawImage(cv, 0, 0); pic.hidden = false; } });
    });
    if (!done) return; $('dlg').close();
    if (prev) { const a = got.path[0][0], z = got.path.at(-1)[0]; got.path = [...prev.filter(p => p[0] < a - 1e-4), ...got.path, ...prev.filter(p => p[0] > z + 1e-4)]; got.t0 = old.t0; }
  }
  if (!S.overlays.includes(o)) return;
  const id = uid(), was = spot(o); E.paths.set(id, got.path); dbDo('files', 'readwrite', s => s.put(got.path, id));
  if (old) { old.path = id; }
  else {
    // A sticker not placed yet, or left somewhere else, jumps onto the thing and takes its size. One put on or beside it by hand stays put.
    const p = { ...(was || o) }, [sw, sh] = E.overlayBox(W, H, { ...o, size: p.size }, sources.get(o.src)), bx = b.x + b.w / 2, by = b.y + b.h / 2;
    if (o.fresh || Math.abs(p.x - bx) > (sw / W + b.w) * .8 || Math.abs(p.y - by) > (sh / H + b.h) * .8) { const kx = b.w * W / sw, ky = b.h * H / sh; p.size *= ky > kx * 1.5 ? kx * 1.1 : Math.max(kx, ky); delete o.fresh; p.x = bx; p.y = by; p.ang = 0; }
    o.follow = { path: id, src: c.src, w, h, dx: 0, dy: 0, k: 1, da: 0, turn: true, grow: true, t0: got.t0, all: !!all }; put(o, p);
  }
  if (all && !still(c)) { // show it for as long as the thing is in view
    const P0 = E.paths.get(id), a = Math.max(c.in, P0[0][0]), z = Math.min(c.out, P0.at(-1)[0] + 1 / src.fps); o.start = cs + (a - c.in) / c.speed; const len = Math.max(MIN, (z - a) / c.speed); o.out = o.in + (still(o) ? len : Math.min(len * o.speed, sources.get(o.src).dur - o.in)); o.follow.a = undefined;
  }
  aimBox = null; commit(); const at2 = v => cs + (v - c.in) / c.speed, name = v => fmt(at2(v));
  if (got.end !== null && got.end < hi - .1) { toast(`Lost sight of it at ${name(got.end)}. If you can still see it there, press Fix from here.`, 9000); seek(at2(got.end)); }
  else { toast(got.start !== null && got.start > lo + .1 ? `It can first be followed from ${name(got.start)}.` : 'Following. Drag it to adjust how it sits, or use Tilt if it leans.', 6000); seek(T); }
}

function refresh() {
  if (lasso && (tab !== 'Cut out' || !clip())) lasso = false; if (aimBox && (tab !== 'Follow' || sel?.id !== aimBox.id)) aimBox = null; $('over').classList.toggle('lasso', lasso);
  dropTops(); if (picking && tab !== 'Cut out') { picking = false; $('stage').classList.remove('picking'); }
  const has = S.clips.length > 0; $('empty').hidden = has; $('frame').hidden = !has;
  $('undo').disabled = hi === 0; $('redo').disabled = hi >= hist.length - 1;
  for (const k of ['export', 'play', 'split', 'addtext', 'saveframe', 'addmusic', 'addtop', 'addsticker', 'voice', 'freeze', 'captions']) $(k).disabled = !has; $('dup').disabled = $('del').disabled = !item();
  panel(); timeline(); E.loadFonts(S).then(() => { if (!playing) draw(); });
}

// ---------- keyboard, drop ----------

window.addEventListener('keydown', e => {
  if ($('dlg').open || PhotoEditor.isOpen()) return; const t = e.target, typing = t.matches?.('textarea,select,input:not([type=range]):not([type=checkbox])'), mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if (typing) { if (e.key === 'Escape') t.blur(); return; }
  const fr = 1 / 30, step = d => { const was = T; pause(); seek(was + d); };
  const run = mod ? { z: () => e.shiftKey ? ACT.redo() : ACT.undo(), y: ACT.redo, d: ACT.dup }[k]
    : t.type === 'range' && k.startsWith('arrow') ? null
    : { ' ': t.matches?.('button') ? null : ACT.play, k: ACT.play, s: ACT.split, t: ACT.addtext, delete: ACT.del, backspace: ACT.del, arrowleft: () => step(e.shiftKey ? -1 : -fr), arrowright: () => step(e.shiftKey ? 1 : fr), home: () => step(-1e9), end: () => step(1e9),
      f: ACT.freeze, r: ACT.voice, c: ACT.captions, i: () => clip() && (PACT.inhere(clip()), commit(), seek(T)), o: () => clip() && (PACT.outhere(clip()), commit(), seek(T)), '=': () => zoomTo(pps * 1.4), '+': () => zoomTo(pps * 1.4), '-': () => zoomTo(pps / 1.4), escape: () => select(null) }[k];
  if (run) { e.preventDefault(); run(); }
});
let depth = 0; const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', e => { if (hasFiles(e)) { depth++; $('drop').hidden = false; } });
window.addEventListener('dragleave', e => { if (hasFiles(e) && --depth <= 0) { depth = 0; $('drop').hidden = true; } });
window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('drop', e => { if (!hasFiles(e)) return; e.preventDefault(); depth = 0; $('drop').hidden = true; PhotoEditor.isOpen() ? PhotoEditor.drop(e.dataTransfer.files) : importFiles(e.dataTransfer.files); });

// ---------- stickers ----------

// Each is drawn once as a picture with a clear background, then behaves like any other overlay.
const P_ = (d, more = '') => `<path d="${d}" ${more}/>`, DARK = 'fill="#1d1c1a"', GOLD = 'fill="#f7c531" stroke="#b97f0c" stroke-width="3"';
const OBJECTS = [
  ['Sunglasses', 200, 72, P_('M6 14h188l-3 10H9z', DARK) + P_('M12 20h78c4 0 5 4 4 9-3 22-16 34-36 34-24 0-40-14-46-43zM188 20h-78c-4 0-5 4-4 9 3 22 16 34 36 34 24 0 40-14 46-43z', DARK) + P_('M28 28h22L32 50c-4-6-6-14-4-22zM126 28h22l-18 22c-4-6-6-14-4-22z', 'fill="#fff" opacity=".28"')],
  ['Moustache', 200, 70, P_('M100 22c-10-18-38-20-52-2C38 34 22 40 4 30c6 24 36 36 62 30 16-4 28-12 34-22 6 10 18 18 34 22 26 6 56-6 62-30-18 10-34 4-44-10-14-18-42-16-52 2z', DARK)],
  ['Crown', 200, 150, P_('M18 128 6 38l46 36L100 10l48 64 46-36-12 90z', GOLD) + P_('M18 122h164v20H18z', GOLD) + '<circle cx="100" cy="104" r="11" fill="#d23a20"/><circle cx="56" cy="107" r="8" fill="#2b7fd1"/><circle cx="144" cy="107" r="8" fill="#2b7fd1"/>'],
  ['Top hat', 200, 160, P_('M48 12h104l-7 108H55z', DARK) + P_('M8 118c50-12 134-12 184 0 0 18-40 30-92 30S8 136 8 118z', DARK) + P_('M53 88h94l-2 24H55z', 'fill="#d23a20"')],
  ['Party hat', 140, 180, P_('M70 22 126 166c-34 12-78 12-112 0z', 'fill="#2b7fd1"') + P_('M52 70l44 18 7 18-58-20zM37 108l74 26 7 18-88-26z', 'fill="#f7c531"') + '<circle cx="70" cy="20" r="16" fill="#d23a20"/>'],
  ['Eye mask', 200, 90, P_('M100 30C80 6 40 2 4 12c2 40 24 70 56 70 20 0 30-16 40-26 10 10 20 26 40 26 32 0 54-30 56-70-36-10-76-6-96 18zM36 38c16-10 36-6 46 12-18 10-38 6-46-12zm128 0c-8 18-28 22-46 12 10-18 30-22 46-12z', DARK + ' fill-rule="evenodd"')],
  ['Bow tie', 200, 110, P_('M92 42 14 8C4 30 4 80 14 102l78-34zM108 42l78-34c10 22 10 72 0 94l-78-34z', 'fill="#d23a20"') + P_('M84 36h32v38H84z', 'fill="#9c2512"')],
  ['Speech bubble', 200, 150, P_('M100 6c52 0 92 26 92 60s-40 60-92 60c-10 0-20-1-29-3L30 146l10-34C20 101 8 85 8 66 8 32 48 6 100 6z', 'fill="#fff" stroke="#1d1c1a" stroke-width="7" stroke-linejoin="round"')],
  ['Arrow', 200, 120, P_('M6 44h104V8l84 52-84 52V76H6z', 'fill="#d23a20" stroke="#fff" stroke-width="6" stroke-linejoin="round"')],
  ['Ring', 200, 130, P_('M120 12C60 4 10 32 12 68c2 34 48 52 98 48 48-4 82-28 78-60C184 26 140 8 74 20', 'fill="none" stroke="#d23a20" stroke-width="10" stroke-linecap="round"')],
  ['Burst', 200, 180, P_('M100 6l20 36 38-22-4 42 42 6-34 28 30 32-44 2 4 42-36-22-20 34-18-36-40 18 8-42L4 120l36-26L10 62l44-4-4-42 34 24z', 'fill="#f7c531" stroke="#d23a20" stroke-width="7" stroke-linejoin="round"')],
  ['Heart', 160, 150, P_('M80 140C20 98 6 70 6 46 6 22 24 8 44 8c16 0 28 8 36 22C88 16 100 8 116 8c20 0 38 14 38 38 0 24-14 52-74 94z', 'fill="#d23a20"')],
];
const EMOJI = '😎 😂 🤣 😍 🤩 😱 😡 🤯 🥳 🤔 😴 🤡 👽 🤖 👻 💀 🐶 🐱 🐵 🦁 🐸 🦄 🦇 🦖 👍 👎 👏 🙌 💪 👀 👑 🎩 🕶️ 🎉 🎈 🎁 🔥 💥 ⚡ ⭐ 🌈 💯 💰 🏆 ⚽ 🚀 🚗 🍕'.split(' ');
const svgOf = ([, w, h, d]) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w * 5}" height="${h * 5}">${d}</svg>`;
$('objects').innerHTML = OBJECTS.map((o, i) => `<button type="button" data-o="${i}" title="${o[0]}" aria-label="${o[0]}">${svgOf(o)}</button>`).join('');
$('emoji').innerHTML = EMOJI.map(e => `<button type="button" data-e="${e}">${e}</button>`).join('');
async function stick(name, paint, w, h) {
  const cv = Object.assign(document.createElement('canvas'), { width: w, height: h }), g = cv.getContext('2d', { willReadFrequently: true }); await paint(g);
  // Trim the clear space round it, so its handles fit.
  const d = g.getImageData(0, 0, w, h).data; let a = w, b = h, x1 = 0, y1 = 0; for (let y = 0, i = 3; y < h; y++) for (let x = 0; x < w; x++, i += 4) if (d[i] > 8) { a = Math.min(a, x); b = Math.min(b, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  if (x1 <= a || y1 <= b) return toast('That can’t be drawn as a sticker on this device.');
  const o = Object.assign(document.createElement('canvas'), { width: x1 - a + 5, height: y1 - b + 5 }); o.getContext('2d').drawImage(cv, 2 - a, 2 - b);
  $('dlg').close(); await importFiles([new File([await new Promise(ok => o.toBlob(ok, 'image/png'))], name + '.png', { type: 'image/png' })], 'sticker');
}
const stickEmoji = e => stick(e, g => { g.font = '400px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(e, 320, 320); }, 640, 640);
$('stickset').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.e) stickEmoji(b.dataset.e);
  if (b.dataset.o) { const o = OBJECTS[b.dataset.o], im = new Image(); im.src = 'data:image/svg+xml,' + encodeURIComponent(svgOf(o)); await im.decode(); stick(o[0], g => g.drawImage(im, 0, 0), o[1] * 5, o[2] * 5); }
  if (b.id === 'sphoto') { $('dlg').close(); pick('image/*,video/*', 'cut'); } if (b.id === 'sfile') { $('dlg').close(); pick('image/*', 'sticker'); } if (b.id === 'sclose') $('dlg').close();
  if (b.id === 'sown') { const v = $('semoji').value.trim(); if (v) stickEmoji([...new Intl.Segmenter().segment(v)][0].segment); else $('semoji').focus(); }
});

// ---------- music library ----------

// Kevin MacLeod's music, CC BY 4.0: free to use, edited or not, with this credit beside the video. The wording is the one his site gives.
const credit = t => `"${t}" Kevin MacLeod (incompetech.com)\nLicensed under Creative Commons: By Attribution 4.0 License\nhttp://creativecommons.org/licenses/by/4.0/`;
const credits = () => [...new Set(S.audio.filter(x => x.lib && !x.mute && x.vol > 0 && x.start < total()).map(x => x.lib))].map(credit).join('\n\n');
let tracks = null, mood = 'All', trial = null;
async function library() {
  if (!tracks) {
    $('tracks').innerHTML = '<p class="note">Loading the music…</p>';
    try { const r = await fetch('music/list.json?v=8'); if (!r.ok) throw new Error(r.status); tracks = await r.json(); } catch (e) { console.warn(e); $('tracks').innerHTML = '<p class="note">The music list couldn’t be loaded. You can still use your own music.</p>'; return; }
  }
  $('moods').innerHTML = ['All', ...new Set(tracks.map(t => t.mood))].map(m => `<button type="button" data-mood="${m}" aria-pressed="${m === mood}">${m}</button>`).join('');
  $('tracks').innerHTML = tracks.map((t, i) => mood !== 'All' && t.mood !== mood ? '' : `<div class="track"><button type="button" class="icon" data-try="${i}" aria-label="Listen to ${esc(t.title)}">${PLAY}</button><div><b>${esc(t.title)}</b><p class="note">${fmt(t.dur, false)}, ${esc(t.feel.join(', ').toLowerCase())}</p></div><button type="button" data-use="${i}" aria-label="Add ${esc(t.title)}">Add</button></div>`).join('');
  hush();
}
const PLAY = '<svg viewBox="0 0 24 24"><path class="fill" d="M7 4v16l13-8z"/></svg>', PAUSE = '<svg viewBox="0 0 24 24"><path class="fill" d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>';
function hush() { if (trial) { trial.el.pause(); trial.b.innerHTML = PLAY; trial = null; } }
async function copyText(text, box, say) { try { await navigator.clipboard.writeText(text); say('Credit copied. Paste it where you share the video.'); } catch { if (box) { box.focus(); box.select(); say('Press Ctrl+C to copy the credit.'); } else say(text, 15000); } }
$('musicset').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
  if (d.mood) { mood = d.mood; library(); return $('moods').querySelector('[aria-pressed=true]').focus(); }
  if (b.id === 'mclose') return $('dlg').close();
  if (b.id === 'mown') { $('dlg').close(); return pick('audio/*,.m4a'); }
  if (d.try) { const same = trial?.b === b; hush(); if (same) return; const el = new Audio('music/' + tracks[d.try].file), me = trial = { el, b }; b.innerHTML = PAUSE; el.onended = () => trial === me && hush(); return el.play().catch(err => { if (trial === me) { hush(); if (err.name !== 'AbortError') b.nextElementSibling.lastChild.textContent = 'This one couldn’t be played. Try another.'; } }); }
  if (d.use) {
    const t = tracks[d.use]; hush(); b.disabled = true; b.textContent = 'Adding…';
    try { const r = await fetch('music/' + t.file); if (!r.ok) throw new Error(r.status); const f = new File([await r.blob()], t.title + '.mp3', { type: 'audio/mpeg' }); if (!$('dlg').open) return; $('dlg').close(); await importFiles([f], { lib: t.title }); }
    catch (err) { console.warn(err); b.disabled = false; b.textContent = 'Try again'; }
  }
});
$('dlg').addEventListener('close', hush);
$('xcopy').addEventListener('click', () => copyText($('xcredits').value, $('xcredits'), m => $('xcopied').textContent = m));

// ---------- voice ----------

// Recording happens with the panel open and the preview in view, so you can talk along to the video.
// rec: {stream, node, meter, blocks, on, count, from, t0, began, ...} while the microphone is open.
let rec = null; const micOpts = { play: true, hush: true, clean: true, device: '' };
const RATE = () => ac.sampleRate;
async function openMic() {
  sel = null; audioOn(); const me = rec = { state: 'asking', blocks: [], on: false, peak: 0, heard: false }; refresh();
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(), { name: 'Missing' });
    const c = micOpts.clean, stream = await navigator.mediaDevices.getUserMedia({ audio: { ...(micOpts.device ? { deviceId: { exact: micOpts.device } } : {}), noiseSuppression: c, echoCancellation: c, autoGainControl: c, channelCount: { ideal: 1 } } });
    if (rec !== me) return stream.getTracks().forEach(t => t.stop());
    me.stream = stream; await ac.resume(); if (!ac.hasTake) { await ac.audioWorklet.addModule('recorder-worklet.js?v=8'); ac.hasTake = true; } if (rec !== me) return stream.getTracks().forEach(t => t.stop());
    me.input = ac.createMediaStreamSource(stream); me.node = new AudioWorkletNode(ac, 'take', { numberOfOutputs: 1 }); me.input.connect(me.node); const mute = me.mute = ac.createGain(); mute.gain.value = 0; me.node.connect(mute).connect(ac.destination);
    me.node.port.onmessage = ({ data }) => { if (rec !== me) return; let p = 0; for (const v of data.d) p = Math.max(p, Math.abs(v)); me.peak = Math.max(p, me.peak * .82); if (p > .02) me.heard = true; if (me.on || me.count || me.tail) { const q = new Int16Array(data.d.length); for (let i = 0; i < q.length; i++) q[i] = clamp(data.d[i], -1, 1) * 32767; me.blocks.push({ t: data.t, q }); } };
    stream.getAudioTracks()[0].addEventListener('ended', () => { if (rec === me) { if (me.on) pause(); else closeMic(); toast('The microphone was disconnected.'); refresh(); } });
    me.list = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput' && d.deviceId); me.state = 'ready'; me.opened = performance.now(); refresh(); meter(me);
  } catch (e) {
    if (rec !== me) return; me.stream?.getTracks().forEach(t => t.stop()); me.state = 'error'; if (!['NotAllowedError', 'NotFoundError', 'NotReadableError', 'Missing'].includes(e.name)) console.warn(e);
    me.error = { NotAllowedError: 'This page isn’t allowed to use the microphone. Allow it in your browser, usually from the icon beside the address, then try again.', NotFoundError: 'No microphone was found. Plug one in, then try again.', NotReadableError: 'The microphone is busy in another app. Close that app, then try again.', OverconstrainedError: 'That microphone isn’t there any more. Try again to use another.', Missing: 'This browser doesn’t let pages record sound.' }[e.name] || 'The microphone couldn’t be opened. Try again.'; if (e.name === 'OverconstrainedError') micOpts.device = ''; refresh();
  }
}
function closeMic() { const r = rec; rec = null; if (!r) return; clearTimeout(r.timer); r.stream?.getTracks().forEach(t => t.stop()); r.input?.disconnect(); r.node?.disconnect(); r.mute?.disconnect(); if (out) out.gain.value = 1; $('count').hidden = true; $('recbar').hidden = true; }
function meter(me) {
  if (rec !== me) return; const el = $('level'); if (el) { el.firstChild.style.width = Math.min(100, Math.sqrt(me.peak) * 105) + '%'; el.classList.toggle('loud', me.peak > .97); me.peak *= .97; }
  const q = $('quiet'); if (q) q.hidden = me.heard || performance.now() - me.opened < 4000; if (me.on && !micOpts.play) follower(); const t = $('rectime'); if (t && me.on) t.textContent = fmt(ac.currentTime - me.began, false); requestAnimationFrame(() => meter(me));
}
function micPanel() {
  const r = rec, head = '<p class="name">Record your voice</p>', shut = '<button data-mic="close">Close</button>';
  if (r.state === 'asking') return head + `<p class="note">Your browser may ask whether this page can use the microphone.</p><div class="row">${shut}</div>`;
  if (r.state === 'error') return head + `<p class="warn">${r.error}</p><div class="row">${shut}<button data-mic="retry" class="main">Try again</button></div>`;
  const level = `<div><p class="note">Level</p><div id="level"><i></i></div></div><p class="note" id="quiet" hidden>Nothing is coming through. Check that the right microphone is chosen and isn’t muted.</p>`;
  if (r.on || r.count) return head + `<p class="rectime"><span class="dot"></span><span id="rectime">${r.on ? '0:00' : 'Get ready'}</span></p>${level}<div class="row"><button data-mic="stop" class="main">${r.on ? 'Stop' : 'Cancel'}</button></div><p class="note">${micOpts.play ? 'It stops by itself at the end of the video.' : 'The video stays still while you talk.'} Space also stops it.</p>`;
  const flag = (k, label) => `<label class="check"><input data-rec="${k}" type="checkbox" ${micOpts[k] ? 'checked' : ''}>${label}</label>`;
  return head + `${r.list.length > 1 ? `<label>Microphone<select data-rec="device">${r.list.map((d, i) => `<option value="${esc(d.deviceId)}" ${d.deviceId === (micOpts.device || r.stream.getAudioTracks()[0].getSettings().deviceId) ? 'selected' : ''}>${esc(d.label || 'Microphone ' + (i + 1))}</option>`).join('')}</select></label>` : ''}${level}
    <div class="row"><button data-mic="go" class="main big">Start recording</button></div><p class="note">It counts down from 3, then records from the playhead, at ${fmt(T >= total() - .1 ? 0 : T)}.</p>
    ${flag('play', 'Play the video while I record')}${micOpts.play ? flag('hush', 'Silence the video while I record') : ''}${micOpts.play ? '<p class="note">Wearing headphones? Turn that off to hear the video as you talk.</p>' : ''}${flag('clean', 'Reduce background noise')}<div class="row">${shut}</div>`;
}
function micSet(el) { const k = el.dataset.rec; micOpts[k] = el.type === 'checkbox' ? el.checked : el.value; if (k === 'clean' || k === 'device') { closeMic(); openMic(); } else panel(); }
function micClick(what) {
  if (what === 'close') { closeMic(); return refresh(); } if (what === 'retry') { closeMic(); return openMic(); }
  if (what === 'again') { const x = item(); pause(); S.audio.splice(S.audio.indexOf(x), 1); commit(); seek(x.start); return openMic(); }
  if (what === 'stop') { if (rec.on) return pause(); clearTimeout(rec.timer); rec.count = 0; rec.blocks = []; $('count').hidden = true; return refresh(); }
  if (what === 'go') { audioOn(); if (T >= total() - .1) seek(0); rec.blocks = []; countdown(3); }
}
function countdown(n) { const me = rec; me.count = n; $('count').hidden = false; $('count').textContent = n; if (n === 3) refresh(); me.timer = setTimeout(() => { if (rec !== me) return; if (n > 1) return countdown(n - 1); me.count = 0; $('count').hidden = true; startTake(me); }, 800); }
function startTake(me) {
  me.on = true; me.from = T; me.began = ac.currentTime; me.sync = null; if (micOpts.play) { out.gain.value = micOpts.hush ? 0 : 1; play(); } refresh(); follower();
}
// Notes when the video really started moving, so the voice lines up with what was on screen, and draws the take as it grows.
function follower() {
  const r = rec; if (!r?.on) return; const gone = micOpts.play ? T - r.from : ac.currentTime - r.began;
  if (micOpts.play && !r.sync && gone > .15) r.sync = ac.currentTime - gone;
  const L = layout(), b = $('recbar'); b.hidden = false; b.style.cssText = `left:${X(r.from)}px;top:${L.ay + (L.h - L.ay - 8 > AH + 4 || S.audio.length ? Math.max(0, ...L.ar.map(v => v + 1)) * (AH + 4) : 0)}px;width:${Math.max(2, gone * pps)}px;height:${AH}px`;
}
function wav(blocks, rate) {
  const n = blocks.reduce((a, b) => a + b.q.length, 0), h = new DataView(new ArrayBuffer(44)), w = (o, s) => [...s].forEach((c, i) => h.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); h.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true); h.setUint32(24, rate, true); h.setUint32(28, rate * 2, true); h.setUint16(32, 2, true); h.setUint16(34, 16, true); w(36, 'data'); h.setUint32(40, n * 2, true);
  return new Blob([h, ...blocks.map(b => b.q)], { type: 'audio/wav' });
}
async function finishTake() {
  const r = rec; if (!r?.on) return; r.on = false; r.tail = true; const end = ac.currentTime, from = r.from; await new Promise(ok => setTimeout(ok, 120)); // the last words are still on their way
  const late = r.stream.getAudioTracks()[0]?.getSettings?.().latency || 0, blocks = r.blocks, start = (r.sync ?? r.began) + late; closeMic();
  const t0 = blocks[0]?.t, len = end + late - start; if (t0 === undefined || len < .3) { refresh(); return toast('That was too short to keep.'); }
  const id = uid(), n = 1 + Math.max(0, ...[...sources.values()].map(s => +(/^Voice (\d+)\.wav$/.exec(s.name)?.[1] || 0))), file = new File([wav(blocks, RATE())], `Voice ${n}.wav`, { type: 'audio/wav' });
  try {
    const src = await addSource(id, file); dbDo('files', 'readwrite', s => s.put(file, id));
    const a = clamp(start - t0, 0, src.dur), x = { id: uid(), src: id, start: from, in: a, out: clamp(a + len, a + .1, src.dur), vol: 1, mute: false, fi: 0, fo: 0, voice: true };
    S.audio.push(x); sel = { type: 'audio', id: x.id }; commit(); seek(from); toast('Recorded. Press play to hear it with the video.', 5000);
  } catch (e) { console.warn(e); refresh(); toast('The recording couldn’t be saved. ' + (e.message || '')); }
}

// ---------- captions ----------

// A caption belongs to a clip and a moment in its footage, so it moves with the clip when you trim, reorder or change speed.
function placeCaptions(drop) {
  const st = E.starts(S);
  if (drop) S.texts = S.texts.filter(x => !x.cl || S.clips.some(c => c.id === x.cl));
  // An overlay that follows something keeps to its clip in the same way, until it is moved by hand.
  S.overlays = S.overlays.filter(o => {
    const f = o.follow; if (!f) return true; const has = (c, t) => c.src === f.on && t >= c.in - 1e-3 && t < c.out;
    let c = S.clips.find(c => c.id === f.cl), byHand = f.a === undefined || Math.abs(o.start - f.start) > 1e-6 || Math.abs(lenOf(o) - f.len) > 1e-6;
    if (!byHand) { if (!c || !has(c, f.a)) { const d = S.clips.find(c => has(c, f.a)) || (!c && S.clips.find(c => c.src === f.on && c.in < f.b && c.out > f.a)); if (d) { c = d; f.cl = d.id; } } if (!c) return false; if (c.src !== f.on) byHand = true; }
    if (byHand) { const q = at(o.start + 1e-4); if (!q.c) return true; c = q.c; f.cl = c.id; f.on = c.src; f.a = c.in + (o.start - q.start) * c.speed; f.b = f.a + lenOf(o) * c.speed; }
    else { const a = Math.max(f.a, c.in); o.start = st[S.clips.indexOf(c)] + (a - c.in) / c.speed; if (still(o)) o.out = o.in + Math.max(MIN, (f.b - a) / c.speed); }
    f.start = o.start; f.len = lenOf(o); return true;
  });
  for (const x of S.texts) if (x.cl) {
    const i = S.clips.findIndex(c => c.id === x.cl), c = S.clips[i]; if (!c) continue;
    const len = clipLen(c), a = clamp((x.a - c.in) / c.speed, 0, len), b = clamp((x.b - c.in) / c.speed, 0, len);
    if (b - a < .08) x.start = x.end = -1; else { x.start = st[i] + a; x.end = st[i] + b; }
  }
}
function anchor(x) { // after a caption is moved by hand, or first made
  const { c, start } = at((x.start + x.end) / 2); if (!c) return; x.cl = c.id; x.a = c.in + (x.start - start) * c.speed; x.b = c.in + (x.end - start) * c.speed;
}
// Turns timed words into short lines that break at pauses and sentence ends.
function toLines(words, max) {
  const out = []; let w = [];
  const flush = () => { if (w.length) out.push({ text: w.map(x => x.text).join('').trim(), start: w[0].start, end: w.at(-1).end }); w = []; };
  for (const x of words) {
    const text = w.map(y => y.text).join('').trim(), prev = w.at(-1);
    if (prev && (x.start - prev.end > .6 || (text + x.text).length > max || (/[.!?…]$/.test(prev.text.trim()) && text.length > max * .3) || x.end - w[0].start > 6)) flush();
    w.push(x);
  }
  flush();
  out.forEach((l, i) => { const next = out[i + 1]?.start ?? Infinity; l.end = Math.max(l.start + .3, Math.min(next, Math.max(l.end + .25, l.start + .9))); });
  return out.filter(l => l.text);
}
let speech = null;
// The project's sound as the speech model wants it: 16 kHz, one channel.
async function spokenSound(from, signal) {
  const mute = l => l.map(x => ({ ...x, mute: true })), P2 = structuredClone(S); if (from === 'clips') P2.audio = mute(P2.audio); if (from === 'audio') { P2.clips = mute(P2.clips); P2.overlays = mute(P2.overlays); }
  for (const x of [...P2.clips, ...P2.overlays, ...P2.audio]) { x.fi = x.fo = 0; if (!x.mute) x.vol = Math.max(.5, x.vol); }
  const mix = new E.Mixer(P2, sources); if (mix.silent) return null;
  const out = new Float32Array(Math.ceil(total() * 16000)); let n = 0;
  for (let b; (b = await mix.next(48000));) { if (signal.aborted) { mix.stop(); throw new DOMException('Cancelled', 'AbortError'); } const l = b.getChannelData(0), r = b.getChannelData(1); for (let i = 0; i + 2 < l.length; i += 3) out[n++] = (l[i] + r[i] + l[i + 1] + r[i + 1] + l[i + 2] + r[i + 2]) / 6; await E.breathe(); }
  return out.subarray(0, n);
}
function transcribe(pcm, opts, report, signal) {
  return new Promise((ok, no) => {
    speech ||= new Worker('captions-worker.js', { type: 'module' });
    const quit = e => { speech?.terminate(); speech = null; no(e); };
    signal.addEventListener('abort', () => quit(new DOMException('Cancelled', 'AbortError')), { once: true });
    speech.onerror = e => { e.preventDefault?.(); quit(new Error('Automatic captions couldn’t start. They need an internet connection the first time, and a page that is allowed to download the speech model.')); };
    speech.onmessage = ({ data: m }) => { if (m.type === 'progress') report(m); else if (m.type === 'done') ok(m.words); else quit(new Error(m.message)); };
    speech.postMessage({ pcm, ...opts }, [pcm.buffer]);
  });
}
$('cgo').addEventListener('click', async () => {
  const from = $('cfrom').value, opts = { model: $('cmodel').value, language: $('clang').value, translate: $('cenglish').checked }, max = +$('clen').value;
  const done = await busy('Writing captions', async (report, signal) => {
    report(0, 'Listening'); const pcm = await spokenSound(from, signal); if (!pcm) throw new Error('There is no sound to listen to. Unmute a clip or choose another source.');
    const words = await transcribe(pcm.slice(), opts, m => report(m.value, m.label), signal), lines = toLines(words, max);
    if (!lines.length) throw new Error('No speech was found in this sound.');
    const old = S.texts.find(x => x.cl), look = old ? { x: old.x, y: old.y, size: old.size, color: old.color, style: old.style, font: old.font, anim: old.anim } : { x: .5, y: .88, size: 7, color: '#ffffff', style: 'box', font: 'Barlow', anim: 'none' };
    S.texts = S.texts.filter(x => !x.cl);
    for (const l of lines) { const x = { id: uid(), ...look, text: l.text, start: l.start, end: Math.min(l.end, total()) }; anchor(x); S.texts.push(x); }
    sel = null; commit(); seek(lines[0].start + .05); toast(`Added ${lines.length} caption${lines.length > 1 ? 's' : ''}. Select one to correct its words or change the style.`, 6000);
  }, 'capset');
  if (done) $('dlg').close();
});
$('cclose').addEventListener('click', () => $('dlg').close());

// ---------- export ----------

// Runs a slow job behind the progress window. Resolves to true when it finished.
async function busy(title, fn, back) {
  pause(); job = new AbortController(); $('xtitle').textContent = title; $('xview').hidden = true; $('xbar').value = 0; $('xstat').textContent = 'Starting'; show('working'); if (!$('dlg').open) $('dlg').showModal();
  try { await fn((v, label) => { $('xbar').value = v; $('xstat').textContent = label || Math.floor(v * 100) + '%'; }, job.signal); return true; }
  catch (e) { const quiet = e.name === 'AbortError'; if (!quiet) console.warn(e); if (back) { show(back); if (!quiet) { $('cinfo').className = 'warn'; $('cinfo').textContent = e.message; } } else { $('dlg').close(); if (!quiet) toast(e.message, 7000); } return false; }
  finally { job = null; }
}

let job = null, result = null;
const show = id => { for (const k of ['setup', 'capset', 'stickset', 'musicset', 'working', 'done']) $(k).hidden = k !== id; };
const mb = b => b < 1e6 ? Math.max(1, Math.round(b / 1e3)) + ' KB' : b < 1e9 ? (b / 1e6).toFixed(b < 1e7 ? 1 : 0) + ' MB' : (b / 1e9).toFixed(1) + ' GB';
function exportOpts() { const [W, H] = E.outputSize(S, sources, +$('xsize').value), fps = +$('xfps').value; return { format: $('xformat').value, W, H, fps, bitrate: E.videoBitrate(W, H, fps, $('xq').value) }; }
function openExport() {
  pause(); show('setup');
  const own = E.outputSize(S, sources), short = Math.min(...own), srcFps = Math.max(0, ...[...S.clips, ...S.overlays].map(c => sources.get(c.src).fps)) || 30, match = [24, 25, 30, 50, 60].reduce((a, b) => Math.abs(b - srcFps) < Math.abs(a - srcFps) ? b : a), keep = $('xsize').value;
  $('xsize').innerHTML = `<option value="0">Full size, ${own.join(' × ')}</option>` + [2160, 1440, 1080, 720, 480].filter(v => v < short).map(v => `<option value="${v}">${v}p, ${E.outputSize(S, sources, v).join(' × ')}</option>`).join('');
  if ([...$('xsize').options].some(o => o.value === keep)) $('xsize').value = keep;
  $('xfps').innerHTML = [match, ...[24, 30, 60].filter(f => f !== match)].map((f, i) => `<option value="${f}">${f} a second${i ? '' : ', like your clips'}</option>`).join('');
  $('dlg').showModal(); info();
}
let infoRun = 0;
async function info() {
  const o = exportOpts(), run = ++infoRun, n = $('xinfo'); n.className = ''; n.textContent = `${fmt(total(), false)} long, about ${mb((o.bitrate + 192000) / 8 * total())}`;
  const c = await E.codecs(o.format, o.W, o.H, o.fps, o.bitrate); if (run !== infoRun) return;
  const loud = [...S.clips, ...S.overlays].some(x => sources.get(x.src).a && !x.mute) || S.audio.length;
  $('xgo').disabled = !c.video || (loud && !c.audio);
  if (!c.video) { n.className = 'warn'; n.textContent = 'This browser can’t write this format at this size. Try the other format or a smaller size.'; }
  else if (loud && !c.audio) { n.className = 'warn'; n.textContent = 'This browser can’t write sound in this format. Try the other format.'; }
}
$('setup').addEventListener('change', info); $('setup').addEventListener('submit', e => { e.preventDefault(); if (!$('xgo').disabled) $('xgo').click(); });
$('xclose').addEventListener('click', () => $('dlg').close());
$('xstop').addEventListener('click', () => job?.abort());
$('dlg').addEventListener('cancel', e => { if (job) e.preventDefault(); });
$('dlg').addEventListener('close', () => { $('xvideo').pause(); });
$('xback').addEventListener('click', () => $('dlg').close());
window.addEventListener('beforeunload', e => { if (job) e.preventDefault(); });
$('xgo').addEventListener('click', async () => {
  const o = exportOpts(), t0 = performance.now(), xc = $('xview').getContext('2d'); job = new AbortController(); show('working'); $('xtitle').textContent = 'Exporting'; $('xview').hidden = false; $('xbar').value = 0; $('xstat').textContent = 'Starting';
  const k = Math.min(1, 640 / Math.max(o.W, o.H)); $('xview').width = o.W * k; $('xview').height = o.H * k; let last = 0;
  try {
    const blob = await E.render(structuredClone(S), sources, o, { signal: job.signal, progress(p, cv) {
      $('xbar').value = p; const now = performance.now(); if (now - last < 200 && p < 1) return; last = now; xc.drawImage(cv, 0, 0, $('xview').width, $('xview').height);
      const left = (now - t0) / p * (1 - p) / 1000; $('xstat').textContent = `${Math.floor(p * 100)}%` + (now - t0 > 2000 ? `, about ${left < 60 ? Math.ceil(left) + ' s' : Math.ceil(left / 60) + ' min'} left` : '');
    } });
    if (result) URL.revokeObjectURL(result.url);
    const name = ($('xname').value.trim() || 'My video').replace(/[\\/:*?"<>|]/g, '-').replace(/\.(mp4|webm)$/i, '') + '.' + o.format;
    result = { blob, name, url: URL.createObjectURL(blob) }; $('xvideo').src = result.url; $('xdone').textContent = `${name}, ${o.W} × ${o.H}, ${mb(blob.size)}`; $('xcredit').hidden = !credits(); $('xcredits').value = credits(); show('done');
  } catch (e) {
    show('setup'); if (e.name !== 'AbortError') { console.error(e); $('xinfo').className = 'warn'; $('xinfo').textContent = e.message || 'The export failed. Try a smaller size.'; }
  } finally { job = null; }
});
$('xsave').addEventListener('click', () => saveFile(result.name, result.blob));
// On claude.ai a file is saved through the downloads capability; anywhere else, as an ordinary download.
const downloads = window.claude?.use ? window.claude.use('downloads') : null;
async function saveFile(filename, data) {
  const say = m => $('dlg').open ? $('xdone').textContent = m : toast(m);
  if (!downloads) { const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(data), download: filename }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); return; }
  const d = await downloads; if (!d) return say('Saving isn’t available in this view. Open the page on claude.ai in a browser to save.');
  try { await d.save({ filename, data }); say(`Saved ${filename}`); }
  catch (e) { say({ declined: 'Not saved. Press the button again when you’re ready.', too_large: 'This file is too large to save here. Export a smaller size, or use a computer.', rate_limited: 'Wait a moment, then press the button again.', host_unavailable: 'This app can’t save files. Open the page in a browser to save.' }[e?.code] || 'Saving didn’t work. Try again, or open the page in a browser.'); }
}

new ResizeObserver(() => { fitStage(); timeline(); }).observe($('stage'));
new MutationObserver(drawLanes).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
document.fonts?.addEventListener?.('loadingdone', drawLanes);
window.editor = { get S() { return S; }, get T() { return T; }, sources, seek, play, pause,
  kit: { toast, saveFile, mb, dbDo, esc, drag, boxed, OBJECTS, EMOJI, svgOf, takePhoto, frameFile } }; // handy in the console
refresh(); boot();
}
