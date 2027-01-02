// Tracker: follows one thing through footage, given a box drawn round it in one frame.
//
// It remembers how the thing looked, as small grids of brightness, and in each new frame looks for the position, size and
// tilt that match best. "Recent" is the last good frame and copes with change; "anchors" are kept views that stop slow drift.
// It knows nothing about video files or the page: Engine.track() feeds it frames.
'use strict';
const Tracker = (() => {
  // A grey picture and its half-size copies.
  function pyramid(rgba, w, h) {
    let d = new Float32Array(w * h); for (let i = 0, j = 0; i < d.length; i++, j += 4) d[i] = rgba[j] * .299 + rgba[j + 1] * .587 + rgba[j + 2] * .114;
    const out = [{ d, w, h }];
    while (out.length < 6 && Math.min(w, h) > 24) {
      const W = w >> 1, H = h >> 1, q = new Float32Array(W * H);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const k = 2 * y * w + 2 * x; q[y * W + x] = (d[k] + d[k + 1] + d[k + w] + d[k + w + 1]) / 4; }
      out.push({ d: q, w: W, h: H }); d = q; w = W; h = H;
    }
    return out;
  }
  // Sampling points over the box, in units of half its width, with less say given to the corners, where the background is.
  function grid(n, asp) {
    const m = Math.max(6, Math.round(n * asp)), x = new Float32Array(n * m), y = new Float32Array(n * m), w = new Float32Array(n * m); let t = 0;
    for (let j = 0, k = 0; j < m; j++) for (let i = 0; i < n; i++, k++) { const u = 2 * (i + .5) / n - 1, v = 2 * (j + .5) / m - 1; x[k] = u; y[k] = v * asp; t += w[k] = Math.exp(-1.5 * (u * u + v * v)); }
    for (let k = 0; k < w.length; k++) w[k] /= t;
    return { n, m, x, y, w, base: w.slice(), miss: new Float32Array(n * m).fill(.15), half: asp };
  }
  // Reads the picture at every grid point for a pose, evened out to the same average and contrast. Returns null when mostly outside.
  function sample(pyr, g, p, bw) {
    const r = p.s * bw / 2, step = 2 * r / g.n, L = Math.min(pyr.length - 1, Math.max(0, Math.round(Math.log2(step)))), { d, w, h } = pyr[L], f = 1 / (1 << L);
    const c = Math.cos(p.r) * r * f, s = Math.sin(p.r) * r * f, ox = p.x * f - .5, oy = p.y * f - .5, out = new Float32Array(g.x.length); let mean = 0, off = 0;
    for (let k = 0; k < out.length; k++) {
      let x = ox + g.x[k] * c - g.y[k] * s, y = oy + g.x[k] * s + g.y[k] * c;
      if (x < 0 || y < 0 || x > w - 1.001 || y > h - 1.001) { off += g.w[k]; x = x < 0 ? 0 : x > w - 1.001 ? w - 1.001 : x; y = y < 0 ? 0 : y > h - 1.001 ? h - 1.001 : y; }
      const i = x | 0, j = y | 0, a = x - i, b = y - j, q = j * w + i;
      mean += g.w[k] * (out[k] = (d[q] * (1 - a) + d[q + 1] * a) * (1 - b) + (d[q + w] * (1 - a) + d[q + w + 1] * a) * b);
    }
    if (off > .45) return null;
    let v = 0; for (let k = 0; k < out.length; k++) { out[k] -= mean; v += g.w[k] * out[k] * out[k]; }
    v = Math.sqrt(v) + 1.5; for (let k = 0; k < out.length; k++) out[k] /= v;
    return out;
  }
  // Spots that keep changing while the rest stays true are background showing beside the thing, so they come to count for less.
  function learn(g, I, t) {
    if (!I) return; let sum = 0; for (let k = 0; k < t.length; k++) { g.miss[k] += (Math.min(1.5, Math.abs(I[k] - t[k])) - g.miss[k]) * .12; sum += g.w[k] = g.base[k] / (1 + (g.miss[k] / .45) ** 4); }
    for (let k = 0; k < t.length; k++) g.w[k] /= sum;
  }
  const match = (g, a, b) => { if (!a || !b) return -1; let s = 0, p = 1e-6, q = 1e-6; for (let k = 0; k < a.length; k++) { const w = g.w[k]; s += w * a[k] * b[k]; p += w * a[k] * a[k]; q += w * b[k] * b[k]; } return s / Math.sqrt(p * q); };
  const alike = (a, b) => { let p = 0, q = 0, s = 0, u = 1, v = 1; const n = a.length; for (let i = 0; i < n; i++) { p += a[i] / n; q += b[i] / n; } for (let i = 0; i < n; i++) { const x = a[i] - p, y = b[i] - q; s += x * y; u += x * x; v += y * y; } return s / Math.sqrt(u * v); };
  // A remembered view, with what is needed to nudge a pose towards it.
  function view(g, t) {
    const { n, m } = g, N = n * m, J = new Float32Array(N * 4), H = new Float64Array(16), at = (i, j) => t[Math.min(m - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))];
    for (let j = 0, k = 0; j < m; j++) for (let i = 0; i < n; i++, k++) {
      const gx = (at(i + 1, j) - at(i - 1, j)) * n / 4, gy = (at(i, j + 1) - at(i, j - 1)) * m / 4 / g.half;
      J[k * 4] = gx; J[k * 4 + 1] = gy; J[k * 4 + 2] = gx * g.x[k] + gy * g.y[k]; J[k * 4 + 3] = gy * g.x[k] - gx * g.y[k];
    }
    return { t, J, H };
  }
  function solve(A, b) { // 4 by 4
    for (let i = 0; i < 4; i++) {
      let p = i; for (let r = i + 1; r < 4; r++) if (Math.abs(A[r * 4 + i]) > Math.abs(A[p * 4 + i])) p = r;
      if (Math.abs(A[p * 4 + i]) < 1e-9) return null;
      if (p !== i) { for (let c = 0; c < 4; c++) [A[i * 4 + c], A[p * 4 + c]] = [A[p * 4 + c], A[i * 4 + c]]; [b[i], b[p]] = [b[p], b[i]]; }
      for (let r = i + 1; r < 4; r++) { const f = A[r * 4 + i] / A[i * 4 + i]; for (let c = i; c < 4; c++) A[r * 4 + c] -= f * A[i * 4 + c]; b[r] -= f * b[i]; }
    }
    for (let i = 3; i >= 0; i--) { for (let c = i + 1; c < 4; c++) b[i] -= A[i * 4 + c] * b[c]; b[i] /= A[i * 4 + i]; }
    return b;
  }
  // Nudges a pose until the picture under it lines up with a view. Points that disagree strongly, such as a passing hand, count for less.
  function refine(pyr, g, V, p0, bw, rounds) {
    let p = { ...p0 }, best = null, score = -1;
    for (let it = 0; it <= rounds; it++) {
      const I = sample(pyr, g, p, bw), q = match(g, I, V.t); if (q > score) { score = q; best = { ...p }; } else if (it > 3 && q < score - .03) break;
      if (!I || it === rounds) break;
      const { J, t } = V, A = new Float64Array(16), b = new Float64Array(4);
      for (let k = 0; k < t.length; k++) {
        const e = I[k] - t[k], w = g.w[k] / Math.max(1, Math.abs(e) / .6), o = k * 4;
        for (let a = 0; a < 4; a++) { const ja = J[o + a] * w; b[a] += ja * e; for (let c = a; c < 4; c++) A[a * 4 + c] += ja * J[o + c]; }
      }
      for (let a = 0; a < 4; a++) { for (let c = 0; c < a; c++) A[a * 4 + c] = A[c * 4 + a]; }
      A[0] += .02; A[5] += .02; A[10] += .05; A[15] += .05; // keeps flat areas from sliding about
      const x = solve(A, b); if (!x) break; const lim = (v, m) => Math.max(-m, Math.min(m, v));
      const dx = lim(x[0], .3), dy = lim(x[1], .3), ds = lim(x[2], .12), dr = lim(x[3], .15), r = p.s * bw / 2, c = Math.cos(p.r), s = Math.sin(p.r);
      p = { x: p.x - r * (dx * c - dy * s), y: p.y - r * (dx * s + dy * c), s: p.s / (1 + ds), r: p.r - dr };
      if (Math.abs(dx) + Math.abs(dy) < .002 && Math.abs(ds) + Math.abs(dr) < .002) { const q2 = match(g, sample(pyr, g, p, bw), V.t); if (q2 > score) { score = q2; best = p; } break; }
    }
    return { p: best || p0, score };
  }

  // rgba, w, h: the frame the box was drawn in. box: {x, y, w, h} in pixels, x and y being its middle; s and r if it already has a size and tilt.
  function start(rgba, w, h, box) {
    const bw = box.w, asp = box.h / box.w, far = grid(14, asp), mid = grid(20, asp), near = grid(36, asp), fps = box.fps || 30;
    let pyr = pyramid(rgba, w, h), p = { x: box.x, y: box.y, s: box.s || 1, r: box.r || 0 }, v = { x: 0, y: 0 }, bad = 0, age = 0, calm = 0, tiny = pyr.at(-1);
    const see = (pyr, p) => ({ far: view(far, sample(pyr, far, p, bw)), mid: view(mid, sample(pyr, mid, p, bw)), near: view(near, sample(pyr, near, p, bw)) });
    const ok = sample(pyr, near, p, bw) && sample(pyr, mid, p, bw) && sample(pyr, far, p, bw); if (!ok) return null;
    let recent = see(pyr, p); const anchors = [recent];
    const size = () => p.s * bw * Math.sqrt(asp);
    // Gives the pose in the next frame, or null if the thing is not to be seen there. stop is true once it is gone for good.
    return rgba => {
      pyr = pyramid(rgba, w, h); age++;
      const now = pyr.at(-1); let moved = 0; for (let i = 0; i < now.d.length; i++) if (Math.abs(now.d[i] - tiny.d[i]) > 14) moved += 1 / now.d.length;
      const cut = moved > .5 && moved > calm + .35 && alike(now.d, tiny.d) < .85; tiny = now; calm += (moved - calm) * .2; // a new shot changes most of the picture at once
      if (cut) return { stop: true };
      const old = { ...p }, guess = { ...p, x: p.x + v.x, y: p.y + v.y }, R = Math.min(size() * (bad ? 1.1 + bad * .1 : .4) + 1.3 * Math.hypot(v.x, v.y), Math.max(w, h) / 2), step = Math.max(1, size() / 13);
      const look = [recent, anchors[0], anchors.at(-1)], hits = [];
      // Look all round for the rough place, then line up exactly from the best few.
      for (let y = -R; y <= R; y += step) for (let x = -R; x <= R; x += step) {
        const q = { ...guess, x: guess.x + x, y: guess.y + y }; if (q.x < 0 || q.y < 0 || q.x > w || q.y > h) continue;
        const I = sample(pyr, far, q, bw); if (!I) continue;
        const m = Math.max(match(far, I, look[0].far.t), bad ? match(far, I, look[1].far.t) : -1, bad ? match(far, I, look[2].far.t) : -1) - .12 * (x * x + y * y) / (R * R) * (bad ? .5 : 1); hits.push([m, q]);
      }
      hits.sort((a, b) => b[0] - a[0]); const tries = [[1, guess], [1, old]];
      for (const h of hits) { if (tries.length >= 5) break; if (!tries.slice(2).some(t => Math.hypot(t[1].x - h[1].x, t[1].y - h[1].y) < step * 1.6)) tries.push(h); }
      let best = { score: -1, p: guess };
      for (const [, q] of tries) for (const V of bad ? look : [recent]) { const a = refine(pyr, mid, V.mid, q, bw, 10); if (a.score > best.score) best = a; }
      best = refine(pyr, near, recent.near, best.p, bw, 10);
      let fit = best.score, kept = { score: -1 };
      for (const V of anchors) { const a = refine(pyr, near, V.near, best.p, bw, 8); if (a.score > kept.score) kept = { ...a, V }; }
      const shift = kept.p ? Math.hypot(kept.p.x - best.p.x, kept.p.y - best.p.y) / size() : 9;
      if (kept.score > .72 && (shift < .14 || bad) && Math.abs(Math.log(kept.p.s / best.p.s)) < .12) best = kept;
      // Small or plain things say little about tilt, so it would wander. Ease back towards level wherever the picture looks just as good.
      { const V = (best === kept ? kept.V : recent).near.t, q0 = match(near, sample(pyr, near, best.p, bw), V); for (let i = 0; i < 4; i++) { const q = { ...best.p, r: best.p.r * .8 }; if (match(near, sample(pyr, near, q, bw), V) < q0 - .006) break; best = { ...best, p: q }; } }
      const score = Math.max(fit, kept.score), leap = Math.abs(Math.log(best.p.s / old.s)) > .25 || Math.abs(best.p.r - old.r) > .5;
      if (score < (bad ? .75 : .7) || leap || !sample(pyr, near, best.p, bw)) {
        bad++; p = { ...old, x: old.x + v.x * .5, y: old.y + v.y * .5 }; v.x *= .5; v.y *= .5;
        return bad > fps * .6 ? { stop: true } : null;
      }
      p = best.p; if (!bad) { v.x += (p.x - old.x - v.x) * .6; v.y += (p.y - old.y - v.y) * .6; } else v = { x: 0, y: 0 }; bad = 0;
      learn(mid, sample(pyr, mid, p, bw), anchors[0].mid.t); learn(near, sample(pyr, near, p, bw), (kept.V || anchors[0]).near.t);
      if (score > .6) recent = see(pyr, p);
      if (kept.score < .8 && fit > .85 && age > 4) { anchors.push(recent); age = 0; if (anchors.length > 8) anchors.splice(1, 1); }
      return { ...p, score };
    };
  }

  // Takes the shake out of a finished path without making it lag. Each point is [time, x, y, size, tilt].
  function smooth(pts) {
    const ease = (k, sig) => pts.map((q, i) => { let a = 0, t = 0; for (let j = -3 * sig; j <= 3 * sig; j++) { const o = pts[i + j]; if (!o || Math.abs(pts[i - j]?.[0] - q[0] - (q[0] - o[0])) > .2 || !pts[i - j]) continue; const w = Math.exp(-j * j / (2 * sig * sig)); a += w * o[k]; t += w; } return a / t; });
    const x = ease(1, 1), y = ease(2, 1), s = ease(3, 3), r = ease(4, 2); return pts.map((q, i) => [q[0], x[i], y[i], s[i], r[i]]);
  }
  return { start, smooth };
})();
if (typeof module !== 'undefined') module.exports = Tracker;
