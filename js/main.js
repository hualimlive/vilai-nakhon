// วิไลนคร — controller: turn flow, human input, bot turns, HUD, modals, save/load.
import * as G from './game.js';
import * as AI from './ai.js';
import * as RV from './review.js';
import { Renderer, RES_EMO as EMO } from './render.js';
import { Renderer3D, webglAvailable } from './render3d.js';
import { Sound } from './audio.js';
import { RESOURCES, MAPS } from './board.js';
import { shuffle } from './rng.js';

const $ = sel => document.querySelector(sel);
const RN = { wood: 'ไม้', brick: 'อิฐ', sheep: 'แกะ', wheat: 'ข้าว', ore: 'แร่' };
const DEV = {
  knight: { emo: '🛡️', name: 'ทหาร', desc: 'ย้ายโจรไปช่องอื่น แล้วขโมยของ 1 ชิ้น (ใช้ก่อนทอยเต๋าก็ได้)' },
  vp: { emo: '🏛️', name: 'อนุสาวรีย์', desc: '+1 แต้ม นับให้อัตโนมัติ (คนอื่นมองไม่เห็นจนจบเกม)' },
  roadBuilding: { emo: '🛤️', name: 'สร้างถนนฟรี', desc: 'สร้างถนนฟรี 2 เส้น' },
  yearOfPlenty: { emo: '🎁', name: 'รับของฟรี 2 ชิ้น', desc: 'เลือกรับของ 2 ชิ้นจากธนาคาร' },
  monopoly: { emo: '📢', name: 'ผูกขาด', desc: 'เลือกของ 1 ชนิด ทุกคนต้องส่งของชนิดนั้นมาให้ทั้งหมด' },
};
const SAVE_KEY = 'vilai-save-v1';
const SET_KEY = 'vilai-settings-v1';
const SPD = { slow: 1.6, normal: 1, fast: 0.55 };
const DIFF = { easy: 'สบาย ๆ', normal: 'ปกติ', hard: 'เก่ง' };

const settings = Object.assign(
  { ts: 1.22, music: true, sfx: true, speed: 'normal', difficulty: 'normal', diceDeck: false, mapType: 'classic', opponents: ['papa', 'iw', 'base'], guide: true },
  JSON.parse(localStorage.getItem(SET_KEY) || '{}'),
);
if (!settings.v2) { settings.ts = 1.22; settings.v2 = true; localStorage.setItem(SET_KEY, JSON.stringify(settings)); }  // 2026-12: biggest text by default

// 3D cartoon board when WebGL works (setting g3d=false or ?g=2d forces the flat 2D board).
const want3D = settings.g3d !== false && new URLSearchParams(location.search).get('g') !== '2d' && webglAvailable();
let R;
try { R = want3D ? new Renderer3D($('#board')) : new Renderer($('#board')); }
catch (e) {
  console.warn('3D renderer failed, using 2D', e);
  const old = $('#board'), fresh = old.cloneNode(false); old.replaceWith(fresh);  // a canvas keeps its first context type
  R = new Renderer(fresh);
}
window.__vilai = { get R() { return R; }, get S() { return S; } };  // debug handle
const snd = new Sound();
let S = null;            // game state
let busy = false;        // animations / bot turn in progress
let mode = null;         // board pick in progress
let humanResolve = null; // resolves when the human ends the turn
let undoStack = [];

// ---------- small helpers ----------
const sleep = ms => new Promise(r => setTimeout(r, ms * SPD[settings.speed]));
const resStr = r => RESOURCES.filter(k => r[k]).map(k => `${EMO[k]}×${r[k]}`).join(' ');
const costStr = cost => Object.entries(cost).map(([k, n]) => EMO[k].repeat(n)).join('');
const banner = t => { clearTimeout(flashT); flashT = null; $('#banner').classList.remove('hint'); $('#banner').textContent = t; };
let flashT = null;
/** Short hint in the banner (e.g. why a button can't be used), then the previous text comes back. */
function flash(t) {
  const el = $('#banner'), prev = flashT ? el.dataset.prev : el.textContent;
  clearTimeout(flashT);
  el.dataset.prev = prev; el.textContent = t; el.classList.add('hint');
  snd.click();
  flashT = setTimeout(() => { el.textContent = prev; el.classList.remove('hint'); flashT = null; }, 2600);
}
// Event log: what everybody did, so mom can look back. `mine` = it affected her (shown again at her turn).
let eventLog = [], forMom = [];
function ev(t, mine = false) {
  banner(t);
  eventLog.push(t);
  if (eventLog.length > 40) eventLog.shift();
  if (mine) forMom.push(t);
}
const isLight = hex => { const n = parseInt(hex.slice(1), 16); return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 200; };
const myTurn = () => S && S.phase !== 'setup' && S.phase !== 'over' && S.current === 0 && !busy && !mode;

function saveSettings() { localStorage.setItem(SET_KEY, JSON.stringify(settings)); applySettings(); }
function applySettings() {
  document.documentElement.style.setProperty('--ts', settings.ts);
  snd.sfxOn = settings.sfx;
  snd.setMusic(settings.music);
  requestAnimationFrame(() => R.resize());
}
function save() {
  if (S && S.phase !== 'over') localStorage.setItem(SAVE_KEY, JSON.stringify(S));
  else localStorage.removeItem(SAVE_KEY);
}

// ---------- HUD ----------
// 3D-rendered character portraits (icons/av/*.png); falls back to the emoji if an image is missing.
const avKey = p => (p.id === 0 && !p.isBot ? 'mom' : p.personality);
const avImg = (key, emo) => `<img class="avi" src="icons/av/${key}.png" alt="" onerror="this.replaceWith(document.createTextNode('${emo}'))">`;
function renderPlayers() {
  const order = [0, 1, 2, 3].map(i => (S.first + i) % 4);
  $('#players').innerHTML = order.map(pid => {
    const p = S.players[pid];
    const vp = p.isBot ? G.publicVP(S, pid) : G.totalVP(S, pid);
    const badges = (S.longestRoad === pid ? '<span class="badge" title="ถนนยาวสุด +2">🛤️<span class="blbl"> ถนนยาวสุด +2</span></span>' : '')
      + (S.largestArmy === pid ? '<span class="badge" title="ทหารมากสุด +2">🛡️<span class="blbl"> ทหารมากสุด +2</span></span>' : '')
      + (p.oasisBonus ? '<span class="badge" title="บุกเบิกเกาะโอเอซิส +2">🌴<span class="blbl"> โอเอซิส +2</span></span>' : '');
    const active = S.current === pid && S.phase !== 'over' ? 'active' : '';
    return `<div class="pcard ${active} ${isLight(p.color) ? 'light' : ''}" id="pc${pid}" data-pid="${pid}" style="--c:${p.color}">
      <div class="top"><span class="av">${avImg(avKey(p), p.avatar)}</span><span class="nm">${p.name}</span><span class="vp">${vp}</span></div>
      <div class="sub">${active ? '<span class="now">▶ ตานี้</span>' : ''}<span class="st-cards">📦${G.total(p.res)}</span><span class="st-ext">⭐${p.dev.length}</span><span class="st-ext">🛡️${p.knights}</span><span class="st-ext">🛤️${S.roadLens[pid]}</span>${badges}</div>
    </div>`;
  }).join('');
}
$('#players').addEventListener('click', e => {
  const card = e.target.closest('.pcard[data-pid]');
  if (!card || !S) return;
  const pid = +card.dataset.pid, p = S.players[pid];
  const vp = p.isBot ? G.publicVP(S, pid) : G.totalVP(S, pid);
  flash(`${p.avatar} ${p.name}: ${vp} แต้ม · 📦${G.total(p.res)} · ⭐${p.dev.length} · 🛡️${p.knights} · 🛤️${S.roadLens[pid]}`);
});
function renderStore() {
  const p = S.players[0];
  $('#store').innerHTML = RESOURCES.map(r =>
    `<div class="slot ${p.res[r] ? '' : 'zero'}" id="slot-${r}"><span class="e">${EMO[r]}</span><span class="n">${p.res[r]}</span></div>`,
  ).join('') + `<div class="slot ${p.dev.length ? '' : 'zero'}" id="slot-dev"><span class="e">⭐</span><span class="n">${p.dev.length}</span></div>`;
}
let mainLockUntil = 0;  // right after rolling, the same big button becomes "end turn": ignore a habit double-tap
function updateButtons() {
  const m = $('#btnMain');
  const mt = myTurn();
  if (S && S.current === 0 && S.phase === 'main') { m.innerHTML = '<span class="i">✅</span>จบตาของแม่'; m.classList.add('end'); }
  else { m.innerHTML = '<span class="i">🎲</span>ทอยเต๋า'; m.classList.remove('end'); }
  const off = (el, v) => { el.classList.toggle('off', v); el.setAttribute('aria-disabled', v); };
  off(m, !(mt && (S.phase === 'roll' || S.phase === 'main')) || Date.now() < mainLockUntil);
  off($('#btnBuild'), !(mt && S.phase === 'main'));
  off($('#btnTrade'), !(mt && S.phase === 'main'));
  off($('#btnDev'), !mt);
  off($('#btnUndo'), !(mt && undoStack.length));
}
/** Why a button can't be used right now (shown when she taps a grey button). */
function whyNot(btn) {
  if (!S) return '';
  if (mode) return 'เลือกจุดบนแผนที่ให้เสร็จก่อนนะ';
  if (S.phase === 'setup') return 'ตอนนี้วางบ้านกับถนนเริ่มต้นก่อนนะ';
  if (S.phase === 'over') return 'เกมจบแล้ว — เริ่มเกมใหม่ได้ที่ ⚙️ เมนู';
  if (S.current !== 0 || busy) return S.current !== 0 ? `รอ ${S.players[S.current].name} เล่นก่อนนะ` : 'รอสักครู่นะ';
  if (btn === 'undo') return 'ยังไม่มีอะไรให้ย้อน';
  if (btn === 'main') return 'รอสักครู่นะ';
  if (S.phase === 'roll') return 'ต้องกด 🎲 ทอยเต๋าก่อนนะ';
  return '';
}
function updateHUD() {
  if (!S) return;
  renderPlayers();
  renderStore();
  updateButtons();
  R.redraw();
  updateGuide();
}

// ---------- guide: where can mom still build a house? ----------
/** Free house spots (nobody next to them) reachable with at most 2 more of her roads. n = roads needed. */
function guideSpots() {
  const b = S.board, own = o => o && o.p === 0;
  const free = v => G.vertexFreeForSettlement(S, v);
  const dist = new Map(), q = [];
  b.vertices.forEach((v, i) => {
    if (own(S.vOwner[i]) || v.edges.some(e => S.eOwner[e] === 0)) { dist.set(i, 0); q.push(i); }
  });
  while (q.length) {
    const v = q.shift(), d = dist.get(v);
    if (d >= 2) continue;
    if (S.vOwner[v] && !own(S.vOwner[v])) continue;  // other players' houses block routes
    for (const e of b.vertices[v].edges) {
      if (S.eOwner[e] !== null && S.eOwner[e] !== 0) continue;
      const ed = b.edges[e], w = ed.a === v ? ed.b : ed.a;
      const nd = d + (S.eOwner[e] === 0 ? 0 : 1);
      if (!dist.has(w) || dist.get(w) > nd) { dist.set(w, nd); q.push(w); }
    }
  }
  const legal = new Set(G.legalSettlements(S, 0));
  const out = [];
  for (const [v, d] of dist) if (free(v)) out.push({ v, n: legal.has(v) ? 0 : Math.max(1, d) });
  // keep the board calm: the nearest spots only (2-road spots only when nothing is closer)
  const near = Math.min(2, ...out.map(x => Math.max(1, x.n)));
  return out.filter(x => x.n === 0 || x.n <= near);
}
function updateGuide() {
  const btn = $('#guideBtn');
  const show = typeof R.setGuide === 'function' && S && S.current === 0 && (S.phase === 'roll' || S.phase === 'main');
  btn.classList.toggle('hidden', !show);
  btn.classList.toggle('on', !!settings.guide);
  if (typeof R.setGuide !== 'function') return;
  R.setGuide(show && settings.guide && !mode ? guideSpots() : null);
}
$('#guideBtn').onclick = () => {
  snd.click();
  settings.guide = !settings.guide; saveSettings(); updateGuide();
  flash(settings.guide ? '🟢 สร้างบ้านได้เลย · 🟡 ต้องต่อถนนก่อน (ตัวเลข = กี่เส้น)' : 'ปิดไกด์แล้ว');
};

// ---------- animations ----------
function centerOf(el) {
  if (!el) return { x: innerWidth / 2, y: innerHeight / 2 };
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}
const cardPos = pid => centerOf(document.querySelector(`#pc${pid} .av`));
const slotPos = r => centerOf($(`#slot-${r}`));
const posFor = (pid, r) => (pid === 0 && r ? slotPos(r) : cardPos(pid));
const boardCenter = () => centerOf($('#board'));

function fly(ch, from, to, delay = 0) {
  const dur = 700 * SPD[settings.speed];
  return new Promise(res => {
    const el = document.createElement('div');
    el.className = 'fly';
    el.textContent = ch;
    el.style.transform = `translate(${from.x}px, ${from.y}px) scale(1.25)`;
    el.style.transitionDuration = `${dur}ms`;
    el.style.opacity = '0';
    document.body.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '1';
      el.style.transform = `translate(${to.x}px, ${to.y}px) scale(0.85)`;
    }, 30 + delay);
    setTimeout(() => { el.remove(); res(); }, 60 + delay + dur);
  });
}
function pulse(sel) {
  const el = $(sel);
  if (!el) return;
  el.classList.remove('pulse');
  void el.offsetWidth;
  el.classList.add('pulse');
}
async function animateGains(gains) {
  const jobs = [];
  let k = 0;
  for (const g of gains) {
    const from = R.clientOf('hex', g.hex);
    for (let i = 0; i < g.n; i++) jobs.push(fly(EMO[g.res], from, posFor(g.pid, g.res), (k++) * 90));
  }
  snd.coin();
  await Promise.all(jobs);
  updateHUD();
  for (const g of gains) if (g.pid === 0) pulse(`#slot-${g.res}`);
}
async function animTrade(a, b, giveA, giveB) {
  const jobs = [];
  let k = 0;
  for (const r of RESOURCES) {
    for (let i = 0; i < (giveA[r] || 0); i++) jobs.push(fly(EMO[r], posFor(a, r), posFor(b, r), (k++) * 90));
    for (let i = 0; i < (giveB[r] || 0); i++) jobs.push(fly(EMO[r], posFor(b, r), posFor(a, r), (k++) * 90));
  }
  snd.coin();
  await Promise.all(jobs);
  updateHUD();
}
function bubble(pid, text, ms = 4500) {
  if (!text) return;
  const card = $(`#pc${pid}`);
  if (!card) return;
  const r = card.getBoundingClientRect();
  const el = document.createElement('div');
  el.className = 'bubble';
  el.textContent = text;
  const tall = innerHeight > innerWidth;  // portrait: cards are on top, so the bubble goes below the card
  el.style.left = `${tall ? r.left + 6 : r.right + 10}px`;
  el.style.top = `${tall ? r.bottom + 8 : r.top + 4}px`;
  $('#bubbles').appendChild(el);
  const over = el.getBoundingClientRect().right - (innerWidth - 6);
  if (over > 0) el.style.left = `${parseFloat(el.style.left) - over}px`;
  setTimeout(() => el.remove(), ms * SPD[settings.speed]);
}
const FACES = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
function setDie(i, n) {
  document.querySelectorAll('#dice .die')[i].innerHTML =
    Array.from({ length: 9 }, (_, k) => (FACES[n].includes(k) ? '<i></i>' : '<span></span>')).join('');
}
async function animDice(d) {
  const el = $('#dice');
  el.classList.remove('hidden');
  el.classList.add('rolling');
  $('#diceSum').textContent = '';
  const end = Date.now() + 650 * SPD[settings.speed];
  // Visual shuffle only; the result `d` was already decided by the fair RNG.
  while (Date.now() < end) {
    setDie(0, 1 + Math.floor(Math.random() * 6));
    setDie(1, 1 + Math.floor(Math.random() * 6));
    await new Promise(r => setTimeout(r, 80));
  }
  el.classList.remove('rolling');
  setDie(0, d[0]); setDie(1, d[1]);
  $('#diceSum').textContent = `= ${d[0] + d[1]}`;
}

// ---------- board picking ----------
function awaitPick(type, cands, cancellable, label) {
  return new Promise(res => {
    mode = { type, cands, sel: null, res };
    if (R.setGuide) R.setGuide(null);
    R.setHighlight(type, cands);
    $('#pickbar').classList.remove('hidden');
    $('#right').classList.add('picking');
    $('#picktext').textContent = 'แตะจุดที่กระพริบบนแผนที่';
    mode.t = 0;
    $('#pickOk').disabled = true;
    $('#pickOk').textContent = `✔ ${label}`;
    $('#pickCancel').classList.toggle('hidden', !cancellable);
    updateButtons();
  });
}
function endPick(val) {
  const m = mode;
  mode = null;
  R.setHighlight(null);
  $('#pickbar').classList.add('hidden');
  $('#right').classList.remove('picking');
  updateButtons();
  updateGuide();
  if (m) m.res(val);
}
// Board input: a tap picks; one-finger drag pans (when zoomed); two-finger pinch or mouse wheel zooms.
const touches = new Map();
let gesture = null;  // { kind: 'tap' | 'pan' | 'pinch', x0, y0, d0, mx, my }
const boardXY = e => { const rc = $('#board').getBoundingClientRect(); return [e.clientX - rc.left, e.clientY - rc.top]; };
function boardTap(x, y) {
  if (!mode) return;
  const c = R.pick(x, y, mode.type, mode.cands);
  if (c === null) { $('#picktext').textContent = 'ยังไม่โดน ลองแตะใกล้ ๆ จุดที่กระพริบ'; return; }
  const now = Date.now();
  if (mode.sel === c) {  // second tap on the same spot confirms (not an accidental quick double-tap)
    if (now - mode.t > 450) endPick(c);
    return;
  }
  snd.click();
  mode.sel = c; mode.t = now;
  R.setSelected(mode.type, c, S.players[S.current].color);
  $('#pickOk').disabled = false;
  $('#picktext').textContent = 'แตะจุดเดิมอีกครั้ง หรือกดปุ่ม ✔ สีเขียว';
}
function pinchInfo() {
  const [a, b] = [...touches.values()];
  return { d: Math.hypot(a[0] - b[0], a[1] - b[1]), mx: (a[0] + b[0]) / 2, my: (a[1] + b[1]) / 2 };
}
const canZoom = () => typeof R.zoomAt === 'function';
function updateZoomBtn() {
  const cz = canZoom();
  $('#zoomOut').classList.toggle('hidden', !cz);
  $('#zoomIn').classList.toggle('hidden', !cz);
  $('#zoomReset').classList.toggle('hidden', !(cz && R.zoomed));
}
$('#board').addEventListener('pointerdown', e => {
  try { $('#board').setPointerCapture(e.pointerId); } catch { /* synthetic pointers */ }
  touches.set(e.pointerId, boardXY(e));
  if (touches.size === 1) { const [x, y] = boardXY(e); gesture = { kind: 'tap', x0: x, y0: y, lx: x, ly: y }; }
  else if (touches.size === 2 && canZoom()) { const p = pinchInfo(); gesture = { kind: 'pinch', d0: p.d, mx: p.mx, my: p.my }; }
  else gesture = { kind: 'none' };
});
$('#board').addEventListener('pointermove', e => {
  if (!touches.has(e.pointerId) || !gesture) return;
  touches.set(e.pointerId, boardXY(e));
  if (gesture.kind === 'pinch' && touches.size === 2) {
    const p = pinchInfo();
    R.panBy(gesture.mx, gesture.my, p.mx, p.my);
    R.zoomAt(p.d / gesture.d0, p.mx, p.my);
    Object.assign(gesture, { d0: p.d, mx: p.mx, my: p.my });
    updateZoomBtn();
    return;
  }
  if (touches.size !== 1) return;
  const [x, y] = boardXY(e);
  if (gesture.kind === 'tap' && Math.hypot(x - gesture.x0, y - gesture.y0) > 12) gesture.kind = canZoom() && R.zoomed ? 'pan' : 'none';
  if (gesture.kind === 'pan') { R.panBy(gesture.lx, gesture.ly, x, y); gesture.lx = x; gesture.ly = y; }
});
const endTouch = e => {
  if (!touches.has(e.pointerId)) return;
  touches.delete(e.pointerId);
  if (gesture && gesture.kind === 'tap' && e.type === 'pointerup' && touches.size === 0) boardTap(gesture.x0, gesture.y0);
  if (touches.size === 0) gesture = null;
  else if (gesture && gesture.kind === 'pinch') { const [x, y] = [...touches.values()][0]; gesture = { kind: 'pan', lx: x, ly: y }; }
};
$('#board').addEventListener('pointerup', endTouch);
$('#board').addEventListener('pointercancel', endTouch);
$('#board').addEventListener('wheel', e => {
  if (!canZoom()) return;
  e.preventDefault();
  const [x, y] = boardXY(e);
  R.zoomAt(Math.exp(-e.deltaY * 0.0015), x, y);
  updateZoomBtn();
}, { passive: false });
$('#zoomOut').onclick = () => { if (!canZoom()) return; snd.click(); R.zoomStep(0.82); updateZoomBtn(); };
$('#zoomIn').onclick = () => { if (!canZoom()) return; snd.click(); R.zoomStep(1.22); updateZoomBtn(); };
$('#zoomReset').onclick = () => { snd.click(); R.resetView(); $('#zoomReset').classList.add('hidden'); };
$('#pickOk').onclick = () => { if (mode && mode.sel !== null) endPick(mode.sel); };
$('#pickCancel').onclick = () => { if (mode) endPick(null); };

// ---------- modal ----------
function openModal(html, onClick) {
  $('#modalCard').innerHTML = html;
  $('#modalCard').onclick = e => {
    const b = e.target.closest('[data-a]');
    if (!b || b.disabled) return;
    snd.click();
    onClick && onClick(b.dataset.a, b.dataset, b);
  };
  $('#modal').classList.remove('hidden');
}
$('#modal').addEventListener('click', e => {
  if (e.target !== $('#modal')) return;
  const c = $('#modalCard [data-a="close"]');
  if (c) c.click();
});
function closeModal() {
  $('#modal').classList.add('hidden');
  $('#modalCard').innerHTML = '';
  $('#modalCard').onclick = null;
}
function stepper(r, v, { min = 0, max = 99, note = '' } = {}) {
  return `<div class="stepper"><button data-a="minus" data-r="${r}" ${v <= min ? 'disabled' : ''}>−</button>`
    + `<span class="e">${EMO[r]}</span><b>${v}</b>`
    + `<button data-a="plus" data-r="${r}" ${v >= max ? 'disabled' : ''}>+</button>${note ? `<small>${note}</small>` : ''}</div>`;
}

// ---------- core turn flow ----------
async function gameLoop() {
  const game = S;
  while (S === game && S.phase !== 'over') {
    save();
    updateHUD();
    if (S.phase === 'setup') await setupTurn();
    else if (S.players[S.current].isBot) await botTurn(S.current);
    else await humanTurn();
  }
  if (S === game && S.phase === 'over') { save(); updateHUD(); showGameOver(); }
}

async function setupTurn() {
  const pid = S.current, p = S.players[pid];
  const second = S.setupIndex >= 4;
  updateHUD();
  // Two steps (house, then road). `setupSub` is saved so a reload resumes at the right step.
  if (S.setupSub !== 'road') {
    let v;
    if (p.isBot) {
      banner(`${p.avatar} ${p.name} กำลังเลือกที่สร้างบ้าน...`);
      await sleep(800);
      v = AI.chooseSetupSettlement(S, pid);
    } else {
      snd.turn();
      banner(second ? 'วางบ้านหลังที่ 2 — ได้ของจากช่องรอบ ๆ ทันที' : 'วางบ้านหลังแรก — เลือกจุดที่ตัวเลขดี ๆ (6, 8, 5, 9)');
      v = await awaitPick('settlement', G.legalSettlements(S, pid), false, 'สร้างบ้าน');
    }
    RV.recordSetupSettlement(S, pid, v, second);
    G.buildSettlement(S, pid, v, true);
    S.lastSetupVertex = v;
    snd.build();
    const g = second ? G.setupGrant(S, pid, v) : [];
    S.setupSub = 'road';
    save();
    updateHUD();
    if (g.length) await resolveGains(g);
  }
  let e;
  if (p.isBot) {
    banner(`${p.avatar} ${p.name} กำลังวางถนน...`);
    await sleep(600);
    e = AI.chooseSetupRoad(S, pid);
  } else {
    banner('วางถนนติดกับบ้านที่เพิ่งสร้าง');
    e = await awaitPick('road', G.legalRoads(S, pid), false, 'สร้างถนน');
  }
  G.buildRoad(S, pid, e, true);
  RV.recordSetupRoad(S, pid, e);
  snd.build();
  G.advanceSetup(S);
  if (S.phase === 'roll') RV.recordVpSnap(S);
  updateHUD();
  await sleep(300);
}

async function humanTurn() {
  if (S.pendingSeven) { busy = true; updateHUD(); await handleSeven(0); delete S.pendingSeven; busy = false; save(); }
  return new Promise(res => {
    humanResolve = res;
    snd.turn();
    if (S.phase === 'roll') $('#dice').classList.add('hidden');  // old dice belong to the last player
    banner(S.phase === 'roll' ? '🌸 ตาของแม่ — กด 🎲 ทอยเต๋า' : '🌸 ตาของแม่ — สร้าง แลก หรือกด ✅ จบตา');
    updateHUD();
    if (forMom.length) {
      const lines = forMom.splice(0);
      openModal(`<h2>📜 ระหว่างที่แม่รอ</h2>${lines.map(t => `<p class="res-line">• ${t}</p>`).join('')}
        <div class="row end"><button class="btn ok big2" data-a="ok">ตกลง</button></div>`, () => closeModal());
    }
  });
}
function finishHumanTurn() {
  const r = humanResolve;
  humanResolve = null;
  if (r) r();
}
function afterHumanAction() {
  updateHUD();
  if (G.checkWin(S)) { RV.recordVpSnap(S); finishHumanTurn(); return; }
  save();
}

async function doRoll(pid) {
  const p = S.players[pid];
  const d = G.rollDice(S);
  snd.dice();
  await animDice(d);
  const sum = G.applyRoll(S, d);
  // The roll is final: save it straight away so closing the app can never give a re-roll.
  S.phase = 'main';
  if (sum === 7) {
    S.pendingSeven = true;
    save();
    ev(`${p.name} ทอยได้ 7 — โจรมาแล้ว! 🦹`);
    snd.bad();
    await sleep(800);
    await handleSeven(pid);
    delete S.pendingSeven;
  } else {
    R.glowHexes(S.board.hexes.filter(h => h.num === sum).map(h => h.id));
    const gains = G.produce(S, sum);
    RV.recordRollProduction(S, sum, gains);
    save();
    const blocked = S.board.hexes[S.robber].num === sum;
    const mine = G.emptyRes();
    let momWild = 0;
    for (const g of gains) {
      if (g.pid === 0) {
        if (g.res === 'any') momWild += g.n;
        else mine[g.res] += g.n;
      }
    }
    const momParts = [G.total(mine) ? resStr(mine) : '', momWild ? `🌴 เลือกฟรี ${momWild} ชิ้น` : ''].filter(Boolean).join(' + ');
    const momGot = momParts ? ` — แม่ได้ ${momParts}` : '';
    ev(`${p.name} ทอยได้ ${sum}${blocked ? ' (ช่องที่มีโจรไม่ได้ของ)' : ''}${gains.length ? momGot : ' — ไม่มีใครได้ของ'}`);
    if (gains.length) await resolveGains(gains);
    await sleep(pid === 0 ? 300 : 1300);
  }
  save();
  updateHUD();
}

async function handleSeven(pid) {
  for (const p of S.players) {
    const n = G.discardAmount(p);
    if (!n) continue;
    if (p.isBot) {
      G.discard(S, p.id, AI.chooseDiscard(S, p.id, n));
      bubble(p.id, `ของเยอะเกิน ต้องทิ้ง ${n} ชิ้น 😢`);
      eventLog.push(`${p.name} ทิ้งของ ${n} ชิ้น`);
      updateHUD();
      await sleep(600);
    } else {
      const d = await discardModal(n);
      G.discard(S, 0, d);
      const H = G.ensureHistory(S);
      H.mom.discards++;
      H.mom.discardCards += n;
      RV.recordEvent(S, 0, 'discard', { n });
      updateHUD();
    }
  }
  await moveRobber(pid);
}

async function moveRobber(pid) {
  const p = S.players[pid];
  let hex;
  if (p.isBot) {
    hex = AI.chooseRobber(S, pid);
    await sleep(500);
  } else {
    banner('แตะช่องที่จะส่งโจรไป 🦹 (ช่องนั้นจะไม่ได้ของ)');
    const cands = S.board.hexes.filter(h => h.terrain !== 'sea' && !h.fog && h.id !== S.robber).map(h => h.id);
    hex = await awaitPick('robber', cands, false, 'วางโจร');
  }
  S.robber = hex;
  snd.bad();
  updateHUD();
  const victims = G.robberVictims(S, pid, hex);
  if (p.isBot) {
    bubble(pid, AI.say(p.personality, 'robber'));
    const h = S.board.hexes[hex];
    const momHere = h.verts.some(v => S.vOwner[v] && S.vOwner[v].p === 0);
    R.glowHexes([hex]);
    ev(`🦹 ${p.name} ส่งโจรไปช่อง ${h.num || 'ทะเลทราย'}${momHere ? ' ที่ติดบ้านแม่' : ''}`, momHere);
    await sleep(2000);
  }
  if (!victims.length) { await sleep(500); return; }
  let v;
  if (p.isBot) v = AI.chooseVictim(S, pid, victims);
  else v = victims.length === 1 ? victims[0] : await victimModal(victims);
  const r = G.steal(S, v, pid);
  if (!r) return;
  const seen = pid === 0 || v === 0; // only reveal what was stolen to the people involved
  await fly(seen ? EMO[r] : '❔', posFor(v, r), posFor(pid, r));
  if (v === 0) {
    G.ensureHistory(S).mom.stolenFrom++;
    ev(`🦹 ${p.name} ขโมย ${EMO[r]} ${RN[r]} ของแม่ไป 1 ชิ้น`, true);
  } else if (pid === 0) {
    G.ensureHistory(S).mom.stoleCount++;
    ev(`แม่ได้ ${EMO[r]} ${RN[r]} จาก ${S.players[v].name}`);
  } else ev(`${p.name} ขโมยของ 1 ชิ้นจาก ${S.players[v].name}`);
  updateHUD();
  if (pid === 0) pulse(`#slot-${r}`);
}

async function playDev(pid, a) {
  const p = S.players[pid];
  if (!G.useDev(S, pid, a.card)) return false;
  if (pid === 0) G.ensureHistory(S).mom.devPlayed++;
  RV.recordEvent(S, pid, 'playDev', { card: a.card });
  const info = DEV[a.card];
  ev(`${p.name} ใช้ ${info.emo} ${info.name}`);
  if (p.isBot) bubble(pid, `${info.emo} ${info.name}!`);
  snd.coin();
  updateHUD();
  await sleep(600);
  if (a.card === 'knight') {
    await moveRobber(pid);
  } else if (a.card === 'roadBuilding') {
    if (!p.isBot) await humanFreeRoads();
  } else if (a.card === 'yearOfPlenty') {
    const got = G.yearOfPlenty(S, pid, a.res);
    await Promise.all(got.map((r, i) => fly(EMO[r], boardCenter(), posFor(pid, r), i * 120)));
  } else if (a.card === 'monopoly') {
    const taken = G.monopoly(S, pid, a.res);
    const jobs = [];
    let k = 0, sum = 0;
    for (const t of taken) {
      sum += t.n;
      for (let i = 0; i < t.n; i++) jobs.push(fly(EMO[a.res], cardPos(t.from), posFor(pid, a.res), (k++) * 90));
    }
    await Promise.all(jobs);
    const fromMom = (taken.find(t => t.from === 0) || {}).n || 0;
    ev(`${p.name} ผูกขาด ${EMO[a.res]} ${RN[a.res]} ได้ทั้งหมด ${sum} ชิ้น${fromMom ? ` (เอาจากแม่ ${fromMom} ชิ้น)` : ''}`, fromMom > 0 && pid !== 0);
  }
  updateHUD();
  return true;
}

async function humanFreeRoads() {
  while (S.freeRoads > 0) {
    const cands = G.legalRoads(S, 0);
    if (!cands.length) break;
    banner(`🛤️ สร้างถนนฟรี (เหลือ ${S.freeRoads} เส้น)`);
    const e = await awaitPick('road', cands, false, 'สร้างถนน');
    G.buildRoad(S, 0, e, true);
    S.freeRoads--;
    snd.build();
    updateHUD();
  }
  S.freeRoads = 0;
}

// ---------- bots ----------
async function botTurn(pid) {
  const game = S;
  const p = S.players[pid];
  busy = true;
  updateHUD();
  banner(`${p.avatar} ตาของ ${p.name}`);
  await sleep(1100);
  if (S.phase === 'roll') {
    if (AI.preRollKnight(S, pid)) await playDev(pid, { card: 'knight' });
    await doRoll(pid);
  } else if (S.pendingSeven) { await handleSeven(pid); delete S.pendingSeven; save(); }  // resumed mid-turn
  for (let i = 0; i < 16 && S === game && S.phase !== 'over'; i++) {
    const a = AI.chooseAction(S, pid);
    if (!a) break;
    if (!(await execBotAction(pid, a))) break;
    if (G.checkWin(S)) break;
  }
  if (S === game && S.phase !== 'over' && !G.checkWin(S)) {
    RV.recordVpSnap(S);
    G.endTurn(S);
    await sleep(400);
  } else if (S === game && S.phase === 'over') {
    RV.recordVpSnap(S);
  }
  busy = false;
}

async function execBotAction(pid, a) {
  const p = S.players[pid];
  switch (a.type) {
    case 'city':
      if (!G.canAfford(p, G.COST.city) || !G.legalCities(S, pid).includes(a.v)) return false;
      G.buildCity(S, pid, a.v); snd.build();
      ev(`${p.name} อัปเกรดบ้านเป็นเมือง 🏰`);
      break;
    case 'settlement': {
      if (!G.canAfford(p, G.COST.settlement) || !G.legalSettlements(S, pid).includes(a.v)) return false;
      const disc = G.buildSettlement(S, pid, a.v); snd.build();
      if (disc) { bubble(pid, '🌴 ถึงเกาะโอเอซิสแล้ว! +2 แต้ม!'); ev(`🌴 ${p.name} บุกเบิกเกาะโอเอซิสสำเร็จ! (+2 แต้ม)`); }
      else ev(`${p.name} สร้างบ้านใหม่ 🏠`);
      break;
    }
    case 'road': {
      if (!G.legalRoads(S, pid).includes(a.e)) return false;
      let rev;
      if (a.free) {
        if (S.freeRoads <= 0) return false;
        rev = G.buildRoad(S, pid, a.e, true); S.freeRoads--;
      } else {
        if (!G.canAfford(p, G.COST.road)) return false;
        rev = G.buildRoad(S, pid, a.e);
      }
      snd.build();
      ev(`${p.name} สร้างถนน`);
      if (rev && rev.revealed.length) await handleFogReveal(pid, rev);
      break;
    }
    case 'ship': {
      if (!G.canAfford(p, G.COST.ship) || !G.legalShips(S, pid).includes(a.e)) return false;
      const rev = G.buildShip(S, pid, a.e); snd.build();
      ev(`${p.name} ต่อเรือออกทะเล ⛵`);
      if (rev && rev.revealed.length) await handleFogReveal(pid, rev);
      break;
    }
    case 'dev':
      if (!G.canAfford(p, G.COST.dev) || !S.devDeck.length) return false;
      G.buyDev(S, pid); snd.coin();
      ev(`${p.name} ซื้อของพิเศษ ⭐`);
      break;
    case 'bank': {
      const rate = G.tradeRates(S, pid)[a.give];
      if (!G.bankTrade(S, pid, a.give, a.get)) return false;
      S.botBankTrades++;
      bubble(pid, `แลกธนาคาร ${EMO[a.give]}×${rate} → ${EMO[a.get]}`);
      eventLog.push(`${p.name} แลกกับธนาคาร ${EMO[a.give]}×${rate} → ${EMO[a.get]}`);
      snd.coin();
      break;
    }
    case 'offer':
      await botOffer(pid, a);
      break;
    case 'playDev':
      if (!(await playDev(pid, a))) return false;
      break;
    default:
      return false;
  }
  updateHUD();
  await sleep(1500);  // long enough to read the banner
  return true;
}

async function botOffer(pid, a) {
  const p = S.players[pid];
  bubble(pid, AI.say(p.personality, 'propose', { give: a.give, get: a.get }), 3200);
  await sleep(1000);
  const others = shuffle([0, 1, 2, 3].filter(i => i !== pid));
  for (const o of others) {
    const op = S.players[o];
    if (G.publicVP(S, o) >= 8 || !G.hasRes(op, a.get)) continue; // bots don't help the leader
    let yes;
    if (op.isBot) {
      yes = AI.evaluateOffer(S, o, pid, a.give, a.get).ok;
      if (yes) bubble(o, AI.say(op.personality, 'accept'));
    } else {
      yes = await botOfferModal(pid, a);
      const H = G.ensureHistory(S);
      if (yes) H.mom.botOffersAccepted++;
      else H.mom.botOffersDeclined++;
    }
    if (yes) {
      G.playerTrade(S, pid, o, a.give, a.get);
      ev(`${p.name} ให้ ${resStr(a.give)} แลก ${resStr(a.get)} กับ ${o === 0 ? 'แม่' : op.name}`);
      await animTrade(pid, o, a.give, a.get);
      return;
    }
  }
  bubble(pid, 'ไม่มีใครแลกเลย 😅');
}

// ---------- human buttons ----------
$('#btnMain').onclick = async () => {
  snd.ensure();
  if (!myTurn() || $('#btnMain').classList.contains('off')) return;
  if (S.phase === 'roll') {
    busy = true;
    undoStack = [];
    updateHUD();
    await doRoll(0);
    busy = false;
    mainLockUntil = Date.now() + 1200;
    setTimeout(updateButtons, 1250);
    updateHUD();
    save();
    if (S.phase === 'main') {
      const shown = $('#banner').textContent;
      setTimeout(() => { if ($('#banner').textContent === shown && myTurn()) banner('🌸 สร้าง แลก หรือกด ✅ จบตา'); }, 2500);
    }
  } else if (S.phase === 'main') {
    const p = S.players[0];
    const can = [];
    if (G.canAfford(p, G.COST.city) && G.legalCities(S, 0).length && p.citiesLeft) can.push('🏰 เมือง');
    if (G.canAfford(p, G.COST.settlement) && G.legalSettlements(S, 0).length && p.settlementsLeft) can.push('🏠 บ้าน');
    const end = () => {
      const H = G.ensureHistory(S);
      if (G.total(p.res) > 7) H.mom.endedOver7++;
      if (can.length) H.mom.endedCouldBuild++;
      RV.recordVpSnap(S);
      undoStack = [];
      G.endTurn(S);
      finishHumanTurn();
    };
    if (!can.length) { end(); return; }
    openModal(`<h2>แม่ยังสร้าง ${can.join(' หรือ ')} ได้อยู่นะ</h2><p>จะจบตาเลยไหม?</p>
      <div class="row end gap"><button class="btn big2" data-a="no">✖ ยังก่อน</button><button class="btn ok big2" data-a="yes">✔ จบตา</button></div>`,
    act => { closeModal(); if (act === 'yes') end(); });
  }
};
$('#btnMain').addEventListener('click', () => { const w = $('#btnMain').classList.contains('off') && whyNot('main'); if (w) flash(w); });
for (const [id, k] of [['#btnBuild', 'build'], ['#btnTrade', 'trade'], ['#btnDev', 'dev'], ['#btnUndo', 'undo']]) {
  $(id).addEventListener('click', () => { if ($(id).classList.contains('off')) { const w = whyNot(k); if (w) flash(w); } });
}
$('#btnUndo').onclick = () => {
  if (!myTurn() || !undoStack.length) return;
  const u = undoStack.pop();
  Object.assign(S, JSON.parse(u.s));
  R.setState(S);
  banner(`↩️ ย้อนแล้ว: ${u.label}`);
  updateHUD();
  save();
};
function pushUndo(label) {
  undoStack.push({ s: JSON.stringify(S), label });
  if (undoStack.length > 10) undoStack.shift();
}

$('#btnBuild').onclick = () => {
  if (!myTurn() || S.phase !== 'main') return;
  const p = S.players[0];
  const opts = [
    { k: 'road', emo: '🛤️', name: 'ถนน', cost: G.COST.road, spots: G.legalRoads(S, 0).length, left: p.roadsLeft },
    ...(G.hasSea(S) ? [{ k: 'ship', emo: '⛵', name: 'เรือ (ล่องไปเกาะโอเอซิส)', cost: G.COST.ship, spots: G.legalShips(S, 0).length, left: p.shipsLeft ?? 15 }] : []),
    { k: 'settlement', emo: '🏠', name: 'บ้าน (+1 แต้ม)', cost: G.COST.settlement, spots: G.legalSettlements(S, 0).length, left: p.settlementsLeft },
    { k: 'city', emo: '🏰', name: 'เมือง (+1 แต้ม, ผลผลิต ×2)', cost: G.COST.city, spots: G.legalCities(S, 0).length, left: p.citiesLeft },
    { k: 'dev', emo: '⭐', name: 'ของพิเศษ (สุ่ม)', cost: G.COST.dev, spots: S.devDeck.length, left: S.devDeck.length },
  ];
  const html = `<h2>🔨 จะสร้างอะไร</h2>${opts.map(o => {
    const miss = G.missing(p, o.cost);
    const costHtml = Object.entries(o.cost).map(([r, n]) => {
      const short = Math.max(0, n - p.res[r]);
      return `<span class="${short ? 'need' : ''}">${EMO[r].repeat(n)}</span>`;
    }).join(' ');
    let why = '';
    if (!o.left) why = 'หมดแล้ว';
    else if (!o.spots) why = o.k === 'city' ? 'ต้องมีบ้านก่อน' : o.k === 'settlement' ? 'ต้องต่อถนนหรือเรือออกไปก่อน' : o.k === 'ship' ? 'ต้องมีบ้านติดทะเลหรือเรือก่อน' : 'ไม่มีที่ว่างให้สร้าง';
    if (o.left && miss.n) why = why ? `${why} · ขาด ${resStr(miss.m)}` : `ขาด ${resStr(miss.m)}`;
    return `<button class="choice" data-a="build" data-k="${o.k}" ${why ? 'disabled' : ''}>
      <span class="e">${o.emo}</span><span style="flex:1">${o.name}<br><span class="res-line">${costHtml}</span></span>
      <span class="why">${why}</span></button>`;
  }).join('')}<div class="row end"><button class="btn" data-a="close">✖ ปิด</button></div>`;
  openModal(html, (act, d) => {
    if (act === 'close') closeModal();
    if (act === 'build') { closeModal(); humanBuild(d.k); }
  });
};

async function humanBuild(k) {
  if (k === 'dev') {
    undoStack = [];
    const c = G.buyDev(S, 0);
    G.ensureHistory(S).mom.devBought++;
    RV.recordEvent(S, 0, 'dev', { card: c });
    snd.coin();
    updateHUD();
    pulse('#slot-dev');
    const info = DEV[c];
    openModal(`<h2>ได้ ${info.emo} ${info.name}</h2><p>${info.desc}</p>
      <p>${c === 'vp' ? 'แต้มนี้นับให้แม่แล้ว 🎉' : 'ใช้ได้ตั้งแต่ตาหน้า'}</p>
      <div class="row end"><button class="btn ok" data-a="close">ตกลง</button></div>`, () => closeModal());
    afterHumanAction();
    return;
  }
  const cands = k === 'road' ? G.legalRoads(S, 0) : k === 'ship' ? G.legalShips(S, 0) : k === 'settlement' ? G.legalSettlements(S, 0) : G.legalCities(S, 0);
  banner(k === 'road' ? 'แตะเส้นที่จะสร้างถนน' : k === 'ship' ? 'แตะเส้นทางทะเลที่จะวางเรือ ⛵' : k === 'settlement' ? 'แตะจุดที่จะสร้างบ้าน' : 'แตะบ้านที่จะอัปเกรดเป็นเมือง');
  const id = await awaitPick(k, cands, true, k === 'road' ? 'สร้างถนน' : k === 'ship' ? 'วางเรือ' : k === 'settlement' ? 'สร้างบ้าน' : 'สร้างเมือง');
  if (id === null) { banner('🌸 สร้าง แลก หรือกด ✅ จบตา'); updateHUD(); return; }
  pushUndo(k === 'road' ? 'สร้างถนน' : k === 'ship' ? 'วางเรือ' : k === 'settlement' ? 'สร้างบ้าน' : 'สร้างเมือง');
  let discovered = false, rev = null;
  if (k === 'road') rev = G.buildRoad(S, 0, id);
  else if (k === 'ship') rev = G.buildShip(S, 0, id);
  else if (k === 'settlement') discovered = G.buildSettlement(S, 0, id);
  else G.buildCity(S, 0, id);
  RV.recordEvent(S, 0, k, { id, vp: G.totalVP(S, 0) });
  RV.recordVpSnap(S);
  snd.build();
  if (discovered) { snd.win(); banner('🌴 แม่บุกเบิกเกาะโอเอซิสสำเร็จ! (+2 แต้มโบนัส)'); }
  else banner(k === 'road' ? 'สร้างถนนแล้ว 🛤️' : k === 'ship' ? 'ต่อเรือออกทะเลแล้ว ⛵' : k === 'settlement' ? 'สร้างบ้านแล้ว 🏠' : 'อัปเกรดเป็นเมืองแล้ว 🏰');
  if (rev && rev.revealed.length) {
    undoStack = []; // revealing hidden fog is irreversible
    await handleFogReveal(0, rev);
  }
  afterHumanAction();
}

$('#btnTrade').onclick = () => {
  if (!myTurn() || S.phase !== 'main') return;
  const initRates = G.tradeRates(S, 0);
  const tradableNow = () => {
    const p = S.players[0], rates = G.tradeRates(S, 0);
    return RESOURCES.filter(r => p.res[r] >= rates[r]);
  };
  let tab = tradableNow().length ? 'bank' : 'p';
  let give = tradableNow().length === 1 ? tradableNow()[0] : null;
  let get = null, results = null, done = '';
  const offer = { give: G.emptyRes(), get: G.emptyRes() };
  const any = { give: 0, get: 0 };  // "อะไรก็ได้": the bot chooses the item

  const quickGoals = () => {
    const p = S.players[0];
    const list = [
      { k: 'city', emo: '🏰', name: 'เมือง', cost: G.COST.city, ok: p.citiesLeft > 0 && G.legalCities(S, 0).length > 0 },
      { k: 'settlement', emo: '🏠', name: 'บ้าน', cost: G.COST.settlement, ok: p.settlementsLeft > 0 && G.legalSettlements(S, 0).length > 0 },
      ...(G.hasSea(S) ? [{ k: 'ship', emo: '⛵', name: 'เรือ', cost: G.COST.ship, ok: (p.shipsLeft ?? 15) > 0 && G.legalShips(S, 0).length > 0 }] : []),
      { k: 'road', emo: '🛤️', name: 'ถนน', cost: G.COST.road, ok: p.roadsLeft > 0 && G.legalRoads(S, 0).length > 0 },
      { k: 'dev', emo: '⭐', name: 'ของพิเศษ', cost: G.COST.dev, ok: S.devDeck.length > 0 },
    ];
    return list.filter(g => g.ok).map(g => ({ ...g, miss: G.missing(p, g.cost) }))
      .filter(g => g.miss.n >= 1);
  };

  let goalHint = '';
  const applyQuickGoal = key => {
    const p = S.players[0], rates = G.tradeRates(S, 0);
    const goal = quickGoals().find(g => g.k === key);
    if (!goal) return;
    goalHint = '';
    const missEntries = Object.entries(goal.miss.m).sort((a, b) => b[1] - a[1]);
    if (tab === 'bank') {
      get = (missEntries.find(([r]) => S.bank[r] > 0) || missEntries[0])[0];
      // Pick the resource with the most spare above what this goal needs.
      const cands = RESOURCES.filter(r => r !== get && p.res[r] >= rates[r])
        .sort((a, b) => (p.res[b] - (goal.cost[b] || 0) - rates[b]) - (p.res[a] - (goal.cost[a] || 0) - rates[a]));
      if (cands.length) give = cands[0];
    } else {
      Object.assign(offer.give, G.emptyRes());
      Object.assign(offer.get, G.emptyRes());
      any.give = 0; any.get = 0; results = null;
      const spares = RESOURCES.filter(r => !goal.miss.m[r] && p.res[r] > (goal.cost[r] || 0))
        .sort((a, b) => (p.res[b] - (goal.cost[b] || 0)) - (p.res[a] - (goal.cost[a] || 0)));
      const spareTotal = spares.reduce((s, r) => s + (p.res[r] - (goal.cost[r] || 0)), 0);
      // When missing many cards (e.g. city), trade 1-2 at a time so bots are much more likely to accept.
      let needGet = goal.miss.n > 2 ? Math.min(goal.miss.n, Math.max(1, Math.min(2, spareTotal || 2))) : goal.miss.n;
      let pickedGet = 0;
      for (const [r, n] of missEntries) {
        if (needGet <= 0) break;
        const take = Math.min(n, needGet);
        offer.get[r] = take;
        needGet -= take;
        pickedGet += take;
      }
      let needGive = pickedGet;
      for (const r of spares) {
        if (needGive <= 0) break;
        const take = Math.min(needGive, p.res[r] - (goal.cost[r] || 0));
        if (take > 0) { offer.give[r] = take; needGive -= take; }
      }
      if (goal.miss.n > pickedGet) {
        goalHint = `ขาดสำหรับ${goal.name}ทั้งหมด ${resStr(goal.miss.m)} — จัดขอทีละ ${pickedGet} ชิ้นก่อน บอทจะยอมแลกง่ายกว่า`;
      }
    }
  };

  const tapCard = (side, r, v, { max, note = '' }) => {
    const off = v >= max;
    return `<div class="tcard ${v ? 'sel' : ''} ${max === 0 ? 'empty' : ''}">
      <button class="tmain" data-a="tap" data-side="${side}" data-r="${r}" ${off ? 'disabled' : ''}>
        <span class="e">${EMO[r]}</span><span class="nm">${RN[r]}</span>
        ${note ? `<small>${note}</small>` : ''}
      </button>
      ${v ? `<span class="tbadge">×${v}</span><button class="tsub" data-a="minus" data-side="${side}" data-r="${r}" aria-label="ลด">−</button>` : ''}
    </div>`;
  };
  const anyCard = (side, v) => `<div class="tcard any ${v ? 'sel' : ''}">
    <button class="tmain" data-a="tap" data-side="${side}" data-r="any" ${v >= 3 ? 'disabled' : ''}>
      <span class="e">${side === 'give' ? '🎁' : '❓'}</span><span class="nm">อะไรก็ได้</span><small>${side === 'give' ? 'ให้เขาเลือก' : 'ขออะไรก็ได้'}</small>
    </button>
    ${v ? `<span class="tbadge">×${v}</span><button class="tsub" data-a="minus" data-side="${side}" data-r="any" aria-label="ลด">−</button>` : ''}
  </div>`;

  const render = () => {
    const p = S.players[0];
    const rates = G.tradeRates(S, 0);
    const bankCount = tradableNow().length;
    const goals = quickGoals();
    let h = `<div class="row"><h2 style="margin:0;flex:1">🤝 แลกของ</h2><button class="btn" data-a="close">✖ ปิด</button></div>
      <div class="row">
        <button class="opt ${tab === 'bank' ? 'sel' : ''}" data-a="tab" data-t="bank">🏦 ธนาคาร / ท่าเรือ${bankCount ? ' <span class="tflag">แลกได้</span>' : ''}</button>
        <button class="opt ${tab === 'p' ? 'sel' : ''}" data-a="tab" data-t="p">👥 แลกกับคนอื่น</button>
      </div>`;
    if (goals.length) {
      h += `<div class="qbar"><span class="qlbl">⚡ ทางลัด (จัดของให้):</span>${goals.map(g =>
        `<button class="qchip" data-a="qgoal" data-k="${g.k}">${g.emo} ${g.name} <small>ขาด ${resStr(g.miss.m)}</small></button>`).join('')}</div>`;
    }
    if (tab === 'bank') {
      if (!bankCount) {
        h += `<p class="done" style="background:#fff3cd;color:#6b4d00">ตอนนี้ของแต่ละชนิดยังไม่พอแลกธนาคาร (ต้องมีตามเรต 2–4 ชิ้น) — ลองสลับไป <b>👥 แลกกับคนอื่น</b> ได้เลย</p>`;
      }
      h += `<div class="lbl">1. แตะของที่แม่จะให้</div><div class="tgrid">${RESOURCES.map(r => {
        const can = p.res[r] >= rates[r];
        const portTag = rates[r] < 4 ? ` ⚓${rates[r]}:1` : ` ${rates[r]}:1`;
        return `<button class="opt ${give === r ? 'sel' : ''}" data-a="give" data-r="${r}" ${can ? '' : 'disabled'}>
          <span style="font-size:1.45rem">${EMO[r]}</span> ${RN[r]}<br><small>${portTag} · มี ${p.res[r]}</small></button>`;
      }).join('')}</div>
        <div class="lbl">2. แตะของที่แม่อยากได้ (ได้ 1 ชิ้น)</div><div class="tgrid">${RESOURCES.map(r =>
        `<button class="opt ${get === r ? 'sel' : ''}" data-a="get" data-r="${r}" ${r === give || S.bank[r] < 1 ? 'disabled' : ''}>
          <span style="font-size:1.45rem">${EMO[r]}</span> ${RN[r]}<br><small>มี ${p.res[r]}</small></button>`).join('')}</div>
        <div class="row end" style="margin-top:.5rem"><button class="btn ok big2" data-a="bankgo" ${give && get && give !== get && p.res[give] >= rates[give] ? '' : 'disabled'}>
        ✔ แลก ${give ? EMO[give].repeat(rates[give]) : '…'} → ${get ? EMO[get] : '…'}</button></div>
        ${done ? `<p class="done">${done}</p>` : ''}`;
    } else {
      const giveTot = G.total(offer.give) + any.give;
      const getTot = G.total(offer.get) + any.get;
      const okOffer = giveTot > 0 && getTot > 0 && RESOURCES.every(r => !(offer.give[r] && offer.get[r]));
      const giveTxt = [resStr(offer.give), any.give ? `🎁×${any.give}` : ''].filter(Boolean).join(' ') || 'ยังไม่เลือก';
      const getTxt = [resStr(offer.get), any.get ? `❓×${any.get}` : ''].filter(Boolean).join(' ') || 'ยังไม่เลือก';
      h += `<div class="lbl">1. แม่ให้ <small style="font-weight:600;color:#6b5a42">(แตะที่รูปเพื่อเพิ่ม)</small></div>
        <div class="tgrid">${RESOURCES.map(r => tapCard('give', r, offer.give[r], { max: p.res[r], note: `มี ${p.res[r]}` })).join('')}${anyCard('give', any.give)}</div>
        <div class="lbl">2. แม่ขอ <small style="font-weight:600;color:#6b5a42">(แตะที่รูปเพื่อเพิ่ม)</small></div>
        <div class="tgrid">${RESOURCES.map(r => tapCard('get', r, offer.get[r], { max: 5, note: `มี ${p.res[r]}` })).join('')}${anyCard('get', any.get)}</div>
        <div class="tsum">
          <div class="tsum-txt">ให้ <b>${giveTxt}</b> ⇄ ขอ <b>${getTxt}</b></div>
          ${giveTot || getTot ? '<button class="btn" data-a="clear" style="min-height:2.4rem;padding:.2rem .7rem">🔄 ล้าง</button>' : ''}
        </div>
        ${goalHint ? `<p class="done" style="background:#fff4d6;color:#7a5200;font-size:.9rem">${goalHint}</p>` : ''}
        <div class="row end"><button class="btn ok big2" data-a="propose" ${okOffer ? '' : 'disabled'}>📣 เสนอให้ทุกคน</button></div>`;
      if (results) {
        h += `<div class="tres">${results.map(x => {
          const b = S.players[x.pid];
          let btn = '';
          if (x.ok) btn = `<button class="btn ok" data-a="deal" data-p="${x.pid}">✔ ตกลงแลกกับ${b.name}<br><small>ให้ ${resStr(x.botGets)} → ได้ ${resStr(x.botGives)}</small></button>`;
          else if (x.counter) btn = `<button class="btn warn" data-a="counter" data-p="${x.pid}">🔄 ยอมข้อเสนอ${b.name}<br><small>ให้ ${resStr(x.counter.botGets)} → ได้ ${resStr(x.counter.botGives)}</small></button>`;
          return `<div class="tresp ${x.ok ? 'ok' : x.counter ? 'cnt' : ''}">
            <div class="tresp-top">${avImg(avKey(b), b.avatar)}<div><b>${b.name}</b> <small>(📦 ${G.total(b.res)} ชิ้น)</small><br>“${x.line}”</div></div>
            ${btn}
          </div>`;
        }).join('')}</div>`;
        if (!results.some(x => x.ok || x.counter)) h += '<p class="done" style="background:#fff3cd;color:#6b4d00">ไม่มีใครรับ ลองเปลี่ยนของที่ให้ หรือสลับไปแลกธนาคาร</p>';
      }
    }
    return h;
  };
  const refresh = () => openModal(render(), handler);
  const handler = async (act, d) => {
    const p = S.players[0];
    if (act === 'close') { closeModal(); return; }
    if (act === 'tab') {
      tab = d.t; results = null; goalHint = '';
      if (tab === 'bank' && !give && tradableNow().length === 1) give = tradableNow()[0];
    }
    if (act !== 'bankgo') done = '';
    if (act === 'qgoal') applyQuickGoal(d.k);
    if (act === 'give') { give = d.r; if (get === give) get = null; }
    if (act === 'get') get = d.r;
    if (act === 'clear') {
      Object.assign(offer.give, G.emptyRes());
      Object.assign(offer.get, G.emptyRes());
      any.give = 0; any.get = 0; results = null; goalHint = '';
    }
    if (act === 'bankgo') {
      pushUndo('แลกกับธนาคาร');
      const rate = G.tradeRates(S, 0)[give];
      if (G.bankTrade(S, 0, give, get)) {
        const H = G.ensureHistory(S);
        H.mom.bankTrades++;
        if (rate < 4) H.mom.portTrades++;
        RV.recordEvent(S, 0, 'bankTrade', { give, get, rate });
        done = `✔ แลกแล้ว: ให้ ${EMO[give].repeat(rate)} ได้ ${EMO[get]} 1 ชิ้น`;
        snd.coin();
        updateHUD();
        pulse(`#slot-${get}`);
        if (p.res[give] < G.tradeRates(S, 0)[give]) give = tradableNow().length === 1 ? tradableNow()[0] : null;
        save();
      } else undoStack.pop();
    }
    if (act === 'tap') {
      const other = d.side === 'give' ? 'get' : 'give';
      if (d.r === 'any') {
        any[other] = 0;
        any[d.side] = Math.min(3, any[d.side] + 1);
      } else {
        offer[other][d.r] = 0;
        const max = d.side === 'give' ? p.res[d.r] : 5;
        offer[d.side][d.r] = Math.min(max, offer[d.side][d.r] + 1);
      }
      results = null;
    }
    if (act === 'minus') {
      if (d.r === 'any') any[d.side] = Math.max(0, any[d.side] - 1);
      else offer[d.side][d.r] = Math.max(0, offer[d.side][d.r] - 1);
      results = null;
    }
    if (act === 'propose') {
      const H = G.ensureHistory(S);
      H.mom.offersProposed++;
      results = S.players.filter(b => b.isBot).map(b => {
        const ev = any.give || any.get
          ? AI.anyOffer(S, b.id, 0, offer.give, offer.get, any.give ? 'give' : 'get', any.give || any.get)
          : AI.evaluateOffer(S, b.id, 0, offer.give, offer.get);
        const key = ev.ok ? 'accept' : ev.reason === 'value' ? 'decline' : ev.reason; // counter / leader / none
        return { pid: b.id, ok: ev.ok, counter: ev.counter, botGets: ev.botGets || offer.give, botGives: ev.botGives || offer.get, line: AI.say(b.personality, key) };
      });
      if (!results.some(x => x.ok || x.counter)) H.mom.offersRejected++;
    }
    if (act === 'deal' || act === 'counter') {
      const bid = +d.p;
      const x = results.find(r => r.pid === bid);
      const giveH = act === 'deal' ? x.botGets : x.counter.botGets;
      const getH = act === 'deal' ? x.botGives : x.counter.botGives;
      if (!G.playerTrade(S, 0, bid, giveH, getH)) return;
      const H = G.ensureHistory(S);
      H.mom.playerTrades++;
      RV.recordEvent(S, 0, 'playerTrade', { with: bid });
      undoStack = [];
      eventLog.push(`แม่ให้ ${resStr(giveH)} แลก ${resStr(getH)} กับ ${S.players[bid].name}`);
      closeModal();
      bubble(bid, AI.say(S.players[bid].personality, 'accept'));
      await animTrade(0, bid, giveH, getH);
      afterHumanAction();
      return;
    }
    refresh();
    if (act === 'propose') $('#modalCard').scrollTop = 1e6; // show the answers
  };
  refresh();
};

$('#btnDev').onclick = () => {
  if (!myTurn()) return;
  const render = () => {
    const p = S.players[0];
    const counts = {};
    for (const c of p.dev) counts[c.type] = (counts[c.type] || 0) + 1;
    const playable = new Set(G.playableDev(S, 0).map(c => c.type));
    const canBuy = S.phase === 'main' && G.canAfford(p, G.COST.dev) && S.devDeck.length > 0;
    let h = `<div class="row"><h2 style="margin:0;flex:1">⭐ ของพิเศษ</h2><button class="btn" data-a="close">✖ ปิด</button></div>`;
    const miss = G.missing(p, G.COST.dev);
    if (S.phase === 'main') h += `<div class="row"><button class="btn ok" data-a="buy" ${canBuy ? '' : 'disabled'}>ซื้อ 1 ชิ้น ${costStr(G.COST.dev)}</button>
      ${!S.devDeck.length ? '<span class="why">หมดกองแล้ว</span>' : miss.n ? `<span class="why">ขาด ${resStr(miss.m)}</span>` : ''}<small>เหลือในกอง ${S.devDeck.length}</small></div>`;
    else h += '<p class="done">ทอยเต๋าก่อน ถึงจะซื้อได้ (ใช้ 🛡️ ทหาร ก่อนทอยได้)</p>';
    if (!p.dev.length) h += '<p>แม่ยังไม่มีของพิเศษ</p>';
    for (const [t, n] of Object.entries(counts)) {
      const info = DEV[t];
      const can = t !== 'vp' && playable.has(t) && (S.phase === 'main' || t === 'knight');
      h += `<div class="choice"><span class="e">${info.emo}</span><span style="flex:1">${info.name} ×${n}<br><small style="font-weight:600">${info.desc}</small></span>
        ${t === 'vp' ? '' : `<button class="btn ok" data-a="use" data-t="${t}" ${can ? '' : 'disabled'}>ใช้</button>`}</div>`;
    }
    if (S.devPlayed) h += '<p><small>ใช้ของพิเศษได้ตาละ 1 ชิ้น</small></p>';
    else if (p.dev.some(c => c.turn >= S.turnNo && c.type !== 'vp')) h += '<p><small>ของที่เพิ่งซื้อตานี้ ใช้ได้ตาหน้า</small></p>';
    return h;
  };
  const handler = async (act, d) => {
    if (act === 'close') { closeModal(); return; }
    if (act === 'buy') { closeModal(); await humanBuild('dev'); return; }
    if (act === 'use') {
      closeModal();
      const a = { card: d.t };
      if (d.t === 'yearOfPlenty') a.res = await pickResModal('🎁 รับของฟรี: เลือกของ 2 ชิ้น', 2);
      if (d.t === 'monopoly') { const l = await pickResModal('📢 ผูกขาด: เลือกของ 1 ชนิด', 1); a.res = l && l[0]; }
      if ((d.t === 'yearOfPlenty' || d.t === 'monopoly') && !a.res) return;  // backed out: the card is not used
      undoStack = [];
      busy = true;
      updateHUD();
      await playDev(0, a);
      busy = false;
      if (S.phase === 'roll') banner('🌸 ตาของแม่ — กด 🎲 ทอยเต๋า');
      afterHumanAction();
      return;
    }
  };
  openModal(render(), handler);
};

$('#btnMenu').onclick = () => openMenu();

// ---------- dialogs that return values ----------
function discardModal(n) {
  return new Promise(res => {
    const p = S.players[0];
    const sel = G.emptyRes();
    const render = () => {
      const t = G.total(sel);
      return `<h2>🦹 โจรมา! ต้องทิ้งของ ${n} ชิ้น</h2>
        <div class="row"><button class="btn" data-a="auto">🤖 ช่วยเลือกให้</button><small>เลือกเองหรือแก้ทีหลังได้</small></div>
        <div class="row">${RESOURCES.map(r => stepper(r, sel[r], { max: Math.min(p.res[r], sel[r] + n - t), note: `มี ${p.res[r]}` })).join('')}</div>
        <div class="row end"><b>เลือกแล้ว ${t}/${n}</b><button class="btn ok big2" data-a="ok" ${t === n ? '' : 'disabled'}>ทิ้งของ ${n} ชิ้น</button></div>`;
    };
    const handler = (act, d) => {
      if (act === 'plus' && G.total(sel) < n) sel[d.r]++;
      if (act === 'minus') sel[d.r] = Math.max(0, sel[d.r] - 1);
      if (act === 'auto') Object.assign(sel, G.emptyRes(), AI.chooseDiscard(S, 0, n));
      if (act === 'ok') { closeModal(); res(sel); return; }
      openModal(render(), handler);
    };
    openModal(render(), handler);
  });
}
function victimModal(victims) {
  return new Promise(res => {
    openModal(`<h2>จะขโมยจากใคร</h2>${victims.map(v => {
      const p = S.players[v];
      return `<button class="choice" data-a="v" data-p="${v}" style="border-left:.6rem solid ${p.color}"><span class="e">${avImg(avKey(p), p.avatar)}</span>${p.name} (${G.publicVP(S, v)} แต้ม)<span style="flex:1"></span>📦 ${G.total(p.res)} ชิ้น</button>`;
    }).join('')}`, (act, d) => { closeModal(); res(+d.p); });
  });
}
function oasisModal(n) {
  return new Promise(res => {
    const p = S.players[0];
    const sel = G.emptyRes();
    const render = () => {
      const t = G.total(sel);
      return `<h2>🌴 โอเอซิสให้ของฟรี!</h2>
        <p>${n === 1 ? 'แตะเลือกของที่แม่อยากได้ 1 ชิ้น' : `แตะเลือกของที่แม่อยากได้ ${n} ชิ้น (เลือกแล้ว ${t}/${n})`}</p>
        <div class="tgrid">${RESOURCES.map(r => {
          const can = S.bank[r] > sel[r] && t < n;
          const v = sel[r];
          return `<div class="tcard ${v ? 'sel' : ''} ${S.bank[r] <= 0 ? 'empty' : ''}">
            <button class="tmain" data-a="pick" data-r="${r}" ${can ? '' : 'disabled'}>
              <span class="e">${EMO[r]}</span><span class="nm">${RN[r]}</span><small>มี ${p.res[r]}</small>
            </button>
            ${v ? `<span class="tbadge">×${v}</span><button class="tsub" data-a="minus" data-r="${r}" aria-label="ลด">−</button>` : ''}
          </div>`;
        }).join('')}</div>
        ${n > 1 ? `<div class="row end" style="margin-top:.5rem"><button class="btn ok big2" data-a="ok" ${t === n ? '' : 'disabled'}>✔ รับของ ${t}/${n} ชิ้น</button></div>` : ''}`;
    };
    const finish = () => {
      closeModal();
      const list = [];
      for (const r of RESOURCES) for (let i = 0; i < sel[r]; i++) list.push(r);
      res(list);
    };
    const handler = (act, d) => {
      if (act === 'pick') {
        sel[d.r]++;
        if (n === 1) { finish(); return; }
      }
      if (act === 'minus') sel[d.r] = Math.max(0, sel[d.r] - 1);
      if (act === 'ok') { finish(); return; }
      openModal(render(), handler);
    };
    openModal(render(), handler);
  });
}

async function handleFogReveal(pid, rev) {
  const p = S.players[pid];
  updateHUD();
  const names = rev.revealed.map(h => (h.terrain === 'oasis' ? `🌴 โอเอซิส (เลข ${h.num})` : h.terrain === 'sea' ? '🌊 ทะเลเปิด' : `${EMO[h.res]} ${RN[h.res]} (เลข ${h.num})`)).join(', ');
  const foundOasis = rev.revealed.some(h => h.terrain === 'oasis');
  if (foundOasis) snd.win();
  else snd.coin();
  if (p.isBot) bubble(pid, foundOasis ? '🌴 เจอเกาะโอเอซิสในหมอกแล้ว!' : `☁️ เปิดหมอกเจอ ${names}!`);
  ev(`☁️ ${pid === 0 ? 'แม่' : p.name} เปิดหมอกเจอ ${names}!`);
  if (rev.gains.length) await resolveGains(rev.gains);
  else await sleep(500);
}

async function resolveGains(gains) {
  const fixed = gains.filter(g => g.res !== 'any');
  const wilds = gains.filter(g => g.res === 'any');
  if (fixed.length) await animateGains(fixed);
  if (!wilds.length) return;
  const byPid = new Map();
  for (const w of wilds) {
    const cur = byPid.get(w.pid) || { hex: w.hex, n: 0 };
    cur.n += w.n;
    byPid.set(w.pid, cur);
  }
  for (const [pid, info] of byPid) {
    const p = S.players[pid];
    const bankAvail = RESOURCES.reduce((s, r) => s + S.bank[r], 0);
    const take = Math.min(info.n, bankAvail);
    if (!take) continue;
    const picks = p.isBot ? AI.chooseOasisPicks(S, pid, take) : await oasisModal(take);
    const got = G.yearOfPlenty(S, pid, picks);
    if (!got.length) continue;
    const counts = G.emptyRes();
    for (const r of got) counts[r]++;
    if (pid === 0) {
      const H = G.ensureHistory(S);
      for (const r of got) { H.mom.produced[r]++; H.mom.actualDrops++; }
      ev(`🌴 แม่เลือกรับ ${resStr(counts)} จากโอเอซิส`);
    } else {
      bubble(pid, `🌴 โอเอซิส! ขอ ${resStr(counts)}`);
      eventLog.push(`🌴 ${p.name} รับ ${resStr(counts)} จากโอเอซิส`);
    }
    const anims = got.map(r => ({ hex: info.hex, pid, res: r, n: 1 }));
    await animateGains(anims);
  }
}

function pickResModal(title, n) {
  return new Promise(res => {
    const sel = G.emptyRes();
    const render = () => `<h2>${title}</h2>
      <div class="row">${RESOURCES.map(r => stepper(r, sel[r], { max: n === 1 ? 1 : Math.min(n, S.bank[r]) })).join('')}</div>
      <div class="row end gap"><button class="btn big2" data-a="back">↩️ กลับ</button><button class="btn ok big2" data-a="ok" ${G.total(sel) === n ? '' : 'disabled'}>ตกลง</button></div>`;
    const handler = (act, d) => {
      if (act === 'back') { closeModal(); res(null); return; }
      if (act === 'plus' && G.total(sel) < n) sel[d.r]++;
      if (act === 'minus') sel[d.r] = Math.max(0, sel[d.r] - 1);
      if (act === 'ok') {
        closeModal();
        const list = [];
        for (const r of RESOURCES) for (let i = 0; i < sel[r]; i++) list.push(r);
        res(list);
        return;
      }
      openModal(render(), handler);
    };
    openModal(render(), handler);
  });
}
function botOfferModal(pid, a) {
  return new Promise(res => {
    const p = S.players[pid];
    openModal(`<h2>${p.avatar} ${p.name} ขอแลกของกับแม่</h2>
      <p class="res-line">${p.name}ให้แม่: <b>${resStr(a.give)}</b></p>
      <p class="res-line">แม่ให้${p.name}: <b>${resStr(a.get)}</b> <small>(แม่มี ${RESOURCES.filter(r => a.get[r]).map(r => `${EMO[r]}${S.players[0].res[r]}`).join(' ')})</small></p>
      <div class="row end gap"><button class="btn big2" data-a="no">✖ ไม่แลก</button><button class="btn ok big2" data-a="yes">✔ แลก</button></div>`,
    act => { closeModal(); res(act === 'yes'); });
  });
}

// ---------- menu / stats / start / end ----------
function openStats() {
  const st = S.diceStats;
  const n = st.reduce((a, b) => a + b, 0);
  const ways = [0, 0, 1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1];
  const maxv = Math.max(1, ...st.slice(2), ...ways.map(w => (w * n) / 36));
  let bars = '';
  for (let s = 2; s <= 12; s++) {
    const a = (st[s] / maxv) * 100, e = ((ways[s] * n) / 36 / maxv) * 100;
    bars += `<div class="bar"><div class="act" style="height:${a}%"></div><div class="exp" style="bottom:${e}%"></div>
      <div class="cnt" style="bottom:calc(${a}% + 2px)">${st[s]}</div><label>${s}</label></div>`;
  }
  openModal(`<div class="row"><h2 style="margin:0;flex:1">📊 สถิติลูกเต๋า (ทอย ${n} ครั้ง)</h2><button class="btn" data-a="close">✖ ปิด</button></div>
    <div class="bars">${bars}</div>
    <p>🟩 แท่งเขียว = ออกจริง &nbsp; <span style="color:#c62828">- - -</span> เส้นประแดง = ค่าที่ควรออกตามทฤษฎี</p>
    <p>ลูกเต๋าสุ่มจริง ไม่มีใครโกงได้ ${S.settings.diceDeck ? '(แบบเรียงสำรับ: ทุกเลขออกครบตามสัดส่วน)' : 'ทอยยิ่งมาก ยิ่งใกล้เส้นประ'}</p>`,
  () => closeModal());
}

function openLog() {
  openModal(`<div class="row"><h2 style="margin:0;flex:1">📜 เกิดอะไรขึ้นบ้าง</h2><button class="btn" data-a="close">✖ ปิด</button></div>
    ${eventLog.slice().reverse().map((t, i) => `<p class="res-line${i ? '' : ' done'}">• ${t}</p>`).join('')}`, () => closeModal());
}

function openReview() {
  if (!S) return;
  openModal(RV.renderReviewHTML(S), act => {
    if (act === 'close') closeModal();
    if (act === 'backOver') showGameOver();
    if (act === 'again') showStart(true);
  });
}

function openMenu() {
  const render = () => `<div class="row"><h2 style="margin:0;flex:1">⚙️ เมนู</h2><button class="btn" data-a="close">✖ ปิด</button></div>
    ${S ? `<div class="row">${eventLog.length ? '<button class="btn" data-a="log">📜 เกิดอะไรขึ้นบ้าง</button>' : ''}<button class="btn ok" data-a="review">🤖 AI วิเคราะห์เกม</button></div>` : ''}
    <div class="lbl">ขนาดตัวหนังสือ</div><div class="row">
      ${[[1, 'ก เล็ก'], [1.1, 'ก กลาง'], [1.22, 'ก ใหญ่']].map(([v, t]) => `<button class="opt ${settings.ts === v ? 'sel' : ''}" data-a="ts" data-v="${v}" style="font-size:${(v / settings.ts).toFixed(3)}rem">${t}</button>`).join('')}</div>
    <div class="lbl">เสียง</div><div class="row">
      <button class="opt ${settings.music ? 'sel' : ''}" data-a="music">🎵 เพลง ${settings.music ? 'เปิด' : 'ปิด'}</button>
      <button class="opt ${settings.sfx ? 'sel' : ''}" data-a="sfx">🔔 เสียงประกอบ ${settings.sfx ? 'เปิด' : 'ปิด'}</button></div>
    <div class="lbl">ภาพกระดาน</div><div class="row">
      <button class="opt ${settings.g3d !== false ? 'sel' : ''}" data-a="g3d" data-v="1" ${busy ? 'disabled' : ''}>✨ ภาพนูนสวย</button>
      <button class="opt ${settings.g3d === false ? 'sel' : ''}" data-a="g3d" data-v="0" ${busy ? 'disabled' : ''}>🗺️ ภาพแบน<br><small>ประหยัดแบต</small></button></div>
    ${busy ? '<p><small>เปลี่ยนภาพได้ตอนเป็นตาของแม่</small></p>' : ''}
    <div class="lbl">ความเร็วคู่แข่ง</div><div class="row">
      ${[['slow', 'ช้า'], ['normal', 'ปกติ'], ['fast', 'เร็ว']].map(([v, t]) => `<button class="opt ${settings.speed === v ? 'sel' : ''}" data-a="speed" data-v="${v}">${t}</button>`).join('')}</div>
    <div class="row">${S ? '<button class="btn" data-a="stats">📊 สถิติลูกเต๋า</button>' : ''}
      <button class="btn warn" data-a="new" ${S && S.phase !== 'over' && !myTurn() ? 'disabled' : ''}>🆕 เกมใหม่</button></div>
    ${S && S.phase !== 'over' && !myTurn() ? '<p><small>เริ่มเกมใหม่ได้ตอนเป็นตาของแม่</small></p>' : ''}`;
  const handler = (act, d) => {
    if (act === 'close') { closeModal(); return; }
    if (act === 'ts') settings.ts = +d.v;
    if (act === 'music') settings.music = !settings.music;
    if (act === 'sfx') settings.sfx = !settings.sfx;
    if (act === 'speed') settings.speed = d.v;
    if (act === 'g3d') {
      const on = d.v === '1';
      if (on === (settings.g3d !== false)) return;
      settings.g3d = on; saveSettings(); if (!busy) save();
      location.reload();  // the saved game resumes from the start screen
      return;
    }
    if (act === 'stats') { openStats(); return; }
    if (act === 'log') { openLog(); return; }
    if (act === 'review') { openReview(); return; }
    if (act === 'new') { showStart(true); return; }
    saveSettings();
    snd.ensure();
    openModal(render(), handler);
  };
  openModal(render(), handler);
}

function showStart(fromMenu = false) {
  const hasSave = !fromMenu && !!localStorage.getItem(SAVE_KEY);
  let opp = settings.opponents.slice();
  const render = () => `<h1>🏡 วิไลนคร</h1><p style="text-align:center">เกมสร้างเมืองของแม่วิ</p>
    ${hasSave ? '<div class="row" style="justify-content:center"><button class="btn ok big2" data-a="resume">▶️ เล่นเกมเดิมต่อ</button></div>' : ''}
    <div class="lbl">เลือกคู่แข่ง 3 คน</div><div class="grid2">
    ${Object.entries(G.BOTS).map(([k, b]) => `<button class="choice ${opp.includes(k) ? 'sel' : ''}" data-a="opp" data-k="${k}">
      <span class="e">${avImg(k, b.avatar)}</span><span>${b.name}<br><small style="font-weight:600">${b.desc}</small></span></button>`).join('')}</div>
    <div class="row"><button class="opt" data-a="rand">🎲 สุ่มคู่แข่ง</button></div>
    <div class="lbl">เลือกแผนที่</div><div class="grid2">
      ${Object.entries(MAPS).map(([k, m]) => `<button class="choice ${settings.mapType === k ? 'sel' : ''}" data-a="map" data-v="${k}">
        <span class="e">${m.emo}</span><span>${m.name}<br><small style="font-weight:600">${m.desc}</small></span></button>`).join('')}</div>
    <div class="lbl">ความเก่งของบอท</div><div class="row">
      ${Object.entries(DIFF).map(([k, t]) => `<button class="opt ${settings.difficulty === k ? 'sel' : ''}" data-a="diff" data-v="${k}">${t}</button>`).join('')}</div>
    <div class="lbl">ลูกเต๋า</div><div class="row">
      <button class="opt ${!settings.diceDeck ? 'sel' : ''}" data-a="dice" data-v="0">🎲 ทอยปกติ</button>
      <button class="opt ${settings.diceDeck ? 'sel' : ''}" data-a="dice" data-v="1">🃏 เต๋าแบบเรียงสำรับ<br><small>ทุกเลขออกครบตามสัดส่วน</small></button></div>
    <div class="row end">${fromMenu ? '<button class="btn" data-a="back">กลับ</button>' : ''}
      <button class="btn ok big2" data-a="start" ${opp.length === 3 ? '' : 'disabled'}>🆕 เริ่มเกมใหม่</button></div>`;
  const handler = (act, d) => {
    snd.ensure();
    if (act === 'resume') { closeModal(); resumeGame(); return; }
    if (act === 'back') { closeModal(); return; }
    if (act === 'opp') {
      if (opp.includes(d.k)) opp = opp.filter(x => x !== d.k);
      else if (opp.length < 3) opp.push(d.k);
      else { opp.shift(); opp.push(d.k); }
    }
    if (act === 'rand') opp = shuffle(Object.keys(G.BOTS)).slice(0, 3);
    if (act === 'map') settings.mapType = d.v;
    if (act === 'diff') settings.difficulty = d.v;
    if (act === 'dice') settings.diceDeck = d.v === '1';
    if (act === 'start' && !d.sure && ((S && S.phase !== 'over') || hasSave)) {
      openModal(`<h2>เกมที่เล่นค้างอยู่จะหายไป</h2><p>เริ่มเกมใหม่จริงไหม?</p>
        <div class="row end gap"><button class="btn big2" data-a="cancel">ไม่ใช่ เล่นต่อ</button><button class="btn warn big2" data-a="start" data-sure="1">ใช่ เริ่มใหม่</button></div>`,
      handler);
      return;
    }
    if (act === 'cancel') { if (S) closeModal(); else openModal(render(), handler); return; }
    if (act === 'start') {
      eventLog = []; forMom = [];
      settings.opponents = opp;
      saveSettings();
      closeModal();
      startGame(G.newGame({ opponents: opp, difficulty: settings.difficulty, diceDeck: settings.diceDeck, mapType: settings.mapType || 'classic' }));
      return;
    }
    openModal(render(), handler);
  };
  openModal(render(), handler);
}

function resetTransient() {
  if (mode) { mode = null; R.setHighlight(null); $('#pickbar').classList.add('hidden'); $('#right').classList.remove('picking'); }
  humanResolve = null;
  busy = false;
  undoStack = [];
  $('#dice').classList.add('hidden');
}
function startGame(state) {
  resetTransient();
  S = state;
  R.setState(S);
  updateHUD();
  gameLoop();
}
function resumeGame() {
  try {
    const st = JSON.parse(localStorage.getItem(SAVE_KEY));
    if (!st || st.version !== 1) throw new Error('bad save');
    startGame(st);
  } catch {
    localStorage.removeItem(SAVE_KEY);
    showStart();
  }
}

function showGameOver() {
  const w = S.players[S.winner];
  snd.win();
  if (w.isBot) bubble(w.id, 'ชนะแล้ว! เล่นอีกตาไหม 😄', 5000);
  else if (R.celebrate) R.celebrate(7000);  // 3D board: fireworks for mom
  const rank = [...S.players].sort((a, b) => G.totalVP(S, b.id) - G.totalVP(S, a.id));
  openModal(`<h1>${w.id === 0 ? '🎉 แม่ชนะ! เก่งมาก 🎉' : `${w.avatar} ${w.name} ชนะ`}</h1>
    ${rank.map((p, i) => {
      const hid = G.hiddenVP(S, p.id);
      return `<div class="row res-line"><b>${i + 1}.</b> ${p.avatar} ${p.name} — <b>${G.totalVP(S, p.id)} แต้ม</b>${hid ? ` <small>(มี 🏛️ อนุสาวรีย์ซ่อนไว้ ${hid})</small>` : ''}</div>`;
    }).join('')}
    <div class="row" style="justify-content:center;margin:.55rem 0"><button class="btn ok big2" data-a="review" style="width:100%">🤖 ให้ AI รีวิวการเล่นของแม่</button></div>
    <div class="row end"><button class="btn" data-a="board">🗺️ ดูกระดาน</button><button class="btn" data-a="stats">📊 สถิติลูกเต๋า</button><button class="btn warn" data-a="again">🔄 เล่นอีกครั้ง</button></div>`,
  act => {
    if (act === 'review') openReview();
    if (act === 'board') { closeModal(); banner('จบเกมแล้ว — เล่นใหม่ได้ที่ ⚙️ เมนู → 🆕 เกมใหม่'); }
    if (act === 'stats') openStats();
    if (act === 'again') showStart(true);
  });
}

// ---------- boot ----------
window.addEventListener('resize', () => R.resize());
window.addEventListener('orientationchange', () => setTimeout(() => R.resize(), 300));
document.addEventListener('pointerdown', () => snd.ensure(), { passive: true });
// Save when the app goes to the background, but never mid-animation (state may be half-way through a step).
document.addEventListener('visibilitychange', () => { if (document.hidden && !busy) save(); });
applySettings();
R.resize();
updateZoomBtn();
showStart();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// Debug hook for testing in the browser console.
window.__vilai = { get S() { return S; }, G, AI, R };
