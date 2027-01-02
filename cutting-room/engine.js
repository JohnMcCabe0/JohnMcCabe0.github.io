// Engine: everything that turns a project into pictures and sound.
// The live preview and the exporter both draw through drawFrame(), so they match.
//
// Project: {ratio, bg, clips:[...], overlays:[...], audio:[...], texts:[...]}
// Clip:    {id, src, in, out, speed, pitch, vol, mute, fi, fo, crop:{x,y,w,h}, rot, fh, fv,
//           fit, bri, con, sat, warm, vfi, vfo, tr:{type,dur}, move, moveAmt, look, lookAmt, fx:{name:0-100}, rev}
//           in/out are seconds in the source file. tr is the transition from the clip before; the two overlap by its length.
// Overlay: everything a clip has except tr, plus {start, x, y, size, opacity, shape, border, edge, shadow, key:{on,color,tol,soft,spill}}
//          and {ang, cut:{pts:[[x,y]...], soft}, follow}. cut is an outline in the source picture; nothing outside it shows.
//          follow sticks it to something in the main video: {path, src, w, h, dx, dy, k, da, turn, grow, t0, all} plus cl, on, a, b, start, len,
//          which tie its place on the timeline to a clip. path names a list in paths: [source second, x, y, size, tilt] for each frame.
//          x, y is its middle as a fraction of the frame; size 100 just fits inside it. Later overlays sit on top.
// Audio:   {id, src, start, in, out, vol, mute, fi, fo}
// Text:    {id, text, start, end, x, y, size, color, style, font, anim}
//          A caption also has cl, a, b: the clip it belongs to and its place in that source, so it follows edits.
'use strict';
const Engine = (() => {
  const SR = 48000;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const clipLen = c => (c.out - c.in) / c.speed;
  // Seconds that clip i shares with the one before it. Never over half of either, so at most two clips overlap.
  const trLen = (S, i) => i > 0 && S.clips[i]?.tr.type !== 'none' && S.clips[i] ? Math.min(S.clips[i].tr.dur, clipLen(S.clips[i - 1]) / 2, clipLen(S.clips[i]) / 2) : 0;
  const starts = S => { let t = 0; return S.clips.map((c, i) => { const s = t - trLen(S, i); t = s + clipLen(c); return s; }); };
  const total = S => { const n = S.clips.length; return n ? starts(S)[n - 1] + clipLen(S.clips[n - 1]) : 0; };

  const CLIP = { speed: 1, pitch: true, vol: 1, mute: false, fi: 0, fo: 0, crop: { x: 0, y: 0, w: 1, h: 1 }, rot: 0, fh: false, fv: false, fit: 'fit', bri: 0, con: 0, sat: 0, warm: 0, vfi: 0, vfo: 0,
    tr: { type: 'none', dur: .8 }, move: 'none', moveAmt: 15, look: 'none', lookAmt: 100, fx: {}, rev: null };
  const OVERLAY = { ...CLIP, start: 0, x: .5, y: .5, size: 35, opacity: 100, shape: 'rect', border: 0, edge: '#ffffff', shadow: true, key: { on: false, color: '#00b140', tol: 35, soft: 20, spill: 60 }, ang: 0, cut: null, follow: null };
  const paths = new Map(); // what Tracker found, by id. Kept out of the project so that undo stays light.
  // Fills in settings that a project saved by an older version lacks.
  function tidy(S) {
    S.clips = S.clips.map(c => ({ ...structuredClone(CLIP), ...c }));
    S.overlays = (S.overlays || []).map(o => ({ ...structuredClone(OVERLAY), ...o }));
    for (const x of S.texts) { x.anim ??= x.fade ? 'fade' : 'none'; delete x.fade; }
    return S;
  }

  // ---------- picture ----------

  const isImage = src => src?.kind === 'image';
  const rotated = c => c.rot % 180 !== 0;
  // Size of the clip after rotation and crop, in source pixels.
  function croppedSize(c, src) {
    const [w, h] = rotated(c) ? [src.h, src.w] : [src.w, src.h];
    return [w * c.crop.w, h * c.crop.h];
  }
  // Natural pixel size of the finished video. A project that opens on a photo takes its size from the first real video.
  function frameSize(S, sources) {
    const first = S.clips.find(c => !isImage(sources.get(c.src))) || S.clips[0], src = first && sources.get(first.src);
    if (!src) return [1280, 720];
    let [w, h] = croppedSize(first, src), short = Math.min(src.w, src.h);
    if (isImage(src)) { const k = Math.min(1, 1080 / Math.min(w, h)); w *= k; h *= k; short = Math.min(1080, short); }
    if (S.ratio === 'auto') return [w, h];
    const [a, b] = S.ratio.split(':').map(Number);
    return a >= b ? [short * a / b, short] : [short, short * b / a];
  }

  // ---------- effects (WebGL: canvas filters are missing in some browsers) ----------

  // Every size below is relative to the picture, so a small preview and a 4K export look the same.
  const EFFECTS = [['blur', 'Blur'], ['glow', 'Glow'], ['sharpen', 'Sharpen'], ['vignette', 'Vignette'], ['grain', 'Film grain'], ['pixel', 'Pixelate'], ['glitch', 'Glitch'], ['vhs', 'VHS tape'], ['film', 'Old film'], ['mirror', 'Mirror'], ['comic', 'Comic'], ['leak', 'Light leak'], ['shake', 'Camera shake']];
  const SHADER_FX = EFFECTS.slice(0, 12).map(e => e[0]);
  // saturation, contrast, lifted blacks, then tints added to the shadows and the highlights
  const LOOKS = {
    none: ['None'], mono: ['Mono', 0, 1.15, 0, [0, 0, 0], [0, 0, 0]], noir: ['Noir', 0, 1.65, 0, [-.03, -.03, -.03], [0, 0, 0]], sepia: ['Sepia', .08, 1, .03, [.07, .01, -.05], [.1, .03, -.13]],
    cinema: ['Cinema', 1.1, 1.12, 0, [-.07, .02, .08], [.09, .02, -.07]], golden: ['Golden', 1.15, 1.04, 0, [.05, 0, -.04], [.1, .04, -.12]], winter: ['Winter', .8, 1.05, .02, [-.04, 0, .08], [-.05, .01, .07]],
    vivid: ['Vivid', 1.55, 1.15, 0, [0, 0, 0], [0, 0, 0]], faded: ['Faded', .72, .86, .1, [.01, .01, .03], [0, 0, -.02]], seventies: ['Seventies', .85, .95, .06, [.06, 0, .03], [.07, .03, -.14]], night: ['Night', .6, 1.1, 0, [-.05, -.02, .07], [-.28, -.2, -.04]],
  };
  const VERT = 'attribute vec2 a;varying vec2 v;uniform float flip;void main(){v=vec2(a.x,mix(a.y,1.-a.y,flip));gl_Position=vec4(a*2.-1.,0.,1.);}';
  const GAUSS = `precision highp float;varying vec2 v;uniform sampler2D t;uniform vec2 d;
    void main(){vec3 c=vec3(0.);float w=0.;for(int i=-8;i<=8;i++){float k=exp(-float(i*i)/32.);c+=texture2D(t,v+d*float(i)).rgb*k;w+=k;}gl_FragColor=vec4(c/w,1.);}`;
  const FINAL = `precision highp float;varying vec2 v;uniform sampler2D t,b,g;uniform float asp,tm,f[12];uniform vec4 k,la;uniform vec3 ls,lh,kc,tn;uniform vec4 kp;
    float h(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
    vec3 px(vec2 u){u=clamp(u,0.,1.);return f[0]>0.?texture2D(b,u).rgb:texture2D(t,u).rgb;}
    float lum(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}
    vec2 chroma(vec3 c){return vec2(dot(c,vec3(-.1146,-.3854,.5)),dot(c,vec3(.5,-.4542,-.0458)));}
    float away(vec2 u){return distance(chroma(texture2D(t,clamp(u,0.,1.)).rgb),chroma(kc));}
    void main(){
      vec2 u=v,d=vec2(1./(asp*720.),1./720.);float ca=0.;
      if(f[9]>0.)u.x=u.x<.5?u.x:1.-u.x;
      if(f[5]>0.){float n=mix(150.,10.,pow(f[5],.6));vec2 q=vec2(floor(n*asp),n);u=(floor(u*q)+.5)/q;}
      if(f[6]>0.){float st=floor(tm*12.),y=floor(u.y*22.);u.x+=(h(vec2(y,st))-.5)*step(1.-.45*f[6],h(vec2(y+9.,st)))*.22*f[6];ca+=f[6]*.014*(.3+h(vec2(st,2.)));}
      if(f[7]>0.){u.x+=(sin(u.y*38.+tm*7.)*.0013+(h(vec2(floor(u.y*240.),floor(tm*24.)))-.5)*.004)*f[7];ca+=.0045*f[7];}
      vec3 c=ca>0.?vec3(px(u+vec2(ca,0.)).r,px(u).g,px(u-vec2(ca,0.)).b):px(u);
      float al=texture2D(t,u).a;
      if(kp.x>0.){ // green screen: how far is this colour from the one to remove, averaged over its neighbours for a clean edge
        vec2 e=d*.7;float q=away(u)*.4+(away(u+vec2(e.x,0.))+away(u-vec2(e.x,0.))+away(u+vec2(0.,e.y))+away(u-vec2(0.,e.y)))*.15;
        al*=smoothstep(kp.y,kp.y+kp.z,q);
        vec2 cc=chroma(c),n=normalize(chroma(kc)+1e-5);float w=max(0.,dot(cc,n))*kp.w*(1.-smoothstep(kp.y+kp.z,kp.y+kp.z+.3,away(u)));cc-=n*w; // takes the reflected tint off edges
        float y=lum(c);c=vec3(y+1.5748*cc.y,y-.1873*cc.x-.4681*cc.y,y+1.8556*cc.x);}
      if(f[2]>0.){vec3 n=px(u+vec2(d.x,0.))+px(u-vec2(d.x,0.))+px(u+vec2(0.,d.y))+px(u-vec2(0.,d.y));c+=(c-n*.25)*f[2]*3.;}
      if(f[10]>0.){vec2 e=d*1.4;float x=lum(px(u+vec2(e.x,0.)))-lum(px(u-vec2(e.x,0.))),y=lum(px(u+vec2(0.,e.y)))-lum(px(u-vec2(0.,e.y)));
        float L=mix(12.,4.,f[10]);c=mix(c,floor(c*L+.5)/L,min(1.,f[10]*2.));c*=1.-smoothstep(.08,.28,length(vec2(x,y)))*min(1.,f[10]*1.6);}
      c=pow(max(c,0.),vec3(exp2(-k.x*1.2)));                         // brightness, as a curve that keeps black and white
      if(tn!=vec3(0.)){float l=clamp(lum(c),.0001,1.);          // highlights and shadows, leaving black and white where they are, then tint
        c*=max(0.,l+tn.x*(tn.x<0.?1.6:.95)*l*l*(1.-l)+tn.y*(tn.y>0.?1.6:.95)*l*(1.-l)*(1.-l))/l;c*=vec3(1.+tn.z*.1,1.-tn.z*.1,1.+tn.z*.1);}
      c=(c-.5)*(k.y>0.?1.+k.y*1.2:1.+k.y*.8)+.5;                     // contrast
      c*=vec3(1.+k.w*.18,1.+k.w*.02,1.-k.w*.18);                     // warmth
      c=mix(vec3(lum(c)),c,k.z>0.?1.+k.z*1.4:1.+k.z);                // saturation
      if(la.w>0.){float l=clamp(lum(c),0.,1.);vec3 q=mix(vec3(l),c,la.x);q=(q-.5)*la.y+.5;q+=ls*(1.-l)+lh*l;q=la.z+q*(1.-la.z);c=mix(c,q,la.w);}
      if(f[1]>0.)c=1.-(1.-clamp(c,0.,1.))*(1.-clamp(texture2D(g,u).rgb-.3,0.,1.)*1.25*f[1]);
      if(f[11]>0.){vec2 p=vec2(.5+.62*sin(tm*.8),.25+.35*cos(tm*.55));float r=length((v-p)*vec2(asp,1.));c=1.-(1.-clamp(c,0.,1.))*(1.-vec3(1.,.42,.13)*smoothstep(.85,0.,r)*f[11]);}
      if(f[8]>0.){float s=floor(tm*12.),x=h(vec2(s,3.));c=mix(c,lum(c)*vec3(1.1,.97,.76),f[8]*.75);c*=1.+(h(vec2(s,7.))-.5)*.22*f[8];
        c+=smoothstep(.0018,0.,abs(v.x-x))*.4*f[8]*step(.45,h(vec2(s,5.)));vec2 q=v*vec2(asp,1.)*14.,i=floor(q);if(h(i+s)>.985)c*=1.-.8*f[8]*smoothstep(.16,.05,length(fract(q)-.5+(h(i+s+2.)-.5)*.6));}
      if(f[7]>0.){c=mix(vec3(lum(c)),c,1.-.25*f[7]);c*=1.-.16*f[7]*(.5+.5*sin(v.y*1500.));c+=.03*f[7];}
      float gr=f[4]+.35*f[8]+.3*f[7];if(gr>0.)c+=(h(floor(v*vec2(540.*asp,540.))+mod(floor(tm*24.),97.)*vec2(1.7,3.1))-.5)*.34*gr;
      float vg=max(f[3],.5*f[8]);if(vg>0.)c*=1.-vg*.95*smoothstep(.32,.78,length(v-.5));
      gl_FragColor=vec4(clamp(c,0.,1.),al);}`;
  let G = null; // {gl, canvas, gauss, final, tex, blur}
  function initGL() {
    if (G) return G.gl && !G.gl.isContextLost() ? G : null;
    const canvas = document.createElement('canvas'), gl = canvas.getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: true });
    G = { gl, canvas }; if (!gl) return null;
    canvas.addEventListener('webglcontextlost', () => { G = null; });
    const program = frag => {
      const p = gl.createProgram();
      for (const [type, code] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, frag]]) { const s = gl.createShader(type); gl.shaderSource(s, code); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(s)); gl.attachShader(p, s); }
      gl.bindAttribLocation(p, 0, 'a'); gl.linkProgram(p); const u = {}; return { use: () => gl.useProgram(p), u: n => u[n] ??= gl.getUniformLocation(p, n) };
    };
    G.gauss = program(GAUSS); G.final = program(FINAL);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    G.newTex = () => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); for (const [a, b] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, a, b); return t; };
    G.tex = G.newTex(); G.blank = G.newTex(); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    G.soft = [0, 1].map(() => ({ cv: document.createElement('canvas'), t: [G.newTex(), G.newTex(), G.newTex()], fb: gl.createFramebuffer() }));
    return G;
  }
  const upload = (gl, t, img) => { gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img); };
  // Gaussian blur, radius as a fraction of the height, worked out on a reduced copy.
  function soften(slot, img, w, h, sigma) {
    const { gl, gauss } = G, s = G.soft[slot], k = Math.min(1, 4 / sigma / h), W = Math.max(2, Math.round(w * k)), H = Math.max(2, Math.round(h * k));
    if (s.cv.width !== W || s.cv.height !== H) { s.cv.width = W; s.cv.height = H; for (const t of s.t.slice(1)) { gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); } }
    const c = s.cv.getContext('2d'); c.imageSmoothingQuality = 'high'; c.drawImage(img, 0, 0, W, H); upload(gl, s.t[0], s.cv);
    gauss.use(); gl.uniform1i(gauss.u('t'), 0); gl.uniform1f(gauss.u('flip'), 0); gl.viewport(0, 0, W, H); gl.bindFramebuffer(gl.FRAMEBUFFER, s.fb);
    const step = Math.max(.25, sigma * H / 4);
    for (const [from, to, dx, dy] of [[0, 1, step / W, 0], [1, 2, 0, step / H]]) { gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, s.t[to], 0); gl.bindTexture(gl.TEXTURE_2D, s.t[from]); gl.uniform2f(gauss.u('d'), dx, dy); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); return s.t[2];
  }
  const shaded = c => c.key?.on || c.bri || c.con || c.sat || c.warm || c.hig || c.sha || c.tint || c.look !== 'none' || SHADER_FX.some(k => c.fx[k]);
  // The longest side a picture can have here.
  const maxSide = () => { const g = initGL()?.gl; return g ? Math.min(16384, g.getParameter(g.MAX_TEXTURE_SIZE), ...g.getParameter(g.MAX_VIEWPORT_DIMS)) : 8192; };
  // Runs colour, look and effects over a canvas. Returns the canvas holding the result, or, given a
  // context, draws the result into it a piece at a time, for pictures larger than WebGL can hold at once.
  function process(img, w, h, c, local, into) {
    if (!initGL()) return img;
    const { gl, canvas, final } = G, f = SHADER_FX.map(k => (c.fx[k] || 0) / 100);
    gl.activeTexture(gl.TEXTURE0);
    try { upload(gl, G.tex, img); } catch { return img; }
    const blur = f[0] ? soften(0, img, w, h, .002 + f[0] ** 1.5 * .06) : G.blank, glow = f[1] ? soften(1, img, w, h, .035) : G.blank;
    const cw = into ? Math.min(w, 2048) : w, ch = into ? Math.min(h, 2048) : h; if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    gl.viewport(0, 0, w, h); final.use();
    [G.tex, blur, glow].forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(final.u('tbg'[i]), i); });
    gl.activeTexture(gl.TEXTURE0);
    const L = LOOKS[c.look] || LOOKS.none, on = L.length > 1;
    gl.uniform1f(final.u('flip'), 1); gl.uniform1f(final.u('asp'), w / h); gl.uniform1f(final.u('tm'), local); gl.uniform1fv(final.u('f'), f);
    gl.uniform4f(final.u('k'), c.bri / 100, c.con / 100, c.sat / 100, c.warm / 100);
    gl.uniform4f(final.u('la'), on ? L[1] : 1, on ? L[2] : 1, on ? L[3] : 0, on ? c.lookAmt / 100 : 0); gl.uniform3fv(final.u('ls'), on ? L[4] : [0, 0, 0]); gl.uniform3fv(final.u('lh'), on ? L[5] : [0, 0, 0]);
    const q = c.key?.on ? c.key : null, hex = i => q ? parseInt(q.color.slice(i, i + 2), 16) / 255 : 0;
    gl.uniform3f(final.u('kc'), hex(1), hex(3), hex(5)); gl.uniform4f(final.u('kp'), q ? 1 : 0, q ? .02 + q.tol / 100 * .42 : 0, q ? .01 + q.soft / 100 * .25 : 0, q ? q.spill / 100 : 0);
    gl.uniform3f(final.u('tn'), (c.hig || 0) / 100, (c.sha || 0) / 100, (c.tint || 0) / 100);
    gl.clearColor(0, 0, 0, 0);
    for (let y = 0; y < h; y += ch) for (let x = 0; x < w; x += cw) {
      if (into) gl.viewport(-x, y + ch - h, w, h);
      gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); into?.drawImage(canvas, x, y);
    }
    return canvas;
  }

  // ---------- drawing ----------

  // Slow camera movement over a clip: zoom, then shift as a fraction of the picture.
  const MOVES = [['none', 'Still'], ['in', 'Zoom in'], ['out', 'Zoom out'], ['left', 'Pan left'], ['right', 'Pan right'], ['up', 'Pan up'], ['down', 'Pan down']];
  function motion(c, local) {
    const e = clamp(local / clipLen(c), 0, 1), a = c.moveAmt / 100; let z = 1, x = 0, y = 0;
    if (c.move === 'in') z = 1 + a * e; else if (c.move === 'out') z = 1 + a * (1 - e);
    else if (c.move !== 'none') { z = 1 + a; const p = a / 2 * (1 - 2 * e); if (c.move === 'left') x = -p; if (c.move === 'right') x = p; if (c.move === 'up') y = -p; if (c.move === 'down') y = p; }
    const s = (c.fx.shake || 0) / 100;
    if (s) { const w = (k, o) => Math.sin(local * k + o) * .6 + Math.sin(local * k * 2.3 + o * 1.7) * .4; z *= 1 + s * .09; x += w(9.1, 1) * s * .038; y += w(11.3, 4) * s * .038; }
    return { z, x, y };
  }
  // Draws one source image into a W×H frame: rotate, flip, crop, fit or fill, movement, then effects.
  function place(ctx, W, H, img, iw, ih, c, local, fill, plain) {
    const [rw, rh] = rotated(c) ? [ih, iw] : [iw, ih], r = c.crop, s = (fill ? Math.max : Math.min)(W / (r.w * rw), H / (r.h * rh));
    const dw = r.w * rw * s, dh = r.h * rh * s, dx = (W - dw) / 2, dy = (H - dh) / 2;
    // The part that shows, snapped to the frame edge so rounding never leaves a hairline.
    const x0 = dx < 1 ? 0 : Math.round(dx), y0 = dy < 1 ? 0 : Math.round(dy), vw = W - 2 * x0, vh = H - 2 * y0, m = motion(c, local);
    const put = g => {
      g.beginPath(); g.rect(x0, y0, vw, vh); g.clip();
      g.translate(W / 2 + m.x * vw, H / 2 + m.y * vh); g.scale(m.z, m.z); g.translate(-W / 2, -H / 2);
      g.translate(dx - r.x * rw * s + rw * s / 2, dy - r.y * rh * s + rh * s / 2);
      g.scale(c.fh ? -s : s, c.fv ? -s : s); g.rotate(c.rot * Math.PI / 180); g.drawImage(img, -iw / 2, -ih / 2, iw, ih);
    };
    ctx.save();
    if (plain || !shaded(c)) put(ctx);
    else {
      const t = scratch('layer', vw, vh), g = t.getContext('2d'); g.save(); g.imageSmoothingQuality = 'high'; g.translate(-x0, -y0); put(g); g.restore();
      ctx.drawImage(process(t, vw, vh, c, local), x0, y0, vw, vh);
    }
    ctx.restore();
  }
  // Where place() puts the source picture in a W×H frame: its middle, its scale, and how it is turned.
  function mapping(W, H, c, local, iw, ih, fill) {
    const [rw, rh] = rotated(c) ? [ih, iw] : [iw, ih], r = c.crop, s = (fill ? Math.max : Math.min)(W / (r.w * rw), H / (r.h * rh)), dx = (W - r.w * rw * s) / 2, dy = (H - r.h * rh * s) / 2, m = motion(c, local);
    const vw = W - 2 * (dx < 1 ? 0 : Math.round(dx)), vh = H - 2 * (dy < 1 ? 0 : Math.round(dy)), a = c.rot * Math.PI / 180, k = s * m.z, cos = Math.cos(a), sin = Math.sin(a), fx = c.fh ? -1 : 1, fy = c.fv ? -1 : 1;
    const X = W / 2 + m.x * vw + m.z * (dx - r.x * rw * s + rw * s / 2 - W / 2), Y = H / 2 + m.y * vh + m.z * (dy - r.y * rh * s + rh * s / 2 - H / 2);
    return { k, mirror: fx * fy,
      vec: (x, y) => [fx * k * (x * cos - y * sin), fy * k * (x * sin + y * cos)], unvec: (x, y) => { x *= fx / k; y *= fy / k; return [x * cos + y * sin, y * cos - x * sin]; },
      to(u, v) { const [x, y] = this.vec((u - .5) * iw, (v - .5) * ih); return [X + x, Y + y]; }, from(x, y) { const [u, v] = this.unvec(x - X, y - Y); return [u / iw + .5, v / ih + .5]; } };
  }
  // The tracked thing at one moment of its source, or null where it was not seen. A frame's position holds until the next frame.
  function poseAt(path, t) {
    if (!path?.length) return null; if (path.length === 1) return path[0];
    let a = 0, b = path.length; while (a < b) { const m = a + b >> 1; if (path[m][0] <= t + 3e-4) a = m + 1; else b = m; }
    const p = path[a - 1], n = path[a]; if (!p) return n[0] - t < .05 ? n : null; if (!n) return t - p[0] < .1 ? p : null;
    const gap = n[0] - p[0]; if (gap < .12) return p; if (gap > 1) return t - p[0] < .1 ? p : null;
    const k = (t - p[0]) / gap; return p.map((v, i) => v + (n[i] - v) * k); // hidden for a moment: carry straight on
  }
  // What an overlay follows, as it stands in the frame now. layers are the main clips showing (see paintClip); st is the exact source time, if known.
  function target(W, H, f, layers) {
    for (const L of layers) {
      const c = L.c; if (!c) continue; let t = L.st ?? c.in + L.local * c.speed;
      if (c.src !== f.src) { if (c.rev?.src !== f.src) continue; t = c.rev.a + c.rev.len - t - .017; }
      const q = poseAt(paths.get(f.path), t); if (!q) continue;
      const m = mapping(W, H, c, L.local, L.iw, L.ih, c.fit === 'fill'), [x, y] = m.to(q[1], q[2]), size = f.grow ? q[3] : 1, r = f.turn ? q[4] : 0;
      return { x, y, unit: f.w * L.iw * size, m, r, ang: m.mirror * (c.rot * Math.PI / 180 + r) + (c.fv ? Math.PI : 0), q };
    }
    return null;
  }
  // Where an overlay sits right now: {x, y, size, ang}. null while the thing it follows is out of sight.
  function placed(W, H, o, iw, ih, layers) {
    const f = o.follow; if (!f) return o; const t = target(W, H, f, layers); if (!t) return null;
    const [cw, ch] = croppedSize(o, { w: iw, h: ih }), c = Math.cos(t.r), s = Math.sin(t.r), [x, y] = t.m.vec((f.dx * c - f.dy * s) * t.unit, (f.dx * s + f.dy * c) * t.unit);
    return { x: (t.x + x) / W, y: (t.y + y) / H, size: f.k * t.unit * t.m.k / cw / Math.min(W / cw, H / ch) * 100, ang: f.da + t.ang * 180 / Math.PI };
  }
  // Keeps an overlay at a chosen place relative to what it follows. Returns false if that can't be seen now.
  function attach(W, H, o, iw, ih, layers, p) {
    const f = o.follow, t = target(W, H, f, layers); if (!t) return false;
    const [cw, ch] = croppedSize(o, { w: iw, h: ih }), [x, y] = t.m.unvec(p.x * W - t.x, p.y * H - t.y), c = Math.cos(t.r), s = Math.sin(t.r);
    f.dx = (x * c + y * s) / t.unit; f.dy = (y * c - x * s) / t.unit; f.k = p.size / 100 * Math.min(W / cw, H / ch) * cw / (t.unit * t.m.k);
    f.da = ((p.ang - t.ang * 180 / Math.PI) % 360 + 540) % 360 - 180; return true;
  }
  const pads = {};
  function scratch(name, w, h) { const c = pads[name] ||= document.createElement('canvas'); c.width = Math.max(1, w); c.height = Math.max(1, h); return c; } // setting the size also clears it

  const COLOURS = { black: '#000', white: '#fff' };
  const fadeAt = (t, len, a, b) => clamp(Math.min(a > 0 ? t / a : 1, b > 0 ? (len - t) / b : 1), 0, 1);

  // One clip with its background, filling the whole frame. L: {c, local, img, iw, ih}
  function paintClip(ctx, W, H, S, { c, local, img, iw, ih }) {
    ctx.fillStyle = COLOURS[S.bg] || '#000'; ctx.fillRect(0, 0, W, H);
    if (!c || !img) return;
    if (S.bg === 'blur' && c.fit !== 'fill') {
      // Two small passes scaled back up give a soft blur cheaply.
      const k = W / H, a = scratch('bg', Math.round(96 * Math.sqrt(k)), Math.round(96 / Math.sqrt(k))), b = scratch('bg2', Math.round(a.width / 6), Math.round(a.height / 6)), g = a.getContext('2d');
      place(g, a.width, a.height, img, iw, ih, { ...c, move: 'none', fx: {} }, 0, true, true);
      b.getContext('2d').drawImage(a, 0, 0, b.width, b.height); g.imageSmoothingQuality = 'high'; g.drawImage(b, 0, 0, a.width, a.height);
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(a, -W * .05, -H * .05, W * 1.1, H * 1.1);
      ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.fillRect(0, 0, W, H);
    }
    place(ctx, W, H, img, iw, ih, c, local, c.fit === 'fill');
    const f = fadeAt(local, clipLen(c), c.vfi, c.vfo);
    if (f < 1) { ctx.fillStyle = `rgba(0,0,0,${1 - f})`; ctx.fillRect(0, 0, W, H); }
  }

  // Size of an overlay in a W×H frame.
  function overlayBox(W, H, o, src) {
    const [cw, ch] = croppedSize(o, src), s = o.size / 100 * Math.min(W / cw, H / ch), w = Math.max(2, Math.round(cw * s)), h = Math.max(2, Math.round(ch * s)), d = Math.min(w, h);
    return o.shape === 'circle' ? [d, d] : [w, h];
  }
  // The part of a source picture inside a hand-drawn outline, as a picture of its own: solid inside, clear outside.
  const cutouts = new WeakMap();
  function cutout(cut, iw, ih) {
    const key = cut.soft; let e = cutouts.get(cut); if (e?.key === key) return e.cv;
    const k = Math.min(1, 1400 / Math.max(iw, ih)), w = Math.max(2, Math.round(iw * k)), h = Math.max(2, Math.round(ih * k)), cv = document.createElement('canvas'), g = cv.getContext('2d'), P = cut.pts.map(p => [p[0] * w, p[1] * h]), n = P.length;
    cv.width = w; cv.height = h; const size = Math.sqrt(Math.abs(P.reduce((a, p, i) => { const q = P[(i + 1) % n]; return a + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2);
    const line = off => { g.beginPath(); P.forEach((p, i) => { const q = P[(i + 1) % n], x = (p[0] + q[0]) / 2 + off, y = (p[1] + q[1]) / 2; i ? g.quadraticCurveTo(p[0] + off, p[1], x, y) : g.moveTo(x, y); }); const p = P[0], q = P[1 % n]; g.quadraticCurveTo(p[0] + off, p[1], (p[0] + q[0]) / 2 + off, (p[1] + q[1]) / 2); g.closePath(); };
    if (cut.soft) { g.shadowColor = '#000'; g.shadowOffsetX = w * 3; g.shadowBlur = Math.max(.5, cut.soft / 100 * size * .22); line(-w * 3); } else line(0); // a shadow is the one soft edge every browser can draw
    g.fill(); cutouts.set(cut, { key, cv }); return cv;
  }
  // at: where it goes, from placed().
  function paintOverlay(ctx, W, H, { c, local, img, iw, ih }, at) {
    if (!img) return;
    const [w, h] = overlayBox(W, H, { ...c, size: at.size }, { w: iw, h: ih }), q = Math.min(1, 2 * Math.max(W, H) / Math.max(w, h)), pw = Math.max(2, Math.round(w * q)), ph = Math.max(2, Math.round(h * q)), cv = scratch('over', pw, ph), g = cv.getContext('2d'), m = Math.min(W, H);
    const shape = () => { g.beginPath(); if (c.shape === 'circle') g.arc(pw / 2, ph / 2, pw / 2, 0, 7); else if (c.shape === 'round') g.roundRect(0, 0, pw, ph, Math.min(pw, ph) * .1); else g.rect(0, 0, pw, ph); };
    g.save(); g.imageSmoothingQuality = 'high'; shape(); g.clip(); place(g, pw, ph, img, iw, ih, c, local, true);
    if (c.cut) { g.globalCompositeOperation = 'destination-in'; place(g, pw, ph, cutout(c.cut, iw, ih), iw, ih, c, local, true, true); g.globalCompositeOperation = 'source-over'; }
    const free = c.shape === 'free', line = c.border / 100 * m * (free ? .4 : .8) * q;
    if (line && !free) { shape(); g.strokeStyle = c.edge; g.lineWidth = line; g.stroke(); }
    g.restore();
    let out = cv, pad = 0;
    if (line && free) { // an outline that follows the sticker's own shape: copies of its silhouette, spread round a ring
      pad = Math.ceil(line) + 1; out = scratch('edge', pw + pad * 2, ph + pad * 2); const e = out.getContext('2d');
      for (const d of [1, .5]) for (let i = 0; i < 28; i++) e.drawImage(cv, pad + Math.cos(i / 28 * 2 * Math.PI) * line * d, pad + Math.sin(i / 28 * 2 * Math.PI) * line * d);
      e.globalCompositeOperation = 'source-in'; e.fillStyle = c.edge; e.fillRect(0, 0, out.width, out.height); e.globalCompositeOperation = 'source-over'; e.drawImage(cv, pad, pad);
    }
    ctx.save(); ctx.globalAlpha = c.opacity / 100 * fadeAt(local, clipLen(c), c.vfi, c.vfo); ctx.imageSmoothingQuality = 'high';
    if (c.shadow) { ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = m * .025; ctx.shadowOffsetY = m * .008; }
    if (at.ang || c.follow) { ctx.translate(at.x * W, at.y * H); ctx.rotate(at.ang * Math.PI / 180); ctx.drawImage(out, -w / 2 - pad / q, -h / 2 - pad / q, w + 2 * pad / q, h + 2 * pad / q); }
    else ctx.drawImage(out, Math.round(at.x * W - w / 2) - pad / q, Math.round(at.y * H - h / 2) - pad / q, w + 2 * pad / q, h + 2 * pad / q);
    ctx.restore();
  }

  const TRANSITIONS = [['none', 'Straight cut'], ['fade', 'Crossfade'], ['black', 'Dip to black'], ['white', 'Flash white'], ['push', 'Push'], ['wipe', 'Wipe'], ['circle', 'Circle'], ['zoom', 'Zoom through']];
  // Mixes frame b over a. p runs 0 to 1.
  function blend(ctx, W, H, type, p, a, b) {
    const e = p * p * (3 - 2 * p), full = (im, al = 1) => { ctx.globalAlpha = al; ctx.drawImage(im, 0, 0, W, H); ctx.globalAlpha = 1; };
    ctx.save();
    if (type === 'black' || type === 'white') { full(p < .5 ? a : b); ctx.fillStyle = type === 'black' ? '#000' : '#fff'; ctx.globalAlpha = 1 - Math.abs(2 * p - 1); ctx.fillRect(0, 0, W, H); }
    else if (type === 'push') { const x = Math.round(e * W); ctx.drawImage(a, -x, 0, W, H); ctx.drawImage(b, W - x, 0, W, H); }
    else if (type === 'wipe') { full(a); ctx.beginPath(); ctx.rect(0, 0, e * W, H); ctx.clip(); full(b); }
    else if (type === 'circle') { full(a); ctx.beginPath(); ctx.arc(W / 2, H / 2, e * Math.hypot(W, H) / 2, 0, 7); ctx.clip(); full(b); }
    else if (type === 'zoom') { const z = (im, k, al) => { ctx.globalAlpha = al; ctx.drawImage(im, W / 2 * (1 - k), H / 2 * (1 - k), W * k, H * k); }; z(a, 1 + e * 1.6, 1); z(b, .55 + .45 * e, clamp((p - .3) / .5, 0, 1)); }
    else { full(a); full(b, p); }
    ctx.restore();
  }

  // Draws the finished frame at time t. layers holds one clip, or two while a transition runs (see paintClip).
  // tops are the overlays showing at that time, lowest first.
  function drawFrame(ctx, W, H, S, t, layers, mix, tops = []) {
    if (layers.length > 1 && mix) {
      const two = layers.map((L, k) => { const cv = scratch('mix' + k, W, H); paintClip(cv.getContext('2d'), W, H, S, L); return cv; });
      blend(ctx, W, H, mix.type, clamp(mix.p, 0, 1), two[0], two[1]);
    } else paintClip(ctx, W, H, S, layers[0] || {});
    for (const L of tops) { const at = placed(W, H, L.c, L.iw, L.ih, layers); if (at) paintOverlay(ctx, W, H, L, at); }
    for (const x of S.texts) if (t >= x.start && t < x.end) drawText(ctx, W, H, x, t);
  }

  const fontOf = (x, px) => `${x.font === 'Barlow' ? 700 : 400} ${px}px "${x.font}", sans-serif`;
  // Lays a caption out and returns its box as fractions of the frame, for dragging.
  function layoutText(ctx, W, H, x) {
    const px = Math.max(4, x.size / 100 * Math.min(W, H));
    ctx.font = fontOf(x, px);
    const lines = [];
    for (const para of String(x.text).split('\n')) {
      let line = '';
      for (const word of para.split(' ')) {
        const next = line ? line + ' ' + word : word;
        if (line && ctx.measureText(next).width > W * .92) { lines.push(line); line = word; } else line = next;
      }
      lines.push(line);
    }
    const lh = px * 1.18, w = Math.max(px * .5, ...lines.map(l => ctx.measureText(l).width)), pad = px * .32;
    return { px, lines, lh, pad, w: w + pad * 2, h: lines.length * lh + pad * 1.2 };
  }
  const ANIMS = [['none', 'None'], ['fade', 'Fade'], ['rise', 'Rise'], ['pop', 'Pop'], ['type', 'Typewriter']];
  function drawText(ctx, W, H, x, t) {
    const L = layoutText(ctx, W, H, x), cx = x.x * W, cy = x.y * H, age = t - x.start, left = x.end - t;
    ctx.save();
    if (x.anim !== 'none') {
      const e = 1 - (1 - clamp(age / .45, 0, 1)) ** 3, out = clamp(left / .3, 0, 1);
      ctx.globalAlpha = x.anim === 'type' ? out : x.anim === 'fade' ? Math.min(clamp(age / .4, 0, 1), out) : Math.min(e, out);
      if (x.anim === 'rise') ctx.translate(0, (1 - e) * L.px * .9);
      if (x.anim === 'pop') { const q = clamp(age / .4, 0, 1), z = q < 1 ? 1 + 2.2 * (q - 1) ** 3 + 1.2 * (q - 1) ** 2 : 1; ctx.translate(cx, cy); ctx.scale(Math.max(.01, z), Math.max(.01, z)); ctx.translate(-cx, -cy); }
    }
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    const dark = parseInt(x.color.slice(1, 3), 16) * .3 + parseInt(x.color.slice(3, 5), 16) * .59 + parseInt(x.color.slice(5, 7), 16) * .11 < 128, contrast = dark ? '#ffffff' : '#111111';
    if (x.style === 'box') { ctx.fillStyle = contrast; ctx.fillRect(cx - L.w / 2, cy - L.h / 2, L.w, L.h); }
    let budget = x.anim === 'type' ? Math.floor(age * 18) + 1 : Infinity;
    L.lines.forEach((full, i) => {
      const y = cy + (i - (L.lines.length - 1) / 2) * L.lh, lx = cx - ctx.measureText(full).width / 2, l = budget >= full.length ? full : [...full].slice(0, Math.max(0, budget)).join(''); budget -= full.length;
      if (x.style === 'outline') { ctx.strokeStyle = contrast; ctx.lineWidth = L.px * .16; ctx.strokeText(l, lx, y); }
      if (x.style === 'shadow') { ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = L.px * .22; ctx.shadowOffsetY = L.px * .05; }
      ctx.fillStyle = x.color; ctx.fillText(l, lx, y);
    });
    ctx.restore();
  }
  const loadFonts = S => Promise.all(S.texts.map(x => document.fonts.load(fontOf(x, 40), x.text || 'a').catch(() => {})));

  // ---------- reading files ----------

  const MB = () => window.Mediabunny;
  // Opens a file and reports what is in it. Throws an Error with a readable message.
  async function probe(file) {
    const M = MB();
    if (file.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|avif|heic)$/i.test(file.name)) {
      let img; try { img = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { throw new Error('This browser can’t open this kind of picture. Save it as JPEG or PNG and try again.'); }
      const k = Math.min(1, 4096 / Math.max(img.width, img.height));
      if (k < 1) { const s = await createImageBitmap(img, { resizeWidth: Math.round(img.width * k), resizeHeight: Math.round(img.height * k), resizeQuality: 'high' }); img.close(); img = s; }
      const th = document.createElement('canvas'); th.height = 96; th.width = Math.max(1, Math.round(96 * img.width / img.height)); const tg = th.getContext('2d', { willReadFrequently: true }); tg.drawImage(img, 0, 0, th.width, 96);
      const d = tg.getImageData(0, 0, th.width, 96).data; let clear = 0; for (let i = 3; i < d.length; i += 4) if (d[i] < 128) clear++; // see-through, so it is a sticker rather than a photo
      return { file, name: file.name, kind: 'image', img, v: null, a: null, url: '', w: img.width, h: img.height, fps: 0, dur: 3600, first: 0, thumbs: [th], peaks: null, clear: clear > 20 };
    }
    const input = new M.Input({ formats: M.ALL_FORMATS, source: new M.BlobSource(file) });
    if (!await input.canRead().catch(() => false)) throw new Error('This file type can’t be read. Try MP4, MOV, WebM, MKV, MP3, WAV or M4A.');
    const v = await input.getPrimaryVideoTrack(), a = await input.getPrimaryAudioTrack();
    if (!v && !a) throw new Error('There is no video or sound in this file.');
    const src = { file, name: file.name, input, v, a, kind: v ? 'video' : 'audio', url: URL.createObjectURL(file), w: 0, h: 0, fps: 30, thumbs: [], peaks: null };
    if (v) {
      if (!await v.canDecode()) { URL.revokeObjectURL(src.url); throw new Error(`This browser can’t decode ${(await v.getCodec() || 'this kind of').toUpperCase()} video. Chrome, Edge or Safari on a recent computer may manage it.`); }
      src.w = await v.getDisplayWidth(); src.h = await v.getDisplayHeight();
      src.first = Math.max(0, await v.getFirstTimestamp());
      const stats = await v.computePacketStats(120).catch(() => null);
      if (stats && isFinite(stats.averagePacketRate)) src.fps = stats.averagePacketRate;
      src.dur = await v.computeDuration();
    } else src.dur = await a.computeDuration();
    if (!(src.dur > 0)) throw new Error('This file has no length, so it may be damaged.');
    if (a) src.aok = await a.canDecode();
    return src;
  }

  // Filmstrip pictures, spread over the whole file, filled in coarse to fine.
  async function makeThumbs(src, done, alive) {
    const M = MB(), h = 96, n = clamp(Math.ceil(src.dur), 6, 120);
    const sink = new M.CanvasSink(src.v, { height: h });
    const order = [...Array(n).keys()];
    src.thumbs = new Array(n).fill(null);
    for (const step of [Math.ceil(n / 8), 1]) for (const i of order) {
      if (src.thumbs[i] || i % step) continue;
      if (!alive()) return;
      const wc = await sink.getCanvas(Math.max(src.first, (i + .5) / n * src.dur));
      if (wc) { src.thumbs[i] = wc.canvas; done(); }
    }
  }
  const PEAKS = 40; // per second
  async function makePeaks(src, done, alive) {
    const p = new Float32Array(Math.ceil(src.dur * PEAKS) + 1); src.peaks = p;
    let last = 0;
    for await (const { buffer, timestamp } of audioBuffers(src, 0)) {
      if (!alive()) return;
      const d = buffer.getChannelData(0), hop = buffer.sampleRate / PEAKS;
      for (let i = 0; i < d.length; i += 4) {
        const k = Math.floor((timestamp + i / buffer.sampleRate) * PEAKS);
        const v = Math.abs(d[i]); if (k >= 0 && k < p.length && v > p[k]) p[k] = v;
      }
      if (performance.now() - last > 300) { last = performance.now(); done(); await breathe(); }
    }
    done();
  }

  // Decoded sound from a given second on. Falls back to the browser's own file decoder.
  async function* audioBuffers(src, from) {
    if (!src.a) return;
    if (src.aok) { yield* new (MB().AudioBufferSink)(src.a).buffers(Math.max(0, from)); return; }
    src.whole ||= new OfflineAudioContext(2, 1, SR).decodeAudioData(await src.file.arrayBuffer());
    yield { buffer: await src.whole, timestamp: 0 };
  }

  // ---------- sound ----------

  // Grows at one end and is trimmed at the other; positions are absolute sample numbers.
  class Window {
    constructor() { this.c = [new Float32Array(1 << 16), new Float32Array(1 << 16)]; this.base = 0; this.n = 0; }
    get end() { return this.base + this.n; }
    room(k) {
      if (this.n + k <= this.c[0].length) return;
      const size = Math.max(this.c[0].length * 2, this.n + k);
      this.c = this.c.map(o => { const a = new Float32Array(size); a.set(o.subarray(0, this.n)); return a; });
    }
    push(L, R) { this.room(L.length); this.c[0].set(L, this.n); this.c[1].set(R, this.n); this.n += L.length; }
    silence(k) { this.room(k); this.c[0].fill(0, this.n, this.n + k); this.c[1].fill(0, this.n, this.n + k); this.n += k; }
    drop(to) {
      const k = Math.min(this.n, to - this.base);
      if (k < 1 << 15) return;
      for (const a of this.c) a.copyWithin(0, k, this.n);
      this.base += k; this.n -= k;
    }
  }

  function stereo(b) {
    const ch = i => b.getChannelData(i), n = b.numberOfChannels;
    if (n === 1) return [ch(0), ch(0)];
    if (n < 6) return [ch(0), ch(1)];
    const [l, r, c, , sl, sr] = [0, 1, 2, 3, 4, 5].map(ch), L = new Float32Array(l.length), R = new Float32Array(l.length);
    for (let i = 0; i < L.length; i++) { L[i] = .5 * l[i] + .35 * c[i] + .35 * sl[i]; R[i] = .5 * r[i] + .35 * c[i] + .35 * sr[i]; }
    return [L, R];
  }

  // Reads a source in order at 48 kHz stereo, optionally at "tape" speed (pitch follows speed).
  class Reader {
    constructor(src, from, tape = 1) { this.it = audioBuffers(src, from); this.from = from; this.tape = tape; this.win = new Window(); this.rate = 0; this.pos = 0; this.over = false; }
    async more() {
      const { value, done } = await this.it.next();
      if (done) { this.over = true; return; }
      const { buffer, timestamp } = value;
      if (!this.rate) { this.rate = buffer.sampleRate; this.pos = this.from * this.rate; this.win.base = Math.floor(this.pos) - 2; }
      const [L, R] = stereo(buffer), at = Math.round(timestamp * this.rate), gap = at - this.win.end, slack = this.rate * .004;
      if (gap > slack) this.win.silence(gap);
      const skip = gap < -slack ? -gap : (this.win.n ? 0 : Math.max(0, -gap));
      if (skip < L.length) this.win.push(L.subarray(skip), R.subarray(skip));
    }
    async read(n) {
      const out = [new Float32Array(n), new Float32Array(n)];
      if (!this.rate && !this.over) await this.more();
      if (!this.rate) return out;
      const step = this.rate / SR * this.tape;
      while (!this.over && this.win.end < this.pos + n * step + 3) await this.more();
      const w = this.win;
      for (let c = 0; c < 2; c++) {
        const d = w.c[c];
        for (let i = 0; i < n; i++) {
          const p = this.pos + i * step - w.base, k = Math.floor(p), f = p - k;
          if (k < 0 || k >= w.n) continue;
          if (!f) { out[c][i] = d[k]; continue; }
          const a = k ? d[k - 1] : d[k], b = d[k], e = k + 1 < w.n ? d[k + 1] : 0, g = k + 2 < w.n ? d[k + 2] : 0;
          out[c][i] = b + .5 * f * (e - a + f * (2 * a - 5 * b + 4 * e - g + f * (3 * (b - e) + g - a)));
        }
      }
      this.pos += n * step; w.drop(Math.floor(this.pos) - 4);
      return out;
    }
    stop() { this.it.return?.(); }
  }

  // Changes speed and keeps pitch (WSOLA): overlaps short slices, each nudged
  // to where its waveform best continues the one before.
  class Stretch {
    constructor(src, from, speed) {
      this.r = new Reader(src, from); this.speed = speed; this.win = new Window(); this.out = new Window(); this.pos = 0;
      this.H = 1200; this.SEEK = 560; this.k = 0; this.prev = null;
      this.fade = Float32Array.from({ length: this.H }, (_, i) => .5 - .5 * Math.cos(Math.PI * (i + .5) / this.H));
    }
    async slice() {
      const { H, SEEK, win } = this, want = Math.round(this.k * H * this.speed);
      const need = Math.max(want + SEEK, (this.prev ?? 0) + H) + H * 2;
      while (win.end < need) win.push(...await this.r.read(8192));
      let at = want;
      const [L, R] = win.c, b = win.base;
      if (this.prev !== null) {
        const ref = this.prev + H - b; // the natural continuation of the last slice
        const score = (p, hop) => { let x = 0, e = 1e-6; for (let i = 0; i < H; i += hop) { const v = L[p + i] + R[p + i]; x += v * (L[ref + i] + R[ref + i]); e += v * v; } return x / Math.sqrt(e); };
        const lo = Math.max(0, want - SEEK - b), hi = want + SEEK - b;
        let best = -Infinity, bp = want - b;
        for (let p = lo; p <= hi; p += 6) { const s = score(p, 6); if (s > best) { best = s; bp = p; } }
        best = -Infinity; const c = bp;
        for (let p = Math.max(0, c - 6); p <= c + 6; p++) { const s = score(p, 2); if (s > best) { best = s; bp = p; } }
        at = bp + b;
        const oL = new Float32Array(H), oR = new Float32Array(H);
        for (let i = 0; i < H; i++) { const f = this.fade[i], g = 1 - f; oL[i] = L[bp + i] * f + L[ref + i] * g; oR[i] = R[bp + i] * f + R[ref + i] * g; }
        this.out.push(oL, oR);
      } else this.out.push(L.slice(0, H), R.slice(0, H));
      this.prev = at; this.k++;
      win.drop(Math.min(at, Math.round(this.k * H * this.speed) - SEEK) - 8);
    }
    async read(n) {
      while (this.out.end < this.pos + n) await this.slice();
      const o = this.pos - this.out.base, r = this.out.c.map(a => a.slice(o, o + n));
      this.pos += n; this.out.drop(this.pos);
      return r;
    }
    stop() { this.r.stop(); }
  }

  const stream = (src, from, speed = 1, pitch = true) => speed === 1 || !pitch ? new Reader(src, from, speed) : new Stretch(src, from, speed);

  // Sound swaps over during a transition at even loudness.
  const cross = (t, len, a, b) => a || b ? Math.sin(Math.PI / 2 * fadeAt(t, len, a, b)) : 1;
  const soundGain = (S, i, local) => { const c = S.clips[i], len = clipLen(c); return c.mute ? 0 : c.vol * fadeAt(local, len, c.fi, c.fo) * cross(local, len, trLen(S, i), trLen(S, i + 1)); };

  // Mixes the whole project in order, one block at a time.
  class Mixer {
    constructor(S, sources) {
      const at = starts(S); this.at = 0; this.end = Math.round(total(S) * SR);
      const voice = (x, start, len, speed, pitch, xi = 0, xo = 0) => ({ x, xi, xo, src: sources.get(x.src), a: Math.round(start * SR), b: Math.min(this.end, Math.round((start + len) * SR)), speed, pitch });
      this.voices = [
        ...S.clips.map((c, i) => voice(c, at[i], clipLen(c), c.speed, c.pitch, trLen(S, i), trLen(S, i + 1))),
        ...S.overlays.map(o => voice(o, o.start, clipLen(o), o.speed, o.pitch)),
        ...S.audio.map(x => voice(x, x.start, x.out - x.in, 1, true)),
      ].filter(v => v.src?.a && !v.x.mute && v.x.vol > 0);
    }
    get silent() { return !this.voices.length; }
    async next(n) {
      n = Math.min(n, this.end - this.at);
      if (n <= 0) return null;
      const buf = new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate: SR });
      const out = [buf.getChannelData(0), buf.getChannelData(1)], from = this.at;
      for (const v of this.voices) {
        const a = Math.max(from, v.a), b = Math.min(from + n, v.b);
        if (a < b) {
          v.stream ||= stream(v.src, v.x.in, v.speed, v.pitch);
          const d = await v.stream.read(b - a), len = (v.b - v.a) / SR, { vol, fi, fo } = v.x, plain = !fi && !fo && !v.xi && !v.xo;
          for (let i = 0; i < b - a; i++) {
            const g = plain ? vol : vol * fadeAt((a + i - v.a) / SR, len, fi, fo) * cross((a + i - v.a) / SR, len, v.xi, v.xo);
            out[0][a - from + i] += d[0][i] * g; out[1][a - from + i] += d[1][i] * g;
          }
        }
        if (from + n >= v.b && v.stream) { v.stream.stop(); v.stream = null; }
      }
      // Loud mixes are rounded off above 0.9 rather than chopped flat.
      for (const ch of out) for (let i = 0; i < n; i++) { const s = Math.abs(ch[i]); if (s > .9) ch[i] = Math.sign(ch[i]) * (.9 + .1 * Math.tanh((s - .9) / .1)); }
      this.at += n;
      return buf;
    }
    stop() { for (const v of this.voices) v.stream?.stop(); }
  }

  // ---------- export ----------

  // Lets the page repaint. Message channels keep running in background tabs; timers are throttled.
  const breathe = () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });
  const script = url => new Promise((ok, no) => { const s = document.createElement('script'); s.src = url; s.onload = ok; s.onerror = () => no(new Error('Could not load ' + url)); document.head.append(s); });

  const even = v => Math.max(2, Math.round(v / 2) * 2);
  function outputSize(S, sources, short) {
    const [w, h] = frameSize(S, sources), k = short ? short / Math.min(w, h) : 1;
    const cap = Math.min(1, 4096 / Math.max(w * k, h * k));
    return [even(w * k * cap), even(h * k * cap)];
  }
  const videoBitrate = (W, H, fps, q) => Math.round(Math.max(3e5, { small: .05, standard: .1, high: .19 }[q] * Math.pow(W * H, .94) * 2 * Math.pow(fps, .8)));

  let aacAsked = false;
  // Which codecs this browser can write for a format. null entries mean "not possible".
  async function codecs(format, W, H, fps, bitrate) {
    const M = MB(), o = { width: W, height: H, bitrate, frameRate: fps };
    const video = await M.getFirstEncodableVideoCodec(format === 'mp4' ? ['avc', 'hevc', 'av1', 'vp9'] : ['vp9', 'vp8', 'av1'], o);
    const ao = { numberOfChannels: 2, sampleRate: SR, bitrate: 192000 };
    if (format === 'mp4' && !aacAsked && !await M.canEncodeAudio('aac', ao)) {
      aacAsked = true;
      // The empty module throws where the page may not run WebAssembly; Opus sound is used then.
      try { new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])); await script('aac-encoder.js'); window.MediabunnyAacEncoder.registerAacEncoder(); } catch (e) { console.warn(e); }
    }
    const audio = await M.getFirstEncodableAudioCodec(format === 'mp4' ? ['aac', 'opus'] : ['opus', 'vorbis'], ao);
    return { video, audio };
  }

  // opts: {format, W, H, fps, bitrate}. Resolves to a Blob. Aborts through signal.
  async function render(S, sources, opts, { progress = () => {}, signal } = {}) {
    const M = MB(), { format, W, H, fps, bitrate } = opts, dur = total(S);
    const pick = await codecs(format, W, H, fps, bitrate);
    if (!pick.video) throw new Error(`This browser can’t write ${format === 'mp4' ? 'MP4' : 'WebM'} at ${W} × ${H}. Try a smaller size or the other format.`);
    await loadFonts(S);
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d', { alpha: false }); ctx.imageSmoothingQuality = 'high';
    const target = new M.BufferTarget();
    const output = new M.Output({ format: format === 'mp4' ? new M.Mp4OutputFormat({ fastStart: 'in-memory' }) : new M.WebMOutputFormat(), target });
    const vs = new M.CanvasSource(cv, { codec: pick.video, bitrate, keyFrameInterval: 2 });
    output.addVideoTrack(vs, { frameRate: fps });
    const mixer = new Mixer(S, sources);
    let as = null;
    if (!mixer.silent) {
      if (!pick.audio) throw new Error('This browser can’t write sound. Mute every clip to export a silent video, or use a newer browser.');
      as = new M.AudioBufferSource({ codec: pick.audio, bitrate: 192000 });
      output.addAudioTrack(as);
    }
    const stop = () => { if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError'); };
    try {
      await output.start();
      const frames = Math.max(1, Math.round(dur * fps)), at = starts(S);
      const from = at.map(t => Math.ceil(t * fps - 1e-6)), to = S.clips.map((c, i) => i === S.clips.length - 1 ? frames : Math.min(frames, Math.ceil((at[i] + clipLen(c)) * fps - 1e-6)));
      // Hands out one decoded picture per output frame for c, which starts at second t0, from frame n up to frame stopAt.
      // zoom is output pixels per source pixel: nothing is decoded larger than needed.
      const feed = (c, t0, n, stopAt, zoom) => {
        const src = sources.get(c.src);
        if (isImage(src)) return (async function* () { for (;;) yield src.img; })();
        const need = zoom * (1 + (c.move === 'none' ? 0 : c.moveAmt / 100));
        const sink = new M.CanvasSink(src.v, { poolSize: 2, ...(need < 1 ? { width: Math.max(2, Math.ceil(src.w * need)) } : {}) });
        const times = (function* () { for (let k = n; k < stopAt; k++) yield clamp(c.in + Math.max(0, k / fps - t0) * c.speed + 1e-4, src.first, Math.max(src.first, c.out - 1e-3)); })();
        return (async function* () { let img = null; for await (const wc of sink.canvasesAtTimestamps(times)) { if (wc) img = wc.canvas; yield img; } })();
      };
      const over = S.overlays.map(c => ({ c, from: Math.ceil(c.start * fps - 1e-6), to: Math.min(frames, Math.ceil((c.start + clipLen(c)) * fps - 1e-6)) }));
      const feeds = []; let lastYield = performance.now(), i = 0;
      for (let n = 0; n < frames; n++) {
        stop();
        while (i < S.clips.length - 1 && n >= to[i]) { feeds[i]?.return(); i++; }
        const t = n / fps, layers = [];
        for (const k of i + 1 < S.clips.length && n >= from[i + 1] ? [i, i + 1] : [i]) {
          const c = S.clips[k], [cw, ch] = croppedSize(c, sources.get(c.src));
          feeds[k] ||= feed(c, at[k], n, to[k], (c.fit === 'fill' ? Math.max : Math.min)(W / cw, H / ch)); const img = (await feeds[k].next()).value;
          layers.push({ c, local: Math.max(0, t - at[k]), img, iw: img?.width, ih: img?.height });
        }
        const tops = [];
        for (const o of over) if (n >= o.from && n < o.to) {
          const src = sources.get(o.c.src), [cw, ch] = croppedSize(o.c, src);
          o.feed ||= feed(o.c, o.c.start, n, o.to, o.c.follow ? 1 : o.c.size / 100 * Math.min(W / cw, H / ch)); const img = (await o.feed.next()).value;
          tops.push({ c: o.c, local: Math.max(0, t - o.c.start), img, iw: img?.width, ih: img?.height });
        } else if (o.feed) { o.feed.return(); o.feed = null; }
        drawFrame(ctx, W, H, S, t, layers, layers[1] && { type: layers[1].c.tr.type, p: (t - at[i + 1]) / trLen(S, i + 1) }, tops);
        // Keep the sound a little ahead of the picture.
        while (as && mixer.at / SR < t + .5) { const b = await mixer.next(SR / 2); if (!b) break; await as.add(b); }
        await vs.add(t, 1 / fps);
        if (performance.now() - lastYield > 60) { progress(n / frames, cv); await breathe(); lastYield = performance.now(); }
      }
      if (as) for (let b; (b = await mixer.next(SR / 2));) { stop(); await as.add(b); }
      stop();
      await output.finalize();
      progress(1, cv);
      return new Blob([target.buffer], { type: format === 'mp4' ? 'video/mp4' : 'video/webm' });
    } catch (e) {
      if (output.state !== 'finalized' && output.state !== 'canceled') await output.cancel().catch(() => {});
      throw e;
    } finally { mixer.stop(); }
  }

  // Makes a backwards copy of part of a video as a new file, so it plays and trims like any other clip.
  async function reverse(src, a, b, { progress = () => {}, signal } = {}) {
    const M = MB(), W = even(src.w), H = even(src.h), fps = clamp(Math.round(src.fps), 10, 60), frames = Math.max(1, Math.floor((b - a) * fps)), bitrate = Math.round(videoBitrate(W, H, fps, 'high') * 1.4);
    let format = 'mp4', pick = await codecs(format, W, H, fps, bitrate);
    if (!pick.video || (src.a && !pick.audio)) pick = await codecs(format = 'webm', W, H, fps, bitrate);
    if (!pick.video) throw new Error('This browser can’t write video at this size, which reversing needs.');
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const ctx = cv.getContext('2d', { alpha: false });
    const output = new M.Output({ format: format === 'mp4' ? new M.Mp4OutputFormat({ fastStart: 'in-memory' }) : new M.WebMOutputFormat(), target: new M.BufferTarget() });
    const vs = new M.CanvasSource(cv, { codec: pick.video, bitrate, keyFrameInterval: .5 }); output.addVideoTrack(vs, { frameRate: fps });
    let as = null; if (src.a && pick.audio) { as = new M.AudioBufferSource({ codec: pick.audio, bitrate: 192000 }); output.addAudioTrack(as); }
    const size = clamp(Math.floor(5e8 / (src.w * src.h * 4)), 4, 60), sink = new M.CanvasSink(src.v, { poolSize: size + 1 }), stop = () => { if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError'); };
    let heard = 0; const samples = Math.round(frames / fps * SR);
    try {
      await output.start();
      for (let n = 0; n < frames; n += size) { // decode a short run forwards, then write it backwards
        const k = Math.min(size, frames - n), times = [...Array(k).keys()].map(i => clamp(b - (n + k - i - .5) / fps, src.first, b)), run = [];
        for await (const wc of sink.canvasesAtTimestamps(times)) { stop(); run.push(wc?.canvas || run.at(-1)); }
        for (let i = 0; i < k; i++) {
          stop(); const im = run[k - 1 - i]; if (im) ctx.drawImage(im, 0, 0, W, H);
          while (as && heard < samples && heard / SR < (n + i) / fps + .5) {
            const m = Math.min(SR, samples - heard), rd = new Reader(src, Math.max(0, b - (heard + m) / SR)), d = await rd.read(m); rd.stop();
            const buf = new AudioBuffer({ length: m, numberOfChannels: 2, sampleRate: SR }); d.forEach((ch, c) => buf.copyToChannel(ch.reverse(), c)); await as.add(buf); heard += m;
          }
          await vs.add((n + i) / fps, 1 / fps);
        }
        progress((n + k) / frames, cv); await breathe();
      }
      await output.finalize();
      return new File([output.target.buffer], src.name.replace(/(\.\w+)?$/, ' reversed.' + format), { type: 'video/' + format });
    } catch (e) { if (output.state !== 'finalized' && output.state !== 'canceled') await output.cancel().catch(() => {}); throw e; }
  }

  // Follows what is in a box through part of a video, both ways from second at.
  // box: {x, y, w, h} as fractions of the source picture, x and y being its middle, plus s and r if it has already changed size or tilt.
  // Resolves to {path, end, start}; end and start are the seconds at which it was lost, or null.
  async function track(src, box, at, a, b, { progress = () => {}, signal } = {}) {
    const M = MB(), want = 64 / Math.sqrt(box.w * box.h * src.h / src.w) / (box.s || 1), W = Math.round(Math.min(src.w, clamp(want, 320, 960))), H = Math.max(2, Math.round(W * src.h / src.w));
    const sink = new M.CanvasSink(src.v, { width: W, height: H, fit: 'fill', poolSize: 1 }), read = document.createElement('canvas'), g = read.getContext('2d', { willReadFrequently: true }); read.width = W; read.height = H;
    const pixels = cv => { g.drawImage(cv, 0, 0); return g.getImageData(0, 0, W, H); }, stop = () => { if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError'); };
    const begin = px => Tracker.start(px.data, W, H, { x: box.x * W, y: box.y * H, w: box.w * W, h: box.h * H, s: box.s, r: box.r, fps: src.fps }), point = (t, p) => [t, p.x / W, p.y / H, p.s, p.r], first = { x: box.x * W, y: box.y * H, s: box.s || 1, r: box.r || 0 };
    const span = Math.max(.01, b - a); let done = 0, shown = performance.now(), end = null, start = null, px0 = null, t0 = at;
    const tell = async (px, p) => {
      if (performance.now() - shown < 60) return; shown = performance.now(); g.putImageData(px, 0, 0);
      if (p) { g.save(); g.translate(p.x, p.y); g.rotate(p.r); g.strokeStyle = '#ff3b1f'; g.lineWidth = 2.5; const w = box.w * W * p.s, h = box.h * H * p.s; g.strokeRect(-w / 2, -h / 2, w, h); g.restore(); }
      progress(clamp(done / span, 0, 1), read); await breathe(); stop();
    };
    const fwd = [], back = []; let next = null;
    for await (const { canvas, timestamp: t } of sink.canvases(Math.max(src.first, at), Math.max(at + 1e-3, b))) {
      stop(); const px = pixels(canvas);
      if (!next) { next = begin(px); px0 = px; t0 = t; fwd.push(point(t, first)); if (!next) throw new Error('The box is mostly outside the picture. Move it back over what you want to follow.'); continue; }
      const p = next(px.data); done = t - at; if (p?.stop) { end = fwd.at(-1)[0] + 1 / src.fps; break; } if (p) fwd.push(point(t, p)); await tell(px, p);
    }
    if (!px0) throw new Error('There is no picture at this moment to follow.');
    done = b - at; next = begin(px0);
    const run = clamp(Math.floor(1.2e8 / (W * H * 4)), 8, 60) / Math.max(1, src.fps); // video only decodes forwards, so going back takes it in short runs
    for (let z = t0; z > a + 1e-3 && start === null; z -= run) {
      const list = []; for await (const { canvas, timestamp: t } of sink.canvases(Math.max(src.first, a, z - run), z - 1e-4)) { stop(); if (t < z - 1e-4) list.push([t, pixels(canvas)]); }
      for (const [t, px] of list.reverse()) { if (t >= (back.at(-1)?.[0] ?? t0) - 1e-4) continue; const p = next(px.data); done = b - t; if (p?.stop) { start = back.at(-1)?.[0] ?? t0; break; } if (p) back.push(point(t, p)); await tell(px, p); }
    }
    return { path: Tracker.smooth([...back.reverse(), ...fwd]), end, start, t0 };
  }

  return { CLIP, OVERLAY, paths, mapping, poseAt, placed, attach, track, overlayBox, EFFECTS, LOOKS, MOVES, TRANSITIONS, ANIMS, tidy, trLen, isImage, process, shaded, maxSide, cutout, drawText, soundGain, reverse, breathe, SR, PEAKS, clamp, clipLen, total, starts, rotated, croppedSize, frameSize, outputSize, videoBitrate, drawFrame, layoutText, loadFonts, fadeAt, probe, makeThumbs, makePeaks, codecs, render, Mixer, stream };
})();
