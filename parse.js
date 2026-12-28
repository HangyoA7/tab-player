// PDFの線と文字の位置から、小節・弦・フレット・歌詞を読み取る
// 曲データの形は core.js の説明を参照

// 目盛りのない譜面で、数字の間隔から音の長さを推定する。楽譜は長い音ほど間隔が広い（長さが2倍で約1.5倍）。
// 小節の長さにぴったり収まる組み合わせのうち、間隔にいちばん合うものを選ぶ。単位は16分音符
function guessRhythm(gaps, N) {
  const K = gaps.length, D = [[1, .03], [2, 0], [3, .06], [4, 0], [6, .03], [8, 0], [12, .04], [16, 0]], g = gaps.map(v => Math.log(Math.max(v, .5))); let best = null;
  if (!K || K > N) return null;
  const cs = new Set(); for (const v of g) for (const [d] of D) cs.add(Math.round((v-.6*Math.log(d))*20)/20);
  for (const c of cs) {
    let cost = new Array(N+1).fill(Infinity); cost[0] = 0; const from = [];
    for (let i = 0; i < K; i++) { const next = new Array(N+1).fill(Infinity), f = new Array(N+1).fill(0); for (let u = 0; u <= N; u++) if (cost[u] < Infinity) for (const [d, p] of D) { if (u+d > N) break; const e = g[i]-c-.6*Math.log(d), v = cost[u]+e*e+p+(u%2 && d > 1 ? .3 : u%4 && d > 2 ? .05 : 0); if (v < next[u+d]) { next[u+d] = v; f[u+d] = d; } } from.push(f); cost = next; }
    if (cost[N] < Infinity && (!best || cost[N] < best.v)) { const ds = []; for (let i = K-1, u = N; i >= 0; i--) { ds.unshift(from[i][u]); u -= from[i][u]; } best = { v: cost[N], ds }; }
  }
  return best;
}
// 1つの譜面に何段かあるとき（バンドスコア）は、段ごとにパートを分ける。
// 返す形：{title, sub, bpm, k:'b'なら主がベース, nl:ベースの弦の数, bars:[主のパート], pn:主の名前, px:[{name, k, nl, bars:[{n, ev}]}]}
// mode：'g'=ギターだけ / 'b'=ベースだけ / それ以外=全部
async function parsePdf(pdfjsLib, data, onPage, mode = '') {
  const doc = await pdfjsLib.getDocument({ data, isEvalSupported: false }).promise;
  const O = pdfjsLib.OPS, song = { title: '', sub: '', bpm: 120, bars: [] };
  let sawTicks = false, beats = 4; const parts = [], master = [];   // parts = 見つけたパート、master = 全パート共通の小節（歌詞・場面名）
  const mul = (a, b) => [a[0]*b[0]+a[2]*b[1], a[1]*b[0]+a[3]*b[1], a[0]*b[2]+a[2]*b[3], a[1]*b[2]+a[3]*b[3], a[0]*b[4]+a[2]*b[5]+a[4], a[1]*b[4]+a[3]*b[5]+a[5]];
  for (let pn = 1; pn <= doc.numPages; pn++) {
    if (onPage) await onPage(pn, doc.numPages);
    const page = await doc.getPage(pn), H = page.view[3];
    const ops = await page.getOperatorList(), hs = [], vs = [], boxes = [];
    let m = [1,0,0,1,0,0]; const st = [];
    const pt = (x, y) => [m[0]*x+m[2]*y+m[4], H-(m[1]*x+m[3]*y+m[5])];
    const seg = (a, b) => {
      if (Math.abs(a[1]-b[1]) < .5 && Math.abs(a[0]-b[0]) > 1) hs.push({ y: a[1], x0: Math.min(a[0],b[0]), x1: Math.max(a[0],b[0]) });
      else if (Math.abs(a[0]-b[0]) < .5) vs.push({ x: a[0], y0: Math.min(a[1],b[1]), y1: Math.max(a[1],b[1]) });
    };
    ops.fnArray.forEach((fn, i) => {
      const a = ops.argsArray[i];
      if (fn === O.save) st.push(m); else if (fn === O.restore) m = st.pop() || [1,0,0,1,0,0];
      else if (fn === O.transform) m = mul(m, a);
      else if (fn === O.constructPath) {
        let c = 0, cur = null; const d = a[1];
        for (const op of a[0]) {
          if (op === O.moveTo) { cur = pt(d[c], d[c+1]); c += 2; }
          else if (op === O.lineTo) { const p = pt(d[c], d[c+1]); c += 2; if (cur) seg(cur, p); cur = p; }
          else if (op === O.curveTo) c += 6; else if (op === O.curveTo2 || op === O.curveTo3) c += 4;
          else if (op === O.rectangle) {
            const p = pt(d[c], d[c+1]), r = pt(d[c]+d[c+2], d[c+1]+d[c+3]); c += 4;
            const b = { x0: Math.min(p[0],r[0]), x1: Math.max(p[0],r[0]), y0: Math.min(p[1],r[1]), y1: Math.max(p[1],r[1]) };
            if (b.y1-b.y0 < 1.3) hs.push({ y: (b.y0+b.y1)/2, x0: b.x0, x1: b.x1 });
            else if (b.x1-b.x0 < 1.3) vs.push({ x: (b.x0+b.x1)/2, y0: b.y0, y1: b.y1 });
            else boxes.push(b);
          }
        }
      }
    });
    const T = [];
    for (const it of (await page.getTextContent({ disableNormalization: true })).items) {
      if (!it.str || !it.str.trim()) continue;
      const s = Math.abs(it.transform[3]) || Math.abs(it.transform[0]), x = it.transform[4], y = H-it.transform[5];
      // 「9 9」のようにまとまった文字は、幅で割り振ってばらす
      const parts = /^[\d\sxX()]+$/.test(it.str) && /\s/.test(it.str.trim()) ? [...it.str.matchAll(/\S+/g)] : null;
      if (parts) for (const p of parts) T.push({ s: p[0], z: s, x: x+it.width*p.index/it.str.length, w: it.width*p[0].length/it.str.length, y });
      else T.push({ s: it.str.trim(), z: s, x, w: it.width, y });
    }
    for (const t of T) t.c = t.x+t.w/2;
    if (pn === 1) {
      const big = T.filter(t => t.y < H*.2 && /\p{L}/u.test(t.s)).sort((a, b) => b.z-a.z)[0];
      if (big) { const l = T.filter(t => Math.abs(t.y-big.y) < 4 && t.z > big.z*.9).sort((a, b) => a.x-b.x); song.title = l.map(t => t.s.replace(/\p{C}/gu, '')).filter(s => s.trim()).join(' ').trim();
        if (big.z >= 12) l.forEach(t => { t.head = true; });
        const sub = T.find(t => Math.abs(t.y-big.y) < 8 && t.z < big.z*.7 && /[^\x00-\x7f]/.test(t.s)); if (sub) song.sub = sub.s; }
      const b = T.map(t => t.s).join(' ').match(/(\d{2,3})\s*BPM|BPM\s*[=:]?\s*(\d{2,3})|[=＝]\s*(\d{2,3})/i);
      if (b) song.bpm = +(b[1] || b[2] || b[3]);
    }
    // 等間隔の横線のまとまりを1段として探す。6本=ギター、4本=ベース、5本=五線譜（5弦ベースのこともある）
    const L = [];
    for (const h of hs.sort((a, b) => a.y-b.y)) { const l = L[L.length-1]; if (l && h.y-l.y < .7) { l.x0 = Math.min(l.x0,h.x0); l.x1 = Math.max(l.x1,h.x1); l.len += h.x1-h.x0; } else L.push({ ...h, len: h.x1-h.x0 }); }
    // 短い線が並んだだけのもの（加線など）は、譜面の線とみなさない
    const W = L.filter(l => l.x1-l.x0 > 120 && l.len > (l.x1-l.x0)*.5), staves = [];
    for (let i = 0; i+3 < W.length; i++) {
      let n = 1; const g = W[i+1].y-W[i].y; if (g < 2.4 || g > 25) continue;
      while (i+n < W.length && n < 6 && Math.abs(W[i+n].y-W[i+n-1].y-g) <= Math.max(.35, g*.15) && Math.abs(W[i+n].x0-W[i].x0) <= 12 && Math.abs(W[i+n].x1-W[i].x1) <= 12) n++;
      if (n >= 4) { staves.push({ y: W[i].y, g: (W[i+n-1].y-W[i].y)/(n-1), n, x0: W[i].x0, x1: W[i].x1, bot: W[i+n-1].y }); i += n-1; }
    }
    const isDigit = t => /^\(?(\d{1,2}|[xX×])\)?$/.test(t.s), hits = r => T.filter(t => isDigit(t) && t.x > r.x0-6 && t.x < r.x1+6 && Math.abs((t.y-t.z*.36-r.y)/r.g-Math.round((t.y-t.z*.36-r.y)/r.g)) < .3 && t.y-t.z*.36 > r.y-r.g*.4 && t.y-t.z*.36 < r.bot+r.g*.4).length;
    const isBass = s => /bass|ベース|^(e\.?\s*)?b[a.]?\.?\s*\d?$/i.test(s), noTab = s => /vo(c|x|\b|\.)|歌|ボーカル|コーラス|cho|dr|ドラム|perc|key|キー|pf|piano|ピアノ|syn/i.test(s);
    // 左端の文字（パートの名前）と、左端を縦につなぐ線
    const left = T.filter(t => staves.length && /[^\d\s.,|]/.test(t.s) && staves.some(r => t.x+t.w < r.x0+3 && t.y > r.y-r.g*3 && t.y < r.bot+r.g*4));
    const joined = (a, b) => vs.some(v => Math.abs(v.x-a.x0) < 14 && v.y0 <= a.bot+a.g && v.y1 >= b.y-b.g);
    const near5 = r => left.filter(t => t.y > r.y-r.g*2 && t.y < r.bot+r.g*2).map(t => t.s).join(' ');
    for (const r of staves) r.tab = r.n === 6 ? 'g' : r.n === 4 ? 'b' : (mode === 'b' || isBass(near5(r))) && hits(r) > 5 ? 'b' : '';
    if (staves.some(r => r.tab)) {
      const systems = []; for (const r of staves) { const y = systems[systems.length-1], p = y && y[y.length-1]; if (p && joined(p, r)) y.push(r); else systems.push([r]); }
      // つなぐ線がないバンドスコアは、ベースの段までを1まとまりとみなす
      if (mode === 'band' && systems.every(y => y.length === 1) && staves.some(r => r.tab === 'b') && staves.some(r => r.tab === 'g')) { systems.length = 0; let y = null; for (const r of staves) { if (!y) systems.push(y = []); y.push(r); if (r.tab === 'b') y = null; } }
      systems.forEach((Y, yi) => {
        const prevBot = yi ? systems[yi-1][systems[yi-1].length-1].bot : 0, rows = Y.filter(r => r.tab); if (!rows.length) return;
        // パートの名前を、いちばん近い段に付ける
        for (const r of rows) { const u = Y[Y.indexOf(r)-1]; r.mid = [(r.y+r.bot)/2]; if (u && !u.tab) r.mid.push((u.y+r.bot)/2); r.label = ''; }
        if (Y.length > 1) for (const t of left) { if (t.y < Y[0].y-20 || t.y > Y[Y.length-1].bot+20) continue; const cy = t.y-t.z*.3; let best = null, d = 1e9; for (const r of Y) for (const m of r.mid || [(r.y+r.bot)/2]) if (Math.abs(m-cy) < d) { d = Math.abs(m-cy); best = r; } if (best && best.tab && d < best.g*7 && !noTab(t.s)) best.label = (best.label+' '+t.s).trim(); }
        for (const r of rows) {
          const xs = []; for (const v of vs.filter(v => v.x > r.x0-3 && v.y0 < r.y+r.g && v.y1 > r.bot-r.g).sort((a, b) => a.x-b.x)) if (!xs.length || v.x-xs[xs.length-1] > 6) xs.push(v.x);
          if (!xs.length || xs[0]-r.x0 > 20) xs.unshift(r.x0); if (r.x1-xs[xs.length-1] > 20) xs.push(r.x1); r.xs = xs;
          const cand = T.filter(t => /^\(?\d{1,2}\)?$/.test(t.s) && t.y > r.y && t.y < r.bot+r.g && t.x > r.x0-6 && t.x < r.x1+6).map(t => t.z).sort((a, b) => a-b), mid = cand[cand.length>>1] || 9, big = [], used = new Set(); r.notes = [];
          for (const t of T) {
            const q = t.s.match(/^(\()?(\d{1,2}|[xX×])(\))?$/); if (!q) continue;
            if (t.z > mid*1.4) { if (/^\d$/.test(t.s)) big.push(t); continue; } const cy = t.y-t.z*.36, k = Math.round((cy-r.y)/r.g);
            if (k < 0 || k > r.n-1 || Math.abs(cy-r.y-k*r.g) > r.g*.42 || t.x < r.x0-6 || t.x > r.x1+6) continue;
            r.notes.push({ c: t.c, k, v: /\d/.test(q[2]) ? +q[2] : -1, tie: !!q[1] }); used.add(t);
          }
          r.inside = T.filter(t => !used.has(t) && t.y > r.y && t.y < r.bot+2 && /休/.test(t.s));
          // 上下に並んだ大きな数字は拍子（3/4 など）
          for (const t of big) { const u = big.find(u => u !== t && Math.abs(u.c-t.c) < t.z*.4 && u.y > t.y); if (u && +t.s >= 2 && +t.s <= 7 && +u.s === 4) beats = +t.s; }
        }
        const xs = rows.reduce((a, r) => r.xs.length > a.length ? r.xs : a, rows[0].xs), all = rows.flatMap(r => r.notes), many = rows.length > 1;
        const first = xs.slice(0, -1).map((a, i) => { const m = all.filter(n => n.c > a-1 && n.c < xs[i+1]-1); return m.length ? Math.min(...m.map(n => n.c))-a : 1e9; }), lead = Math.min(...first.slice(first.length > 1 ? 1 : 0));
        // 五線譜の音符も、拍を割り出す手がかりにする。棒（たての短い線）の端に付いた文字を音符の玉とみなす
        const heads = []; if (many || Y.length > 1) for (const r of Y) { if (r.tab) continue; const S = vs.filter(v => v.y1-v.y0 > r.g*1.5 && v.y1-v.y0 < r.g*14 && v.x > r.x0+r.g*3 && v.x < r.x1 && v.y1 > r.y-r.g*6 && v.y0 < r.bot+r.g*6 && !xs.some(x => Math.abs(x-v.x) < 1)); for (const t of T) { if (T.some(e => /^[=＝]/.test(e.s) && e.x > t.x && e.x-t.x < r.g*6 && Math.abs(e.y-t.y) < r.g*2)) continue; if (t.y < r.y-r.g*5 || t.y > r.bot+r.g*6 || t.w > r.g*2.2 || t.w < r.g*.7 || /[\p{L}\p{N}]/u.test(t.s)) continue; if (S.some(v => (Math.abs(v.x-t.x) < r.g*.2 || Math.abs(v.x-t.x-t.w) < r.g*.2) && t.y > v.y0-r.g*1.2 && t.y < v.y1+r.g*1.2)) heads.push(t.c); } }
        const cols = rows.map(() => []);
        for (let i = 0; i+1 < xs.length; i++) {
          const a = xs[i], b = xs[i+1], w = b-a, na = all.filter(n => n.c > a-1 && n.c < b-1); let shared = null, q = 4;
          rows.forEach((r, ri) => {
            const bar = { n: 8, q: 4, ev: [] }, nb = r.notes.filter(n => n.c > a-1 && n.c < b-1);
            let sx = vs.filter(v => v.x > a && v.x < b && v.y1-v.y0 < 5 && v.y1 < r.y && v.y1 > r.y-r.g*.55).map(v => v.x).sort((p, q) => p-q);
            if (sx.length >= 2) {
              // 目盛りが数字に隠れて欠けることがあるので、間隔から本数を計算し直す
              const d = sx.slice(1).map((x, j) => x-sx[j]).sort((p, q) => p-q)[(sx.length-1)>>1], pad = 14.2, n = Math.round((w-2*pad)/d)+1;
              if (n > sx.length) sx = Array.from({ length: n }, (_, j) => a+pad+j*(w-2*pad)/(n-1));
              bar.n = sx.length; sawTicks = true;
            }
            else if (sawTicks || !na.length) { const pad = Math.min(14.2, w*.12); sx = Array.from({ length: 8 }, (_, j) => a+pad+j*(w-2*pad)/7); }
            else { // 横の間隔は全パート共通なので、全部の段の数字を合わせて推定する
              if (!shared) {
                const cs = []; for (const n of [...na, ...heads.filter(c => c > a-1 && c < b-1).map(c => ({ c }))].sort((p, q) => p.c-q.c)) if (!cs.length || n.c-cs[cs.length-1] > (heads.length ? 2.6 : 3)) cs.push(n.c);
                const gaps = cs.map((c, k) => (k+1 < cs.length ? cs[k+1] : b)-c), rest = i > 0 && cs[0]-a > lead*1.6+2 ? cs[0]-a-lead : 0, N = beats*4, A = guessRhythm(gaps, N), Z = rest ? guessRhythm([rest, ...gaps], N) : null, useRest = Z && (!A || !many && !heads.length || Z.v < A.v-(heads.length ? .3 : .015)), ds = (useRest ? Z : A) && (useRest ? Z : A).ds; song.guess = true; shared = { q: beats, rest: 0 };
                if (ds) { let u = useRest ? ds.shift() : 0; const at = ds.map(d => { const v = u; u += d; return v; }), odd = at.some(v => v%2); shared.n = odd ? N : N/2; const pos = at.map(v => odd ? v : v/2); shared.sx = []; for (let t = 0; t < shared.n; t++) { const k = pos.indexOf(t); shared.sx.push(k >= 0 ? cs[k] : -1e6-t); } shared.rest = useRest; }
                else { shared.n = Math.max(8, Math.min(32, cs.length)); const f = cs[0], step = (b-f)/shared.n; shared.sx = Array.from({ length: shared.n }, (_, j) => f+j*step); }
              }
              sx = shared.sx.slice(); bar.n = shared.n; q = bar.q = shared.q; if (shared.rest || (many && nb.length && Math.min(...nb.map(n => n.c)) > sx[0]+3)) bar.ev.push({ t: 0, r: 1 });
            }
            const near = x => { let k = 0; sx.forEach((s, j) => { if (Math.abs(s-x) < Math.abs(sx[k]-x)) k = j; }); return k; };
            const at = {};
            for (const n of nb) { const t = near(n.c), e = at[t] || (at[t] = { t, f: Array(r.n).fill(null) }); e.f[n.k] = n.v; if (n.tie) e.k = 1; }
            for (const t of r.inside.filter(t => t.c > a && t.c < b)) { if (/休み/.test(t.s)) bar.rest = 1; else { const k = near(t.c); if (!at[k]) at[k] = { t: k, r: 1 }; } }
            bar.ev = nb.length || !many ? [...bar.ev.filter(e => !at[e.t]), ...Object.values(at)].sort((p, q) => p.t-q.t) : []; if (many && !nb.length) bar.rest = 1;
            cols[ri].push({ bar, a, b, sx, near });
          });
          for (const c of cols) c[i].bar.q = q;
        }
        const pick = (row, x) => { let k = 0; row.forEach((o, i) => { if (o.a <= x+3) k = i; }); return row[k]; }, boxOf = t => boxes.find(b => t.c > b.x0 && t.c < b.x1 && t.y-t.z*.3 > b.y0 && t.y-t.z*.3 < b.y1 && b.x1-b.x0 < 220 && b.y1-b.y0 > t.z);
        const addLy = (o, t) => { if (t.head) return; const s = o.sx, st = (s[s.length-1]-s[0])/(s.length-1) || 20, real = s.every(v => v > -1e5), u = real ? Math.round((t.c-s[0])/st*4)/4 : lyAt(o, t.c); (o.bar.ly = o.bar.ly || []).push([u, t.s.replace(/([^\x00-\x7f])\s+/g, '$1')]); };   // 字間が空白として入ることがあるので詰める
        // 数字のない位置の歌詞は、両どなりの数字の位置から割り出す
        const lyAt = (o, x) => { const p = o.sx.map((s, i) => [s, i]).filter(v => v[0] > -1e5); p.push([o.b, o.sx.length]); if (x <= p[0][0]) return p[0][1]; for (let i = 0; i+1 < p.length; i++) if (x <= p[i+1][0]) return Math.round((p[i][1]+(x-p[i][0])/(p[i+1][0]-p[i][0])*(p[i+1][1]-p[i][1]))*4)/4; return o.sx.length-1; };
        const addSec = (t, box) => { const bar = pick(cols[0], box ? box.x0 : t.c).bar, ts = t.s.match(/(\d)\/4/); if (ts) for (const c of cols) c[cols[0].findIndex(o => o.bar === bar)].bar.q = +ts[1]; bar.sec = bar.sec ? bar.sec+' '+t.s : t.s.replace(/\u3000/g, ' '); };
        rows.forEach((r, ri) => {
          const yi = staves.indexOf(r), above = yi > 0 ? staves[yi-1] : null, top = above ? above.bot+above.g*.6 : Math.max(0, r.y-r.g*7), row = cols[ri];
          for (const t of T.filter(t => t.y > top && t.y < r.y-1 && t.y > r.y-r.g*6 && !left.includes(t))) {
            const box = boxOf(t), o = pick(row, box ? box.x0 : t.c); if (!o) continue; const bar = o.bar;
            if (box && !/^\d{1,2}$/.test(t.s)) { if (r === Y[0]) addSec(t, box); continue; }
            const k = o.near(t.c);
            if (/^P\.?M/i.test(t.s)) {
              const br = hs.find(h => Math.abs(h.y-t.y) < 6 && h.x0 > t.c-2 && h.x0-t.x-t.w < 8 && h.x1-h.x0 < 200), end = br ? br.x1 : t.c;
              for (const e of bar.ev) if (o.sx[e.t] > t.c-5 && o.sx[e.t] < Math.max(end, t.c+5)) e.pm = 1;
            } else if (/^full$|^1\/2$/i.test(t.s)) { const f = bar.ev[0]; if (f) f.b = t.s === '1/2' ? 1 : 2; }
            else if (/^P\.?H/i.test(t.s)) { if (!ri) (bar.mk = bar.mk || []).push([k, 'P.H.']); }
            else if (Y.length === 1 && t.z >= 9.4 && t.z < 16 && !/^\d+$/.test(t.s)) addLy(o, t);
          }
        });
        if (Y.length > 1) { // 五線譜の上の場面名と、歌の段の下の歌詞
          const SEC = /^\[?(intro|verse|chorus|bridge|solo|outro|ending|interlude|pre-?chorus|[ABCDＡＢＣＤ]メロ|サビ|大サビ|間奏|イントロ|アウトロ|ソロ|エンディング)/i, NOT = /^([mpf]{1,3}|sf|fp|rit\.?|cresc.*|dim\.|D\.?S\.?.*|D\.?C\.?.*|to coda|coda|fine|let ring|simile|sim\.|N\.?C\.?|sl?\.?|[hp]|[HP]|tr|[=＝].*|♩.*|[A-G][#♯b♭]?(m|M|maj|min|dim|aug|sus|add|\d|\/|[-+()#♯b♭A-G])*)$/;
          for (const t of T.filter(t => t.y > prevBot && t.y < Y[0].y-1 && t.y > Y[0].y-60)) { const box = boxOf(t); if ((box && !/^\d{1,3}$/.test(t.s)) || SEC.test(t.s)) addSec(t, box); }
          for (const r of Y.slice(0, -1)) { if (r.tab || Y[Y.indexOf(r)+1].tab && Y.indexOf(r) > 0) continue; const nx = Y[Y.indexOf(r)+1], gap = T.filter(t => t.y > r.bot+r.g && t.y < nx.y-1 && !left.includes(t) && t.x > r.x0 && t.z >= 5.5 && t.z < 18 && /[A-Za-z\u3040-\u30ff\u3400-\u9fff\uff66-\uff9f]/.test(t.s) && !NOT.test(t.s) && !boxOf(t)); if (!gap.length) continue;
            const y1 = Math.min(...gap.map(t => t.y)); for (const t of gap) if (t.y-y1 < t.z*.7) addLy(pick(cols[0], t.c), t); break; }   // 2番以降の歌詞は読まない
        }
        // 段とパートを結ぶ。名前 → 番号 → 並び順の順に見る
        const at0 = master.length, taken = new Set(), id = r => { const n = r.label.match(/\d+|[ⅠⅡⅢⅣ]|\b(I{1,3}|IV)\b/); return r.label ? r.tab+(n ? ({ 'Ⅰ': 1, 'Ⅱ': 2, 'Ⅲ': 3, 'Ⅳ': 4, I: 1, II: 2, III: 3, IV: 4 })[n[0]] || +n[0] : '') : ''; }, set = (r, p) => { r.part = p; taken.add(p); if (r.label) p.labels.add(r.label); };
        for (const r of rows) if (r.label) { const p = parts.find(p => !taken.has(p) && p.k === r.tab && (p.labels.has(r.label) || (/\d/.test(id(r)) && p.id === id(r)))); if (p) set(r, p); }
        for (const k of ['g', 'b']) { const rest = rows.filter(r => r.tab === k && !r.part), free = parts.filter(p => p.k === k && !taken.has(p)), same = rows.filter(r => r.tab === k).length === parts.filter(p => p.k === k).length; for (const r of rest) { const p = (same || !r.label) && free.shift(); if (p) set(r, p); else { const q = { k, nl: r.n, id: id(r), labels: new Set(), bars: [], y: staves.indexOf(r) }; parts.push(q); set(r, q); } } }
        cols[0].forEach((o, i) => { const { ly, sec, mk, q } = o.bar; master.push({ n: o.bar.n, q, ly, sec, mk }); });
        for (const r of rows) { const p = r.part; while (p.bars.length < at0) p.bars.push(null); for (const o of cols[rows.indexOf(r)]) p.bars.push({ n: o.bar.n, ev: r.n > p.nl ? o.bar.ev.map(e => e.f ? { ...e, f: e.f.slice(0, p.nl) } : e) : o.bar.ev, rest: o.bar.rest }); }
      });
    }
    page.cleanup();
  }
  doc.destroy();
  for (const p of parts) for (let i = 0; i < master.length; i++) if (!p.bars[i]) p.bars[i] = { n: master[i].n, ev: [], rest: 1 };
  let use = parts.filter(p => p.bars.some(b => b.ev.some(e => e.f))); if (!use.length) use = parts.slice(0, 1); const want = mode === 'g' || mode === 'b' ? use.filter(p => p.k === mode) : use; if (mode && mode !== 'band' && use.length && !want.length) song.other = true; if (want.length) use = want;
  if (!use.length) return song;
  use.sort((a, b) => (a.k === 'b')-(b.k === 'b')); const gs = use.filter(p => p.k === 'g').length, bs = use.length-gs; let gi = 0, bi = 0;
  for (const p of use) p.name = p.k === 'g' ? 'ギター'+(gs > 1 ? ++gi : '') : 'ベース'+(bs > 1 ? ++bi : '');
  const m = use[0]; if (m.k === 'b') { song.k = 'b'; if (m.nl === 5) song.nl = 5; } if (use.length > 1) song.pn = m.name;
  // 歌詞の位置は、主のパートのマス数に合わせる
  song.bars = master.map((b, i) => { const o = { n: m.bars[i].n, q: b.q, ev: m.bars[i].ev }, k = o.n/b.n; if (m.bars[i].rest && !o.ev.length) o.rest = 1; if (b.sec) o.sec = b.sec; if (b.ly) o.ly = b.ly.sort((p, q) => p[0]-q[0]).map(x => [x[0]*k, x[1]]); if (b.mk) o.mk = b.mk; return o; });
  if (use.length > 1) song.px = use.slice(1).map(p => ({ name: p.name, k: p.k, ...(p.nl === 5 ? { nl: 5 } : {}), bars: p.bars.map(b => ({ n: b.n, ev: b.ev })) }));
  return song;
}
if (typeof module !== 'undefined') module.exports = { parsePdf };
