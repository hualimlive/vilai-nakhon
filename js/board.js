// Board geometry: classic 19-hex island OR Seafarers Fog Island (West & East Islands + 13-hex Fog Sea hiding Oases).
import { shuffle, randInt } from './rng.js';

export const RESOURCES = ['wood', 'brick', 'sheep', 'wheat', 'ore'];
export const TERRAIN_RES = {
  forest: 'wood', hills: 'brick', pasture: 'sheep', fields: 'wheat', mountains: 'ore', desert: null, oasis: 'any', sea: null,
};
export const MAPS = {
  classic: { name: 'เกาะคลาสสิก', emo: '🏝️', desc: 'เกาะมาตรฐาน 19 ช่อง' },
  oasis: { name: 'เกาะหมอกโอเอซิส', emo: '☁️', desc: 'ล่องเรือเปิดหมอก ☁️ ค้นหาเกาะโอเอซิส (+2 แต้มบุกเบิก + เลือกของฟรี!)' },
};
/** Number of ways to roll each sum with two dice ("pips"). */
export const PIPS = { 2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 8: 5, 9: 4, 10: 3, 11: 2, 12: 1 };

const DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
const SQ3 = Math.sqrt(3);

export function updateBoardTopology(board) {
  const { hexes, vertices, edges } = board;
  for (const v of vertices) {
    v.isLand = false;
    v.island = -1;
    for (const hid of v.hexes) {
      const h = hexes[hid];
      if (!h.fog && h.terrain !== 'sea') {
        v.isLand = true;
        if (v.island < 0 || h.island === 0) v.island = h.island;
      }
    }
  }
  for (const e of edges) {
    const hasRevealedLand = e.hexes.some(hid => !hexes[hid].fog && hexes[hid].terrain !== 'sea');
    const hasSeaOrFog = e.hexes.some(hid => hexes[hid].fog || hexes[hid].terrain === 'sea');
    e.canRoad = hasRevealedLand;
    e.canSea = hasSeaOrFog;
  }
}

export function generateBoard(mapType = 'classic') {
  let specs; // { q, r, terrain, island, fog }
  if (mapType === 'oasis') {
    // Authentic Catan Seafarers — The Fog Island (29-hex symmetric hexagonal frame):
    // West Starting Island (8 hexes) + East Starting Island (8 hexes) + Center Fog Sea (13 hidden hexes).
    const westCoords = [
      [-1, -2], [-2, -1], [-1, -1], [-3, 0], [-2, 0], [-3, 1], [-2, 1], [-3, 2],
    ];
    const eastCoords = [
      [3, -2], [2, -1], [3, -1], [2, 0], [3, 0], [1, 1], [2, 1], [1, 2],
    ];
    const fogCoords = [
      [0, -2], [1, -2], [2, -2],
      [0, -1], [1, -1],
      [-1, 0], [0, 0], [1, 0],
      [-1, 1], [0, 1],
      [-2, 2], [-1, 2], [0, 2],
    ];
    const startTerr = shuffle([
      'forest', 'forest', 'forest',
      'pasture', 'pasture', 'pasture',
      'hills', 'hills', 'hills',
      'fields', 'fields', 'fields',
      'mountains', 'mountains', 'mountains',
      'desert',
    ]);
    // Hidden inside the 13 fog tiles: 2 Oases + 5 rich resource islands + 6 open sea tiles!
    const fogTerr = shuffle([
      'oasis', 'oasis',
      'mountains', 'fields', 'hills', 'forest', 'pasture',
      'sea', 'sea', 'sea', 'sea', 'sea', 'sea',
    ]);
    specs = [
      ...westCoords.map(([q, r], i) => ({ q, r, terrain: startTerr[i], island: 0, fog: false })),
      ...eastCoords.map(([q, r], i) => ({ q, r, terrain: startTerr[i + 8], island: 0, fog: false })),
      ...fogCoords.map(([q, r], i) => ({ q, r, terrain: fogTerr[i], island: fogTerr[i] === 'sea' ? -1 : 1, fog: true })),
    ];
  } else {
    const coords = [];
    for (let q = -2; q <= 2; q++) {
      for (let r = -2; r <= 2; r++) {
        if (Math.abs(-q - r) <= 2) coords.push([q, r]);
      }
    }
    const terrains = shuffle([
      ...Array(4).fill('forest'), ...Array(3).fill('hills'), ...Array(4).fill('pasture'),
      ...Array(4).fill('fields'), ...Array(3).fill('mountains'), 'desert',
    ]);
    specs = coords.map(([q, r], i) => ({ q, r, terrain: terrains[i], island: 0, fog: false }));
  }

  const rawHexes = specs.map((sp, i) => ({
    id: i, q: sp.q, r: sp.r,
    x: SQ3 * (sp.q + sp.r / 2), y: 1.5 * sp.r,
    terrain: sp.terrain, island: sp.island, fog: !!sp.fog,
    res: TERRAIN_RES[sp.terrain] || null, num: null, verts: [], edges: [],
  }));
  const xs = rawHexes.map(h => h.x), ys = rawHexes.map(h => h.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const hexes = rawHexes.map(h => ({ ...h, x: h.x - cx, y: h.y - cy }));

  const index = new Map(hexes.map(h => [`${h.q},${h.r}`, h.id]));
  const neighbors = hexes.map(h =>
    DIRS.map(([dq, dr]) => index.get(`${h.q + dq},${h.r + dr}`)).filter(x => x !== undefined));

  // Assign number tokens: visible land hexes get balanced numbers; hidden fog land hexes get pre-rolled numbers revealed on discovery.
  const isRed = n => n === 6 || n === 8;
  const visLand = hexes.filter(h => !h.fog && h.terrain !== 'desert' && h.terrain !== 'sea');
  const baseNums = visLand.length === 15
    ? [3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 11, 11]
    : [2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12];
  for (let tries = 0; tries < 5000; tries++) {
    const ns = shuffle(baseNums.slice());
    let k = 0;
    for (const h of visLand) h.num = ns[k++];
    const bad = visLand.some(h => neighbors[h.id].some(n => {
      const m = hexes[n].num;
      return m && (m === h.num || (isRed(m) && isRed(h.num)));
    }));
    if (!bad) break;
  }
  // Hidden fog land/oasis numbers (revealed only when fog is cleared)
  const oasisNums = shuffle([5, 6, 8, 9]);
  const fogLandNums = shuffle([3, 4, 5, 9, 10, 11]);
  let oi = 0, fi = 0;
  for (const h of hexes) {
    if (!h.fog || h.terrain === 'sea' || h.terrain === 'desert') continue;
    h.num = h.terrain === 'oasis' ? oasisNums[oi++ % oasisNums.length] : fogLandNums[fi++ % fogLandNums.length];
  }

  // Vertices and edges, de-duplicated by position.
  const vmap = new Map(), emap = new Map();
  const vertices = [], edges = [];
  for (const h of hexes) {
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 180) * (60 * i - 30);
      const x = h.x + Math.cos(a), y = h.y + Math.sin(a);
      const key = `${Math.round(x * 100)},${Math.round(y * 100)}`;
      let vid = vmap.get(key);
      if (vid === undefined) {
        vid = vertices.length;
        vmap.set(key, vid);
        vertices.push({ id: vid, x, y, hexes: [], edges: [], adj: [], port: null, island: -1, isLand: false });
      }
      vertices[vid].hexes.push(h.id);
      h.verts.push(vid);
    }
    for (let i = 0; i < 6; i++) {
      const a = h.verts[i], b = h.verts[(i + 1) % 6];
      const lo = Math.min(a, b), hi = Math.max(a, b);
      const key = `${lo}-${hi}`;
      let eid = emap.get(key);
      if (eid === undefined) {
        eid = edges.length;
        emap.set(key, eid);
        edges.push({ id: eid, a: lo, b: hi, hexes: [], canRoad: false, canSea: false });
        vertices[a].edges.push(eid); vertices[b].edges.push(eid);
        vertices[a].adj.push(b); vertices[b].adj.push(a);
      }
      edges[eid].hexes.push(h.id);
      h.edges.push(eid);
    }
  }
  const board = { mapType, hexes, vertices, edges, ports: [], robber: 0 };
  updateBoardTopology(board);

  // Harbours on outer coastal land edges (not facing the fog sea).
  const coast = edges.filter(e => e.hexes.length === 1 && !hexes[e.hexes[0]].fog && hexes[e.hexes[0]].terrain !== 'sea').map(e => {
    const va = vertices[e.a], vb = vertices[e.b];
    return { e, ang: Math.atan2((va.y + vb.y) / 2, (va.x + vb.x) / 2) };
  }).sort((p, q) => p.ang - q.ang);
  const portCount = Math.min(9, coast.length);
  const types = shuffle(['any', 'any', 'any', 'any', 'wood', 'brick', 'sheep', 'wheat', 'ore']).slice(0, portCount);
  const offset = randInt(coast.length);
  for (let i = 0; i < portCount; i++) {
    const e = coast[(offset + Math.round((i * coast.length) / portCount)) % coast.length].e;
    const h = hexes[e.hexes[0]];
    const va = vertices[e.a], vb = vertices[e.b];
    const mx = (va.x + vb.x) / 2, my = (va.y + vb.y) / 2;
    const dx = mx - h.x, dy = my - h.y, d = Math.hypot(dx, dy);
    board.ports.push({ type: types[i], edge: e.id, a: e.a, b: e.b, x: mx + (dx / d) * 0.72, y: my + (dy / d) * 0.72 });
    va.port = types[i];
    vb.port = types[i];
  }

  board.robber = hexes.find(h => !h.fog && h.terrain === 'desert').id;
  return board;
}
