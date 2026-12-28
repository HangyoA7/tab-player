// 曲の音源から、真ん中で鳴る声を小さくした音源を作る。
// 音を短く区切って高さごとに分け、左右で同じ鳴り方をしている成分（多くの曲では歌声）だけを弱める
const Voice = (() => {
  const N = 4096, HOP = 1024, R = 44100;
  const cosT = new Float64Array(N/2), sinT = new Float64Array(N/2), rev = new Uint16Array(N), win = new Float64Array(N);
  for (let i = 0; i < N/2; i++) { cosT[i] = Math.cos(2*Math.PI*i/N); sinT[i] = Math.sin(2*Math.PI*i/N); }
  for (let i = 0; i < N; i++) { let r = 0; for (let b = 0, x = i; b < 12; b++, x >>= 1) r = r<<1 | x&1; rev[i] = r; win[i] = Math.sqrt(.5-.5*Math.cos(2*Math.PI*i/N)); }
  function fft(a, b, dir) {
    for (let i = 0; i < N; i++) { const j = rev[i]; if (j > i) { let t = a[i]; a[i] = a[j]; a[j] = t; t = b[i]; b[i] = b[j]; b[j] = t; } }
    for (let n = 2; n <= N; n *= 2) { const h = n/2, s = N/n; for (let i = 0; i < N; i += n) for (let k = 0; k < h; k++) { const c = cosT[k*s], d = -dir*sinT[k*s], p = i+k, q = p+h, x = a[q]*c-b[q]*d, y = a[q]*d+b[q]*c; a[q] = a[p]-x; b[q] = b[p]-y; a[p] += x; b[p] += y; } }
  }
  // 声の高さの範囲だけに効かせる（低い音のベースとキックは残す）
  const band = new Float64Array(N/2+1); for (let k = 0; k <= N/2; k++) { const f = k*R/N; band[k] = f < 140 ? 0 : f < 220 ? (f-140)/80 : f < 9000 ? 1 : f < 13000 ? 1-(f-9000)/4000*.6 : .4; }
  const decode = ab => new Promise((ok, ng) => { const C = window.OfflineAudioContext || window.webkitOfflineAudioContext, p = new C(2, R, R).decodeAudioData(ab, ok, ng); if (p && p.catch) p.catch(ng); });
  const err = (name, m) => Object.assign(new Error(m), { name });
  async function reduce(blob, say, sig) {
    if (blob.size > 250e6) throw err('TooBig', 'ファイルが大きすぎます。');
    const buf = await decode(await blob.arrayBuffer()); if (sig.aborted) return null;
    if (buf.duration > 900) throw err('TooBig', '15分より長い音源には使えません。');
    if (buf.numberOfChannels < 2) throw err('Mono', '');
    const L = buf.getChannelData(0), Q = buf.getChannelData(1), len = L.length; let d = 0, m = 0;
    for (let i = 0; i < len; i += 7) { d += Math.abs(L[i]-Q[i]); m += Math.abs(L[i]+Q[i]); } if (d < m*.01) throw err('Mono', '');
    const out = new Int16Array(len*2), a = new Float64Array(N), b = new Float64Array(N), al = new Float32Array(N), ar = new Float32Array(N), g = new Float64Array(N/2+1).fill(1); let t = performance.now();
    for (let p = -N+HOP; p < len; p += HOP) {
      for (let i = 0; i < N; i++) { const j = p+i, w = win[i]; if (j >= 0 && j < len) { a[i] = L[j]*w; b[i] = Q[j]*w; } else a[i] = b[i] = 0; }
      fft(a, b, 1);
      for (let k = 0; k <= N/2; k++) {
        const j = (N-k)%N, lr = (a[k]+a[j])/2, li = (b[k]-b[j])/2, rr = (b[k]+b[j])/2, ri = (a[j]-a[k])/2;
        const e = lr*lr+li*li+rr*rr+ri*ri, same = e > 1e-12 ? 2*(lr*rr+li*ri)/e : 0;   // 1 = 左右がまったく同じ
        const x = same > .8 ? Math.min(1, (same-.8)/.15) : 0, want = 1-.96*band[k]*x; g[k] += (want-g[k])*(want < g[k] ? .7 : .45); const G = g[k];
        a[k] *= G; b[k] *= G; if (j !== k) { a[j] *= G; b[j] *= G; }
      }
      fft(a, b, -1);
      for (let i = 0; i < N; i++) { const w = win[i]/N/2; al[i] += a[i]*w; ar[i] += b[i]*w; }
      for (let i = 0; i < HOP; i++) { const j = p+i; if (j >= 0 && j < len) { out[j*2] = Math.max(-1, Math.min(1, al[i]))*32767; out[j*2+1] = Math.max(-1, Math.min(1, ar[i]))*32767; } }
      al.copyWithin(0, HOP); al.fill(0, N-HOP); ar.copyWithin(0, HOP); ar.fill(0, N-HOP);
      if (performance.now()-t > 40) { say(Math.max(0, p/len)); await new Promise(r => setTimeout(r, 0)); if (sig.aborted) return null; t = performance.now(); }
    }
    const h = new DataView(new ArrayBuffer(44)), w = (o, s) => { for (let i = 0; i < 4; i++) h.setUint8(o+i, s.charCodeAt(i)); }, z = len*4;
    w(0, 'RIFF'); h.setUint32(4, 36+z, true); w(8, 'WAVE'); w(12, 'fmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 2, true); h.setUint32(24, R, true); h.setUint32(28, R*4, true); h.setUint16(32, 4, true); h.setUint16(34, 16, true); w(36, 'data'); h.setUint32(40, z, true);
    return new File([h.buffer, out.buffer], '声を小さくした音源.wav', { type: 'audio/wav' });
  }
  return { reduce };
})();
