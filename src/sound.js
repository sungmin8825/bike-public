// 소리: 속도에 따라 커지는 바람 소리, 바닥 웅웅 소리, 추월할 때 '휙', 기록 낼 때 '띵동'.
// 파일 없이 Web Audio로 잡음을 만들어 필터로 깎는다. 브라우저 정책상 클릭(출발 버튼) 뒤에 켜야 한다.
export class Sound {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.t = 0;
  }

  start() {
    if (this.ctx) { this.ctx.resume(); return; }
    const ctx = (this.ctx = new AudioContext());
    // 핑크 노이즈(흰 잡음보다 덜 날카로워서 바람 같다) 2초짜리를 반복 재생
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + w * 0.099; b1 = 0.963 * b1 + w * 0.2965; b2 = 0.57 * b2 + w * 1.0526;
      d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2;
    }
    this.noise = buf;
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    this.master.connect(ctx.destination);

    const loop = (rate) => { const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = rate; s.start(); return s; };
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.Q.value = 0.7;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    loop(1).connect(this.windFilter).connect(this.windGain).connect(this.master);

    this.roadFilter = ctx.createBiquadFilter();
    this.roadFilter.type = 'lowpass';
    this.roadFilter.frequency.value = 160;
    this.roadGain = ctx.createGain();
    this.roadGain.gain.value = 0;
    loop(0.5).connect(this.roadFilter).connect(this.roadGain).connect(this.master);
  }

  // kmh: 화면에 보이는 속도. 빠를수록 바람 소리가 커지고 높아진다(쏴아~).
  update(kmh, dt) {
    if (!this.ctx) return;
    this.t += dt;
    const s = Math.max(0, kmh);
    const gust = 1 + 0.3 * Math.sin(this.t * 0.9) * Math.sin(this.t * 0.37 + 1);
    const wind = this.muted ? 0 : Math.min(1, (Math.max(0, s - 4) / 55) ** 1.5) * 0.6 * gust;
    const now = this.ctx.currentTime;
    this.windGain.gain.setTargetAtTime(wind, now, 0.15);
    this.windFilter.frequency.setTargetAtTime(320 + s * 26, now, 0.25);
    this.roadGain.gain.setTargetAtTime(this.muted ? 0 : Math.min(0.4, s / 110), now, 0.2);
  }

  // 옆을 휙 지나가는 소리: 잡음을 높은 음에서 낮은 음으로 쓸어내린다
  swish(volume = 0.5) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx, now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 2;
    f.frequency.setValueAtTime(2600, now);
    f.frequency.exponentialRampToValueAtTime(500, now + 0.45);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.exponentialRampToValueAtTime(volume, now + 0.12);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
    src.connect(f).connect(g).connect(this.master);
    src.start(now, Math.random());
    src.stop(now + 0.55);
  }

  // 운동 단계가 바뀔 때 짧은 '삐' (세게 구간은 높은 음)
  beep(high = false) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx, now = ctx.currentTime;
    for (let i = 0; i < 2; i++) {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = high ? 1320 : 880;
      const g = ctx.createGain();
      const t = now + i * 0.16;
      g.gain.setValueAtTime(0.001, t);
      g.gain.exponentialRampToValueAtTime(0.22, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      o.connect(g).connect(this.master);
      o.start(t);
      o.stop(t + 0.14);
    }
  }

  // 기록 냈을 때 도-미-솔
  chime() {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx, now = ctx.currentTime;
    [1046.5, 1318.5, 1568].forEach((hz, i) => {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = hz;
      const g = ctx.createGain();
      const t = now + i * 0.11;
      g.gain.setValueAtTime(0.001, t);
      g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
      o.connect(g).connect(this.master);
      o.start(t);
      o.stop(t + 0.55);
    });
  }
}
