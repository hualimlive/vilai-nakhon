// AI Gameplay Coach & Match Review Engine (100% offline-capable).
// Tracks setup decisions, economy, trades, robber impact, VP progression, and dice luck
// to produce a clear, personalized Thai review from initial placement to game end.
import { RESOURCES, PIPS } from './board.js';
import * as G from './game.js';

const EMO = { wood: '🪵', brick: '🧱', sheep: '🐑', wheat: '🌾', ore: '🪨', any: '🌴' };
const RN = { wood: 'ไม้', brick: 'อิฐ', sheep: 'แกะ', wheat: 'ข้าว', ore: 'แร่', any: 'โอเอซิส' };
const PORT_NAME = { any: 'ท่าเรือ 3:1', wood: 'ท่าเรือไม้ 2:1', brick: 'ท่าเรืออิฐ 2:1', sheep: 'ท่าเรือแกะ 2:1', wheat: 'ท่าเรือข้าว 2:1', ore: 'ท่าเรือแร่ 2:1' };

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

// ---------- neutral vertex evaluator for setup benchmarking ----------
function vertexHexInfo(s, v) {
  const V = s.board.vertices[v];
  const hexes = [];
  let pips = 0;
  for (const h of V.hexes) {
    const hx = s.board.hexes[h];
    if (hx.fog || !hx.res || !hx.num) continue;
    const p = PIPS[hx.num] || 0;
    pips += p;
    hexes.push({ res: hx.res, num: hx.num, pips: p });
  }
  return { hexes, pips, port: V.port || null };
}

function neutralVertexScore(s, v, ownedRes) {
  const info = vertexHexInfo(s, v);
  const kinds = new Set();
  let sc = 0;
  for (const hx of info.hexes) {
    let w = 1;
    if (hx.res === 'any') w = 1.5;
    else if (hx.res === 'wheat') w = 1.12;
    else if (hx.res === 'ore') w = 1.05;
    if (hx.res !== 'any' && !ownedRes.has(hx.res)) w *= 1.25;
    sc += hx.pips * w;
    kinds.add(hx.res);
  }
  sc += kinds.size * 0.7;
  if (info.port === 'any') sc += 1.2;
  else if (info.port) sc += ownedRes.has(info.port) ? 1.8 : 0.6;
  return sc;
}

function ownedResourcesOf(s, pid) {
  const set = new Set();
  s.vOwner.forEach((o, v) => {
    if (!o || o.p !== pid) return;
    for (const h of s.board.vertices[v].hexes) {
      const hx = s.board.hexes[h];
      if (hx.res) set.add(hx.res);
    }
  });
  return set;
}

// ---------- telemetry recording helpers ----------
export function recordSetupSettlement(s, pid, v, second) {
  const H = G.ensureHistory(s);
  const owned = ownedResourcesOf(s, pid);
  const legal = G.legalSettlements(s, pid);
  const scored = legal.map(id => ({ id, sc: neutralVertexScore(s, id, owned), info: vertexHexInfo(s, id) }))
    .sort((a, b) => b.sc - a.sc);
  const chosen = vertexHexInfo(s, v);
  const chosenSc = neutralVertexScore(s, v, owned);
  const rank = Math.max(1, scored.findIndex(x => x.id === v) + 1);
  const best = scored[0] || { id: v, sc: chosenSc, info: chosen };
  H.setup.push({
    pid,
    order: s.setupIndex,
    second,
    v,
    hexes: chosen.hexes,
    pips: chosen.pips,
    port: chosen.port,
    score: +chosenSc.toFixed(2),
    bestPips: best.info.pips,
    bestHexes: best.info.hexes,
    bestScore: +best.sc.toFixed(2),
    rank,
    totalSpots: scored.length,
    roadEdge: null,
    roadGood: null,
  });
}

export function recordSetupRoad(s, pid, e) {
  const H = G.ensureHistory(s);
  const rec = [...H.setup].reverse().find(x => x.pid === pid && x.roadEdge === null);
  if (!rec) return;
  rec.roadEdge = e;
  const ed = s.board.edges[e];
  const from = rec.v;
  const far = ed.a === from ? ed.b : ed.a;
  // Check if the road points toward at least one open settlement spot with decent pips or a port.
  let bestAdj = 0;
  let hasPort = false;
  for (const n of s.board.vertices[far].adj) {
    if (n === from) continue;
    if (G.vertexFreeForSettlement(s, n)) {
      const info = vertexHexInfo(s, n);
      bestAdj = Math.max(bestAdj, info.pips);
      if (info.port) hasPort = true;
    }
  }
  rec.roadGood = bestAdj >= 7 || hasPort;
  rec.roadTargetPips = bestAdj;
  rec.roadToPort = hasPort;
}

export function recordEvent(s, pid, kind, extra = {}) {
  const H = G.ensureHistory(s);
  H.events.push({ turn: s.turnNo, pid, kind, ...extra });
  if (H.events.length > 260) H.events.shift();
}

export function recordVpSnap(s) {
  const H = G.ensureHistory(s);
  const vps = s.players.map(p => G.totalVP(s, p.id));
  const last = H.vpSnap[H.vpSnap.length - 1];
  if (last && last.turn === s.turnNo) { last.vps = vps; return; }
  H.vpSnap.push({ turn: s.turnNo, vps });
}

export function recordRollProduction(s, sum, gains) {
  const H = G.ensureHistory(s);
  // Expected drops for mom on any non-7 roll based on her current pips on unblocked hexes.
  if (sum !== 7) {
    let momPips = 0;
    s.vOwner.forEach((o, v) => {
      if (!o || o.p !== 0) return;
      const mult = o.type === 'city' ? 2 : 1;
      for (const h of s.board.vertices[v].hexes) {
        const hx = s.board.hexes[h];
        if (hx.fog || !hx.res || !hx.num) continue;
        if (h === s.robber) {
          if (hx.num === sum) H.mom.robberBlocks++;
        } else {
          momPips += PIPS[hx.num] * mult;
        }
      }
    });
    H.mom.expectedPips += momPips / 30; // 30 non-7 outcomes out of 36
  }
  for (const g of gains) {
    if (g.pid === 0 && g.res !== 'any') {
      H.mom.produced[g.res] = (H.mom.produced[g.res] || 0) + g.n;
      H.mom.actualDrops += g.n;
    }
  }
}

// ---------- helper formatting ----------
const fmtHexes = hexes => hexes.length
  ? hexes.map(h => `${EMO[h.res]}${h.num}`).join(' ')
  : 'ไม่มีช่องทรัพยากร';

function momProductionNow(s) {
  const prod = G.emptyRes();
  let totalPips = 0;
  s.vOwner.forEach((o, v) => {
    if (!o || o.p !== 0) return;
    const m = o.type === 'city' ? 2 : 1;
    for (const h of s.board.vertices[v].hexes) {
      const hx = s.board.hexes[h];
      if (!hx.fog && hx.res && hx.num) {
        if (hx.res !== 'any') prod[hx.res] += PIPS[hx.num] * m;
        totalPips += PIPS[hx.num] * m;
      }
    }
  });
  return { prod, totalPips };
}

function momCounts(s) {
  let houses = 0, cities = 0;
  const ports = new Set();
  s.vOwner.forEach((o, v) => {
    if (!o || o.p !== 0) return;
    if (o.type === 'city') cities++; else houses++;
    const port = s.board.vertices[v].port;
    if (port) ports.add(port);
  });
  const roads = s.eOwner.filter(x => x === 0).length;
  return { houses, cities, roads, ports: [...ports] };
}

// ---------- core AI analysis ----------
export function analyzeGame(s) {
  const H = G.ensureHistory(s);
  const M = H.mom;
  const isOver = s.phase === 'over';
  const mom = s.players[0];
  const momVP = G.totalVP(s, 0);
  const rankList = [...s.players].sort((a, b) => G.totalVP(s, b.id) - G.totalVP(s, a.id));
  const momRank = rankList.findIndex(p => p.id === 0) + 1;
  const winner = isOver ? s.players[s.winner] : rankList[0];
  const momWon = isOver && s.winner === 0;
  const counts = momCounts(s);
  const prodNow = momProductionNow(s);

  // --- 1. Setup analysis ---
  const momSetup = H.setup.filter(x => x.pid === 0);
  const setupResSet = new Set();
  const setupNums = new Set();
  let setupPips = 0;
  let setupRatioSum = 0;
  for (const st of momSetup) {
    setupPips += st.pips;
    setupRatioSum += st.bestScore > 0 ? Math.min(1, st.score / st.bestScore) : 1;
    for (const hx of st.hexes) { if (hx.res !== 'any') setupResSet.add(hx.res); setupNums.add(hx.num); }
  }
  const hasRed = setupNums.has(6) || setupNums.has(8);
  const missingStart = RESOURCES.filter(r => !setupResSet.has(r));
  let setupScore = 70;
  if (momSetup.length > 0) {
    const avgRatio = setupRatioSum / momSetup.length;
    const pipFactor = clamp((setupPips / (momSetup.length * 11)) * 100, 35, 100);
    const divBonus = setupResSet.size >= 5 ? 10 : setupResSet.size === 4 ? 5 : -5;
    const redBonus = hasRed ? 5 : -6;
    const roadBonus = momSetup.filter(x => x.roadGood).length * 3;
    setupScore = Math.round(clamp(avgRatio * 55 + pipFactor * 0.35 + divBonus + redBonus + roadBonus, 30, 100));
  }

  const setupNotes = [];
  if (momSetup.length === 0) {
    setupNotes.push('ยังไม่มีข้อมูลการวางบ้านเริ่มต้น (เกมนี้อาจเริ่มก่อนเพิ่มระบบรีวิว)');
  } else {
    momSetup.forEach((st, idx) => {
      const label = idx === 0 ? 'บ้านหลังที่ 1' : 'บ้านหลังที่ 2';
      let verdict;
      if (st.rank <= 2 || st.score >= st.bestScore * 0.94) {
        verdict = 'เลือกได้เฉียบมาก! ติดจุดท็อปของเกาะเลย';
      } else if (st.rank <= 6 || st.score >= st.bestScore * 0.82) {
        verdict = 'จุดดีทีเดียว ได้ของสม่ำเสมอ';
      } else {
        verdict = `พอใช้ได้ แต่มีจุดที่โอกาสออกสูงกว่า เช่น ${fmtHexes(st.bestHexes)} (${st.bestPips} จุดโอกาส)`;
      }
      const portTxt = st.port ? ` + ${PORT_NAME[st.port]}` : '';
      const roadTxt = st.roadGood === true
        ? ' · ถนนเปิดทางขยายสวย'
        : st.roadGood === false
          ? ' · ถนนชี้ไปทางที่ขยายบ้านต่อยากหน่อย'
          : '';
      setupNotes.push(`<b>${label}:</b> ${fmtHexes(st.hexes)}${portTxt} (โอกาสออก ${st.pips} จุด) — ${verdict}${roadTxt}`);
    });
    if (setupResSet.size === 5) {
      setupNotes.push('🌟 วางบ้านได้ครบทั้ง 5 ทรัพยากรตั้งแต่เริ่มเกม ไม่ต้องง้อใครง่าย ๆ!');
    } else if (missingStart.length) {
      setupNotes.push(`📌 ตอนเริ่มยังไม่มี ${missingStart.map(r => `${EMO[r]} ${RN[r]}`).join(', ')} ทำให้ต้องอาศัยการแลกหรือขยายบ้านเพิ่ม`);
    }
    if (!hasRed && momSetup.length >= 2) {
      setupNotes.push('⚠️ บ้านเริ่มต้นทั้ง 2 หลังไม่มีเลขแดง (6 หรือ 8) เลย ทำให้ช่วงต้นเกมของเข้ามือช้ากว่าคนอื่น');
    }
  }

  // --- 2. Expansion & Building analysis ---
  const momBuilds = H.events.filter(e => e.pid === 0 && ['settlement', 'city', 'road', 'dev'].includes(e.kind));
  const firstHouse3 = momBuilds.find(e => e.kind === 'settlement');
  const firstCity = momBuilds.find(e => e.kind === 'city');
  const buildsTotal = momBuilds.length;
  const extraVP = Math.max(0, momVP - 2);
  const expandScore = Math.round(clamp(
    40 + extraVP * 7 + counts.cities * 8 + (counts.ports.length ? 6 : 0) + (s.longestRoad === 0 ? 8 : 0) - M.endedCouldBuild * 5,
    30, 100,
  ));

  const midNotes = [];
  midNotes.push(`🏗️ สร้างเพิ่มตลอดเกม: บ้าน <b>${Math.max(0, counts.houses + counts.cities - 2)}</b> หลัง · เมือง <b>${counts.cities}</b> แห่ง · ถนน <b>${Math.max(0, counts.roads - 2)}</b> เส้น · ของพิเศษ <b>${M.devBought}</b> ชิ้น`);
  if (firstCity) {
    midNotes.push(`🏰 อัปเกรดเมืองแรกในตาที่ ${firstCity.turn} ${firstCity.turn <= 24 ? '(เร็วมาก ช่วยเร่งของคูณสองได้ไว!)' : '(จังหวะกำลังดี)'}`);
  } else if (s.turnNo >= 20) {
    midNotes.push('🏰 เกมนี้แม่ยังไม่ได้อัปเกรดเป็นเมือง การขึ้นเมืองสัก 1 แห่งจะช่วยให้ของไหลเข้ามือเร็วขึ้นเท่าตัว');
  }
  if (firstHouse3) {
    midNotes.push(`🏠 ขยายบ้านหลังที่ 3 ในตาที่ ${firstHouse3.turn}${firstHouse3.turn <= 16 ? ' (เปิดพื้นที่ไวมาก!)' : ''}`);
  }
  if (counts.ports.length) {
    midNotes.push(`⚓ ยึดท่าเรือได้: ${counts.ports.map(p => PORT_NAME[p]).join(', ')}`);
  }

  // --- 3. Economy, Trading & Hand Safety ---
  const totalTrades = M.bankTrades + M.playerTrades + M.botOffersAccepted;
  const tradeBonus = Math.min(20, totalTrades * 4 + M.portTrades * 4);
  const discardPenalty = M.discards * 9 + M.endedOver7 * 3;
  const econScore = Math.round(clamp(72 + tradeBonus - discardPenalty, 28, 100));

  const econNotes = [];
  if (totalTrades > 0) {
    const parts = [];
    if (M.playerTrades + M.botOffersAccepted > 0) parts.push(`แลกกับคนอื่น ${M.playerTrades + M.botOffersAccepted} ครั้ง`);
    if (M.bankTrades > 0) parts.push(`แลกธนาคาร/ท่าเรือ ${M.bankTrades} ครั้ง${M.portTrades ? ` (ใช้เรตท่าเรือ ${M.portTrades} ครั้ง)` : ''}`);
    econNotes.push(`🤝 การแลกของ: ${parts.join(' · ')} — บริหารของได้ดี`);
  } else if (s.turnNo >= 12) {
    econNotes.push('🤝 เกมนี้แม่แทบไม่ได้แลกของเลย ลองเสนอแลกกับป้าอิ๋วหรือใช้ท่าเรือเมื่อขาดของแค่ 1 ชิ้นจะช่วยให้สร้างไวขึ้นเยอะ');
  }

  if (M.discards === 0) {
    econNotes.push('🛡️ บริหารของในมือยอดเยี่ยม! ไม่เคยโดนโจรบังคับทิ้งของตอนทอยได้ 7 เลย');
  } else {
    econNotes.push(`🦹 โดนทอย 7 แล้วต้องทิ้งของ ${M.discards} ครั้ง (เสียไปทั้งหมด ${M.discardCards} ชิ้น)${M.endedOver7 >= 2 ? ' — มีหลายตาที่จบตาโดยถือของเกิน 7 ชิ้น' : ''}`);
  }
  if (M.robberBlocks > 0) {
    econNotes.push(`🚧 โจรมาขวางช่องของแม่จนไม่ได้ของ ${M.robberBlocks} รอบ${M.stolenFrom ? ` และโดนขโมยของไป ${M.stolenFrom} ชิ้น` : ''}`);
  }

  // Dice luck analysis
  let luckText = '';
  if (M.expectedPips >= 4) {
    const ratio = M.actualDrops / M.expectedPips;
    if (ratio >= 1.2) {
      luckText = `🎲 ดวงลูกเต๋าเข้าข้างแม่! ได้ของจากการทอย ${M.actualDrops} ชิ้น (สูงกว่าค่าเฉลี่ยที่คาดไว้ ~${Math.round(M.expectedPips)} ชิ้น)`;
    } else if (ratio <= 0.8) {
      luckText = `🎲 เกมนี้ดวงลูกเต๋าไม่ค่อยเข้าข้างเท่าไร ได้ของจากการทอย ${M.actualDrops} ชิ้น (ต่ำกว่าค่าเฉลี่ยที่คาดไว้ ~${Math.round(M.expectedPips)} ชิ้น)${momWon ? ' แต่แม่ยังพลิกกลับมาชนะได้ เก่งมาก!' : ''}`;
    } else {
      luckText = `🎲 ดวงลูกเต๋ามาตรฐานสมดุล ได้ของจากการทอย ${M.actualDrops} ชิ้น (ใกล้เคียงค่าเฉลี่ย ~${Math.round(M.expectedPips)} ชิ้น)`;
    }
    econNotes.push(luckText);
  }

  // --- 4. Strategy, Turning Point & Endgame ---
  const stratScore = Math.round(clamp(
    55 + (momWon ? 25 : (momVP >= 8 ? 14 : momVP >= 6 ? 6 : 0))
    + (s.longestRoad === 0 ? 10 : 0)
    + (s.largestArmy === 0 ? 10 : 0)
    + Math.min(10, M.devPlayed * 4)
    - (M.endedCouldBuild * 5),
    30, 100,
  ));

  // Detect turning point from vpSnap
  let turningPoint = '';
  const snaps = H.vpSnap;
  if (snaps.length >= 3) {
    let bestJump = 0, jumpTurn = 0, jumpPid = 0;
    for (let i = 1; i < snaps.length; i++) {
      const prev = snaps[i - 1], cur = snaps[i];
      for (let pid = 0; pid < 4; pid++) {
        const diff = cur.vps[pid] - prev.vps[pid];
        if (diff > bestJump) { bestJump = diff; jumpTurn = cur.turn; jumpPid = pid; }
      }
    }
    if (bestJump >= 2) {
      const jp = s.players[jumpPid];
      turningPoint = `⚡ <b>จุดเปลี่ยนสำคัญ (ตาที่ ${jumpTurn}):</b> ${jumpPid === 0 ? 'แม่วิ' : jp.name} พุ่งทีเดียว +${bestJump} แต้ม ทำให้รูปเกมเปลี่ยนชัดเจน`;
    }
  }

  const endNotes = [];
  if (turningPoint) endNotes.push(turningPoint);
  if (s.longestRoad === 0) endNotes.push(`🛤️ แม่ครองรางวัล <b>ถนนยาวสุด</b> (${s.roadLens[0]} เส้น, +2 แต้ม)`);
  else if (s.longestRoad !== null) endNotes.push(`🛤️ ${s.players[s.longestRoad].name} ครองถนนยาวสุด (${s.roadLens[s.longestRoad]} เส้น)`);
  if (s.largestArmy === 0) endNotes.push(`🛡️ แม่ครองรางวัล <b>ทหารมากสุด</b> (${mom.knights} นาย, +2 แต้ม)`);
  else if (s.largestArmy !== null) endNotes.push(`🛡️ ${s.players[s.largestArmy].name} ครองทหารมากสุด (${s.players[s.largestArmy].knights} นาย)`);

  if (isOver) {
    if (momWon) {
      const margin = momVP - G.totalVP(s, rankList[1].id);
      endNotes.push(`🏆 <b>สรุปจบเกม:</b> แม่ชนะในตาที่ ${s.turnNo} ด้วย ${momVP} แต้ม${margin >= 2 ? ` นำอันดับ 2 (${rankList[1].name}) ขาดถึง ${margin} แต้ม!` : ` เฉือนชนะ ${rankList[1].name} แบบสุดมันส์!`}`);
    } else {
      const gap = G.totalVP(s, winner.id) - momVP;
      const wCities = s.vOwner.filter(o => o && o.p === winner.id && o.type === 'city').length;
      const wHid = G.hiddenVP(s, winner.id);
      const reasons = [];
      if (wCities >= 2) reasons.push(`อัปเกรดเมือง ${wCities} แห่ง`);
      if (s.longestRoad === winner.id) reasons.push('ได้ถนนยาวสุด +2');
      if (s.largestArmy === winner.id) reasons.push('ได้ทหารมากสุด +2');
      if (wHid) reasons.push(`มีอนุสาวรีย์ซ่อนไว้ ${wHid} แต้ม`);
      const whyTxt = reasons.length ? ` เพราะ${reasons.join(' + ')}` : '';
      endNotes.push(`🏁 <b>สรุปจบเกม:</b> ${winner.name} ชนะในตาที่ ${s.turnNo}${whyTxt} — แม่ได้อันดับ ${momRank} (${momVP} แต้ม${gap <= 2 ? ', แพ้แค่นิดเดียวเอง!' : ''})`);
    }
  } else {
    endNotes.push(`⏱️ <b>สถานะปัจจุบัน (ตาที่ ${s.turnNo}):</b> แม่อยู่อันดับ ${momRank} (${momVP}/10 แต้ม) · ผู้นำตอนนี้คือ ${rankList[0].id === 0 ? 'แม่วิเอง!' : `${rankList[0].name} (${G.publicVP(s, rankList[0].id)} แต้ม)`}`);
  }

  // --- Overall Score, Grade & Playstyle ---
  const overall = Math.round(setupScore * 0.28 + expandScore * 0.28 + econScore * 0.22 + stratScore * 0.22);
  const grade = overall >= 86 ? 'S' : overall >= 75 ? 'A' : overall >= 62 ? 'B' : 'C';

  let style = { emo: '⚖️', name: 'สายสมดุล', desc: 'เล่นรอบด้าน ทั้งสร้างบ้าน เมือง และแลกของอย่างพอดี' };
  if (counts.cities >= 2 && counts.cities >= counts.houses) {
    style = { emo: '🏰', name: 'สายสร้างเมือง', desc: 'เน้นอัปเกรดเมืองใหญ่ ปั๊มทรัพยากรคูณสอง' };
  } else if (s.longestRoad === 0 || counts.roads >= 7) {
    style = { emo: '🛤️', name: 'สายขยายอาณาจักร', desc: 'ชอบเดินถนนเปิดพื้นที่ คุมเส้นทางยาว' };
  } else if (totalTrades >= 4) {
    style = { emo: '🤝', name: 'นักเจรจาตัวยง', desc: 'เก่งเรื่องแลกเปลี่ยน หมุนของให้ได้สิ่งที่ต้องการไว' };
  } else if (M.devBought >= 3 || s.largestArmy === 0) {
    style = { emo: '⭐', name: 'สายของพิเศษ', desc: 'ใช้ทหารและของพิเศษพลิกจังหวะเกมได้ดี' };
  }

  // --- Narrative Overview (เล่าภาพรวมทั้งเกม) ---
  const startAdj = setupScore >= 82 ? 'เปิดเกมได้สวยมากจากการวางบ้านจุดทำเลทอง'
    : setupScore >= 65 ? 'เปิดเกมได้มั่นคง วางบ้านได้ทรัพยากรพอหมุนเวียน'
      : 'เปิดเกมค่อนข้างท้าทายเพราะจุดวางบ้านเริ่มต้นได้โอกาสออกไม่สูงนัก';
  const midAdj = counts.cities >= 2
    ? 'ช่วงกลางเกมเร่งเครื่องด้วยการอัปเกรดเป็นเมืองใหญ่ได้ทันใจ'
    : totalTrades >= 3
      ? 'ช่วงกลางเกมใช้การแลกของช่วยเติมส่วนที่ขาดได้คล่อง'
      : counts.roads >= 6
        ? 'ช่วงกลางเกมเน้นขยายถนนเปิดพื้นที่สร้างบ้านใหม่'
        : 'ช่วงกลางเกมค่อย ๆ สะสมทรัพยากรและสร้างทีละขั้น';
  const endAdj = isOver
    ? (momWon
      ? `จนปิดเกมคว้าชัยชนะ ${momVP} แต้มได้สำเร็จในตาที่ ${s.turnNo}!`
      : `แม้ท้ายเกม ${winner.name} จะเข้าเส้นชัยไปก่อน แต่แม่ทำไปได้ถึง ${momVP} แต้ม`)
    : `ตอนนี้ผ่านมา ${s.turnNo} ตา แม่สะสมไปแล้ว ${momVP} แต้ม กำลังลุ้นชิง 10 แต้มอยู่`;
  const overview = `เกมนี้แม่เล่นสไตล์ <b>${style.name}</b> — ${startAdj} ${midAdj} ${endAdj}`;

  // --- Personalized AI Tips (2-3 concrete tips) ---
  const tips = [];
  if (momSetup.length >= 2 && !hasRed) {
    tips.push('🎯 <b>วางบ้านต้นเกม:</b> ตาหน้าลองเล็งจุดที่ติดเลขแดง <b>6 หรือ 8</b> อย่างน้อย 1 จุด จะช่วยให้ของเข้ามือสม่ำเสมอขึ้นมาก');
  } else if (missingStart.length >= 2) {
    tips.push(`🎯 <b>กระจายทรัพยากร:</b> บ้าน 2 หลังแรกควรเก็บให้ครบอย่างน้อย 4 อย่าง โดยเฉพาะ 🌾 ข้าว กับ 🪵 ไม้ ที่ใช้สร้างแทบทุกอย่าง`);
  }
  if (M.discards >= 2 || M.endedOver7 >= 2) {
    tips.push('🛡️ <b>ระวังถือของเกิน 7 ชิ้น:</b> ถ้าของในมือใกล้ครบ 8 ชิ้น ลองสร้างถนน ซื้อของพิเศษ หรือแลกธนาคารก่อนจบตา เพื่อไม่ให้เสียของฟรีตอนโจรมา');
  }
  if (counts.cities === 0 && s.turnNo >= 18) {
    tips.push('🏰 <b>รีบขึ้นเมืองแรก:</b> การอัปเกรดบ้านบนเลข 6, 8, 5 หรือ 9 เป็นเมือง (🌾🌾🪨🪨🪨) จะทำให้ได้ของทีละ 2 ชิ้น เร่งแต้มช่วงท้ายเร็วมาก');
  }
  if (totalTrades === 0 && s.turnNo >= 12) {
    tips.push('🤝 <b>ใช้ปุ่มแลกให้คุ้ม:</b> ถ้าขาดของแค่ 1 ชิ้น กดปุ่มแลกแล้วเลือกทางลัด "อยากสร้างอะไร" ระบบจะจัดของแลกให้ทันที');
  }
  if (M.robberBlocks >= 3 && M.devBought === 0) {
    tips.push('⭐ <b>ซื้อของพิเศษไว้ไล่โจร:</b> ถ้าโดนโจรมาลงบ่อย การซื้อของพิเศษลุ้น 🛡️ ทหาร จะช่วยไล่โจรออกก่อนทอยเต๋าและเก็บแต้มทหารมากสุดได้');
  }
  if (tips.length === 0) {
    tips.push('🌟 <b>ฟอร์มดีมากแล้ว!</b> ลองปรับความเก่งบอทเป็นระดับ "เก่ง" หรือท้าชิงรางวัลถนนยาวสุด + ทหารมากสุดพร้อมกันดูนะ');
  }

  return {
    isOver,
    overall,
    grade,
    style,
    overview,
    pillars: [
      { emo: '🏠', name: 'วางบ้านเริ่มต้น', score: setupScore },
      { emo: '🏗️', name: 'การขยายและสร้าง', score: expandScore },
      { emo: '🤝', name: 'แลกของ & บริหารมือ', score: econScore },
      { emo: '🎯', name: 'กลยุทธ์และจังหวะ', score: stratScore },
    ],
    setupNotes,
    midNotes,
    econNotes,
    endNotes,
    tips: tips.slice(0, 3),
    vpSnap: snaps,
    prodNow,
  };
}

// ---------- HTML renderer for the AI Review modal ----------
function renderVpChart(s, snaps) {
  if (!snaps || snaps.length < 2) return '';
  const maxTurn = Math.max(1, snaps[snaps.length - 1].turn);
  const W = 320, H = 110, padL = 22, padR = 10, padT = 10, padB = 20;
  const xOf = t => padL + (t / maxTurn) * (W - padL - padR);
  const yOf = vp => padT + (1 - Math.min(10, vp) / 10) * (H - padT - padB);

  const grid = [2, 5, 8, 10].map(v =>
    `<line x1="${padL}" y1="${yOf(v)}" x2="${W - padR}" y2="${yOf(v)}" stroke="#e6dcc6" stroke-dasharray="3 3"/>`
    + `<text x="2" y="${yOf(v) + 4}" font-size="9" fill="#6b5a42" font-weight="700">${v}</text>`).join('');

  const lines = s.players.map(p => {
    const pts = snaps.map(sn => `${xOf(sn.turn).toFixed(1)},${yOf(sn.vps[p.id]).toFixed(1)}`).join(' ');
    const stroke = p.color === '#f4f4f4' ? '#666' : p.color;
    const width = p.id === 0 ? 3.5 : 2;
    return `<polyline fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="round" points="${pts}"/>`;
  }).join('');

  const legend = s.players.map(p => {
    const stroke = p.color === '#f4f4f4' ? '#666' : p.color;
    return `<span class="rv-leg"><i style="background:${stroke}"></i>${p.name}</span>`;
  }).join('');

  return `<div class="rv-sec"><div class="rv-h">📈 กราฟแต้มตลอดเกม</div>
    <svg class="rv-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${grid}${lines}
      <text x="${padL}" y="${H - 4}" font-size="9" fill="#6b5a42">ตา 1</text>
      <text x="${W - padR - 26}" y="${H - 4}" font-size="9" fill="#6b5a42">ตา ${maxTurn}</text>
    </svg>
    <div class="rv-legs">${legend}</div></div>`;
}

export function renderReviewHTML(s) {
  const rv = analyzeGame(s);
  const gradeColor = rv.grade === 'S' ? '#d48806' : rv.grade === 'A' ? '#2fa043' : rv.grade === 'B' ? '#1f5fd6' : '#8e44ad';
  const title = rv.isOver ? '🤖 AI รีวิวการเล่นของแม่' : '🤖 AI วิเคราะห์เกมตอนนี้';

  const pillarsHtml = rv.pillars.map(p =>
    `<div class="rv-bar-row"><span class="rv-bar-lbl">${p.emo} ${p.name}</span>`
    + `<div class="rv-bar-bg"><div class="rv-bar-fill" style="width:${p.score}%"></div></div>`
    + `<b>${p.score}</b></div>`).join('');

  const list = arr => arr.map(t => `<p class="rv-p">• ${t}</p>`).join('');

  return `<div class="row"><h2 style="margin:0;flex:1">${title}</h2><button class="btn" data-a="close">✖ ปิด</button></div>
    <div class="rv-hero">
      <div class="rv-grade" style="background:${gradeColor}"><span>เกรด</span><b>${rv.grade}</b><small>${rv.overall}/100</small></div>
      <div class="rv-summary">
        <div class="rv-style">${rv.style.emo} สไตล์: <b>${rv.style.name}</b></div>
        <p class="rv-ov">${rv.overview}</p>
      </div>
    </div>
    <div class="rv-sec">${pillarsHtml}</div>
    <div class="rv-sec"><div class="rv-h">🏠 1. การวางบ้านเริ่มต้น</div>${list(rv.setupNotes)}</div>
    <div class="rv-sec"><div class="rv-h">🏗️ 2. การขยายอาณาจักร & สร้างเมือง</div>${list(rv.midNotes)}</div>
    <div class="rv-sec"><div class="rv-h">🤝 3. การแลกของ โจร และดวงลูกเต๋า</div>${list(rv.econNotes)}</div>
    ${renderVpChart(s, rv.vpSnap)}
    <div class="rv-sec"><div class="rv-h">🏁 4. จุดเปลี่ยนและภาพรวมช่วงท้าย</div>${list(rv.endNotes)}</div>
    <div class="rv-sec rv-tips"><div class="rv-h">💡 คำแนะนำจากโค้ช AI สำหรับตาหน้า</div>${list(rv.tips)}</div>
    <div class="row end gap" style="margin-top:.6rem">
      ${rv.isOver ? '<button class="btn" data-a="backOver">↩️ กลับหน้าสรุป</button><button class="btn ok big2" data-a="again">🔄 เล่นอีกครั้ง</button>' : '<button class="btn ok big2" data-a="close">✔ เข้าใจแล้ว</button>'}
    </div>`;
}
