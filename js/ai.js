// Bot brains. Honest by design: bots only read public information
// (the board, card COUNTS, public points) plus their own hand. They never see
// other players' cards or the dice before they are rolled.
import { RESOURCES, PIPS } from './board.js';
import * as G from './game.js';
import { rand, pick } from './rng.js';

const PERS = {
  papa: { // calm accumulator: cities and special items
    w: { wood: 0.9, brick: 0.9, sheep: 1, wheat: 1.25, ore: 1.25 },
    goal: { city: 1.35, settlement: 1, road: 0.6, dev: 1.2 },
    tradeTh: 0.6, tradeFreq: 0.3,
  },
  iw: { // trader
    w: { wood: 1, brick: 1, sheep: 1, wheat: 1.05, ore: 1 },
    goal: { city: 1.05, settlement: 1.1, road: 0.8, dev: 0.9 },
    tradeTh: 0.25, tradeFreq: 0.9,
  },
  base: { // expander: roads and settlements
    w: { wood: 1.3, brick: 1.3, sheep: 0.9, wheat: 1, ore: 0.8 },
    goal: { city: 0.85, settlement: 1.3, road: 1.25, dev: 0.6 },
    tradeTh: 0.5, tradeFreq: 0.4,
  },
  bank: { // calculator: balanced, city focus
    w: { wood: 1, brick: 1, sheep: 0.9, wheat: 1.15, ore: 1.15 },
    goal: { city: 1.25, settlement: 1.15, road: 0.8, dev: 1 },
    tradeTh: 0.45, tradeFreq: 0.5,
  },
};
const NOISE = { easy: 0.55, normal: 0.2, hard: 0.04 };

const LINES = {
  papa: {
    accept: ['ได้เลยลูก', 'ตกลง ป๊าแลก'],
    decline: ['ไม่เอาดีกว่าลูก', 'ป๊าคิดแล้ว... ไม่คุ้ม'],
    leader: ['ใกล้ชนะแล้วนี่ ป๊าไม่ช่วยนะ 😄'],
    none: ['ป๊าไม่มีของนั้นลูก'],
    counter: ['ถ้าแบบนี้ป๊าเอา'],
    robber: ['ขอโทษนะ ป๊าต้องวางตรงนี้', 'ไม่ได้ตั้งใจแกล้งนะ 😅'],
    propose: ['ใครมี {get} บ้าง ป๊าให้ {give}'],
  },
  iw: {
    accept: ['ดีล! ตกลงจ้า', 'เอาเลย ๆ'],
    decline: ['ไม่เอาหรอก ขาดทุน!', 'โอ๊ย แพงไป๊'],
    leader: ['ไม่ช่วยคนนำหรอกจ้า 😏'],
    none: ['ป้าไม่มีจ้า'],
    counter: ['งั้นเอาแบบนี้ไหมจ๊ะ'],
    robber: ['ขอหน่อยนะจ๊ะ 😁', 'โจรมาแล้วจ้า~'],
    propose: ['ใครมี {get} บ้างจ๊ะ ป้าให้ {give}', 'ดีลพิเศษ! ป้าให้ {give} แลก {get}'],
  },
  base: {
    accept: ['โอเคครับ', 'ได้ครับ ดีลนี้ดี'],
    decline: ['ไม่ครับ ไม่คุ้ม', 'ขอผ่านครับ'],
    leader: ['ไม่ช่วยคนนำครับ 😎'],
    none: ['ผมไม่มีครับ'],
    counter: ['แบบนี้ได้ครับ'],
    robber: ['ทางนี้ผมจองแล้ว!', 'ขอโทษครับ 🙏'],
    propose: ['ใครมี {get} ไหมครับ ผมให้ {give}'],
  },
  bank: {
    accept: ['คำนวณแล้ว คุ้มครับ'],
    decline: ['คำนวณแล้ว ไม่คุ้มครับ', 'ตัวเลขไม่สวยครับ'],
    leader: ['สถิติบอกว่าไม่ควรช่วยคนนำครับ'],
    none: ['ไม่มีของนั้นครับ'],
    counter: ['ปรับนิดหน่อยแล้วกันครับ'],
    robber: ['ช่องนี้ผลผลิตสูงสุดครับ', 'เป็นการตัดสินใจทางสถิติครับ'],
    propose: ['ขอ {get} แลกกับ {give} ครับ'],
  },
};
const EMO = { wood: '🪵', brick: '🧱', sheep: '🐑', wheat: '🌾', ore: '🪨' };
const resText = r => RESOURCES.filter(k => r[k]).map(k => `${EMO[k]}${r[k]}`).join(' ');

export function say(pers, key, vars = {}) {
  const list = (LINES[pers] && LINES[pers][key]) || [''];
  return pick(list).replace('{give}', resText(vars.give || {})).replace('{get}', resText(vars.get || {}));
}

const noise = s => NOISE[s.settings.difficulty] ?? 0.2;
const jit = (s, x) => x * (1 + (rand() * 2 - 1) * noise(s));
function argmax(list, f) {
  let best = null, bs = -Infinity;
  for (const x of list) { const v = f(x); if (v > bs) { bs = v; best = x; } }
  return best;
}

function production(s, pid) {
  const prod = G.emptyRes();
  s.vOwner.forEach((o, v) => {
    if (!o || o.p !== pid) return;
    for (const h of s.board.vertices[v].hexes) {
      const hx = s.board.hexes[h];
      if (hx.fog) continue;
      if (hx.res === 'any' && hx.num) {
        const share = (PIPS[hx.num] * (o.type === 'city' ? 2 : 1)) / 5;
        for (const r of RESOURCES) prod[r] += share;
      } else if (hx.res && hx.num) prod[hx.res] += PIPS[hx.num] * (o.type === 'city' ? 2 : 1);
    }
  });
  return prod;
}

export function vertexValue(s, pid, v, prod = production(s, pid)) {
  const P = PERS[s.players[pid].personality] || PERS.bank;
  const V = s.board.vertices[v];
  let val = 0;
  const kinds = new Set();
  for (const h of V.hexes) {
    const hx = s.board.hexes[h];
    if (hx.fog || !hx.res || !hx.num) continue;
    let w = hx.res === 'any' ? 1.55 : P.w[hx.res];
    if (hx.res !== 'any' && !prod[hx.res]) w *= 1.3; // new resource type is worth more
    if (h === s.robber) w *= 0.5;
    val += PIPS[hx.num] * w;
    kinds.add(hx.res);
  }
  val += kinds.size * 0.8;
  if (V.port) {
    if (V.port === 'any') val += 1.2;
    else val += prod[V.port] >= 5 ? 2.5 : 0.4;
  }
  if (G.hasSea(s)) {
    if (V.island === 1 && !s.players[pid].oasisBonus) val += 8.5;
    else if (s.phase === 'setup' && V.edges.some(e => s.board.edges[e].canSea)) val += 0.9;
  }
  return val;
}

// ---------- setup ----------
export function chooseSetupSettlement(s, pid) {
  const prod = production(s, pid);
  return argmax(G.legalSettlements(s, pid), v => jit(s, vertexValue(s, pid, v, prod)));
}
export function chooseSetupRoad(s, pid) {
  const prod = production(s, pid);
  const from = s.lastSetupVertex;
  return argmax(G.legalRoads(s, pid), e => {
    const ed = s.board.edges[e];
    const far = ed.a === from ? ed.b : ed.a;
    let sc = 0;
    for (const n of s.board.vertices[far].adj) {
      if (n !== from && G.vertexFreeForSettlement(s, n)) sc = Math.max(sc, vertexValue(s, pid, n, prod));
    }
    return jit(s, sc) + rand() * 0.01;
  });
}

// ---------- planning ----------
/** First edge of a short path towards the best free settlement spot, or null. */
export function roadTarget(s, pid) {
  const V = s.board.vertices, E = s.board.edges;
  const prod = production(s, pid);
  const start = new Set();
  for (const e of E) {
    if (s.eOwner[e.id] !== pid || G.edgeKind(s, e.id) !== 'road') continue;
    for (const v of [e.a, e.b]) { const o = s.vOwner[v]; if (!o || o.p === pid) start.add(v); }
  }
  s.vOwner.forEach((o, v) => { if (o && o.p === pid) start.add(v); });
  const seen = new Set(start);
  const queue = [...start].map(v => ({ v, d: 0, first: null }));
  let best = null, bs = 0;
  while (queue.length) {
    const { v, d, first } = queue.shift();
    if (d > 0 && G.vertexFreeForSettlement(s, v)) {
      const sc = jit(s, vertexValue(s, pid, v, prod)) / d;
      if (sc > bs) { bs = sc; best = first; }
    }
    if (d >= 3) continue;
    const o = s.vOwner[v];
    if (o && o.p !== pid) continue;
    for (const e of V[v].edges) {
      if (s.eOwner[e] !== null || E[e].canRoad === false) continue;
      const ed = E[e];
      const w = ed.a === v ? ed.b : ed.a;
      if (seen.has(w)) continue;
      seen.add(w);
      queue.push({ v: w, d: d + 1, first: first ?? e });
    }
  }
  return best;
}

/** First sea edge towards the best free settlement spot across the sea (especially Oasis Island). */
export function shipTarget(s, pid) {
  if (!G.hasSea(s)) return null;
  const V = s.board.vertices, E = s.board.edges;
  const prod = production(s, pid);
  const start = new Set();
  for (const e of E) {
    if (s.eOwner[e.id] !== pid || G.edgeKind(s, e.id) !== 'ship') continue;
    for (const v of [e.a, e.b]) { const o = s.vOwner[v]; if (!o || o.p === pid) start.add(v); }
  }
  s.vOwner.forEach((o, v) => { if (o && o.p === pid) start.add(v); });
  const seen = new Set(start);
  const queue = [...start].map(v => ({ v, d: 0, first: null }));
  let best = null, bs = 0;
  while (queue.length) {
    const { v, d, first } = queue.shift();
    if (d > 0) {
      if (G.vertexFreeForSettlement(s, v)) {
        const sc = jit(s, vertexValue(s, pid, v, prod)) / d;
        if (sc > bs) { bs = sc; best = first; }
      }
      // Exploring unrevealed fog hexes is exciting and yields free discovery resources + Oasis chance!
      const fogAdj = V[v].hexes.filter(hid => s.board.hexes[hid].fog).length;
      if (fogAdj > 0) {
        const sc = jit(s, 7.2 + fogAdj * 1.6) / d;
        if (sc > bs) { bs = sc; best = first; }
      }
    }
    if (d >= 5) continue;
    const o = s.vOwner[v];
    if (o && o.p !== pid) continue;
    for (const e of V[v].edges) {
      if (s.eOwner[e] !== null || !E[e].canSea) continue;
      const ed = E[e];
      const w = ed.a === v ? ed.b : ed.a;
      if (seen.has(w)) continue;
      seen.add(w);
      queue.push({ v: w, d: d + 1, first: first ?? e });
    }
  }
  return best;
}

function goalOptions(s, pid) {
  const p = s.players[pid];
  const P = PERS[p.personality] || PERS.bank;
  const opts = [];
  if (G.legalCities(s, pid).length) opts.push({ type: 'city', cost: G.COST.city, w: P.goal.city * 1.3 });
  if (G.legalSettlements(s, pid).length) {
    opts.push({ type: 'settlement', cost: G.COST.settlement, w: P.goal.settlement * 1.25 });
  } else {
    if (G.hasSea(s) && (p.shipsLeft ?? 15) > 0 && p.settlementsLeft > 0) {
      const se = shipTarget(s, pid);
      if (se !== null) opts.push({ type: 'ship', cost: G.COST.ship, w: P.goal.settlement * (p.oasisBonus ? 0.85 : 1.3), edge: se });
    }
    if (p.roadsLeft > 0 && p.settlementsLeft > 0) {
      const e = roadTarget(s, pid);
      if (e !== null) opts.push({ type: 'road', cost: G.COST.road, w: P.goal.road, edge: e });
    }
  }
  if (s.devDeck.length) opts.push({ type: 'dev', cost: G.COST.dev, w: P.goal.dev * 0.7 });
  for (const o of opts) {
    o.miss = G.missing(p, o.cost).n;
    o.score = jit(s, o.w) / (1 + o.miss * 0.9);
  }
  return opts.sort((a, b) => b.score - a.score);
}

function bankTradeFor(s, pid, cost) {
  if (s.botBankTrades >= 3) return null;
  const p = s.players[pid];
  const rates = G.tradeRates(s, pid);
  const want = Object.keys(G.missing(p, cost).m).filter(r => s.bank[r] > 0);
  if (!want.length) return null;
  let best = null;
  for (const r of RESOURCES) {
    const spare = p.res[r] - (cost[r] || 0);
    if (spare >= rates[r] && (!best || spare - rates[r] > best.sc)) best = { r, sc: spare - rates[r] };
  }
  return best ? { type: 'bank', give: best.r, get: want[0] } : null;
}

function offerFor(s, pid, cost) {
  const p = s.players[pid];
  const want = Object.keys(G.missing(p, cost).m);
  if (!want.length) return null;
  let give = null, spare = 0;
  for (const r of RESOURCES) {
    if (want.includes(r)) continue;
    const sp = p.res[r] - (cost[r] || 0);
    if (sp > spare) { spare = sp; give = r; }
  }
  if (!give) return null;
  return { type: 'offer', give: { [give]: spare >= 4 ? 2 : 1 }, get: { [want[0]]: 1 } };
}

function shouldKnight(s, pid) {
  const p = s.players[pid];
  const onMe = s.board.hexes[s.robber].verts.some(v => s.vOwner[v] && s.vOwner[v].p === pid);
  if (onMe) return true;
  if (s.largestArmy !== pid && p.knights + 1 >= 3) {
    if (s.largestArmy === null || p.knights + 1 > s.players[s.largestArmy].knights) return true;
  }
  return false;
}
export function preRollKnight(s, pid) {
  if (s.devPlayed) return false;
  if (!G.playableDev(s, pid).some(c => c.type === 'knight')) return false;
  return s.board.hexes[s.robber].verts.some(v => s.vOwner[v] && s.vOwner[v].p === pid);
}

function chooseDevPlay(s, pid) {
  const cards = G.playableDev(s, pid);
  if (!cards.length) return null;
  const p = s.players[pid];
  const types = new Set(cards.map(c => c.type));
  if (types.has('knight') && shouldKnight(s, pid)) return { type: 'playDev', card: 'knight' };
  if (types.has('roadBuilding') && p.roadsLeft > 0 && roadTarget(s, pid) !== null) {
    return { type: 'playDev', card: 'roadBuilding' };
  }
  const goal = goalOptions(s, pid)[0];
  if (!goal) return null;
  const { m, n } = G.missing(p, goal.cost);
  if (types.has('yearOfPlenty') && n >= 1 && n <= 2) {
    const list = [];
    for (const [r, k] of Object.entries(m)) for (let i = 0; i < k; i++) list.push(r);
    while (list.length < 2) list.push(argmax(RESOURCES, r => -p.res[r] + rand() * 0.1));
    if (list.every(r => s.bank[r] > 0)) return { type: 'playDev', card: 'yearOfPlenty', res: list.slice(0, 2) };
  }
  if (types.has('monopoly') && n >= 2 && s.turnNo > 16) {
    return { type: 'playDev', card: 'monopoly', res: argmax(Object.keys(m), r => m[r]) };
  }
  return null;
}

/** Next action for a bot during its main phase, or null to end the turn. */
export function chooseAction(s, pid) {
  const p = s.players[pid];
  const P = PERS[p.personality] || PERS.bank;

  if (s.freeRoads > 0) {
    const cands = G.legalRoads(s, pid);
    if (!cands.length) { s.freeRoads = 0; return null; }
    const t = roadTarget(s, pid);
    return { type: 'road', e: t !== null && cands.includes(t) ? t : pick(cands), free: true };
  }

  const dv = chooseDevPlay(s, pid);
  if (dv) return dv;

  const prod = production(s, pid);
  if (G.canAfford(p, G.COST.city)) {
    const c = G.legalCities(s, pid);
    if (c.length) return { type: 'city', v: argmax(c, v => vertexValue(s, pid, v, prod)) };
  }
  if (G.canAfford(p, G.COST.settlement)) {
    const st = G.legalSettlements(s, pid);
    if (st.length) return { type: 'settlement', v: argmax(st, v => jit(s, vertexValue(s, pid, v, prod))) };
  }

  const goal = goalOptions(s, pid)[0];
  if (goal) {
    if (G.canAfford(p, goal.cost)) {
      if (goal.type === 'road') return { type: 'road', e: goal.edge };
      if (goal.type === 'ship') return { type: 'ship', e: goal.edge };
      if (goal.type === 'dev') return { type: 'dev' };
    }
    const tr = bankTradeFor(s, pid, goal.cost);
    if (tr) return tr;
    if (!s.botTradeTried && rand() < P.tradeFreq) {
      s.botTradeTried = true;
      const of = offerFor(s, pid, goal.cost);
      if (of) return of;
    }
  }

  // Spend a big hand rather than risk losing half to the robber.
  const handBig = G.total(p.res) > 7;
  if (G.hasSea(s) && G.canAfford(p, G.COST.ship) && (p.shipsLeft ?? 15) > 0 && handBig) {
    const se = shipTarget(s, pid);
    if (se !== null) return { type: 'ship', e: se };
  }
  if (G.canAfford(p, G.COST.road) && p.roadsLeft > 0 && (p.personality === 'base' || handBig)) {
    const e = roadTarget(s, pid);
    if (e !== null) return { type: 'road', e };
  }
  if (G.canAfford(p, G.COST.dev) && s.devDeck.length && handBig) return { type: 'dev' };
  return null;
}

// ---------- robber ----------
export function chooseRobber(s, pid) {
  let best = null, bs = -Infinity;
  for (const h of s.board.hexes) {
    if (h.id === s.robber || h.terrain === 'sea' || h.fog) continue;
    let sc = 0;
    for (const v of h.verts) {
      const o = s.vOwner[v];
      if (!o) continue;
      const m = (o.type === 'city' ? 2 : 1) * (h.res === 'any' ? 1.4 : 1);
      if (o.p === pid) sc -= 12 * m;
      else sc += m * (PIPS[h.num] || 0.3) * (1 + G.publicVP(s, o.p) * 0.35) + (G.total(s.players[o.p].res) > 0 ? 0.6 : 0);
    }
    sc = jit(s, sc + 0.5) + rand() * 0.1;
    if (sc > bs) { bs = sc; best = h.id; }
  }
  return best;
}
export function chooseVictim(s, pid, victims) {
  return argmax(victims, v => G.publicVP(s, v) + G.total(s.players[v].res) * 0.15 + rand() * noise(s) * 3);
}
export function chooseOasisPicks(s, pid, n) {
  const p = s.players[pid];
  const P = PERS[p.personality] || PERS.bank;
  const goal = goalOptions(s, pid)[0];
  const cost = goal ? goal.cost : {};
  const bank = { ...s.bank };
  const res = { ...p.res };
  const picks = [];
  for (let i = 0; i < n; i++) {
    const avail = RESOURCES.filter(r => bank[r] > 0);
    if (!avail.length) break;
    const r = argmax(avail, k => (Math.max(0, (cost[k] || 0) - res[k]) * 2.5) + P.w[k] - res[k] * 0.15 + rand() * 0.15);
    bank[r]--;
    res[r]++;
    picks.push(r);
  }
  return picks;
}

export function chooseDiscard(s, pid, n) {
  const p = s.players[pid];
  const goal = goalOptions(s, pid)[0];
  const cost = goal ? goal.cost : {};
  const res = { ...p.res };
  const out = G.emptyRes();
  for (let i = 0; i < n; i++) {
    const r = argmax(RESOURCES.filter(k => res[k] > 0), k => res[k] - (cost[k] || 0) + rand() * 0.1);
    res[r]--; out[r]++;
  }
  return out;
}

// ---------- trade evaluation ----------
/**
 * Bot `bid` is offered: it receives `botGets` and pays `botGives` to player `fromPid`.
 * Returns { ok, reason, counter? }.
 */
export function evaluateOffer(s, bid, fromPid, botGets, botGives) {
  const b = s.players[bid];
  const P = PERS[b.personality] || PERS.bank;
  if (!G.hasRes(b, botGives)) return { ok: false, reason: 'none' };
  const fromVP = G.publicVP(s, fromPid);
  if (fromVP >= 8) return { ok: false, reason: 'leader' };

  const goal = goalOptions(s, bid)[0];
  const cost = goal ? goal.cost : {};
  const value = (gets, gives) => {
    let gain = 0, loss = 0;
    for (const r of RESOURCES) {
      const miss = Math.max(0, (cost[r] || 0) - b.res[r]);
      for (let i = 0; i < (gets[r] || 0); i++) gain += (i < miss ? 1.6 : 0.8) * P.w[r];
      for (let i = 0; i < (gives[r] || 0); i++) {
        loss += (b.res[r] - (i + 1) < (cost[r] || 0) ? 1.7 : 0.75) * P.w[r];
      }
    }
    return gain - loss;
  };
  let th = P.tradeTh + (rand() * 2 - 1) * noise(s) * 0.5;
  const others = s.players.filter(p => p.id !== fromPid).map(p => G.publicVP(s, p.id));
  if (fromVP >= 6 && fromVP >= Math.max(...others)) th += 0.5; // reluctant to feed the leader

  if (value(botGets, botGives) > th) return { ok: true };

  // Counter-offer: give one item less.
  if (G.total(botGives) > 1) {
    const reduced = { ...botGives };
    const r = argmax(RESOURCES.filter(k => reduced[k] > 0), k => P.w[k]);
    reduced[r]--;
    if (value(botGets, reduced) > th) return { ok: false, reason: 'counter', counter: { botGets, botGives: reduced } };
  }
  return { ok: false, reason: 'value' };
}

/**
 * Open trade where one side says "anything": the bot picks the item honestly from its own point of view.
 * side 'get': the human asks for n of anything (the bot gives what it can spare most).
 * side 'give': the human offers n of anything (the bot asks for what it needs most among what the human has).
 * Only the bot's top two choices are tried, so asking "anything" is not a way to fish for a yes.
 */
export function anyOffer(s, bid, fromPid, botGets, botGives, side, n) {
  const b = s.players[bid], h = s.players[fromPid];
  const P = PERS[b.personality] || PERS.bank;
  const goal = goalOptions(s, bid)[0];
  const cost = goal ? goal.cost : {};
  let cands;
  if (side === 'get') {
    cands = RESOURCES.filter(r => b.res[r] >= n && !botGets[r] && !(botGives[r]))
      .sort((x, y) => (b.res[y] - (cost[y] || 0) - P.w[y]) - (b.res[x] - (cost[x] || 0) - P.w[x]));
  } else {
    cands = RESOURCES.filter(r => h.res[r] >= n && !botGives[r] && !(botGets[r]))
      .sort((x, y) => (Math.max(0, (cost[y] || 0) - b.res[y]) * 2 + P.w[y]) - (Math.max(0, (cost[x] || 0) - b.res[x]) * 2 + P.w[x]));
  }
  let last = { ok: false, reason: 'none' };
  for (const r of cands.slice(0, 2)) {
    const gets = side === 'give' ? { ...botGets, [r]: (botGets[r] || 0) + n } : botGets;
    const gives = side === 'get' ? { ...botGives, [r]: (botGives[r] || 0) + n } : botGives;
    const ev = evaluateOffer(s, bid, fromPid, gets, gives);
    if (ev.ok) return { ok: true, botGets: gets, botGives: gives };
    if (ev.counter && !last.counter) last = { ...ev };
    else if (!last.counter) last = ev;
  }
  return last;
}
