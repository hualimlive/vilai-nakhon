// Canvas renderer. Board drawn with code only (no image files).
import { PIPS } from './board.js';

export const RES_EMO = { wood: '🪵', brick: '🧱', sheep: '🐑', wheat: '🌾', ore: '🪨' };
const EMOJI_FONT = '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
const TERR = {
  forest: { c1: '#5bb350', c2: '#2c6e28', deco: ['🌲', '🌳', '🌲', '🌲'] },
  hills: { c1: '#e8955a', c2: '#a9502a', deco: ['🧱', '🧱', '🧱', '🧱'] },
  pasture: { c1: '#b5e67a', c2: '#6fae3a', deco: ['🐑', '🌼', '🐑', '🐑'] },
  fields: { c1: '#fbe07c', c2: '#d9a521', deco: ['🌾', '🌾', '🌾', '🌾'] },
  mountains: { c1: '#b9c1ca', c2: '#636c78', deco: ['⛰️', '🪨', '⛰️', '🪨'] },
  desert: { c1: '#f6e9c2', c2: '#d6bf80', deco: ['🌵', '🏜️', '🌵', '🌵'] },
  oasis: { c1: '#49e0e8', c2: '#ebd07c', deco: ['🌴', '🌴', '💧', '🌴'] },
};
const DECO_POS = [[-0.5, -0.33], [0.5, -0.33], [-0.5, 0.42], [0.5, 0.42]];

export class Renderer {
  constructor(canvas) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.s = null;
    this.hl = null;       // { type, cands }
    this.sel = null;      // { type, id, color }
    this.glow = [];
    this.glowUntil = 0;
    this.dirty = true;
    this.wasAnim = false;
    this.static = document.createElement('canvas');
    this.staticDirty = true;
    requestAnimationFrame(t => this.loop(t));
  }

  setState(s) { this.s = s; this.layout(); this.staticDirty = true; this.dirty = true; }

  resize() {
    const r = this.cv.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.w = r.width; this.h = r.height;
    this.cv.width = Math.round(r.width * this.dpr);
    this.cv.height = Math.round(r.height * this.dpr);
    this.layout();
    this.staticDirty = true; this.dirty = true;
  }

  layout() {
    if (!this.s || !this.w) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const grow = (x, y, rx, ry) => {
      minX = Math.min(minX, x - rx); maxX = Math.max(maxX, x + rx);
      minY = Math.min(minY, y - ry); maxY = Math.max(maxY, y + ry);
    };
    for (const h of this.s.board.hexes) grow(h.x, h.y, 0.92, 1.05);
    for (const p of this.s.board.ports) grow(p.x, p.y, 0.36, 0.36);
    const top = 34; // room for the banner
    const availH = this.h - top - 6;
    this.size = Math.min(this.w / (maxX - minX), availH / (maxY - minY)) * 0.98;
    this.ox = this.w / 2 - ((minX + maxX) / 2) * this.size;
    this.oy = top + availH / 2 - ((minY + maxY) / 2) * this.size;
  }

  P(x, y) { return [this.ox + x * this.size, this.oy + y * this.size]; }

  setHighlight(type, cands) { this.hl = type ? { type, cands } : null; this.sel = null; this.dirty = true; }
  setSelected(type, id, color) { this.sel = { type, id, color }; this.dirty = true; }
  glowHexes(ids) { this.glow = ids; this.glowUntil = performance.now() + 1800; this.dirty = true; }
  redraw() { this.dirty = true; }

  posOf(type, id) {
    const b = this.s.board;
    if (type === 'road' || type === 'ship') { const e = b.edges[id]; const a = b.vertices[e.a], c = b.vertices[e.b]; return [(a.x + c.x) / 2, (a.y + c.y) / 2]; }
    if (type === 'robber' || type === 'hex') { const h = b.hexes[id]; return [h.x, h.y]; }
    const v = b.vertices[id]; return [v.x, v.y];
  }

  /** Nearest candidate to a tap (CSS px relative to canvas), or null. */
  pick(sx, sy, type, cands) {
    const bx = (sx - this.ox) / this.size, by = (sy - this.oy) / this.size;
    let best = null, bd = Infinity;
    for (const c of cands) {
      const [x, y] = this.posOf(type, c);
      const d = Math.hypot(x - bx, y - by);
      if (d < bd) { bd = d; best = c; }
    }
    return bd <= (type === 'robber' ? 0.95 : 0.65) ? best : null;
  }

  /** Viewport (client) coordinates of a board element. */
  clientOf(type, id) {
    const r = this.cv.getBoundingClientRect();
    const [x, y] = this.posOf(type, id);
    const [sx, sy] = this.P(x, y);
    return { x: r.left + sx, y: r.top + sy };
  }

  loop(t) {
    requestAnimationFrame(tt => this.loop(tt));
    const anim = !!this.hl || !!this.sel || this.glowUntil > performance.now();
    if (!this.dirty && !anim && !this.wasAnim) return;
    this.wasAnim = anim;
    this.dirty = false;
    this.draw(t);
  }

  hexPath(c, h, scale = 1) {
    c.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 180) * (60 * i - 30);
      const [x, y] = this.P(h.x + Math.cos(a) * scale, h.y + Math.sin(a) * scale);
      if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
    }
    c.closePath();
  }

  emoji(c, ch, x, y, px) {
    c.font = `${px}px ${EMOJI_FONT}`;
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(ch, x, y);
  }

  buildStatic() {
    const s = this.s, z = this.size;
    this.static.width = this.cv.width; this.static.height = this.cv.height;
    const c = this.static.getContext('2d');
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // Sea
    const g = c.createRadialGradient(this.w / 2, this.h / 2, 10, this.w / 2, this.h / 2, Math.max(this.w, this.h) * 0.7);
    g.addColorStop(0, '#2d8fc4'); g.addColorStop(1, '#0e4a75');
    c.fillStyle = g; c.fillRect(0, 0, this.w, this.h);
    c.strokeStyle = 'rgba(255,255,255,0.08)'; c.lineWidth = 2;
    for (let y = 20; y < this.h; y += 38) {
      for (let x = (y / 38) % 2 ? 0 : 30; x < this.w; x += 90) {
        c.beginPath(); c.arc(x, y, 14, Math.PI * 1.1, Math.PI * 1.9); c.stroke();
      }
    }

    // Beach
    c.fillStyle = '#ead6a0';
    for (const h of s.board.hexes) { this.hexPath(c, h, 1.16); c.fill(); }

    // Harbours
    for (const p of s.board.ports) {
      const [px, py] = this.P(p.x, p.y);
      c.strokeStyle = '#8b5a2b'; c.lineWidth = z * 0.09; c.lineCap = 'round';
      for (const vid of [p.a, p.b]) {
        const v = s.board.vertices[vid];
        const [vx, vy] = this.P(v.x, v.y);
        c.beginPath(); c.moveTo(px, py); c.lineTo(vx, vy); c.stroke();
      }
      c.beginPath(); c.arc(px, py, z * 0.33, 0, Math.PI * 2);
      c.fillStyle = '#fffaf0'; c.fill();
      c.lineWidth = z * 0.05; c.stroke();
      c.fillStyle = '#3a2a1a'; c.textAlign = 'center'; c.textBaseline = 'middle';
      if (p.type === 'any') {
        c.font = `800 ${z * 0.22}px sans-serif`; c.fillText('3:1', px, py);
      } else {
        this.emoji(c, RES_EMO[p.type], px, py - z * 0.08, z * 0.22);
        c.fillStyle = '#3a2a1a'; c.font = `800 ${z * 0.16}px sans-serif`; c.fillText('2:1', px, py + z * 0.15);
      }
    }

    // Tiles
    for (const h of s.board.hexes) {
      if (h.fog) {
        const [cx, cy] = this.P(h.x, h.y);
        const gr = c.createRadialGradient(cx, cy, z * 0.1, cx, cy, z);
        gr.addColorStop(0, '#eaf7fd'); gr.addColorStop(1, '#98cce3');
        this.hexPath(c, h, 0.96); c.fillStyle = gr; c.fill();
        c.strokeStyle = 'rgba(255,255,255,0.65)'; c.lineWidth = z * 0.04; c.stroke();
        this.emoji(c, '☁️', cx - z * 0.34, cy - z * 0.28, z * 0.36);
        this.emoji(c, '☁️', cx + z * 0.34, cy + z * 0.26, z * 0.34);
        c.fillStyle = '#1b6d96'; c.font = `900 ${z * 0.42}px sans-serif`;
        c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText('?', cx, cy);
        continue;
      }
      if (h.terrain === 'sea') {
        const [cx, cy] = this.P(h.x, h.y);
        c.save();
        this.hexPath(c, h, 0.96);
        c.strokeStyle = 'rgba(170,230,255,0.28)'; c.lineWidth = z * 0.03; c.setLineDash([z * 0.14, z * 0.1]); c.stroke();
        c.restore();
        this.emoji(c, '〰️', cx, cy, z * 0.34);
        continue;
      }
      const t = TERR[h.terrain];
      const [cx, cy] = this.P(h.x, h.y);
      const gr = c.createRadialGradient(cx - z * 0.3, cy - z * 0.4, z * 0.1, cx, cy, z * 1.1);
      gr.addColorStop(0, t.c1); gr.addColorStop(1, t.c2);
      this.hexPath(c, h, 0.97); c.fillStyle = gr; c.fill();
      c.strokeStyle = 'rgba(255,255,255,0.45)'; c.lineWidth = z * 0.035; c.stroke();
      DECO_POS.forEach(([dx, dy], i) => this.emoji(c, t.deco[i], cx + dx * z, cy + dy * z, z * 0.32));
      if (h.num) {
        const ty = cy + z * 0.04;
        c.beginPath(); c.arc(cx, ty, z * 0.34, 0, Math.PI * 2);
        c.fillStyle = '#fdf5df'; c.shadowColor = 'rgba(0,0,0,0.35)'; c.shadowBlur = z * 0.1; c.fill();
        c.shadowBlur = 0; c.strokeStyle = '#c9a96a'; c.lineWidth = z * 0.03; c.stroke();
        const red = h.num === 6 || h.num === 8;
        c.fillStyle = red ? '#c62828' : '#3a2a1a';
        c.font = `800 ${z * (red ? 0.34 : 0.3)}px sans-serif`;
        c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText(String(h.num), cx, ty - z * 0.04);
        const n = PIPS[h.num];
        for (let i = 0; i < n; i++) {
          c.beginPath();
          c.arc(cx + (i - (n - 1) / 2) * z * 0.075, ty + z * 0.19, z * 0.028, 0, Math.PI * 2);
          c.fill();
        }
      }
    }
    this.staticDirty = false;
  }

  drawRoad(c, e, color, alpha = 1) {
    const b = this.s.board, z = this.size;
    const va = b.vertices[e.a], vb = b.vertices[e.b];
    const k = 0.17;
    const [x1, y1] = this.P(va.x + (vb.x - va.x) * k, va.y + (vb.y - va.y) * k);
    const [x2, y2] = this.P(vb.x + (va.x - vb.x) * k, vb.y + (va.y - vb.y) * k);
    c.globalAlpha = alpha; c.lineCap = 'round';
    c.strokeStyle = 'rgba(0,0,0,0.7)'; c.lineWidth = z * 0.2;
    c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke();
    c.strokeStyle = color; c.lineWidth = z * 0.13; c.stroke();
    c.globalAlpha = 1;
  }

  drawShip(c, e, color, alpha = 1) {
    const b = this.s.board, z = this.size;
    const [x1, y1] = this.P(b.vertices[e.a].x, b.vertices[e.a].y);
    const [x2, y2] = this.P(b.vertices[e.b].x, b.vertices[e.b].y);
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    c.save();
    c.globalAlpha = alpha;
    // Hull
    c.fillStyle = color; c.strokeStyle = '#1f2b3a'; c.lineWidth = z * 0.04;
    c.beginPath();
    c.moveTo(mx - z * 0.24, my + z * 0.02); c.lineTo(mx + z * 0.24, my + z * 0.02);
    c.lineTo(mx + z * 0.16, my + z * 0.14); c.lineTo(mx - z * 0.16, my + z * 0.14);
    c.closePath(); c.fill(); c.stroke();
    // Sail
    c.fillStyle = '#fffaf0';
    c.beginPath();
    c.moveTo(mx, my - z * 0.24); c.lineTo(mx + z * 0.19, my + z * 0.01); c.lineTo(mx, my + z * 0.01);
    c.closePath(); c.fill(); c.stroke();
    c.restore();
  }

  drawBuilding(c, v, type, color, alpha = 1) {
    const z = this.size;
    const [x, y] = this.P(v.x, v.y);
    const pts = type === 'city'
      ? [[-0.34, 0.26], [-0.34, -0.1], [-0.17, -0.32], [0, -0.1], [0, -0.02], [0.34, -0.02], [0.34, 0.26]]
      : [[-0.24, 0.2], [-0.24, -0.06], [0, -0.28], [0.24, -0.06], [0.24, 0.2]];
    c.globalAlpha = alpha;
    c.beginPath();
    pts.forEach(([px, py], i) => (i ? c.lineTo(x + px * z, y + py * z) : c.moveTo(x + px * z, y + py * z)));
    c.closePath();
    c.fillStyle = color; c.shadowColor = 'rgba(0,0,0,0.45)'; c.shadowBlur = z * 0.12; c.fill();
    c.shadowBlur = 0; c.strokeStyle = '#1b1b1b'; c.lineWidth = z * 0.05; c.lineJoin = 'round'; c.stroke();
    if (type === 'city') {
      c.fillStyle = 'rgba(0,0,0,0.35)';
      c.fillRect(x + 0.1 * z, y + 0.06 * z, 0.12 * z, 0.12 * z);
    }
    c.globalAlpha = 1;
  }

  drawRobber(c, h) {
    const z = this.size;
    // Darker hex dim + bold red blocked border
    this.hexPath(c, h, 0.96); c.fillStyle = 'rgba(28,0,0,0.46)'; c.fill();
    this.hexPath(c, h, 0.91); c.strokeStyle = '#ff3b30'; c.lineWidth = z * 0.11; c.stroke();
    // Red prohibited stamp over the number token (still lets player read the number underneath)
    if (h.num) {
      const [tx, ty] = this.P(h.x, h.y);
      const r = z * 0.36;
      c.save();
      c.strokeStyle = 'rgba(255,255,255,0.9)'; c.lineWidth = z * 0.12;
      c.beginPath(); c.arc(tx, ty, r, 0, Math.PI * 2); c.stroke();
      c.beginPath(); c.moveTo(tx - r * 0.72, ty - r * 0.72); c.lineTo(tx + r * 0.72, ty + r * 0.72); c.stroke();
      c.strokeStyle = '#e52420'; c.lineWidth = z * 0.075;
      c.beginPath(); c.arc(tx, ty, r, 0, Math.PI * 2); c.stroke();
      c.beginPath(); c.moveTo(tx - r * 0.72, ty - r * 0.72); c.lineTo(tx + r * 0.72, ty + r * 0.72); c.stroke();
      c.restore();
    }
    const [x, y] = this.P(h.x + 0.42, h.y - 0.05);
    c.fillStyle = '#2a2a2a'; c.strokeStyle = '#000'; c.lineWidth = z * 0.03;
    c.beginPath();
    c.moveTo(x - z * 0.17, y + z * 0.3); c.quadraticCurveTo(x - z * 0.15, y - z * 0.02, x, y - z * 0.06);
    c.quadraticCurveTo(x + z * 0.15, y - z * 0.02, x + z * 0.17, y + z * 0.3); c.closePath();
    c.fill(); c.stroke();
    c.beginPath(); c.arc(x, y - z * 0.17, z * 0.12, 0, Math.PI * 2); c.fill(); c.stroke();
    c.fillStyle = 'rgba(255,255,255,0.25)';
    c.beginPath(); c.arc(x - z * 0.04, y - z * 0.21, z * 0.035, 0, Math.PI * 2); c.fill();
  }

  draw(t) {
    const c = this.ctx, s = this.s, z = this.size;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (!s) { c.fillStyle = '#0e4a75'; c.fillRect(0, 0, this.w, this.h); return; }
    const fogSig = s.board.hexes.map(h => (h.fog ? '1' : '0')).join('');
    if (this.fogSig !== fogSig) { this.fogSig = fogSig; this.staticDirty = true; }
    if (this.staticDirty) this.buildStatic();
    c.drawImage(this.static, 0, 0, this.w, this.h);

    const now = performance.now();
    if (this.glowUntil > now) {
      const a = 0.55 + 0.45 * Math.sin(t / 110);
      for (const id of this.glow) {
        this.hexPath(c, s.board.hexes[id], 0.93);
        c.strokeStyle = `rgba(255,236,110,${a})`; c.lineWidth = z * 0.12; c.stroke();
      }
    }

    this.drawRobber(c, s.board.hexes[s.robber]);
    s.eOwner.forEach((p, i) => {
      if (p === null) return;
      if (s.eKind && s.eKind[i] === 'ship') this.drawShip(c, s.board.edges[i], s.players[p].color);
      else this.drawRoad(c, s.board.edges[i], s.players[p].color);
    });
    s.vOwner.forEach((o, i) => { if (o) this.drawBuilding(c, s.board.vertices[i], o.type, s.players[o.p].color); });

    if (this.hl) {
      const pulse = 0.5 + 0.5 * Math.sin(t / 180);
      const { type, cands } = this.hl;
      for (const id of cands) {
        if (this.sel && this.sel.id === id) continue;
        if (type === 'robber') {
          this.hexPath(c, s.board.hexes[id], 0.88);
          c.strokeStyle = `rgba(255,211,77,${0.5 + 0.5 * pulse})`; c.lineWidth = z * 0.08; c.stroke();
        } else if (type === 'road' || type === 'ship') {
          const e = s.board.edges[id];
          const [x, y] = this.P(...this.posOf(type, id));
          if (type === 'ship') this.drawShip(c, e, `rgba(110,230,255,${0.4 + 0.4 * pulse})`, 0.85);
          else this.drawRoad(c, e, `rgba(255,255,255,${0.35 + 0.35 * pulse})`, 0.8);
          c.beginPath(); c.arc(x, y, z * 0.13, 0, Math.PI * 2);
          c.fillStyle = type === 'ship' ? '#5ce1ff' : '#ffd34d'; c.fill();
        } else {
          const [x, y] = this.P(...this.posOf('vertex', id));
          c.beginPath(); c.arc(x, y, z * (0.16 + 0.05 * pulse), 0, Math.PI * 2);
          c.fillStyle = `rgba(255,255,255,${0.45 + 0.3 * pulse})`; c.fill();
          c.strokeStyle = '#ffb300'; c.lineWidth = Math.max(2, z * 0.05); c.stroke();
        }
      }
    }

    if (this.sel) {
      const { type, id, color } = this.sel;
      const a = 0.65 + 0.35 * Math.sin(t / 150);
      if (type === 'road') this.drawRoad(c, s.board.edges[id], color, a);
      else if (type === 'ship') this.drawShip(c, s.board.edges[id], color, a);
      else if (type === 'settlement' || type === 'city') this.drawBuilding(c, s.board.vertices[id], type, color, a);
      else if (type === 'robber') {
        this.hexPath(c, s.board.hexes[id], 0.88);
        c.strokeStyle = '#ff5252'; c.lineWidth = z * 0.12; c.stroke();
        const [x, y] = this.P(s.board.hexes[id].x, s.board.hexes[id].y);
        this.emoji(c, '🦹', x, y - z * 0.55, z * 0.45);
      }
      const [x, y] = this.P(...this.posOf(type, id));
      c.beginPath(); c.arc(x, y, z * (type === 'robber' ? 0.6 : 0.38), 0, Math.PI * 2);
      c.strokeStyle = `rgba(255,255,255,${a})`; c.lineWidth = 3; c.setLineDash([6, 5]); c.stroke(); c.setLineDash([]);
    }
  }
}
