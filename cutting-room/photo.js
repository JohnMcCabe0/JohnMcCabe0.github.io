// The photo editor. An edit is a list of steps kept beside the untouched original, so anything can be
// changed or undone later, and the saved picture is worked out again at full size.
'use strict';
const PhotoEditor = (() => {
  const E = Engine, $ = id => document.getElementById(id), { clamp } = E;
  const K = () => window.editor.kit, uid = () => 'p-' + Math.random().toString(36).slice(2, 10), esc = s => K().esc(s);
  const FULL = { x: 0, y: 0, w: 1, h: 1 }, ADJ = { bri: 0, con: 0, hig: 0, sha: 0, sat: 0, warm: 0, tint: 0 };
  const blank = (src, name) => ({ src, name, rot: 0, fh: false, fv: false, straight: 0, crop: { ...FULL }, adj: { ...ADJ }, look: 'none', lookAmt: 100, fx: {}, fix: [], cut: null, bg: { type: 'none', color: '#ffffff', amt: 50 }, draw: [], layers: [] });
  const TABS = ['Crop', 'Adjust', 'Effects', 'Retouch', 'Cut out', 'Draw', 'Text', 'Stickers'];

  let D = null, hist = [], hi = 0, pic = null; // the edit, its undo steps, and the decoded original {w, h, orig}
  let tab = 'Adjust', sel = null, ratio = 'free', zoom = 1, before = false, target = null, startJson = '', opening = 0;
  const opt = { fix: 'heal', cut: null, pen: 'pen', size: 28, pensize: 14, color: '#d23a20', op: 100 };
  const isOpen = () => !$('pe').hidden;

  // ---------- files ----------

  const blobs = new Map();
  const keep = (id, blob) => { blobs.set(id, blob); K().dbDo('files', 'readwrite', s => s.put(blob, id)); return id; };
  const fetchBlob = async id => { if (!blobs.has(id)) { const b = await K().dbDo('files', 'readonly', s => s.get(id)); if (!b) throw new Error('missing ' + id); blobs.set(id, b); } return blobs.get(id); };
  const filesOf = d => [d.src, d.cut?.mask, ...d.layers.map(l => l.file)].filter(Boolean);
  const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) });
  const pads = {}; const pad = (n, w, h) => { const c = pads[n] ||= document.createElement('canvas'); c.width = Math.max(1, w); c.height = Math.max(1, h); return c; };
  // Phones and tablets run out of memory on very large canvases.
  const maxPixels = () => matchMedia('(pointer:coarse)').matches ? 16e6 : 50e6;
  async function decode(blob) {
    let im; try { im = await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch { throw new Error('This browser can’t open this kind of picture. Save it as JPEG or PNG and try again.'); }
    const k = Math.min(1, E.maxSide() / Math.max(im.width, im.height), Math.sqrt(maxPixels() / (im.width * im.height))), w = Math.max(1, Math.round(im.width * k)), h = Math.max(1, Math.round(im.height * k)), cv = canvas(w, h), g = cv.getContext('2d');
    g.imageSmoothingQuality = 'high'; g.drawImage(im, 0, 0, w, h); const full = [im.width, im.height]; im.close(); return { w, h, orig: cv, full: k < 1 ? full : null };
  }

  // ---------- where things go ----------

  const rotated = d => d.rot % 180 !== 0, turned = d => rotated(d) ? [pic.h, pic.w] : [pic.w, pic.h];
  const outSize = (d, crop = d.crop) => { const [w, h] = turned(d); return [Math.max(1, Math.round(w * crop.w)), Math.max(1, Math.round(h * crop.h))]; };
  const unit = () => Math.min(pic.w, pic.h); // sizes of brushes, words and stickers are fractions of this
  // From the original's pixels to a W pixel wide result.
  function place(d, W, crop) {
    const [rw, rh] = turned(d), s = W / (crop.w * rw), a = Math.abs(d.straight) * Math.PI / 180, k = Math.cos(a) + Math.sin(a) * Math.max(rw / rh, rh / rw);
    const m = new DOMMatrix().translate((.5 - crop.x) * rw * s, (.5 - crop.y) * rh * s).scale(s * k).rotate(d.straight).scale(d.fh ? -1 : 1, d.fv ? -1 : 1).rotate(d.rot).translate(-pic.w / 2, -pic.h / 2);
    return { m, s };
  }

  // ---------- retouching ----------

  const trace = (g, pts) => { g.beginPath(); const P = pts.map(p => [p[0] * pic.w, p[1] * pic.h]); g.moveTo(...P[0]); if (P.length < 3) g.lineTo(P.at(-1)[0] + .01, P.at(-1)[1]); else { for (let i = 1; i < P.length - 1; i++) g.quadraticCurveTo(...P[i], (P[i][0] + P[i + 1][0]) / 2, (P[i][1] + P[i + 1][1]) / 2); g.lineTo(...P.at(-1)); } };
  const round = g => { g.lineCap = g.lineJoin = 'round'; };
  function boxOf(op, extra) { const xs = op.pts.map(p => p[0] * pic.w), ys = op.pts.map(p => p[1] * pic.h), x = Math.max(0, Math.floor(Math.min(...xs) - extra)), y = Math.max(0, Math.floor(Math.min(...ys) - extra)); return { x, y, w: Math.min(pic.w, Math.ceil(Math.max(...xs) + extra)) - x, h: Math.min(pic.h, Math.ceil(Math.max(...ys) + extra)) - y }; }
  // The brushed area as a picture, k times smaller, drawn with the given half-width.
  function stamp(op, b, k, r, soft = 0) {
    const cv = canvas(b.w * k, b.h * k), g = cv.getContext('2d', { willReadFrequently: true }); g.scale(cv.width / b.w, cv.height / b.h); g.translate(-b.x, -b.y); round(g); trace(g, op.pts);
    if (!soft) { g.lineWidth = 2 * r; g.stroke(); } else { g.globalCompositeOperation = 'lighter'; g.globalAlpha = 1 / 6; for (let i = 0; i < 6; i++) { g.lineWidth = Math.max(.5, 2 * (r + soft * (1 - i / 2.5))); g.stroke(); } }
    return cv;
  }
  const read = cv => cv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, cv.width, cv.height).data;
  const shrink = (from, b, w, h) => { const cv = canvas(w, h), g = cv.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(from, b.x, b.y, b.w, b.h, 0, 0, cv.width, cv.height); return cv; };
  // Looks nearby for a patch whose surroundings match those of the brushed area.
  function findPatch(from, op, R, b) {
    const far = Math.max(b.w, b.h) * 2.2, x = Math.max(0, Math.floor(b.x - far)), y = Math.max(0, Math.floor(b.y - far)), a = { x, y, w: Math.min(pic.w, Math.ceil(b.x + b.w + far)) - x, h: Math.min(pic.h, Math.ceil(b.y + b.h + far)) - y };
    const k = Math.min(1, 340 / Math.max(a.w, a.h)), small = shrink(from, a, a.w * k, a.h * k), W = small.width, H = small.height, px = read(small), inn = read(stamp(op, a, k, R)), out = read(stamp(op, a, k, R * 1.35 + 3 / k));
    let ring = [], body = []; for (let i = 0; i < W * H; i++) if (inn[i * 4 + 3] > 20) body.push(i); else if (out[i * 4 + 3] > 20) ring.push(i);
    const thin = (l, n) => l.length <= n ? l : Array.from({ length: n }, (_, i) => l[Math.floor(i * l.length / n)]); ring = thin(ring, 160); body = thin(body, 90); if (!ring.length || !body.length) return null;
    const spread = l => { const s = [0, 0, 0], q = [0, 0, 0]; for (const i of l) for (let c = 0; c < 3; c++) { s[c] += px[i * 4 + c]; q[c] += px[i * 4 + c] ** 2; } return q.reduce((t, v, c) => t + v / l.length - (s[c] / l.length) ** 2, 0); }, calm = spread(ring);
    const all = [...ring, ...body], xs = all.map(i => i % W), ys = all.map(i => Math.floor(i / W)), bx = (b.x - x) * k, by = (b.y - y) * k, bw = b.w * k, bh = b.h * k; let best = null, low = Infinity;
    const x0 = Math.ceil(-bx), x1 = Math.floor(W - bx - bw), y0 = Math.ceil(-by), y1 = Math.floor(H - by - bh), st = Math.max(1, Math.round(Math.max(W, H) / 110));
    const tryAt = (dx, dy) => {
      if (dx < x0 || dx > x1 || dy < y0 || dy > y1) return; const o = dy * W + dx; for (const i of body) if (inn[(i + o) * 4 + 3] > 0) return;
      let e = Math.hypot(dx, dy) / Math.max(W, H) * 60 * ring.length; const lim = low * ring.length; for (const i of ring) { const p = i * 4, q = (i + o) * 4; e += (px[p] - px[q]) ** 2 + (px[p + 1] - px[q + 1]) ** 2 + (px[p + 2] - px[q + 2]) ** 2; if (e > lim) return; }
      e = e / ring.length + .6 * Math.max(0, spread(body.map(i => i + o)) - calm); if (e < low) { low = e; best = [dx, dy]; }
    };
    for (let dy = y0; dy <= y1; dy += st) for (let dx = x0; dx <= x1; dx += st) tryAt(dx, dy);
    if (!best) return null; const [cx, cy] = best; for (let dy = -st; dy <= st; dy++) for (let dx = -st; dx <= st; dx++) tryAt(cx + dx, cy + dy);
    return [clamp(Math.round(best[0] / k), -b.x, pic.w - b.x - b.w), clamp(Math.round(best[1] / k), -b.y, pic.h - b.y - b.h)];
  }
  // Covers the brushed area with that patch, shaded so its edges meet the picture round it.
  function heal(cv, op) {
    const g = cv.getContext('2d'), R = op.r * unit(), b = boxOf(op, R * 1.5 + 5); if (b.w < 2 || b.h < 2) return;
    if (op.off === undefined) { const o = findPatch(cv, op, R, b); op.off = o && [o[0] / pic.w, o[1] / pic.h]; }
    const dst = g.getImageData(b.x, b.y, b.w, b.h), ox = op.off ? clamp(Math.round(op.off[0] * pic.w), -b.x, pic.w - b.x - b.w) : 0, oy = op.off ? clamp(Math.round(op.off[1] * pic.h), -b.y, pic.h - b.y - b.h) : 0, src = op.off ? g.getImageData(b.x + ox, b.y + oy, b.w, b.h) : null;
    const k = Math.min(1, 110 / Math.max(b.w, b.h)), lw = Math.max(3, Math.round(b.w * k)), lh = Math.max(3, Math.round(b.h * k)), A = read(shrink(cv, b, lw, lh)), B = src && read(shrink(cv, { ...b, x: b.x + ox, y: b.y + oy }, lw, lh)), M = read(stamp(op, b, lw / b.w, R * 1.12 + 1.5 / k));
    const F = new Float32Array(lw * lh * 3), hole = []; const mean = [0, 0, 0]; let n = 0;
    for (let i = 0; i < lw * lh; i++) if (M[i * 4 + 3] > 8) hole.push(i); else { n++; for (let c = 0; c < 3; c++) { const v = A[i * 4 + c] - (B ? B[i * 4 + c] : 0); F[i * 3 + c] = v; mean[c] += v; } }
    for (const i of hole) for (let c = 0; c < 3; c++) F[i * 3 + c] = n ? mean[c] / n : 0;
    for (let it = 0; it < 260; it++) { let most = 0; for (const i of hole) { const x = i % lw, y = (i / lw) | 0, l = (x ? i - 1 : i) * 3, r = (x < lw - 1 ? i + 1 : i) * 3, u = (y ? i - lw : i) * 3, d = (y < lh - 1 ? i + lw : i) * 3; for (let c = 0; c < 3; c++) { const v = (F[l + c] + F[r + c] + F[u + c] + F[d + c]) / 4, e = (v - F[i * 3 + c]) * 1.8; F[i * 3 + c] += e; if (e > most) most = e; else if (-e > most) most = -e; } } if (most < .05) break; }
    const Q = read(stamp(op, b, 1, R, Math.max(1, R * .12))), P = dst.data, sx = (lw - 1) / Math.max(1, b.w - 1), sy = (lh - 1) / Math.max(1, b.h - 1);
    for (let y = 0, i = 0; y < b.h; y++) { const fy = y * sy, y0 = Math.min(lh - 2, fy | 0), ty = fy - y0; for (let x = 0; x < b.w; x++, i++) { const q = Q[i * 4 + 3]; if (!q) continue; const fx = x * sx, x0 = Math.min(lw - 2, fx | 0), tx = fx - x0, j = (y0 * lw + x0) * 3, a = q / 255;
      for (let c = 0; c < 3; c++) { const f = (F[j + c] * (1 - tx) + F[j + 3 + c] * tx) * (1 - ty) + (F[j + lw * 3 + c] * (1 - tx) + F[j + lw * 3 + 3 + c] * tx) * ty; P[i * 4 + c] += ((src ? src.data[i * 4 + c] : 0) + f - P[i * 4 + c]) * a; } } }
    g.putImageData(dst, b.x, b.y);
  }
  function hide(cv, op) { // blur or pixelate under the brush
    const R = op.r * unit(), b = boxOf(op, R + 2), cell = Math.max(2, op.t === 'pixel' ? R * .55 : R * .4), t = canvas(b.w, b.h), g = t.getContext('2d'); if (b.w < 2 || b.h < 2) return; let s = shrink(cv, b, Math.max(1, b.w / cell), Math.max(1, b.h / cell));
    if (op.t === 'pixel') g.imageSmoothingEnabled = false; else while (s.width * 2 < b.w) s = shrink(s, { x: 0, y: 0, w: s.width, h: s.height }, s.width * 2, s.height * 2);
    g.imageSmoothingQuality = 'high'; g.drawImage(s, 0, 0, b.w, b.h); g.globalCompositeOperation = 'destination-in'; g.drawImage(stamp(op, b, 1, R, op.t === 'pixel' ? 0 : R * .1), 0, 0); cv.getContext('2d').drawImage(t, b.x, b.y);
  }
  // The original with its retouching. Steps already applied are kept, so a new one is quick.
  let done = { keys: [], cv: null, small: null };
  function base(d) {
    if (!d.fix.length) { done.keys = []; done.cv = null; pic.small ||= reduced(pic.orig); return { cv: pic.orig, small: pic.small }; }
    const keys = d.fix.map(o => JSON.stringify([o.t, o.r, o.pts, o.off]));
    if (!done.cv || done.keys.length > keys.length || done.keys.some((k, i) => k !== keys[i])) { done.cv ||= canvas(pic.w, pic.h); const g = done.cv.getContext('2d'); g.clearRect(0, 0, pic.w, pic.h); g.drawImage(pic.orig, 0, 0); done.keys = []; done.small = null; }
    for (const o of d.fix.slice(done.keys.length)) { (o.t === 'heal' ? heal : hide)(done.cv, o); done.keys.push(JSON.stringify([o.t, o.r, o.pts, o.off])); done.small = null; }
    done.small ||= reduced(done.cv); return done;
  }
  const reduced = cv => { const k = Math.min(1, 1600 / Math.max(cv.width, cv.height)); return k > .7 ? cv : shrink(cv, { x: 0, y: 0, w: cv.width, h: cv.height }, cv.width * k, cv.height * k); };

  // ---------- cutting out ----------

  const pics = new Map(); // decoded masks and stickers
  let alphaNow = { key: '', cv: null };
  function alpha(d) {
    if (!d.cut) return null; const key = JSON.stringify(d.cut); if (alphaNow.key === key) return alphaNow.cv;
    const k = Math.min(1, 2400 / Math.max(pic.w, pic.h)), cv = canvas(pic.w * k, pic.h * k), g = cv.getContext('2d'), w = cv.width, h = cv.height; g.imageSmoothingQuality = 'high';
    if (d.cut.mask) g.drawImage(pics.get(d.cut.mask), 0, 0, w, h); else g.fillRect(0, 0, w, h);
    for (const o of d.cut.ops) {
      g.save(); if (o.t === 'keep') { g.clearRect(0, 0, w, h); g.drawImage(E.cutout({ pts: o.pts, soft: 5 }, pic.w, pic.h), 0, 0, w, h); }
      else { const b = { x: 0, y: 0, w: pic.w, h: pic.h }; g.globalCompositeOperation = o.t === 'erase' ? 'destination-out' : 'source-over'; g.drawImage(stamp(o, b, w / pic.w, o.r * unit(), o.r * unit() * .15), 0, 0, w, h); }
      g.restore();
    }
    alphaNow = { key, cv }; return cv;
  }
  const seeThrough = d => d.cut && d.bg.type === 'none' || pic?.clear;

  // ---------- stickers ----------

  async function picture(l) {
    const key = l.file || l.pic; if (pics.has(key)) return pics.get(key); let cv;
    if (l.file) { const im = await createImageBitmap(await fetchBlob(l.file), { imageOrientation: 'from-image' }), k = Math.min(1, 2400 / Math.max(im.width, im.height)); cv = canvas(im.width * k, im.height * k); cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height); im.close(); }
    else {
      const i = l.pic.startsWith('o:') ? K().OBJECTS[l.pic.slice(2)] : null, big = canvas(i ? i[1] * 5 : 640, i ? i[2] * 5 : 640), g = big.getContext('2d', { willReadFrequently: true });
      if (i) { const im = new Image(); im.src = 'data:image/svg+xml,' + encodeURIComponent(K().svgOf(i)); await im.decode(); g.drawImage(im, 0, 0); }
      else { g.font = '400px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(l.pic.slice(2), 320, 320); }
      const d = read(big), W = big.width, H = big.height; let a = W, b = H, x1 = 0, y1 = 0; for (let y = 0, n = 3; y < H; y++) for (let x = 0; x < W; x++, n += 4) if (d[n] > 8) { a = Math.min(a, x); b = Math.min(b, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
      if (x1 <= a || y1 <= b) throw new Error('That can’t be drawn as a sticker on this device.'); cv = shrink(big, { x: a, y: b, w: x1 - a + 1, h: y1 - b + 1 }, x1 - a + 1, y1 - b + 1);
    }
    pics.set(key, cv); return cv;
  }
  const ready = d => Promise.all([d.cut?.mask && picture({ file: d.cut.mask }), E.loadFonts({ texts: d.layers.filter(l => l.type === 'text') }), ...d.layers.filter(l => l.type !== 'text').map(picture)]);

  // ---------- drawing ----------

  const colours = d => ({ ...E.CLIP, ...d.adj, look: d.look, lookAmt: d.lookAmt, fx: d.fx });
  function layerBox(ctx, W, H, l, p) { // in result pixels
    const c = p.m.transformPoint({ x: l.x * pic.w, y: l.y * pic.h }), u = unit() * p.s;
    if (l.type === 'text') { const t = { ...l, anim: 'none', start: 0, end: 1, size: l.size * u / Math.min(W, H), x: c.x / W, y: c.y / H }, b = E.layoutText(ctx, W, H, t); return { x: c.x, y: c.y, w: b.w, h: b.h, t }; }
    const im = pics.get(l.file || l.pic); if (!im) return null; const k = l.size / 100 * u / Math.max(im.width, im.height); return { x: c.x, y: c.y, w: im.width * k, h: im.height * k, im };
  }
  function paintStroke(g, o) {
    const w = o.r * 2 * unit(), A = o.pts[0], B = o.pts.at(-1), [ax, ay, bx, by] = [A[0] * pic.w, A[1] * pic.h, B[0] * pic.w, B[1] * pic.h];
    g.save(); round(g); g.strokeStyle = g.fillStyle = o.color; g.lineWidth = w; g.globalAlpha = o.op / 100;
    if (o.t === 'marker') { g.globalCompositeOperation = 'multiply'; g.lineCap = 'butt'; }
    if (o.t === 'pen' || o.t === 'marker') { trace(g, o.pts); g.stroke(); }
    if (o.t === 'line') { g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke(); }
    if (o.t === 'box') { g.lineJoin = 'miter'; g.strokeRect(Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay)); }
    if (o.t === 'oval') { g.beginPath(); g.ellipse((ax + bx) / 2, (ay + by) / 2, Math.abs(bx - ax) / 2, Math.abs(by - ay) / 2, 0, 0, 7); g.stroke(); }
    if (o.t === 'arrow') { const a = Math.atan2(by - ay, bx - ax), len = Math.hypot(bx - ax, by - ay), q = Math.min(w * 4, len * .8); g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx - Math.cos(a) * q * .8, by - Math.sin(a) * q * .8); g.lineCap = 'butt'; g.stroke(); g.beginPath(); g.moveTo(bx, by); for (const s of [1, -1]) g.lineTo(bx - Math.cos(a) * q - s * Math.sin(a) * q * .55, by - Math.sin(a) * q + s * Math.cos(a) * q * .55); g.fill(); }
    g.restore();
  }
  function render(ctx, W, H, d, crop = d.crop, plain = false) {
    const p = place(d, W, crop), { cv, small } = plain ? { cv: pic.orig, small: pic.small ||= reduced(pic.orig) } : base(d), k = p.s * Math.hypot(p.m.a, p.m.b) / p.s, from = k * pic.w <= small.width * 1.05 ? small : cv, mask = plain ? null : alpha(d);
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, W, H); ctx.imageSmoothingQuality = 'high';
    if (plain) { ctx.setTransform(p.m); ctx.drawImage(from, 0, 0, pic.w, pic.h); ctx.setTransform(1, 0, 0, 1, 0, 0); return; }
    const c = colours(d);
    if (mask && d.bg.type === 'colour') { ctx.fillStyle = d.bg.color; ctx.fillRect(0, 0, W, H); }
    if (mask && d.bg.type === 'blur') { const q = Math.min(1, 900 / Math.max(W, H)), w = Math.max(2, Math.round(W * q)), h = Math.max(2, Math.round(H * q)), t = pad('back', w, h), g = t.getContext('2d'); g.imageSmoothingQuality = 'high'; g.setTransform(new DOMMatrix().scale(w / W, h / H).multiply(p.m)); g.drawImage(small, 0, 0, pic.w, pic.h); ctx.drawImage(E.process(t, w, h, { ...c, fx: { ...c.fx, blur: Math.max(1, d.bg.amt) } }, 1), 0, 0, W, H); }
    const t = pad('main', W, H), g = t.getContext('2d'); g.imageSmoothingQuality = 'high'; g.setTransform(p.m); g.drawImage(from, 0, 0, pic.w, pic.h);
    if (mask) { g.globalCompositeOperation = 'destination-in'; g.drawImage(mask, 0, 0, pic.w, pic.h); g.globalCompositeOperation = 'source-over'; }
    if (!E.shaded(c)) ctx.drawImage(t, 0, 0); else if (W * H > 9e6) E.process(t, W, H, c, 1, ctx); else ctx.drawImage(E.process(t, W, H, c, 1), 0, 0);
    ctx.setTransform(p.m); for (const o of d.draw) paintStroke(ctx, o); ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (const l of d.layers) { const b = layerBox(ctx, W, H, l, p); if (!b) continue; ctx.save(); ctx.globalAlpha = l.op / 100; ctx.translate(b.x, b.y); ctx.rotate(l.ang * Math.PI / 180); if (b.im) { if (l.flip) ctx.scale(-1, 1); ctx.drawImage(b.im, -b.w / 2, -b.h / 2, b.w, b.h); } else { ctx.translate(-b.x, -b.y); E.drawText(ctx, W, H, b.t, 0); } ctx.restore(); }
  }

  // ---------- on screen ----------

  const shownCrop = () => tab === 'Crop' && !before ? FULL : D.crop;
  function fit() {
    if (!D || !isOpen()) return; const st = $('pstage'), [w, h] = outSize(D, shownCrop()), m = st.offsetWidth < 500 ? 28 : 56, k = Math.min((st.offsetWidth - m) / w, (st.offsetHeight - m) / h) * zoom, f = $('pframe');
    f.style.width = Math.max(1, w * k) + 'px'; f.style.height = Math.max(1, h * k) + 'px'; $('pzoom').value = Math.log2(zoom); $('ppct').textContent = Math.round(k * (devicePixelRatio || 1) * 100) + '%';
  }
  let queued = false; const draw = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; drawNow(); }); } };
  // Large photos are drawn a little soft while they change, then sharply once things are still.
  let sharpen = 0;
  function drawNow(sharp) {
    clearTimeout(sharpen); if (!D || !isOpen()) return; fit(); const crop = shownCrop(), [w, h] = outSize(D, crop), f = $('pframe'), want = Math.min(1, f.clientWidth * (devicePixelRatio || 1) / w), quick = Math.min(want, 3000 / Math.max(w, h)), most = Math.min(want, Math.sqrt(maxPixels() / 2 / (w * h))), k = sharp ? most : quick, W = Math.max(1, Math.round(w * k)), H = Math.max(1, Math.round(h * k)), v = $('pview');
    if (v.width !== W || v.height !== H) { v.width = W; v.height = H; } render(v.getContext('2d'), W, H, D, crop, before); handles(); if (!sharp && most > quick * 1.1) sharpen = setTimeout(() => drawNow(true), 350);
  }
  const brushing = () => tab === 'Retouch' ? 'fix' : tab === 'Cut out' && opt.cut ? 'cut' : tab === 'Draw' ? 'draw' : null;
  const radius = () => tab === 'Draw' ? (opt.pensize / 100) ** 2 * .1 + .001 : (opt.size / 100) ** 2 * .22 + .002;
  function handles() {
    const o = $('pover'), v = $('pview'); let h = ''; const b = brushing();
    if (!before && tab === 'Crop') h = K().boxed(D.crop);
    else if (!before && !b) { const p = place(D, v.width, D.crop), ctx = v.getContext('2d'); for (const l of D.layers) { const q = layerBox(ctx, v.width, v.height, l, p); if (q) h += `<div class="tx ${sel === l.id ? 'on' : ''}" data-id="${l.id}" style="left:${q.x / v.width * 100}%;top:${q.y / v.height * 100}%;width:${q.w / v.width * 100}%;height:${q.h / v.height * 100}%;transform:translate(-50%,-50%) rotate(${l.ang}deg)">${sel === l.id ? '<b></b>' : ''}</div>`; } }
    if (b) h = '<svg id="pink"></svg><div id="ptip" hidden></div>';
    if (o.dataset.h !== h) { o.innerHTML = h; o.dataset.h = h; } o.classList.toggle('busy', !!b || tab === 'Crop'); o.classList.toggle('brush', !!b);
  }

  // ---------- undo ----------

  function commit() { const j = JSON.stringify(D); if (j !== hist[hi]) { hist.length = ++hi; hist.push(j); if (hist.length > 150) { hist.shift(); hi--; } save(); } refresh(); }
  async function travel(n) {
    if (!hist[hi + n] || moving) return; const d = JSON.parse(hist[hi + n]); moving = true;
    try { if (d.src !== D.src) await load(d); } catch (e) { console.warn(e); return K().toast('That photo can’t be opened again.'); } finally { moving = false; }
    if (!isOpen()) return; hi += n; D = d; if (!D.layers.some(l => l.id === sel)) sel = null; save(); ready(D).then(refresh);
  }
  let moving = false;
  let saving = 0; const keepDoc = d => d && !target && K().dbDo('files', 'readwrite', s => s.put(d, 'p-doc-current')), save = () => { clearTimeout(saving); saving = setTimeout(() => keepDoc(D), 300); };
  function refresh() {
    const has = !!D; $('pempty').hidden = has; $('pframe').hidden = !has; $('pbar').style.visibility = has ? '' : 'hidden';
    $('pundo').disabled = hi === 0 || !has; $('predo').disabled = !has || hi >= hist.length - 1; $('psave').disabled = $('puse').disabled = !has; $('puse').textContent = target ? 'Put back in video' : 'Use in video';
    $('popen').hidden = !has || !!target; panel(); if (has) draw();
  }

  // ---------- settings ----------

  const range = (k, label, min, max, v, show = v, step = 1) => `<label><span class="head">${label}<output id="po-${k}">${show}</output></span><input id="pf-${k}" data-k="${k}" type="range" min="${min}" max="${max}" step="${step}" value="${v}"></label>`;
  const btns = (k, list, now) => `<div class="row">${list.map(([v, l]) => `<button data-set="${k}" data-v="${v}" aria-pressed="${String(now) === String(v)}">${l}</button>`).join('')}</div>`;
  const sgn = v => (v > 0 ? '+' : '') + Math.round(v), act = (k, l, c = '') => `<button data-act="${k}" class="${c}">${l}</button>`;
  const RATIOS = [['free', 'Free'], ['original', 'Original'], ['1:1', '1:1'], ['4:5', '4:5'], ['3:2', '3:2'], ['4:3', '4:3'], ['16:9', '16:9'], ['9:16', '9:16']];
  const layerPanel = l => `${l.type === 'text' ? `<label>Words<textarea id="pf-text" data-k="text" rows="2">${esc(l.text)}</textarea></label>` : ''}${range('size', 'Size', 2, l.type === 'text' ? 60 : 200, l.size, Math.round(l.size), .5)}${range('ang', 'Tilt', -180, 180, l.ang, Math.round(l.ang) + '°')}${range('op', 'Opacity', 5, 100, l.op, Math.round(l.op) + '%')}
    ${l.type === 'text' ? `<div class="two"><label>Typeface<select id="pf-font" data-k="font">${[['Barlow', 'Barlow'], ['Anton', 'Anton'], ['Playfair Display', 'Playfair'], ['Permanent Marker', 'Marker']].map(([v, n]) => `<option value="${v}" ${v === l.font ? 'selected' : ''}>${n}</option>`).join('')}</select></label><label>Style<select id="pf-style" data-k="style">${[['plain', 'Plain'], ['shadow', 'Shadow'], ['outline', 'Outline'], ['box', 'Box']].map(([v, n]) => `<option value="${v}" ${v === l.style ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div><label>Colour<input id="pf-color" data-k="color" type="color" value="${l.color}"></label>` : ''}
    <div class="row">${l.type === 'text' ? '' : act('mirror', 'Flip')}${act('duplayer', 'Duplicate')}${act('dellayer', 'Delete')}</div>${D.layers.length > 1 ? `<div class="row">${act('front', 'Bring forward')}${act('behind', 'Send back')}</div>` : ''}<p class="note">Drag it to move it. Pull its corner to resize and tilt it.</p>`;
  const picked = type => { const l = D.layers.find(l => l.id === sel); return l && (l.type === 'text') === (type === 'text') ? l : null; };
  const PANELS = {
    Crop: () => `<label>Shape</label>${btns('ratio', RATIOS, ratio)}<p class="note" id="pcropsize"></p>${range('straight', 'Straighten', -45, 45, D.straight, D.straight.toFixed(1) + '°', .1)}<div class="row">${act('left', 'Rotate left')}${act('right', 'Rotate right')}</div><div class="row">${act('fh', 'Flip sideways')}${act('fv', 'Flip upside down')}</div><div class="row">${act('uncrop', 'Reset')}</div>`,
    Adjust: () => `<div class="row">${act('auto', 'Improve it for me', 'main')}</div>` + [['bri', 'Brightness'], ['con', 'Contrast'], ['hig', 'Highlights'], ['sha', 'Shadows'], ['sat', 'Colour strength'], ['warm', 'Warmth'], ['tint', 'Tint']].map(([k, l]) => range(k, l, -100, 100, D.adj[k], sgn(D.adj[k]))).join('') + `<div class="row">${act('unadjust', 'Reset')}</div>`,
    Effects: () => `<label>Look</label><div class="looks">${Object.entries(E.LOOKS).map(([k, v]) => `<button data-set="look" data-v="${k}" aria-pressed="${D.look === k}"><canvas data-look="${k}" width="96" height="64"></canvas>${v[0]}</button>`).join('')}</div>${D.look === 'none' ? '' : range('lookAmt', 'Look strength', 0, 100, D.lookAmt)}<label>Effects</label><div class="row chips">${E.EFFECTS.filter(([k]) => k !== 'shake').map(([k, l]) => `<button data-fx="${k}" aria-pressed="${!!D.fx[k]}">${l}</button>`).join('')}</div>${E.EFFECTS.filter(([k]) => D.fx[k] && k !== 'mirror').map(([k, l]) => range('fx-' + k, l, 1, 100, D.fx[k])).join('')}<div class="row">${act('nofx', 'Remove all')}</div>`,
    Retouch: () => `${btns('fix', [['heal', 'Remove'], ['blur', 'Blur'], ['pixel', 'Pixelate']], opt.fix)}<p class="note">${{ heal: 'Paint over a spot, a wire or something small you don’t want. It’s filled in from the picture round it. Go a little past its edges.', blur: 'Paint over a face, an address or anything you want to soften.', pixel: 'Paint over a face or a number plate to hide it in blocks.' }[opt.fix]}</p>${range('bsize', 'Brush size', 1, 100, opt.size)}${D.fix.length ? `<div class="row">${act('unfix', 'Remove all retouching')}</div>` : ''}`,
    'Cut out': () => `<div class="row">${act('person', 'Cut out the person', 'main')}</div><p class="note">Works on this device. The first time, it downloads a 13 MB model.</p><label>Or do it by hand</label>${btns('cut', [['keep', 'Draw round it'], ['erase', 'Erase'], ['restore', 'Bring back']], opt.cut)}${opt.cut === 'keep' ? '<p class="note">Press and draw all the way round the part to keep, then let go.</p>' : opt.cut ? range('bsize', 'Brush size', 1, 100, opt.size) : ''}
      ${D.cut ? `<label>Background</label>${btns('bg', [['none', 'See-through'], ['colour', 'Colour'], ['blur', 'Blur it']], D.bg.type)}${D.bg.type === 'colour' ? `<label>Background colour<input id="pf-bgcolor" data-k="bgcolor" type="color" value="${D.bg.color}"></label>` : D.bg.type === 'blur' ? range('bgamt', 'Blur', 5, 100, D.bg.amt) : ''}<div class="row">${act('uncut', 'Show the whole photo')}</div>` : ''}`,
    Draw: () => `${btns('pen', [['pen', 'Pen'], ['marker', 'Highlighter'], ['line', 'Line'], ['arrow', 'Arrow'], ['box', 'Box'], ['oval', 'Circle']], opt.pen)}<label>Colour<input id="pf-pencolor" data-k="pencolor" type="color" value="${opt.color}"></label>${range('pensize', 'Thickness', 1, 100, opt.pensize)}${range('penop', 'Opacity', 5, 100, opt.op, opt.op + '%')}${D.draw.length ? `<div class="row">${act('undraw', 'Remove the last one')}${act('nodraw', 'Remove all')}</div>` : ''}`,
    Text: () => { const l = picked('text'); return `<div class="row">${act('addtext', l ? 'Add more text' : 'Add text', l ? '' : 'main')}</div>${l ? layerPanel(l) : D.layers.some(l => l.type === 'text') ? '<p class="note">Select some text on the photo to change it.</p>' : ''}`; },
    Stickers: () => { const l = picked(); return l ? `${layerPanel(l)}<div class="row">${act('more', 'Add another')}</div>` : `<div class="row">${act('ownsticker', 'Use my own picture')}</div><div class="pickgrid">${K().OBJECTS.map((o, i) => `<button data-stick="o:${i}" title="${o[0]}" aria-label="${o[0]}">${K().svgOf(o)}</button>`).join('')}</div><div class="pickgrid small">${K().EMOJI.map(e => `<button data-stick="e:${e}">${e}</button>`).join('')}</div>`; },
  };
  function panel() {
    const el = $('ppanel'); if (!D) { el.innerHTML = '<p class="name">No photo open</p><p class="note">The tools appear here once you open one.</p>'; return; }
    const f = document.activeElement, id = f?.id, top = el.scrollTop, set = f?.dataset?.set && `[data-set="${f.dataset.set}"][data-v="${CSS.escape(f.dataset.v)}"]`;
    el.innerHTML = `<p class="name">${esc(D.name)}</p><div class="tabs" role="tablist">${TABS.map(t => `<button role="tab" id="ptab-${t}" data-tab="${t}" aria-selected="${t === tab}">${t}</button>`).join('')}</div>${PANELS[tab]()}`;
    el.scrollTop = top; const back = id && el.querySelector('#' + CSS.escape(id)) || set && el.querySelector(set); back?.focus({ preventScroll: true }); cropNote(); if (tab === 'Effects') setTimeout(looks, 40);
  }
  const cropNote = () => { const n = $('pcropsize'); if (n) n.textContent = outSize(D).join(' × ') + ' pixels'; };
  function looks() {
    if (!D || tab !== 'Effects') return; const t = pad('look', 96, 64), s = base(D).small, k = Math.max(96 / s.width, 64 / s.height); t.getContext('2d').drawImage(s, (96 - s.width * k) / 2, (64 - s.height * k) / 2, s.width * k, s.height * k);
    for (const c of $('ppanel').querySelectorAll('[data-look]')) c.getContext('2d').drawImage(E.process(t, 96, 64, { ...E.CLIP, ...D.adj, look: c.dataset.look }, 1), 0, 0);
  }
  const aspect = () => { if (ratio === 'free') return 0; const [w, h] = turned(D), r = ratio === 'original' ? w / h : ratio.split(':').reduce((a, b) => a / b); return r * h / w; };
  function shapeCrop() { const k = aspect(); if (!k) return; const r = D.crop, cx = r.x + r.w / 2, cy = r.y + r.h / 2; let w = 1, h = 1 / k; if (h > 1) { h = 1; w = k; } D.crop = { w, h, x: clamp(cx - w / 2, 0, 1 - w), y: clamp(cy - h / 2, 0, 1 - h) }; }
  function turn(a) { const r = D.crop; D.rot = (D.rot + a + 360) % 360; D.crop = a > 0 ? { x: 1 - r.y - r.h, y: r.x, w: r.h, h: r.w } : { x: r.y, y: 1 - r.x - r.w, w: r.h, h: r.w }; [D.fh, D.fv] = [D.fv, D.fh]; ratio = 'free'; for (const l of D.layers) l.ang = wrap(l.ang + a); }
  const wrap = a => ((a % 360) + 540) % 360 - 180;
  // Pictures are mirrored with the photo. Words move with it but are never drawn back to front.
  const flip = k => { D[k] = !D[k]; D.straight = -D.straight; const r = D.crop; if (k === 'fh') r.x = 1 - r.x - r.w; else r.y = 1 - r.y - r.h; for (const l of D.layers) { l.ang = wrap((k === 'fv' ? 180 : 0) - l.ang); l.flip = !l.flip; } };
  // Reads how light the photo is overall and sets the sliders to suit. They can be changed afterwards.
  function improve() {
    const s = base(D).small, px = read(shrink(s, { x: 0, y: 0, w: s.width, h: s.height }, 160, 160 * s.height / s.width)), L = [], m = [0, 0, 0]; for (let i = 0; i < px.length; i += 4) { if (px[i + 3] < 128) continue; L.push((px[i] * .2126 + px[i + 1] * .7152 + px[i + 2] * .0722) / 255); for (let c = 0; c < 3; c++) m[c] += px[i + c]; }
    if (!L.length) return; L.sort((a, b) => a - b); const at = q => L[Math.floor(q * (L.length - 1))], mid = clamp(at(.5), .04, .96), lo = at(.02), hi = at(.98), want = .5 * .46 + .5 * mid;
    D.adj = { ...ADJ, bri: Math.round(clamp(-Math.log2(Math.log(want) / Math.log(mid)) / 1.2 * 100, -10, 55)), con: Math.round(clamp((.94 / Math.max(.3, hi - lo) - 1) / 1.2 * 70, 0, 35)), sha: Math.round(clamp((.22 - at(.2)) * 150, 0, 35)), hig: Math.round(clamp((.9 - at(.95)) * 200, -25, 0)), sat: 10, warm: Math.round(clamp((m[2] - m[0]) / (m[0] + m[1] + m[2]) * 90, -12, 12)) };
  }
  const centre = () => { const [W, H] = outSize(D), st = $('pstage').getBoundingClientRect(), f = $('pframe').getBoundingClientRect(), u = clamp((st.left + st.width / 2 - f.left) / f.width, .1, .9), v = clamp((st.top + st.height / 2 - f.top) / f.height, .1, .9), p = place(D, W, D.crop).m.inverse().transformPoint({ x: u * W, y: v * H }); return { x: p.x / pic.w, y: p.y / pic.h }; };
  const relative = () => { const [W, H] = outSize(D); return Math.min(W, H) / unit(); }; // so that new things suit a cropped photo
  async function addSticker(more) { const l = { id: uid(), type: 'pic', ...centre(), size: 35 * relative(), ang: 0, op: 100, ...more }; try { await picture(l); } catch (e) { return K().toast(e.message); } D.layers.push(l); sel = l.id; commit(); }
  const ACTS = {
    left: () => turn(-90), right: () => turn(90), fh: () => flip('fh'), fv: () => flip('fv'),
    uncrop: () => { if (D.fh) flip('fh'); if (D.fv) flip('fv'); while (D.rot) turn(-90); Object.assign(D, { rot: 0, fh: false, fv: false, straight: 0, crop: { ...FULL } }); ratio = 'free'; }, auto: improve, unadjust: () => { D.adj = { ...ADJ }; }, nofx: () => { D.look = 'none'; D.fx = {}; },
    unfix: () => { D.fix = []; }, uncut: () => { D.cut = null; opt.cut = null; }, undraw: () => { D.draw.pop(); }, nodraw: () => { D.draw = []; }, person: () => { person(); return true; },
    addtext: () => { const l = { id: uid(), type: 'text', text: 'Your text', ...centre(), size: 12 * relative(), ang: 0, op: 100, font: 'Barlow', style: 'shadow', color: '#ffffff' }; D.layers.push(l); sel = l.id; E.loadFonts({ texts: [l] }).then(draw); commit(); $('pf-text')?.select(); return true; },
    more: () => { sel = null; }, ownsticker: () => { choose('sticker'); return true; }, mirror: () => { const l = picked(); l.flip = !l.flip; },
    duplayer: () => { const l = D.layers.find(l => l.id === sel), c = { ...l, id: uid(), x: l.x + .04, y: l.y + .04 }; D.layers.push(c); sel = c.id; }, dellayer: () => { D.layers = D.layers.filter(l => l.id !== sel); sel = null; },
    front: () => shift(1), behind: () => shift(-1),
  };
  const shift = n => { const i = D.layers.findIndex(l => l.id === sel), j = i + n; if (D.layers[j]) [D.layers[i], D.layers[j]] = [D.layers[j], D.layers[i]]; };

  // ---------- opening and closing ----------

  const mine = { photo: false, kind: 'photo' };
  function choose(kind) { mine.kind = kind; const f = $('pfile'); f.value = ''; f.click(); }
  async function load(doc) {
    const img = await decode(await fetchBlob(doc.src)); const th = read(shrink(img.orig, { x: 0, y: 0, w: img.w, h: img.h }, 80, 80)); for (let i = 3, n = 0; i < th.length; i += 4) if (th[i] < 128 && ++n > 20) { img.clear = true; break; }
    pic = img; done = { keys: [], cv: null, small: null }; alphaNow = { key: '', cv: null }; zoom = 1; ratio = 'free'; return img;
  }
  async function begin(doc, newTarget) {
    const run = ++opening, more = D && !target && !newTarget, old = pic, img = await load(doc); if (run !== opening || !isOpen()) { if (isOpen()) pic = old; return; } D = doc; target = newTarget; before = false; sel = null; opt.cut = null;
    try { await ready(D); } catch (e) { console.warn(e); D.layers = D.layers.filter(l => l.type === 'text' || pics.has(l.file || l.pic)); if (D.cut?.mask && !pics.has(D.cut.mask)) D.cut = null; }
    startJson = JSON.stringify(D); if (more) { hist.length = ++hi; hist.push(startJson); } else { hist = [startJson]; hi = 0; } save(); refresh();
    if (img.full) K().toast(`This photo is ${img.full.join(' × ')}. It’s opened at ${img.w} × ${img.h}, the largest this device can edit.`, 7000);
  }
  async function openFile(file, newTarget = null) { if (!file) return; try { const id = uid(); blobs.set(id, file); await begin(blank(id, file.name || 'Photo.png'), newTarget); keep(id, file); } catch (e) { K().toast(e.message, 7000); refresh(); } }
  async function open(o = {}) {
    $('pe').hidden = false; document.body.classList.add('photo'); D = null; target = null; $('toast').classList.remove('show'); refresh(); $('pback').focus();
    try {
      if (o.edit) { const d = await K().dbDo('files', 'readonly', s => s.get(o.edit)) || docs.get(o.edit); if (d) return await begin(structuredClone(d), o.target); }
      if (o.file) return await openFile(o.file, o.target);
      const d = await K().dbDo('files', 'readonly', s => s.get('p-doc-current')); if (d && isOpen() && !D) await begin(d, null);
    } catch (e) { console.warn('Photo:', e); if (o.file && !D) await openFile(o.file, o.target); else refresh(); }
  }
  const dirty = () => target && D && JSON.stringify(D) !== startJson;
  function close(sure) { if (!sure && dirty()) { step('pask'); return $('pdlg').showModal(); } opening++; clearTimeout(saving); keepDoc(D); $('pe').hidden = true; document.body.classList.remove('photo'); D = null; target = null; pic = null; done = { keys: [], cv: null, small: null }; for (const k in pads) delete pads[k]; $('photo').focus(); }
  function drop(files) { const f = [...files].find(f => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|avif|heic)$/i.test(f.name)); if (!f) return K().toast('That isn’t a photo.'); if (target) return K().toast('Put this photo back in the video first.'); openFile(f); }
  const docs = new Map();
  // The finished picture as a file.
  async function finish(type, quality, longest, trim) {
    await ready(D); const [w, h] = outSize(D), k = longest ? Math.min(1, longest / Math.max(w, h)) : 1, W = Math.max(1, Math.round(w * k)), H = Math.max(1, Math.round(h * k)), g = canvas(W, H).getContext('2d'); let cv = g.canvas; render(g, W, H, D);
    if (trim) { const b = filled(cv); if (b) cv = shrink(cv, b, b.w, b.h); }
    if (type === 'image/jpeg') { g.globalCompositeOperation = 'destination-over'; g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); }
    const b = await new Promise(ok => cv.toBlob(ok, type, quality)); if (!b) throw new Error('This device ran out of memory. Save a smaller size.'); return { blob: b, W, H };
  }
  // The part of a see-through picture that has something in it.
  function filled(cv) {
    const k = Math.min(1, 600 / Math.max(cv.width, cv.height)), s = shrink(cv, { x: 0, y: 0, w: cv.width, h: cv.height }, cv.width * k, cv.height * k), d = read(s), W = s.width, H = s.height; let a = W, b = H, x1 = -1, y1 = -1;
    for (let y = 0, i = 3; y < H; y++) for (let x = 0; x < W; x++, i += 4) if (d[i] > 20) { a = Math.min(a, x); b = Math.min(b, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    if (x1 < 0) return null; const q = cv.width / W, r = cv.height / H, x = Math.max(0, Math.floor((a - 2) * q)), y = Math.max(0, Math.floor((b - 2) * r)); return { x, y, w: Math.min(cv.width, Math.ceil((x1 + 3) * q)) - x, h: Math.min(cv.height, Math.ceil((y1 + 3) * r)) - y };
  }
  const plainName = () => D.name.replace(/\.[a-z0-9]{2,5}$/i, '');
  async function use() {
    $('puse').disabled = true; K().toast('Adding it to the video…', 30000); await new Promise(r => setTimeout(r, 30));
    try { const clear = seeThrough(D), { blob } = await finish(clear ? 'image/png' : 'image/jpeg', .95, 4096, clear), id = 'p-doc-' + uid().slice(2), d = structuredClone(D); docs.set(id, d); await K().dbDo('files', 'readwrite', s => s.put(d, id)); const t = target, name = plainName(); close(true); await K().takePhoto(new File([blob], `${name}${clear ? '.png' : '.jpg'}`, { type: blob.type }), id, t, clear); }
    catch (e) { console.warn(e); K().toast(e.message || 'That didn’t work. Try again.', 6000); if (isOpen()) refresh(); }
  }

  // ---------- cutting out a person ----------

  let worker = null;
  async function person() {
    const me = D, src = D.src; step('pwork'); $('pbarw').value = 0; $('pstat').textContent = 'Getting ready'; $('pdlg').showModal();
    try {
      const s = base(D).small, sw = s.width, sh = s.height, px = new Uint8ClampedArray(read(shrink(s, { x: 0, y: 0, w: sw, h: sh }, sw, sh))); worker ||= new Worker('cutout-worker.js?v=8', { type: 'module' });
      const r = await new Promise((ok, no) => { worker.onmessage = ({ data }) => data.type === 'progress' ? ($('pbarw').value = data.value, $('pstat').textContent = data.label) : data.type === 'done' ? ok(data) : no(new Error(data.message)); worker.onerror = e => no(new Error(e.message || 'The cut-out tool couldn’t start.')); worker.stop = () => no(Object.assign(new Error(), { name: 'AbortError' })); worker.postMessage({ pixels: px.buffer, w: sw, h: sh }, [px.buffer]); });
      if (!D || D.src !== src || !isOpen()) return; let on = 0; for (const v of r.a) if (v > 128) on++; if (on < r.a.length * .004) throw new Error('No person was found in this photo. Use Draw round it instead.');
      const m = canvas(r.w, r.h), g = m.getContext('2d'), im = g.createImageData(r.w, r.h); for (let i = 0; i < r.a.length; i++) im.data[i * 4 + 3] = r.a[i]; g.putImageData(im, 0, 0); const id = uid(); pics.set(id, m); keep(id, await new Promise(ok => m.toBlob(ok, 'image/png')));
      D.cut = { mask: id, ops: [] }; opt.cut = null; $('pdlg').close(); commit(); K().toast('Cut out. Use Erase and Bring back to tidy the edges.', 5000);
    } catch (e) { if (worker) { worker.terminate(); worker = null; } if ($('pdlg').open) $('pdlg').close(); if (e.name !== 'AbortError') K().toast(e.message, 9000); }
  }

  // ---------- saving ----------

  const step = id => { for (const k of ['psaveset', 'pwork', 'pask']) $(k).hidden = k !== id; };
  const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }; let ready2 = null, run = 0, wait = 0;
  function openSave() {
    step('psaveset'); const [w, h] = outSize(D), big = Math.max(w, h), old = $('psize').value, clear = seeThrough(D); $('pname').value = plainName(); if (clear) $('pformat').value = 'png';
    $('psize').innerHTML = `<option value="0">Full size, ${w} × ${h}</option>` + [4000, 2500, 1920, 1280, 800, 400].filter(v => v < big).map(v => `<option value="${v}">${Math.round(w * v / big)} × ${Math.round(h * v / big)}</option>`).join(''); if ([...$('psize').options].some(o => o.value === old)) $('psize').value = old;
    $('pdlg').showModal(); measure();
  }
  function measure() {
    const f = $('pformat').value, n = ++run, clear = seeThrough(D); ready2 = null; $('pqrow').hidden = f === 'png'; $('po-pq').textContent = $('pquality').value; $('pgo').disabled = true; $('pinfo').textContent = 'Working out the size…'; clearTimeout(wait);
    wait = setTimeout(async () => { try { const r = await finish(TYPES[f], $('pquality').value / 100, +$('psize').value); if (n !== run || !$('pdlg').open) return; if (r.blob.type !== TYPES[f]) { $('pformat').value = 'png'; $('pformat').querySelector('[value=webp]')?.remove(); return measure(); } ready2 = r; $('pinfo').textContent = `${K().mb(r.blob.size)}.` + (f === 'jpg' && clear ? ' JPEG can’t be see-through, so those parts turn white. PNG keeps them clear.' : ''); $('pgo').disabled = false; } catch (e) { if (n === run) $('pinfo').textContent = e.message; } }, 250);
  }

  // ---------- pointers ----------

  const toPic = (cx, cy) => { const r = $('pframe').getBoundingClientRect(), crop = shownCrop(), [W, H] = outSize(D, crop), p = place(D, W, crop).m.inverse().transformPoint({ x: (cx - r.left) / r.width * W, y: (cy - r.top) / r.height * H }); return [+(p.x / pic.w).toFixed(5), +(p.y / pic.h).toFixed(5)]; };
  const shownRadius = () => { const r = $('pframe').getBoundingClientRect(), crop = shownCrop(), [W] = outSize(D, crop), m = place(D, W, crop).m; return radius() * unit() * Math.hypot(m.a, m.b) * r.width / W; };
  function setZoom(z, cx, cy) {
    z = clamp(z, 1, 16); const st = $('pstage'), f = $('pframe'), s = st.getBoundingClientRect(), r = f.getBoundingClientRect(); cx ??= s.left + s.width / 2; cy ??= s.top + s.height / 2; const u = (cx - r.left) / r.width, v = (cy - r.top) / r.height; zoom = z; fit();
    const q = f.getBoundingClientRect(); st.scrollLeft += q.left + u * q.width - cx; st.scrollTop += q.top + v * q.height - cy; draw();
  }
  function wire() {
    const over = $('pover'), fingers = new Map(); let pinch = null, cancel = null;
    const tip = e => { const t = $('ptip'); if (!t || opt.cut === 'keep' && tab === 'Cut out') return; if (!e || e.pointerType === 'touch') return void (t.hidden = true); const r = $('pframe').getBoundingClientRect(), q = Math.max(2, shownRadius()); t.hidden = false; t.style.cssText = `left:${e.clientX - r.left}px;top:${e.clientY - r.top}px;width:${q * 2}px;height:${q * 2}px`; };
    over.addEventListener('pointermove', tip); over.addEventListener('pointerleave', () => tip());
    // Two fingers zoom and move, whatever tool is in use.
    const st = $('pstage'); st.addEventListener('pointerdown', e => { if (e.pointerType !== 'touch') return; fingers.set(e.pointerId, [e.clientX, e.clientY]); if (fingers.size === 2) { cancel?.(); const [a, b] = [...fingers.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), z: zoom, x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 }; e.preventDefault(); e.stopPropagation(); } }, true);
    window.addEventListener('pointermove', e => { if (!fingers.has(e.pointerId)) return; fingers.set(e.pointerId, [e.clientX, e.clientY]); if (!pinch || fingers.size < 2) return; const [a, b] = [...fingers.values()], x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2; st.scrollLeft -= x - pinch.x; st.scrollTop -= y - pinch.y; pinch.x = x; pinch.y = y; setZoom(pinch.z * Math.hypot(a[0] - b[0], a[1] - b[1]) / pinch.d, x, y); });
    for (const n of ['pointerup', 'pointercancel']) window.addEventListener(n, e => { if (fingers.delete(e.pointerId) && fingers.size < 2) pinch = null; });
    st.addEventListener('wheel', e => { if (!D || !(e.ctrlKey || e.metaKey)) return; e.preventDefault(); setZoom(zoom * 2 ** (-e.deltaY / 300), e.clientX, e.clientY); }, { passive: false });
    st.addEventListener('pointerdown', e => { if (!D) return; if (e.button === 1 || e.button === 0 && space) { e.preventDefault(); e.stopPropagation(); const x = st.scrollLeft, y = st.scrollTop; return K().drag(e, (dx, dy) => { st.scrollLeft = x - dx; st.scrollTop = y - dy; }); } if (e.target === st && sel) { sel = null; refresh(); } }, true);
    over.addEventListener('pointerdown', e => {
      if (!D || e.button || pinch) return; const r = $('pframe').getBoundingClientRect(), t = e.target, kind = brushing();
      if (kind) return stroke(e, kind, f => { cancel = f; });
      if (t.closest('.crop')) return cropDrag(e, t.dataset.d || '', r);
      const id = t.closest('.tx')?.dataset.id; if (!id) { const st = $('pstage'), x = st.scrollLeft, y = st.scrollTop; if (sel) { sel = null; refresh(); } return K().drag(e, (dx, dy) => { if (!pinch) { st.scrollLeft = x - dx; st.scrollTop = y - dy; } }); }
      const l = D.layers.find(l => l.id === id), was = { ...l }, v = $('pview'), b = layerBox(v.getContext('2d'), v.width, v.height, l, place(D, v.width, D.crop)), cx = r.left + b.x / v.width * r.width, cy = r.top + b.y / v.height * r.height, d0 = Math.hypot(e.clientX - cx, e.clientY - cy), a0 = Math.atan2(e.clientY - cy, e.clientX - cx), grip = t.tagName === 'B'; sel = id; tab = l.type === 'text' ? 'Text' : 'Stickers'; panel(); handles();
      const from = toPic(e.clientX, e.clientY);
      K().drag(e, (dx, dy, ev) => {
        if (grip) { l.size = clamp(was.size * Math.hypot(ev.clientX - cx, ev.clientY - cy) / d0, 1, 400); let a = was.ang + (Math.atan2(ev.clientY - cy, ev.clientX - cx) - a0) * 180 / Math.PI; a = ((a % 360) + 540) % 360 - 180; l.ang = Math.abs(a - Math.round(a / 90) * 90) < 4 ? Math.round(a / 90) * 90 : a; }
        else { const q = toPic(ev.clientX, ev.clientY); l.x = was.x + q[0] - from[0]; l.y = was.y + q[1] - from[1]; }
        draw(); const o = $('po-size'); if (o) { o.textContent = Math.round(l.size); $('pf-size').value = l.size; $('po-ang').textContent = Math.round(l.ang) + '°'; $('pf-ang').value = l.ang; }
      }, commit);
    });
    over.addEventListener('dblclick', e => { if (e.target.closest('.tx')) $('pf-text')?.select(); });
  }
  function stroke(e, kind, cancelWith) {
    const ink = $('pink'), r = $('pframe').getBoundingClientRect(), pts = [], scr = [], q = shownRadius(), keepShape = kind === 'cut' && opt.cut === 'keep', shape = kind === 'draw' && !['pen', 'marker'].includes(opt.pen); let dead = false;
    const add = ev => { const p = [ev.clientX - r.left, ev.clientY - r.top], l = scr.at(-1); if (l && Math.hypot(p[0] - l[0], p[1] - l[1]) < Math.min(3, Math.max(1, q * .2))) return; scr.push(p); pts.push(toPic(ev.clientX, ev.clientY)); };
    const show = () => { const color = kind === 'draw' ? opt.color : '#ff5a3c', A = scr[0], B = scr.at(-1); let s = `<polyline points="${scr.length > 1 ? scr.map(p => p.join()).join(' ') : `${A.join()} ${A[0] + .1},${A[1]}`}"/>`; if (shape && opt.pen === 'box') s = `<rect x="${Math.min(A[0], B[0])}" y="${Math.min(A[1], B[1])}" width="${Math.abs(A[0] - B[0])}" height="${Math.abs(A[1] - B[1])}"/>`; else if (shape && opt.pen === 'oval') s = `<ellipse cx="${(A[0] + B[0]) / 2}" cy="${(A[1] + B[1]) / 2}" rx="${Math.abs(A[0] - B[0]) / 2}" ry="${Math.abs(A[1] - B[1]) / 2}"/>`; else if (shape) s = `<polyline points="${A.join()} ${B.join()}"/>`;
      ink.innerHTML = `<g fill="${keepShape ? 'rgb(210 58 32/.2)' : 'none'}" stroke="${keepShape ? '#fff' : color}" stroke-width="${keepShape ? 3 : q * 2}" opacity="${kind === 'draw' ? opt.op / 100 * (opt.pen === 'marker' ? .7 : 1) : keepShape ? 1 : .5}">${s}</g>`; };
    cancelWith(() => { dead = true; ink.innerHTML = ''; }); add(e); show();
    K().drag(e, (x, y, ev) => { if (dead) return; for (const c of ev.getCoalescedEvents?.() || []) add(c); add(ev); show(); }, async () => {
      cancelWith(null); if (dead) return; const o = { pts, r: +radius().toFixed(5) };
      if (kind === 'draw') { if (shape && pts.length < 2) return void (ink.innerHTML = ''); D.draw.push({ ...o, pts: shape ? [pts[0], pts.at(-1)] : pts, t: opt.pen, color: opt.color, op: opt.op }); }
      else if (kind === 'fix') { const n = { ...o, t: opt.fix }; D.fix.push(n); await new Promise(f => setTimeout(f, 20)); if (!D) return; base(D); }
      else if (keepShape) { const area = Math.abs(pts.reduce((a, p, i) => { const q = pts[(i + 1) % pts.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2; ink.innerHTML = ''; if (pts.length < 8 || area < .0005) return K().toast('Press and draw all the way round the part you want to keep.'); D.cut = { mask: null, ops: [{ t: 'keep', pts }] }; opt.cut = null; }
      else { D.cut ||= { mask: null, ops: [] }; D.cut.ops.push({ ...o, t: opt.cut }); }
      commit(); drawNow(); if (ink.isConnected) ink.innerHTML = '';
    });
  }
  function cropDrag(e, d, box) {
    const r0 = { ...D.crop }, k = aspect(), m = .02;
    K().drag(e, (px, py) => {
      const dx = px / box.width, dy = py / box.height; let { x, y, w, h } = r0;
      if (!d) { x = clamp(x + dx, 0, 1 - w); y = clamp(y + dy, 0, 1 - h); }
      else {
        const L = d.includes('w'), R = d.includes('e'), U = d.includes('n'), B = d.includes('s'); if (L) w = clamp(r0.w - dx, m, r0.x + r0.w); if (R) w = clamp(r0.w + dx, m, 1 - r0.x); if (U) h = clamp(r0.h - dy, m, r0.y + r0.h); if (B) h = clamp(r0.h + dy, m, 1 - r0.y);
        if (k) { if (L || R) h = w / k; else w = h * k; const s = Math.min(1, (L ? r0.x + r0.w : 1 - r0.x) / w, (U ? r0.y + r0.h : 1 - r0.y) / h); w *= s; h *= s; }
        if (L) x = r0.x + r0.w - w; if (U) y = r0.y + r0.h - h;
      }
      D.crop = { x, y, w, h }; handles(); cropNote();
    }, commit);
  }

  // ---------- buttons and keys ----------

  let space = false;
  function start() {
    wire();
    $('ppanel').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b || !D) return; const d = b.dataset;
      if (d.tab) { const was = tab; tab = d.tab; if (tab !== 'Cut out') opt.cut = null; const l = D.layers.find(l => l.id === sel); if (l && (l.type === 'text' ? 'Text' : 'Stickers') !== tab) sel = null; if (was === 'Crop' || tab === 'Crop') zoom = 1; return refresh(); }
      if (d.stick) return addSticker({ pic: d.stick });
      if (d.fx) { if (D.fx[d.fx]) delete D.fx[d.fx]; else D.fx[d.fx] = { mirror: 100, blur: 35 }[d.fx] || 50; return commit(); }
      if (d.act) return ACTS[d.act]() === true || commit();
      if (d.set === 'ratio') { ratio = d.v; shapeCrop(); } if (d.set === 'look') D.look = d.v; if (d.set === 'bg') D.bg.type = d.v; if (d.set === 'fix') opt.fix = d.v; if (d.set === 'pen') opt.pen = d.v; if (d.set === 'cut') opt.cut = opt.cut === d.v ? null : d.v;
      commit();
    });
    const change = (e, end) => {
      const el = e.target, k = el.dataset.k; if (!k || !D) return; const v = el.type === 'range' ? +el.value : el.value, l = D.layers.find(l => l.id === sel), o = $('po-' + k); let show = v;
      if (k in ADJ) { D.adj[k] = v; show = sgn(v); } else if (k === 'straight') { D.straight = v; show = v.toFixed(1) + '°'; } else if (k === 'lookAmt') D.lookAmt = v; else if (k.startsWith('fx-')) D.fx[k.slice(3)] = v; else if (k === 'bgcolor') D.bg.color = v; else if (k === 'bgamt') D.bg.amt = v;
      else if (k === 'bsize') opt.size = v; else if (k === 'pensize') opt.pensize = v; else if (k === 'penop') { opt.op = v; show = v + '%'; } else if (k === 'pencolor') opt.color = v; else if (l) { l[k] = v; show = k === 'ang' ? Math.round(v) + '°' : k === 'op' ? Math.round(v) + '%' : Math.round(v); if (k === 'font' || k === 'text') E.loadFonts({ texts: [l] }).then(draw); }
      if (o) o.textContent = show; if (['bsize', 'pensize', 'penop', 'pencolor'].includes(k)) return; end ? commit() : draw();
    };
    $('ppanel').addEventListener('input', e => change(e, false)); $('ppanel').addEventListener('change', e => change(e, true));
    $('ppanel').addEventListener('dblclick', e => { const k = e.target.dataset.k; if (k in ADJ || k === 'straight') { k === 'straight' ? D.straight = 0 : D.adj[k] = 0; commit(); } });
    $('pundo').onclick = () => travel(-1); $('predo').onclick = () => travel(1); $('pback').onclick = () => close(); $('psave').onclick = openSave; $('puse').onclick = use; $('popen').onclick = $('popen2').onclick = () => choose('photo');
    $('pframe2').onclick = async () => { const f = await K().frameFile(); f ? openFile(f) : K().toast('There is no video open.'); };
    $('pfile').addEventListener('change', async e => { const f = e.target.files[0]; if (!f) return; if (mine.kind === 'photo') return openFile(f); const id = keep(uid(), f); addSticker({ file: id, size: 50 * relative() }).catch(() => K().toast('That picture couldn’t be opened.')); });
    $('pfit').onclick = () => setZoom(1); $('pzoom').addEventListener('input', e => setZoom(2 ** e.target.value));
    const B = $('pbefore'), look = on => { if (before !== on) { before = on; B.setAttribute('aria-pressed', on); draw(); } }; B.addEventListener('pointerdown', () => look(true)); for (const n of ['pointerup', 'pointerleave', 'pointercancel', 'blur']) B.addEventListener(n, () => look(false)); B.addEventListener('keydown', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); look(true); } }); B.addEventListener('keyup', () => look(false));
    for (const k of ['pformat', 'psize']) $(k).addEventListener('change', measure); $('pquality').addEventListener('input', measure);
    $('psaveset').addEventListener('submit', e => { e.preventDefault(); if (!ready2) return; const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[ready2.blob.type], name = ($('pname').value.trim() || 'Photo').replace(/[\\/:*?"<>|]/g, '-').replace(/\.(jpe?g|png|webp)$/i, '') + '.' + ext; $('pdlg').close(); K().saveFile(name, ready2.blob); ready2 = null; });
    $('pcancel').onclick = $('pstay').onclick = () => $('pdlg').close(); $('pstop').onclick = () => worker?.stop?.(); $('pdlg').addEventListener('cancel', () => worker?.stop?.()); $('pdrop').onclick = () => { $('pdlg').close(); close(true); }; $('pput').onclick = () => { $('pdlg').close(); use(); };
    window.addEventListener('keydown', e => {
      if (!isOpen() || $('pdlg').open) return; const t = e.target, k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey, typing = t.matches?.('textarea,select,input:not([type=range])'); if (typing) { if (k === 'escape') t.blur(); return; }
      const l = D?.layers.find(l => l.id === sel), nudge = (x, y) => { if (!l || t.type === 'range') return; const [W] = outSize(D), p = place(D, W, D.crop).m.inverse(), q = e.shiftKey ? .02 : .003, u = unit() * q; l.x += (p.a * x * u + p.c * y * u) / pic.w; l.y += (p.b * x * u + p.d * y * u) / pic.h; commit(); return true; };
      const run = mod ? { z: () => travel(e.shiftKey ? 1 : -1), y: () => travel(1), s: () => D && openSave(), o: () => choose('photo') }[k] : { ' ': t.matches?.('button') ? null : () => { space = true; $('pstage').classList.add('hand'); }, delete: l && (() => { ACTS.dellayer(); commit(); }), backspace: l && (() => { ACTS.dellayer(); commit(); }), escape: () => { if (sel || opt.cut) { sel = opt.cut = null; refresh(); } }, '=': () => D && setZoom(zoom * 1.4), '+': () => D && setZoom(zoom * 1.4), '-': () => D && setZoom(zoom / 1.4), 0: () => D && setZoom(1), '[': () => resize(-4), ']': () => resize(4), arrowleft: l && t.type !== 'range' && (() => nudge(-1, 0)), arrowright: l && t.type !== 'range' && (() => nudge(1, 0)), arrowup: l && t.type !== 'range' && (() => nudge(0, -1)), arrowdown: l && t.type !== 'range' && (() => nudge(0, 1)) }[k];
      if (run) { e.preventDefault(); run(); }
    });
    const resize = n => { const k = tab === 'Draw' ? 'pensize' : 'size'; opt[k] = clamp(opt[k] + n, 1, 100); panel(); };
    window.addEventListener('keyup', e => { if (e.key === ' ') { space = false; $('pstage').classList.remove('hand'); } });
    window.addEventListener('paste', e => { if (!isOpen() || target) return; const f = [...e.clipboardData?.files || []].find(f => f.type.startsWith('image/')); if (f) { e.preventDefault(); openFile(f); } });
    new ResizeObserver(() => D && draw()).observe($('pstage'));
  }
  // Clears out pictures that no edit uses any more.
  async function tidy(inUse) {
    const db = K().dbDo, keys = (await db('files', 'readonly', s => s.getAllKeys()) || []).filter(k => String(k).startsWith('p-')), ok = new Set([...inUse, 'p-doc-current']);
    for (const k of [...ok]) { const d = await db('files', 'readonly', s => s.get(k)); if (d?.layers) for (const f of filesOf(d)) ok.add(f); } if (isOpen()) return;
    for (const k of keys) if (!ok.has(k)) db('files', 'readwrite', s => s.delete(k));
  }
  start();
  return { open, openFile, drop, isOpen, tidy, get doc() { return D; }, commit, render, finish };
})();
