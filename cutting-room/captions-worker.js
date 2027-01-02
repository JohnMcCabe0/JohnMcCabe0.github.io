// Speech to text, on this device. The library and the speech model (Whisper) are downloaded the
// first time and kept by the browser; the sound itself never leaves the page.
const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';
let lib = null, pipe = null, loaded = '';
const say = (value, label) => postMessage({ type: 'progress', value, label });

self.onmessage = async ({ data: { pcm, model, language, translate } }) => {
  try {
    lib ||= await import(LIB).catch(() => { throw new Error('The speech library couldn’t be downloaded. Check your connection. Some pages, such as a claude.ai preview, don’t allow downloads; use the website version there.'); });
    const id = `onnx-community/whisper-${model}_timestamped`;
    if (loaded !== id) {
      await pipe?.dispose(); pipe = null; loaded = ''; const files = {};
      pipe = await lib.pipeline('automatic-speech-recognition', id, {
        device: 'wasm', dtype: 'q8',
        progress_callback(e) { if (e.status !== 'progress' || !e.total) return; files[e.file] = [e.loaded, e.total]; const [a, b] = Object.values(files).reduce((s, x) => [s[0] + x[0], s[1] + x[1]], [0, 0]); say(a / b * .4, `Downloading the speech model, ${Math.round(a / 1e6)} of ${Math.round(b / 1e6)} MB. This happens once.`); },
      }).catch(e => { throw new Error('The speech model couldn’t be downloaded. ' + (/fetch|network|CORS|Failed/i.test(e.message) ? 'Check your connection and try again.' : e.message)); });
      loaded = id;
    }
    // Work through the sound in pieces of up to 28 seconds, cut at the quietest moment near each end.
    const SR = 16000, words = []; let at = 0;
    while (at < pcm.length) {
      say(.4 + .6 * at / pcm.length, `Writing captions, ${Math.round(at / pcm.length * 100)}%`);
      let end = Math.min(pcm.length, at + 28 * SR);
      if (end < pcm.length) { let best = Infinity, cut = end; for (let p = at + 20 * SR; p < end; p += 800) { let e = 0; for (let i = p; i < p + 3200; i += 4) e += pcm[i] * pcm[i]; if (e < best) { best = e; cut = p + 1600; } } end = cut; }
      const part = pcm.subarray(at, end); let loud = 0; for (let i = 0; i < part.length; i += 8) loud = Math.max(loud, Math.abs(part[i]));
      if (loud > .01 && part.length > SR * .2) {
        const r = await pipe(part.slice(), { return_timestamps: 'word', task: translate ? 'translate' : 'transcribe', ...(language !== 'auto' ? { language } : {}) });
        for (const c of r.chunks || []) { const [a, b] = c.timestamp; if (c.text.trim() && a != null && !/^\s*[[(♪*]/.test(c.text)) words.push({ text: c.text, start: at / SR + a, end: at / SR + Math.min(b ?? a + .4, part.length / SR) }); }
      }
      at = end;
    }
    postMessage({ type: 'done', words });
  } catch (e) { postMessage({ type: 'error', message: e.message || String(e) }); }
};
