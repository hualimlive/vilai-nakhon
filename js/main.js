// วิไลนคร — controller: turn flow, human input, bot turns, HUD, modals, save/load.
import * as G from './game.js';
import * as AI from './ai.js';
import { Renderer, RES_EMO as EMO } from './render.js';
import { Renderer3D, webglAvailable } from './render3d.js';
import { Sound } from './audio.js';
import { RESOURCES } from './board.js';
import { shuffle } from './rng.js';

const $ = sel => document.querySelector(sel);
const RN = { wood: 'ไม้', brick: 'อิฐ', sheep: 'แกะ', wheat: 'ข้าว', ore: 'แร่' };
const DEV = {
  knight: { emo: '🛡️', name: 'ทหาร', desc: 'ย้ายโจรไปช่องอื่น แล้วขโมยของ 1 ชิ้น (ใช้ก่อนทอยเต๋าก็ได้)' },
  vp: { emo: '🏛️', name: 'อนุสาวรีย์', desc: '+1 แต้ม นับให้อัตโนมัติ (คนอื่นมองไม่เห็นจนจบเกม)' },
  roadBuilding: { emo: '🛤️', name: 'สร้างถนนฟรี', desc: 'สร้างถนนฟรี 2 เส้น' },
  yearOfPlenty: { emo: '🎁', name: 'ปีทอง', desc: 'เลือกรับของ 2 ชิ้นจากธนาคาร' },
  monopoly: { emo: '📢', name: 'ผูกขาด', desc: 'เลือกของ 1 ชนิด ทุกคนต้องส่งของชนิดนั้นมาให้ทั้งหมด' },
};
const SAVE_KEY = 'vilai-save-v1';
const SET_KEY = 'vilai-settings-v1';
const SPD = { slow: 1.6, normal: 1, fast: 0.55 };
const DIFF = { easy: 'สบาย ๆ', normal: 'ปกติ', hard: 'เก่ง' };

const settings = Object.assign(
  { ts: 1.1, music: true, sfx: true, speed: 'normal', difficulty: 'normal', diceDeck: false, opponents: ['papa', 'iw', 'base'] },
  JSON.parse(localStorage.getItem(SET_KEY) || '{}'),
);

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
const banner = t => { $('#banner').textContent = t; };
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
    const badges = (S.longestRoad === pid ? '<span class="badge">🛣️+2</span>' : '')
      + (S.largestArmy === pid ? '<span class="badge">⚔️+2</span>' : '');
    const active = S.current === pid && S.phase !== 'over' ? 'active' : '';
    return `<div class="pcard ${active}" id="pc${pid}" style="--c:${p.color}">
      <div class="top"><span class="av">${avImg(avKey(p), p.avatar)}</span><span class="nm">${p.name}</span><span class="vp">${vp}</span></div>
      <div class="sub"><span>📦${G.total(p.res)}</span><span>⭐${p.dev.length}</span><span>🛡️${p.knights}</span><span>🛤️${S.roadLens[pid]}</span>${badges}</div>
    </div>`;
  }).join('');
}
function renderStore() {
  const p = S.players[0];
  $('#store').innerHTML = RESOURCES.map(r =>
    `<div class="slot ${p.res[r] ? '' : 'zero'}" id="slot-${r}"><span class="e">${EMO[r]}</span><span class="n">${p.res[r]}</span></div>`,
  ).join('') + `<div class="slot ${p.dev.length ? '' : 'zero'}" id="slot-dev"><span class="e">⭐</span><span class="n">${p.dev.length}</span></div>`;
}
function updateButtons() {
  const m = $('#btnMain');
  const mt = myTurn();
  if (S && S.current === 0 && S.phase === 'main') { m.innerHTML = '<span class="i">✅</span>จบตา'; m.classList.add('end'); }
  else { m.innerHTML = '<span class="i">🎲</span>ทอยเต๋า'; m.classList.remove('end'); }
  m.disabled = !(mt && (S.phase === 'roll' || S.phase === 'main'));
  $('#btnBuild').disabled = !(mt && S.phase === 'main');
  $('#btnTrade').disabled = !(mt && S.phase === 'main');
  $('#btnDev').disabled = !mt;
  $('#btnUndo').disabled = !(mt && undoStack.length);
}
function updateHUD() {
  if (!S) return;
  renderPlayers();
  renderStore();
  updateButtons();
  R.redraw();
}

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
function bubble(pid, text, ms = 2800) {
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
    R.setHighlight(type, cands);
    $('#pickbar').classList.remove('hidden');
    $('#right').classList.add('picking');
    $('#picktext').textContent = 'แตะจุดที่กระพริบบนแผนที่';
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
  if (m) m.res(val);
}
// Board input: a tap picks; one-finger drag pans (when zoomed); two-finger pinch or mouse wheel zooms.
const touches = new Map();
let gesture = null;  // { kind: 'tap' | 'pan' | 'pinch', x0, y0, d0, mx, my }
const boardXY = e => { const rc = $('#board').getBoundingClientRect(); return [e.clientX - rc.left, e.clientY - rc.top]; };
function boardTap(x, y) {
  if (!mode) return;
  const c = R.pick(x, y, mode.type, mode.cands);
  if (c === null) return;
  snd.click();
  if (mode.sel === c) { endPick(c); return; } // second tap on the same spot confirms
  mode.sel = c;
  R.setSelected(mode.type, c, S.players[S.current].color);
  $('#pickOk').disabled = false;
  $('#picktext').textContent = 'แตะซ้ำที่เดิม หรือกดยืนยัน';
}
function pinchInfo() {
  const [a, b] = [...touches.values()];
  return { d: Math.hypot(a[0] - b[0], a[1] - b[1]), mx: (a[0] + b[0]) / 2, my: (a[1] + b[1]) / 2 };
}
const canZoom = () => typeof R.zoomAt === 'function';
function updateZoomBtn() { $('#zoomReset').classList.toggle('hidden', !(canZoom() && R.zoomed)); }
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
    G.buildSettlement(S, pid, v, true);
    S.lastSetupVertex = v;
    snd.build();
    const g = second ? G.setupGrant(S, pid, v) : [];
    S.setupSub = 'road';
    save();
    updateHUD();
    if (g.length) await animateGains(g);
  }
  let e;
  if (p.isBot) {
    await sleep(500);
    e = AI.chooseSetupRoad(S, pid);
  } else {
    banner('วางถนนติดกับบ้านที่เพิ่งสร้าง');
    e = await awaitPick('road', G.legalRoads(S, pid), false, 'สร้างถนน');
  }
  G.buildRoad(S, pid, e, true);
  snd.build();
  G.advanceSetup(S);
  updateHUD();
  await sleep(300);
}

function humanTurn() {
  return new Promise(res => {
    humanResolve = res;
    snd.turn();
    banner(S.phase === 'roll' ? '🌸 ตาของแม่ — กด 🎲 ทอยเต๋า' : '🌸 ตาของแม่ — สร้าง แลก หรือกด ✅ จบตา');
    updateHUD();
  });
}
function finishHumanTurn() {
  const r = humanResolve;
  humanResolve = null;
  if (r) r();
}
function afterHumanAction() {
  updateHUD();
  if (G.checkWin(S)) { finishHumanTurn(); return; }
  save();
}

async function doRoll(pid) {
  const p = S.players[pid];
  const d = G.rollDice(S);
  snd.dice();
  await animDice(d);
  const sum = G.applyRoll(S, d);
  if (sum === 7) {
    banner(`${p.name} ทอยได้ 7 — โจรมาแล้ว! 🦹`);
    snd.bad();
    await sleep(800);
    await handleSeven(pid);
  } else {
    R.glowHexes(S.board.hexes.filter(h => h.num === sum).map(h => h.id));
    const gains = G.produce(S, sum);
    const blocked = S.board.hexes[S.robber].num === sum;
    banner(`${p.name} ทอยได้ ${sum}${blocked ? ' (ช่องที่มีโจรไม่ได้ของ)' : ''}${gains.length ? '' : ' — ไม่มีใครได้ของ'}`);
    if (gains.length) await animateGains(gains); else await sleep(600);
  }
  S.phase = 'main';
  updateHUD();
}

async function handleSeven(pid) {
  for (const p of S.players) {
    const n = G.discardAmount(p);
    if (!n) continue;
    if (p.isBot) {
      G.discard(S, p.id, AI.chooseDiscard(S, p.id, n));
      bubble(p.id, `ของเยอะเกิน ต้องทิ้ง ${n} ชิ้น 😢`);
      updateHUD();
      await sleep(600);
    } else {
      const d = await discardModal(n);
      G.discard(S, 0, d);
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
    const cands = S.board.hexes.map(h => h.id).filter(id => id !== S.robber);
    hex = await awaitPick('robber', cands, false, 'วางโจร');
  }
  S.robber = hex;
  snd.bad();
  updateHUD();
  const victims = G.robberVictims(S, pid, hex);
  if (p.isBot) bubble(pid, AI.say(p.personality, 'robber'));
  if (!victims.length) { await sleep(500); return; }
  let v;
  if (p.isBot) v = AI.chooseVictim(S, pid, victims);
  else v = victims.length === 1 ? victims[0] : await victimModal(victims);
  const r = G.steal(S, v, pid);
  if (!r) return;
  const seen = pid === 0 || v === 0; // only reveal what was stolen to the people involved
  await fly(seen ? EMO[r] : '❔', posFor(v, r), posFor(pid, r));
  if (v === 0) banner(`${p.name} ขโมย ${EMO[r]} ${RN[r]} ของแม่ไป`);
  else if (pid === 0) banner(`แม่ได้ ${EMO[r]} ${RN[r]} จาก ${S.players[v].name}`);
  else banner(`${p.name} ขโมยของ 1 ชิ้นจาก ${S.players[v].name}`);
  updateHUD();
  if (pid === 0) pulse(`#slot-${r}`);
}

async function playDev(pid, a) {
  const p = S.players[pid];
  if (!G.useDev(S, pid, a.card)) return false;
  const info = DEV[a.card];
  banner(`${p.name} ใช้ ${info.emo} ${info.name}`);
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
    banner(`${p.name} ผูกขาด ${EMO[a.res]} ${RN[a.res]} ได้ทั้งหมด ${sum} ชิ้น`);
  }
  updateHUD();
  return true;
}

async function humanFreeRoads() {
  while (S.freeRoads > 0) {
    const cands = G.legalRoads(S, 0);
    if (!cands.length) break;
    banner(`🛤️ สร้างถนนฟรี (เหลือ ${S.freeRoads} เส้น)`);
    const e = await awaitPick('road', cands, true, 'สร้างถนน');
    if (e === null) break;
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
  await sleep(700);
  if (AI.preRollKnight(S, pid)) await playDev(pid, { card: 'knight' });
  await doRoll(pid);
  for (let i = 0; i < 16 && S === game && S.phase !== 'over'; i++) {
    const a = AI.chooseAction(S, pid);
    if (!a) break;
    if (!(await execBotAction(pid, a))) break;
    if (G.checkWin(S)) break;
  }
  if (S === game && S.phase !== 'over' && !G.checkWin(S)) {
    G.endTurn(S);
    await sleep(400);
  }
  busy = false;
}

async function execBotAction(pid, a) {
  const p = S.players[pid];
  switch (a.type) {
    case 'city':
      if (!G.canAfford(p, G.COST.city) || !G.legalCities(S, pid).includes(a.v)) return false;
      G.buildCity(S, pid, a.v); snd.build();
      banner(`${p.name} อัปเกรดบ้านเป็นเมือง 🏰`);
      break;
    case 'settlement':
      if (!G.canAfford(p, G.COST.settlement) || !G.legalSettlements(S, pid).includes(a.v)) return false;
      G.buildSettlement(S, pid, a.v); snd.build();
      banner(`${p.name} สร้างบ้านใหม่ 🏠`);
      break;
    case 'road':
      if (!G.legalRoads(S, pid).includes(a.e)) return false;
      if (a.free) {
        if (S.freeRoads <= 0) return false;
        G.buildRoad(S, pid, a.e, true); S.freeRoads--;
      } else {
        if (!G.canAfford(p, G.COST.road)) return false;
        G.buildRoad(S, pid, a.e);
      }
      snd.build();
      banner(`${p.name} สร้างถนน`);
      break;
    case 'dev':
      if (!G.canAfford(p, G.COST.dev) || !S.devDeck.length) return false;
      G.buyDev(S, pid); snd.coin();
      banner(`${p.name} ซื้อของพิเศษ ⭐`);
      break;
    case 'bank': {
      const rate = G.tradeRates(S, pid)[a.give];
      if (!G.bankTrade(S, pid, a.give, a.get)) return false;
      S.botBankTrades++;
      bubble(pid, `แลกธนาคาร ${EMO[a.give]}×${rate} → ${EMO[a.get]}`);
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
  await sleep(700);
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
    }
    if (yes) {
      G.playerTrade(S, pid, o, a.give, a.get);
      banner(`${p.name} แลกของกับ ${op.name}`);
      await animTrade(pid, o, a.give, a.get);
      return;
    }
  }
  bubble(pid, 'ไม่มีใครแลกเลย 😅');
}

// ---------- human buttons ----------
$('#btnMain').onclick = async () => {
  snd.ensure();
  if (!myTurn()) return;
  if (S.phase === 'roll') {
    busy = true;
    undoStack = [];
    updateHUD();
    await doRoll(0);
    busy = false;
    updateHUD();
    save();
    if (S.phase === 'main') banner('🌸 สร้าง แลก หรือกด ✅ จบตา');
  } else if (S.phase === 'main') {
    undoStack = [];
    G.endTurn(S);
    finishHumanTurn();
  }
};
$('#btnUndo').onclick = () => {
  if (!myTurn() || !undoStack.length) return;
  Object.assign(S, JSON.parse(undoStack.pop()));
  R.setState(S);
  banner('↩️ ย้อนกลับแล้ว');
  updateHUD();
  save();
};
function pushUndo() {
  undoStack.push(JSON.stringify(S));
  if (undoStack.length > 10) undoStack.shift();
}

$('#btnBuild').onclick = () => {
  if (!myTurn() || S.phase !== 'main') return;
  const p = S.players[0];
  const opts = [
    { k: 'road', emo: '🛤️', name: 'ถนน', cost: G.COST.road, spots: G.legalRoads(S, 0).length, left: p.roadsLeft },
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
    else if (!o.spots) why = o.k === 'city' ? 'ต้องมีบ้านก่อน' : 'ไม่มีที่ว่างให้สร้าง';
    else if (miss.n) why = `ขาด ${resStr(miss.m)}`;
    return `<button class="choice" data-a="build" data-k="${o.k}" ${why ? 'disabled' : ''}>
      <span class="e">${o.emo}</span><span style="flex:1">${o.name}<br><span class="res-line">${costHtml}</span></span>
      <span class="why">${why}</span></button>`;
  }).join('')}<div class="row end"><button class="btn" data-a="close">ปิด</button></div>`;
  openModal(html, (act, d) => {
    if (act === 'close') closeModal();
    if (act === 'build') { closeModal(); humanBuild(d.k); }
  });
};

async function humanBuild(k) {
  if (k === 'dev') {
    undoStack = [];
    const c = G.buyDev(S, 0);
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
  const cands = k === 'road' ? G.legalRoads(S, 0) : k === 'settlement' ? G.legalSettlements(S, 0) : G.legalCities(S, 0);
  banner(k === 'road' ? 'แตะเส้นที่จะสร้างถนน' : k === 'settlement' ? 'แตะจุดที่จะสร้างบ้าน' : 'แตะบ้านที่จะอัปเกรดเป็นเมือง');
  const id = await awaitPick(k, cands, true, k === 'road' ? 'สร้างถนน' : k === 'settlement' ? 'สร้างบ้าน' : 'สร้างเมือง');
  if (id === null) { banner('🌸 สร้าง แลก หรือกด ✅ จบตา'); updateHUD(); return; }
  pushUndo();
  if (k === 'road') G.buildRoad(S, 0, id);
  else if (k === 'settlement') G.buildSettlement(S, 0, id);
  else G.buildCity(S, 0, id);
  snd.build();
  banner(k === 'road' ? 'สร้างถนนแล้ว 🛤️' : k === 'settlement' ? 'สร้างบ้านแล้ว 🏠' : 'อัปเกรดเป็นเมืองแล้ว 🏰');
  afterHumanAction();
}

$('#btnTrade').onclick = () => {
  if (!myTurn() || S.phase !== 'main') return;
  let tab = 'bank', give = null, get = null, results = null;
  const offer = { give: G.emptyRes(), get: G.emptyRes() };
  const render = () => {
    const p = S.players[0];
    const rates = G.tradeRates(S, 0);
    let h = `<div class="row"><h2 style="margin:0;flex:1">🤝 แลกของ</h2><button class="btn" data-a="close">ปิด</button></div>
      <div class="row"><button class="opt ${tab === 'bank' ? 'sel' : ''}" data-a="tab" data-t="bank">🏦 ธนาคาร / ท่าเรือ</button>
      <button class="opt ${tab === 'p' ? 'sel' : ''}" data-a="tab" data-t="p">👥 แลกกับคนอื่น</button></div>`;
    if (tab === 'bank') {
      h += `<div class="lbl">แม่ให้ (ตัวเลข = ต้องให้กี่ชิ้น แลกได้ 1 ชิ้น)</div><div class="row">${RESOURCES.map(r =>
        `<button class="opt ${give === r ? 'sel' : ''}" data-a="give" data-r="${r}" ${p.res[r] < rates[r] ? 'disabled' : ''}>${EMO[r]} ${rates[r]}:1<br><small>มี ${p.res[r]}</small></button>`).join('')}</div>
        <div class="lbl">แม่ได้</div><div class="row">${RESOURCES.map(r =>
        `<button class="opt ${get === r ? 'sel' : ''}" data-a="get" data-r="${r}" ${r === give || S.bank[r] < 1 ? 'disabled' : ''}>${EMO[r]}<br><small>${RN[r]}</small></button>`).join('')}</div>
        <div class="row end"><button class="btn ok big2" data-a="bankgo" ${give && get && give !== get && p.res[give] >= rates[give] ? '' : 'disabled'}>
        แลก ${give ? EMO[give].repeat(rates[give]) : '…'} → ${get ? EMO[get] : '…'}</button></div>`;
    } else {
      const okOffer = G.total(offer.give) > 0 && G.total(offer.get) > 0 && RESOURCES.every(r => !(offer.give[r] && offer.get[r]));
      h += `<div class="lbl">แม่ให้</div><div class="row">${RESOURCES.map(r => stepper(r, offer.give[r], { max: p.res[r], note: `มี ${p.res[r]}` }).replace(/data-a="(minus|plus)"/g, 'data-a="$1" data-side="give"')).join('')}</div>
        <div class="lbl">แม่ขอ</div><div class="row">${RESOURCES.map(r => stepper(r, offer.get[r], { max: 5 }).replace(/data-a="(minus|plus)"/g, 'data-a="$1" data-side="get"')).join('')}</div>
        <div class="row end"><button class="btn ok big2" data-a="propose" ${okOffer ? '' : 'disabled'}>📣 เสนอให้ทุกคน</button></div>`;
      if (results) {
        h += results.map(x => {
          const b = S.players[x.pid];
          let btn = '';
          if (x.ok) btn = `<button class="btn ok" data-a="deal" data-p="${x.pid}">แลกกับ${b.name}</button>`;
          else if (x.counter) btn = `<button class="btn warn" data-a="counter" data-p="${x.pid}">ตกลง: ให้ ${resStr(x.counter.botGets)} ได้ ${resStr(x.counter.botGives)}</button>`;
          return `<div class="row"><span style="font-size:1.4rem">${b.avatar}</span><b>${b.name}:</b> “${x.line}” ${btn}</div>`;
        }).join('');
      }
    }
    return h;
  };
  const refresh = () => openModal(render(), handler);
  const handler = async (act, d) => {
    const p = S.players[0];
    if (act === 'close') { closeModal(); return; }
    if (act === 'tab') { tab = d.t; results = null; }
    if (act === 'give') { give = d.r; if (get === give) get = null; }
    if (act === 'get') get = d.r;
    if (act === 'bankgo') {
      pushUndo();
      if (G.bankTrade(S, 0, give, get)) {
        snd.coin();
        updateHUD();
        pulse(`#slot-${get}`);
        if (p.res[give] < G.tradeRates(S, 0)[give]) give = null;
        save();
      } else undoStack.pop();
    }
    if (act === 'plus' || act === 'minus') {
      offer[d.side][d.r] = Math.max(0, offer[d.side][d.r] + (act === 'plus' ? 1 : -1));
      results = null;
    }
    if (act === 'propose') {
      results = S.players.filter(b => b.isBot).map(b => {
        const ev = AI.evaluateOffer(S, b.id, 0, offer.give, offer.get);
        const key = ev.ok ? 'accept' : ev.reason === 'value' ? 'decline' : ev.reason; // counter / leader / none
        return { pid: b.id, ok: ev.ok, counter: ev.counter, line: AI.say(b.personality, key) };
      });
    }
    if (act === 'deal' || act === 'counter') {
      const bid = +d.p;
      const x = results.find(r => r.pid === bid);
      const giveH = act === 'deal' ? offer.give : x.counter.botGets;
      const getH = act === 'deal' ? offer.get : x.counter.botGives;
      if (!G.playerTrade(S, 0, bid, giveH, getH)) return;
      undoStack = [];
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
    let h = `<div class="row"><h2 style="margin:0;flex:1">⭐ ของพิเศษ</h2><button class="btn" data-a="close">ปิด</button></div>`;
    if (S.phase === 'main') h += `<div class="row"><button class="btn ok" data-a="buy" ${canBuy ? '' : 'disabled'}>ซื้อ 1 ชิ้น ${costStr(G.COST.dev)}</button><small>เหลือในกอง ${S.devDeck.length}</small></div>`;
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
      if (d.t === 'yearOfPlenty') a.res = await pickResModal('🎁 ปีทอง: เลือกของ 2 ชิ้น', 2);
      if (d.t === 'monopoly') a.res = (await pickResModal('📢 ผูกขาด: เลือกของ 1 ชนิด', 1))[0];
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
      return `<h2>🦹 โจรมา! แม่มีของเกิน 7 ชิ้น ต้องทิ้ง ${n} ชิ้น</h2>
        <div class="row">${RESOURCES.map(r => stepper(r, sel[r], { max: p.res[r], note: `มี ${p.res[r]}` })).join('')}</div>
        <div class="row end"><b>เลือกแล้ว ${t}/${n}</b><button class="btn ok big2" data-a="ok" ${t === n ? '' : 'disabled'}>ทิ้ง</button></div>`;
    };
    const handler = (act, d) => {
      if (act === 'plus' && G.total(sel) < n) sel[d.r]++;
      if (act === 'minus') sel[d.r] = Math.max(0, sel[d.r] - 1);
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
      return `<button class="choice" data-a="v" data-p="${v}"><span class="e">${p.avatar}</span>${p.name}<span style="flex:1"></span>📦 ${G.total(p.res)} ชิ้น</button>`;
    }).join('')}`, (act, d) => { closeModal(); res(+d.p); });
  });
}
function pickResModal(title, n) {
  return new Promise(res => {
    const sel = G.emptyRes();
    const render = () => `<h2>${title}</h2>
      <div class="row">${RESOURCES.map(r => stepper(r, sel[r], { max: n === 1 ? 1 : Math.min(n, S.bank[r]) })).join('')}</div>
      <div class="row end"><button class="btn ok big2" data-a="ok" ${G.total(sel) === n ? '' : 'disabled'}>ตกลง</button></div>`;
    const handler = (act, d) => {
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
      <p class="res-line">แม่ให้${p.name}: <b>${resStr(a.get)}</b></p>
      <div class="row end"><button class="btn" data-a="no">✖ ไม่แลก</button><button class="btn ok big2" data-a="yes">✔ แลก</button></div>`,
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
  openModal(`<div class="row"><h2 style="margin:0;flex:1">📊 สถิติลูกเต๋า (ทอย ${n} ครั้ง)</h2><button class="btn" data-a="close">ปิด</button></div>
    <div class="bars">${bars}</div>
    <p>🟩 แท่งเขียว = ออกจริง &nbsp; <span style="color:#c62828">- - -</span> เส้นประแดง = ค่าที่ควรออกตามทฤษฎี</p>
    <p><small>ลูกเต๋าใช้ระบบสุ่มของเครื่อง ไม่มีโค้ดส่วนไหนรู้ว่าใครกำลังนำหรือแพ้ บอทจึงโกงลูกเต๋าไม่ได้
    ${S.settings.diceDeck ? 'เกมนี้ใช้ "สำรับเต๋า" — ทุกผลลัพธ์ออกครบ 36 แบบก่อนสับใหม่' : 'ทอยน้อยครั้งอาจเบี่ยงจากเส้นประได้บ้าง ทอยมากขึ้นจะเข้าใกล้เส้นประเอง'}</small></p>`,
  () => closeModal());
}

function openMenu() {
  const render = () => `<div class="row"><h2 style="margin:0;flex:1">⚙️ เมนู</h2><button class="btn" data-a="close">ปิด</button></div>
    <div class="lbl">ขนาดตัวหนังสือ</div><div class="row">
      ${[[1, 'ก ปกติ'], [1.1, 'ก ใหญ่'], [1.22, 'ก ใหญ่มาก']].map(([v, t]) => `<button class="opt ${settings.ts === v ? 'sel' : ''}" data-a="ts" data-v="${v}">${t}</button>`).join('')}</div>
    <div class="lbl">เสียง</div><div class="row">
      <button class="opt ${settings.music ? 'sel' : ''}" data-a="music">🎵 เพลง ${settings.music ? 'เปิด' : 'ปิด'}</button>
      <button class="opt ${settings.sfx ? 'sel' : ''}" data-a="sfx">🔔 เสียงประกอบ ${settings.sfx ? 'เปิด' : 'ปิด'}</button></div>
    <div class="lbl">ภาพกระดาน</div><div class="row">
      <button class="opt ${settings.g3d !== false ? 'sel' : ''}" data-a="g3d" data-v="1">✨ 3D การ์ตูน</button>
      <button class="opt ${settings.g3d === false ? 'sel' : ''}" data-a="g3d" data-v="0">🗺️ 2D เรียบง่าย<br><small>ประหยัดแบต</small></button></div>
    <div class="lbl">ความเร็วบอท</div><div class="row">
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
    <div class="lbl">ความเก่งของบอท</div><div class="row">
      ${Object.entries(DIFF).map(([k, t]) => `<button class="opt ${settings.difficulty === k ? 'sel' : ''}" data-a="diff" data-v="${k}">${t}</button>`).join('')}</div>
    <div class="lbl">ลูกเต๋า</div><div class="row">
      <button class="opt ${!settings.diceDeck ? 'sel' : ''}" data-a="dice" data-v="0">🎲 ทอยปกติ</button>
      <button class="opt ${settings.diceDeck ? 'sel' : ''}" data-a="dice" data-v="1">🃏 สำรับเต๋า<br><small>ทุกเลขออกตามสัดส่วนแน่นอน</small></button></div>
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
    if (act === 'diff') settings.difficulty = d.v;
    if (act === 'dice') settings.diceDeck = d.v === '1';
    if (act === 'start') {
      settings.opponents = opp;
      saveSettings();
      closeModal();
      startGame(G.newGame({ opponents: opp, difficulty: settings.difficulty, diceDeck: settings.diceDeck }));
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
    <div class="row end"><button class="btn" data-a="stats">📊 สถิติลูกเต๋า</button><button class="btn ok big2" data-a="again">🔄 เล่นอีกครั้ง</button></div>`,
  act => {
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
showStart();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// Debug hook for testing in the browser console.
window.__vilai = { get S() { return S; }, G, AI, R };
