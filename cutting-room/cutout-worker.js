// Finds the people in a photo, on this device. The library and the model (MODNet, Apache 2.0) are
// downloaded the first time and kept by the browser; the photo itself never leaves the page.
const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2', ID = 'Xenova/modnet';
let lib = null, model = null, prep = null;
const say = (value, label) => postMessage({ type: 'progress', value, label });

self.onmessage = async ({ data: { pixels, w, h } }) => {
  try {
    say(.02, 'Getting ready');
    lib ||= await import(LIB).catch(() => { throw new Error('The cut-out tool couldn’t be downloaded. Check your connection. Some pages, such as a claude.ai preview, don’t allow downloads; use the website version there.'); });
    if (!model) try {
      prep = await lib.AutoProcessor.from_pretrained(ID);
      model = await lib.AutoModel.from_pretrained(ID, { device: 'wasm', dtype: 'fp16', progress_callback(e) { if (e.status === 'progress' && e.total > 1e6) say(.05 + .6 * e.loaded / e.total, `Downloading the cut-out model, ${(e.loaded / 1e6).toFixed(1)} of ${(e.total / 1e6).toFixed(1)} MB. This happens once.`); } });
    } catch (e) { throw new Error('The cut-out model couldn’t be downloaded. Check your connection and try again.'); }
    say(.7, 'Finding the person');
    const { pixel_values } = await prep(new lib.RawImage(new Uint8ClampedArray(pixels), w, h, 4).rgb());
    const { output } = await model({ input: pixel_values }), [, , mh, mw] = output.dims, a = Uint8ClampedArray.from(output.data, v => v * 255);
    postMessage({ type: 'done', a, w: mw, h: mh }, [a.buffer]);
  } catch (e) { postMessage({ type: 'error', message: e.message || String(e) }); }
};
