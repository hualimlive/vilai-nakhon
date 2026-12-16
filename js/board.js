// Board geometry: classic 19-hex island OR Seafarers Oasis archipelago (Mainland + Sea Strait + Oasis Island).
import { shuffle, randInt } from './rng.js';

export const RESOURCES = ['wood', 'brick', 'sheep', 'wheat', 'ore'];
export const TERRAIN_RES = {
  forest: 'wood', hills: 'brick', pasture: 'sheep', fields: 'wheat', mountains: 'ore', desert: null, oasis: 'any', sea: null,
};
export const MAPS = {
  classic: { name: 'เกาะคลาสสิก', emo: '🏝️', desc: 'เกาะมาตรฐาน 19 ช่อง' },
  oasis: { name: 'ล่องเรือหาโอเอซิส', emo: '⛵', desc: 'ต่อเรือข้ามทะเลไกลไปเกาะโอเอซิส (+2 แต้มบุกเบิก + เลือกของฟรี!)' },
};
/** Number of ways to roll each sum with two dice ("pips"). */
export const PIPS = { 2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 8: 5, 9: 4, 10: 3, 11: 2, 12: 1 };

const DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
const SQ3 = Math.sqrt(3);

export function generateBoard(mapType = 'classic') {
  let specs; // { q, r, terrain, island }
  if (mapType === 'oasis') {
    // Seafarers archipelago: 15-hex Mainland (island 0) + 5-hex Sea Strait + 3-hex Oasis Island (island 1).
    const mainCoords = [
      [-1, -2], [0, -2], [1, -2],
      [-2, -1], [-1, -1], [0, -1],
      [-2, 0], [-1, 0], [0, 0],
      [-3, 1], [-2, 1], [-1, 1],
      [-3, 2], [-2, 2], [-1, 2],
    ];
    const seaCoords = [
      // 3-hex-wide open sea (15 sea hexes): requires 5+ ships to reach Oasis Island!
      [2, -2], [1, -1], [1, 0], [0, 1], [0, 2],
      [3, -2], [2, -1], [2, 0], [1, 1], [1, 2],
      [4, -2], [3, -1], [3, 0], [2, 1], [2, 2],
    ];
    const oasisCoords = [
      [4, -1], [4, 0], [3, 1],
    ];
    // Plenty of wood & sheep on mainland so everyone can build ships!
    const mainTerr = shuffle([
      'forest', 'forest', 'forest',
      'pasture', 'pasture', 'pasture',
      'hills', 'hills', 'hills',
      'fields', 'fields', 'fields',
      'mountains', 'mountains',
      'desert',
    ]);
    const oasisSide = shuffle(['mountains', 'fields', 'hills', 'forest']).slice(0, 2);
    specs = [
      ...mainCoords.map(([q, r], i) => ({ q, r, terrain: mainTerr[i], island: 0 })),
      ...seaCoords.map(([q, r]) => ({ q, r, terrain: 'sea', island: -1 })),
      { q: oasisCoords[0][0], r: oasisCoords[0][1], terrain: oasisSide[0], island: 1 },
      { q: oasisCoords[1][0], r: oasisCoords[1][1], terrain: 'oasis', island: 1 },
      { q: oasisCoords[2][0], r: oasisCoords[2][1], terrain: oasisSide[1], island: 1 },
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
    specs = coords.map(([q, r], i) => ({ q, r, terrain: terrains[i], island: 0 }));
  }

  const rawHexes = specs.map((sp, i) => ({
    id: i, q: sp.q, r: sp.r,
    x: SQ3 * (sp.q + sp.r / 2), y: 1.5 * sp.r,
    terrain: sp.terrain, island: sp.island,
    res: TERRAIN_RES[sp.terrain] || null, num: null, verts: [], edges: [],
  }));
  // Center board around (0, 0) so camera framing stays symmetric for any archipelago shape.
  const xs = rawHexes.map(h => h.x), ys = rawHexes.map(h => h.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const hexes = rawHexes.map(h => ({ ...h, x: h.x - cx, y: h.y - cy }));

  const index = new Map(hexes.map(h => [`${h.q},${h.r}`, h.id]));
  const neighbors = hexes.map(h =>
    DIRS.map(([dq, dr]) => index.get(`${h.q + dq},${h.r + dr}`)).filter(x => x !== undefined));

  // Number tokens: no two red numbers (6/8) adjacent, and no equal numbers adjacent.
  const landCount = hexes.filter(h => h.terrain !== 'desert' && h.terrain !== 'sea').length;
  const baseNums = [2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12];
  const nums = landCount === 17 ? [2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11] : baseNums;
  const isRed = n => n === 6 || n === 8;
  for (let tries = 0; tries < 5000; tries++) {
    const ns = shuffle(nums.slice());
    let k = 0;
    for (const h of hexes) h.num = (h.terrain === 'desert' || h.terrain === 'sea') ? null : ns[k++];
    const oasisHex = hexes.find(h => h.terrain === 'oasis');
    if (oasisHex && ![5, 6, 8, 9].includes(oasisHex.num)) continue;
    const bad = hexes.some(h => h.num && neighbors[h.id].some(n => {
      const m = hexes[n].num;
      return m && (m === h.num || (isRed(m) && isRed(h.num)));
    }));
    if (!bad) break;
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
      if (h.terrain !== 'sea') {
        vertices[vid].isLand = true;
        if (vertices[vid].island < 0) vertices[vid].island = h.island;
      }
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
  for (const e of edges) {
    const hasLand = e.hexes.some(hid => hexes[hid].terrain !== 'sea');
    const hasSea = e.hexes.some(hid => hexes[hid].terrain === 'sea');
    e.canRoad = hasLand;
    e.canSea = hasSea;
  }

  // Harbours on outer coastal land edges (not facing the inner sea strait).
  const coast = edges.filter(e => e.hexes.length === 1 && hexes[e.hexes[0]].terrain !== 'sea').map(e => {
    const va = vertices[e.a], vb = vertices[e.b];
    return { e, ang: Math.atan2((va.y + vb.y) / 2, (va.x + vb.x) / 2) };
  }).sort((p, q) => p.ang - q.ang);
  const portCount = Math.min(9, coast.length);
  const types = shuffle(['any', 'any', 'any', 'any', 'wood', 'brick', 'sheep', 'wheat', 'ore']).slice(0, portCount);
  const offset = randInt(coast.length);
  const ports = [];
  for (let i = 0; i < portCount; i++) {
    const e = coast[(offset + Math.round((i * coast.length) / portCount)) % coast.length].e;
    const h = hexes[e.hexes[0]];
    const va = vertices[e.a], vb = vertices[e.b];
    const mx = (va.x + vb.x) / 2, my = (va.y + vb.y) / 2;
    const dx = mx - h.x, dy = my - h.y, d = Math.hypot(dx, dy);
    ports.push({ type: types[i], edge: e.id, a: e.a, b: e.b, x: mx + (dx / d) * 0.72, y: my + (dy / d) * 0.72 });
    va.port = types[i];
    vb.port = types[i];
  }

  const robber = hexes.find(h => h.terrain === 'desert').id;
  return { mapType, hexes, vertices, edges, ports, robber };
}
