// Runs beside the page: passes the microphone's sound on, each block stamped with the moment it arrived.
registerProcessor('take', class extends AudioWorkletProcessor {
  constructor() { super(); this.b = new Float32Array(2048); this.n = 0; this.t = 0; }
  process([input]) {
    const ch = input[0]; if (!ch) return true;
    if (!this.n) this.t = currentTime;
    for (let i = 0; i < ch.length; i++) { let v = 0; for (const c of input) v += c[i]; this.b[this.n++] = v / input.length; }
    if (this.n >= 2048) { this.port.postMessage({ t: this.t, d: this.b }); this.b = new Float32Array(2048); this.n = 0; }
    return true;
  }
});
