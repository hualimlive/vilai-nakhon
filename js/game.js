// Rules engine. Pure state changes; no UI. State is plain JSON (saved to localStorage).
import { RESOURCES, generateBoard, updateBoardTopology } from './board.js';
import { randInt, shuffle } from './rng.js';

export const COST = {
  road: { wood: 1, brick: 1 },
  ship: { wood: 1, sheep: 1 },
  settlement: { wood: 1, brick: 1, sheep: 1, wheat: 1 },
  city: { wheat: 2, ore: 3 },
  dev: { sheep: 1, wheat: 1, ore: 1 },
};
export const WIN_VP = 10;

export const BOTS = {
  papa: { name: 'ป๊า', avatar: '👨🏻', color: '#1f5fd6', personality: 'papa', desc: 'ใจเย็น ค่อย ๆ สะสม' },
  iw: { name: 'ป้าอิ๋ว', avatar: '👩🏻‍🦱', color: '#f08c00', personality: 'iw', desc: 'นักต่อรอง ชอบแลกของ' },
  base: { name: 'เบส', avatar: '🧑🏻', color: '#8e44ad', personality: 'base', desc: 'บุกขยายถนนเร็ว' },
  bank: { name: 'แบงค์', avatar: '👦🏻', color: '#f4f4f4', personality: 'bank', desc: 'นักคำนวณ เน้นเมือง' },
};
export const HUMAN = { name: 'แม่วิ', avatar: '👩🏻', color: '#e63973' };

const ALL36 = [];
for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) ALL36.push([a, b]);

export const emptyRes = () => ({ wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0 });
export const total = r => RESOURCES.reduce((s, k) => s + (r[k] || 0), 0);

export function createHistory() {
  return {
    setup: [],        // { pid, order, second, v, hexes, pips, port, bestPips, rank, roadEdge, roadGood }
    events: [],       // { turn, pid, kind, ... }
    vpSnap: [],       // { turn, vps: [vp0, vp1, vp2, vp3] }
    mom: {
      produced: emptyRes(),
      expectedPips: 0,
      actualDrops: 0,
      robberBlocks: 0,
      discards: 0,
      discardCards: 0,
      stolenFrom: 0,
      stoleCount: 0,
      bankTrades: 0,
      portTrades: 0,
      playerTrades: 0,
      offersProposed: 0,
      offersRejected: 0,
      botOffersAccepted: 0,
      botOffersDeclined: 0,
      endedOver7: 0,
      endedCouldBuild: 0,
      devBought: 0,
      devPlayed: 0,
    },
  };
}
export function ensureHistory(s) {
  if (!s.history) s.history = createHistory();
  return s.history;
}

export function newGame({ opponents, difficulty = 'normal', diceDeck = false, mapType = 'classic' }) {
  const board = generateBoard(mapType);
  const mk = (base, id, isBot) => ({
    id, name: base.name, avatar: base.avatar, color: base.color, personality: base.personality || null, isBot,
    res: emptyRes(), dev: [], knights: 0, roadsLeft: 15, shipsLeft: 15, settlementsLeft: 5, citiesLeft: 4, oasisBonus: false,
  });
  const players = [mk(HUMAN, 0, false), ...opponents.map((k, i) => mk(BOTS[k], i + 1, true))];
  const devDeck = shuffle([
    ...Array(14).fill('knight'), ...Array(5).fill('vp'),
    'roadBuilding', 'roadBuilding', 'yearOfPlenty', 'yearOfPlenty', 'monopoly', 'monopoly',
  ]);
  const first = randInt(4);
  const order = [0, 1, 2, 3].map(i => (first + i) % 4);
  const bank = {};
  for (const r of RESOURCES) bank[r] = 19;
  return {
    version: 1, board, players,
    vOwner: Array(board.vertices.length).fill(null),
    eOwner: Array(board.edges.length).fill(null),
    eKind: Array(board.edges.length).fill(null),
    robber: board.robber, bank, devDeck,
    phase: 'setup', setupQueue: [...order, ...order.slice().reverse()], setupIndex: 0, setupSub: 'settlement', lastSetupVertex: null,
    current: order[0], first, turnNo: 0,
    dice: null, diceStats: Array(13).fill(0), diceDeck: [],
    longestRoad: null, largestArmy: null, roadLens: [0, 0, 0, 0],
    devPlayed: false, freeRoads: 0, botTradeTried: false, botBankTrades: 0,
    winner: null, settings: { difficulty, diceDeck, mapType },
    history: createHistory(),
  };
}

// ---------- resources ----------
export function canAfford(p, cost) {
  return Object.entries(cost).every(([k, n]) => p.res[k] >= n);
}
export function hasRes(p, r) {
  return RESOURCES.every(k => p.res[k] >= (r[k] || 0));
}
export function missing(p, cost) {
  const m = {};
  let n = 0;
  for (const [k, v] of Object.entries(cost)) {
    const d = Math.max(0, v - p.res[k]);
    if (d) { m[k] = d; n += d; }
  }
  return { m, n };
}
function pay(s, p, cost) {
  for (const [k, n] of Object.entries(cost)) { p.res[k] -= n; s.bank[k] += n; }
}

// ---------- placement legality ----------
export function hasSea(s) {
  return s.board.mapType === 'oasis' || s.board.edges.some(e => e.canSea);
}
export function edgeKind(s, eid) {
  return (s.eKind && s.eKind[eid]) || (s.eOwner[eid] !== null ? 'road' : null);
}
export function vertexFreeForSettlement(s, v) {
  const vx = s.board.vertices[v];
  if (vx.isLand === false) return false;
  if (s.vOwner[v]) return false;
  return !vx.adj.some(a => s.vOwner[a]);
}
function touchesOwnRoute(s, pid, v) {
  return s.board.vertices[v].edges.some(e => s.eOwner[e] === pid);
}
export function legalSettlements(s, pid) {
  if (s.players[pid].settlementsLeft <= 0) return [];
  const setup = s.phase === 'setup';
  const out = [];
  for (const v of s.board.vertices) {
    if (!vertexFreeForSettlement(s, v.id)) continue;
    if (setup && v.island > 0) continue; // Seafarers: must start on mainland and sail to Oasis Island
    if (!setup && !touchesOwnRoute(s, pid, v.id)) continue;
    out.push(v.id);
  }
  return out;
}
function edgeConnects(s, pid, e, kind) {
  for (const v of [e.a, e.b]) {
    const o = s.vOwner[v];
    if (o && o.p === pid) return true;
    if (o) continue; // opponent building blocks connection through this vertex
    if (s.board.vertices[v].edges.some(x => x !== e.id && s.eOwner[x] === pid && edgeKind(s, x) === kind)) return true;
  }
  return false;
}
export function legalRoads(s, pid) {
  if (s.players[pid].roadsLeft <= 0) return [];
  if (s.phase === 'setup') {
    return s.board.vertices[s.lastSetupVertex].edges.filter(e => s.eOwner[e] === null && s.board.edges[e].canRoad !== false);
  }
  return s.board.edges.filter(e => e.canRoad !== false && s.eOwner[e.id] === null && edgeConnects(s, pid, e, 'road')).map(e => e.id);
}
export function legalShips(s, pid) {
  if (!hasSea(s) || (s.players[pid].shipsLeft ?? 15) <= 0) return [];
  return s.board.edges.filter(e => e.canSea && s.eOwner[e.id] === null && edgeConnects(s, pid, e, 'ship')).map(e => e.id);
}
export function legalCities(s, pid) {
  if (s.players[pid].citiesLeft <= 0) return [];
  const out = [];
  s.vOwner.forEach((o, i) => { if (o && o.p === pid && o.type === 'settlement') out.push(i); });
  return out;
}

// ---------- building ----------
export function buildSettlement(s, pid, v, free = false) {
  const p = s.players[pid];
  if (!free) pay(s, p, COST.settlement);
  s.vOwner[v] = { p: pid, type: 'settlement' };
  p.settlementsLeft--;
  const discovered = s.board.vertices[v].island === 1 && !p.oasisBonus;
  if (discovered) p.oasisBonus = true;
  updateLongestRoad(s); // may cut an opponent's road
  return discovered;
}
export function revealFogAtEdge(s, pid, eid) {
  if (s.phase === 'setup') return { revealed: [], gains: [] };
  const ed = s.board.edges[eid];
  const revealed = [];
  const gains = [];
  const seen = new Set();
  for (const vid of [ed.a, ed.b]) {
    for (const hid of s.board.vertices[vid].hexes) {
      if (seen.has(hid)) continue;
      seen.add(hid);
      const h = s.board.hexes[hid];
      if (!h.fog) continue;
      h.fog = false;
      revealed.push(h);
      if (h.res === 'any') {
        gains.push({ hex: h.id, pid, res: 'any', n: 1 });
      } else if (h.res && s.bank[h.res] > 0) {
        s.players[pid].res[h.res]++;
        s.bank[h.res]--;
        gains.push({ hex: h.id, pid, res: h.res, n: 1 });
      }
    }
  }
  if (revealed.length) updateBoardTopology(s.board);
  return { revealed, gains };
}

export function buildRoad(s, pid, e, free = false) {
  const p = s.players[pid];
  if (!free) pay(s, p, COST.road);
  s.eOwner[e] = pid;
  if (s.eKind) s.eKind[e] = 'road';
  p.roadsLeft--;
  const rev = revealFogAtEdge(s, pid, e);
  updateLongestRoad(s);
  return rev;
}
export function buildShip(s, pid, e, free = false) {
  const p = s.players[pid];
  if (!free) pay(s, p, COST.ship);
  s.eOwner[e] = pid;
  if (!s.eKind) s.eKind = Array(s.board.edges.length).fill(null);
  s.eKind[e] = 'ship';
  p.shipsLeft = (p.shipsLeft ?? 15) - 1;
  const rev = revealFogAtEdge(s, pid, e);
  updateLongestRoad(s);
  return rev;
}
export function buildCity(s, pid, v) {
  const p = s.players[pid];
  pay(s, p, COST.city);
  s.vOwner[v] = { p: pid, type: 'city' };
  p.citiesLeft--;
  p.settlementsLeft++;
}
export function buyDev(s, pid) {
  const p = s.players[pid];
  pay(s, p, COST.dev);
  const card = s.devDeck.pop();
  p.dev.push({ type: card, turn: s.turnNo });
  return card;
}

// ---------- setup ----------
export function setupGrant(s, pid, v) {
  const gains = [];
  for (const h of s.board.vertices[v].hexes) {
    const hx = s.board.hexes[h];
    if (hx.fog) continue;
    if (hx.res === 'any') {
      gains.push({ hex: h, pid, res: 'any', n: 1 });
    } else if (hx.res && s.bank[hx.res] > 0) {
      s.players[pid].res[hx.res]++;
      s.bank[hx.res]--;
      gains.push({ hex: h, pid, res: hx.res, n: 1 });
    }
  }
  return gains;
}
export function advanceSetup(s) {
  s.setupIndex++;
  s.setupSub = 'settlement';
  if (s.setupIndex >= s.setupQueue.length) {
    s.phase = 'roll';
    s.current = s.first;
    s.turnNo = 1;
  } else {
    s.current = s.setupQueue[s.setupIndex];
  }
}

// ---------- dice & production ----------
export function rollDice(s) {
  if (s.settings.diceDeck) {
    if (!s.diceDeck || s.diceDeck.length === 0) s.diceDeck = shuffle(ALL36.map(x => x.slice()));
    return s.diceDeck.pop();
  }
  return [randInt(6) + 1, randInt(6) + 1];
}
export function applyRoll(s, d) {
  const sum = d[0] + d[1];
  s.dice = d;
  s.diceStats[sum]++;
  return sum;
}
export function produce(s, sum) {
  const grants = [];
  for (const h of s.board.hexes) {
    if (h.fog || h.num !== sum || h.id === s.robber || !h.res) continue;
    for (const v of h.verts) {
      const o = s.vOwner[v];
      if (o) grants.push({ hex: h.id, pid: o.p, res: h.res, n: o.type === 'city' ? 2 : 1 });
    }
  }
  const out = [];
  for (const x of grants) {
    if (x.res === 'any') out.push(x); // Oasis wildcard: resolved via player/bot pick
  }
  for (const r of RESOURCES) {
    const g = grants.filter(x => x.res === r);
    const need = g.reduce((a, x) => a + x.n, 0);
    if (!need) continue;
    const owners = new Set(g.map(x => x.pid));
    if (need <= s.bank[r]) {
      for (const x of g) { s.players[x.pid].res[r] += x.n; s.bank[r] -= x.n; out.push(x); }
    } else if (owners.size === 1) {
      // Bank short and only one player affected: they get what is left.
      let left = s.bank[r];
      for (const x of g) {
        const n = Math.min(x.n, left);
        if (n > 0) { s.players[x.pid].res[r] += n; s.bank[r] -= n; left -= n; out.push({ ...x, n }); }
      }
    } // Bank short and several players affected: nobody gets that resource (official rule).
  }
  return out;
}

// ---------- robber ----------
export function discardAmount(p) {
  const t = total(p.res);
  return t > 7 ? Math.floor(t / 2) : 0;
}
export function discard(s, pid, res) {
  const p = s.players[pid];
  for (const r of RESOURCES) {
    const n = Math.min(res[r] || 0, p.res[r]);
    p.res[r] -= n;
    s.bank[r] += n;
  }
}
export function robberVictims(s, pid, hex) {
  const set = new Set();
  for (const v of s.board.hexes[hex].verts) {
    const o = s.vOwner[v];
    if (o && o.p !== pid && total(s.players[o.p].res) > 0) set.add(o.p);
  }
  return [...set];
}
export function steal(s, from, to) {
  const p = s.players[from];
  const pool = [];
  for (const r of RESOURCES) for (let i = 0; i < p.res[r]; i++) pool.push(r);
  if (!pool.length) return null;
  const r = pool[randInt(pool.length)];
  p.res[r]--;
  s.players[to].res[r]++;
  return r;
}

// ---------- trading ----------
export function tradeRates(s, pid) {
  const rates = {};
  for (const r of RESOURCES) rates[r] = 4;
  for (const v of s.board.vertices) {
    const o = s.vOwner[v.id];
    if (!o || o.p !== pid || !v.port) continue;
    if (v.port === 'any') { for (const r of RESOURCES) rates[r] = Math.min(rates[r], 3); }
    else rates[v.port] = 2;
  }
  return rates;
}
export function bankTrade(s, pid, give, get) {
  const p = s.players[pid];
  const rate = tradeRates(s, pid)[give];
  if (give === get || p.res[give] < rate || s.bank[get] < 1) return false;
  p.res[give] -= rate; s.bank[give] += rate;
  p.res[get]++; s.bank[get]--;
  return true;
}
/** Player a gives `giveA` to b; b gives `giveB` to a. */
export function playerTrade(s, a, b, giveA, giveB) {
  const A = s.players[a], B = s.players[b];
  if (!hasRes(A, giveA) || !hasRes(B, giveB)) return false;
  for (const r of RESOURCES) {
    const x = giveA[r] || 0, y = giveB[r] || 0;
    A.res[r] += y - x;
    B.res[r] += x - y;
  }
  return true;
}

// ---------- development items ----------
export function playableDev(s, pid) {
  if (s.devPlayed) return [];
  return s.players[pid].dev.filter(c => c.type !== 'vp' && c.turn < s.turnNo);
}
export function useDev(s, pid, type) {
  if (s.devPlayed) return false;
  const p = s.players[pid];
  const i = p.dev.findIndex(c => c.type === type && c.type !== 'vp' && c.turn < s.turnNo);
  if (i < 0) return false;
  p.dev.splice(i, 1);
  s.devPlayed = true;
  if (type === 'knight') {
    p.knights++;
    updateLargestArmy(s, pid);
  }
  if (type === 'roadBuilding') s.freeRoads = Math.min(2, p.roadsLeft);
  return true;
}
export function yearOfPlenty(s, pid, list) {
  const got = [];
  for (const r of list) {
    if (s.bank[r] > 0) { s.bank[r]--; s.players[pid].res[r]++; got.push(r); }
  }
  return got;
}
export function monopoly(s, pid, r) {
  const out = [];
  for (const p of s.players) {
    if (p.id === pid || !p.res[r]) continue;
    out.push({ from: p.id, n: p.res[r] });
    s.players[pid].res[r] += p.res[r];
    p.res[r] = 0;
  }
  return out;
}

// ---------- scoring ----------
export function roadLength(s, pid) {
  const E = s.board.edges, V = s.board.vertices;
  const mine = E.filter(e => s.eOwner[e.id] === pid);
  if (!mine.length) return 0;
  let best = 0;
  const used = new Set();
  const dfs = (v, len, prevKind) => {
    if (len > best) best = len;
    const o = s.vOwner[v];
    if (len > 0 && o && o.p !== pid) return; // opponent building breaks the route
    const canSwitch = !!(o && o.p === pid);
    for (const e of V[v].edges) {
      if (s.eOwner[e] !== pid || used.has(e)) continue;
      const k = edgeKind(s, e);
      if (prevKind && k !== prevKind && !canSwitch) continue; // road <-> ship requires own house/city
      used.add(e);
      const ed = E[e];
      dfs(ed.a === v ? ed.b : ed.a, len + 1, k);
      used.delete(e);
    }
  };
  for (const e of mine) { dfs(e.a, 0, null); dfs(e.b, 0, null); }
  return best;
}
export function updateLongestRoad(s) {
  const lens = s.players.map(p => roadLength(s, p.id));
  s.roadLens = lens;
  const max = Math.max(...lens);
  const holder = s.longestRoad;
  if (holder !== null && lens[holder] >= 5 && lens[holder] === max) return;
  if (max < 5) { s.longestRoad = null; return; }
  const top = lens.map((l, i) => (l === max ? i : -1)).filter(i => i >= 0);
  s.longestRoad = top.length === 1 ? top[0] : null;
}
export function updateLargestArmy(s, pid) {
  const p = s.players[pid];
  if (p.knights < 3) return;
  if (s.largestArmy === null || (s.largestArmy !== pid && p.knights > s.players[s.largestArmy].knights)) {
    s.largestArmy = pid;
  }
}
export function publicVP(s, pid) {
  let vp = 0;
  for (const o of s.vOwner) if (o && o.p === pid) vp += o.type === 'city' ? 2 : 1;
  if (s.longestRoad === pid) vp += 2;
  if (s.largestArmy === pid) vp += 2;
  if (s.players[pid].oasisBonus) vp += 2;
  return vp;
}
export function hiddenVP(s, pid) {
  return s.players[pid].dev.filter(c => c.type === 'vp').length;
}
export function totalVP(s, pid) {
  return publicVP(s, pid) + hiddenVP(s, pid);
}
/** Only the player whose turn it is can win. */
export function checkWin(s) {
  if (s.phase === 'setup' || s.phase === 'over') return s.phase === 'over';
  if (totalVP(s, s.current) >= WIN_VP) {
    s.winner = s.current;
    s.phase = 'over';
    return true;
  }
  return false;
}

export function endTurn(s) {
  s.devPlayed = false;
  s.freeRoads = 0;
  s.botTradeTried = false;
  s.botBankTrades = 0;
  s.current = (s.current + 1) % 4;
  s.turnNo++;
  s.phase = 'roll';
}
