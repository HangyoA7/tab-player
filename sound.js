// 音を作る部品。ギターとベースは弦の振動を計算で作り、ドラムとメトロノームは単純な波から作る
const Snd = (() => {
  // 弦を1回はじいた音。はじめの1周期を倍音の足し算で作り、少しずつ丸めながらくり返す。pm はブリッジミュート
  function pluck(m, pm, sr) {
    const f = 440*2**((m-69)/12), T = sr/f, w = 2*Math.PI/T, x = .7/(f*w*w);
    const s = pm || x >= .25 ? .5 : (1-Math.sqrt(1-4*x))/2, n = Math.floor(T-s), fr = T-s-n;   // T = n+s+fr で音程が正確に合う
    const hold = pm ? .45 : Math.min(18, Math.max(9, 18-(m-40)*.2)), g = 10**(-3/(f*hold));
    const len = Math.floor(sr*(pm ? .6 : 6)), y = new Float32Array(len), N = n+3, top = pm ? 1400 : 5200, H = Math.max(1, Math.floor(Math.min(top*1.6, sr*.45)/f));
    let pow = 0;
    for (let h = 1; h <= H; h++) { const a = Math.sin(Math.PI*h*.14)/h/(1+(h*f/top)**4); for (let i = 0; i < N; i++) y[i] += a*Math.sin(w*h*i+h*.35); }
    for (let i = 0; i < N; i++) pow += y[i]*y[i]/N; const amp = .42/Math.sqrt(pow || 1); for (let i = 0; i < N; i++) y[i] *= amp;
    const c0 = (1-s)*(1-fr)*g, c1 = ((1-s)*fr+s*(1-fr))*g, c2 = s*fr*g;
    for (let i = N; i < len; i++) y[i] = c0*y[i-n]+c1*y[i-n-1]+c2*y[i-n-2];
    for (let i = 0; i < 40 && i < len; i++) y[i] *= i/40;   // 出だしのプツッという音を防ぐ
    return y;
  }
  const shape = k => { const c = new Float32Array(2049); for (let i = 0; i < c.length; i++) c[i] = Math.tanh((i/1024-1)*k)/Math.tanh(k); return c; };

  function create(ac) {
    const node = (type, o = {}, ...to) => { const n = ac['create'+type](); for (const k in o) { if (n[k] instanceof AudioParam) n[k].value = o[k]; else n[k] = o[k]; } to.forEach(t => n.connect(t)); return n; };
    const out = node('DynamicsCompressor', { threshold: -10, knee: 12, ratio: 5, attack: .004, release: .12 }, node('Gain', { gain: .66 }, ac.destination));   // 最後に少し下げて、音割れを防ぐ
    const bus = {}; for (const k of ['gtr', 'oth', 'bass', 'drum', 'click']) bus[k] = node('Gain', { gain: 0 }, out);
    const chain = (list, end) => list.reduceRight((to, [t, o]) => node(t, o, to), end);
    let othAmp = null;   // バンドスコアの、今見ていないギター用。使う曲だけで作る（いつも作ると、鳴り始めが重くなる）
    const amps = (to, os = '2x') => ({
      dist: chain([['Gain', { gain: .5 }], ['BiquadFilter', { type: 'highpass', frequency: 120 }], ['WaveShaper', { curve: shape(8), oversample: os }], ['BiquadFilter', { type: 'peaking', frequency: 420, gain: -3, Q: .8 }], ['BiquadFilter', { type: 'peaking', frequency: 2500, gain: 7, Q: .8 }], ['BiquadFilter', { type: 'lowpass', frequency: 5200 }], ['BiquadFilter', { type: 'lowpass', frequency: 6500 }], ['Gain', { gain: .3 }]], to),
      clean: chain([['Gain', { gain: .55 }], ['BiquadFilter', { type: 'highpass', frequency: 70 }], ['BiquadFilter', { type: 'lowpass', frequency: 5200 }]], to),
    }), amp = {
      ...amps(bus.gtr),
      bass: chain([['BiquadFilter', { type: 'lowpass', frequency: 900 }], ['Gain', { gain: .9 }]], bus.bass),
    };
    const noise = ac.createBuffer(1, ac.sampleRate, ac.sampleRate); { const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random()*2-1; }
    const bufs = new Map(), voices = new Set();
    function string(m, pm) {
      const key = m+(pm ? 'p' : ''); let b = bufs.get(key); if (b) return b;
      const y = pluck(m, pm, ac.sampleRate); b = ac.createBuffer(1, y.length, ac.sampleRate); b.getChannelData(0).set(y);
      if (bufs.size > 90) bufs.delete(bufs.keys().next().value); bufs.set(key, b); return b;
    }
    const sample = (b, off = 0) => { const s = ac.createBufferSource(); s.buffer = b; s._off = off; return s; };
    // on = 音の始まり（和音は弦ごとに少しずらすので t と分けて持つ）
    function voice(src, to, on, t, dur, vol, rel, extra) {
      const g = ac.createGain(), end = t+Math.max(.03, dur); g.gain.setValueAtTime(vol, t); g.gain.setValueAtTime(vol, Math.max(t+.005, end-rel)); g.gain.linearRampToValueAtTime(0, end);
      src.connect(g); g.connect(to); if (src._off !== undefined) src.start(t, src._off); else src.start(t); src.stop(end+.02);
      const v = { src, g, on, extra }; voices.add(v); src.onended = () => drop(v);
    }
    function drop(v) { voices.delete(v); try { v.g.disconnect(); v.src.disconnect(); if (v.extra) v.extra.disconnect(); } catch {} }
    // from より後に始まる音は取り消し、鳴っている音は短く消す
    function hush(from = -1) {
      const n = ac.currentTime;
      for (const v of [...voices]) {
        if (v.on > n) { if (v.on > from) { try { v.src.stop(); } catch {} drop(v); } }
        else if (from < 0) { try { v.g.gain.cancelScheduledValues(n); v.g.gain.setTargetAtTime(0, n, .008); v.src.stop(n+.06); } catch { drop(v); } }
      }
    }
    function guitar(e, t, dur, tone, oth) {
      const A = oth ? othAmp || (othAmp = amps(bus.oth, 'none')) : amp, to = A[tone] || A.dist, p = e.f.map((v, i) => [v, i]).filter(x => x[0] !== null).reverse();
      if (p.every(x => x[0] < 0)) { const f = node('BiquadFilter', { type: 'bandpass', frequency: 650, Q: .8 }, to); voice(sample(noise, Math.random()*.8), f, t, t, .05, .55, .035, f); return; }
      const low = e.b ? p.find(x => x[0] >= 0) : null; let j = 0;
      for (const x of p) {
        if (x[0] < 0) continue; const s = sample(string(Core.TUNE[x[1]]+x[0], e.pm)), on = t+j++*.004;
        if (x === low && dur > .12) { const a = Math.min(.08, dur*.2), b = Math.min(.32, dur*.7); s.playbackRate.setValueAtTime(1, t); s.playbackRate.setValueAtTime(1, t+a); s.playbackRate.linearRampToValueAtTime(2**(e.b/12), t+b); }
        voice(s, to, t, on, (e.pm ? Math.min(dur, .24) : dur)-(on-t), .4*(.95+Math.random()*.1), .02);
      }
    }
    const bass = (m, t, dur, pm) => voice(sample(string(m, pm)), amp.bass, t, t, Math.max(.05, dur*.96), .8, .03);
    // 8分音符ごとの、よくある8ビート
    function drum(i, t) {
      const f = node('BiquadFilter', { type: 'highpass', frequency: 7500 }, bus.drum); voice(sample(noise, Math.random()*.8), f, t, t, .05, i%2 ? .16 : .28, .045, f);
      const k = i%8; if (k === 0 || k === 4 || k === 5) { const o = ac.createOscillator(); o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(48, t+.09); voice(o, bus.drum, t, t, .2, .9, .15); }
      if (k%4 === 2) { const b = node('BiquadFilter', { type: 'bandpass', frequency: 1800, Q: .5 }, bus.drum); voice(sample(noise, Math.random()*.7), b, t, t, .17, .9, .15, b); const o = ac.createOscillator(); o.frequency.value = 190; voice(o, bus.drum, t, t, .09, .35, .08); }
    }
    const click = (t, hi, vol, always) => { const o = ac.createOscillator(); o.frequency.value = hi ? 1760 : 1175; voice(o, always ? out : bus.click, t, t, .05, .6*vol, .04); };
    /* 庭の効果音。音符とは別に、出口へ直接つなぐ */
    const blip = (at, a, b, d, vol, type = 'sine') => { const o = ac.createOscillator(), g = ac.createGain(); o.type = type; o.frequency.setValueAtTime(a, at); o.frequency.exponentialRampToValueAtTime(b, at+d); g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(vol, at+Math.min(.012, d/4)); g.gain.exponentialRampToValueAtTime(.001, at+d); o.connect(g); g.connect(out); o.start(at); o.stop(at+d+.02); o.onended = () => g.disconnect(); };
    const hiss = (at, d, vol, type, f, Q, f2) => { const s = sample(noise), q = node('BiquadFilter', { type, frequency: f, Q }), g = ac.createGain(); if (f2) { q.frequency.setValueAtTime(f, at); q.frequency.exponentialRampToValueAtTime(f2, at+d); } s.loop = true; g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(vol, at+d*.15); g.gain.setValueAtTime(vol, at+d*.55); g.gain.exponentialRampToValueAtTime(.001, at+d); s.connect(q); q.connect(g); g.connect(out); s.start(at, Math.random()*.8); s.stop(at+d+.02); s.onended = () => g.disconnect(); };
    const FX = {
      bag(t, n) { for (let i = 0; i < 4; i++) hiss(t+i*.085+Math.random()*.02, .075, .34, 'bandpass', 2600+Math.random()*2600, 1.1); [784, 988, 1175, 1568, 1976].slice(0, 3+n).forEach((f, i) => blip(t+.46+i*.085, f, f, .5, .13, 'triangle')); },   // 袋を開ける：カサカサ、キラン
      plant(t) { hiss(t, .16, .55, 'lowpass', 900, .7, 260); blip(t, 170, 62, .2, .5); hiss(t+.2, .12, .34, 'lowpass', 700, .7, 260); blip(t+.2, 150, 58, .16, .34); blip(t+.42, 420, 760, .13, .2); },   // 植える：ザッ、ポフッ、ポン
      water(t, d) { hiss(t, d, .17, 'bandpass', 3400, .6, 2300); for (let i = 0; i < d*9; i++) { const f = 620+Math.random()*900; blip(t+.08+Math.random()*(d-.2), f, f*1.75, .07, .085); } blip(t+d-.05, 700, 1500, .11, .16); },   // 水：シャワー、ぽちょん
      touch(t, n) { const f = [523, 587, 659, 784, 880][n%5]; blip(t, f*.62, f*1.12, .09, .26); blip(t+.085, f*1.12, f*.94, .17, .19); },   // 触る：ぷにっ
    };
    const fx = (k, v = 0) => FX[k](ac.currentTime+.04, v);
    const volume = v => { for (const k in bus) if (v[k] !== undefined) bus[k].gain.setTargetAtTime(v[k], ac.currentTime, .015); };
    return { ac, string, hush, guitar, bass, drum, click, volume, voices, bus, out, fx, ready() { othAmp = othAmp || amps(bus.oth, 'none'); } };
  }
  return { pluck, create };
})();
if (typeof module !== 'undefined') module.exports = Snd;
