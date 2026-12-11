/**
 * Zero-asset procedural sound effects (Web Audio). Every sound is synthesised from oscillators and filtered
 * noise at play time, so there are no audio files. The context starts on the first click (browser autoplay rules).
 */
export type SfxName =
  | 'thudWood' | 'thudStone' | 'break' | 'chop' | 'pick' | 'bell' | 'clang' | 'hit' | 'hurt' | 'fanfare' | 'complete'
  | 'whoosh' | 'horn' | 'bash' | 'gateSlam' | 'goblin' | 'revive' | 'arrow';

export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private hums = new Map<number, { osc: OscillatorNode[]; gain: GainNode }>();
  muted = false;
  /** Listener position for distance falloff. */
  listener = { x: 0, y: 0, z: 0 };
  played = 0;

  unlock(): void {
    if (this.ctx) { void this.ctx.resume(); return; }
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    this.ctx = new Ctx();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.55;
    // Gentle compression keeps stacked sounds from clipping.
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    this.master.connect(comp).connect(this.ctx.destination);
    const len = this.ctx.sampleRate;
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }

  get ready(): boolean {
    return !!this.ctx && this.ctx.state === 'running';
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.master) this.master.gain.value = m ? 0 : 0.55;
  }

  private vol(pos?: { x: number; y: number; z: number }): number {
    if (!pos) return 1;
    const d = Math.hypot(pos.x - this.listener.x, pos.y - this.listener.y, pos.z - this.listener.z);
    return Math.max(0, 1 - d / 36) ** 1.5;
  }

  play(name: SfxName, pos?: { x: number; y: number; z: number }, gain = 1): void {
    this.played++;
    const ctx = this.ctx, out = this.master;
    if (!ctx || !out || this.muted) return;
    const v = this.vol(pos) * gain;
    if (v < 0.02) return;
    const t = ctx.currentTime;
    const g = ctx.createGain();
    g.connect(out);
    switch (name) {
      case 'thudWood': this.noiseHit(g, t, v * 0.9, 'lowpass', 900, 0.09); this.tone(g, t, 'sine', 180, 70, v * 0.7, 0.12); break;
      case 'thudStone': this.noiseHit(g, t, v * 0.8, 'lowpass', 1800, 0.07); this.tone(g, t, 'triangle', 140, 60, v * 0.6, 0.1); break;
      case 'break': this.noiseHit(g, t, v * 0.9, 'bandpass', 1400, 0.16); this.tone(g, t, 'square', 220, 90, v * 0.15, 0.08); break;
      case 'chop': this.noiseHit(g, t, v, 'highpass', 2200, 0.05); this.tone(g, t, 'triangle', 420, 160, v * 0.5, 0.07); break;
      case 'pick': this.tone(g, t, 'square', 1900, 1400, v * 0.12, 0.05); this.noiseHit(g, t, v * 0.5, 'highpass', 3500, 0.04); break;
      case 'bell': this.bell(g, t, v); break;
      case 'clang': this.metal(g, t, v * 0.5, 620); break;
      case 'bash': this.metal(g, t, v * 0.6, 260); this.noiseHit(g, t, v, 'lowpass', 700, 0.2); break;
      case 'hit': this.noiseHit(g, t, v * 0.7, 'bandpass', 900, 0.06); this.tone(g, t, 'sine', 260, 120, v * 0.4, 0.08); break;
      case 'hurt': this.tone(g, t, 'sawtooth', 200, 90, v * 0.25, 0.18); this.noiseHit(g, t, v * 0.5, 'lowpass', 600, 0.12); break;
      case 'goblin': this.tone(g, t, 'square', 700, 1100, v * 0.08, 0.09); this.tone(g, t + 0.08, 'square', 900, 500, v * 0.08, 0.12); break;
      case 'fanfare': [523, 659, 784, 1047].forEach((f, i) => this.tone(g, t + i * 0.09, 'triangle', f, f, v * 0.3, 0.32)); break;
      case 'complete': [392, 523, 659, 784, 1047].forEach((f, i) => this.tone(g, t + i * 0.07, 'sine', f, f, v * 0.3, 0.5)); break;
      case 'revive': [330, 440, 554, 660].forEach((f, i) => this.tone(g, t + i * 0.12, 'sine', f, f * 1.01, v * 0.3, 0.45)); break;
      case 'whoosh': this.noiseHit(g, t, v * 0.6, 'bandpass', 600, 0.3, 2400); break;
      case 'arrow': this.noiseHit(g, t, v * 0.4, 'bandpass', 3000, 0.12, 1200); break;
      case 'horn': this.horn(g, t, v); break;
      case 'gateSlam': this.noiseHit(g, t, v, 'lowpass', 400, 0.3); this.metal(g, t + 0.02, v * 0.3, 180); break;
    }
    setTimeout(() => g.disconnect(), 3000);
  }

  /** Continuous arcane hum while a Commander channels the build-beam. */
  hum(id: number, on: boolean, pos?: { x: number; y: number; z: number }): void {
    const ctx = this.ctx, out = this.master;
    const cur = this.hums.get(id);
    if (!on || !ctx || !out) {
      if (cur) {
        cur.gain.gain.setTargetAtTime(0, ctx?.currentTime ?? 0, 0.08);
        setTimeout(() => { cur.osc.forEach((o) => o.stop()); cur.gain.disconnect(); }, 400);
        this.hums.delete(id);
      }
      return;
    }
    const level = 0.07 * this.vol(pos);
    if (cur) { cur.gain.gain.setTargetAtTime(level, ctx.currentTime, 0.1); return; }
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.gain.setTargetAtTime(level, ctx.currentTime, 0.1);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 900;
    gain.connect(lp).connect(out);
    const osc = [110, 165.5, 221].map((f, i) => {
      const o = ctx.createOscillator();
      o.type = i === 0 ? 'sawtooth' : 'sine';
      o.frequency.value = f;
      const lfo = ctx.createOscillator(), lg = ctx.createGain();
      lfo.frequency.value = 3 + i; lg.gain.value = 3;
      lfo.connect(lg).connect(o.frequency);
      lfo.start();
      o.connect(gain);
      o.start();
      return o;
    });
    this.hums.set(id, { osc, gain });
  }

  private tone(out: AudioNode, t: number, type: OscillatorType, f0: number, f1: number, v: number, dur: number): void {
    const ctx = this.ctx!;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, v), t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private noiseHit(out: AudioNode, t: number, v: number, type: BiquadFilterType, freq: number, dur: number, sweepTo?: number): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.0002, v), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(out);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.05);
  }

  /** Inharmonic partials with long decays: a bronze bell. */
  private bell(out: AudioNode, t: number, v: number): void {
    const base = 392;
    [[1, 1, 3.2], [2.01, 0.6, 2.4], [2.76, 0.45, 2], [4.07, 0.3, 1.4], [5.43, 0.2, 1], [0.5, 0.5, 3.8]].forEach(([m, a, d]) => {
      this.tone(out, t, 'sine', base * m!, base * m! * 0.998, v * a! * 0.35, d!);
    });
    this.noiseHit(out, t, v * 0.25, 'highpass', 4000, 0.04);
  }

  private metal(out: AudioNode, t: number, v: number, base: number): void {
    [[1, 1, 0.35], [2.4, 0.6, 0.25], [3.9, 0.4, 0.18], [6.1, 0.25, 0.12]].forEach(([m, a, d]) => this.tone(out, t, 'triangle', base * m!, base * m!, v * a!, d!));
    this.noiseHit(out, t, v * 0.6, 'highpass', 2500, 0.05);
  }

  private horn(out: AudioNode, t: number, v: number): void {
    const ctx = this.ctx!;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(400, t);
    lp.frequency.linearRampToValueAtTime(1600, t + 0.3);
    lp.frequency.linearRampToValueAtTime(700, t + 1.2);
    lp.connect(out);
    for (const [f, d] of [[146.8, 0], [220, 0.35]] as const) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sawtooth';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + d);
      g.gain.exponentialRampToValueAtTime(v * 0.25, t + d + 0.08);
      g.gain.setValueAtTime(v * 0.25, t + d + 0.6);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d + 1.1);
      o.connect(g).connect(lp);
      o.start(t + d);
      o.stop(t + d + 1.2);
    }
  }
}
