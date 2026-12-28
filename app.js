(() => {
'use strict';
const $ = id => document.getElementById(id), { clamp, clone, EPS } = Core;
const PDFJS = 'pdfjs/';
const el = (tag, text, props) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; return Object.assign(n, props || {}); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const newId = () => 's'+Date.now().toString(36)+Math.random().toString(36).slice(2, 6);

/* ================ 動作の記録（止まったときに原因を調べるため） ================ */
let logs = []; try { const v = JSON.parse(localStorage.getItem('tab.log') || '[]'); if (Array.isArray(v)) logs = v.map(String); } catch {}
function log(s, e) {
  const d = new Date(); logs.push(`${d.getMonth()+1}/${d.getDate()} ${d.toTimeString().slice(0, 8)} ${s}${e ? '：'+[e.name, e.code, e.message].filter(Boolean).join(' ').slice(0, 200) : ''}`);
  logs = logs.slice(-300); try { localStorage.setItem('tab.log', JSON.stringify(logs)); } catch {}
}
addEventListener('error', e => log(`エラー ${(e.filename || '').split('/').pop()}:${e.lineno || 0} ${e.message || ''}`));
addEventListener('unhandledrejection', e => log('エラー（処理の途中）', e.reason));

/* ================ 設定 ================ */
const S = (() => {
  let o = {}; try { o = JSON.parse(localStorage.getItem('tab.set') || '{}') || {}; } catch {}
  const obj = v => v && typeof v === 'object' ? v : {};
  const s = { song: 'renshu', rate: 1, size: 1, follow: true, neck: true, count: true, up: false, tone: 'dist', lag: 0, last: null, awake: true, awakeNg: false, neckL: false, lyric: true, secs: true, speed: true, vid: true, bare: false, mode: 'auto', part: 'g', ...obj(o) }; if (s.part !== 'b') s.part = 'g';
  s.vol = { gtr: .8, oth: .4, bass: .6, drum: .5, click: 0, ...obj(o.vol) }; s.volB = { gtr: .25, oth: .2, bass: 1, drum: .5, click: 0, ...obj(o.volB) }; s.volM = { med: 1, gtr: 0, oth: 0, bass: 0, drum: 0, click: 0, ...obj(o.volM) }; s.synced = obj(o.synced); s.gone = obj(o.gone); s.col = obj(o.col); s.hits = obj(o.hits); s.novo = obj(o.novo); s.parts = obj(o.parts); s.hist = Array.isArray(o.hist) ? o.hist.filter(x => typeof x === 'string').slice(0, 12) : [];
  s.rate = clamp(+s.rate || 1, .1, 2); s.size = [.8, 1, 1.25, 1.6].includes(+s.size) ? +s.size : 1; s.lag = clamp(+s.lag || 0, 0, .4); if (s.tone !== 'clean') s.tone = 'dist';
  return s;
})();
const saveS = () => { try { localStorage.setItem('tab.set', JSON.stringify(S)); } catch {} };

/* ================ 端末の中への保存 ================ */
let dbp = null;
function openDb() {
  if (!dbp) dbp = new Promise(ok => { try {
    const r = indexedDB.open('tabplayer', 1); r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('kv')) r.result.createObjectStore('kv'); };
    r.onsuccess = () => { const d = r.result; d.onclose = () => { dbp = null; }; d.onversionchange = () => { d.close(); dbp = null; }; ok(d); }; r.onerror = () => { log('端末の保存場所を開けません', r.error); ok(null); };
  } catch (e) { log('端末の保存場所を使えません', e); ok(null); } });
  return dbp;
}
async function kvTry(mode, f) {
  for (let i = 0; ; i++) {
    const d = await openDb(); if (!d) return { ok: false };
    try { return { ok: true, v: await new Promise((ok, ng) => { const t = d.transaction('kv', mode), q = f(t.objectStore('kv')); t.oncomplete = () => ok(q && q.result); t.onerror = () => ng(t.error); t.onabort = () => ng(t.error || new Error('保存が中断されました')); }) }; }
    catch (e) { if (i || /DataClone|Quota/.test(e && e.name)) { log('端末への保存に失敗', e); return { ok: false, e }; } dbp = null; } // iPadは裏に回ると保存場所との接続を切ることがあるので、一度だけつなぎ直す
  }
}
// 保存場所が返事をしなくても、画面が固まらないように時間を区切る
const kv = (mode, f, ms = 8000) => Promise.race([kvTry(mode, f), wait(ms).then(() => ({ ok: false, late: true }))]);
const kget = k => kv('readonly', s => s.get(k)).then(r => r.v), kput = (k, v, ms) => kv('readwrite', s => s.put(v, k), ms).then(r => r.ok), kdel = k => kv('readwrite', s => s.delete(k)).then(r => r.ok);
async function saveMedia(id, f, kind = 'media:') {
  if (f.size > 600e6) return false;
  if (await kput(kind+id, f, 120000)) return true;
  if (f.size > 100e6) return false;
  try { return await kput(kind+id, { b: await f.arrayBuffer(), t: f.type, n: f.name }, 120000); } catch (e) { log('音源の保存に失敗', e); return false; }
}
async function loadMedia(id, kind = 'media:') { const r = await kget(kind+id); if (!r) return null; if (r instanceof Blob) return r; return r.b ? new File([r.b], r.n || 'media', { type: r.t }) : null; }

/* ================ 別の端末との共有（アーティファクトの保存場所） ================ */
let cloud = null, songs = {}, builtin = [], song = null, stale = null, warned = false; const cq = {};
function share(id, now) { if (!cloud) return; const c = cq[id] || (cq[id] = {}); clearTimeout(c.t); if (now) shareNow(id); else c.t = setTimeout(() => shareNow(id), 700); }
async function shareNow(id) {
  const c = cq[id]; if (!c || !cloud) return; clearTimeout(c.t); if (c.busy) { c.again = true; return; } c.busy = true;
  try {
    const s = songs[id], ref = cloud.doc('songs/'+id);
    if (s) { const json = Core.pack(s); if (new Blob([JSON.stringify(json)]).size > 250000) log(`${s.title}は大きすぎるので、別の端末とは共有しません`); else { await ref.set({ json, at: s.at || 1 }); S.synced[id] = s.at || 1; } }
    else { await ref.delete(); delete S.synced[id]; }
    c.fail = 0; saveS();
  } catch (e) { log('別の端末との共有に失敗', e); if (e && e.code === 'unavailable' && !c.fail) { c.fail = 1; c.t = setTimeout(() => shareNow(id), 2000+Math.random()*2000); } }
  c.busy = false; if (c.again) { c.again = false; shareNow(id); }
}
let syncing = false, syncedAt = 0;
async function syncAll() {
  if (!cloud || syncing) return; syncing = true;
  try {
    const sn = await cloud.collection('songs').get(), seen = new Set(), sure = !(sn.metadata && sn.metadata.fromCache);
    for (const d of sn.docs) {
      seen.add(d.id); let v = null; const raw = d.data(); try { v = Core.unpack(raw.json); } catch (e) { log('共有された譜面を読めません '+d.id, e); }
      if (!v || v.id !== d.id) continue; v.at = +raw.at || 1; const mine = songs[v.id];
      if (S.gone[v.id] >= v.at) { share(v.id); continue; }                       // この端末で消した曲
      if (!mine || (mine.at || 0) < v.at) { songs[v.id] = v; S.synced[v.id] = v.at; await kput('song:'+v.id, v); if (song && song.id === v.id) refresh(v.id); }
      else if (mine.at > v.at) share(v.id); else S.synced[v.id] = v.at;
    }
    if (sure) for (const id of Object.keys(songs)) if (!seen.has(id)) {
      if (S.synced[id] && S.synced[id] === songs[id].at) { delete songs[id]; delete S.synced[id]; await kdel('song:'+id); await kdel('orig:'+id); if (song && song.id === id) refresh(id); } // 別の端末で消した曲
      else share(id);
    }
    syncedAt = Date.now(); saveS();
  } catch (e) { log('別の端末との共有を読めません', e); }
  syncing = false;
}
// 別の端末で変わった曲を開き直す。再生中や設定中は、終わってから行う
function refresh(id) {
  if (playing || document.querySelector('dialog[open]') || !$('syncbar').hidden || pick) { stale = id; return; }
  stale = null; if (!song || song.id !== id) return; log('別の端末の変更を反映 '+id); openSong(id, { pos, loop });
}
const settle = () => { if (stale) refresh(stale); };

async function saveSong(s) {
  if (stale === s.id && songs[s.id]) { const o = clone(songs[s.id]); o.id = newId(); o.title += '（別の端末の版）'; songs[o.id] = o; kput('song:'+o.id, o); share(o.id); stale = null; }
  s.at = Math.max(Date.now(), (s.at || 0)+1); delete S.gone[s.id]; songs[s.id] = clone(s); share(s.id);
  const ok = await kput('song:'+s.id, songs[s.id]);
  if (!ok && !cloud && !warned) { warned = true; hint('この画面では保存できません。閉じると、直した内容は消えます。', 8000); }
  return ok;
}
async function removeSong(id) { delete songs[id]; delete S.parts[id]; S.gone[id] = Date.now(); saveS(); share(id); await kdel('song:'+id); await kdel('orig:'+id); await kdel('media:'+id); await kdel('novo:'+id); }

/* ================ 音 ================ */
let wasHidden = false, snd = null, med = null, medUrl = '', volFixed = false;
let perf = false;   // 音の仕組みの時計が止まったときに、かわりの時計で続けるか
const now = () => perf ? performance.now()/1000 : snd.ac.currentTime, vols = () => med ? S.volM : cur.k === 'b' ? S.volB : S.vol;
let cur = { i: 0, name: 'ギター', k: 'g', nl: 6 };   // 今見ているパート（Core.partsOf の1つ）
function audio() {
  if (snd && (snd.ac.state === 'closed' || snd.ac.state === 'interrupted' || (wasHidden && snd.ac.state !== 'running'))) resetAudio();   // 着信や画面の切り替えのあとは、作り直すほうが確実
  wasHidden = false;
  if (!snd) {
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}   // iPadの消音モードでも鳴らす
    snd = Snd.create(new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' }));
  }
  if (snd.ac.state !== 'running') { const p = snd.ac.resume(); if (p && p.catch) p.catch(e => log('音を始められません', e)); }
  if (song && song.px && song.px.some(p => p.k === 'g')) snd.ready();
  keepOn(); applyVol(); return snd;
}
// iPhoneの消音モードでは、計算で作った音だけが消される。無音の曲を一緒に流すと「音楽の再生」と見なされて鳴る。
let keep_ = null, keepWant = false, keepT = 0, keepTry = 0, silentUrl = '';
function silent() {
  if (silentUrl) return silentUrl; const n = 88200, b = new ArrayBuffer(44+n*2), v = new DataView(b), w = (o, t) => { for (let i = 0; i < 4; i++) v.setUint8(o+i, t.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36+n*2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 44100, true); v.setUint32(28, 88200, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n*2, true);
  return silentUrl = URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
}
const keepPlay = () => { const p = keep_.play(); if (p && p.catch) p.catch(e => { if (e.name !== 'AbortError') log('音を通す部品を始められません', e); }); };
function keepOn() {
  clearTimeout(keepT); if (med) { keepOff(); return; }   // 曲の音源があるときは、音源が同じ役目をする
  if (!keep_) {
    keep_ = el('audio', undefined, { className: 'hid', title: 'TAB譜プレーヤー' }); keep_.setAttribute('aria-hidden', 'true'); document.body.append(keep_);
    keep_.src = silent(); keep_.loop = true;
    keep_.onpause = () => { if (!keepWant || !playing || document.hidden || keepTry++ > 3) return; if (awake && !awake.paused) { S.awakeNg = true; saveS(); awakeOff(); log('画面を消さないための動画が音とぶつかったので、使うのをやめた'); } keepPlay(); };
  }
  keepWant = true; keepTry = 0; if (keep_.paused) keepPlay();
}
function keepOff() { clearTimeout(keepT); keepWant = false; if (keep_ && !keep_.paused) keep_.pause(); }
const keepLater = () => { clearTimeout(keepT); keepT = setTimeout(() => { if (!playing) keepOff(); }, 2000); };   // 余韻が切れないよう、少し待って止める
function resetAudio() { if (!snd) return; const a = snd.ac; snd = null; try { a.close().catch(() => {}); } catch {} }
// want = 曲の音源を鳴らしたいか。止めた直後に勝手に鳴り直すブラウザがあるので、アプリの側で覚えておく
let want = false;
function applyVol() { const v = vols(); if (snd) snd.volume(v); if (med) { med.volume = clamp(v.med, 0, 1); med.muted = v.med === 0 || !want || priming; } }
function quiet() { want = false; if (med && !med.paused) med.pause(); }

/* ================ 再生 ================ */
// 時計は「区間」のつながり。区間 {from:いつから, t:時刻, q:そのときの位置, d:1拍の秒数, hold:t まで待つ, r:この区間からの速さ}
let T = { start: [0], notes: [], list: [], total: 1 }, map = Core.timeMap([0], 120, []);
let playing = false, pos = 0, segs = [], idx = 0, fresh = true, timer = 0, loop = null, medOn = false, medAt = 0, token = 0, priming = false, okAt = 0, seenT = -1, counted = false, medWant = -1, clash = false, startAt = 0, triedAt = 0;
const LS = () => loop ? T.start[loop[0]] : 0, LE = () => loop ? barEnd(loop[1]) : T.total;
const barEnd = i => i+1 < T.start.length ? T.start[i+1] : T.total;
const barAt = q => Math.max(0, Core.upper(T.start.length, i => T.start[i] > q+EPS)-1);
const idxFrom = q => Core.upper(T.list.length, i => T.list[i].q >= q-EPS), idxAfter = q => Core.upper(T.list.length, i => T.list[i].q > q+EPS);
const beat = (q, r = S.rate) => (med ? map.slope(q) : 60/song.bpm)/r;
const segAt = t => { let s = segs[0]; for (const x of segs) if (x.from <= t) s = x; return s; };
const posAt = t => { const s = segAt(t); return clamp(s.hold && t < s.t ? s.q : s.q+(t-s.t)/s.d, 0, T.total); };
const waiting = t => { const s = segAt(t); return !!s.hold && t < s.t; };
const counting = () => playing && counted && waiting(now());   // 「1、2、3、4」と数えている間
// 音源の終わり。開いた直後は長さが0や見当違いのことがあるので、実際に終わった場所も覚えておく
let medStop = Infinity; const mediaEnd = () => Math.min(med && med.duration > 0 && Number.isFinite(med.duration) ? med.duration : Infinity, medStop);

function halt() {
  if (playing) { const n = now(); practice(n); pos = posAt(n); } playing = false; gRef = null; clearInterval(timer); medOn = false; token++;
  quiet(); if (snd) snd.hush();
}
function stop() { const was = playing; halt(); keepLater(); if (!was) { ui(); return; } remember(); wake(false); ui(); settle(); gSave(true); }
function finish() { if (gRef && !gRef.w) gBar(); stop(); pos = LS(); draw('show'); ui(); }
function fail(msg, rebuild) { log('再生を止めた '+msg); stop(); if (rebuild) resetAudio(); hint(msg, 6000); }

function play(q = pos, count = S.count) {
  try { audio(); } catch (e) { log('音の準備ができません', e); hint('この画面では音を出せませんでした。ページを開き直してください。', 8000); return; }
  halt(); perf = clash = false;
  if (loop && (q < LS()-EPS || q >= LE()-EPS)) q = LS(); else if (!loop && q >= T.total-EPS) q = 0;
  const n = now(), d = beat(q); let t = n+.1;
  if (count) { for (let i = 0; i < 4; i++) snd.click(t+i*d, i === 0, 1, true); t += 4*d; }
  counted = count; pos = q; segs = [{ from: -1e9, t, q, d, hold: true }]; idx = idxFrom(q); fresh = true; playing = true; okAt = startAt = performance.now(); triedAt = 0; seenT = -1;
  if (med) {
    med.defaultPlaybackRate = med.playbackRate = S.rate; const s = map.sec(q);
    if (!count && s >= 0 && s < mediaEnd()-.1) startMedia(s); else prime();
  }
  timer = setInterval(tick, 25); tick(); kick(); ui(); wake(true);
}
// iPadは、指で押した瞬間に一度鳴らしておかないと、あとから自動で鳴らせない
function prime() {
  const k = token, m = med; want = priming = true; applyVol(); const p = m.play();
  const end = () => { priming = false; if (m === med) { if (k === token && !medOn) quiet(); applyVol(); } };
  if (p && p.then) p.then(end, e => { if (e.name !== 'AbortError') log('音源の準備', e); end(); }); else end();
}
function startMedia(s) {
  token++; medOn = true; medAt = performance.now(); priming = false; want = true; medWant = s; const m = med, k = token; applyVol(); m.playbackRate = S.rate; if (Math.abs(m.currentTime-s) > .004) m.currentTime = s;
  if (m.paused) { const p = m.play(); if (p && p.catch) p.catch(e => { if (e.name === 'AbortError' || k !== token) return; fail(e.name === 'NotAllowedError' ? '音源を鳴らせませんでした。もう一度、再生を押してください。' : 'この音源は再生できませんでした。別の形式のファイルで試してください。'); log('音源を再生できません', e); }); }
}
function tick() {
  if (!playing) return;
  try {
    if (!perf) {
      const a = snd.ac, p = performance.now(), run = a.state === 'running';
      if (run && a.currentTime !== seenT) { seenT = a.currentTime; okAt = p; if (clash) { clash = false; S.awakeNg = true; saveS(); log('画面を消さないための動画が音とぶつかったので、使うのをやめた'); } }
      else if (med && p-okAt > 400) { // 音源があれば、アプリの音が止まっていても続けられる
        const gap = p/1000-a.currentTime; for (const s of segs) { s.t += gap; if (s.from > -1e8) s.from += gap; } perf = true; log('音の時計が止まったので、別の時計で続けた');
      } else if (!run) {
        if (p-okAt > 1500 && p-triedAt > 1000) { triedAt = p; if (awake && !awake.paused) { clash = okAt-startAt < 1000; awake.pause(); } const r = a.resume(); if (r && r.catch) r.catch(() => {}); }   // 着信のあとなど。鳴り始めてすぐ止まったなら、裏の動画のせいかもしれない
        if (p-okAt > 3000) fail('音が止まりました。もう一度、再生を押してください。', true); return;
      } else if (p-okAt > 2000) { fail('音の準備をやり直しました。もう一度、再生を押してください。', true); return; }
    }
    const n = now();
    while (segs.length > 1 && segs[1].from <= n-1) segs.shift();
    const cur = segAt(n); if (cur.r) { if (cur.r !== S.rate) { S.rate = cur.r; rateUi(); saveS(); } cur.r = 0; }
    practice(n);
    if (med) { mediaTick(n); if (!playing) return; }
    for (let g = 0; g < 800; g++) {
      const e = T.list[idx], le = LE(), s = segs[segs.length-1];
      if (!e || e.q >= le-EPS) {
        if (med) break; const t = s.t+(le-s.q)*s.d; if (t > n+.15) break;
        if (!loop) { if (n >= t) finish(); break; }
        const r = faster(), q = LS(); segs.push({ from: t, t, q, d: beat(q, r), r }); idx = idxFrom(q); fresh = true; continue;
      }
      const t = s.t+(e.q-s.q)*s.d; if (t > n+.15) break; idx++; if (t > n-.12 && !perf) fire(e, Math.max(t, n), s.d, le);
    }
  } catch (e) { log('再生中の問題', e); fail('再生中に問題が起きたので止めました。'); }
}
const faster = () => S.up && S.rate < 1 ? Math.min(1, Math.round((S.rate+.05)*100)/100) : S.rate;
function mediaTick(n) {
  const end = mediaEnd();
  if (!medOn) { const s = map.sec(posAt(n)); if (!waiting(n) && s >= 0 && s < end-.1) startMedia(s); }
  else if (med.ended) { medOn = want = false; if (med.currentTime > 1) medStop = med.currentTime; }
  else if (med.paused) { if (performance.now()-medAt > 900) { stop(); hint('曲の音源が止まったので、再生を止めました。', 4000); return; } }
  else if (medWant >= 0 && med.readyState > 0) { const w = medWant; medWant = -1; if (Math.abs(med.currentTime-w) > 1.5) { log('音源の頭出しをやり直した'); med.currentTime = w; } }   // 読み込み前に指定した位置を忘れる端末がある
  else if (!med.seeking && med.readyState > 2) {
    // 音源の時刻の知らせ方は、遅い再生ほど粗くなる。ずれは曲の中の秒数で判断する
    const h = posAt(n), m = clamp(map.q(med.currentTime), 0, T.total), d = beat(m), off = Math.abs(m-h)*map.slope(m);
    if (off > .2) { snd.hush(); segs = [{ from: -1e9, t: n, q: m, d }]; idx = idxAfter(m); }
    else if (off > .03 || Math.abs(segAt(n).d-d) > 1e-6) segs = [{ from: -1e9, t: n, q: off > .03 ? m : h, d }];
  }
  if (posAt(n) < LE()-1e-3) return;
  if (!loop) { finish(); return; }
  const r = faster(); if (r !== S.rate) { S.rate = r; med.defaultPlaybackRate = med.playbackRate = r; rateUi(); saveS(); }
  const q = LS(), s = map.sec(q); snd.hush(); segs = [{ from: -1e9, t: n, q, d: beat(q) }]; idx = idxFrom(q); fresh = true;
  if (s >= 0 && s < end-.1) startMedia(s); else { medOn = false; token++; quiet(); }
}
function fire(e, t, d, le) {
  const v = vols(), len = (Math.min(e.end, le)-e.q)*d;
  // 伸ばしの音は、そこから弾き始めたときだけ鳴らす（パートごとに見る）
  const held = e.e && e.e.k && fresh !== true && fresh.has(e.p); if (e.e) { if (fresh === true) fresh = new Set(); fresh.add(e.p); }
  if (e.y === 'g') { const oth = e.p !== (cur.k === 'g' ? cur.i : lead); if (!held && v[oth ? 'oth' : 'gtr'] > 0) snd.guitar(e.e, t, len, S.tone, oth); }
  else if (e.y === 'b') { if (!held && v.bass > 0) snd.bass(e.m, t, len, e.pm); }
  else if (e.y === 'd') { if (v.drum > 0) snd.drum(e.i, t); }
  else if (v.click > 0) snd.click(t, e.a, 1);
}
// 再生したまま、いまの位置から時計を作り直す（速さや範囲を変えたとき）
function retime() {
  const n = now(), q = posAt(n);
  if (waiting(n)) { snd.hush(n); segs[0].d = beat(q); idx = idxFrom(q); fresh = true; tick(); return; }   // 鳴り始める直前
  snd.hush(n); segs = [...segs.filter(s => s.from <= n).slice(-2), { from: n, t: n, q, d: beat(q) }]; idx = idxAfter(q);
  tick();   // すぐに予約し直す。次の番まで待つと、続けて変えたときに音が抜ける
}
function setRate(r) {
  r = Math.round(clamp(+r || 1, .1, 2)*100)/100; const was = S.rate; S.rate = r; rateUi(); if (r === was) return; saveS();
  if (!playing) return; if (counting()) { play(pos, true); return; }
  if (med) med.defaultPlaybackRate = med.playbackRate = r; retime();
}
function seek(q, how) { q = clamp(q, 0, T.total); if (playing) play(q, counting()); else { pos = q; remember(); draw(how || 'show'); ui(); } }

/* 再生中に画面が消えないようにする。ブラウザの機能が使えない場所では、音のない小さな動画を見えない所で流す */
const AWAKE = 'data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAgfbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAD6AAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwAAAtR0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAD6AAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAEAAAABAAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAA+gAAAAAAABAAAAAAJMbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAABAABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAAB921pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAbdzdGJsAAAAt3N0c2QAAAAAAAAAAQAAAKdhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAEAAQABIAAAASAAAAAAAAAABFUxhdmM2MC4zMS4xMDIgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAALWF2Y0MBQsAe/+EAFmdCwB7aEJsBEAAAAwAQAAADAIDxYuoBAARozjyAAAAAEHBhc3AAAAABAAAAAQAAABRidHJ0AAAAAAAABtYAAAbWAAAAGHN0dHMAAAAAAAAAAQAAABAAABAAAAAAIHN0c3MAAAAAAAAABAAAAAEAAAAFAAAACQAAAA0AAAAcc3RzYwAAAAAAAAABAAAAAQAAAAEAAAABAAAAVHN0c3oAAAAAAAAAAAAAABAAAAKZAAAACgAAAAoAAAAKAAAAHgAAAAoAAAAKAAAACgAAAB4AAAAKAAAACgAAAAoAAAAeAAAACgAAAAoAAAAKAAAAUHN0Y28AAAAAAAAAEAAACGQAAAsVAAALMwAAC1UAAAtzAAALpQAAC8cAAAvlAAAMBwAADDkAAAxXAAAMeQAADJcAAAzJAAAM6wAADQkAAAR1dHJhawAAAFx0a2hkAAAAAwAAAAAAAAAAAAAAAgAAAAAAAA+gAAAAAAAAAAAAAAABAQAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAJGVkdHMAAAAcZWxzdAAAAAAAAAABAAAPoAAABAAAAQAAAAAD7W1kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAAAViIAAVyIVcQAAAAAAC1oZGxyAAAAAAAAAABzb3VuAAAAAAAAAAAAAAAAU291bmRIYW5kbGVyAAAAA5htaW5mAAAAEHNtaGQAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAA1xzdGJsAAAAfnN0c2QAAAAAAAAAAQAAAG5tcDRhAAAAAAAAAAEAAAAAAAAAAAABABAAAAAAViIAAAAAADZlc2RzAAAAAAOAgIAlAAIABICAgBdAFQAAAAAAH0AAAALZBYCAgAUTiFblAAaAgIABAgAAABRidHJ0AAAAAAAAH0AAAALZAAAAIHN0dHMAAAAAAAAAAgAAAFcAAAQAAAAAAQAAAIgAAAC4c3RzYwAAAAAAAAAOAAAAAQAAAAEAAAABAAAAAgAAAAYAAAABAAAAAwAAAAUAAAABAAAABAAAAAYAAAABAAAABQAAAAUAAAABAAAABwAAAAYAAAABAAAACAAAAAUAAAABAAAACQAAAAYAAAABAAAACgAAAAUAAAABAAAADAAAAAYAAAABAAAADQAAAAUAAAABAAAADwAAAAYAAAABAAAAEAAAAAUAAAABAAAAEQAAAAYAAAABAAABdHN0c3oAAAAAAAAAAAAAAFgAAAAVAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAAVHN0Y28AAAAAAAAAEQAACE8AAAr9AAALHwAACz0AAAtfAAALkQAAC68AAAvRAAAL7wAADCUAAAxDAAAMYQAADIMAAAy1AAAM0wAADPUAAA0TAAAAGnNncGQBAAAAcm9sbAAAAAIAAAAB//8AAAAcc2JncAAAAAByb2xsAAAAAQAAAFgAAAABAAAAYnVkdGEAAABabWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAtaWxzdAAAACWpdG9vAAAAHWRhdGEAAAABAAAAAExhdmY2MC4xNi4xMDEAAAAIZnJlZQAABORtZGF03gIATGF2YzYwLjMxLjEwMgACMEAOAAACdwYF//9z3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE2NCByMzEwOCAzMWUxOWY5IC0gSC4yNjQvTVBFRy00IEFWQyBjb2RlYyAtIENvcHlsZWZ0IDIwMDMtMjAyMyAtIGh0dHA6Ly93d3cudmlkZW9sYW4ub3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTAgcmVmPTEgZGVibG9jaz0xOjA6MCBhbmFseXNlPTB4MToweDEgbWU9aGV4IHN1Ym1lPTIgcHN5PTEgcHN5X3JkPTEuMDA6MC4wMCBtaXhlZF9yZWY9MCBtZV9yYW5nZT0xNiBjaHJvbWFfbWU9MSB0cmVsbGlzPTAgOHg4ZGN0PTAgY3FtPTAgZGVhZHpvbmU9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9tYV9xcF9vZmZzZXQ9MCB0aHJlYWRzPTIgbG9va2FoZWFkX3RocmVhZHM9MSBzbGljZWRfdGhyZWFkcz0wIG5yPTAgZGVjaW1hdGU9MSBpbnRlcmxhY2VkPTAgYmx1cmF5X2NvbXBhdD0wIHN0aXRjaGFibGU9MSBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MCB3ZWlnaHRwPTAga2V5aW50PTQga2V5aW50X21pbj0xIHNjZW5lY3V0PTQwIGludHJhX3JlZnJlc2g9MCByY19sb29rYWhlYWQ9NCByYz1jcmYgbWJ0cmVlPTEgY3JmPTIzLjAgcWNvbXA9MC42MCBxcG1pbj0wIHFwbWF4PTY5IHFwc3RlcD00IGlwX3JhdGlvPTEuNDAgYXE9MToxLjAwAIAAAAAaZYiEBX///w9FAAEvvycnJ1111111111114ABGCAHARggBwEYIAcBGCAHARggBwEYIAcAAAAGQZogFfCMARggBwEYIAcBGCAHARggBwEYIAcAAAAGQZpAFfCMARggBwEYIAcBGCAHARggBwEYIAcBGCAHAAAABkGaYBXwjAEYIAcBGCAHARggBwEYIAcBGCAHAAAAGmWIggF////D0UAAT3/JycnXXXXXXXXXXXXgARggBwEYIAcBGCAHARggBwEYIAcAAAAGQZogFfCMARggBwEYIAcBGCAHARggBwEYIAcBGCAHAAAABkGaQBXwjAEYIAcBGCAHARggBwEYIAcBGCAHAAAABkGaYBXwjAEYIAcBGCAHARggBwEYIAcBGCAHARggBwAAABpliIQGP///D0UAAULfJycnXXXXXXXXXXXXgAEYIAcBGCAHARggBwEYIAcBGCAHAAAABkGaIBXwjAEYIAcBGCAHARggBwEYIAcBGCAHAAAABkGaQBXwjAEYIAcBGCAHARggBwEYIAcBGCAHARggBwAAAAZBmmAV8IwBGCAHARggBwEYIAcBGCAHARggBwAAABpliIIBj///w9FAAFC3ycnJ1111111111114AEYIAcBGCAHARggBwEYIAcBGCAHAAAABkGaIBXwjAEYIAcBGCAHARggBwEYIAcBGCAHARggBwAAAAZBmkAU8IwBGCAHARggBwEYIAcBGCAHARggBwAAAAZBmmAT8IwBGCAHARggBwEYIAcBGCAHARggBwEYIAc=';
let awake = null, lock = null, lockNg = !navigator.wakeLock, lockWant = false, lockBusy = false;
function awakeOn() {
  if (!S.awake || S.awakeNg || med || lock) return;   // 曲の音源があるときは、音源のほうが止められてしまうので使わない
  if (!awake) {
    awake = el('video', undefined, { playsInline: true, className: 'hid', title: 'TAB譜プレーヤー' }); awake.setAttribute('playsinline', ''); awake.setAttribute('aria-hidden', 'true'); awake.src = AWAKE;
    awake.ontimeupdate = () => { if (awake.currentTime > 3) awake.currentTime = .1; }; awake.onended = () => { if (playing) { awake.currentTime = 0; awake.play().catch(() => {}); } }; document.body.append(awake);
  }
  awake.onplay = () => { if (!playing || med || lock) awake.pause(); };
  if (awake.paused) { const p = awake.play(); if (p && p.catch) p.catch(e => { if (e.name !== 'AbortError') log('画面を消さないための動画', e); }); }
}
const awakeOff = () => { if (awake && !awake.paused) awake.pause(); };
async function wake(on) {
  if (on) awakeOn(); else awakeOff();
  lockWant = on; if (lockBusy || lockNg) return; lockBusy = true;   // 返事を待つ間に状況が変わったら、最後の希望に合わせる
  try { while (lockWant !== !!(lock && !lock.released)) { if (lockWant) { lock = await navigator.wakeLock.request('screen'); awakeOff(); } else { const l = lock; lock = null; await l.release(); } } } catch { lock = null; lockNg = true; }
  lockBusy = false;
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { wasHidden = true; if (playing) { stop(); slept = true; } quiet(); keepOff(); for (const id in cq) if (cq[id].t && songs[id] && S.synced[id] !== songs[id].at) share(id, true); }
  else {
    if (slept) { slept = false; hint('画面が消えたか、別の画面に移ったので、再生を止めました。勝手に消えるときは、iPadの「設定」→「画面表示と明るさ」→「自動ロック」を長くしてください。', 12000); }
    if (cloud && Date.now()-syncedAt > 60000) { syncAll(); gSync(); }
  }
});
let slept = false;
const remember = () => { S.last = { id: song.id, pos, loop }; saveS(); };

/* ================ 譜面を描く ================ */
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const KIND = ['サビ', 'Aメロ', 'Bメロ', 'Cメロ', 'イントロ', 'アウトロ', '間奏', 'ソロ', 'ラップ'];
const secCol = s => { let k = 9, at = 1e9; KIND.forEach((w, i) => { const p = s.indexOf(w); if (p >= 0 && p < at) { at = p; k = i; } }); return `var(--c${k})`; };
let shown = null, geo = [], rows = [], els = {}, W = 0, secs = [], curKey = '', curRow = -1, curBar = -1, handAt = -1e9;
function render() {
  const NL = cur.nl, NS = [0, 1, 2, 3, 4, 5].slice(0, NL);
  const sc = $('score'); W = sc.clientWidth || 360;
  // 横向きの電話では行の間を詰め、必ず2段以上入る大きさにする
  const cp = compact.matches, U = cp ? .8 : 1, z = cp ? Math.min(S.size, Math.max(.72, (sc.clientHeight-10)/250)) : S.size, gap = (cp ? 11 : 13)*(NL < 6 ? 1.25 : 1)*z, fs = (cp ? 12.5 : 13.5)*z, side = 12, lyr = S.lyric && disp.some(b => b.ly), avail = W-side*2, small = W < 520 || cp; drawn = sizeKey();
  const need = b => (b.n > 8 ? 380 : b.n < 8 ? 130 : small ? 170 : lyr ? 225 : 195)*z;
  const lines = []; let r = [], w = 0;
  disp.forEach((b, i) => { const n = need(b); if (r.length && (w+n > avail+1 || r.length >= 8)) { lines.push(r); r = []; w = 0; } r.push(i); w += n; }); lines.push(r);
  geo = []; rows = []; let y = 6, html = '';
  lines.forEach((r, ri) => {
    const sum = r.reduce((a, i) => a+need(disp[i]), 0), k = ri < lines.length-1 ? avail/sum : Math.min(avail/sum, 1.3);
    const sec = r.some(i => disp[i].sec), ly = lyr && r.some(i => disp[i].ly), mk = r.some(i => disp[i].mk || disp[i].ev.some(e => e.pm || e.b));
    const y0 = 16*U+(sec ? 21*z*U : 0)+(ly ? 21*z*U : 0)+(mk ? 13*z*U : 0), bot = y0+gap*(NL-1), H = bot+(cp ? 21 : 27)*z, yL = y0-9-(mk ? 13*z*U : 0); let s = '', x = side;
    for (const i of r) {
      const b = disp[i], bw = need(b)*k, st = bw/b.n, X = t => (x+(t+.5)*st).toFixed(1), x2 = (x+bw).toFixed(1), x1 = x.toFixed(1); geo[i] = { x, w: bw, r: ri };
      let g = `<rect class="bg" x="${x1}" y="1" width="${bw.toFixed(1)}" height="${(H-2).toFixed(1)}"/><path class="st" d="${NS.map(l => `M${x1} ${(y0+l*gap).toFixed(1)}H${x2}`).join('')}"/><path class="bl" d="M${x1} ${y0.toFixed(1)}V${bot.toFixed(1)}M${x2} ${y0.toFixed(1)}V${bot.toFixed(1)}"/><text class="no" x="${(x+3).toFixed(1)}" y="${(bot+(cp ? 17 : 20)*z).toFixed(1)}" font-size="${Math.max(10, 11.5*z*U)}">${i+1}${b.q !== 4 ? `（${b.q}拍）` : ''}</text>`;
      if (b.sec) g += `<text class="sc" x="${(x+2).toFixed(1)}" y="${16*z}" font-size="${13.5*z}" fill="${secCol(b.sec)}">${esc(b.sec)}</text>`;
      const lf = Math.max(11, Math.min(14.5*z, st*(b.n > 8 ? 1 : .5)));
      if (lyr) for (const [k, [t, c]] of (b.ly || []).entries()) g += `<text class="ly" data-y="${i}-${k}" x="${X(t)}" y="${yL.toFixed(1)}" font-size="${lf.toFixed(1)}">${esc(c)}</text>`;
      for (const [t, c] of b.mk || []) g += `<text class="mk" x="${X(t-.3)}" y="${(y0-6).toFixed(1)}" font-size="${10.5*z}">${esc(c)}</text>`;
      if (b.rest && !b.ev.length) g += `<text class="rs fr k" x="${(x+bw/2).toFixed(1)}" y="${(y0+gap*(NL-1)/2+5*z).toFixed(1)}" font-size="${13*z}">休み</text>`;
      b.ev.forEach((e, ei) => {
        if (e.r) { g += `<text class="rs fr k" x="${X(e.t)}" y="${(y0+gap*(NL-1)/2+4*z).toFixed(1)}" font-size="${11.5*z}">休</text>`; return; }
        if (e.pm && !(b.ev[ei-1] && b.ev[ei-1].pm)) { let j = ei; while (b.ev[j+1] && b.ev[j+1].pm) j++; const a = x+(e.t+.15)*st; g += `<text class="mk" x="${a.toFixed(1)}" y="${(y0-6).toFixed(1)}" font-size="${10.5*z}">P.M.</text>`; const from = a+26*z, to = x+(b.ev[j].t+.85)*st; if (to > from) g += `<path class="st" d="M${from.toFixed(1)} ${(y0-10).toFixed(1)}H${to.toFixed(1)}v5"/>`; }
        if (e.b) g += `<text class="mk" x="${X(e.t+.35)}" y="${(y0-6).toFixed(1)}" font-size="${11*z}">↑${e.b === 1 ? '半音' : '全音'}上げ</text>`;
        g += `<g data-e="${i}-${ei}">`; e.f.forEach((v, l) => { if (v !== null) g += `<text class="fr${e.k ? ' k' : ''}" x="${X(e.t)}" y="${(y0+l*gap+fs*.36).toFixed(1)}" font-size="${(e.k ? fs*.88 : fs).toFixed(1)}">${e.k ? '(' : ''}${v < 0 ? 'x' : v}${e.k ? ')' : ''}</text>`; }); g += '</g>';
      });
      s += `<g class="bar" data-b="${i}">${g}</g>`; x += bw;
    }
    html += `<svg height="${H.toFixed(1)}" viewBox="0 0 ${W} ${H.toFixed(1)}">${s}</svg>`; rows.push({ y, H, y0, h: gap*(NL-1) }); y += +H.toFixed(1);
  });
  $('sheet').innerHTML = html; els = {}; for (const g of $('sheet').querySelectorAll('g[data-e]')) els[g.dataset.e] = g; lyEl = {}; lyOn = null; for (const n of $('sheet').querySelectorAll('[data-y]')) lyEl[n.dataset.y] = n;
  bars = [...$('sheet').querySelectorAll('g[data-b]')]; curKey = ''; curRow = curBar = -1; shown = null; neck(null); loopUi(); draw('now');
}
let bars = [], drawn = '', lyEl = {}, lyOn = null;
const compact = matchMedia('(max-height:540px) and (orientation:landscape)');
const sizeKey = () => { const sc = $('score'); return `${sc.clientWidth}|${compact.matches ? sc.clientHeight : ''}`; };
const calm = matchMedia('(prefers-reduced-motion:reduce)');
// how: play=自動で送る / show=見えないときだけ動かす / top=上に出す / now=すぐ合わせる
function reveal(r, how) {
  const R = rows[r], sc = $('score'), h = sc.clientHeight, y = sc.scrollTop; if (!R || !h) return;
  if (how === 'show' && R.y >= y-2 && R.y+R.H <= y+h+2) return;
  const top = Math.max(0, R.y-Math.max(0, Math.min(h*.2, (h-R.H)*.35, rows[r+1] ? h-R.H-rows[r+1].H : h))); if (Math.abs(top-y) < 2) return;
  sc.scrollTo({ top, behavior: how === 'now' || calm.matches || Math.abs(top-y) > h*2 ? 'auto' : 'smooth' });
}
for (const ev of ['touchmove', 'wheel']) $('score').addEventListener(ev, () => { handAt = performance.now(); }, { passive: true });
const listening = () => !$('syncbar').hidden && !!med && !med.paused && !playing;
const viewAt = () => playing ? now()-S.lag-(perf ? 0 : Math.min(.3, snd.ac.outputLatency || 0)) : 0;
function draw(how) {
  if (!song || !geo.length) return;
  const at = viewAt(), q = playing ? posAt(at) : listening() ? clamp(map.q(med.currentTime), 0, T.total) : pos;
  const bi = barAt(Math.min(q, T.total-EPS*10)), b = disp[bi], g = geo[bi], R = rows[g.r], c = $('cur');
  const nx = geo[bi+1], x = Math.min(g.x+g.w*(1+(nx && nx.r === g.r ? .5/b.n : 0)), g.x+((q-T.start[bi])/b.q+.5/b.n)*g.w); c.hidden = false; c.style.height = (R.h+16)+'px'; c.style.transform = `translate(${x.toFixed(1)}px,${(R.y+R.y0-8).toFixed(1)}px)`;
  const e = dn[Core.upper(dn.length, i => dn[i].q > q+.02)-1], key = e && q < e.end-EPS ? e.bi+'-'+e.ei : '';
  if (key !== curKey) { if (els[curKey]) els[curKey].classList.remove('on'); if (els[key]) els[key].classList.add('on'); curKey = key; shown = key ? e.e : null; neck(shown); }
  if (lyEl) { let k = -1; const m = (q-T.start[bi])/b.q*b.n+.05; (S.lyric && b.ly || []).forEach((y, i) => { if (y[0] <= m) k = i; }); const n = k < 0 ? null : lyEl[bi+'-'+k] || null; if (n !== lyOn) { if (lyOn) lyOn.classList.remove('now'); if (n) n.classList.add('now'); lyOn = n; } }
  const cd = playing && waiting(now()) ? `あと${Math.max(1, Math.ceil((segs[0].t-now())/segs[0].d-.05))}拍` : `${bi+1} / ${song.bars.length}`; if ($('pos').textContent !== cd) { $('pos').textContent = cd; $('mP').textContent = cd; }
  if (bi !== curBar) { curBar = bi; let s = null; for (const o of secs) if (o.i <= bi) s = o; for (const o of secs) { const on = o === s; if (o.on !== on) { o.on = on; o.el.classList.toggle('on', on); if (on) { const n = $('secs'); n.scrollLeft = o.el.offsetLeft-n.clientWidth/2+o.el.offsetWidth/2; } } } }
  if (how) { curRow = g.r; reveal(g.r, how); } else if (g.r !== curRow) { curRow = g.r; if (S.follow && performance.now()-handAt > 4000) reveal(g.r, 'play'); }
}
let raf = 0; const frame = () => { raf = 0; const l = listening(); if (l || (med && !$('syncbar').hidden)) $('syT').textContent = tm(med.currentTime); if (playing || l) { draw(); kick(); } };
const kick = () => { if (!raf) raf = requestAnimationFrame(frame); };
function neck(e) {
  if (!neckOn()) return; const NL = cur.nl, f = e ? e.f : [], on = f.filter(v => v > 0), lo = on.length ? Math.min(...on) : 1, hi = on.length ? Math.max(...on) : 1, n = Math.max(6, hi-lo+2), a = hi <= 6 ? 1 : Math.max(1, lo-1), w = Math.max(240, $('neck').clientWidth), x0 = 40, fw = (w-x0-14)/n, Y = i => 12+i*(NL < 5 ? 21 : NL < 6 ? 16 : 13);
  let s = `<svg viewBox="0 0 ${w} 98" aria-hidden="true">`; for (let i = 0; i < NL; i++) s += `<path class="st" d="M${x0} ${Y(i)}H${w-14}"/>`;
  for (let i = 0; i <= n; i++) { const x = (x0+i*fw).toFixed(1); s += `<path class="${a === 1 && !i ? 'bl' : 'st'}"${a === 1 && !i ? ' style="stroke-width:4"' : ''} d="M${x} 12V${Y(NL-1)}"/>`; if (i < n) s += `<text class="rs" x="${(x0+(i+.5)*fw).toFixed(1)}" y="94" font-size="13">${a+i}</text>`; }
  f.forEach((v, i) => { if (v === null) return; s += v < 0 ? `<text class="rs" x="24" y="${Y(i)+5}" font-size="15">x</text>` : v === 0 ? `<circle cx="24" cy="${Y(i)}" r="6" fill="none" stroke="var(--hot)" stroke-width="2"/>` : `<circle cx="${(x0+(v-a+.5)*fw).toFixed(1)}" cy="${Y(i)}" r="7" fill="var(--hot)"/>`; });
  $('neck').innerHTML = s+'</svg>';
}

/* ================ 画面の部品 ================ */
// 小窓を開く。最初のボタンに枠が付くと押したように見えるので、見出しに焦点を置く
const show = id => { $(id).showModal(); $(id).querySelector('h2').focus({ preventScroll: true }); };
const tm = s => `${Math.floor(s/60)}:${(s%60).toFixed(2).padStart(5, '0')}`;
let hintT = 0;
function hint(s, ms, label, fn) {
  clearTimeout(hintT); const h = $('hint'); h.textContent = ''; h.hidden = !s; if (!s) return; h.append(el('span', s));
  if (label) h.append(el('button', label, { onclick: () => { hint(''); fn(); } })); if (ms) hintT = setTimeout(pickHint, ms);
}
function ui() { for (const [a, b] of [['pico', 'bPlay'], ['mico', 'mPlay'], ['fico', 'fPlay']]) { $(a).setAttribute('d', playing ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M7 4v16l13-8z'); $(b).setAttribute('aria-label', playing ? '止める' : '再生'); } document.body.classList.toggle('playing', playing); draw(); }
function rateUi() { $('rate').value = S.rate; $('rV').textContent = S.rate.toFixed(2)+'倍'; }

/* くり返し */
let pick = 0, pickA = 0;
const pickHint = () => hint(pick === 1 ? 'くり返す最初の小節をタップ（上の場面名でも選べます）' : pick === 2 ? `${pickA+1}小節から。次に、最後の小節をタップ` : '');
function loopUi() {
  $('bLoop').setAttribute('aria-pressed', !!(loop || pick)); $('loopRow').hidden = !loop; if (loop) { $('lA').textContent = loop[0]+1; $('lB').textContent = loop[1]+1; }
  bars.forEach((g, b) => { g.classList.toggle('lp', !!loop && b >= loop[0] && b <= loop[1]); g.classList.toggle('pk', (pick === 2 && b === pickA) || (!$('syncbar').hidden && b === syBar())); });
}
function setLoop(a, b) {
  if (a > b) [a, b] = [b, a]; loop = [clamp(a, 0, T.start.length-1), clamp(b, 0, T.start.length-1)]; pick = 0; pickHint(); loopUi();
  if (playing) { const n = now(), q = posAt(n), out = q < LS()-EPS || q >= LE()-EPS; if (out) play(LS(), counting()); else if (!counting()) retime(); }
  else if (pos < LS()-EPS || pos >= LE()-EPS) { pos = LS(); draw('show'); ui(); }
  remember();
}
function clearLoop(tell) { const l = loop; loop = null; loopUi(); if (playing && !counting()) retime(); remember(); if (tell && l) hint('くり返しを解除しました。', 5000, 'もう一度くり返す', () => setLoop(l[0], l[1])); }
function startPick() { if (loop) clearLoop(); pick = 1; loopUi(); pickHint(); }
$('bLoop').onclick = () => { if (pick) { pick = 0; pickHint(); loopUi(); settle(); } else if (loop) clearLoop(); else startPick(); };
$('lPick').onclick = startPick;
$('loopRow').onclick = e => { const b = e.target.closest('[data-l]'); if (!b || !loop) return; const [k, v] = b.dataset.l.split(',').map(Number), l = loop.slice(); l[k] = clamp(l[k]+v, k ? l[0] : 0, k ? T.start.length-1 : l[1]); if (l[k] !== loop[k]) setLoop(l[0], l[1]); };
$('sheet').onclick = e => {
  const g = e.target.closest('[data-b]'); if (!g) return; const b = +g.dataset.b;
  if (pick === 1) { pickA = b; pick = 2; loopUi(); pickHint(); } else if (pick === 2) setLoop(pickA, b);
  else if (!$('syncbar').hidden) { $('syN').value = b+1; loopUi(); }
  else { if (loop && (b < loop[0] || b > loop[1])) clearLoop(true); seek(T.start[b]); }
};
function drawSecs() {
  secs = []; const n = $('secs'); n.textContent = '';
  song.bars.forEach((b, i) => { if (!b.sec) return; const o = { i, on: false, el: el('button', b.sec) }; o.el.style.borderColor = secCol(b.sec); n.append(o.el); secs.push(o);
    o.el.onclick = () => { const x = secs[secs.indexOf(o)+1], e = x ? x.i-1 : T.start.length-1; if (pick) { setLoop(i, e); draw('top'); return; } if (loop && (i < loop[0] || i > loop[1])) clearLoop(true); handAt = -1e9; seek(T.start[i], 'top'); if (playing) draw('top'); }; });
  n.hidden = !secs.length || !S.secs;
}

/* 下の操作盤 */
$('bPlay').onclick = () => { if (playing) stop(); else play(); };
$('bTop').onclick = () => seek(LS());
$('bPrev').onclick = () => { const q = playing ? posAt(now()) : pos, b = barAt(q); seek(T.start[q-T.start[b] > .6 ? b : Math.max(loop && b >= loop[0] ? loop[0] : 0, b-1)]); };
$('bNext').onclick = () => { const b = barAt(playing ? posAt(now()) : pos); seek(T.start[loop && b >= loop[1] ? loop[0] : Math.min(T.start.length-1, b+1)]); };
$('rate').oninput = e => setRate(e.target.value); $('rM').onclick = () => setRate(S.rate-.05); $('rP').onclick = () => setRate(S.rate+.05); $('rV').onclick = () => setRate(1);
addEventListener('click', e => { const b = e.detail && e.target.closest && e.target.closest('button'); if (b) b.blur(); });   // 押したあとの空白キーは再生に使う
addEventListener('keydown', e => {
  if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]') || view !== 'player') return; const t = e.target, range = t.id === 'rate';
  if (!range && t.closest && t.closest('button,a,input,select,textarea')) return;
  if (e.code === 'Space') { e.preventDefault(); $('bPlay').onclick(); } else if (range) return;
  else if (e.code === 'ArrowLeft') { e.preventDefault(); $('bPrev').onclick(); } else if (e.code === 'ArrowRight') { e.preventDefault(); $('bNext').onclick(); }
});
for (const b of document.querySelectorAll('[data-x]')) b.onclick = () => b.closest('dialog').close();
for (const d of document.querySelectorAll('dialog')) d.addEventListener('close', settle);
new ResizeObserver(() => { if (song && $('score').clientWidth && sizeKey() !== drawn) render(); }).observe($('score'));

/* ================ 曲を開く ================ */
// 画面に出す譜面。ギターはそのまま、ベースは4本の弦に置きかえたもの
let disp = [], dn = [];
let plist = [cur], lead = 0;   // plist = この曲のパート、lead = 最初のギターの番号
function partSet() {
  plist = Core.partsOf(song); lead = (plist.find(p => p.k === 'g') || { i: -1 }).i;
  cur = (song.px && plist.find(p => p.i === S.parts[song.id])) || (S.part === 'b' && plist.find(p => p.k === 'b')) || plist.find(p => p.i === 0);
  disp = Core.showBars(song, cur.i); dn = cur.i === 0 ? T.notes : Core.timeline(disp, { k: cur.k, noBass: true }).notes; partUi();
}
// v は 'g'（最初のギター）、'b'（最初のベース）、またはパートの番号
function setPart(v) {
  const p = v === 'g' || v === 'b' ? plist.find(p => p.k === v) : plist.find(p => p.i === v); if (!p || p.i === cur.i) return; if (plist.length > 1) S.part = p.k; if (song.px) S.parts[song.id] = p.i;
  saveS(); partSet(); render(); applyVol(); toolUi(); draw('show');
  if (p.auto) hint(song.bars.some(b => b.ba) ? 'ベース画面です。直した小節のほかは、ギターの和音から自動で作っています。' : 'ギターの和音から自動で作ったベースです。本物のベースとは違うので、「直す」で直せます。', 7000); else if (!pick) hint('');
}
function partUi() {
  for (const [box, f] of [[$('parts'), () => {}], [$('dpL'), () => $('dPart').close()]]) { box.textContent = ''; for (const p of plist) { const b = el('button', p.name+(p.auto && plist.length > 2 ? '（自動）' : ''), { onclick: () => { setPart(p.i); f(); } }); b.setAttribute('aria-pressed', p.i === cur.i); box.append(b); } }
  $('parts').hidden = plist.length < 3; const on = $('parts').querySelector('[aria-pressed=true]'); if (on) $('parts').scrollLeft = on.offsetLeft-$('parts').clientWidth/2+on.offsetWidth/2;
}
let undo = [], opening = 0, alt = { v: null, n: null }, novo = false;   // alt = 声あり(v)と声なし(n)の音源、novo = 声なしを使っているか
const syOf = () => (novo && song.s2) || song.sy || [];
const mapSy = f => { for (const k of ['sy', 's2']) if (song[k]) song[k] = f(song[k]); };
function rebuild() { // 小節が変わったあとに、計算と画面をそろえる
  T = Core.songLine(song); partSet(); map = Core.timeMap(T.start, song.bpm, syOf()); applyVol(); toolUi(); pos = clamp(pos, 0, T.total-EPS); if (loop && loop[1] >= T.start.length) loop = null;
  $('title').textContent = song.title; subUi(); drawSecs(); render(); ui(); if ($('syncbar').hidden) $('syL').textContent = ''; else { $('syN').max = T.start.length; syList(); }
}
const findSong = id => songs[id] || builtin.find(s => s.id === id);
async function openSong(id, at) {
  const k = ++opening; halt(); wake(false); $('syncbar').hidden = true; setMedia(null); alt = { v: null, n: null }; novo = false; pick = 0; pickHint(); undo = [];
  song = clone(findSong(id) || findSong(S.song) || builtin[0] || Object.values(songs)[0] || Core.sane({ id: 'empty', title: '曲がありません', bpm: 120, bars: [{}, {}, {}, {}] }));
  S.song = song.id; const l = at && at.loop; loop = Array.isArray(l) && Number.isInteger(l[0]) && Number.isInteger(l[1]) && l[0] >= 0 && l[1] >= l[0] && l[1] < song.bars.length ? [l[0], l[1]] : null; pos = at ? +at.pos || 0 : 0;
  rebuild(); remember(); mini(); if (view === 'home') homeDraw();
  const v = await loadMedia(song.id), n = v && await loadMedia(song.id, 'novo:'); if (k === opening && v && !med) { alt = { v, n }; novo = !!(n && S.novo[song.id]); if (novo) map = Core.timeMap(T.start, song.bpm, syOf()); setMedia(novo ? n : v); }
}
$('bMenu').onclick = () => go('home', 'home');

/* ================ 曲の音源・動画 ================ */
function setMedia(blob) {
  if (med) { med.onerror = med.onplay = med.onpause = null; med.pause(); med.remove(); med.removeAttribute('src'); med.load(); } if (medUrl) URL.revokeObjectURL(medUrl);
  med = null; medUrl = ''; medStop = Infinity; medOn = priming = want = false; token++; $('vbox').hidden = true;
  if (blob) {
    const v = /^video/.test(blob.type) || /\.(mp4|m4v|mov|webm)$/i.test(blob.name || ''), m = med = document.createElement(v ? 'video' : 'audio'); medUrl = URL.createObjectURL(blob);
    m.playsInline = true; m.setAttribute('playsinline', ''); m.preload = 'auto'; for (const k of ['preservesPitch', 'webkitPreservesPitch', 'mozPreservesPitch']) if (k in m) m[k] = true;
    m.onerror = () => { log('音源を開けません', m.error); if (m !== med) return; if (playing) stop(); if (novo) { kdel('novo:'+song.id); alt.n = null; novo = false; map = Core.timeMap(T.start, song.bpm, syOf()); setMedia(alt.v); hint('声なしの音源を開けなかったので、声ありに戻しました。', 7000); return; } alt.v = null; setMedia(null); if (!$('syncbar').hidden) closeSync(); const s = 'この音源は開けませんでした。mp3・m4a・wav・mp4のどれかで試してください。'; medInfo(s); hint(s, 7000); };
    m.onplay = () => { if (!want) m.pause(); syLabel(); }; m.onpause = syLabel; m.src = medUrl; m.volume = .5; volFixed = m.volume !== .5; if (v) { $('vhold').textContent = ''; $('vhold').append(m); }
  }
  vboxUi(); applyVol(); medInfo(); toolUi();
}
const vboxUi = () => { $('vbox').hidden = !(med && med.tagName === 'VIDEO' && S.vid); };
function medInfo(s) { $('bSync').hidden = $('bUnmed').hidden = $('bVo2').hidden = !med; $('medMsg').textContent = s || (med ? '音源は、この端末の中だけに保存しています。' : 'いまは、アプリが作ったギター・ベース・ドラムの音で鳴ります。手持ちの音源ファイルを付けると、本物の曲に合わせて再生できます。配信サービスの曲は使えません。'); }
async function attach(f) {
  stop(); const id = song.id; alt = { v: f, n: null }; novo = false; delete S.novo[id]; if (song.s2) { delete song.s2; saveSong(song); } map = Core.timeMap(T.start, song.bpm, syOf()); kdel('novo:'+id); setMedia(f); if (!med) return false; const ok = await saveMedia(id, f); log(`音源を付けた ${f.type || '種類不明'} ${(f.size/1e6).toFixed(1)}MB 保存${ok ? 'できた' : 'できない'}`);
  if (song.id === id && !med) { kdel('media:'+id); return false; }   // 開けなかったファイルは残さない
  if (!ok && song.id === id) { const s = 'この端末には保存できませんでした。次に開いたときは、もう一度選んでください。'; medInfo(s); hint(s, 7000); } return ok;
}
$('fMed').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; $('dMore').close(); const p = attach(f); if (med) openSync(); await p; };
$('bUnmed').onclick = () => { stop(); alt = { v: null, n: null }; novo = false; map = Core.timeMap(T.start, song.bpm, syOf()); setMedia(null); kdel('media:'+song.id); kdel('novo:'+song.id); };
$('vsize').onclick = () => { $('vsize').textContent = $('vbox').classList.toggle('big') ? '動画を小さく' : '動画を大きく'; };

/* 曲と譜面を合わせる */
const syLabel = () => { $('syPlay').textContent = listening() ? '止める' : '曲を聴く'; };
const syBar = () => clamp(Math.round(+$('syN').value || 1), 1, T.start.length)-1;
function openSync() { if (!med) return; if (S.bare) bare(false); stop(); pick = 0; pickHint(); $('syncbar').hidden = false; $('syN').max = T.start.length; $('syN').value = barAt(pos)+1; $('syMsg').textContent = ''; $('syT').textContent = tm(med.currentTime); syList(); loopUi(); }
function closeSync() { $('syncbar').hidden = true; if (!playing) quiet(); syLabel(); applyVol(); loopUi(); draw('show'); settle(); }
function syncTo(list) { song[novo ? 's2' : 'sy'] = list.sort((a, b) => a[0]-b[0]); map = Core.timeMap(T.start, song.bpm, syOf()); saveSong(song); syList(); if (!playing) draw(); }
function syList() {
  const L = $('syL'), p = syOf(); L.textContent = ''; if (!p.length) { L.append(el('p', '曲を聴きながら、選んだ小節が始まる瞬間に「この小節の頭はここ」を押します。曲の初めのほうと終わりのほうの2か所で合わせると、最後までずれにくくなります。')); return; }
  for (const x of p) { const d = el('div', `${x[0]+1}小節 ＝ ${tm(Math.max(0, x[1]))}`); d.append(el('button', '消す', { onclick: () => syncTo(syOf().filter(y => y[0] !== x[0])) })); L.append(d); }
  if (p.length > 1) { const a = p[0], b = p[p.length-1]; L.append(el('p', `合わせた結果の速さは、テンポ${((T.start[b[0]]-T.start[a[0]])*60/(b[1]-a[1])).toFixed(1)}です。`, { className: 'note' })); }
}
$('bSync').onclick = () => { $('dMore').close(); openSync(); }; $('syX').onclick = closeSync;
$('syPlay').onclick = () => { if (!med) return; if (playing) stop(); if (med.paused) { priming = false; want = true; med.playbackRate = 1; med.muted = false; med.volume = 1; const p = med.play(); if (p && p.catch) p.catch(e => { if (e.name !== 'AbortError') { log('音源を再生できません', e); $('syMsg').textContent = '音源を再生できませんでした。もう一度押してください。'; syLabel(); } }); syLabel(); kick(); } else { quiet(); syLabel(); applyVol(); } };
const syMove = d => { if (!med) return; if (playing) stop(); med.currentTime = clamp(med.currentTime+d, 0, Math.min(mediaEnd(), 1e6)); setTimeout(kick, 150); }; $('syB').onclick = () => syMove(-5); $('syF').onclick = () => syMove(5);
const syStep = d => { $('syN').value = clamp(syBar()+1+d, 1, T.start.length); loopUi(); if (!playing && !listening()) reveal(geo[syBar()].r, 'show'); }; $('syM').onclick = () => syStep(-1); $('syP').onclick = () => syStep(1); $('syN').onchange = () => syStep(0);
$('syHit').onclick = () => {
  if (!med) return; const t = Math.round(med.currentTime*1000)/1000, b = syBar(), rest = syOf().filter(p => p[0] !== b);
  if (rest.some(p => (p[0]-b)*(p[1]-t) <= 0)) { $('syMsg').textContent = '前後の小節と順番が逆になります。小節の番号を確かめてください。'; return; }
  $('syMsg').textContent = `${b+1}小節を ${tm(t)} に合わせました。`; syncTo([...rest, [b, t]]);
};
$('syncbar').addEventListener('click', e => { const b = e.target.closest('[data-nudge]'); if (!b) return; const n = +b.dataset.nudge; syncTo((syOf().length ? syOf() : [[0, 0]]).map(p => [p[0], Math.round((p[1]+n)*1000)/1000])); $('syMsg').textContent = `譜面の動きを${Math.abs(n)}秒${n < 0 ? '早め' : '遅らせ'}ました。`; });

/* ================ 音量と設定 ================ */
$('bMix').onclick = () => {
  const v = vols(), box = $('mix'); box.textContent = '';
  for (const [k, n] of [...(med ? [['med', '曲の音源']] : []), ...(lead < 0 ? [] : [['gtr', plist.filter(p => p.k === 'g').length > 1 ? (cur.k === 'g' ? cur : plist.find(p => p.i === lead)).name : 'ギター（譜面の音）']]), ...(plist.filter(p => p.k === 'g').length > 1 ? [['oth', 'ほかのギター']] : []), ['bass', plist.some(p => p.auto) ? '簡易ベース' : 'ベース'], ['drum', '簡易ドラム'], ['click', 'メトロノーム']]) { const r = el('div', undefined, { className: 'r' }), i = el('input', undefined, { type: 'range', min: 0, max: 1, step: .05, id: 'v_'+k }); i.value = v[k]; i.oninput = () => { v[k] = +i.value; applyVol(); toolUi(); saveS(); }; r.append(el('label', n, { htmlFor: i.id }), i); box.append(r); }
  if (med && volFixed) box.append(el('p', 'この端末では、曲の音源の大きさは本体の音量ボタンで変えます。いちばん左にすると消えます。', { className: 'note' }));
  $('tone').value = S.tone; show('dMix');
};
$('tone').onchange = e => { S.tone = e.target.value; saveS(); };
const ytOk = u => { try { const x = new URL(u); return x.protocol === 'https:' && /(^|\.)(youtube\.com|youtu\.be)$/.test(x.hostname); } catch { return false; } };
const ytUi = () => { const ok = ytOk(song.yt); $('ytRow').hidden = !ok; if (ok) $('aYt').href = song.yt; };
async function openMore() {
  $('sBpm').value = song.bpm; $('sTitle').value = song.title; $('sAr').value = artist(song); $('sYt').value = song.yt || ''; ytUi(); $('ytMsg').textContent = $('catN').value = ''; medInfo(); catUi(); lyInfo(); paUi();
  $('bUndo').disabled = !undo.length; $('bReset').disabled = true; const own = !!songs[song.id], base = builtin.some(b => b.id === song.id); $('bDel').disabled = !own; $('bDel').textContent = base ? '読み込んだ譜面と設定を消して、最初の譜面に戻す' : 'この曲を消す'; armed = false; show('dMore');
  const id = song.id; if (song.ed && await kget('orig:'+id) && song.id === id) $('bReset').disabled = false;
}
$('bMore').onclick = $('bSong').onclick = openMore;
const blank = (dur, bpm) => Array.from({ length: clamp(Math.ceil(dur*bpm/240), 1, 2000) }, () => ({ n: 8, q: 4, ev: [] }));
function setBpm(v) { v = Math.round(v*10)/10; if (!(v >= 30 && v <= 300) || v === song.bpm) { $('sBpm').value = song.bpm; return; } stop(); keep(); song.bpm = v; if (song.blank && song.dur && song.bars.every(b => !b.ev.length)) { song.bars = blank(song.dur, v); mapSy(l => l.filter(p => p[0] < song.bars.length)); } saveSong(song); rebuild(); $('sBpm').value = v; $('bUndo').disabled = false; }
$('sBpm').onchange = e => setBpm(+e.target.value);
$('sTitle').onchange = e => { const v = e.target.value.trim(); if (!v) { e.target.value = song.title; return; } song.title = v; $('title').textContent = v; saveSong(song); mini(); };
$('sAr').onchange = e => { song.ar = e.target.value.trim(); saveSong(song); subUi(); };
$('sYt').onchange = e => { song.yt = e.target.value.trim(); saveSong(song); ytUi(); $('ytMsg').textContent = ''; if (song.yt && !ytOk(song.yt)) $('ytMsg').textContent = 'YouTubeのリンクではないようです。'; };
for (const [id, k, f] of [['oCount', 'count'], ['oUp', 'up'], ['oAwake', 'awake', () => { S.awakeNg = false; if (!S.awake) awakeOff(); else if (playing) awakeOn(); }], ['oFollow', 'follow']]) $(id).onchange = e => { S[k] = e.target.checked; saveS(); if (f) f(); };
$('oSize').onchange = e => { S.size = +e.target.value; $('oSize').value = S.size; saveS(); render(); };
$('oLag').oninput = e => { S.lag = +e.target.value; $('oLagV').textContent = S.lag.toFixed(2)+'秒'; saveS(); };
async function soundTest(M) {
  stop(); resetAudio(); try { audio(); } catch (e) { log('音の準備ができません', e); M.textContent = '音を出せませんでした。ページを開き直してください。'; return; }
  clearTimeout(keepT); const s = snd; M.textContent = '6回、音を鳴らしています。'; await wait(350); if (s !== snd) return; const n = s.ac.currentTime+.1; for (let i = 0; i < 6; i++) s.click(n+i*.4, i%3 === 0, 1, true); await wait(2900); if (s !== snd) return;
  M.textContent = s.ac.state === 'running' && s.ac.currentTime > n ? 'アプリからは音を出しています。聞こえないときは、本体の音量とイヤホンのつながりを確かめてください。' : '音を出せませんでした。ページを開き直してください。';
  log(`音の確認 ${s.ac.state} ${s.ac.sampleRate}Hz 部品${keep_ && !keep_.paused ? '動作中' : '停止'}`); if (!playing) keepLater();
}
$('bTest').onclick = () => soundTest($('helpMsg'));
let armed = false;
$('bDel').onclick = async () => { const b = $('bDel'); if (!armed) { armed = true; const t = b.textContent; b.textContent = 'もう一度押すと消えます（元に戻せません）'; setTimeout(() => { if (armed) { armed = false; b.textContent = t; } }, 4000); return; } armed = false; const id = song.id, t = song.title; stop(); $('dMore').close(); await removeSong(id); log('曲を消した '+t); const b0 = builtin.some(x => x.id === id); if (!b0) go('home', 'home'); openSong(b0 ? id : builtin[0] ? builtin[0].id : ''); };
$('bReset').onclick = async () => { const o = Core.sane(await kget('orig:'+song.id)); if (!o) return; keep(); if (o.bars.length !== song.bars.length) { song.sy = o.sy || []; song.s2 = o.s2; } song.bars = o.bars; setPx(o); song.bpm = o.bpm; saveSong(song); rebuild(); $('dMore').close(); hint('譜面の直しを全部取り消しました。', 6000, '元に戻す', back); };
$('bUndo').onclick = () => { back(); $('bUndo').disabled = !undo.length; };
$('bLog').onclick = async e => { const b = e.target; try { await navigator.clipboard.writeText(logs.join('\n')); b.textContent = 'コピーしました'; setTimeout(() => { b.textContent = '動作の記録をコピー'; }, 2000); } catch { $('log').textContent = logs.join('\n'); } };

/* ファイルへの保存と読み込み */
let files = null;
const stamp = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
async function saveFile(name, data, M) { try { await files.save({ filename: name, data }); M.textContent = '保存しました。'; } catch (e) { M.textContent = e && e.code === 'declined' ? '保存をやめました。' : 'この画面ではファイルに保存できませんでした。'; if (!e || e.code !== 'declined') log('ファイルへの保存', e); } }
$('bLogF').onclick = () => saveFile(`TAB譜プレーヤーの記録_${stamp()}.txt`, logs.join('\n') || '記録なし', $('helpMsg'));
$('bBack').onclick = () => { const all = [...builtin.map(b => songs[b.id] || b), ...Object.values(songs).filter(s => !builtin.some(b => b.id === s.id))]; saveFile(`TAB譜の控え_${stamp()}.json`, JSON.stringify({ app: 'tabplayer', garden: trial ? trial.real : gar, songs: all.map(s => JSON.parse(Core.pack(s))) }), $('bkMsg')); };
$('fBack').onchange = async e => {
  const f = e.target.files[0], M = $('bkMsg'); e.target.value = ''; if (!f) return; let n = 0, same = 0;
  try { const o = JSON.parse(await f.text()); if (!o || !Array.isArray(o.songs)) throw new Error('このアプリの控えではありません'); for (const x of o.songs) { const s = Core.unpack(x); if (!s) continue; const now = findSong(s.id), key = v => Core.pack({ ...v, at: 0 }); if (now && key(now) === key(s)) { same++; continue; } if (now) { s.id = newId(); s.title += '（控え）'; } await saveSong(s); n++; } if (o.garden) { if (trial) tryPlay(false); gar = Garden.merge(gar, o.garden); gSave(true); garUi(); } log(`控えを読み込んだ ${n}曲`); M.textContent = `${n}曲を読み込みました。${same ? `${same}曲は同じ内容なので、そのままにしました。` : ''}`; homeDraw(); }
  catch (x) { log('控えの読み込みに失敗', x); M.textContent = 'このファイルは読み込めませんでした。このアプリで保存したファイルか確かめてください。'; }
};

/* ================ 小節を直す ================ */
let edB = 0, edBar = null, edWas = '';
// 直す前の状態を残す。いちばん最初の状態は端末にも残す
function keep() { undo.push(JSON.stringify({ bars: song.bars, px: song.px, pn: song.pn, bpm: song.bpm, sy: song.sy || [], s2: song.s2, ed: song.ed })); if (undo.length > 30) undo.shift(); if (!song.ed) { kput('orig:'+song.id, clone(song)); song.ed = 1; } }
const setPx = o => { for (const k of ['px', 'pn']) if (o[k]) song[k] = o[k]; else delete song[k]; };
function back() { const u = undo.pop(); if (!u) return; stop(); const o = JSON.parse(u); song.bars = o.bars; setPx(o); song.bpm = o.bpm; song.sy = o.sy; song.s2 = o.s2; if (!o.ed) delete song.ed; saveSong(song); rebuild(); }
function edDraw() {
  const b = edBar, at = {}; b.ev.forEach(e => { at[e.t] = e; }); let h = '';
  for (let l = 0; l < cur.nl; l++) { h += `<tr><th>${l+1}弦</th>`; for (let t = 0; t < b.n; t++) { const e = at[t], v = e && e.f ? e.f[l] : null; h += `<td><input data-t="${t}" data-l="${l}" aria-label="${t+1}マス目の${l+1}弦" maxlength="2" autocomplete="off" autocapitalize="off" spellcheck="false" value="${v === null ? '' : v < 0 ? 'x' : v}"></td>`; } h += '</tr>'; }
  for (const [k, n] of [['k', '伸ばし'], ['pm', 'P.M.'], ['r', '休符']]) { h += `<tr><th>${n}</th>`; for (let t = 0; t < b.n; t++) h += `<td><input type="checkbox" data-t="${t}" data-k="${k}" aria-label="${t+1}マス目 ${n}"${at[t] && at[t][k] ? ' checked' : ''}></td>`; h += '</tr>'; }
  const w = Array(b.n).fill(''); for (const [t, c] of b.ly || []) { const k = Math.round(t); if (k >= 0 && k < b.n) w[k] += c; }
  h += '<tr class="lyr"><th>歌詞</th>'; for (let t = 0; t < b.n; t++) h += `<td><input data-t="${t}" data-w="${esc(w[t])}" aria-label="${t+1}マス目の歌詞" maxlength="12" autocomplete="off" value="${esc(w[t])}"></td>`; h += '</tr>';
  $('edPrev').disabled = edB === 0; $('edNext').disabled = edB >= song.bars.length-1; $('edG').innerHTML = h; $('ed16').textContent = b.n > b.q*2 ? '8分音符のマスにする' : '16分音符のマスにする'; $('edT').textContent = cur.i === 0 && !song.px ? `${edB+1}小節を直す` : `${edB+1}小節（${cur.name}）`; $('edAuto').hidden = !cur.auto || !song.bars[edB].ba; $('edCopy').disabled = edB === 0; $('edDel').disabled = song.bars.length < 2;
}
function edRead() { // 画面のマスを小節に直す。読めない文字があれば、その場所を知らせて false
  const at = {}, old = {}; edBar.ev.forEach(e => { old[e.t] = e; }); const g = t => at[t] || (at[t] = { t, f: Array(cur.nl).fill(null) }); let bad = null;
  for (const i of $('edG').querySelectorAll('input')) { const t = +i.dataset.t; if (i.dataset.w !== undefined) { const c = i.value.trim(); if (c !== i.dataset.w) { const l = (edBar.ly || []).filter(x => Math.round(x[0]) !== t); if (c) l.push([t, c]); l.sort((p, q) => p[0]-q[0]); if (l.length) edBar.ly = l; else delete edBar.ly; i.dataset.w = c; } continue; } if (i.dataset.k) { if (i.checked) g(t)[i.dataset.k] = 1; continue; } const s = i.value.trim().normalize('NFKC').toLowerCase(); if (!s) continue; if (/^\d{1,2}$/.test(s) && +s <= 27) g(t).f[+i.dataset.l] = +s; else if (s === 'x' || s === '×') g(t).f[+i.dataset.l] = -1; else if (!bad) bad = i; }
  if (bad) { $('edMsg').textContent = `「${bad.value}」は入れられません。0から27の数字か、xを入れてください。`; bad.focus(); return false; }
  edBar.ev = Object.values(at).map(e => { if (e.f.every(v => v === null)) return e.r ? { t: e.t, r: 1 } : null; delete e.r; if (old[e.t] && old[e.t].b) e.b = old[e.t].b; return e; }).filter(Boolean).sort((a, b) => a.t-b.t);
  if (edBar.ev.length) delete edBar.rest; $('edMsg').textContent = ''; return true;
}
// 自動のベースの直しは ba として、ほかのパートは px の中に持つ
const edKey = () => cur.i !== 0 ? JSON.stringify([edBar.n, edBar.ev, edBar.ly || []]) : JSON.stringify(Core.saneBar(edBar, cur.nl));
function edMake() {
  if (cur.i === 0) return Core.saneBar(edBar, cur.nl); const o = song.bars[edB], g = cur.auto && o.n !== edBar.n ? Core.regrid(o, edBar.n) : clone(o); if (!g) return null;
  if (cur.auto) g.ba = edBar.ev; if (edBar.ly) g.ly = edBar.ly.map(x => [x[0]*g.n/edBar.n, x[1]]); else delete g.ly; return Core.saneBar(g, Core.linesOf(song));
}
function edOpen(b) { edB = b; edBar = clone(disp[b]); if (cur.i !== 0) { delete edBar.ba; delete edBar.rest; } edWas = edKey(); $('edMsg').textContent = ''; edDraw(); if (!$('dEdit').open) show('dEdit'); }
function edApply() { if (!edRead()) return false; if (edKey() === edWas) return 1; const b = edMake(); if (!b) { $('edMsg').textContent = 'ギターに16分音符の音があるので、8分音符のマスには戻せません。'; return false; } keep(); song.bars[edB] = b; if (cur.i > 0) song.px[cur.i-1].bars[edB] = { n: edBar.n, ev: clone(edBar.ev) }; saveSong(song); rebuild(); edWas = edKey(); return 2; }
$('bEdit').onclick = () => { stop(); if (!$('syncbar').hidden) closeSync(); edOpen(barAt(pos)); };
$('edSave').onclick = () => { const r = edApply(); if (!r) return; $('dEdit').close(); if (r === 2) hint(`${edB+1}小節を直しました。`, 6000, '元に戻す', back); };
$('ed16').onclick = () => { if (!edRead()) return; const b = edBar, r = Core.regrid(b, b.n > b.q*2 ? b.q*2 : b.q*4); if (!r) { $('edMsg').textContent = '16分音符の位置に音があるので、8分音符のマスには戻せません。'; return; } edBar = r; edDraw(); };
$('edCopy').onclick = () => { const p = clone(disp[edB-1]); delete p.ba; if (cur.i !== 0) delete p.rest; delete p.sec; delete p.ly; edBar = { ...p, ...(edBar.sec ? { sec: edBar.sec } : {}), ...(edBar.ly ? { ly: edBar.ly.map(x => [x[0]*p.n/edBar.n, x[1]]) } : {}) }; edDraw(); };
const edMove = d => { const n = edB+d; if (n < 0 || n >= song.bars.length) return; const r = edApply(); if (!r) return; const x = $('dEdit').querySelector('.scroll').scrollLeft; pos = T.start[n]; draw('show'); edOpen(n); $('dEdit').querySelector('.scroll').scrollLeft = x; if (r === 2) $('edMsg').textContent = `${n+1-d}小節を保存しました。`; };
$('edPrev').onclick = () => edMove(-1); $('edNext').onclick = () => edMove(1);
$('edAuto').onclick = () => { keep(); delete song.bars[edB].ba; saveSong(song); rebuild(); edOpen(edB); $('edMsg').textContent = '自動のベースに戻しました。'; };
function edInsert(at) { if (!edApply()) return; keep(); song.bars.splice(at, 0, { n: 8, q: 4, ev: [] }); for (const p of song.px || []) p.bars.splice(at, 0, { n: 8, ev: [] }); mapSy(l => l.map(p => [p[0] >= at ? p[0]+1 : p[0], p[1]])); if (loop) { loop = null; } if (at === 0 && song.bars[1].sec) { song.bars[0].sec = song.bars[1].sec; delete song.bars[1].sec; } saveSong(song); rebuild(); pos = T.start[at]; draw('show'); edOpen(at); $('edMsg').textContent = '空の小節を足しました。'; }
$('edBefore').onclick = () => edInsert(edB); $('edAfter').onclick = () => edInsert(edB+1);
$('edDel').onclick = () => { if (song.bars.length < 2) return; keep(); const b = song.bars[edB], x = song.bars[edB+1]; if (b.sec && x && !x.sec) x.sec = b.sec; song.bars.splice(edB, 1); for (const p of song.px || []) p.bars.splice(edB, 1); mapSy(l => l.filter(p => p[0] !== edB).map(p => [p[0] > edB ? p[0]-1 : p[0], p[1]])); loop = null; saveSong(song); rebuild(); pos = T.start[Math.min(edB, T.start.length-1)]; draw('show'); $('dEdit').close(); hint(`${edB+1}小節を消しました。`, 8000, '元に戻す', back); };

/* ================ PDFを読み込む ================ */
const script = u => new Promise((ok, ng) => { const s = el('script', undefined, { src: u, onload: ok }); s.onerror = () => { s.remove(); ng(Object.assign(new Error('PDFを読む部品を読み込めませんでした'), { name: 'LoadError' })); }; document.head.append(s); });
async function pdfLib() { if (!window.pdfjsLib) await script(PDFJS+'pdf.min.js'); if (!window.pdfjsWorker) await script(PDFJS+'pdf.worker.min.js'); pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS+'pdf.worker.min.js'; return pdfjsLib; }
const pdfErr = e => ({ PasswordException: 'パスワードが付いたPDFは読めません。', InvalidPDFException: 'PDFとして開けませんでした。ファイルが壊れていないか確かめてください。', ScanError: '数字が画像になっているPDFは読めません。文字を選べるPDFで試してください。', LoadError: 'PDFを読む部品を読み込めませんでした。通信を確かめて、もう一度選んでください。' })[e && e.name] || '読み込みの途中で問題が起きました。';
let importing = false, impKind = '';
const IMPT = { '': 'PDFの中を見て、ギター・ベース・バンドスコアを自動で見分けます。', g: 'ギターのTAB譜だけを読み込みます。', b: 'ベースのTAB譜だけを読み込みます。同じ曲名のギターの曲があって小節の数も同じなら、その曲のベースとして足します。', band: 'ギター1・ギター2・ベースなど、TAB譜のあるパートを全部読み込みます。演奏画面で切り替えられます。' };
const impUi = k => { impKind = k; for (const b of $('impK').children) b.setAttribute('aria-pressed', b.dataset.v === k); $('impT').textContent = IMPT[k]; $('fPic').disabled = k === 'band'; $('fPic').closest('label').classList.toggle('off', k === 'band'); };
$('impK').onclick = e => { const b = e.target.closest('[data-v]'); if (b && !importing) impUi(b.dataset.v); };
const kindOf = s => s.k === 'b' ? 'b' : 'g', kindsOf = s => new Set([kindOf(s), ...(s.px || []).map(p => p.k)]), KN = { g: 'ギター', b: 'ベース' };
const sameName = t => norm(String(t).replace(/tab譜?|タブ譜|楽譜|譜面|ギター|ベース|guitar|bass|バンドスコア/gi, ''));
// 曲にパートを足す。小節の数が違うときは、足りない分を休みにし、余った分は使わない
function addParts(s, raw) {
  const n = s.bars.length, L = [{ name: raw.pn || KN[kindOf(raw)], k: kindOf(raw), nl: raw.nl, bars: raw.bars }, ...(raw.px || [])]; s.px = [...(s.px || []), ...L.map(p => ({ name: p.name, k: p.k, ...(p.nl === 5 ? { nl: 5 } : {}), bars: Array.from({ length: n }, (_, i) => { const b = p.bars[i]; return b ? { n: b.n, ev: clone(b.ev) } : { n: s.bars[i].n, ev: [] }; }) }))].slice(0, 11);
  if (!s.pn) s.pn = KN[kindOf(s)]; return Core.nameParts(s);
}
$('fPdf').onchange = async e => {
  const fs = [...e.target.files], M = $('impMsg'); e.target.value = ''; if (!fs.length || importing) return; importing = true; stop(); let last = null, count = 0, note = ''; const bad = [];
  for (const f of fs) try {
    M.textContent = `${f.name} を読み込み中`; log('PDFの読み込み開始 '+f.name); const data = new Uint8Array(await f.arrayBuffer()), lib = await pdfLib();
    const raw = await parsePdf(lib, data.slice(), async (a, b) => { M.textContent = `${f.name}：${b}ページ中${a}ページ目を読み取り中`; await wait(0); }, impKind), name = f.name.replace(/\.pdf$/i, '');
    if (!raw.bars.some(b => b.ev.some(e => e.f))) { log('数字を直接読めないPDF '+f.name); throw Object.assign(new Error('数字が画像になっている'), { name: 'ScanError' }); const im = await pdfImages(lib, data); importing = false; if (last) await openSong(last); if (impKind === 'band') { M.textContent = `${f.name} は、数字を直接読めないPDFでした。画像の読み取りは1つのパートずつなので、「ギター」か「ベース」を選んで、もう一度読み込んでください。`; return; } $('dMenu').close(); aiReset(name); $('aiMsg').textContent = '数字を直接読めないPDFだったので、画像にしました。'; await aiAdd(im); show('dAi'); return; }
    if (raw.other) note = `${KN[impKind]}のTAB譜が見つからなかったので、${KN[kindOf(raw)]}の譜面を読み込みました。`;
    raw.title = /[\p{L}\p{N}]/u.test(raw.title || '') && !/[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(raw.title) ? raw.title : name;   // 文字の対応表が無いPDFでは曲名が文字化けするので、ファイル名を使う
    raw.id = 'x'; const s = Core.sane(raw), key = v => (v.title+'|'+v.sub).replace(/\s/g, ''), have = [...Object.values(songs), ...builtin.filter(b => !songs[b.id])], k = kindOf(s);
    // 同じ曲の、まだ持っていない楽器の譜面なら、その曲のパートとして足す
    const mate = !s.px && have.find(o => sameName(o.title) && sameName(o.title) === sameName(s.title) && !kindsOf(o).has(k) && o.bars.length === s.bars.length);
    if (mate) { const t = clone(mate); await addTo(t, s); S.parts[t.id] = t.px.length; saveS(); last = t.id; count++; note = `「${t.title}」に${KN[k]}を足しました。`; log(`パートを足した ${KN[k]} ${s.bars.length}小節`); continue; }
    let same = have.find(o => key(o) === key(s)); if (same && !kindsOf(same).has(k)) { same = null; s.title += `（${KN[k]}）`; same = have.find(o => key(o) === key(s)); }
    const old = same && songs[same.id];
    s.id = same ? same.id : newId(); if (old && old.ed) { s.id = newId(); s.title += '（読み直し）'; } else if (old) { if (old.sy) s.sy = old.sy; if (old.s2) s.s2 = old.s2; if (old.yt) s.yt = old.yt; if (old.px && !s.px && kindOf(old) === k && old.bars.length === s.bars.length) { s.px = old.px; s.pn = old.pn; } } if (same) { if (same.ar !== undefined) s.ar = same.ar; if (same.cat) s.cat = same.cat; }
    await saveSong(s); last = s.id; count++; log(`PDFの読み込み完了 ${s.bars.length}小節 ${Core.partsOf(s).filter(p => !p.auto).map(p => p.name).join('・')}`);
  } catch (x) { log('PDFの読み込みに失敗 '+f.name, x); bad.push(`${f.name}：${pdfErr(x)}`); }
  importing = false; if (last) { const s = songs[last]; openSong(last); if (!bad.length) { $('dMenu').close(); go('player'); const names = Core.partsOf(s).filter(p => !p.auto).map(p => p.name); hint(count > 1 ? `${count}つの譜面を読み込みました。${note}` : note ? note : s.px ? `${names.join('・')}を読み込みました。上のボタンで切り替えられます。${s.guess ? '音の長さは、数字の並びからの推定です。' : ''}` : s.guess ? `${s.bars.length}小節を読み込みました。音の長さは、数字の並びからの推定です。` : `${s.bars.length}小節を読み込みました。`, 5000); } else homeDraw(); }
  M.textContent = bad.join('\n');
};
async function addTo(t, raw) {
  const o = await kget('orig:'+t.id), n = (t.px || []).length; addParts(t, raw); if (o && o.bars && o.bars.length === t.bars.length) { o.px = clone(t.px); o.pn = t.pn; await kput('orig:'+t.id, o); } await saveSong(t);   // 「直しを全部取り消す」でも、足したパートは残す
  return t.px.length-n;
}
// 「この曲」の画面のパートの一覧
function paUi(msg) {
  const L = $('paL'); L.textContent = ''; $('paM').textContent = msg || (plist.some(p => p.auto) ? 'ベースの画面は、ギターの和音から自動で作っています。本物のベース譜のPDFがあれば、ここで足せます。' : '');
  for (const p of plist) if (!p.auto) {
    const r = el('div', undefined, { className: 'pa' }), i = el('input', undefined, { type: 'text', maxLength: 20, value: p.name, ariaLabel: `${p.name}の名前` }); i.setAttribute('aria-label', `${p.name}の名前`);
    i.onchange = () => { const v = i.value.trim(); if (!v) { i.value = p.name; return; } if (p.i) song.px[p.i-1].name = v; else song.pn = v; saveSong(song); rebuild(); paUi(); }; r.append(i);
    if (p.i) r.append(el('button', '消す', { onclick: () => { stop(); keep(); song.px.splice(p.i-1, 1); Core.nameParts(song); delete S.parts[song.id]; saveS(); saveSong(song); rebuild(); $('bUndo').disabled = false; paUi(`${p.name}を消しました。下の「直しを1つ戻す」で戻せます。`); } })); L.append(r);
  }
}
$('fPart').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f || importing) return; importing = true; stop(); const id = song.id;
  try {
    paUi('PDFを読み込んでいます。'); const lib = await pdfLib(), raw = await parsePdf(lib, new Uint8Array(await f.arrayBuffer()), async (a, b) => { $('paM').textContent = `${b}ページ中${a}ページ目を読み取っています。`; await wait(0); }); if (song.id !== id) return;
    if (!raw.bars.some(b => b.ev.some(x => x.f)) && !raw.px) { paUi('このPDFからは、TAB譜の数字を読み取れませんでした。'); return; } if ((song.px || []).length >= 11) { paUi('これ以上はパートを足せません。'); return; }
    keep(); const n = song.bars.length, m = raw.bars.length, c = await addTo(song, Core.sane({ ...raw, id: 'x' })); rebuild(); $('bUndo').disabled = false; paUi(`${c}つのパートを足しました。${n === m ? '' : `今の曲は${n}小節、足した譜面は${m}小節です。途中からずれるかもしれないので、確かめてください。`}`); log(`パートを${c}つ足した ${m}小節`);
  } catch (x) { log('パートを足せません', x); paUi(pdfErr(x)); } finally { importing = false; }
};
async function pdfImages(lib, data) { const doc = await lib.getDocument({ data, isEvalSupported: false }).promise, out = []; for (let p = 1; p <= Math.min(20, doc.numPages); p++) { const g = await doc.getPage(p), v = g.getViewport({ scale: 1600/g.getViewport({ scale: 1 }).width }), c = canvas(v.width, v.height), x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); await g.render({ canvasContext: x, viewport: v }).promise; out.push(...await cut(c, c.width, c.height)); g.cleanup(); c.width = c.height = 0; await wait(0); } doc.destroy(); return out; }

/* ================ 動画だけで練習する ================ */
function closeVideo(v) { if (!v) return; const u = v.src; v.onerror = v.onseeked = null; try { v.pause(); } catch {} v.remove(); v.removeAttribute('src'); v.load(); if (u) URL.revokeObjectURL(u); }
async function openVideo(f) {
  const v = el('video', undefined, { muted: true, playsInline: true, preload: 'auto', className: 'hid' }); v.setAttribute('muted', ''); v.setAttribute('playsinline', ''); v.src = URL.createObjectURL(f); document.body.append(v);
  try {
    await new Promise((ok, ng) => { const z = setTimeout(() => ng(new Error('動画を開くのに時間がかかりすぎました。')), 20000), end = g => x => { clearTimeout(z); g(x); }; v.onloadedmetadata = end(ok); v.onerror = end(() => ng(new Error('この動画は開けませんでした。mp4かmovで試してください。'))); v.load(); });
    if (!v.videoWidth) throw new Error('この動画には映像がありません。');
    await Promise.race([v.play().then(() => v.pause()).catch(() => {}), wait(4000)]); // iPadは一度動かさないと絵が出ない
    if (!Number.isFinite(v.duration)) { v.currentTime = 1e7; for (let i = 0; i < 40 && !Number.isFinite(v.duration); i++) await wait(100); } if (!Number.isFinite(v.duration)) throw new Error('動画の長さがわかりませんでした。'); return v;
  } catch (e) { closeVideo(v); throw e; }
}
$('fVid').onchange = async e => {
  const f = e.target.files[0], M = $('impMsg'); e.target.value = ''; if (!f) return; stop(); M.textContent = '動画を開いています';
  try { const v = await openVideo(f), dur = v.duration; closeVideo(v); const s = { id: newId(), title: f.name.replace(/\.\w+$/, '').slice(0, 100) || '動画', sub: '動画', bpm: 120, bars: blank(dur, 120), blank: 1, dur }; await saveSong(s); $('dMenu').close(); go('player'); openSong(s.id); const ok = await attach(f); if (ok) hint('右上の「…」でテンポを入れて「曲と譜面を合わせる」を使うと、小節の区切りが曲に合います。', 9000); }
  catch (x) { log('動画を開けません', x); M.textContent = x.message || '動画を開けませんでした。'; }
};

/* ================ 画像・動画の譜面をClaudeに読んでもらう（試作） ================ */
const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
const jpg = c => new Promise((ok, ng) => c.toBlob(b => b ? ok(b) : ng(new Error('画像を作れませんでした。')), 'image/jpeg', .88));
const ai = { items: [], queue: null, next: 0, bars: [], id: '', video: null, ctl: null }; let sample = null;
// 縦長の画像は、何も書かれていない高さで切り分けて、文字が小さくつぶれないようにする
async function cut(src, w, h) {
  const k = Math.min(1, 1600/w, Math.sqrt(15e6/(w*h))), Wd = w*k, H = h*k, n = clamp(Math.round(H/(Wd*.47)), 1, 5), c = canvas(Wd, H); c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); if (n === 1) return [await jpg(c)];
  const sw = 160, sh = Math.min(1600, c.height), t = canvas(sw, sh), x = t.getContext('2d', { willReadFrequently: true }); x.drawImage(c, 0, 0, sw, sh); const d = x.getImageData(0, 0, sw, sh).data, ink = new Float32Array(sh);
  for (let y = 0; y < sh; y++) { let a = 0, b = 255; for (let i = 0; i < sw; i++) { const o = (y*sw+i)*4, g = d[o]*.3+d[o+1]*.59+d[o+2]*.11; a = Math.max(a, g); b = Math.min(b, g); } ink[y] = a-b; }
  const at = [0]; for (let i = 1; i < n; i++) { const mid = sh*i/n, r = sh/n*.35; let best = -1, run = 0, len = 0; for (let y = Math.max(1, mid-r|0); y < Math.min(sh-1, mid+r); y++) { if (ink[y] < 26) { run++; if (run > len) { len = run; best = y-(run>>1); } } else run = 0; } if (best > 0 && len > 2) at.push(best/sh); } at.push(1);
  const out = []; for (let i = 0; i+1 < at.length; i++) { const y0 = at[i]*c.height, hh = (at[i+1]-at[i])*c.height, p = canvas(c.width, hh); p.getContext('2d').drawImage(c, 0, y0, c.width, hh, 0, 0, p.width, p.height); out.push(await jpg(p)); } return out;
}
async function picture(f) { const u = URL.createObjectURL(f), i = new Image(); try { i.src = u; await i.decode(); return await cut(i, i.naturalWidth, i.naturalHeight); } finally { URL.revokeObjectURL(u); } }
const seekTo = (v, t) => new Promise(r => { let fin = false, sk = false, seen = !v.requestVideoFrameCallback; const end = () => { if (!fin) { fin = true; clearTimeout(z); v.onseeked = null; r(); } }, z = setTimeout(end, 2500); if (!seen) v.requestVideoFrameCallback(() => { seen = true; if (sk) end(); }); v.onseeked = () => { sk = true; setTimeout(end, seen ? 30 : 250); }; v.currentTime = t; });
// 1秒ごとに見て、譜面の部分が変わったところだけ画像にする。
// 再生位置の線が動いただけなら変わる列は数本、譜面が切り替わると多くの列が変わる。この差で見分ける
async function collect(v, y0, y1, say, sig) {
  const w = v.videoWidth, h = v.videoHeight, sy = h*y0, sh = Math.max(16, h*(y1-y0)), big = canvas(Math.min(1600, w), sh*Math.min(1, 1600/w)), CW = 120, CH = clamp(Math.round(CW*sh/w), 4, 120), s = canvas(CW*4, CH*4), x = s.getContext('2d', { willReadFrequently: true }), out = []; let last = null, end = 0;
  x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
  for (let t = .2; t < v.duration && !sig.aborted; t += 1) {
    if (out.length >= 80) { end = t; break; } await seekTo(v, t); x.drawImage(v, 0, sy, w, sh, 0, 0, s.width, s.height);
    const d = x.getImageData(0, 0, s.width, s.height).data, g = new Float32Array(CW*CH); for (let i = 0; i < d.length; i += 4) { const p = i/4; g[((p/s.width|0)>>2)*CW+((p%s.width)>>2)] += (d[i]*.3+d[i+1]*.59+d[i+2]*.11)/16; }
    let cols = 0; if (last) for (let c = 0; c < CW; c++) for (let r = 0; r < CH; r++) if (Math.abs(g[r*CW+c]-last[r*CW+c]) > 20) { cols++; break; }
    if (!last || cols > 5) { big.getContext('2d').drawImage(v, 0, sy, w, sh, 0, 0, big.width, big.height); out.push(await jpg(big)); last = g; } say(`動画を確認中：${Math.floor(v.duration)}秒のうち${Math.floor(t)}秒まで　${out.length}枚`);
  } return { out, end };
}
function aiReset(name) { aiClean(); ai.k = impKind === 'b' ? 'b' : 'g'; ai.queue = null; ai.next = 0; ai.bars = []; ai.id = ''; $('aiName').value = name || '読み取った曲'; $('aiMsg').textContent = ''; aiUi(); }
function aiClean() { if (ai.ctl) ai.ctl.abort(); ai.ctl = null; closeVideo(ai.video); ai.video = null; for (const i of ai.items) URL.revokeObjectURL(i.url); ai.items = []; $('aiG').textContent = ''; }
function aiUi() { const busy = !!ai.ctl; $('aiVid').hidden = !ai.video || busy; $('aiForm').hidden = !ai.items.length || !!ai.queue; $('aiGo').hidden = busy || !ai.items.length; $('aiGo').textContent = ai.queue ? '続きから読み取る' : '読み取りを始める'; $('aiStop').hidden = !busy; $('aiOpen').hidden = busy || !ai.bars.length; for (const b of $('aiG').children) b.disabled = busy || !!ai.queue; }
async function aiAdd(blobs) { for (const b of blobs) { const o = { b, on: true, url: URL.createObjectURL(b) }, i = ai.items.push(o), n = el('button', undefined, { ariaLabel: `${i}枚目` }), g = el('img', undefined, { src: o.url, alt: `${i}枚目の画像` }); n.append(g); n.onclick = () => { o.on = !o.on; n.classList.toggle('off', !o.on); n.setAttribute('aria-pressed', o.on); }; $('aiG').append(n); } aiUi(); }
async function preview() { const v = ai.video; if (!v) return; await seekTo(v, clamp($('aiT').value*v.duration, 0, v.duration-.1)); if (v !== ai.video) return; const c = $('aiP'), k = Math.min(1, 900/v.videoWidth); c.width = v.videoWidth*k; c.height = v.videoHeight*k; const x = c.getContext('2d'), a = +$('aiA').value, b = +$('aiB').value; x.drawImage(v, 0, 0, c.width, c.height); x.fillStyle = 'rgba(0,0,0,.65)'; x.fillRect(0, 0, c.width, c.height*a); x.fillRect(0, c.height*b, c.width, c.height*(1-b)); x.strokeStyle = '#ffd56b'; x.lineWidth = 3; x.strokeRect(2, c.height*a, c.width-4, c.height*(b-a)); }
let pvT = 0; const later = () => { clearTimeout(pvT); pvT = setTimeout(preview, 60); };
$('aiT').oninput = later; $('aiA').oninput = e => { if (+$('aiB').value < +e.target.value+.1) $('aiB').value = +e.target.value+.1; later(); }; $('aiB').oninput = e => { if (+$('aiA').value > +e.target.value-.1) $('aiA').value = +e.target.value-.1; later(); };
$('fPic').onchange = async e => {
  const fs = [...e.target.files]; e.target.value = ''; if (!fs.length) return; stop(); $('dMenu').close(); aiReset(fs[0].name.replace(/\.\w+$/, '')); show('dAi'); const M = $('aiMsg'), vid = fs.find(f => /^video/.test(f.type) || /\.(mp4|mov|m4v|webm)$/i.test(f.name)); let bad = 0;
  M.textContent = '画像を準備しています';
  if (vid) { try { const v = await openVideo(vid); if (!$('dAi').open) { closeVideo(v); return; } ai.video = v; $('aiA').value = 0; $('aiB').value = 1; aiUi(); await preview(); M.textContent = '黄色い枠を譜面の部分に合わせてから、「譜面の画像を集める」を押してください。横に流れ続ける譜面は苦手です。'; } catch (x) { log('動画を開けません', x); M.textContent = x.message || '動画を開けませんでした。'; } return; }
  for (const f of fs) { if (!$('dAi').open) return; try { await aiAdd(await picture(f)); } catch (x) { bad++; log('画像を開けません '+f.name, x); } } M.textContent = `${ai.items.length}枚に分けました。譜面が映っていない画像は、タップして外してください。${bad ? `開けない画像が${bad}枚ありました。` : ''}`; aiUi();
};
$('aiPick').onclick = async () => { const M = $('aiMsg'), v = ai.video, c = ai.ctl = new AbortController(); aiUi(); try { const r = await collect(v, +$('aiA').value, +$('aiB').value, s => { M.textContent = s; }, c.signal); if (ai.ctl !== c) return; ai.ctl = null; if (r.out.length) { closeVideo(v); ai.video = null; } await aiAdd(r.out); M.textContent = `${r.out.length}枚集めました。${c.signal.aborted ? '途中で中止しました。' : ''}${r.end ? `80枚になったので、${Math.floor(r.end)}秒のところで止めました。` : ''}いらない画像は、タップして外してください。`; } catch (x) { log('動画の確認に失敗', x); if (ai.ctl === c) ai.ctl = null; M.textContent = '動画の確認中に問題が起きました。'; } aiUi(); };
$('aiStop').onclick = () => { if (ai.ctl) ai.ctl.abort(); }; $('aiX').onclick = () => $('dAi').close(); $('dAi').addEventListener('close', aiClean);
const PROMPT = `You transcribe guitar TAB from images. The images are consecutive: pieces of a page, or frames of a video. For each image, in order, read every complete measure of the 6-line TAB staff, left to right, top to bottom. Return ONLY JSON:
{"images":[{"bars":[{"no":printed measure number or null,"n":8 or 16,"q":quarter notes in the measure,"sec":section label or null,"ev":[{"t":slot,"f":[s1,s2,s3,s4,s5,s6],"tie":bool,"pm":bool,"rest":bool}]}]}]}
f: s1 is the TOP line (high E string), s6 the BOTTOM line. Use the fret number, -1 for x (muted), null for not played. t: 0-based slot in a grid of n equal slots per measure. Use stems, beams and rests when they are shown, otherwise the horizontal spacing. Use n=16 only if sixteenth notes occur. tie=true for held notes written in parentheses. An image without TAB gives {"bars":[]}. Leave out false and null fields. Do not transcribe lyrics. Never invent notes you cannot read.`;
const PROMPTB = PROMPT.replace('guitar TAB', 'bass guitar TAB').replace('6-line TAB staff', '4-line bass TAB staff (ignore any 6-line guitar TAB)').replace('[s1,s2,s3,s4,s5,s6]', '[s1,s2,s3,s4]').replace('s1 is the TOP line (high E string), s6 the BOTTOM line', 's1 is the TOP line (G string), s4 the BOTTOM line (low E string)');
const AIERR = { not_granted: 'Claudeの利用が許可されませんでした。', sampling_disabled: 'このアカウントでは、Claudeの読み取りを使えません。', images_unavailable: 'この画面では、画像の読み取りを使えません。', rate_limited: '使える量の上限に達したか、混み合っています。時間をおいてください。', session_expired: 'ログインが切れています。Claudeに入り直してください。', image_rejected: '画像を受け付けてもらえませんでした。', refused: 'この画像は読み取れませんでした。', invalid_json: '返事の形が崩れていて、譜面にできませんでした。', empty_completion: '返事が空でした。', upstream_error: '通信がうまくいきませんでした。' };
$('aiGo').onclick = async () => {
  const M = $('aiMsg'); if (ai.ctl) return; if (!sample) { M.textContent = 'この画面では、Claudeの読み取りを使えません。Claudeにログインして開いてください。'; return; }
  if (!ai.queue) { const q = ai.items.filter(i => i.on).map(i => i.b); if (!q.length) { M.textContent = '読み取る画像がありません。'; return; } ai.queue = q; ai.next = 0; ai.bars = []; ai.id = newId(); }
  const q = ai.queue, c = ai.ctl = new AbortController(), title = $('aiName').value.trim() || '読み取った曲', bpm = clamp(+$('aiBpm').value || 120, 30, 300); aiUi(); let err = null;
  try {
    const lim = await sample.limits().catch(() => null); if (!lim || !lim.images) throw { code: 'images_unavailable' }; const per = Math.min(2, lim.images.maxCount || 1);
    while (ai.next < q.length && !c.signal.aborted) {
      M.textContent = `${q.length}枚のうち${ai.next+1}枚目を読み取り中。ここまで${ai.bars.length}小節。1回に1分ほどかかることがあります。`; log(`読み取り ${ai.next+1}/${q.length}`);
      const r = await sample.json([{ role: 'user', content: ai.k === 'b' ? PROMPTB : PROMPT }], { images: q.slice(ai.next, ai.next+per), signal: c.signal, modelTier: 'complex' }); if (ai.ctl !== c) return;
      for (const g of (Array.isArray(r) ? r : r && Array.isArray(r.images) ? r.images : [])) ai.bars = Core.joinBars(ai.bars, (g && Array.isArray(g.bars) ? g.bars : []).map(b => Core.readBar(b, ai.k === 'b' ? 4 : 6)).filter(Boolean));
      ai.next += per; if (ai.bars.length) { const s = Core.sane({ id: ai.id, title, sub: '画像から読み取り', ...(ai.k === 'b' ? { k: 'b' } : {}), bpm, bars: ai.bars, at: (songs[ai.id] || {}).at }); if (s) await saveSong(s); } // 途中でも、ここまでを保存
    }
  } catch (x) { if (ai.ctl !== c) return; if (!c.signal.aborted) { err = x; log('読み取りに失敗', x); } }
  const stopped = c.signal.aborted; ai.ctl = null; aiUi(); const n = ai.bars.length, kept = n ? `ここまでの${n}小節は保存しました。` : '';
  if (err || stopped) { M.textContent = `${stopped ? '中止しました。' : AIERR[err.code] || '読み取りの途中で問題が起きました。'}${kept}`; return; }
  if (!n) { ai.queue = null; aiUi(); M.textContent = '譜面を見つけられませんでした。譜面が大きく映った画像で試してください。'; return; }
  $('aiOpen').onclick();
};
$('aiOpen').onclick = () => { const id = ai.id, n = ai.bars.length; $('dAi').close(); go('player'); openSong(id); hint(`${n}小節を読み取りました。元の譜面と見比べて、違うところは「直す」で直してください。`, 10000); };

/* ================ 色 ================ */
const COL = { acc: '#10b981', sub: '#a3e635', now: '#00a870', lyr: '#0891b2' };
const SETS = [['エメラルド', '#10b981', '#a3e635'], ['ライム', '#84cc16', '#34d399'], ['ミント', '#2dd4bf', '#bef264'], ['そら', '#3b82f6', '#67e8f9'], ['すみれ', '#8b5cf6', '#f0abfc'], ['さくら', '#ec4899', '#fda4af'], ['みかん', '#f97316', '#fde047'], ['すみ', '#475569', '#cbd5e1']];
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i+2), 16)), hex = c => '#'+c.map(v => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');
const mix = (a, b, k) => { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v+(y[i]-v)*k)); };
const lum = h => { const [r, g, b] = rgb(h).map(v => { v /= 255; return v <= .03928 ? v/12.92 : ((v+.055)/1.055)**2.4; }); return .2126*r+.7152*g+.0722*b; };
const vs = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y)+.05)/(Math.min(x, y)+.05); };
// 選んだ色が背景に埋もれるときは、読める濃さまで寄せる
const fit = (c, bgs, dark, r = 4.5) => { let o = c; for (let k = 0; k <= 1 && bgs.some(b => vs(o, b) < r); k += .04) o = mix(c, dark ? '#ffffff' : '#000000', k); return o; };
const on = c => vs(c, '#04211a') >= 4.5 ? '#04211a' : vs(c, '#000000') >= vs(c, '#ffffff') ? '#000000' : '#ffffff';
const night = matchMedia('(prefers-color-scheme:dark)'), okHex = v => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
const pal = () => Object.fromEntries(Object.keys(COL).map(k => [k, okHex(S.col[k]) ? S.col[k] : COL[k]]));
function theme() {
  const root = document.documentElement, host = root.dataset.theme, dark = S.mode === 'dark' || (S.mode !== 'light' && (host ? host === 'dark' : night.matches)), c = pal(), bg = dark ? '#0d1714' : '#ffffff', card = dark ? '#16241f' : '#ffffff', page = dark ? mix('#0a1210', c.acc, .05) : mix('#f7faf8', c.acc, .06);
  const loopBg = mix(bg, c.sub, dark ? .26 : .34), nowBg = mix(bg, c.acc, dark ? .3 : .22), v = { bg, card, page, ink: dark ? '#e9f5ef' : '#10231b', soft: dark ? '#a3bbb0' : '#52675d', line: dark ? '#64796f' : '#93a69c', rule: dark ? '#26382f' : '#dbe6e0',
    acc: c.acc, accon: on(c.acc), acct: fit(c.acc, [bg, card, page], dark), tint: mix(card, c.acc, dark ? .2 : .12), sub: c.sub, subon: on(c.sub), hot: fit(c.now, [bg, loopBg], dark), cur: c.now, loop: loopBg, now: nowBg, lyr: fit(c.lyr, [bg, loopBg], dark) };
  v.tinton = fit(c.acc, [v.tint], dark); for (const k in v) root.style.setProperty('--'+k, v[k]); root.dataset.mode = dark ? 'dark' : 'light'; root.style.colorScheme = dark ? 'dark' : 'light';
  for (const b of $('mode').children) b.setAttribute('aria-pressed', b.dataset.v === S.mode);
}
night.addEventListener ? night.addEventListener('change', theme) : night.addListener(theme);
new MutationObserver(theme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
$('mode').onclick = e => { const b = e.target.closest('[data-v]'); if (!b) return; S.mode = b.dataset.v; saveS(); theme(); };
function colUi() {
  const c = pal(), box = $('sets'), L = $('cols'); box.textContent = L.textContent = '';
  for (const [n, a, b] of SETS) { const x = el('button', undefined, { onclick: () => { S.col.acc = a; S.col.sub = b; S.col.now = a; saveS(); theme(); colUi(); } }), d = el('span', undefined, { className: 'duo' }); d.style.background = `linear-gradient(135deg,${a} 50%,${b} 50%)`; x.append(d, n); x.setAttribute('aria-pressed', c.acc === a && c.sub === b); box.append(x); }
  for (const [k, n] of [['acc', 'メインの色'], ['sub', 'くり返しと、選んだ印の色'], ['now', '今弾く場所の色'], ['lyr', '歌詞の色']]) { const r = el('label', undefined, { className: 'colr' }), i = el('input', undefined, { type: 'color', value: c[k], id: 'c_'+k }); i.oninput = () => { S.col[k] = i.value; theme(); }; i.onchange = () => { S.col[k] = i.value; saveS(); theme(); colUi(); }; r.append(el('span', n), i); L.append(r); }
}
$('bCol').onclick = () => { S.col = {}; saveS(); theme(); colUi(); };

/* ================ 画面の切り替え ================ */
let view = 'home', tab = 'home';
function go(v, t) {
  if (v !== 'player' && !$('syncbar').hidden) closeSync();
  if (t && t !== tab) { tab = t; $('pages').scrollTop = 0; } view = v; document.body.dataset.view = v; $('home').inert = v !== 'home'; $('player').inert = v !== 'player';
  for (const [k, i] of [['home', 'tHome'], ['find', 'tFind'], ['gar', 'tGar'], ['set', 'tSet']]) $(i).hidden = k !== tab;
  for (const b of $('tabs').querySelectorAll('[data-t]')) { if (b.dataset.t === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
  $('home').dataset.tab = tab; if (v === 'player') { draw('show'); return; } homeDraw(); if (tab === 'set') setUi(); if (tab === 'gar') gSync(); garUi();
}
$('tabs').onclick = e => { const b = e.target.closest('[data-t]'); if (b) go('home', b.dataset.t); };
$('bAdd').onclick = $('bAdd2').onclick = () => { $('impMsg').textContent = ''; if (!importing) impUi(''); show('dMenu'); };
$('qGo').onclick = () => { go('home', 'find'); $('q').focus(); };
$('mOpen').onclick = () => go('player'); $('mPlay').onclick = $('fPlay').onclick = () => $('bPlay').onclick();
const mini = () => { if (song) $('mT').textContent = song.title; };
function setUi() { colUi(); $('oCount').checked = S.count; $('oUp').checked = S.up; $('oAwake').checked = S.awake && !S.awakeNg; $('oFollow').checked = S.follow; $('oLag').value = S.lag; $('oLagV').textContent = S.lag.toFixed(2)+'秒'; $('log').textContent = logs.slice(-12).join('\n'); $('helpMsg').textContent = $('bkMsg').textContent = ''; }

/* ================ 曲の一覧と検索 ================ */
const META = { renshu: ['TAB譜プレーヤー', ['練習用']] }, CATS = ['アニメ', 'J-POP', 'ロック', 'ボカロ', '洋楽', '練習用'];
const artist = s => s.ar !== undefined ? s.ar : (META[s.id] || [''])[0], catsOf = s => s.cat || (META[s.id] || ['', []])[1];
const subUi = () => { $('sub').textContent = [artist(song), song.sub, `テンポ${song.bpm}`].filter(Boolean).join('・'); };
const all = () => [...builtin.map(b => songs[b.id] || b), ...Object.values(songs).filter(s => !builtin.some(b => b.id === s.id))].sort((a, b) => (S.hits[b.id] || b.at || 0)-(S.hits[a.id] || a.at || 0));
// 全角と半角、ひらがなとカタカナ、大文字と小文字、記号の違いを気にせず探す
const norm = t => { const n = String(t).normalize('NFKC').toLowerCase().replace(/[\u30a1-\u30f6]/g, c => String.fromCharCode(c.charCodeAt(0)-96)), k = n.replace(/[\s\u2010-\u2015・'"’‘“”、。,.!！?？~〜()（）\-_]/g, ''); return k || n.trim(); };
let cat = '', qCat = '', qIn = 'all';
const catList = () => [...new Set([...all().flatMap(catsOf), ...CATS])], usedCats = () => [...new Set(all().flatMap(catsOf))];
function chips(box, list, now, f) { box.textContent = ''; for (const n of ['', ...list]) { const b = el('button', n || 'すべて', { onclick: () => f(n) }); b.setAttribute('aria-pressed', n === now); box.append(b); } }
const partTx = s => s.px || s.k === 'b' ? Core.partsOf(s).filter(p => !p.auto).map(p => p.name).join('・') : '';
function row(s, q) {
  const li = el('li'), b = el('button'), t = el('span', undefined, { className: 'tx' }), i = el('span', [...s.title.replace(/[^\p{L}\p{N}]/gu, '') || '♪'][0].toUpperCase(), { className: 'art' }); i.setAttribute('aria-hidden', 'true');
  t.append(el('b', s.title), el('small', [artist(s), s.sub].filter(Boolean).join('・') || '歌手名なし'), el('small', [`${s.bars.length}小節`, `テンポ${s.bpm}`, s.bars.some(x => x.ly) ? '歌詞あり' : '', partTx(s)].filter(Boolean).join('　'))); b.append(i, t); if (song && s.id === song.id) b.className = 'on';
  b.onclick = () => choose(s.id, q); li.append(b); return li;
}
function choose(id, q) {
  if (q) addHist(q); S.hits[id] = Date.now(); saveS(); if (!song || id !== song.id) openSong(id); go('player');
  const s = findSong(id); if (s && !s.bars.some(b => b.ly) && s.bars.some(b => b.ev.length) && !pick) hint('この曲には、まだ歌詞がありません。', 7000, 'PDFから付ける', () => $('fLy').click());
}
function homeDraw() {
  if (!song) return; const list = all(), used = usedCats(); if (cat && !used.includes(cat)) cat = ''; if (qCat && !used.includes(qCat)) qCat = '';
  chips($('cats'), used, cat, n => { cat = n; homeDraw(); }); $('cats').hidden = !used.length; const u = $('songs'); u.textContent = ''; for (const s of list) if (!cat || catsOf(s).includes(cat)) u.append(row(s)); hero(); if (tab === 'find') find();
}
// 前回の続き。今いる小節の譜面を小さく見せる
function hero() {
  const h = $('hero'), i = barAt(clamp(pos, 0, T.total-EPS)), wide = h.clientWidth > 620, n = Math.min(wide ? 4 : 2, song.bars.length), a = clamp(i, 0, song.bars.length-n), w = wide ? 640 : 320, bw = (w-8)/n; let s = '';
  const NL = cur.nl, G = 55/(NL-1); for (let l = 0; l < NL; l++) s += `<path class="st" d="M4 ${(10+l*G).toFixed(1)}H${w-4}"/>`; for (let k = 0; k <= n; k++) s += `<path class="bl" d="M${4+k*bw} 10V65"/>`;
  for (let k = 0; k < n; k++) { const b = disp[a+k]; for (const e of b.ev) if (e.f) e.f.forEach((v, l) => { if (v !== null) s += `<text class="fr${e.k ? ' k' : ''}" x="${(4+k*bw+(e.t+.5)*bw/b.n).toFixed(1)}" y="${(14.5+l*G).toFixed(1)}" font-size="12">${v < 0 ? 'x' : v}</text>`; }); if (b.rest && !b.ev.length) s += `<text class="rs fr k" x="${4+(k+.5)*bw}" y="42" font-size="12">休み</text>`; }
  h.textContent = ''; const t = el('div', undefined, { className: 'htx' }), b = el('button', undefined, { className: 'hgo', onclick: () => { go('player'); if (!playing) $('bPlay').onclick(); } }), o = el('button', undefined, { className: 'hsh', onclick: () => go('player') });
  t.append(el('small', '前回の続き'), el('b', song.title), el('span', `${artist(song) ? artist(song)+'・' : ''}${i+1} / ${song.bars.length}小節`)); o.setAttribute('aria-label', '譜面を開く'); o.innerHTML = `<svg viewBox="0 0 ${w} 75" aria-hidden="true">${s}</svg>`; b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v16l13-8z"/></svg>'; b.append('続きから'); h.append(t, o, b);
}
function addHist(q) { q = q.trim().slice(0, 60); if (!q) return; S.hist = [q, ...S.hist.filter(x => norm(x) !== norm(q))].slice(0, 12); saveS(); }
function find() {
  const q = $('q').value, k = norm(q), words = q.trim().split(/\s+/).map(norm).filter(Boolean), active = !!(k || qCat), R = $('qRes'); chips($('qCats'), usedCats(), qCat, n => { qCat = n; if (!n) $('q').value = ''; find(); });   // 「すべて」は、入れた言葉も消して全部の曲を出す
  $('qCats').hidden = !usedCats().length;
  for (const b of $('qIn').children) b.setAttribute('aria-pressed', b.dataset.v === qIn); $('q').placeholder = qIn === 'title' ? '曲名' : qIn === 'ar' ? '歌手名' : '曲名や歌手名'; R.textContent = '';
  const H = $('qHist'); H.textContent = ''; H.hidden = active || !S.hist.length;
  if (!H.hidden) { const h = el('div', undefined, { className: 'hd' }); h.append(el('h2', '検索の履歴'), el('button', '全部消す', { onclick: () => { S.hist = []; saveS(); find(); } })); H.append(h); for (const x of S.hist) { const r = el('div', undefined, { className: 'hrow' }), d = el('button', '×', { onclick: () => { S.hist = S.hist.filter(y => y !== x); saveS(); find(); } }); d.setAttribute('aria-label', `${x}を履歴から消す`); r.append(el('button', x, { onclick: () => { $('q').value = x; addHist(x); find(); } }), d); H.append(r); } }
  const hit = all().filter(s => { const a = norm(s.title), b = norm(artist(s)), t = qIn === 'title' ? a : qIn === 'ar' ? b : a+' '+b+' '+norm(s.sub)+' '+norm(partTx(s)); return (!qCat || catsOf(s).includes(qCat)) && (t.includes(k) || words.every(w => t.includes(w))); });
  $('qN').textContent = hit.length ? `${active ? '' : 'すべての曲　'}${hit.length}曲` : '見つかりませんでした。「すべて」を押すと、全部の曲が出ます。'; for (const s of hit) R.append(row(s, q));
}
$('q').oninput = find; $('qForm').onsubmit = e => { e.preventDefault(); addHist($('q').value); $('q').blur(); find(); };
$('qIn').onclick = e => { const b = e.target.closest('[data-v]'); if (b) { if (b.dataset.v === 'all' && qIn === 'all') { $('q').value = ''; qCat = ''; } qIn = b.dataset.v; find(); } };
function catUi() { const box = $('sCats'), mine = catsOf(song); box.textContent = ''; for (const n of catList()) { const b = el('button', n, { onclick: () => { const c = catsOf(song); if (!c.includes(n) && c.length >= 6) return; song.cat = c.includes(n) ? c.filter(x => x !== n) : [...c, n]; saveSong(song); catUi(); } }); b.setAttribute('aria-pressed', mine.includes(n)); box.append(b); } }
$('catF').onsubmit = e => { e.preventDefault(); const n = $('catN').value.trim().slice(0, 12), c = catsOf(song); $('catN').value = ''; if (!n || c.includes(n)) return; song.cat = [...c, n].slice(-6); saveSong(song); catUi(); };

/* ================ 演奏画面の表示・非表示 ================ */
const neckOn = () => compact.matches ? S.neckL : S.neck;
function viewUi() {
  $('nbox').hidden = !neckOn(); $('secs').hidden = !S.secs || !secs.length; $('player').classList.toggle('bare', !!S.bare); $('player').classList.toggle('nospeed', !S.speed); vboxUi(); neck(shown); toolUi();
}
function toolUi() {
  $('bPart').hidden = plist.length < 2; $('bPart').setAttribute('aria-pressed', plist.length > 2 ? cur.i !== 0 : cur.i !== plist[0].i); $('paT').textContent = plist.length > 2 ? 'パート' : plist[1] ? plist[1].name : 'ベース'; $('bNeck').setAttribute('aria-pressed', neckOn()); $('bClick').setAttribute('aria-pressed', vols().click > 0); $('bVoice').setAttribute('aria-pressed', !!(med && !novo)); $('vT').textContent = !med ? '声' : novo ? '声なし' : '声あり';
  $('bVoice').setAttribute('aria-label', med ? `歌声の切り替え。今は${novo ? '声なし' : '声あり'}` : '歌声の切り替え');
}
function setNeck(v) { S[compact.matches ? 'neckL' : 'neck'] = v; saveS(); viewUi(); draw(); }
$('bPart').onclick = () => { if (plist.length > 2) show('dPart'); else if (plist[1]) setPart(plist[cur.i === plist[0].i ? 1 : 0].i); };
$('bNeck').onclick = () => setNeck(!neckOn()); $('nX').onclick = () => setNeck(false);
$('bClick').onclick = () => { const v = vols(); v.click = v.click > 0 ? 0 : .7; saveS(); applyVol(); toolUi(); };
function bare(v) { S.bare = v; saveS(); viewUi(); draw('show'); }
$('bHide').onclick = () => bare(true); $('bBare').onclick = () => { $('dView').close(); bare(true); }; $('bShow').onclick = () => bare(false);
$('bView').onclick = () => { $('oNeck').checked = neckOn(); $('oLy').checked = S.lyric; $('oSecs').checked = S.secs; $('oSpeed').checked = S.speed; $('oVid').checked = S.vid; $('oSize').value = S.size; show('dView'); };
$('oNeck').onchange = e => setNeck(e.target.checked);
for (const [id, k] of [['oLy', 'lyric'], ['oSecs', 'secs'], ['oSpeed', 'speed'], ['oVid', 'vid']]) $(id).onchange = e => { S[k] = e.target.checked; saveS(); viewUi(); if (k === 'lyric') render(); };
compact.addEventListener ? compact.addEventListener('change', viewUi) : compact.addListener(viewUi);

/* ================ PDFから歌詞だけを付ける ================ */
const lyInfo = s => { const n = song.bars.filter(b => b.ly).length; $('lyMsg').textContent = s || (n ? `${n}小節に歌詞が付いています。` : 'まだ歌詞がありません。歌詞の入ったTAB譜のPDFを選ぶと、譜面の上に、弾く位置に合わせて出ます。'); };
// 2つの譜面の小節を、弾く内容が同じところで結ぶ
function matchBars(A, B) {
  const key = b => JSON.stringify(b.ev.map(e => [Math.round(e.t/b.n*48), e.f || 0])), a = A.map(key), b = B.map(key), n = a.length, m = b.length, out = []; let same = 0;
  if (n === m) { for (let i = 0; i < n; i++) { out.push([i, i]); if (a[i] === b[i]) same++; } return { out, rate: same/n }; }
  const w = m+1, d = new Uint16Array((n+1)*w); for (let i = n-1; i >= 0; i--) for (let j = m-1; j >= 0; j--) d[i*w+j] = a[i] === b[j] ? d[(i+1)*w+j+1]+1 : Math.max(d[(i+1)*w+j], d[i*w+j+1]);
  for (let i = 0, j = 0; i < n && j < m;) if (a[i] === b[j]) { out.push([i++, j++]); } else if (d[(i+1)*w+j] >= d[i*w+j+1]) i++; else j++; return { out, rate: out.length/Math.min(n, m) };
}
$('fLy').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f || importing) return; importing = true; stop(); const id = song.id, say = s => { if ($('dMore').open) lyInfo(s); else hint(s, 9000); };
  try {
    say('PDFを読み込んでいます。'); const lib = await pdfLib(), raw = await parsePdf(lib, new Uint8Array(await f.arrayBuffer()), async (a, b) => { say(`${b}ページ中${a}ページ目を読み取っています。`); await wait(0); }, song.k === 'b' ? 'b' : ''), B = raw.bars.map(b => Core.saneBar(b, Core.linesOf(raw))).filter(Boolean); if (song.id !== id) return;
    if (!B.some(b => b.ly)) { say('このPDFからは、歌詞を見つけられませんでした。'); return; }
    const r = matchBars(song.bars, B); if (r.rate < .5) { say('弾く内容が今の曲と合わないので、歌詞は付けませんでした。別の曲のPDFかもしれません。'); return; }
    undo.push(JSON.stringify({ bars: song.bars, px: song.px, pn: song.pn, bpm: song.bpm, sy: song.sy || [], s2: song.s2, ed: song.ed })); let n = 0;
    for (const [i, j] of r.out) if (B[j].ly) { song.bars[i].ly = B[j].ly.map(x => [x[0]*song.bars[i].n/B[j].n, x[1]]); n++; }
    S.lyric = true; saveS(); await saveSong(song); rebuild(); log(`歌詞を付けた ${n}小節`); if ($('dMore').open) $('dMore').close(); hint(`${n}小節に歌詞を付けました。`, 7000, '元に戻す', back);
  } catch (x) { log('歌詞の読み込みに失敗', x); say(pdfErr(x)); } finally { importing = false; }
};

/* ================ 歌声のあり・なし ================ */
let voCtl = null;
function setVoice(n) {
  if (!med || !(n ? alt.n : alt.v) || n === novo) return; if (!$('syncbar').hidden) closeSync(); const was = playing, q = was ? posAt(now()) : pos, cnt = counting(); stop();
  novo = n; if (n) S.novo[song.id] = 1; else delete S.novo[song.id]; saveS(); map = Core.timeMap(T.start, song.bpm, syOf()); setMedia(n ? alt.n : alt.v); pos = q; if (was) play(q, cnt); else draw();
}
function voUi(s) {
  const busy = !!voCtl; $('voMake').hidden = busy || !med || !!alt.n; $('voKara').hidden = busy || !med; $('voMed').hidden = !!med; $('voDel').hidden = busy || !alt.n; $('voStop').hidden = !busy;
  $('voMsg').textContent = s || (!med ? 'アプリが作る音には歌声がありません。手持ちの曲を付けると、歌声のあり・なしを切り替えられます。配信サービスの曲は使えません。' : alt.n ? '「声あり」「声なし」のボタンで切り替えられます。' : '今の音源から声を小さくした音源を作るか、カラオケ版のファイルを付けてください。作ったほうは声が少し残り、ほかの楽器も一部小さくなります。');
}
const voOpen = () => { voUi(); if ($('dMore').open) $('dMore').close(); show('dVoice'); };
$('bVoice').onclick = () => { if (med && alt.n) setVoice(!novo); else voOpen(); }; $('bVo2').onclick = voOpen;
async function useNovo(f, id) {
  const ok = await saveMedia(id, f, 'novo:'); if (song.id !== id || !med) return false; alt.n = f; if (song.s2) { delete song.s2; saveSong(song); } setVoice(true); voUi(ok ? '声なしに切り替えました。「声あり」「声なし」のボタンで、いつでも切り替えられます。' : '声なしに切り替えました。この端末には保存できなかったので、開き直すと消えます。'); return true;
}
$('voMake').onclick = async () => {
  if (voCtl || !alt.v) return; stop(); const c = voCtl = new AbortController(), id = song.id, src = alt.v; voUi('音源を開いています。'); await wait(30); let msg = '';
  try { const f = await Voice.reduce(src, p => { if (voCtl === c) $('voMsg').textContent = `作っています　${Math.floor(p*100)}%`; }, c.signal); if (!f) msg = '中止しました。'; else if (alt.v === src) { voCtl = null; log('声を小さくした音源を作った'); await useNovo(f, id); return; } }
  catch (x) { log('声を小さくできません', x); msg = x && x.name === 'Mono' ? 'この音源は左右の音が同じなので、声だけを小さくできません。カラオケ版のファイルを付けてください。' : x && x.name === 'TooBig' ? x.message : 'この音源からは作れませんでした。カラオケ版のファイルを付けてください。'; }
  finally { if (voCtl === c) voCtl = null; } voUi(msg);
};
$('voStop').onclick = () => { if (voCtl) voCtl.abort(); }; $('dVoice').addEventListener('close', () => { if (voCtl) voCtl.abort(); });
$('fNo').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f || !med) return; stop(); if (novo) setVoice(false); if (await useNovo(f, song.id) && med) $('voMsg').textContent += '譜面とずれるときは、声なしのまま「この曲」の「曲と譜面を合わせる」で直せます。'; };
$('fMed2').onchange = e => { $('dVoice').close(); $('fMed').onchange(e); };
$('voDel').onclick = () => { setVoice(false); alt.n = null; kdel('novo:'+song.id); voUi(); };


/* ================ 花を育てる ================ */
let gar = (() => { let o = null; try { o = JSON.parse(localStorage.getItem('tab.garden') || 'null'); } catch {} return Garden.sane(o); })(), gRef = null, gT = 0, gBusy = false, gAgain = false, pouring = false, trial = null;
if (!S.dev) { S.dev = Garden.uid(); saveS(); }
const gMine = () => gar.dev[S.dev] || (gar.dev[S.dev] = { ml: 0, sec: 0 });
const gSave = soon => { if (trial) return; try { localStorage.setItem('tab.garden', JSON.stringify(gar)); } catch {} clearTimeout(gT); gT = setTimeout(gSync, soon ? 300 : 30000); };
// 共有の保存場所と合わせる。どちらの端末の分も足し合わせるので、減ることはない
async function gSync() {
  if (!cloud || trial) return; if (gBusy) { gAgain = true; return; } gBusy = true;
  try {
    const sn = await cloud.collection('garden').get(); if (trial) { gBusy = false; return; } const d = sn.docs.find(x => x.id === 'main'); let r = null; try { r = d ? JSON.parse(d.data().json) : null; } catch {} const was = JSON.stringify(gar); gar = Garden.merge(gar, r); const now = JSON.stringify(gar);
    if (now !== was) { try { localStorage.setItem('tab.garden', now); } catch {} garUi(); }
    if (now !== JSON.stringify(Garden.sane(r))) await cloud.doc('garden/main').set({ json: now, at: Date.now() });
  } catch (e) { log('花の記録を共有できません', e); }
  gBusy = false; if (gAgain) { gAgain = false; gSync(); }
}
// 再生している間だけ数える。小節が1つ進むごとに水がたまり、弾いた時間は秒で足す
function gBar() {
  const d = Garden.day(), first = !gar.days.includes(d); if (first) { gar.days.push(d); gar.days.sort(); } const v = Garden.look(gar), m = gMine(); m.ml = Math.round((m.ml+v.rate)*100)/100;
  if (first && v.streak > 1 && !pick) { const up = v.streak%7 === 0 && v.streak <= 70; hint(up ? `${v.streak}日連続。もらえる水が${v.combo.toFixed(1)}倍になりました。` : `${v.streak}日連続です。`, 5000); } dropUi();
}
function practice(n) {
  const p = performance.now(), w = waiting(n), q = posAt(n), b = barAt(q), r = gRef; gRef = { p, w, q, b }; if (!r || w || r.w) return;
  const m = gMine(), turns = () => { let t = 0; for (const k in gar.dev) t += gar.dev[k].sec; return Math.floor(t/Garden.SEC); }, was = turns(); m.sec += Math.min(1, (p-r.p)/1000); if (b !== r.b || q < r.q-.5) { gBar(); gSave(); }
  if (turns() > was) { gSave(true); if (!pick) hint('15分弾きました。花に水を1回あげられます。', 8000, '庭を見る', () => { stop(); go('home', 'gar'); }); }
}
const dropUi = () => { const v = Garden.look(gar); $('dw').textContent = `水 ${v.tank}ml`;  };
let dexKey = ''; const starsOf = n => '★'.repeat(n)+'☆'.repeat(Garden.MAX-n);
const left = v => { const s = Garden.SEC-v.sec; return s > 60 ? `あと${Math.ceil(s/60)}分` : `あと${Math.max(1, Math.ceil(s))}秒`; };
function says(v) {
  const P = v.plant; if (!P) return v.have || gar.plants.length ? '次は何を植える？' : 'はじめまして。種を植えてみて'; const d = (Date.now()-P.last)/864e5, l = P.got ? ['今日も弾く？', 'いい音、聞こえてるよ', 'どんな花になると思う？', 'ゆっくりでいいよ'] : ['お水、待ってるね'];
  return v.rights && v.tank ? 'お水がもらえそう！' : P.got && d >= 3 ? `${Math.floor(d)}日ぶりだね。のどがかわいたな` : l[(P.got+v.streak)%l.length];
}
function garUi() {
  dropUi(); if (view !== 'home') return; const v = Garden.look(gar), P = v.plant, x = P ? P.got/P.need : 0;
  if (tab === 'home') { const c = $('gCard'); c.innerHTML = `<span class="gp">${Garden.plant(P && P.k, x)}</span>`; const t = el('span', undefined, { className: 'tx' }); t.append(el('b', P ? `${Garden.stage(x)}まで育っています` : '種を植えましょう'), el('small', v.rights ? `水を${v.rights}回あげられます（たまった水 ${v.tank}ml）` : `${left(v)}弾くと、水をあげられます`), el('small', `★ ${v.stars} / ${v.max}　連続${v.streak}日　1小節${v.rate}ml`)); if (P && !P.got) t.firstChild.textContent = '種が水を待っています'; c.append(t); }
  if (tab !== 'gar' || pouring) return;
  $('gPlant').innerHTML = Garden.plant(P && P.k, x); $('gSay').textContent = says(v); $('gName').textContent = P ? `${P.star > 1 ? `${P.k.name}（星${P.star}をめざす）の` : Garden.RARE[P.k.rare]}${Garden.stage(x)}` : '植木鉢は空です'; $('gGrow').hidden = !P; if (P) { $('gBar').style.width = `${x*100}%`; $('gNum').textContent = `${P.got} / ${P.need}ml`; }
  $('gTank').textContent = `${v.tank}ml`; $('gRight').textContent = `${v.rights}回`; $('gStr').textContent = `${v.rate}ml`; $('gCombo').textContent = `連続${v.streak}日で${v.combo.toFixed(1)}倍${v.stars ? `、星${v.stars}つで+${Math.round(v.bonus*1000)/10}%` : ''}。${v.next ? `あと${v.next}日続けると${(v.combo+.1).toFixed(1)}倍になります。` : '今がいちばん多い2倍です。'}`; $('gSec').style.width = `${v.sec/Garden.SEC*100}%`; $('gLeft').textContent = `次の水やりまで${left(v)}`;
  $('gGo').textContent = P ? '水をあげる' : '種をえらぶ'; $('gGo').classList.toggle('dim', !!P && !(v.rights && v.tank)); $('gMsg').textContent = '';
  const W = $('gWeek'), has = new Set(gar.days), n = new Date(); W.textContent = ''; for (let i = 6; i >= 0; i--) { const d = new Date(n.getFullYear(), n.getMonth(), n.getDate()-i, 12), ok = has.has(Garden.day(d)), e = el('span', '日月火水木金土'[d.getDay()], { className: ok ? 'ok' : '' }); e.setAttribute('aria-label', `${d.getMonth()+1}月${d.getDate()}日 ${ok ? '弾いた' : '弾いていない'}`); W.append(e); }
  $('gDexN').textContent = `★${v.stars} / ${v.max}`; $('gDexB').style.width = `${v.stars/v.max*100}%`; $('gKinds').textContent = `${v.have} / ${v.all}種類`; $('gDone').hidden = !v.complete; const D = $('gDex'), key = JSON.stringify([v.complete, v.dex]); D.classList.toggle('gold', v.complete); if (key === dexKey) return; dexKey = key; D.textContent = '';
  for (const k of Garden.KINDS) { const g = v.dex[k.id]; if (k.extra && !g && !v.complete) continue; const b = el('button', undefined, { className: g ? 'got' : '', onclick: () => flower(k) }); const n = g ? Math.min(Garden.MAX, g.n) : 0; b.innerHTML = Garden.face(k, n); b.append(el('small', g ? k.name : '？？？'), el('small', starsOf(n), { className: 'st3' })); b.setAttribute('aria-label', g ? `${k.name} 星${n}` : `${k.no}番 まだ咲いていない花`); D.append(b); }
}
function flower(k) {
  const g = Garden.look(gar).dex[k.id], F = $('flV'); $('flT').textContent = g ? k.name : '？？？'; F.innerHTML = Garden.face(k, g ? Math.min(Garden.MAX, g.n) : 0); const d = g && new Date(g.at);
  const n = g ? Math.min(Garden.MAX, g.n) : 0;
  $('flM').textContent = g ? `${starsOf(n)}　${Garden.RARE[k.rare]}花。花言葉は「${k.word}」。${d.getFullYear()}年${d.getMonth()+1}月${d.getDate()}日に初めて咲きました。${n < Garden.MAX && !k.extra ? `同じ種がまた出て咲くと、星が${n+1}つになります。` : ''}` : `${Garden.RARE[k.rare]}花です。種の袋から出てきます。咲くまでに水が${Garden.needOf(k, 1)}ml必要です。`; show('dFl');
}
// 3つの袋から1つを選ぶ。中身は、開けた瞬間に決まる
function seeds() {
  const L = $('seedL'); L.textContent = ''; $('seedM').textContent = '1つ選んでください。中身は開けてからのお楽しみです。';
  for (let i = 0; i < 3; i++) { const b = el('button', undefined, { className: 'bag b'+i }); b.setAttribute('aria-label', `${i+1}つ目の袋`); b.innerHTML = '<svg viewBox="0 0 80 100" aria-hidden="true"><path class="bg0" d="M8 16H72L76 92Q40 100 4 92Z"/><path class="bg1" d="M8 16 14 6 20 16 27 6 33 16 40 6 47 16 53 6 60 16 66 6 72 16V24H8Z"/><path class="bg2" d="M40 84C22 72 22 52 40 38C58 52 58 72 40 84"/></svg>'; b.onclick = () => openBag(b); L.append(b); }
  if (!$('dSeed').open) show('dSeed');
}
async function openBag(b) {
  if (Garden.look(gar).plant || b.parentNode.classList.contains('picked')) return; const L = b.parentNode, k = trial && trial.rare !== null ? tryDraw() : Garden.draw(gar); gar.plants.push({ i: Garden.uid(), s: k.id, t: Date.now() }); gar = Garden.sane(gar); gSave(true); log('種を植えた'); const P = Garden.look(gar).plant;
  L.classList.add('picked'); b.classList.add('me', 'r'+k.rare); fx('bag', k.rare); await wait(calm.matches ? 100 : 900); $('seedM').textContent = `${Garden.RARE[k.rare]}種が出ました。${P && P.star > 1 ? `前に咲いた${k.name}の種です。咲くと星が${P.star}つになります。` : 'まだ咲かせたことのない花です。'}咲くまでに水が${P ? P.need : 0}ml必要です。`; L.classList.remove('picked'); L.textContent = ''; L.append(el('button', '植える', { className: 'pri wide', onclick: () => { fx('plant'); $('dSeed').close(); } })); garUi();
}
const fx = (k, v) => { try { audio().fx(k, v); keepLater(); } catch (e) { log('効果音を鳴らせません', e); } };
// 花が咲いたときの「プイーン」と上がる音
function chime(n = 0) { try { const s = audio(), a = s.ac, t = a.currentTime+.05, g = a.createGain(); g.connect(s.out); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.22, t+.03); g.gain.setValueAtTime(.22, t+.3); g.gain.exponentialRampToValueAtTime(.001, t+1.1); for (const [f, w] of [[1, 'sine'], [1.5, 'triangle'], ...(n > 1 ? [[2, 'sine']] : [])]) { const o = a.createOscillator(); o.type = w; o.frequency.setValueAtTime(330*f, t); o.frequency.exponentialRampToValueAtTime(1320*f, t+.42); o.connect(g); o.start(t); o.stop(t+1.15); if (f === 1) o.onended = () => g.disconnect(); } keepLater(); } catch (e) { log('効果音を鳴らせません', e); } }
let pokeN = 0; $('gCard').onclick = () => go('home', 'gar'); $('gPlant').onclick = () => { const s = $('gPlant').querySelector('svg'); if (!s || pouring) return; s.classList.remove('poke'); void s.getBoundingClientRect(); s.classList.add('poke'); fx('touch', pokeN++); const l = ['くすぐったい！', 'もう1曲、聞きたいな', 'サビのところが好き', '葉っぱも聞いてるよ', 'ゆれるの楽しい']; $('gSay').textContent = l[Math.floor(Math.random()*l.length)]; };
$('gGo').onclick = async () => {
  if (pouring) return; const v = Garden.look(gar), P = v.plant; if (!P) { seeds(); return; }
  if (!v.rights) { $('gMsg').textContent = `${left(v)}弾くと、水を1回あげられます。`; return; } if (!v.tank) { $('gMsg').textContent = '水がありません。弾いて小節が進むと、たまります。'; return; }
  const ml = Math.min(v.tank, P.need-P.got); gar.pours.push({ i: Garden.uid(), p: P.i, ml, t: Date.now() }); gar = Garden.sane(gar); gSave(true); log(`水を${ml}mlあげた`); const full = P.got+ml >= P.need; fx('water', calm.matches ? .5 : 1.5);
  pouring = true; const sc = $('gScene'); sc.classList.add('pour'); $('gSay').textContent = 'おいしい！'; await wait(calm.matches ? 200 : 1500); sc.classList.remove('pour'); pouring = false; garUi(); if (view !== 'home' || tab !== 'gar') return;
  $('gPlant').querySelector('svg').classList.add('grow'); if (!full) { $('gMsg').textContent = `${ml}mlあげました。`; return; } bloom(P.k, P.star);
};
// 花が咲いたときの演出。閉じると、次の種を選ぶ
function bloom(k, star) {
  $('blV').innerHTML = `<i class="rays"></i>${Garden.face(k, star)}`; $('blN').textContent = `${k.name}が咲きました`; $('blS').textContent = ''; for (let i = 0; i < Garden.MAX; i++) $('blS').append(el('span', i < star ? '★' : '☆', { className: i < star ? 'on' : '' }));
  $('blM').textContent = star > 1 && !k.extra ? `星が${star}つになりました。花言葉は「${k.word}」。` : `図鑑に入りました。花言葉は「${k.word}」。`; show('dBloom'); chime(k.rare); confetti($('dBloom')); const v = Garden.look(gar); $('blGo').textContent = v.complete && !gar.done ? '図鑑を見る' : '次の種を選ぶ';
}
$('dBloom').addEventListener('cancel', () => { blTry = false; });
$('blGo').onclick = () => { $('dBloom').close(); if (blTry) { blTry = false; return; } const v = Garden.look(gar); if (v.complete && !gar.done) { gar.done = Date.now(); gSave(true); garUi(); party(); } else seeds(); };
function confetti(s) { if (calm.matches) return; const b = el('div', undefined, { className: 'conf' }), c = pal(); for (let i = 0; i < 26; i++) { const e = el('i'); e.style.cssText = `left:${Math.random()*100}%;background:${[c.acc, c.sub, '#f9a8d4', '#fde047'][i%4]};animation-delay:${(Math.random()*.6).toFixed(2)}s;animation-duration:${(1.6+Math.random()).toFixed(2)}s`; b.append(e); } s.append(b); setTimeout(() => b.remove(), 3600); }
function party() { const d = new Date(gar.done || Date.now()); $('doneV').innerHTML = Garden.BASE.map(k => Garden.face(k, 3)).join(''); $('doneM').textContent = `${Garden.BASE.length}種類の花が、全部星3つになりました（${d.getFullYear()}年${d.getMonth()+1}月${d.getDate()}日）。ごほうびに、これからは袋から、にじの花の種が出ます。`; show('dDone'); }
$('gDone').onclick = party;

/* ================ 庭のお試し（確認用） ================ */
// trial がある間は、別の記録で動かす。保存も共有もしないので、本物の記録は変わらない
let blTry = false;
const tryKind = () => Garden.kind($('tyK').value) || Garden.KINDS[0], tryStar = () => clamp(+$('tyS').value || 1, 1, 3);
const tryDays = n => { const t = new Date(); gar.days = Array.from({ length: n }, (_, i) => Garden.day(new Date(t.getFullYear(), t.getMonth(), t.getDate()-i, 12))).sort(); };
const tryT = () => { trial.t += 1; return trial.t; }, tryDone = (msg) => { gar = Garden.sane(gar); garUi(); $('tyMsg').textContent = msg || ''; };
function tryPlay(on) {
  if (pouring || on === !!trial) return; stop(); clearInterval(trial && trial.run);
  if (on) { clearTimeout(gT); try { localStorage.setItem('tab.garden', JSON.stringify(gar)); } catch {} trial = { real: gar, rare: null, t: Date.now()-1e7, day: 0, run: 0 }; gar = Garden.sane(null); log('庭のお試しを始めた'); } else { gar = trial.real; trial = null; log('庭のお試しを終えた'); }
  $('tryBox').hidden = !on; (on ? $('tyV') : document.querySelector('.gtop')).prepend($('gScene')); $('tGar').classList.toggle('trying', on); go('home', 'gar'); $('pages').scrollTop = 0; garUi(); $('tyMsg').textContent = ''; if (!on) gSync();
}
function tryShow(x = $('tyX').value/100) {
  const k = tryKind(), s = tryStar(); $('tyX').value = Math.round(x*100); $('tyXV').textContent = `${Math.round(x*100)}%`; $('gPlant').innerHTML = Garden.plant(k, x, s); $('gName').textContent = `${k.name}　${Garden.stage(x)}（見た目だけの確認）`; $('gSay').textContent = '見た目の確認中';
}
function tryBloom() { if (document.querySelector('dialog[open]')) return; blTry = true; bloom(tryKind(), tryStar()); $('blGo').textContent = '閉じる'; }
function tryGrow() {
  clearInterval(trial.run); const a = performance.now(); let was = -1; try { audio(); keepLater(); } catch {}
  trial.run = setInterval(() => { if (!trial || view !== 'home' || tab !== 'gar') { if (trial) clearInterval(trial.run); return; } const x = Math.min(1, (performance.now()-a)/8000), n = Math.round(x*50); if (n !== was) { was = n; tryShow(x === 1 ? 1 : Math.min(.99, x)); } if (x === 1) { clearInterval(trial.run); tryBloom(); } }, 60);
}
// 毎日15分弾いたことにして進める。1日の小節数は、テンポ180の曲を等倍で弾いた数
function tryNext(n) {
  const born = [], v0 = Garden.look(gar); let streak = v0.streak; const m = gMine();
  for (let i = 0; i < n; i++) {
    streak++; trial.day++; const st = Garden.look(gar).stars; m.ml = Math.round((m.ml+675*Garden.combo(streak)*(1+st*.005))*100)/100; m.sec += Garden.SEC; let v = Garden.look(gar);
    if (!v.plant) { gar.plants.push({ i: Garden.uid(), s: Garden.draw(gar).id, t: tryT() }); v = Garden.look(gar); }
    if (v.rights && v.tank) { const P = v.plant, ml = Math.min(v.tank, P.need-P.got); gar.pours.push({ i: Garden.uid(), p: P.i, ml, t: tryT() }); if (P.got+ml >= P.need) born.push(`${P.k.name}${'★'.repeat(Math.min(3, P.star))}`); }
  }
  tryDays(streak); tryDone(`${trial.day}日目まで進めました。${born.length ? `咲いた花：${born.slice(-8).join('、')}${born.length > 8 ? ` ほか${born.length-8}つ` : ''}` : 'この間に咲いた花はありません。'}`);
}
function tryStars(n) {
  gar.plants = []; gar.pours = []; const L = []; for (let s = 1; s <= 3; s++) for (const k of Garden.BASE) L.push([k, s]); let sum = 0;
  for (const [k, s] of L.slice(0, n)) { const i = Garden.uid(), ml = Garden.needOf(k, s); gar.plants.push({ i, s: k.id, t: tryT() }); gar.pours.push({ i: Garden.uid(), p: i, ml, t: tryT() }); sum += ml; } gMine().ml = sum+Garden.look(gar).tank; gMine().sec = Garden.SEC*(n+1); gar.done = 0;
}
$('tyK').append(...Garden.KINDS.map(k => el('option', `${k.name}（${Garden.RARE[k.rare].replace(/の$/, '')}）`, { value: k.id })));
$('bTry').onclick = () => tryPlay(true); $('tyEnd').onclick = () => tryPlay(false);
$('tyX').oninput = () => { clearInterval(trial.run); tryShow(); }; $('tyK').onchange = $('tyS').onchange = () => { clearInterval(trial.run); tryShow(); };
$('tyGo').onclick = () => { clearInterval(trial.run); $('gGo').onclick(); const m = $('gMsg').textContent; if (m) $('tyMsg').textContent = m; }; $('tyGrow').onclick = tryGrow; $('tyBloom').onclick = tryBloom;
$('tryBox').onclick = e => {
  const b = e.target.closest('[data-ty]'); if (!b || pouring) return; const [k, a] = b.dataset.ty.split(':'), n = +a; clearInterval(trial.run); const m = gMine();
  if (k === 'ml') { m.ml += n; tryDone(`水を${n}ml足しました。`); } else if (k === 'sec') { m.sec += Garden.SEC; tryDone('15分弾いたことにしました。'); }
  else if (k === 'day') tryNext(n); else if (k === 'streak') { tryDays(clamp(Math.floor(+$('tyD').value || 0), 0, 400)); const v = Garden.look(gar); tryDone(`連続${v.streak}日。1小節で${v.rate}mlです。`); }
  else if (k === 'bag') { gar.plants = gar.plants.filter(p => gar.pours.some(q => q.p === p.i) && !(Garden.look(gar).plant && Garden.look(gar).plant.i === p.i)); gar = Garden.sane(gar); trial.rare = n; garUi(); seeds(); }
  else if (k === 'stars') { tryStars(n); if (n === 89) { const L = Garden.look(gar), x = Garden.BASE.find(q => L.dex[q.id].n < 3); gar.plants.push({ i: Garden.uid(), s: x.id, t: tryT() }); m.ml += Garden.needOf(x, 3); tryDone('最後の1つを植えました。「水をあげる」を押すと、全部そろいます。'); } else tryDone(n ? `星を${n}個にしました。` : ''); }
  else if (k === 'reset') { gar = Garden.sane(null); trial.day = 0; tryDone('最初の状態に戻しました。'); }
};

const tryDraw = () => { const v = Garden.look(gar), r = trial.rare, L = Garden.BASE.filter(k => k.rare === r && !(v.dex[k.id] && v.dex[k.id].n >= 3)); trial.rare = null; return L.length ? L[Math.floor(Math.random()*L.length)] : Garden.draw(gar); };

/* ================ 始まり ================ */
(async () => {
  log('起動 '+navigator.userAgent.replace(/^Mozilla\/5\.0 /, '').slice(0, 90));
  try { builtin = (window.SONGS || []).map(Core.unpack).filter(Boolean); } catch (e) { log('最初の曲を読めません', e); }
  const local = async () => { const r = await kvTry('readonly', s => s.getAll(IDBKeyRange.bound('song:', 'song:\uffff'))); for (const x of r.v || []) { const v = Core.sane(x); if (v && !((songs[v.id] || {}).at >= (v.at || 1))) songs[v.id] = v; } return true; }, l = local();
  if (!await Promise.race([l, wait(3000)])) { log('端末の保存場所の返事が遅い'); l.then(() => { log('端末の保存場所につながった'); const id = S.last ? S.last.id : S.song; if (songs[id] && (!song || !songs[song.id] || song.id === id)) refresh(song.id); }); }
  S.hist = S.hist.slice(0, 12); theme(); viewUi(); rateUi(); toolUi(); setUi(); go('home', 'home'); openSong(S.song, S.last && S.last.id === S.song ? S.last : null);
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1), inApp = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  const an = /Android/.test(navigator.userAgent); $('addApp').hidden = !(ios || an) || inApp || !!S.addX; $('addIos').hidden = an; $('addAn').hidden = !an;
  let ask = null; window.addEventListener('beforeinstallprompt', e => { if (!an) return; e.preventDefault(); ask = e; $('addGo').hidden = false; $('addAn').hidden = true; }); window.addEventListener('appinstalled', () => { $('addApp').hidden = true; });
  $('addGo').onclick = async () => { if (!ask) return; const e = ask; ask = null; $('addGo').hidden = true; $('addAn').hidden = false; e.prompt(); try { await e.userChoice; } catch {} };
  $('addX').onclick = () => { S.addX = 1; saveS(); $('addApp').hidden = true; };
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  // 更新：新しい版が裏で全部そろってから知らせる。押すまでは今の版のまま動く
  if ('serviceWorker' in navigator) {
    let reg = null, going = false; const sw = navigator.serviceWorker, had = !!sw.controller, found = () => { if (reg.waiting && sw.controller) $('upd').hidden = false; };
    const check = async () => { if (!reg) return; try { await reg.update(); } catch { return false; } const w = reg.installing; if (w) await new Promise(r => { const f = () => { if (w.state !== 'installing') r(); }; w.addEventListener('statechange', f); setTimeout(r, 60000); f(); }); found(); return true; };
    sw.addEventListener('controllerchange', () => { if (had && going) location.reload(); });
    sw.register('sw.js', { updateViaCache: 'none' }).then(r => { reg = r; found(); check(); }).catch(e => log('更新と通信なしの準備ができません', e));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
    $('updGo').onclick = () => { stop(); going = true; if (reg && reg.waiting) reg.waiting.postMessage('go'); setTimeout(() => location.reload(), 3000); };
    $('updCk').onclick = async () => { const M = $('updMsg'); M.textContent = '確かめています。'; const ok = await check(); M.textContent = ok ? (reg.waiting ? '新しい版があります。上の「更新する」を押してください。' : '今の版がいちばん新しい版です。') : '確かめられませんでした。通信を確かめてください。'; };
  }
  // ファイルへの保存は、ブラウザのダウンロードを使う
  files = { save: async ({ filename, data }) => { const u = URL.createObjectURL(new Blob([data], { type: /json$/.test(filename) ? 'application/json' : 'text/plain' })), a = el('a', undefined, { href: u, download: filename }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000); } };
  $('bBack').hidden = $('bLogF').hidden = false; return;
  claude.use('sample').then(s => { sample = s; }).catch(() => {}); claude.use('downloads').then(d => { files = d; $('bBack').hidden = $('bLogF').hidden = !d; }).catch(() => {});
  $('bBack').hidden = $('bLogF').hidden = !files;
  try { cloud = await claude.use('db'); if (cloud) { await syncAll(); await gSync(); if (view === 'home') homeDraw(); } } catch (e) { log('共有を使えません', e); }
})();
window.tabApp = { get state() { return { playing, pos: playing ? posAt(now()) : pos, view: playing ? posAt(viewAt()) : pos, loop, rate: S.rate, idx, voices: snd ? snd.voices.size : 0, bar: barAt(playing ? posAt(now()) : pos)+1, media: med ? med.currentTime : null, medOn, medPaused: med ? med.paused : null, perf, awake: awake ? !awake.paused : null, bars: song ? song.bars.length : 0, total: T.total, id: song && song.id, waiting: playing && waiting(now()), pick, novo, screen: view+'/'+tab, undo: undo.length, audio: snd ? snd.ac.state : '' }; }, get song() { return song; }, get songs() { return songs; }, get T() { return T; }, get map() { return map; }, get snd() { return snd; }, get media() { return med; }, get logs() { return logs; }, S, ai, go, get gar() { return gar; }, set gar(v) { gar = Garden.sane(v); gSave(true); garUi(); }, gSync, garUi, get alt() { return alt; }, setPart, get cur() { return cur; }, get parts() { return plist; }, get disp() { return disp; }, setLoop, clearLoop, seek, setRate, play, stop, openSong, syncAll };
})();
