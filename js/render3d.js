// 3D cartoon renderer (three.js). Same interface as the 2D Renderer in render.js:
// setState, resize, pick, clientOf, setHighlight, setSelected, glowHexes, redraw.
// Board coords (x, y) map to world (x, 0, y). Hex size 1, pointy-top.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PIPS } from './board.js';

export const RES_EMO = { wood: '🪵', brick: '🧱', sheep: '🐑', wheat: '🌾', ore: '🪨' };
const EMOJI_FONT = '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
const MODEL_DIR = new URL('../assets/toy/', import.meta.url).href;
const TOP = 0.3;          // tile top height
const SQ3 = Math.sqrt(3);

const TERR = {
  forest: 0x5cc25a, hills: 0xf09a62, pasture: 0xa8e46e, fields: 0xffd65c, mountains: 0xb8c3d1, desert: 0xf7e2a8, oasis: 0xf5da8b,
};
// Target heights (world units) for loaded models.
const MODEL_H = { house: 0.46, city: 1.0, robber: 0.66, sheep: 0.33, pine: 0.56, tree: 0.5, rock: 0.62, cactus: 0.42, harbor: 0.55 };
const VINYL = new Set(['house', 'city', 'harbor']);

/** Pick a quality tier. Old iPads and small GPUs get 'low'. ?q=low|high overrides. */
function qualityTier() {
  const q = new URLSearchParams(location.search).get('q');
  if (q === 'low' || q === 'high') return q;
  const iPad = /iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  return iPad ? 'low' : 'high';
}

export function webglAvailable() {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch { return false; }
}

// Small seeded random so decoration is stable for a board.
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 100000) / 100000; };
}

const easeOutBack = t => { const c1 = 1.9, c3 = c1 + 1; return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2; };

function hexShape(r) {
  const s = new THREE.Shape();
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 30);
    const x = Math.cos(a) * r, y = Math.sin(a) * r;
    if (i === 0) s.moveTo(x, y); else s.lineTo(x, y);
  }
  s.closePath();
  return s;
}

/** Hex prism (rounded edges) lying on y=0, top at y=h. Shape coords (x, y) -> world (x, z). */
function hexPrism(r, h, bevel) {
  const g = new THREE.ExtrudeGeometry(hexShape(r - bevel), {
    depth: Math.max(0.001, h - 2 * bevel), bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 1,
  });
  g.rotateX(Math.PI / 2);            // extrude along -y ... flip so it goes up
  g.translate(0, h - bevel, 0);
  g.computeVertexNormals();
  return g;
}

/** Flat hex ring (outline) for highlights. */
function hexRing(rOut, rIn) {
  const s = hexShape(rOut);
  s.holes.push(hexShape(rIn));
  const g = new THREE.ShapeGeometry(s);
  g.rotateX(Math.PI / 2);
  return g;
}

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

function fogQuestionTexture() {
  return canvasTex(128, 128, (c, w, h) => {
    c.fillStyle = 'rgba(255,255,255,0.92)';
    c.beginPath(); c.arc(w / 2, h / 2, w * 0.42, 0, Math.PI * 2); c.fill();
    c.strokeStyle = '#6db8d9'; c.lineWidth = 8; c.stroke();
    c.fillStyle = '#1b6d96';
    c.font = '900 70px system-ui, sans-serif';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText('?', w / 2, h / 2 + 4);
  });
}

function blockedTokenTexture() {
  return canvasTex(256, 256, (c, w, h) => {
    const cx = w / 2, cy = h / 2, r = w * 0.41;
    // Slight dark veil so the number remains readable but clearly disabled
    c.fillStyle = 'rgba(20, 0, 0, 0.28)';
    c.beginPath(); c.arc(cx, cy, r + 10, 0, Math.PI * 2); c.fill();
    // White outer halo for high contrast on any terrain
    c.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    c.lineWidth = 34;
    c.beginPath(); c.arc(cx, cy, r, 0, Math.PI * 2); c.stroke();
    c.beginPath(); c.moveTo(cx - r * 0.72, cy - r * 0.72); c.lineTo(cx + r * 0.72, cy + r * 0.72); c.stroke();
    // Bold red prohibited circle + slash
    c.strokeStyle = '#e52420';
    c.lineWidth = 22;
    c.beginPath(); c.arc(cx, cy, r, 0, Math.PI * 2); c.stroke();
    c.beginPath(); c.moveTo(cx - r * 0.72, cy - r * 0.72); c.lineTo(cx + r * 0.72, cy + r * 0.72); c.stroke();
  });
}

function tokenTexture(n) {
  return canvasTex(256, 256, (c, w, h) => {
    c.fillStyle = '#fff6df'; c.beginPath(); c.arc(w / 2, h / 2, w / 2, 0, Math.PI * 2); c.fill();
    c.strokeStyle = '#d8b878'; c.lineWidth = 10; c.beginPath(); c.arc(w / 2, h / 2, w / 2 - 8, 0, Math.PI * 2); c.stroke();
    const red = n === 6 || n === 8;
    c.fillStyle = red ? '#d62828' : '#3a2a1a';
    c.font = `900 ${red ? 132 : 120}px "Noto Sans Thai", system-ui, sans-serif`;
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(String(n), w / 2, h / 2 - 16);
    const p = PIPS[n];
    for (let i = 0; i < p; i++) { c.beginPath(); c.arc(w / 2 + (i - (p - 1) / 2) * 24, h / 2 + 70, 9, 0, Math.PI * 2); c.fill(); }
  });
}

const guideTex = {};
/** Little sign over a free spot: "🏠" if she can build now, "🛤️×n" if n more roads are needed. */
function guideTexture(n) {
  if (guideTex[n]) return guideTex[n];
  return (guideTex[n] = canvasTex(160, 100, (c, w, h) => {
    c.fillStyle = n === 0 ? '#2fa043' : '#fff6df'; c.strokeStyle = '#3a2a1a'; c.lineWidth = 6;
    c.beginPath(); c.roundRect(4, 4, w - 8, h - 8, 26); c.fill(); c.stroke();
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.font = `56px ${EMOJI_FONT}`;
    if (n === 0) c.fillText('🏠', w / 2, h / 2 + 3);
    else { c.fillText('🛤️', w / 2 - 22, h / 2 + 3); c.fillStyle = '#3a2a1a'; c.font = 'bold 50px sans-serif'; c.fillText(`${n}`, w / 2 + 42, h / 2 + 4); }
  }));
}

function portTexture(type) {
  return canvasTex(256, 256, (c, w, h) => {
    c.fillStyle = '#ffffff'; c.beginPath(); c.arc(w / 2, h / 2, w / 2 - 6, 0, Math.PI * 2); c.fill();
    c.strokeStyle = '#8b5a2b'; c.lineWidth = 14; c.stroke();
    c.fillStyle = '#3a2a1a'; c.textAlign = 'center'; c.textBaseline = 'middle';
    if (type === 'any') { c.font = '900 92px system-ui, sans-serif'; c.fillText('3:1', w / 2, h / 2 + 4); }
    else {
      c.font = `96px ${EMOJI_FONT}`; c.fillText(RES_EMO[type], w / 2, h / 2 - 30);
      c.font = '900 64px system-ui, sans-serif'; c.fillText('2:1', w / 2, h / 2 + 66);
    }
  });
}

function vinylMat(color, tier, opts = {}) {
  if (tier === 'low') return new THREE.MeshStandardMaterial({ color, roughness: 0.38, metalness: 0, ...opts });
  return new THREE.MeshPhysicalMaterial({ color, roughness: 0.34, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.15, ...opts });
}

// ---------- procedural props ----------
function wheatGeometry(n = 7, seed = 7) {
  const parts = [];
  const r = rng(seed);
  for (let i = 0; i < n; i++) {
    const a = r() * Math.PI * 2, d = r() * 0.07;
    const hgt = 0.17 + r() * 0.07;
    const stalk = new THREE.CylinderGeometry(0.008, 0.01, hgt, 4).translate(Math.cos(a) * d, hgt / 2, Math.sin(a) * d);
    const head = new THREE.CapsuleGeometry(0.022, 0.06, 2, 6).translate(Math.cos(a) * d, hgt + 0.03, Math.sin(a) * d);
    parts.push(stalk, head);
  }
  return mergeGeometries(parts.map(g => g.toNonIndexed()));
}

/** A whole wheat field for one tile: bundles on a jittered grid, leaving the number token clear.
 *  Bundles near the camera side are shorter so they never hide the token. */
/** Jittered grid of spots on one tile top, outside the number token and inside the hex edge.
 *  `front` marks spots between the token and the camera: things there must stay short. */
function scatter(r, step, rMin = 0.4, edge = 0.74) {
  const out = [];
  for (let row = -7; row <= 7; row++) for (let col = -7; col <= 7; col++) {
    const x = (col + (row & 1) * 0.5) * step + (r() - 0.5) * step * 0.5;
    const z = row * step * 0.866 + (r() - 0.5) * step * 0.5;
    const d = Math.hypot(x, z);
    const t = ((Math.atan2(z, x) % (Math.PI / 3)) + Math.PI / 3) % (Math.PI / 3);  // flat sides face multiples of 60deg
    if (d < rMin || d > edge / Math.cos(Math.PI / 6 - Math.abs(t - Math.PI / 6))) continue;
    out.push({ x, z, d, front: z > 0 && d < 0.66 });
  }
  return out;
}

function wheatFieldGeometry(r, low) {
  const bundle = wheatGeometry(5, 11), parts = [];
  for (const p of scatter(r, low ? 0.2 : 0.155, 0.4, 0.62)) {
    const sc = (p.front ? 1.0 : 1.2) + r() * 0.25;
    parts.push(bundle.clone().scale(sc, sc * (0.9 + r() * 0.25), sc).rotateY(r() * 6.28).translate(p.x, 0, p.z));
  }
  return mergeGeometries(parts);
}

/** Grass tufts + little flowers for pastures, vertex-coloured, one mesh per tile. */
function meadowGeometry(r, low) {
  const parts = [], col = new THREE.Color();
  const FLOW = [0xffffff, 0xffe066, 0xff8fb1, 0xb18cff];
  const paint = (g, c) => {
    col.set(c); const n = g.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col.toArray(a, i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
  };
  for (const p of scatter(r, low ? 0.17 : 0.13, 0.36, 0.8)) {
    if (r() < 0.22) {  // flower: stem-less blob on a tiny leaf
      const f = new THREE.SphereGeometry(0.03, 7, 5).scale(1, 0.7, 1).translate(p.x, 0.035, p.z);
      parts.push(paint(f.toNonIndexed(), FLOW[(r() * FLOW.length) | 0]));
    } else {
      for (let k = 0; k < 3; k++) {
        const h = 0.05 + r() * 0.05;
        const blade = new THREE.ConeGeometry(0.018, h, 4).translate(0, h / 2, 0)
          .rotateZ((r() - 0.5) * 0.6).rotateY(r() * 6.28)
          .translate(p.x + (r() - 0.5) * 0.05, 0, p.z + (r() - 0.5) * 0.05);
        parts.push(paint(blade.toNonIndexed(), r() < 0.5 ? 0x6cc24a : 0x89d65a));
      }
    }
  }
  return mergeGeometries(parts);
}

/** Pebbles / small stones for hills, mountains, desert (one merged mesh). */
function pebbleGeometry(r, pts, size, squash = 0.6) {
  return mergeGeometries(pts.map(p => {
    const s = size * (0.6 + r() * 0.8);
    return new THREE.IcosahedronGeometry(s, 0).scale(1 + r() * 0.4, squash, 1 + r() * 0.3).rotateY(r() * 6.28).translate(p.x, s * squash * 0.5, p.z);
  }));
}

/** Vinyl material whose vertices sway with the wind (amount grows with height). */
function windyMat(color, tier, uTime) {
  const m = vinylMat(color, tier);
  m.onBeforeCompile = sh => {
    sh.uniforms.uTime = uTime;
    sh.vertexShader = 'uniform float uTime;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      vec4 wpW = modelMatrix * vec4(position, 1.0);
      float sw = sin(uTime * 1.7 + wpW.x * 2.3 + wpW.z * 1.7) * 0.5 + sin(uTime * 2.9 + wpW.x * 5.0) * 0.25;
      transformed.x += sw * 0.09 * position.y;
      transformed.z += sw * 0.05 * position.y;`);
  };
  return m;
}

function brickGeometry() {
  const parts = [];
  const b = () => new RoundedBoxGeometry(0.1, 0.05, 0.05, 2, 0.012);
  for (let row = 0; row < 3; row++) {
    for (let i = 0; i < 3 - row; i++) {
      parts.push(b().translate((i - (2 - row) / 2) * 0.105, 0.025 + row * 0.052, 0));
      parts.push(b().translate((i - (2 - row) / 2) * 0.105, 0.025 + row * 0.052, 0.055));
    }
  }
  return mergeGeometries(parts.map(g => g.toNonIndexed()));
}

// Fallback models if a GLB cannot load (kept cute and simple).
function fallbackModel(name) {
  const g = new THREE.Group();
  const m = c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.5 });
  if (name === 'house' || name === 'city') {
    const w = name === 'city' ? 0.5 : 0.32;
    const body = new THREE.Mesh(new RoundedBoxGeometry(w, w * 0.7, w * 0.8, 3, 0.03), m(0xf3d7a8)); body.position.y = w * 0.35;
    const roof = new THREE.Mesh(new THREE.ConeGeometry(w * 0.75, w * 0.6, 4), m(0xf07b2f)); roof.position.y = w * 0.95; roof.rotation.y = Math.PI / 4;
    g.add(body, roof);
  } else if (name === 'robber') {
    const b = new THREE.Mesh(new THREE.CapsuleGeometry(0.12, 0.2, 4, 10), m(0x6b6b78)); b.position.y = 0.24;
    const h = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 12), m(0x8a8a96)); h.position.y = 0.5;
    g.add(b, h);
  } else if (name === 'sheep') {
    const b = new THREE.Mesh(new THREE.SphereGeometry(0.12, 14, 10), m(0xffffff)); b.position.y = 0.14; b.scale.set(1.2, 0.9, 0.9);
    const h = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 8), m(0x333333)); h.position.set(0.14, 0.16, 0);
    g.add(b, h);
  } else if (name === 'pine') {
    for (let i = 0; i < 3; i++) { const c = new THREE.Mesh(new THREE.ConeGeometry(0.2 - i * 0.04, 0.22, 10), m(0x2f9e44)); c.position.y = 0.18 + i * 0.12; g.add(c); }
  } else if (name === 'tree') {
    const c = new THREE.Mesh(new THREE.SphereGeometry(0.18, 14, 10), m(0x51cf66)); c.position.y = 0.32; g.add(c);
  } else if (name === 'rock') {
    const c = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.55, 6), m(0x9aa5b1)); c.position.y = 0.27; g.add(c);
  } else if (name === 'cactus') {
    const c = new THREE.Mesh(new THREE.CapsuleGeometry(0.08, 0.22, 4, 10), m(0x37b24d)); c.position.y = 0.2; g.add(c);
  } else {
    const c = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.28, 0.1, 16), m(0x8b5a2b)); c.position.y = 0.05; g.add(c);
  }
  g.traverse(o => { if (o.isMesh) o.castShadow = true; });
  return g;
}

export class Renderer3D {
  constructor(canvas) {
    this.cv = canvas;
    this.tier = qualityTier();
    const low = this.tier === 'low';
    this.r = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.r.outputColorSpace = THREE.SRGBColorSpace;
    this.r.toneMapping = THREE.NeutralToneMapping;
    this.r.toneMappingExposure = 1.0;
    this.r.shadowMap.enabled = true;
    this.r.shadowMap.type = low ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x2b9ec4);
    const pm = new THREE.PMREMGenerator(this.r);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.55;
    pm.dispose();

    this.sun = new THREE.DirectionalLight(0xfff0d8, 2.4);
    this.sun.position.set(-4, 10, 5);
    this.sun.castShadow = true;
    const sm = low ? 1024 : 2048;
    this.sun.shadow.mapSize.set(sm, sm);
    Object.assign(this.sun.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7, near: 1, far: 30 });
    this.sun.shadow.bias = -0.0008; this.sun.shadow.normalBias = 0.02;
    this.sun.shadow.radius = 4;
    this.scene.add(this.sun, new THREE.HemisphereLight(0xe8f6ff, 0xffe0b8, 1.1));

    this.camera = new THREE.PerspectiveCamera(30, 1, 0.5, 100);

    this.root = new THREE.Group(); this.scene.add(this.root);       // static board
    this.pieces = new THREE.Group(); this.scene.add(this.pieces);   // roads, buildings, robber
    this.fx = new THREE.Group(); this.scene.add(this.fx);           // highlights, glows, sparkles

    this.s = null; this.board = null;
    this.hl = null; this.sel = null; this.glow = []; this.glowUntil = 0;
    this.objs = new Map();       // key -> Object3D for pieces
    this.anims = [];             // { obj, t0, dur, kind, ... }
    this.sway = [];              // decorative objects that idle-animate
    this.models = {};
    this.mats = {};
    this.clock = new THREE.Clock();
    this.lastFrame = 0;
    this.view = { zoom: 1, px: 0, pz: 0 };  // player zoom / pan on top of the fitted camera
    this.viewAnim = null; this.lastInteract = 0;
    this.ready = this.loadModels();
    this.buildWater();
    this.r.setAnimationLoop(t => this.loop(t));
  }

  // ---------- assets ----------
  async loadModels() {
    const loader = new GLTFLoader();
    const names = Object.keys(MODEL_H);
    await Promise.all(names.map(async n => {
      let obj;
      try { obj = (await loader.loadAsync(`${MODEL_DIR}${n}.glb`)).scene; }
      catch (e) { console.warn('model fallback', n, e); this.models[n] = fallbackModel(n); return; }  // fallbacks are already world-sized
      obj.traverse(o => {
        if (!o.isMesh) return;
        o.castShadow = true; o.receiveShadow = true;
        if (o.material && o.material.map) {
          const map = o.material.map;
          o.material = VINYL.has(n) ? vinylMat(0xffffff, this.tier, { map }) : new THREE.MeshStandardMaterial({ map, roughness: 0.6, metalness: 0 });
        }
      });
      // normalise: feet on y=0, centred, height MODEL_H
      const box = new THREE.Box3().setFromObject(obj), size = box.getSize(new THREE.Vector3());
      obj.scale.setScalar(MODEL_H[n] / size.y);
      const b2 = new THREE.Box3().setFromObject(obj), c = b2.getCenter(new THREE.Vector3());
      obj.position.sub(new THREE.Vector3(c.x, b2.min.y, c.z));
      const holder = new THREE.Group(); holder.add(obj);
      this.models[n] = holder;
    }));
    // Models arrived: rebuild what uses them.
    if (this.board) { this.buildBoard(); this.syncPieces(true); }
  }

  model(n) { return this.models[n] ? this.models[n].clone() : fallbackModel(n); }

  /** Many copies of a model as InstancedMeshes (one draw call per sub-mesh). items: [{x, z, s, ry}] in tile space. */
  instanced(n, items, shadow = true) {
    const g = new THREE.Group(), src = this.models[n] || fallbackModel(n);
    if (!items.length) return g;
    src.updateMatrixWorld(true);
    const inv = src.matrixWorld.clone().invert(), m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    src.traverse(o => {
      if (!o.isMesh) return;
      const rel = inv.clone().multiply(o.matrixWorld);
      const im = new THREE.InstancedMesh(o.geometry, o.material, items.length);
      items.forEach((it, i) => {
        m.compose(new THREE.Vector3(it.x, TOP, it.z), q.setFromAxisAngle(up, it.ry), new THREE.Vector3(it.s, it.s, it.s));
        im.setMatrixAt(i, m.clone().multiply(rel));
      });
      im.castShadow = shadow && this.tier !== 'low'; im.receiveShadow = true;
      im.computeBoundingSphere();
      g.add(im);
    });
    return g;
  }

  // ---------- static scene ----------
  buildWater() {
    const uni = { uTime: { value: 0 } };
    this.waterUni = uni;
    const mat = new THREE.ShaderMaterial({
      uniforms: uni,
      vertexShader: `varying vec2 vP; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vP = w.xz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: `
        uniform float uTime; varying vec2 vP;
        float h(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
        float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
          return mix(mix(h(i),h(i+vec2(1,0)),f.x), mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x), f.y); }
        void main(){
          float d = length(vP * vec2(1.0, 1.12));
          vec3 shallow = vec3(0.38, 0.86, 0.90), deep = vec3(0.13, 0.55, 0.80);
          vec3 col = mix(shallow, deep, smoothstep(4.6, 9.0, d));
          float w = n(vP*1.6 + vec2(uTime*0.25, uTime*0.17)) + n(vP*2.3 - vec2(uTime*0.2, -uTime*0.13));
          float sparkle = smoothstep(1.55, 1.75, w);
          col += sparkle * 0.22;
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    const water = new THREE.Mesh(new THREE.PlaneGeometry(80, 80).rotateX(-Math.PI / 2), mat);
    water.position.y = 0.02;
    this.scene.add(water);
  }

  buildBoard() {
    const b = this.board;
    this.root.clear(); this.sway = [];
    const tier = this.tier;
    const r = rng(b.hexes.reduce((s, h) => s * 31 + h.terrain.length * 7 + (h.num || 0), 17));

    // Beach (merged hex slabs) + foam ring
    const sand = mergeGeometries(b.hexes.map(h => hexPrism(1.14, 0.16, 0.05).translate(h.x, 0, h.y)));
    const beach = new THREE.Mesh(sand, new THREE.MeshStandardMaterial({ color: 0xf6e3b4, roughness: 0.9 }));
    beach.receiveShadow = true; this.root.add(beach);
    const foamG = mergeGeometries(b.hexes.map(h => new THREE.ShapeGeometry(hexShape(1.28)).rotateX(-Math.PI / 2).translate(h.x, 0.035, h.y)));
    this.foam = new THREE.Mesh(foamG, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45, depthWrite: false }));
    this.root.add(this.foam);

    // Tiles
    this.tiles = [];
    this.fogShown = [];
    this._tileRes = {
      tileGeo: hexPrism(0.97, TOP, 0.07),
      tokenGeo: new THREE.CylinderGeometry(0.35, 0.37, 0.06, 40),
      tokenSide: new THREE.MeshStandardMaterial({ color: 0xe9d5a6, roughness: 0.5 }),
      brickGeo: brickGeometry(),
      wheatMat: windyMat(0xf2b72c, tier, this.windUni = this.windUni || { value: 0 }),
      brickMat: vinylMat(0xd8643a, tier),
      moundMat: vinylMat(0xc9744a, tier),
      cloudMat: new THREE.MeshStandardMaterial({ color: 0xf4fbff, roughness: 0.9, transparent: true, opacity: 0.93 }),
      fogTex: fogQuestionTexture(),
    };
    this.meadowMat = windyMat(0xffffff, tier, this.windUni); this.meadowMat.vertexColors = true;
    this.stoneMat = new THREE.MeshStandardMaterial({ color: 0x9aa3b0, roughness: 0.8, flatShading: true });
    this.sandStoneMat = new THREE.MeshStandardMaterial({ color: 0xcfa86a, roughness: 0.8, flatShading: true });
    this.duneMat = new THREE.MeshStandardMaterial({ color: 0xf1d79a, roughness: 0.95 });
    for (const h of b.hexes) {
      const tg = this.makeTileGroup(h);
      this.tiles[h.id] = tg;
      this.fogShown[h.id] = !!h.fog;
      this.root.add(tg);
    }

    // Harbours
    for (const p of b.ports) {
      const g = new THREE.Group(); g.position.set(p.x, 0, p.y);
      const m = this.model('harbor');
      m.rotation.y = Math.atan2(p.x, p.y) + Math.PI;  // face the island
      g.add(m);
      const plank = new THREE.MeshStandardMaterial({ color: 0x9a6a3a, roughness: 0.7 });
      for (const vid of [p.a, p.b]) {
        const v = b.vertices[vid];
        const dx = v.x - p.x, dz = v.y - p.y, len = Math.hypot(dx, dz);
        const pl = new THREE.Mesh(new RoundedBoxGeometry(0.1, 0.05, len * 0.8, 2, 0.02), plank);
        pl.position.set(dx * 0.5, 0.16, dz * 0.5); pl.rotation.y = Math.atan2(dx, dz); pl.castShadow = true;
        g.add(pl);
      }
      const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: portTexture(p.type), depthTest: false }));
      label.scale.setScalar(0.5); label.position.set(0, 0.85, 0); label.renderOrder = 5;
      g.add(label);
      this.root.add(g);
    }
    this.fitCamera();
  }

  makeTileGroup(h) {
    const tier = this.tier;
    const { tileGeo, tokenGeo, tokenSide, brickGeo, wheatMat, brickMat, moundMat, cloudMat, fogTex } = this._tileRes;
    const r = rng(h.id * 97 + h.terrain.length * 13 + (h.num || 0) * 7 + 17);
    const tg = new THREE.Group(); tg.position.set(h.x, 0, h.y);
    tg.userData.hex = h.id;
    if (h.fog) {
      const mist = new THREE.Mesh(new THREE.ShapeGeometry(hexShape(0.94)).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: 0xbde6f7, transparent: true, opacity: 0.52, depthWrite: false }));
      mist.position.y = 0.05; mist.renderOrder = 1; tg.add(mist);
      const rim = new THREE.Mesh(hexRing(0.95, 0.89),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false }));
      rim.position.y = 0.06; rim.renderOrder = 2; tg.add(rim);
      const clouds = new THREE.Group();
      for (const [cx, cz, rad] of [[-0.28, -0.18, 0.24], [0.26, -0.22, 0.22], [-0.22, 0.24, 0.2], [0.28, 0.2, 0.21], [0, -0.32, 0.2]]) {
        const puff = new THREE.Mesh(new THREE.SphereGeometry(rad, 12, 8), cloudMat);
        puff.scale.set(1.25, 0.58, 1.15); puff.position.set(cx, 0.24 + r() * 0.06, cz);
        clouds.add(puff);
      }
      clouds.userData.bob = r() * 6;
      tg.add(clouds); this.sway.push(clouds);
      const qDisc = new THREE.Mesh(new THREE.CircleGeometry(0.28, 28).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ map: fogTex, transparent: true, depthWrite: false }));
      qDisc.position.y = 0.36; qDisc.renderOrder = 3; tg.add(qDisc);
      return tg;
    }
    if (h.terrain === 'sea') {
      const seaRim = new THREE.Mesh(hexRing(0.95, 0.90),
        new THREE.MeshBasicMaterial({ color: 0x9be7ff, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }));
      seaRim.position.y = 0.03; seaRim.renderOrder = 1; tg.add(seaRim);
      return tg;
    }
    const tile = new THREE.Mesh(tileGeo, vinylMat(TERR[h.terrain], tier));
    tile.castShadow = tile.receiveShadow = true;
    tg.add(tile);
    if (h.num) {
      const sideMat = h.terrain === 'oasis' ? new THREE.MeshStandardMaterial({ color: 0xf5c542, roughness: 0.3, metalness: 0.25 }) : tokenSide;
      const tok = new THREE.Mesh(tokenGeo, [sideMat, new THREE.MeshStandardMaterial({ map: tokenTexture(h.num), roughness: 0.45 }), sideMat]);
      tok.position.y = TOP + 0.03; tok.rotation.y = Math.PI / 2;
      tok.castShadow = true; tok.receiveShadow = true;
      tg.add(tok);
    }
    const dirs = [0, 3, 4, 5].sort(() => r() - 0.5);
    const put = (obj, k, rad = 0.52, jit = 0.05) => {
      const a = (Math.PI / 3) * dirs[k] + (r() - 0.5) * 0.4;
      obj.position.set(Math.cos(a) * rad + (r() - 0.5) * jit, TOP, Math.sin(a) * rad + (r() - 0.5) * jit);
      obj.rotation.y = r() * Math.PI * 2;
      tg.add(obj); return obj;
    };
    const extra = (obj, x, z) => { obj.position.set(x, TOP, z); obj.rotation.y = r() * Math.PI * 2; tg.add(obj); return obj; };
    switch (h.terrain) {
      case 'forest': {
        for (let k = 0; k < 3; k++) { const o = put(this.model(k === 2 ? 'tree' : 'pine'), k); o.scale.setScalar(0.9 + r() * 0.25); this.sway.push(o); }
        const pines = [], trees = [];
        for (const p of scatter(r, tier === 'low' ? 0.27 : 0.21, 0.42, 0.6)) {
          const it = { x: p.x, z: p.z, s: p.front ? 0.38 + r() * 0.1 : 0.55 + r() * 0.3, ry: r() * 6.28 };
          (r() < 0.7 ? pines : trees).push(it);
        }
        tg.add(this.instanced('pine', pines), this.instanced('tree', trees));
        break;
      }
      case 'pasture': {
        for (let k = 0; k < 4; k++) { const o = put(this.model('sheep'), k, 0.52); o.rotation.y = (r() - 0.5) * 1.4; o.userData.bob = r() * 6; this.sway.push(o); }
        const mead = new THREE.Mesh(meadowGeometry(r, tier === 'low'), this.meadowMat);
        mead.position.y = TOP; tg.add(mead);
        const bushes = scatter(r, 0.5, 0.5, 0.6).filter(p => !p.front).slice(0, 3).map(p => ({ x: p.x, z: p.z, s: 0.4 + r() * 0.15, ry: r() * 6.28 }));
        tg.add(this.instanced('tree', bushes));
        break;
      }
      case 'fields': {
        const m = new THREE.Mesh(wheatFieldGeometry(r, tier === 'low'), wheatMat);
        m.position.y = TOP; m.castShadow = true; tg.add(m);
        break;
      }
      case 'hills': {
        const spots = scatter(r, 0.27, 0.42, 0.6);
        const stacks = [];
        spots.forEach((p, i) => {
          if (i % 3 === 2) {
            const md = new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), moundMat);
            md.castShadow = true; md.position.set(p.x, TOP, p.z); md.scale.set(1, p.front ? 0.45 : 0.75, 1); tg.add(md);
          } else stacks.push(brickGeo.clone().scale(...Array(3).fill(p.front ? 0.9 : 1.2 + r() * 0.3)).rotateY(r() * 6.28).translate(p.x, 0, p.z));
        });
        const bm = new THREE.Mesh(mergeGeometries(stacks), brickMat); bm.position.y = TOP; bm.castShadow = true; tg.add(bm);
        const pm = new THREE.Mesh(pebbleGeometry(r, scatter(r, 0.14, 0.38, 0.8).filter(() => r() < 0.5), 0.028), moundMat);
        pm.position.y = TOP; tg.add(pm);
        break;
      }
      case 'mountains': {
        for (const [deg, rad, sc] of [[270, 0.54, 0.9], [205, 0.56, 0.62], [335, 0.56, 0.56]]) {
          const a = THREE.MathUtils.degToRad(deg);
          extra(this.model('rock'), Math.cos(a) * rad, Math.sin(a) * rad).scale.setScalar(sc);
        }
        const small = scatter(r, 0.2, 0.44, 0.6).filter(p => p.z > -0.25 || Math.abs(p.x) > 0.55)
          .map(p => ({ x: p.x, z: p.z, s: p.front ? 0.22 + r() * 0.08 : 0.3 + r() * 0.14, ry: r() * 6.28 }));
        tg.add(this.instanced('rock', small));
        const pm = new THREE.Mesh(pebbleGeometry(r, scatter(r, 0.15, 0.38, 0.8).filter(() => r() < 0.45), 0.03), this.stoneMat);
        pm.position.y = TOP; pm.castShadow = tier !== 'low'; tg.add(pm);
        break;
      }
      case 'oasis': {
        const rim = new THREE.Mesh(new THREE.CircleGeometry(0.68, 32).rotateX(-Math.PI / 2),
          new THREE.MeshStandardMaterial({ color: 0x8ef0f2, roughness: 0.25, metalness: 0.05 }));
        rim.position.y = TOP + 0.005; tg.add(rim);
        const pool = new THREE.Mesh(new THREE.CircleGeometry(0.58, 32).rotateX(-Math.PI / 2),
          new THREE.MeshStandardMaterial({ color: 0x16b8cc, roughness: 0.12, metalness: 0.12 }));
        pool.position.y = TOP + 0.01; tg.add(pool);
        const trunkMat = vinylMat(0x9b6b3e, tier), frondMat = vinylMat(0x2fa84f, tier), grassMat = vinylMat(0x6ad45b, tier);
        for (const [deg, rad, sc] of [[205, 0.62, 1.0], [275, 0.63, 1.12], [340, 0.61, 0.92]]) {
          const a = THREE.MathUtils.degToRad(deg);
          const px = Math.cos(a) * rad, pz = Math.sin(a) * rad;
          const bank = new THREE.Mesh(new THREE.SphereGeometry(0.17 * sc, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), grassMat);
          bank.scale.set(1.2, 0.28, 1.2); bank.position.set(px, TOP, pz); tg.add(bank);
          const palm = new THREE.Group();
          const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.028 * sc, 0.048 * sc, 0.46 * sc, 8), trunkMat);
          trunk.position.y = 0.23 * sc; trunk.rotation.z = 0.12; trunk.castShadow = true;
          palm.add(trunk);
          for (let f = 0; f < 5; f++) {
            const fa = (f * Math.PI * 2) / 5;
            const frond = new THREE.Mesh(new THREE.ConeGeometry(0.065 * sc, 0.26 * sc, 5), frondMat);
            frond.scale.set(1, 1, 0.35);
            frond.position.set(Math.cos(fa) * 0.1 * sc, 0.44 * sc, Math.sin(fa) * 0.1 * sc);
            frond.rotation.y = -fa; frond.rotation.z = -1.15; frond.castShadow = true;
            palm.add(frond);
          }
          palm.position.set(px, TOP, pz); palm.rotation.y = r() * Math.PI * 2;
          tg.add(palm); this.sway.push(palm);
        }
        const pm = new THREE.Mesh(pebbleGeometry(r, scatter(r, 0.18, 0.56, 0.82).filter(() => r() < 0.35), 0.025), this.sandStoneMat);
        pm.position.y = TOP; tg.add(pm);
        break;
      }
      case 'desert': {
        put(this.model('cactus'), 0, 0.5).scale.setScalar(1.15); tg.children.at(-1).rotation.y = (r() - 0.5) * 0.5;
        put(this.model('cactus'), 1, 0.52).scale.setScalar(0.75); tg.children.at(-1).rotation.y = (r() - 0.5) * 0.5;
        const spots = scatter(r, 0.24, 0.42, 0.6);
        const minis = spots.filter((p, i) => i % 3 === 0).map(p => ({ x: p.x, z: p.z, s: p.front ? 0.4 : 0.5 + r() * 0.2, ry: (r() - 0.5) * 0.6 }));
        tg.add(this.instanced('cactus', minis));
        const dunes = spots.filter((p, i) => i % 3 === 1 && !p.front).map(p => new THREE.SphereGeometry(0.16 + r() * 0.06, 14, 6, 0, 6.29, 0, Math.PI / 2).scale(1.4, 0.35, 1).rotateY(r() * 3).translate(p.x, 0, p.z));
        if (dunes.length) { const dm = new THREE.Mesh(mergeGeometries(dunes), this.duneMat); dm.position.y = TOP; dm.receiveShadow = true; tg.add(dm); }
        const pm = new THREE.Mesh(pebbleGeometry(r, scatter(r, 0.13, 0.38, 0.8).filter(() => r() < 0.35), 0.026), this.sandStoneMat);
        pm.position.y = TOP; pm.castShadow = tier !== 'low'; tg.add(pm);
        break;
      }
    }
    if (tier === 'low') tg.traverse(o => { if (o.isMesh && o !== tile) o.castShadow = false; });
    return tg;
  }

  // ---------- camera ----------
  fitCamera() {
    if (!this.board || !this.w) return;
    const pts = [];
    for (const h of this.board.hexes) for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1.05], [0, 1.05]]) pts.push(new THREE.Vector3(h.x + dx, TOP, h.y + dz));
    for (const p of this.board.ports) pts.push(new THREE.Vector3(p.x, 0.95, p.y), new THREE.Vector3(p.x, 0, p.y + 0.3));
    const cam = this.camera;
    cam.aspect = this.w / this.h; cam.updateProjectionMatrix();
    const elev = THREE.MathUtils.degToRad(57);
    const topPx = this.h > this.w ? 62 : 34;  // banner room (it wraps to two lines in portrait)
    const yLim = 1 - (2 * topPx) / this.h;
    let dist = 18;
    for (let i = 0; i < 6; i++) {
      cam.position.set(0, Math.sin(elev) * dist, Math.cos(elev) * dist);
      cam.lookAt(0, 0, 0.25);
      cam.updateMatrixWorld();
      let mx = 0, minY = 1, maxY = -1;
      for (const p of pts) { const q = p.clone().project(cam); mx = Math.max(mx, Math.abs(q.x)); minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y); }
      // shift so the board is centred vertically in the area below the banner
      const need = Math.max(mx / 0.97, (maxY - minY) / (yLim + 0.98));
      dist *= need;
    }
    // vertical centring: pan the look target
    cam.position.set(0, Math.sin(elev) * dist, Math.cos(elev) * dist);
    cam.lookAt(0, 0, 0.25); cam.updateMatrixWorld();
    let minY = 1, maxY = -1;
    for (const p of pts) { const q = p.clone().project(cam); minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y); }
    const want = (yLim + -0.98) / 2, have = (minY + maxY) / 2;
    const shift = (have - want) * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * dist;
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
    cam.position.addScaledVector(up, shift);
    cam.updateMatrixWorld();
    this.hexPx = this.screen(new THREE.Vector3(SQ3, TOP, 0)).distanceTo(this.screen(new THREE.Vector3(0, TOP, 0))) / SQ3;
    this.camFinal = { pos: cam.position.clone(), quat: cam.quaternion.clone() };
    this.applyView();
  }

  // ---------- player zoom / pan ----------
  /** Move the camera from the fitted view: dolly in along the view axis and slide over the ground. */
  applyView() {
    if (!this.camFinal || this.intro) return;
    const cam = this.camera, v = this.view;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camFinal.quat);
    const dist = (this.camFinal.pos.y - TOP) / -fwd.y;
    cam.position.copy(this.camFinal.pos).addScaledVector(fwd, dist * (1 - 1 / v.zoom));
    cam.position.x += v.px; cam.position.z += v.pz;
    cam.quaternion.copy(this.camFinal.quat);
    cam.updateMatrixWorld();
    this.hexPx = this.screen(new THREE.Vector3(SQ3, TOP, 0)).distanceTo(this.screen(new THREE.Vector3(0, TOP, 0))) / SQ3;
  }
  groundAt(sx, sy) {
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(sx / this.w * 2 - 1, 1 - sy / this.h * 2), this.camera);
    return rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -TOP), new THREE.Vector3());
  }
  clampView() {
    const v = this.view;
    const lim = v.zoom > 1 ? 5.8 * (1 - 1 / v.zoom) : 1.8 * (1 - v.zoom);
    v.px = THREE.MathUtils.clamp(v.px, -lim, lim);
    v.pz = THREE.MathUtils.clamp(v.pz, -lim, lim);
  }
  /** Zoom by factor f keeping the ground point under (sx, sy) still. */
  skipIntro() { if (this.intro) { this.intro.t0 = -1e9; this.updateIntro(performance.now()); } }
  zoomAt(f, sx, sy) {
    this.skipIntro();
    this.viewAnim = null; this.lastInteract = performance.now();
    const before = this.groundAt(sx, sy);
    this.view.zoom = THREE.MathUtils.clamp(this.view.zoom * f, 0.55, 3.2);
    this.applyView();
    const after = this.groundAt(sx, sy);
    if (before && after) { this.view.px += before.x - after.x; this.view.pz += before.z - after.z; }
    this.clampView(); this.applyView();
  }
  zoomStep(f) { this.zoomAt(f, this.w / 2, this.h / 2); }
  /** Drag the board: the ground point under (x0, y0) follows the finger to (x1, y1). */
  panBy(x0, y0, x1, y1) {
    this.skipIntro();
    if (Math.abs(this.view.zoom - 1) <= 0.01) return;
    this.viewAnim = null; this.lastInteract = performance.now();
    const a = this.groundAt(x0, y0), b = this.groundAt(x1, y1);
    if (!a || !b) return;
    this.view.px += a.x - b.x; this.view.pz += a.z - b.z;
    this.clampView(); this.applyView();
  }
  get zoomed() { return Math.abs(this.view.zoom - 1) > 0.02; }
  resetView() { this.viewAnim = { t0: performance.now(), from: { ...this.view } }; }
  updateViewAnim(now) {
    const a = this.viewAnim;
    if (!a) return;
    const k = Math.min(1, (now - a.t0) / 350), e = 1 - (1 - k) ** 3;
    this.view.zoom = THREE.MathUtils.lerp(a.from.zoom, 1, e);
    this.view.px = THREE.MathUtils.lerp(a.from.px, 0, e);
    this.view.pz = THREE.MathUtils.lerp(a.from.pz, 0, e);
    this.applyView();
    if (k >= 1) this.viewAnim = null;
  }

  /** Cinematic swoop: start low and to the side, glide up into the play view. */
  startIntro() { this.view = { zoom: 1, px: 0, pz: 0 }; this.viewAnim = null; this.intro = { t0: performance.now(), dur: 2600 }; }

  updateIntro(now) {
    if (!this.intro || !this.camFinal) return;
    const k = Math.min(1, (now - this.intro.t0) / this.intro.dur);
    const e = 1 - (1 - k) ** 3;
    const f = this.camFinal.pos, dist = f.length();
    const startAng = -1.1, startElev = 0.32, startDist = dist * 0.62;
    const ang = startAng * (1 - e);
    const elev = THREE.MathUtils.lerp(startElev, Math.asin(f.y / dist), e);
    const d = THREE.MathUtils.lerp(startDist, dist, e);
    const target = new THREE.Vector3(0, 0, 0.25);
    const base = new THREE.Vector3(Math.sin(ang) * Math.cos(elev) * d, Math.sin(elev) * d, Math.cos(ang) * Math.cos(elev) * d).add(target);
    this.camera.position.copy(base);
    this.camera.lookAt(target);
    if (k >= 1) { this.camera.position.copy(f); this.camera.quaternion.copy(this.camFinal.quat); this.intro = null; }
    this.camera.updateMatrixWorld();
  }

  screen(v) {
    const q = v.clone().project(this.camera);
    return new THREE.Vector2((q.x + 1) / 2 * this.w, (1 - q.y) / 2 * this.h);
  }

  // ---------- interface ----------
  setState(s) {
    this.s = s;
    if (s.board !== this.board) {
      this.board = s.board;
      this.pieces.clear(); this.objs.clear(); this.anims = [];
      this.buildBoard();
      this.syncPieces(true);
      if (!s.eOwner.some(x => x !== null)) this.startIntro();  // fresh game only, not when resuming
    } else this.syncPieces(false);
  }

  resize() {
    const rc = this.cv.getBoundingClientRect();
    this.w = rc.width; this.h = rc.height;
    const dpr = window.devicePixelRatio || 1;
    this.r.setPixelRatio(this.tier === 'low' ? Math.min(dpr, 1.25) : Math.min(dpr, 2));
    this.r.setSize(this.w, this.h, false);
    this.fitCamera();
  }

  redraw() { if (this.s) this.syncPieces(false); }
  setHighlight(type, cands) { this.hl = type ? { type, cands } : null; this.sel = null; this.buildFx(); }
  /** Guide: where a house could go. spots = [{ v, n }] where n = roads still needed (0 = can build now). */
  setGuide(spots) { this.guide = spots && spots.length ? spots : null; this.buildFx(); }
  setSelected(type, id, color) { this.sel = { type, id, color }; this.buildFx(); }
  glowHexes(ids) {
    this.glow = ids; this.glowUntil = performance.now() + 1800;
    for (const id of ids) {
      const t = this.tiles && this.tiles[id];
      if (t) this.anims.push({ obj: t, t0: performance.now(), dur: 700, kind: 'jump' });
      this.sparkle(this.hexPos(id), 0xffe066);
    }
    this.buildFx();
  }

  hexPos(id) { const h = this.board.hexes[id]; return new THREE.Vector3(h.x, TOP, h.y); }

  worldOf(type, id) {
    const b = this.board;
    if (type === 'road' || type === 'ship') { const e = b.edges[id], a = b.vertices[e.a], c = b.vertices[e.b]; return new THREE.Vector3((a.x + c.x) / 2, TOP + 0.05, (a.y + c.y) / 2); }
    if (type === 'robber' || type === 'hex') return this.hexPos(id).add(new THREE.Vector3(0, 0.2, 0));
    const v = b.vertices[id]; return new THREE.Vector3(v.x, TOP + 0.1, v.y);
  }

  pick(sx, sy, type, cands) {
    if (this.intro) { this.intro.t0 = -1e9; this.updateIntro(performance.now()); }
    let best = null, bd = Infinity;
    for (const c of cands) {
      const p = this.screen(this.worldOf(type, c));
      const d = Math.hypot(p.x - sx, p.y - sy);
      if (d < bd) { bd = d; best = c; }
    }
    return bd <= (type === 'robber' ? 0.95 : 0.65) * this.hexPx ? best : null;
  }

  clientOf(type, id) {
    const rc = this.cv.getBoundingClientRect();
    const p = this.screen(this.worldOf(type, id));
    return { x: rc.left + p.x, y: rc.top + p.y };
  }

  // ---------- pieces ----------
  colorMat(color) {
    if (!this.mats[color]) this.mats[color] = vinylMat(new THREE.Color(color), this.tier);
    return this.mats[color];
  }

  /** Clone and tint the upper roof section of a house/city mesh toward the player's team colour. */
  tintRoof(root, type, color) {
    this.roofMats = this.roofMats || {};
    const big = type === 'city';
    const team = new THREE.Color(color);
    let idx = 0;
    root.traverse(o => {
      if (!o.isMesh || !o.material) return;
      const key = `${type}|${color}|${idx++}`;
      if (!this.roofMats[key]) {
        const mat = o.material.clone();
        if (mat.map) {
          if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
          const bb = o.geometry.boundingBox;
          const yMin = bb ? bb.min.y : 0;
          const ySpan = bb ? Math.max(0.001, bb.max.y - yMin) : 1;
          const y0 = yMin + ySpan * (big ? 0.46 : 0.42);
          const y1 = yMin + ySpan * (big ? 0.60 : 0.55);
          mat.onBeforeCompile = sh => {
            sh.uniforms.uTeam = { value: team };
            sh.uniforms.uY0 = { value: y0 };
            sh.uniforms.uY1 = { value: y1 };
            sh.vertexShader = 'varying float vRoofY;\n' + sh.vertexShader.replace(
              '#include <begin_vertex>',
              '#include <begin_vertex>\n  vRoofY = position.y;',
            );
            sh.fragmentShader = 'uniform vec3 uTeam; uniform float uY0; uniform float uY1; varying float vRoofY;\n' + sh.fragmentShader.replace(
              '#include <map_fragment>',
              `#include <map_fragment>
              float rMask = smoothstep(uY0, uY1, vRoofY);
              float luma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
              vec3 rTint = mix(uTeam * (0.42 + 0.98 * luma), uTeam, 0.28);
              diffuseColor.rgb = mix(diffuseColor.rgb, rTint, rMask * 0.76);`,
            );
          };
          mat.customProgramCacheKey = () => `roof-${type}-${color}`;
        } else if (o.geometry.type === 'ConeGeometry') {
          mat.color.lerp(team, 0.78);
        }
        this.roofMats[key] = mat;
      }
      o.material = this.roofMats[key];
    });
  }

  makeRoad(eid, color) {
    const b = this.board, e = b.edges[eid], va = b.vertices[e.a], vb = b.vertices[e.b];
    const g = new THREE.Group();
    const dx = vb.x - va.x, dz = vb.y - va.y, len = Math.hypot(dx, dz);
    const m = new THREE.Mesh(new RoundedBoxGeometry(len * 0.64, 0.11, 0.19, 3, 0.045), this.colorMat(color));
    m.position.y = 0.09; m.castShadow = true; m.receiveShadow = true;
    const edge = new THREE.Mesh(new RoundedBoxGeometry(len * 0.67, 0.12, 0.24, 2, 0.03), this.colorMat('#3a2a1a'));
    edge.position.y = 0.06;
    g.add(edge, m);
    g.position.set((va.x + vb.x) / 2, TOP, (va.y + vb.y) / 2);
    g.rotation.y = -Math.atan2(dz, dx);
    return g;
  }

  makeShip(eid, color, ghost = false) {
    const b = this.board, e = b.edges[eid], va = b.vertices[e.a], vb = b.vertices[e.b];
    const g = new THREE.Group();
    const dx = vb.x - va.x, dz = vb.y - va.y, len = Math.hypot(dx, dz);
    const wood = this.colorMat('#5a3b1c');
    const sailMat = this.colorMat('#fffaf0');
    const cMat = this.colorMat(color);
    // Boat hull in player color with wooden keel
    const keel = new THREE.Mesh(new RoundedBoxGeometry(len * 0.56, 0.09, 0.22, 3, 0.04), wood);
    keel.position.y = 0.06;
    const hull = new THREE.Mesh(new RoundedBoxGeometry(len * 0.52, 0.1, 0.2, 3, 0.04), cMat);
    hull.position.y = 0.12; hull.castShadow = true; hull.receiveShadow = true;
    // Mast + billowing cream sail + player pennant
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.02, 0.48, 8), wood);
    mast.position.y = 0.36; mast.castShadow = true;
    const sail = new THREE.Mesh(new RoundedBoxGeometry(0.03, 0.32, 0.28, 2, 0.01), sailMat);
    sail.position.set(0.04, 0.35, 0); sail.rotation.z = -0.1; sail.castShadow = true;
    const pennant = new THREE.Mesh(new RoundedBoxGeometry(0.14, 0.07, 0.02, 2, 0.006), cMat);
    pennant.position.set(-0.07, 0.57, 0);
    g.add(keel, hull, mast, sail, pennant);
    const pureSea = !e.canRoad;
    g.position.set((va.x + vb.x) / 2, pureSea ? 0.04 : TOP, (va.y + vb.y) / 2);
    g.rotation.y = -Math.atan2(dz, dx);
    if (!ghost) this.sway.push(g);
    return g;
  }

  makeBuilding(vid, type, color, ghost = false) {
    const v = this.board.vertices[vid];
    const g = new THREE.Group();
    const big = type === 'city';
    const rad = big ? 0.44 : 0.28;
    // a city sits on a thick gold rim so it never looks like a house
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(rad + (big ? 0.05 : 0.025), rad + (big ? 0.07 : 0.04), big ? 0.1 : 0.06, 32), this.colorMat(big ? '#ffc61a' : '#3a2a1a'));
    rim.position.y = 0.03;
    const base = new THREE.Mesh(new THREE.CylinderGeometry(rad, rad + 0.01, 0.08, 32), this.colorMat(color));
    base.position.y = 0.05; base.castShadow = base.receiveShadow = true;
    const m = this.model(type === 'city' ? 'city' : 'house');
    this.tintRoof(m, type, color);
    m.position.y = 0.09;
    m.rotation.y = 0.35;  // show a pleasing three-quarter view to the camera
    // flag in the player colour, standing above the roof so ownership is clear from far away
    const ph = (big ? MODEL_H.city : MODEL_H.house) + 0.22;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, ph, 6), this.colorMat('#5a3b1c'));
    pole.position.set(rad * 0.75, ph / 2 + 0.08, -rad * 0.45);
    const flag = new THREE.Mesh(new RoundedBoxGeometry(0.2, 0.13, 0.02, 2, 0.008), this.colorMat(color));
    flag.geometry.translate(0.1, 0, 0);
    flag.position.set(rad * 0.75, ph + 0.01, -rad * 0.45);
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.025, 10, 8), this.colorMat('#ffd34d'));
    knob.position.set(rad * 0.75, ph + 0.1, -rad * 0.45);
    flag.userData.flag = true;
    g.add(knob);
    if (big) {  // second flag on the other side
      const p2 = pole.clone(), f2 = flag.clone(), k2 = knob.clone();
      for (const o of [p2, f2, k2]) o.position.x = -rad * 0.75;
      g.add(p2, f2, k2);
      if (!ghost) this.sway.push(f2);
    }
    g.add(rim, base, m, pole, flag);
    g.position.set(v.x, TOP, v.y);
    if (!ghost) this.sway.push(flag);
    return g;
  }

  makeRobber() {
    const g = new THREE.Group();
    const m = this.model('robber'); m.rotation.y = 0.3;
    g.add(m);
    return g;
  }

  syncPieces(initial) {
    const s = this.s; if (!s || !this.board) return;
    // Dynamically reveal any newly uncovered fog hexes with a celebratory pop + sparkle!
    if (this.fogShown && this._tileRes) {
      const nowRev = performance.now();
      for (const h of this.board.hexes) {
        if (this.fogShown[h.id] !== !!h.fog) {
          this.fogShown[h.id] = !!h.fog;
          const old = this.tiles[h.id];
          if (old) { this.root.remove(old); this.sway = this.sway.filter(o => o.parent && o.parent !== old); }
          const fresh = this.makeTileGroup(h);
          this.tiles[h.id] = fresh;
          this.root.add(fresh);
          if (!initial) {
            fresh.scale.setScalar(0.05);
            this.anims.push({ obj: fresh, t0: nowRev, dur: 650, kind: 'pop' });
            this.sparkle(this.hexPos(h.id), h.terrain === 'oasis' ? 0xffe066 : 0x7be8ff);
          }
        }
      }
    }
    const want = new Map();
    s.eOwner.forEach((p, i) => {
      if (p === null) return;
      const isShip = s.eKind && s.eKind[i] === 'ship';
      want.set(`${isShip ? 's' : 'r'}${i}`, { kind: isShip ? 'ship' : 'road', id: i, color: s.players[p].color });
    });
    s.vOwner.forEach((o, i) => { if (o) want.set(`b${i}${o.type}`, { kind: o.type, id: i, color: s.players[o.p].color }); });
    for (const [k, obj] of this.objs) {
      if (k === 'robber' || want.has(k)) continue;
      this.pieces.remove(obj); this.objs.delete(k);
      this.sway = this.sway.filter(o => o.parent && o.parent !== obj);
    }
    const now = performance.now();
    for (const [k, w] of want) {
      if (this.objs.has(k) && !initial) continue;
      if (this.objs.has(k)) this.pieces.remove(this.objs.get(k));
      const obj = w.kind === 'road' ? this.makeRoad(w.id, w.color)
        : w.kind === 'ship' ? this.makeShip(w.id, w.color)
          : this.makeBuilding(w.id, w.kind, w.color);
      this.pieces.add(obj); this.objs.set(k, obj);
      if (!initial) {
        this.anims.push({ obj, t0: now, dur: 650, kind: 'pop' });
        obj.scale.setScalar(0.01);
        this.sparkle(obj.position.clone().add(new THREE.Vector3(0, 0.2, 0)), new THREE.Color(w.color).getHex());
      }
    }
    // robber
    let rob = this.objs.get('robber');
    if (!rob || initial) {
      if (rob) this.pieces.remove(rob);
      rob = this.makeRobber(); this.pieces.add(rob); this.objs.set('robber', rob);
      rob.userData.hex = null;
    }
    if (rob.userData.hex !== s.robber) {
      const h = this.board.hexes[s.robber];
      const to = new THREE.Vector3(h.x + 0.44, TOP, h.y - 0.08);
      if (rob.userData.hex === null || initial) rob.position.copy(to);
      else this.anims.push({ obj: rob, t0: now, dur: 800, kind: 'hop', from: rob.position.clone(), to });
      rob.userData.hex = s.robber;
      this.placeShade(s.robber);
    }
    this.buildFx();
  }

  placeShade(hid) {
    if (!this.shade) {
      const g = new THREE.Group();
      const fill = new THREE.Mesh(
        new THREE.ShapeGeometry(hexShape(0.95)).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: 0x1c0505, transparent: true, opacity: 0.46, depthWrite: false }),
      );
      fill.position.y = TOP + 0.005;
      fill.renderOrder = 2;

      const rimMat = new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0.92, side: THREE.DoubleSide, depthWrite: false });
      const rim = new THREE.Mesh(hexRing(0.95, 0.83), rimMat);
      rim.position.y = TOP + 0.012;
      rim.renderOrder = 4;

      const stamp = new THREE.Mesh(
        new THREE.CircleGeometry(0.41, 36).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ map: blockedTokenTexture(), transparent: true, depthWrite: false }),
      );
      stamp.position.y = TOP + 0.068;
      stamp.renderOrder = 6;

      g.add(fill, rim, stamp);
      this.shade = g;
      this.shadeRim = rimMat;
      this.shadeStamp = stamp;
      this.scene.add(this.shade);
    }
    const h = this.board.hexes[hid];
    this.shade.position.set(h.x, 0, h.y);
    this.shadeStamp.visible = !!h.num;
  }

  // ---------- highlights ----------
  buildFx() {
    this.fx.clear();
    this.fxPulse = [];
    if (!this.board) return;
    const top = (m, order = 10) => { m.renderOrder = order; m.material.depthTest = false; m.material.transparent = true; return m; };
    if (this.hl) {
      const { type, cands } = this.hl;
      for (const id of cands) {
        if (this.sel && this.sel.id === id) continue;
        if (type === 'robber') {
          const h = this.board.hexes[id];
          const ring = top(new THREE.Mesh(hexRing(0.92, 0.8), new THREE.MeshBasicMaterial({ color: 0xffd34d, side: THREE.DoubleSide })));
          ring.position.set(h.x, TOP + 0.02, h.y);
          this.fx.add(ring); this.fxPulse.push({ m: ring, kind: 'alpha' });
        } else if (type === 'road' || type === 'ship') {
          const p = this.worldOf(type, id);
          const isShip = type === 'ship';
          // bright ghost + ring marker outlined so it shows on both gold wheat and blue sea
          const ghost = isShip ? this.makeShip(id, '#7be8ff', true) : this.makeRoad(id, '#ffffff');
          ghost.traverse(o => { if (o.isMesh) { o.material = new THREE.MeshBasicMaterial({ color: isShip ? 0x7be8ff : 0xfff3a0, transparent: true, opacity: 0.85, depthTest: false }); o.renderOrder = 9; } });
          this.fx.add(ghost);
          const y = new THREE.Vector3(0, 0.04, 0);
          const disc = top(new THREE.Mesh(new THREE.CircleGeometry(0.15, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, opacity: 0.78 })), 10);
          const ring = top(new THREE.Mesh(new THREE.RingGeometry(0.15, 0.2, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: isShip ? 0x00c8ff : 0xff9800 })), 11);
          const edge = top(new THREE.Mesh(new THREE.RingGeometry(0.2, 0.23, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x0e3b5c, opacity: 0.85 })), 11);
          for (const m of [disc, ring, edge]) { m.position.copy(p).add(y); this.fx.add(m); this.fxPulse.push({ m, kind: 'scale' }); }
        } else {
          const p = this.worldOf('vertex', id);
          const disc = top(new THREE.Mesh(new THREE.CircleGeometry(0.17, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, opacity: 0.55 })));
          const ring = top(new THREE.Mesh(new THREE.RingGeometry(0.17, 0.22, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffb300 })), 11);
          const edge = top(new THREE.Mesh(new THREE.RingGeometry(0.22, 0.25, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x3a2a1a, opacity: 0.85 })), 11);
          disc.position.copy(p); ring.position.copy(p); edge.position.copy(p);
          this.fx.add(disc, ring, edge); this.fxPulse.push({ m: disc, kind: 'scale' }, { m: ring, kind: 'scale' }, { m: edge, kind: 'scale' });
        }
      }
    }
    if (this.guide && !this.hl) {
      for (const { v, n } of this.guide) {
        const p = this.worldOf('vertex', v);
        const col = n === 0 ? 0x2fd04a : 0xffd34d;
        const disc = top(new THREE.Mesh(new THREE.CircleGeometry(0.15, 28).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: col, opacity: n === 0 ? 0.85 : 0.6 })), 10);
        const edge = top(new THREE.Mesh(new THREE.RingGeometry(0.15, 0.19, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x3a2a1a, opacity: 0.8 })), 11);
        disc.position.copy(p); edge.position.copy(p);
        this.fx.add(disc, edge);
        if (n === 0) this.fxPulse.push({ m: disc, kind: 'scale' }, { m: edge, kind: 'scale' });
        const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: guideTexture(n), depthTest: false, transparent: true }));
        label.scale.set(n === 0 ? 0.42 : 0.5, n === 0 ? 0.42 * 0.62 : 0.5 * 0.62, 1); label.position.copy(p).add(new THREE.Vector3(0, 0.32, 0)); label.renderOrder = 13;
        this.fx.add(label);
      }
    }
    if (this.sel) {
      const { type, id, color } = this.sel;
      let ghost;
      if (type === 'road') ghost = this.makeRoad(id, color);
      else if (type === 'ship') ghost = this.makeShip(id, color, true);
      else if (type === 'settlement' || type === 'city') ghost = this.makeBuilding(id, type, color, true);
      else if (type === 'robber') {
        ghost = this.makeRobber();
        const h = this.board.hexes[id]; ghost.position.set(h.x + 0.44, TOP, h.y - 0.08);
        const ring = top(new THREE.Mesh(hexRing(0.93, 0.78), new THREE.MeshBasicMaterial({ color: 0xff5252, side: THREE.DoubleSide })));
        ring.position.set(h.x, TOP + 0.02, h.y); this.fx.add(ring);
      }
      if (ghost) {
        ghost.traverse(o => { if (o.isMesh) { o.material = o.material.clone(); o.material.transparent = true; o.material.opacity = 0.8; } });
        this.fx.add(ghost); this.fxPulse.push({ m: ghost, kind: 'ghost' });
      }
      const p = this.worldOf(type, id);
      const ring = top(new THREE.Mesh(new THREE.RingGeometry(type === 'robber' ? 0.6 : 0.34, type === 'robber' ? 0.65 : 0.38, 48).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: 0xffffff })), 12);
      ring.position.set(p.x, TOP + 0.03, p.z);
      this.fx.add(ring); this.fxPulse.push({ m: ring, kind: 'spin' });
    }
    if (this.glowUntil > performance.now()) {
      for (const id of this.glow) {
        const h = this.board.hexes[id];
        const ring = top(new THREE.Mesh(hexRing(0.98, 0.84), new THREE.MeshBasicMaterial({ color: 0xffec6e, side: THREE.DoubleSide })));
        ring.position.set(h.x, TOP + 0.025, h.y);
        this.fx.add(ring); this.fxPulse.push({ m: ring, kind: 'glow' });
      }
    }
  }

  /** Fireworks over the island (game won). */
  celebrate(ms = 5000) {
    const cols = [0xff6b9d, 0xffd34d, 0x6bcBff, 0x8ce99a, 0xffffff, 0xb197fc];
    const end = performance.now() + ms;
    const pop = () => {
      if (performance.now() > end || !this.board) return;
      const h = this.board.hexes[Math.floor(Math.random() * this.board.hexes.length)];
      this.sparkle(new THREE.Vector3(h.x, TOP + 1.2 + Math.random() * 1.2, h.y), cols[Math.floor(Math.random() * cols.length)], 2.2);
      setTimeout(pop, 180 + Math.random() * 220);
    };
    pop();
  }

  sparkle(pos, color, power = 1) {
    const n = Math.round((this.tier === 'low' ? 14 : 26) * power);
    const geo = new THREE.BufferGeometry();
    const P = new Float32Array(n * 3), V = [];
    for (let i = 0; i < n; i++) {
      P.set([pos.x, pos.y, pos.z], i * 3);
      const a = Math.random() * Math.PI * 2, sp = 0.6 + Math.random() * 1.2;
      V.push([Math.cos(a) * sp * power, (1.6 + Math.random() * 1.6) * (power > 1 ? 0.6 : 1), Math.sin(a) * sp * power]);
    }
    geo.setAttribute('position', new THREE.BufferAttribute(P, 3));
    const mat = new THREE.PointsMaterial({ color, size: 0.09 * Math.sqrt(power), transparent: true, depthWrite: false });
    const pts = new THREE.Points(geo, mat);
    this.scene.add(pts);
    this.anims.push({ obj: pts, t0: performance.now(), dur: 1000, kind: 'sparkle', V });
  }

  // ---------- frame ----------
  loop(t) {
    // Battery: full 60 fps only while something is moving; calm idle scenes (water, flags) run at ~30 fps.
    const busy = this.anims.length || this.intro || this.hl || this.sel || this.glowUntil || this.viewAnim || performance.now() - this.lastInteract < 400;
    if ((this.tier === 'low' || !busy) && t - this.lastFrame < 30) return;
    this.lastFrame = t;
    const now = performance.now(), sec = t / 1000;
    if (this.waterUni) this.waterUni.uTime.value = sec;
    if (this.windUni) this.windUni.value = sec;
    if (this.foam) this.foam.material.opacity = 0.32 + 0.14 * Math.sin(sec * 1.4);

    // idle life
    for (const o of this.sway) {
      if (o.userData.flag) { if (o.parent) o.rotation.y = Math.sin(sec * 4 + o.parent.position.x * 3) * 0.3; continue; }
      if (o.userData.bob !== undefined) { o.position.y = TOP + Math.max(0, Math.sin(sec * 3 + o.userData.bob)) * 0.03; continue; }
      o.rotation.z = Math.sin(sec * 1.3 + o.position.x * 5) * 0.04;
    }
    const rob = this.objs.get('robber');
    if (rob && !this.anims.some(a => a.obj === rob)) rob.children[0].rotation.y = 0.3 + Math.sin(sec * 0.8) * 0.4;
    if (this.shadeRim) this.shadeRim.opacity = 0.62 + 0.35 * (0.5 + 0.5 * Math.sin(sec * 4.2));

    // one-shot animations
    this.anims = this.anims.filter(a => {
      const k = Math.min(1, (now - a.t0) / a.dur);
      if (a.kind === 'pop') a.obj.scale.setScalar(Math.max(0.01, easeOutBack(k)));
      else if (a.kind === 'jump') a.obj.position.y = Math.sin(k * Math.PI) * 0.18;
      else if (a.kind === 'hop') {
        a.obj.position.lerpVectors(a.from, a.to, k);
        a.obj.position.y = TOP + Math.sin(k * Math.PI) * 0.9;
      } else if (a.kind === 'sparkle') {
        const P = a.obj.geometry.attributes.position, dt = 1 / 60;
        for (let i = 0; i < a.V.length; i++) {
          a.V[i][1] -= 5 * dt;
          P.array[i * 3] += a.V[i][0] * dt; P.array[i * 3 + 1] += a.V[i][1] * dt; P.array[i * 3 + 2] += a.V[i][2] * dt;
        }
        P.needsUpdate = true; a.obj.material.opacity = 1 - k;
        if (k >= 1) { this.scene.remove(a.obj); a.obj.geometry.dispose(); a.obj.material.dispose(); }
      }
      return k < 1;
    });

    // highlight pulses
    const pulse = 0.5 + 0.5 * Math.sin(t / 180);
    if (this.fxPulse) {
      for (const f of this.fxPulse) {
        if (f.kind === 'alpha') f.m.material.opacity = 0.45 + 0.55 * pulse;
        else if (f.kind === 'scale') f.m.scale.setScalar(0.85 + 0.3 * pulse);
        else if (f.kind === 'spin') f.m.rotation.y = t / 600;
        else if (f.kind === 'glow') f.m.material.opacity = 0.55 + 0.45 * Math.sin(t / 110);
        else if (f.kind === 'ghost') f.m.position.y = TOP + 0.04 * pulse + (f.m.userData.y0 ?? 0);
      }
    }
    if (this.glowUntil && this.glowUntil < now) { this.glowUntil = 0; this.buildFx(); }

    this.updateIntro(now);
    this.updateViewAnim(now);
    if (this.w) this.r.render(this.scene, this.camera);
  }
}
