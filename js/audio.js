// Synthesised sound effects and gentle background music (no audio files needed).
export class Sound {
  constructor() {
    this.ctx = null;
    this.sfxOn = true;
    this.musicOn = false;
    this.timer = null;
  }

  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      this.ctx = new AC();
      this.out = this.ctx.createGain(); this.out.gain.value = 0.8; this.out.connect(this.ctx.destination);
      this.musicGain = this.ctx.createGain(); this.musicGain.gain.value = 0.1; this.musicGain.connect(this.out);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    if (this.musicOn && !this.timer) this.startMusic();
    return true;
  }

  tone(f, d, type = 'sine', v = 0.2, delay = 0, dest = null) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + delay;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = type; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(v, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(g); g.connect(dest || this.out);
    o.start(t); o.stop(t + d + 0.05);
  }

  noise(d, v, delay = 0) {
    const ctx = this.ctx;
    if (!this.nb) {
      this.nb = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.2), ctx.sampleRate);
      const ch = this.nb.getChannelData(0);
      for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
    }
    const src = ctx.createBufferSource(); src.buffer = this.nb;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 2400; f.Q.value = 1.2;
    const g = ctx.createGain();
    const t = ctx.currentTime + delay;
    g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.001, t + d);
    src.connect(f); f.connect(g); g.connect(this.out);
    src.start(t); src.stop(t + d + 0.02);
  }

  sfx(fn) { if (this.sfxOn && this.ensure()) fn(); }
  dice() { this.sfx(() => { for (let i = 0; i < 7; i++) this.noise(0.05, 0.3, i * 0.07 + Math.random() * 0.03); }); }
  coin() { this.sfx(() => { this.tone(988, 0.12, 'sine', 0.16); this.tone(1319, 0.22, 'sine', 0.13, 0.08); }); }
  build() { this.sfx(() => { this.tone(170, 0.15, 'triangle', 0.35); this.noise(0.04, 0.25); this.tone(135, 0.16, 'triangle', 0.3, 0.14); this.noise(0.04, 0.25, 0.14); }); }
  bad() { this.sfx(() => { this.tone(196, 0.35, 'sawtooth', 0.06); this.tone(147, 0.5, 'sawtooth', 0.06, 0.18); }); }
  click() { this.sfx(() => this.tone(700, 0.05, 'triangle', 0.1)); }
  turn() { this.sfx(() => { this.tone(660, 0.14, 'triangle', 0.15); this.tone(880, 0.2, 'triangle', 0.15, 0.12); }); }
  win() { this.sfx(() => [523, 659, 784, 1047, 1319].forEach((f, i) => this.tone(f, 0.45, 'triangle', 0.2, i * 0.15))); }

  setMusic(on) {
    this.musicOn = on;
    if (!on) { clearInterval(this.timer); this.timer = null; }
    else if (this.ctx) this.startMusic();
  }

  startMusic() {
    if (this.timer || !this.ctx) return;
    const scale = [262, 294, 330, 392, 440, 523, 587, 659];
    const bass = [131, 110, 87, 98];
    const beat = 0.45;
    let step = 0, last = 3;
    this.timer = setInterval(() => {
      if (!this.ctx || this.ctx.state !== 'running') return;
      if (step % 8 === 0) this.tone(bass[(step / 8) % 4], beat * 7.5, 'sine', 0.3, 0, this.musicGain);
      if (Math.random() < 0.65) {
        last = Math.max(0, Math.min(scale.length - 1, last + Math.floor(Math.random() * 5) - 2));
        this.tone(scale[last], beat * 1.8, 'triangle', 0.22, 0, this.musicGain);
      }
      step++;
    }, beat * 1000);
  }
}
