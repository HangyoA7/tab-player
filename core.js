// 曲データの計算だけをまとめた部品（画面と音には触らない）
//
// 曲: {id, title, sub, bpm, bars, sy, yt, at, ed, blank, dur, guess}
//   sy = 曲の音源との合わせ点 [[小節(0から), 秒], …]
// 小節: {n:マスの数, q:四分音符いくつ分, ev:[音], rest:1なら全休, sec:場面名, ly:[[マス,歌詞]], mk:[[マス,記号]]}
// 音: {t:マス, f:[1弦…6弦], k:伸ばし, pm:ブリッジミュート, b:チョーキング(半音の数), r:休符}
//   ba = 自分で直したベースの音（f は1弦から4弦までの4つ）。無ければ和音から自動で作る
//   曲の k='b' なら bars はベースの譜面（nl は弦の数。無ければ4）。px = ほかのパート [{name, k, nl, bars:[{n, ev}]}]、pn = bars の側のパート名
//   f の値は 数字=フレット / -1=x / null=弾かない
const Core = (() => {
  const TUNE = [64, 59, 55, 50, 45, 40], BASS = [43, 38, 33, 28], BASS5 = [...BASS, 23], EPS = 1e-6;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const clone = v => JSON.parse(JSON.stringify(v));
  const upper = (n, at) => { let a = 0, b = n; while (a < b) { const m = (a+b)>>1; if (at(m)) b = m; else a = m+1; } return a; };

  // 和音の根っこの音。いちばん低い音が5度の音なら、本当の根っこを探す
  function rootOf(f) {
    const p = f.map((v, i) => v === null || v < 0 ? null : TUNE[i]+v).filter(v => v !== null).sort((a, b) => a-b);
    if (p.length < 2) return null;
    const low = p[0], r = p.find(v => ((low-v)%12+12)%12 === 7);
    return r === undefined ? low : r;
  }

  // ベース画面用の譜面。直した小節(ba)はそのまま、ほかはギターの和音の根っこの音を4本の弦に置く
  function bassBars(bars) {
    let last = 3, hold = null;
    return bars.map(b => {
      if (b.ba) { hold = null; const o = { ...b, ev: b.ba }; delete o.rest; if (!b.ba.length) o.rest = 1; return o; }
      const ev = []; for (const e of b.ev) {
        if (e.r) { hold = null; ev.push({ t: e.t, r: 1 }); continue; }
        if (e.k) { if (hold) ev.push({ t: e.t, f: hold.slice(), k: 1 }); continue; }
        const r = rootOf(e.f); if (r === null) { hold = null; if (!(ev.length && ev[ev.length-1].r)) ev.push({ t: e.t, r: 1 }); continue; }
        const m = r >= 52 ? r-24 : r-12, c = BASS.map((o, s) => [m-o, s]).filter(x => x[0] >= 0 && x[0] <= 20).sort((x, y) => (x[0]+Math.abs(x[0]-last)*.5)-(y[0]+Math.abs(y[0]-last)*.5))[0]; if (!c) { hold = null; continue; }
        last = c[0]; hold = [null, null, null, null]; hold[c[1]] = c[0]; ev.push({ t: e.t, f: hold.slice(), ...(e.pm ? { pm: 1 } : {}) });
      }
      const o = { ...b, ev }; if (!ev.length) o.rest = 1; else delete o.rest; return o;
    });
  }

  // 小節を、時間順の「鳴らすもの」に並べる。位置の単位は四分音符
  function timeline(bars, o = {}) {
    const real = o.k === 'b', p = o.p || 0, start = [], notes = [], list = [], marks = []; let q = 0;
    bars.forEach((b, bi) => {
      start.push(q);
      if (b.rest && !b.ev.length) marks.push(q);
      b.ev.forEach((e, ei) => {
        const at = q+e.t/b.n*b.q;
        if (e.r) marks.push(at);
        else if (e.f) { notes.push({ y: real ? 'b' : 'g', q: at, bi, ei, e, p }); if (!e.k) marks.push(at); }
      });
      for (let i = 0; i < Math.round(b.q*2); i++) { list.push({ y: 'd', q: q+i/2, i }); if (i%2 === 0) list.push({ y: 'c', q: q+i/2, a: i === 0 }); }
      q += b.q;
    });
    marks.sort((a, b) => a-b);
    // 音の長さ = 次に弾く音か休符まで（伸ばしの記号は前の音につながる）
    for (const x of notes) {
      const i = upper(marks.length, m => marks[m] > x.q+EPS); x.end = i < marks.length ? marks[i] : q;
      if (real) { x.e.f.forEach((v, s) => { if (v === null) return; list.push(v < 0 ? { y: 'b', q: x.q, end: Math.min(x.end, x.q+.12), m: BASS5[s], pm: 1, e: x.e, p } : { y: 'b', q: x.q, end: x.end, m: BASS5[s]+v, pm: x.e.pm, e: x.e, p }); }); continue; }
      list.push(x); if (o.noBass) continue;
      const m = x.e.k || bars[x.bi].ba ? null : rootOf(x.e.f); if (m !== null) list.push({ y: 'b', q: x.q, end: x.end, m: m >= 52 ? m-24 : m-12, pm: x.e.pm });
    }
    // 自分で直したベースの小節は、その内容で鳴らす。自動のベースは、直した小節の手前で切る
    if (!real && !o.noBass && bars.some(b => b.ba)) {
      const mine = []; bars.forEach((b, i) => { if (!b.ba) return; const e = b.ba, a = start[i], z = a+b.q; mine.push(a); e.forEach((x, k) => { if (!x.f || x.k) return; const s = x.f.findIndex(v => v !== null && v >= 0); if (s < 0) return; let n = k+1; while (n < e.length && e[n].k) n++; list.push({ y: 'b', q: a+x.t/b.n*b.q, end: n < e.length ? a+e[n].t/b.n*b.q : z, m: BASS[s]+x.f[s], pm: x.pm }); }); });
      for (const x of list) if (x.y === 'b') { const i = upper(mine.length, k => mine[k] > x.q+EPS); if (i < mine.length) x.end = Math.min(x.end, mine[i]); }
    }
    order(list);
    return { start, notes, list, total: q };
  }
  const RANK = { g: 0, b: 1, d: 2, c: 3 }, order = list => list.sort((a, b) => a.q-b.q || RANK[a.y]-RANK[b.y]);

  /* パート。0 = bars、1〜 = px、'b' = ギターの和音から自動で作るベース（本物のベースが無いときだけ） */
  function partsOf(s) {
    const px = s.px || [], out = [{ i: 0, name: s.pn || (s.k === 'b' ? 'ベース' : 'ギター'), k: s.k || 'g', nl: s.k === 'b' ? s.nl || 4 : 6 }];
    px.forEach((p, i) => out.push({ i: i+1, name: p.name, k: p.k, nl: p.k === 'b' ? p.nl || 4 : 6 }));
    if (!out.some(p => p.k === 'b')) out.push({ i: 'b', name: 'ベース', k: 'b', nl: 4, auto: 1 });
    return out.sort((a, b) => (a.k === 'b')-(b.k === 'b'));   // ギター、ベースの順に並べる
  }
  // ほかのパートの小節。拍子・場面・歌詞は bars と同じものを使う
  const partBars = (s, i) => s.bars.map((m, b) => { const x = s.px[i-1].bars[b], o = { n: x.n, q: m.q, ev: x.ev }; if (!x.ev.length) o.rest = 1; if (m.sec) o.sec = m.sec; if (m.ly) o.ly = m.ly.map(y => [y[0]*x.n/m.n, y[1]]); return o; });
  const showBars = (s, i) => i === 'b' ? bassBars(s.bars) : i ? partBars(s, i) : s.bars;
  function songLine(s) {
    const P = partsOf(s), real = !P.some(p => p.auto), t = timeline(s.bars, { k: s.k, noBass: real }); if (P.length < 2 || !s.px) return t;
    for (const p of P) if (p.i && !p.auto) for (const x of timeline(partBars(s, p.i), { k: p.k, noBass: true, p: p.i }).list) if (x.y === 'g' || x.y === 'b') t.list.push(x);
    order(t.list); return t;
  }
  // 「ギター」「ベース」のような決まった名前は、同じ楽器が2つ以上あるときだけ番号を付ける
  function nameParts(s) {
    const L = [{ get name() { return s.pn || (s.k === 'b' ? 'ベース' : 'ギター'); }, set name(v) { s.pn = v; }, k: s.k || 'g' }, ...(s.px || [])];
    for (const [k, w] of [['g', 'ギター'], ['b', 'ベース']]) { const G = L.filter(p => (p.k || 'g') === k); G.forEach((p, i) => { if (/^(ギター|ベース)\s*\d*$/.test(p.name)) p.name = w+(G.length > 1 ? i+1 : ''); }); }
    if (!(s.px || []).length) { delete s.px; if (/^(ギター|ベース)$/.test(s.pn || '')) delete s.pn; } return s;
  }

  // 譜面の位置 ⇔ 音源の秒数
  function timeMap(start, bpm, sy) {
    const p = [];
    for (const x of (sy || []).filter(x => Array.isArray(x) && x[0] >= 0 && x[0] < start.length && Number.isFinite(x[1])).map(x => [start[x[0]], x[1]]).sort((a, b) => a[0]-b[0])) if (!p.length || x[0] > p[p.length-1][0]) p.push(x);
    if (!p.length) p.push([0, 0]);
    const m = []; for (let i = 0; i+1 < p.length; i++) m.push(Math.max(.02, (p[i+1][1]-p[i][1])/(p[i+1][0]-p[i][0])));
    if (!m.length) m.push(60/bpm);
    const at = (v, k) => { let i = 0; while (i < m.length-1 && v >= p[i+1][k]) i++; return i; };
    return { sec: q => { const i = at(q, 0); return p[i][1]+(q-p[i][0])*m[i]; }, q: s => { const i = at(s, 1); return p[i][0]+(s-p[i][1])/m[i]; }, slope: q => m[at(q, 0)] };
  }

  /* 壊れたデータが混ざっても落ちないように、読み込んだものは必ずここを通す */
  const int = (v, a, b, d) => { v = Math.round(Number(v)); return Number.isFinite(v) ? clamp(v, a, b) : d; };
  const str = (v, n) => typeof v === 'string' ? v.slice(0, n) : '';
  const marksOf = (v, len) => Array.isArray(v) ? v.filter(x => Array.isArray(x) && Number.isFinite(x[0]) && typeof x[1] === 'string' && x[1]).slice(0, 64).map(x => [clamp(x[0], -2, 40), x[1].slice(0, len)]) : [];
  function saneEv(ev, n, lines) {
    const out = [], seen = new Set();
    for (const e of Array.isArray(ev) ? ev : []) {
      if (!e || typeof e !== 'object') continue;
      const t = Number(e.t); if (!Number.isInteger(t) || t < 0 || t >= n || seen.has(t)) continue;
      if (e.r) { seen.add(t); out.push({ t, r: 1 }); continue; }
      if (!Array.isArray(e.f)) continue;
      const f = [0, 1, 2, 3, 4, 5].slice(0, lines).map(i => { const v = e.f[i]; return v === -1 || v === 'x' || v === 'X' ? -1 : Number.isInteger(v) && v >= 0 && v <= 27 ? v : null; });
      if (f.every(v => v === null)) continue;
      seen.add(t); const x = { t, f }; if (e.k) x.k = 1; if (e.pm) x.pm = 1; if (e.b) x.b = e.b === 1 ? 1 : 2; out.push(x);
    }
    out.sort((a, b) => a.t-b.t);
    return out;
  }
  function saneBar(b, lines = 6) {
    if (!b || typeof b !== 'object') return null;
    const o = { n: int(b.n, 1, 32, 8), q: int(b.q, 1, 12, 4) }; o.ev = saneEv(b.ev, o.n, lines); if (lines === 6 && Array.isArray(b.ba)) o.ba = saneEv(b.ba, o.n, 4);
    if (b.rest && !o.ev.length) o.rest = 1;
    const sec = str(b.sec, 30).trim(); if (sec) o.sec = sec;
    const ly = marksOf(b.ly, 20), mk = marksOf(b.mk, 10); if (ly.length) o.ly = ly; if (mk.length) o.mk = mk;
    return o;
  }
  function sane(s) {
    if (!s || typeof s !== 'object' || !/^[\w-]{1,60}$/.test(s.id || '') || !Array.isArray(s.bars)) return null;
    const nl = s.k === 'b' ? s.nl === 5 ? 5 : 4 : 6, bars = s.bars.slice(0, 3000).map(b => saneBar(b, nl)).filter(Boolean); if (!bars.length) return null;
    const bpm = Number(s.bpm), o = { id: s.id, title: str(s.title, 120) || '曲名なし', sub: str(s.sub, 60), bpm: bpm >= 20 && bpm <= 400 ? bpm : 120, bars };
    if (nl < 6) { o.k = 'b'; if (nl === 5) o.nl = 5; }
    const px = (Array.isArray(s.px) ? s.px : []).slice(0, 11).map(p => { if (!p || typeof p !== 'object' || !Array.isArray(p.bars)) return null; const b = p.k === 'b', l = b ? p.nl === 5 ? 5 : 4 : 6; return { name: str(p.name, 20).trim() || (b ? 'ベース' : 'ギター'), k: b ? 'b' : 'g', ...(l === 5 ? { nl: 5 } : {}), bars: bars.map((m, i) => { const x = p.bars[i] || {}, n = int(x.n, 1, 32, m.n); return { n, ev: saneEv(x.ev, n, l) }; }) }; }).filter(Boolean); if (px.length) o.px = px;
    if (str(s.pn, 20).trim()) o.pn = str(s.pn, 20).trim();
    const sy = Array.isArray(s.sy) ? s.sy.filter(x => Array.isArray(x) && Number.isInteger(x[0]) && x[0] >= 0 && x[0] < bars.length && Number.isFinite(x[1])).map(x => [x[0], x[1]]) : []; if (sy.length) o.sy = sy;
    if (str(s.yt, 300)) o.yt = str(s.yt, 300);
    const s2 = Array.isArray(s.s2) ? s.s2.filter(x => Array.isArray(x) && Number.isInteger(x[0]) && x[0] >= 0 && x[0] < bars.length && Number.isFinite(x[1])).map(x => [x[0], x[1]]) : []; if (s2.length) o.s2 = s2;   // 声なしの音源との合わせ点
    if (typeof s.ar === 'string') o.ar = s.ar.slice(0, 60);
    if (Array.isArray(s.cat)) o.cat = [...new Set(s.cat.map(x => str(x, 12).trim()).filter(Boolean))].slice(0, 6);
    for (const k of ['at', 'dur']) if (Number.isFinite(s[k]) && s[k] > 0) o[k] = s[k];
    for (const k of ['ed', 'blank', 'guess']) if (s[k]) o[k] = 1;
    return o;
  }

  /* 小さくまとめた形。1つの音は「マス＋6文字（1弦から。-は弾かない、xはミュート、aは10）＋記号」 */
  const C = '0123456789abcdefghijklmnopqr', B = '0123456789abcdefghijklmnopqrstuvwxyz';
  const packEv = ev => ev.map(e => B[e.t]+(e.r ? '~' : e.f.map(v => v === null ? '-' : v < 0 ? 'x' : C[v]).join('')+(e.k ? 'k' : '')+(e.pm ? 'p' : '')+(e.b ? 'b'+e.b : ''))).join(','), packBar = b => { const a = [b.n, b.q, b.rest && !b.ev.length ? '*' : packEv(b.ev)]; const x = [b.sec, b.ly, b.mk, b.ba && packEv(b.ba)]; while (x.length && (x[x.length-1] === undefined)) x.pop(); for (const v of x) a.push(v === undefined ? 0 : v); return a; };
  const RE = [4, 5, 6].map(l => new RegExp(`^([0-9a-z])(~|[-x0-9a-r]{${l}})(k?)(p?)(?:b([12]))?$`));
  const openEv = (v, l) => v ? v.split(',').map(s => { const m = RE[l-4].exec(s); if (!m) return null; const t = B.indexOf(m[1]); return m[2] === '~' ? { t, r: 1 } : { t, f: [...m[2]].map(c => c === '-' ? null : c === 'x' ? -1 : C.indexOf(c)), k: m[3], pm: m[4], b: m[5] ? +m[5] : 0 }; }).filter(Boolean) : [], openBar = (a, l) => ({ n: a[0], q: a[1], rest: a[2] === '*' ? 1 : 0, ev: a[2] !== '*' ? openEv(a[2], l) : [], ba: typeof a[6] === 'string' ? openEv(a[6], 4) : null, sec: a[3] || '', ly: a[4] || null, mk: a[5] || null });
  const linesOf = p => p.k === 'b' ? p.nl === 5 ? 5 : 4 : 6;
  const pack = s => { const o = { ...s, v: 2, bars: s.bars.map(packBar) }; if (s.px) o.px = s.px.map(p => ({ ...p, bars: p.bars.map(b => [b.n, packEv(b.ev)]) })); return JSON.stringify(o); };
  const unpack = j => { const o = typeof j === 'string' ? JSON.parse(j) : j; if (!o || !Array.isArray(o.bars)) return null; const px = Array.isArray(o.px) ? o.px.map(p => p && Array.isArray(p.bars) ? { ...p, bars: p.bars.map(b => Array.isArray(b) ? { n: b[0], ev: openEv(b[1], linesOf(p)) } : b) } : null) : undefined; return sane({ ...o, px, bars: o.bars.map(b => Array.isArray(b) ? openBar(b, linesOf(o)) : b) }); };

  /* 画像から読み取った小節。番号が書いてあれば番号で、なければ丸ごと同じときだけ重なりとみなす */
  function readBar(b, lines = 6) {
    if (!b || typeof b !== 'object') return null;
    const o = saneBar({ ...b, ev: (Array.isArray(b.ev) ? b.ev : []).map(e => e && typeof e === 'object' ? { t: e.t, f: e.f, r: e.rest, k: e.tie, pm: e.pm } : null) }, lines); if (!o) return null;
    if (!o.ev.length) o.rest = 1;
    if (Number.isInteger(b.no) && b.no > 0 && b.no < 3000) o.no = b.no;
    return o;
  }
  function joinBars(all, add) {
    const have = new Set(all.map(b => b.no).filter(Boolean)), key = b => JSON.stringify([b.n, b.q, b.ev]);
    if (add.some(b => b.no)) return all.concat(add.filter(b => !b.no || !have.has(b.no)));
    if (add.length > 1 && add.length <= all.length && add.every((b, i) => key(b) === key(all[all.length-add.length+i]))) return all;
    return all.concat(add);
  }
  // 8分音符のマス ⇔ 16分音符のマス。細かい音があって戻せないときは null
  function regrid(b, n) {
    const k = n/b.n, o = clone(b); if (k === 1) return o;
    if (k < 1 && [...b.ev, ...(b.ba || [])].some(e => !Number.isInteger(e.t*k))) return null;
    o.n = n; for (const e of [...o.ev, ...(o.ba || [])]) e.t *= k; for (const x of [...(o.ly || []), ...(o.mk || [])]) x[0] *= k; return o;
  }
  return { TUNE, BASS, BASS5, bassBars, partsOf, showBars, songLine, nameParts, linesOf, EPS, clamp, clone, upper, rootOf, timeline, timeMap, saneBar, sane, pack, unpack, readBar, joinBars, regrid };
})();
if (typeof module !== 'undefined') module.exports = Core;
