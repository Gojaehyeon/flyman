// Web Audio synthesis — no asset loading, everything generated on demand.
export class GameAudio {
  private ctx: AudioContext;
  private master: GainNode;
  private ambientGain: GainNode | null = null;
  private boostFilter: BiquadFilterNode | null = null;

  constructor() {
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new Ctor();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.35;
    this.master.connect(this.ctx.destination);
  }

  async resume(): Promise<void> {
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
  }

  playCoin(): void {
    const t = this.ctx.currentTime;
    // Two-note arpeggio for satisfaction.
    [880, 1318].forEach((f, i) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = f;
      const at = t + i * 0.06;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.3, at + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, at + 0.25);
      osc.connect(gain).connect(this.master);
      osc.start(at);
      osc.stop(at + 0.3);
    });
  }

  playCrash(): void {
    const t = this.ctx.currentTime;
    // White noise burst through low-pass for a "thud".
    const noise = this.ctx.createBufferSource();
    const buf = this.ctx.createBuffer(1, this.ctx.sampleRate * 0.6, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
    }
    noise.buffer = buf;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 900;
    const nGain = this.ctx.createGain();
    nGain.gain.value = 0.55;
    noise.connect(lp).connect(nGain).connect(this.master);
    noise.start(t);

    // Downward sawtooth rumble.
    const osc = this.ctx.createOscillator();
    const oGain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, t);
    osc.frequency.exponentialRampToValueAtTime(35, t + 0.7);
    oGain.gain.setValueAtTime(0.45, t);
    oGain.gain.exponentialRampToValueAtTime(0.001, t + 0.8);
    osc.connect(oGain).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.85);
  }

  playBoost(): void {
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(180, t);
    osc.frequency.exponentialRampToValueAtTime(900, t + 0.4);
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.22, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
    osc.connect(gain).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.55);
  }

  /** Continuous wind drone. Started after first user gesture. */
  startAmbient(): void {
    if (this.ambientGain) return;
    // Wind = filtered pink-ish noise.
    const noise = this.ctx.createBufferSource();
    noise.loop = true;
    const dur = 2;
    const buf = this.ctx.createBuffer(1, this.ctx.sampleRate * dur, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      data[i] = last * 3.5;
    }
    noise.buffer = buf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 500;
    bp.Q.value = 0.7;
    this.boostFilter = bp;
    const gain = this.ctx.createGain();
    gain.gain.value = 0.08;
    this.ambientGain = gain;
    noise.connect(bp).connect(gain).connect(this.master);
    noise.start();
  }

  /** Modulate the wind to feel faster while boosting / gliding. */
  setWindIntensity(boost: number, glide: number): void {
    if (!this.boostFilter || !this.ambientGain) return;
    const target = 400 + glide * 700 + boost * 1500;
    this.boostFilter.frequency.setTargetAtTime(target, this.ctx.currentTime, 0.1);
    const gainTarget = 0.05 + glide * 0.14 + boost * 0.14;
    this.ambientGain.gain.setTargetAtTime(gainTarget, this.ctx.currentTime, 0.1);
  }

  /** Short "퍼덕" wing-flap whoosh, played each time the bird beats its wings. */
  playFlap(): void {
    const t = this.ctx.currentTime;
    const dur = 0.18;
    const noise = this.ctx.createBufferSource();
    const buf = this.ctx.createBuffer(1, this.ctx.sampleRate * dur, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      const env = Math.exp((-i / data.length) * 4) * (1 - i / data.length);
      data[i] = (Math.random() * 2 - 1) * env;
    }
    noise.buffer = buf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(900, t);
    bp.frequency.exponentialRampToValueAtTime(220, t + dur);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.3, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    noise.connect(bp).connect(gain).connect(this.master);
    noise.start(t);
    noise.stop(t + dur + 0.05);
  }
}
