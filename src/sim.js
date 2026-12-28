/*
 * Boxkick Rugby — live pitch simulation (no DOM).
 *
 * 30 players with real positions and speeds. The ball is carried, passed, kicked
 * or loose. The game slows to a crawl whenever YOU have a decision; the world
 * keeps creeping forward so the picture you are reading is the real one.
 *
 * Coordinates: x = metres from your try line (0) to theirs (100). y = 0..70 across.
 * You attack towards +x. "Left" for your attackers is towards y = 0.
 *
 * Defence model (see DESIGN.md):
 *  - A connected WALL, not a swarm. Guard + bodyguard either side of the ruck,
 *    then the line spaces out (tight near the ball, wider out), plus 0-2 deep.
 *  - Numbers are matched to the attackers on each side of the ruck.
 *  - Inactive defenders FOLD round the back of the ruck, never through it.
 *  - Defenders caught offside at a ruck must retreat before they can tackle.
 *  - When the ball is played the line moves up together (rush = fast, drift =
 *    slower and slides outward on the inside shoulder of its man).
 *  - Only the nearest 1-2 defenders attack the ball carrier. Everyone else
 *    holds their spacing. Beaten defenders turn and chase or scramble back.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Sim = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- utils ----------
  function makeRng(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const hyp = Math.hypot;
  const sgn = (v) => (v < 0 ? -1 : 1);
  const sig = (z) => 1 / (1 + Math.exp(-z));

  // Goal kicking: what matters is the ANGLE the posts make from the kick spot (5.6m apart),
  // plus distance. Near the touchline the posts look narrow, so stepping back helps — up to a point.
  function kickLogit(x, y) {
    const back = Math.max(0.5, 100 - x);
    const theta = Math.abs(Math.atan2(37.8 - y, back) - Math.atan2(32.2 - y, back)) * 180 / Math.PI;
    const D = hyp(back, y - 35);
    return -1.3 + 0.42 * theta - 0.03 * D;
  }
  function goalProbSpot(x, y) { return clamp(sig(kickLogit(x, y)), 0.02, 0.97); }
  function goalProb(x, y, drop) { return clamp(sig(kickLogit(x, y) - (drop ? 1.1 : 0)), 0.02, 0.97); }
  // Best distance back along the line through y (conversion: from the try line; penalty: from the mark)
  function bestBack(y, minBack) {
    let best = minBack, bp = -1;
    for (let b = minBack; b <= 50; b += 0.5) { const p = goalProbSpot(100 - b, y); if (p > bp) { bp = p; best = b; } }
    return best;
  }
  function convProb(y) { return goalProbSpot(100 - bestBack(y, 5), y); }

  // Defensive formations. lineSpeed m/s, driftK = how far the line slides with the ball, inside = shoulder
  // offset on your man, edgeRush / innerRush = metres further up for the outside (k>=3) / inside (k<=1) men,
  // jamIn = extra metres the outside men come in on their man (up-and-in).
  const DEF_SYSTEMS = {
    drift: { name: 'DRIFT', lineSpeed: 3.0, driftK: 0.55, inside: 0.9, edgeRush: 0, innerRush: 0, jamIn: 0,
      info: 'Slide out and use the touchline as an extra man. Patient and safe; gives up the gain line.' },
    rush: { name: 'BLITZ', lineSpeed: 5.6, driftK: 0.2, inside: 0.3, edgeRush: 1, innerRush: 0, jamIn: 0,
      info: 'The whole line shoots up on the pass. Kills time and space; one man out of sync opens a hole; kicks in behind hurt.' },
    hybrid: { name: 'RUSH & FOLD', lineSpeed: 4.0, driftK: 0.5, inside: 0.7, edgeRush: 0, innerRush: 2.5, jamIn: 0,
      info: 'Inside men rush the first receivers, outside men drift to cover width.' },
    umbrella: { name: 'UMBRELLA', lineSpeed: 3.2, driftK: 0.35, inside: 0.6, edgeRush: 3.5, innerRush: 0, jamIn: 0,
      info: 'Edges come up first, outside-in: forces the ball back inside. Vulnerable to inside balls and switches.' },
    jam: { name: 'UP & IN', lineSpeed: 3.6, driftK: 0.15, inside: 0.6, edgeRush: 2, innerRush: 0, jamIn: 2.5,
      info: 'Outside men shoot in on the man one in from the edge to kill the wide pass. Leaves space out wide.' },
    hold: { name: 'HOLD', lineSpeed: 1.8, driftK: 0.4, inside: 0.6, edgeRush: 0, innerRush: 0, jamIn: 0, info: '' },
  };
  const DEF_FORMS = ['drift', 'rush', 'hybrid', 'umbrella', 'jam'];
  const AGGR_SPEED = { passive: 0.65, balanced: 1, aggressive: 1.3 };
  const sysOf = (w) => {
    if (w.userDefending) return DEF_SYSTEMS[w.dcall.sys] || DEF_SYSTEMS.drift;
    // once they've read you, they change system to kill it
    const sys = threat(w, 'wide') >= 0.6 ? 'jam' : threat(w, 'close') >= 0.6 ? 'hybrid' : w.opp.sys;
    return DEF_SYSTEMS[sys] || DEF_SYSTEMS.drift;
  };
  // Attacking formations (forward shapes), named the way coaches do: groups of forwards across the field.
  const ATK_FORMS = {
    '1331': { name: '1-3-3-1', info: 'A pod of three either side of the ruck, a forward on each edge. Balanced: carries both sides, width with the backs.' },
    '242': { name: '2-4-2', info: 'One pod of four off the ruck (three plus a decoy), two forwards on each edge. Backs link the two: wide fast, fewer rucks.' },
    '332': { name: '3-3-2', info: 'Two pods of three and a pair on the open edge, all to the open side. Compact and quick to re-form.' },
    '1322': { name: '1-3-2-2', info: 'A lone forward on the blind side, a pod of three, then two pairs going wide. Threatens both sides.' },
    tight: { name: 'TIGHT', info: 'All the forwards in close pods either side of the ruck. Pick-and-go and short carries near the line.' },
  };
  const ATK_ORDER = ['1331', '242', '332', '1322', 'tight'];

  // ---------- world ----------
  // Positional profiles (0-1 skills; spd = top speed m/s, acc = m/s^2). Forwards are bigger and slower,
  // backs quicker; within each unit the jobs differ: props scrummage, the 2 throws and jackals, locks jump,
  // 6/7 tackle and poach, the 8 carries; 9/10 pass and kick, wings fly, 12 crashes, 13 steps, 15 kicks and covers.
  const PROFILE = {
    1:  { spd: 6.1, acc: 5.4, power: 0.85, evade: 0.12, tackle: 0.66, hands: 0.45, kick: 0.10, jackal: 0.30 },
    2:  { spd: 6.6, acc: 6.0, power: 0.78, evade: 0.22, tackle: 0.72, hands: 0.60, kick: 0.12, jackal: 0.70 },
    3:  { spd: 6.0, acc: 5.3, power: 0.88, evade: 0.10, tackle: 0.66, hands: 0.42, kick: 0.08, jackal: 0.30 },
    4:  { spd: 6.5, acc: 5.6, power: 0.80, evade: 0.15, tackle: 0.72, hands: 0.55, kick: 0.10, jackal: 0.35 },
    5:  { spd: 6.5, acc: 5.6, power: 0.80, evade: 0.15, tackle: 0.72, hands: 0.55, kick: 0.10, jackal: 0.35 },
    6:  { spd: 6.9, acc: 6.4, power: 0.75, evade: 0.30, tackle: 0.86, hands: 0.58, kick: 0.15, jackal: 0.70 },
    7:  { spd: 7.1, acc: 6.8, power: 0.65, evade: 0.35, tackle: 0.86, hands: 0.62, kick: 0.15, jackal: 0.92 },
    8:  { spd: 7.0, acc: 6.4, power: 0.85, evade: 0.35, tackle: 0.76, hands: 0.62, kick: 0.15, jackal: 0.55 },
    9:  { spd: 8.0, acc: 7.6, power: 0.30, evade: 0.70, tackle: 0.60, hands: 0.95, kick: 0.78, jackal: 0.40 },
    10: { spd: 8.2, acc: 7.4, power: 0.38, evade: 0.70, tackle: 0.58, hands: 0.95, kick: 0.95, jackal: 0.20 },
    11: { spd: 9.1, acc: 8.0, power: 0.50, evade: 0.85, tackle: 0.62, hands: 0.70, kick: 0.40, jackal: 0.20 },
    12: { spd: 8.3, acc: 7.2, power: 0.72, evade: 0.50, tackle: 0.82, hands: 0.80, kick: 0.60, jackal: 0.40 },
    13: { spd: 8.6, acc: 7.6, power: 0.60, evade: 0.72, tackle: 0.76, hands: 0.80, kick: 0.45, jackal: 0.30 },
    14: { spd: 9.1, acc: 8.0, power: 0.50, evade: 0.85, tackle: 0.62, hands: 0.70, kick: 0.40, jackal: 0.20 },
    15: { spd: 8.8, acc: 7.8, power: 0.50, evade: 0.75, tackle: 0.66, hands: 0.82, kick: 0.86, jackal: 0.20 },
  };
  function setAttackForm(w, side, f) { if (ATK_FORMS[f] && w.form) { w.form[side] = f; return true; } return false; }
  function createWorld(opts = {}) {
    const rng = makeRng(opts.seed != null ? opts.seed : Math.floor(Math.random() * 1e9));
    const str = opts.oppStrength != null ? opts.oppStrength : 0.5;
    const w = {
      rng, t: 0, players: [], A: [], D: [],
      ball: { state: 'dead', holder: -1, x: 50, y: 35, h: 0 },
      mode: 'idle', ruck: null, sp: null, maul: null,
      dir: 1, Lx: 50, refY: 35, tPlay: 0,
      pending: null, carrier: null, script: null, queuedRuns: null,
      advantage: null, stop: null, events: [],
      opp: {
        tackle: 0.7 + 0.2 * str, jackal: 0.12 + 0.25 * str, fold: 0.85 + 0.3 * str,
        sys: DEF_FORMS[Math.floor(rng() * (str > 0.6 ? 5 : 3))] || 'drift', // their defensive formation; stays put
      },
      fatigue: 0, phase: 0, clockRed: false,
      gas: { us: 100, them: 100 }, // each side's defensive energy: every metre, tackle and contest costs; comes back slowly
      userDefending: false, dpending: null, queued: null,
      dcall: { sys: 'drift', form: 'drift', aggr: 'balanced', compete: false, shift: 0, bf: 0 },
      form: { us: '1331', them: ['1331', '242', '332', '1322'][Math.floor(rng() * 4)] }, // attacking formations
      stats: { lineBreaks: 0, tacklesBeaten: 0, rucks: 0, ruckTime: 0, passes: 0, knockOns: 0, intercepts: 0, offloads: 0,
        dTackles: 0, dMissed: 0, dTurnovers: 0, dIntercepts: 0, dRucks: 0 },
      lastRuckSpeed: 0,
    };
    for (let team of ['A', 'D']) {
      for (let n = 1; n <= 15; n++) {
        const fwd = n <= 8;
        const p = {
          id: w.players.length, team, num: n, fwd,
          x: 50, y: 35, vx: 0, vy: 0, tx: 50, ty: 35, spd: 0,
          maxV: PROFILE[n].spd + (rng() - 0.5) * 0.4,
          ...Object.fromEntries(['acc', 'power', 'evade', 'tackle', 'hands', 'kick', 'jackal'].map((k) => [k, PROFILE[n][k]])),
          ground: 0, bound: false, lock: null, run: null, retreat: false, role: '', slotX: 0, slotY: 0,
        };
        w.players.push(p);
        (team === 'A' ? w.A : w.D).push(p);
      }
    }
    return w;
  }

  const byNum = (list, n) => list.find((p) => p.num === n);
  const free = (p) => p.ground <= 0 && !p.bound && !p.lock;
  function holder(w) { return w.ball.state === 'held' ? w.players[w.ball.holder] : null; }
  function say(w, text, tone = 'neutral') { w.events.push({ text, tone }); }
  function openDirAt(y) { return y < 35 ? 1 : -1; }
  function wingNums(d) { return { open: d > 0 ? 14 : 11, blind: d > 0 ? 11 : 14 }; }

  // ---------- shapes ----------
  // Attack: pods + backline relative to the ruck (or set-piece delivery point).
  function attackShape(w, rx, ry, d) {
    const openTouch = d > 0 ? 68 : 2, shortTouch = d > 0 ? 2 : 68;
    const openW = Math.abs(openTouch - ry), shortW = Math.abs(ry - shortTouch);
    const sc = clamp((openW - 4) / 32, 0.35, 1);
    const Y = (off) => clamp(ry + d * off, 1.5, 68.5);
    const wings = wingNums(d);
    const back = {
      10: [rx - 7, Y(9 * sc + 1)],
      12: [rx - 8.5, Y(16 * sc + 1)],
      13: [rx - 10, Y(23 * sc + 1)],
      15: [rx - 13.5, Y(19 * sc)],
    };
    back[wings.open] = [rx - 10.5, openW > 26 ? openTouch - d * 4 : Y(openW - 3)];
    back[wings.blind] = [rx - 6.5, clamp(ry - d * Math.max(3, Math.min(13, shortW - 4)), 1.5, 68.5)];
    // forward slots in priority order (the first ones fill first: some of the pack is always in the ruck)
    let form = (w.form && (w.userDefending ? w.form.them : w.form.us)) || '1331';
    if (w.userDefending && rx > 92) form = 'tight'; // their pack goes tight on your line
    const B = (off) => clamp(ry - d * off, 1.5, 68.5);
    const edge = (spare) => Y(Math.max(6, Math.min(openW - 6, 26 * sc + 2) - spare));
    const fSlots = [];
    const pod = (dx, lat, n, gap = 1.3) => { for (let i = 0; i < n; i++) fSlots.push([rx - dx, lat + (i - (n - 1) / 2) * gap * d]); };
    if (form === '242') {
      pod(3.5, Y(4.5), 3); fSlots.push([rx - 6.5, Y(8)]); // the pod and its decoy runner
      pod(4.5, edge(0), 2, 2); pod(4, shortW > 9 ? B(Math.min(9, shortW - 3)) : Y(12 * sc + 2), 2, 2);
      back[10][1] = Y(7 * sc + 1); back[12][1] = Y(13 * sc + 1); // backs link pod to edge
    } else if (form === '332') {
      pod(3.5, Y(4.5), 3); pod(4, Y(11 * sc + 1), 3); pod(4.5, edge(0), 2, 2);
    } else if (form === '1322') {
      pod(3.5, Y(4.5), 3); fSlots.push([rx - 3.5, B(Math.max(2.5, Math.min(6, shortW - 3)))]);
      pod(4, Y(11 * sc + 1), 2, 1.6); pod(4.5, edge(0), 2, 2);
    } else if (form === 'tight') {
      pod(2.5, Y(2.8), 3, 1.2); pod(2.5, B(Math.max(2, Math.min(2.8, shortW - 2))), 3, 1.2); fSlots.push([rx - 4, Y(6)], [rx - 4, B(Math.min(6, Math.max(2, shortW - 2)))]);
    } else { // 1-3-3-1
      pod(3.5, Y(4.5), 3); pod(4.5, Y(14 * sc + 1), 3);
      fSlots.push([rx - 4.5, edge(0)]);
      fSlots.push([rx - 3.5, shortW > 9 ? B(Math.min(9, shortW - 4)) : Y(20 * sc + 2)]);
    }
    for (const sl of fSlots) sl[1] = clamp(sl[1], 1.5, 68.5);
    // a backward DIAGONAL: every pod / man further from the ruck stands deeper than the one inside him
    // (about 1.5-2m deeper per 5m across), so the line can run onto the ball one after another
    if (form !== 'tight') for (const sl of fSlots) { const lat = Math.abs(sl[1] - ry); sl[0] = rx - clamp(2.8 + lat * 0.3, 3, 8.5); }
    for (const n in back) { if (+n === 15) continue; const lat = Math.abs(back[n][1] - ry); back[n][0] = Math.min(back[n][0], rx - clamp(5.5 + lat * 0.3, 6.5, 14)); }
    for (const p of w.A) {
      if (p.bound || p.run || p.lock || p.role === 'toRuck') continue;
      if (!p.fwd && back[p.num]) { p.slotX = back[p.num][0]; p.slotY = back[p.num][1]; p.role = 'back'; }
      if (p.num === 9) { p.slotX = rx - 1.2; p.slotY = ry; p.role = '9'; }
    }
    const fwds = w.A.filter((p) => p.fwd && !p.bound && !p.run && !p.lock && p.id !== w.halfback && p.role !== 'toRuck');
    const used = new Set();
    for (const s of fSlots) {
      let best = null, bd = 1e9;
      for (const p of fwds) { if (used.has(p.id)) continue; const dd = hyp(p.x - s[0], p.y - s[1]); if (dd < bd) { bd = dd; best = p; } }
      if (best) { used.add(best.id); best.slotX = s[0]; best.slotY = s[1]; best.role = 'pod'; }
    }
    fwds.forEach((p) => { if (!used.has(p.id)) { p.slotX = rx - 6; p.slotY = Y(8); p.role = 'pod'; } });
    w.attRef = { x: rx, y: ry };
  }

  // Defence: a connected line matched to attackers each side, plus backfield.
  function defenceShape(w, Lx, ry, d, opts = {}) {
    const avail = w.D.filter((p) => !p.bound && !p.lock && p.role !== 'toRuck');
    const ax = Lx - 1;
    let bf = ax < 50 ? 2 : ax < 82 ? 1 : 0;
    if (opts.bf != null) bf = opts.bf;
    if (w.userDefending && w.dcall.bf) bf = w.dcall.bf;
    if (!w.userDefending && ((threat(w, 'kickin') >= 0.5 && ax < 85) || (threat(w, 'k5022') >= 0.5 && ax < 52))) bf = Math.max(bf, 2); // they keep men back
    const openTouch = d > 0 ? 70 : 0, shortTouch = d > 0 ? 0 : 70;
    const openW = Math.abs(openTouch - ry), shortW = Math.abs(ry - shortTouch);
    // backfield: full-back, then the wing on the attack's blind side
    const bfPlayers = [];
    const prefer = [15, ...(d > 0 ? [11, 14] : [14, 11]), 10];
    for (const n of prefer) { if (bfPlayers.length >= bf) break; const p = byNum(avail, n); if (p) bfPlayers.push(p); }
    const deep = ax < 50 ? 22 : ax < 78 ? 15 : 9;
    bfPlayers.forEach((p, i) => {
      p.role = 'bf';
      p.slotX = Math.min(Lx + deep - i * 5, 108);
      p.slotY = i === 1 && !w.userDefending && threat(w, 'k5022') >= 0.5 && ax < 52 ? (ry < 35 ? 7 : 63) : i === 0 ? 35 + (ry - 35) * 0.3 : shortW > 12 ? ry - d * Math.min(shortW - 6, 14) : ry + d * Math.min(openW * 0.7, 26);
    });
    const front = avail.filter((p) => !bfPlayers.includes(p));
    // count attackers each side
    let aOpen = 0, aBlind = 0;
    for (const a of w.A) { if (a.bound || a.lock || a.ground > 0 || a.id === w.halfback) continue; if ((a.y - ry) * d >= 0) aOpen++; else aBlind++; }
    const nF = front.length;
    let nBlind = Math.round((nF * aBlind) / Math.max(1, aOpen + aBlind));
    nBlind = clamp(nBlind, shortW > 7 ? 2 : 1, Math.max(1, nF - 3));
    // set piece: the packs guard the scrum/lineout, so the backs match their backs man for man
    if (opts.sp) nBlind = clamp(aBlind, shortW > 7 ? 1 : 0, Math.max(0, nF - 3));
    if (!w.userDefending) { const tb = threat(w, 'blind'); if (tb >= 0.5) nBlind = clamp(nBlind + (tb >= 0.8 ? 2 : 1), 1, Math.max(1, nF - 3)); } // extra men on the short side
    if (w.userDefending && w.dcall.shift) nBlind = clamp(nBlind + (w.dcall.shift === d ? -2 : 2), 1, Math.max(1, nF - 3));
    const nOpen = nF - nBlind;
    const slots = [];
    const side = (s, n, W) => {
      const far = Math.max(3, W - 5);
      const first = opts.sp ? Math.min(5, far) : 1.5;
      // set piece: mark THEIR backs man for man, on the inside shoulder (sorted from the scrum outwards)
      const marks = opts.sp ? w.A.filter((a) => !a.fwd && !a.lock && a.id !== w.halfback && (a.y - ry) * s > 0.5).map((a) => (a.y - ry) * s).sort((a, b) => a - b) : [];
      for (let k = 0; k < n; k++) {
        let off = n === 1 ? first : first + (far - first) * Math.pow(k / (n - 1), opts.sp ? 1.0 : 1.35);
        if (k < marks.length) off = Math.max(1.5, marks[k] - 1);
        else off = Math.min(off, 1.5 + k * 11);
        slots.push({ x: Lx + 0.4 + (w.opp.sys === 'drift' ? 0.12 * k : 0), y: clamp(ry + s * off, 1, 69), k, s });
      }
    };
    side(d, nOpen, openW);
    side(-d, nBlind, shortW);
    slots.sort((a, b) => a.y - b.y);
    front.sort((a, b) => a.y - b.y);
    front.forEach((p, i) => {
      const s = slots[i];
      p.role = s.k === 0 && !opts.sp ? 'guard' : 'line';
      p.slotX = s.x; p.slotY = s.y; p.slotK = s.k; p.slotS = s.s;
      p.shooter = false;
    });
    // just after a scrum: their 9 and the blind-side flanker take the short side, the 15 shades over if it's loaded
    const SC = w.spCover;
    if (SC && w.t < SC.until) {
      const bs = SC.bs, wB = Math.abs((bs > 0 ? 70 : 0) - SC.y);
      const D9 = byNum(w.D, 9), fl = w.D.filter((q) => (q.num === 6 || q.num === 7) && !q.bound).sort((a, c) => (c.y - a.y) * bs - (a.y - c.y) * 0)[0];
      if (D9 && !D9.bound) { D9.role = 'line'; D9.slotX = SC.x + 2; D9.slotY = clamp(SC.y + bs * Math.min(7, wB - 3), 2, 68); D9.slotK = 1; D9.slotS = bs; }
      if (fl) { fl.role = 'line'; fl.slotX = SC.x + 2.5; fl.slotY = clamp(SC.y + bs * 3, 2, 68); fl.slotK = 0; fl.slotS = bs; }
      const blindA = w.A.filter((q) => !q.fwd && (q.y - SC.y) * bs > 3).length;
      const fb = byNum(w.D, 15);
      if (blindA >= 2 && fb && fb.role === 'bf') fb.slotY = clamp(lerp(fb.slotY, SC.y + bs * 14, 0.6), 4, 66);
    }
    w.Lx = Lx; w.refY = ry; w.dir = d;
  }

  // ---------- movement ----------
  function moveTo(p, x, y, frac, through) { p.tx = x; p.ty = clamp(y, -1, 71); p.spd = p.maxV * frac; p.through = !!through; }
  function integrate(w, dt) {
    for (const p of w.players) {
      if (p.ground > 0) { p.ground -= dt; p.vx *= 0.8; p.vy *= 0.8; continue; }
      if (p.bound) { p.vx = 0; p.vy = 0; continue; }
      const dx = p.tx - p.x, dy = p.ty - p.y, d = hyp(dx, dy);
      let maxV = p.spd * (p.team === 'A' && p.fwd ? 1 - w.fatigue * 0.2 : 1);
      // a tired defence is a slow defence; INTENSITY (hold Space on defence) buys speed with gas
      if (p.chipSlow && w.t < p.chipSlow) maxV *= 0.88; // chipper has to get round the man he kicked over
      if (p.team === 'D') { maxV *= 0.88 + 0.12 * (p.stam != null ? p.stam : 100) / 100; if (w.intense && w.userDefending) maxV *= 1.14; } // his own legs
      const want = d > 0.05 ? (p.through ? maxV : Math.min(maxV, d * 2.5)) : 0;
      const dvx = (d > 0.05 ? (dx / d) * want : 0) - p.vx, dvy = (d > 0.05 ? (dy / d) * want : 0) - p.vy;
      const dv = hyp(dvx, dvy), acc = (p.acc || 7) * dt;
      if (dv > acc) { p.vx += (dvx / dv) * acc; p.vy += (dvy / dv) * acc; } else { p.vx += dvx; p.vy += dvy; }
      p.x += p.vx * dt; p.y += p.vy * dt;
    }
  }

  // ---------- AI ----------
  function focusPoint(w) {
    const b = w.ball;
    if (b.state === 'held') return { x: b.x, y: b.y };
    if (b.state === 'air') return { x: b.air.to.x, y: b.air.to.y };
    return { x: b.x, y: b.y };
  }

  function redoDefence(w) {
    if (w.ruck || w.sp) defenceShape(w, w.Lx, w.refY, w.dir, w.sp ? { bf: 1, sp: true } : {});
  }

  function aiAttack(w) {
    const h = holder(w);
    const f = focusPoint(w);
    const inRuck = w.mode === 'ruck' || w.mode === 'set';
    const ref = w.attRef || { x: f.x, y: f.y };
    const shiftX = inRuck ? 0 : Math.max(0, f.x - ref.x) * 0.85;
    // nearest supporters to a running carrier
    let sup = [];
    if (h && h.team === 'A' && w.carrier && w.carrier.id === h.id && w.mode === 'play') {
      sup = w.A.filter((p) => p !== h && free(p) && !p.run && p.role !== 'chase')
        .sort((a, b) => hyp(a.x - h.x, a.y - h.y) - hyp(b.x - h.x, b.y - h.y)).slice(0, 2);
    }
    for (const p of w.A) {
      if (p.bound || p.lock) continue;
      if (h === p) continue;
      // receiver runs ONTO the ball, not to a stop at the catch point
      if (w.ball.state === 'air' && w.ball.air.kind === 'pass' && w.ball.air.target === p.id) {
        if (p.run && !p.run.active) p.run = null; // a pass is coming: forget the waiting run
        if (p.role === 'toRuck') p.role = '';
        // time the run: be at the catch point when the ball is, still moving
        const a = w.ball.air;
        const left = Math.max(0.05, a.t0 + a.dur - w.t);
        const dd = hyp(p.x - a.to.x, p.y - a.to.y);
        // hit it at pace: if he's too close to need a real run, he holds/drops back for a run-up, then goes
        const need = dd / left; // speed needed to arrive on time
        if (dd < 1.2) { const sp = hyp(p.vx, p.vy) || 1; moveTo(p, p.x + (p.vx / sp) * 2, p.y + (p.vy / sp) * 2, clamp(sp / p.maxV, 0.6, 1), true); }
        else moveTo(p, a.to.x, a.to.y, clamp(need / p.maxV, a.capped ? 0.5 : 0.85, 1), true); // attack the ball (or time it if he's close to flat)
        continue;
      }
      if (p.run && p.run.active) {
        const wp = p.run.pts[p.run.i];
        moveTo(p, wp[0], wp[1], 1);
        if (hyp(p.x - wp[0], p.y - wp[1]) < 1) { p.run.i++; if (p.run.i >= p.run.pts.length) p.run = null; }
        continue;
      }
      if (p.run && !p.run.active) { moveTo(p, p.x, p.y, 0.2); continue; }
      if (p.role === 'onsider') {
        const offs = w.A.filter((q) => q.kOff);
        if (!offs.length) p.role = w.chaseTo ? 'chase' : '';
        else {
          const mx = Math.max(...offs.map((q) => q.x)), my = offs.reduce((a, q) => a + q.y, 0) / offs.length;
          moveTo(p, mx + 2, lerp(p.y, my, 0.5), 1.05, true); continue; // sprint past them
        }
      }
      if (p.kOff) { moveTo(p, p.x - 1, p.y, 0.2); continue; } // offside from the kick: stand still / ease back, can't play
      if (p.role === 'toRuck' && w.ruck) {
        const s = p.bindSpot; moveTo(p, s[0], s[1], 1);
        continue;
      }
      if (p.role === 'chase' && w.chaseTo) {
        const b = w.ball;
        if (b.state === 'loose') moveTo(p, b.x + b.vx * 0.35, b.y + b.vy * 0.35, 1, true);
        else moveTo(p, w.chaseTo.x, w.chaseTo.y, 1, true);
        continue;
      }
      if (p.id === w.halfback && w.ruck && w.mode === 'ruck') { moveTo(p, w.ruck.base[0], w.ruck.base[1], 1); continue; }
      if (p.id === w.halfback && (w.mode === 'set' || w.mode === 'maul')) { if (w.maul) moveTo(p, w.maul.x - 3, w.maul.y, 0.6); continue; }
      if (p.role === '9' && !inRuck && f) { moveTo(p, f.x - 3.5, f.y - w.dir * 1.5, 0.9); continue; }
      const si = sup.indexOf(p);
      if (si >= 0) {
        const side = si === 0 ? -1 : 1;
        moveTo(p, h.x - 1.8 + h.vx * 0.45, h.y + side * 2.5 + h.vy * 0.45, 1);
        continue;
      }
      let tx = p.slotX + shiftX, ty = p.slotY;
      if (!inRuck && f) {
        // hold DEPTH: a staggered line behind the ball, deeper the further out you are (forwards flatter)
        const lat = Math.abs(ty - f.y);
        const depth = p.fwd ? clamp(2.5 + lat * 0.2, 2.5, 6) : clamp(3.5 + lat * 0.3, 3.5, 10); // the same backward diagonal in open play
        // and come ONTO it: when the ball is going forward the whole line runs with it at pace
        const pace = h && h.team === 'A' ? Math.max(0, h.vx) : w.ball.state === 'air' && w.ball.air.kind === 'pass' ? 5 : 0;
        if (pace > 2.5) {
          // aim where the ball will be in ~0.4s, minus your depth: you keep pace but never get flat or in front
          moveTo(p, f.x - depth, ty, clamp(pace / p.maxV + 0.05, 0.5, 0.95), true);
          continue;
        }
        tx = Math.min(tx, f.x - depth);
      }
      // at the ruck they HOLD their depth; the run starts on the 9's pass (below), not before
      moveTo(p, tx, ty, inRuck ? 0.85 : 0.75);
    }
    if (h && h.team === 'A') carrierAI(w, h);
  }

  function carrierAI(w, h) {
    // over the line with time: curve round in-goal towards the posts
    if (h.goPosts) { moveTo(h, Math.min(106, h.x + 3), 35, 0.85, true); return; }
    const pend = w.pending;
    if (pend && (pend.kind === 'ruck' || pend.kind === 'set')) { moveTo(h, h.x, h.y, 0.3); return; }
    const c = w.carrier;
    if (!c || c.id !== h.id) { moveTo(h, h.x + 6, h.y, 0.55); return; }
    if (c.pick) {
      // follow a line of waypoints if given (No. 8 swinging round the scrum), then the final target
      if (c.pts && c.wp < c.pts.length) {
        const q = c.pts[c.wp];
        if (hyp(h.x - q[0], h.y - q[1]) < 1.3) c.wp++;
        else { moveTo(h, q[0], q[1], 1, true); return; }
      }
      moveTo(h, c.px, c.py, 1, true); return;
    }
    if (c.mode === 'hold' && !(pend && pend.kind === 'break')) {
      const sp = hyp(h.vx, h.vy);
      moveTo(h, h.x + 8, h.y + h.vy * 0.4, clamp(sp / h.maxV, 0.6, 1), true); return;
    }
    // pick a lane: biggest gap in the wall ahead
    if (w.t >= (c.laneT || 0)) {
      c.laneT = w.t + 0.25;
      const span = c.mode === 'contact' ? 1 : c.burstUntil > w.t ? (h.fwd ? 5 : 9) : h.fwd ? 3 : 6;
      let best = h.y, bs = -1e9;
      for (let k = -span; k <= span; k += 1) {
        const ly = h.y + k;
        if (ly < 3 || ly > 67) continue;
        const px = h.x + 5;
        let md = 1e9;
        for (const d of w.D) { if (d.ground > 0 || d.retreat) continue; md = Math.min(md, hyp(d.x - px, d.y - ly)); }
        const s = Math.min(md, 12) - Math.abs(k) * 0.3;
        if (s > bs) { bs = s; best = ly; }
      }
      c.lane = best;
    }
    moveTo(h, h.x + 12, c.lane, c.burstUntil > w.t ? 1.18 : 1, true);
  }

  // Where should p run to meet the carrier h? (classic interception course)
  function intercept(p, h) {
    const rx = h.x - p.x, ry = h.y - p.y, vx = h.vx, vy = h.vy, s = p.maxV;
    const a = vx * vx + vy * vy - s * s, b = 2 * (rx * vx + ry * vy), c = rx * rx + ry * ry;
    let t = 0.4;
    if (Math.abs(a) < 1e-6) t = b < 0 ? -c / b : 0.4;
    else {
      const disc = b * b - 4 * a * c;
      if (disc >= 0) {
        const q = Math.sqrt(disc), ts = [(-b - q) / (2 * a), (-b + q) / (2 * a)].filter((v) => v > 0);
        if (ts.length) t = Math.min(...ts);
      }
    }
    t = clamp(t, 0, 2.5);
    return [h.x + vx * t, h.y + vy * t];
  }

  function aiDefence(w) {
    const sys = sysOf(w);
    const h = holder(w);
    const f = focusPoint(w);
    const inRuck = w.mode === 'ruck' || w.mode === 'set' || w.mode === 'maul';
    const ts = w.t - w.tPlay;
    const kickInAir = w.ball.state === 'air' && w.ball.air.kind !== 'pass' && w.ball.air.kind !== 'throw';
    const loose = w.ball.state === 'loose';
    // tacklers
    let tacklers = [];
    if (h && h.team === 'A' && !inRuck) {
      const cands = w.D.filter((p) => free(p) && !p.retreat).map((p) => ({ p, d: hyp(p.x - h.x, p.y - h.y) })).sort((a, b) => a.d - b.d);
      if (cands[0]) tacklers.push(cands[0].p);
      if (cands[1] && cands[1].d < Math.max(4, cands[0].d + 2.5)) tacklers.push(cands[1].p);
      // anyone square in the carrier's channel steps in; the rest hold the wall
      cands.forEach((c) => {
        const inChannel = Math.abs(c.p.y - h.y) < 4.5 && c.p.x > h.x - 0.5 && c.d < 9;
        if ((c.d < 2.5 || inChannel) && !tacklers.includes(c.p)) tacklers.push(c.p);
      });
    }
    // line state
    let frontX = 0, nFront = 0;
    for (const p of w.D) if ((p.role === 'line' || p.role === 'guard') && p.ground <= 0) { frontX += p.x; nFront++; }
    frontX = nFront ? frontX / nFront : w.Lx;
    // the user steers the whole line: → push up (U=1), ← sit back (U=-1)
    const C = w.userDefending ? w.ctrl : null;
    const U = C ? C.fwd || 0 : 0;
    const lsp = sys.lineSpeed * (w.userDefending ? AGGR_SPEED[w.dcall.aggr] || 1 : 1) * (U > 0 ? 1.6 : U < 0 ? 0.4 : 1);
    const lineX = Math.max(f.x + (U < 0 ? 4 : 1.2), w.Lx - lsp * Math.max(0, ts - 0.15));
    const lineSpd = U > 0 ? 1 : U < 0 ? 0.7 : 0.85;
    // pushing up with a pass in the air: the man nearest the receiver shoots up to steal
    if (U > 0 && w.ball.state === 'air' && w.ball.air.kind === 'pass' && w._shotAir !== w.ball.air) {
      const tg = w.players[w.ball.air.target];
      if (tg && tg.team === 'A') {
        w._shotAir = w.ball.air;
        const sh = w.D.filter((p) => free(p) && p.role !== 'bf' && p.x > tg.x - 2).sort((a, b) => hyp(a.x - tg.x, a.y - tg.y) - hyp(b.x - tg.x, b.y - tg.y))[0];
        if (sh && hyp(sh.x - tg.x, sh.y - tg.y) < 14) { sh.shoot = { target: tg.id, until: w.t + 1.5, good: true, at: w.t }; sh.shooter = true; say(w, '#' + sh.num + ' shoots up on the pass!', 'good'); }
      }
    }
    const breached = h && h.team === 'A' && h.x > frontX + 0.5;
    // landing spot chase
    let kickChasers = [];
    if (kickInAir || loose) {
      const L = kickInAir ? w.ball.air.to : { x: w.ball.x, y: w.ball.y };
      const short = kickInAir ? w.ball.air.kind === 'chip' : w.ball.lastKick && (w.ball.lastKick.kind === 'chip' || w.ball.lastKick.kind === 'grubber');
      kickChasers = w.D.filter((p) => free(p)).sort((a, b) => hyp(a.x - L.x, a.y - L.y) - hyp(b.x - L.x, b.y - L.y)).slice(0, short ? 3 : 2);
    }
    let bfIdx = 0;
    const IC = w.icept;
    if (IC && (w.ball.state !== 'air' || w.ball.air !== IC.air)) { // the pass has landed: if he missed, he's out of the line
      const p = w.players[IC.id];
      if (p && w.ball.holder !== p.id && p.team === 'D') { p.ground = Math.max(p.ground, 0.5); say(w, '#' + p.num + ' misses it — he\'s out of the line!', 'bad'); }
      w.icept = null;
    }
    for (const p of w.D) {
      if (p.bound || p.lock) continue;
      if (p.ground > 0) continue;
      if (w.icept && p.id === w.icept.id) { const a = w.icept.air; moveTo(p, lerp(a.from.x, a.to.x, w.icept.u), lerp(a.from.y, a.to.y, w.icept.u), 1.08, true); continue; }
      if (p.role === 'toRuck' && w.ruck) { moveTo(p, w.ruck.x + 0.6, w.ruck.y, 1); continue; }
      // one-time calls
      if (p.shoot && p.shoot.until > w.t) {
        const tg = w.players[p.shoot.target];
        if (tg && tg.team === 'A' && tg.ground <= 0) { const ip = intercept(p, tg); moveTo(p, ip[0], ip[1], 1.08, true); continue; }
      }
      if (p.charge && p.charge > w.t) {
        const tg = w.players[w.halfback];
        if (tg) { moveTo(p, tg.x, tg.y, 1.08); continue; }
      }
      // offside players retreat first (Law 15)
      if (p.retreat) {
        if (p.x >= w.Lx - 0.1 || (!inRuck && ts > 2.5) || (!inRuck && h && h.x > p.x + 1)) p.retreat = false;
        else { moveTo(p, w.Lx + 0.8, p.y + (p.slotY > p.y ? 0.6 : -0.6), 0.75); continue; }
      }
      if (kickChasers.includes(p)) {
        const L = kickInAir ? w.ball.air.to : { x: w.ball.x, y: w.ball.y };
        moveTo(p, L.x, L.y, 1); continue;
      }
      if (kickInAir || loose) {
        const L = kickInAir ? w.ball.air.to : w.ball;
        moveTo(p, Math.max(p.x, L.x - 6), lerp(p.slotY, L.y, 0.2), 0.55); continue;
      }
      if (tacklers.includes(p)) {
        const ip = intercept(p, h);
        // come from the INSIDE shoulder: don't chase his drift outwards, show him the touchline
        const inY = h.y + Math.sign(35 - h.y) * 0.8;
        const ty = Math.abs(ip[1] - h.y) > 1.5 ? lerp(ip[1], inY, 0.6) : ip[1];
        moveTo(p, ip[0], ty, U > 0 ? (w.intense ? 1.12 : 1.06) : U < 0 ? 0.95 : 1, true); continue;
      }
      if (inRuck) {
        // hold the wall at the offside line; fold round the back, never through
        let tx = p.slotX, ty = clamp(p.slotY + (p.role !== 'bf' ? w.lineShift || 0 : 0), 2, 68);
        const r = w.ruck || w.sp;
        if (r && p.role !== 'bf') {
          const cross = sgn(p.y - r.y) !== sgn(p.slotY - r.y) && Math.abs(p.y - r.y) < 9 && Math.abs(p.slotY - r.y) > 0.5;
          if (cross && p.x < w.Lx + 2.6) { tx = w.Lx + 3.2; ty = p.y; }
        }
        moveTo(p, tx, ty, p.role === 'bf' ? 0.6 : w.opp.fold * 0.85);
        continue;
      }
      if (p.role === 'bf') {
        if (breached && h && bfIdx <= 1) { const ip = intercept(p, h); moveTo(p, ip[0], ip[1], 1, true); bfIdx++; continue; } // both back men cover
        bfIdx++;
        const depth = f.x < 50 ? 18 : f.x < 78 ? 13 : 7;
        moveTo(p, Math.max(f.x + depth, p.slotX - 2), lerp(p.slotY, f.y, 0.35), 0.7);
        continue;
      }
      // line defender in open play
      if (h && h.team === 'A' && h.x > p.x + 0.6) {
        // cover defence: anyone who can still get there takes a chasing angle at him (towards the corner, not his back)
        if (Math.abs(h.y - p.y) < (breached ? 30 : 10)) { const ip = intercept(p, h); moveTo(p, ip[0], ip[1], 1, true); }
        else moveTo(p, h.x + 4, p.y + (h.y - p.y) * 0.4, 0.95); // scramble back behind the ball
        continue;
      }
      // drift: slide with the ball, but the touchline is an extra defender — never past it
      let sy = clamp(p.slotY + (f.y - w.refY) * sys.driftK + (w.lineShift || 0), 3, 67);
      let lx = lineX;
      const outSide = sgn(p.slotY - w.refY) === sgn(f.y - w.refY) || Math.abs(f.y - w.refY) < 2;
      if (sys.edgeRush && p.slotK >= 3 && outSide) lx -= sys.edgeRush;
      if (sys.innerRush && p.slotK <= 1) lx -= sys.innerRush;
      if (p.shooter) lx -= 4.5;
      // man in my channel: sit on his inside shoulder
      // (look near where I am as well as where the drift says: the drift must never carry me past my own man)
      let man = null, md = 5.5;
      for (const a of w.A) {
        if (a.ground > 0 || a.bound) continue;
        const dd = Math.min(Math.abs(a.y - sy), Math.abs(a.y - p.y));
        if (dd < md && a.x < p.x + 3) { md = dd; man = a; }
      }
      let tx = lx, ty = sy;
      if (man) {
        const hasIt = (h && h.id === man.id) || (w.ball.state === 'air' && w.ball.air.kind === 'pass' && w.ball.air.target === man.id);
        // inside = back towards where the ball came from (the ruck side), not towards the ball when it's his
        const inSgn = hasIt ? sgn(w.refY - man.y) || sgn(35 - man.y) : sgn(f.y - man.y);
        const inside = inSgn * (sys.inside + (sys.jamIn && p.slotK >= 3 ? sys.jamIn : 0));
        ty = clamp(lerp(sy, man.y + inside, hasIt ? 0.9 : 0.6), 2, 68);
        tx = Math.max(lx, man.x + 1.4);
      }
      moveTo(p, tx, ty, lineSpd);
    }
  }

  // ---------- rucks ----------
  function startRuck(w, x, y, carrier, dominant) {
    const r = w.rng;
    x = clamp(x, 0.5, 99.6); y = clamp(y, 1.5, 68.5);
    endAdvantageCheck(w, x);
    if (w.mode === 'stopped') return;
    const d = openDirAt(y);
    w.mode = 'ruck'; w.pending = null; w.carrier = null; w.script = null; w.chaseTo = null;
    w.phase++; w.stats.rucks++;
    spendGas(w, 1.2 + Math.min(1.5, w.phase * 0.15)); // phase after phase wears a defence down
    w.fatigue = clamp(w.fatigue + 0.025);
    w.ball.state = 'ruck'; w.ball.holder = -1; w.ball.x = x - 0.3; w.ball.y = y; w.ball.h = 0;
    carrier.ground = 99; carrier.x = x - 0.3; carrier.y = y; carrier.vx = carrier.vy = 0;
    w.A.forEach((p) => { if (p.role === 'chase' || p.role === 'toRuck') p.role = ''; if (p.run && p.run.active) p.run = null; });
    // halfback for this ruck: the 9 if he is free and close enough, else nearest free back
    let nine = byNum(w.A, 9);
    if (!nine || nine === carrier || nine.ground > 0 || hyp(nine.x - x, nine.y - y) > 22) {
      nine = w.A.filter((p) => p !== carrier && free(p)).sort((a, b) => hyp(a.x - x, a.y - y) - hyp(b.x - x, b.y - y))[0];
    }
    w.halfback = nine.id;
    const ruck = { x, y, t0: w.t, carrier: carrier.id, att: [], def: [], dominant, availAt: null, available: false, jackal: null, jackalT: 0, base: [x - 1.1, y - d * 0.3], dir: d, secure: !!w.securedCarry };
    w.securedCarry = false;
    w.ruck = ruck;
    // attack support: two nearest free attackers (not the halfback)
    const sup = w.A.filter((p) => p !== carrier && p.id !== nine.id && free(p))
      .sort((a, b) => hyp(a.x - x, a.y - y) - hyp(b.x - x, b.y - y) + (a.fwd ? -3 : 0) - (b.fwd ? -3 : 0)).slice(0, 2);
    sup.forEach((p, i) => { p.role = 'toRuck'; p.bindSpot = [x - 0.9, y + (i ? 0.6 : -0.6)]; });
    // defence: one jackal candidate
    const jc = w.D.filter((p) => free(p) && !p.retreat).map((p) => ({ p, d: hyp(p.x - x, p.y - y) })).sort((a, b) => a.d - a.p.jackal * 2 - (b.d - b.p.jackal * 2)); // the poacher goes
    const reach = w.userDefending ? (w.dcall.compete || w.jackalNext ? 6 : 0) : 4;
    const jack = jc.find((c) => c.d < reach && c.p.ground <= 0);
    if (jack) { jack.p.role = 'toRuck'; ruck.jackalCand = jack.p.id; }
    ruck.jackalBonus = w.jackalNext ? 0.22 : 0;
    w.jackalNext = false;
    if (w.userDefending) w.stats.dRucks++;
    // offside defenders (on the attack's side of the ruck) must retreat
    const Lx = x + 1.0;
    w.D.forEach((p) => { if (p.role !== 'toRuck' && p.x < Lx - 1.0) p.retreat = true; });
    attackShape(w, x, y, d);
    defenceShape(w, Lx, y, d);
    if (dominant) say(w, 'Dominant tackle — they are slowing the ball.', 'bad');
    void r;
  }

  function ruckUpdate(w) {
    const R = w.ruck, r = w.rng;
    // binding
    for (const p of w.A) if (p.role === 'toRuck' && !p.bound && hyp(p.x - p.bindSpot[0], p.y - p.bindSpot[1]) < 0.9) {
      p.bound = true; p.x = p.bindSpot[0]; p.y = p.bindSpot[1]; R.att.push(p.id);
      if (R.att.length === 1) R.t1 = w.t;
    }
    for (const p of w.D) if (p.role === 'toRuck' && !p.bound && hyp(p.x - (R.x + 0.6), p.y - R.y) < 0.9) {
      p.bound = true; R.def.push(p.id);
      if (!R.att.length) { R.jackal = p.id; R.jackalT = w.t; }
    }
    // jackal: on the ball before your support arrives
    if (R.jackal != null && !R.att.length && w.t - R.jackalT > 1.2) {
      const jk = w.players[R.jackal];
      const pJ = ((w.userDefending ? 0.36 : w.opp.jackal) + (R.jackalBonus || 0)) * (R.secure ? 0.5 : 1) * (jk ? 0.45 + 0.85 * jk.jackal : 1);
      if (r() < pJ) {
        if (w.userDefending) w.stats.dTurnovers++;
        say(w, 'JACKAL! Their 7 is over the ball before your support arrives.', 'bad');
        return stopPlay(w, r() < 0.5 ? { type: 'penalty_them', x: R.x, y: R.y, why: 'holding on — isolated' } : { type: 'turnover', x: R.x, y: R.y, why: 'Turned over at the ruck', live: true, holder: R.jackal });
      }
      R.jackal = null; R.slowed = true;
      if (w.userDefending && w.dcall.compete && r() < 0.14) {
        say(w, 'Ref: hands in the ruck — PENALTY against your defence.', 'bad');
        return stopPlay(w, { type: 'penalty_us', x: R.x, y: R.y, why: 'hands in the ruck' });
      }
    }
    if (!R.availAt && R.att.length) {
      R.availAt = Math.max(R.t0 + 1.2, R.t1 + 0.8 + (R.dominant ? 1.2 : 0) + (R.slowed ? 1.0 : 0) + r() * 0.8);
    }
    if (!R.availAt && w.t - R.t0 > 4.5) R.availAt = w.t; // eventually it comes out
    const hb = w.players[w.halfback];
    if (R.availAt && w.t >= R.availAt && !R.available) {
      R.available = true;
      if (w.userDefending && w.dcall.aggr === 'aggressive' && r() < 0.05) {
        say(w, 'Ref: your line is off its feet / offside — PENALTY against you.', 'bad');
        return stopPlay(w, { type: 'penalty_us', x: R.x, y: R.y, why: 'offside at the ruck' });
      }
      w.lastRuckSpeed = w.t - R.t0;
      w.stats.ruckTime += w.lastRuckSpeed;
    }
    if (R.available && !w.pending && hb && hyp(hb.x - R.base[0], hb.y - R.base[1]) < 1.3) {
      w.ball.state = 'held'; w.ball.holder = hb.id;
      w.pending = { kind: 'ruck', t: w.t };
      R.useItAt = w.t + 5;
    }
    if (w.pending && w.pending.kind === 'ruck' && w.t > R.useItAt) {
      say(w, '"USE IT!" — 5 seconds gone. Scrum to them (Law 15.17).', 'bad');
      stopPlay(w, { type: 'turnover', x: R.x, y: R.y, why: 'Use it' });
    }
  }

  // Ball leaves a ruck / set piece: release bodies, start line speed, check offside.
  function ballPlayed(w) {
    const r = w.rng;
    if (w.mode === 'ruck' && w.ruck) {
      const R = w.ruck;
      // defenders still offside and interfering = penalty (played as advantage)
      let offs = 0;
      for (const p of w.D) if (p.retreat && p.ground <= 0 && p.x < w.Lx - 0.6 && Math.abs(p.y - R.y) < 7 && p.x > R.x - 4) offs++;
      if (offs && r() < Math.min(0.6, 0.22 * offs)) {
        w.advantage = { x: R.x, y: R.y, fromX: R.x, t: w.t, why: 'offside at the ruck' };
        say(w, 'Ref: "ADVANTAGE" — defender offside at the ruck.', 'good');
      }
      w.players.forEach((p) => {
        if (p.bound) { p.bound = false; p.ground = 0.45; if (p.team === 'D') p.retreat = true; }
        if (p.role === 'toRuck') p.role = '';
      });
      const c = w.players[R.carrier]; c.ground = 0.7;
    }
    if (w.sp) {
      const scrum = w.sp.type === 'scrum', sp = w.sp;
      w.players.forEach((p) => {
        if (!p.lock) return;
        p.lock = null;
        // at a scrum the defending 9 and back row break off the instant it's out; front five a beat later
        p.ground = scrum && p.team === 'D' && (p.num === 9 || p.num >= 6) ? 0 : 0.3;
      });
      if (scrum) {
        // the defending blind-side flanker and 9 cover the short side; the 15 shades towards it if it's loaded
        w.spCover = { x: sp.x, y: sp.y, bs: -w.dir, until: w.t + 3.5 }; // defenceShape gives the short side its cover
      }
      w.sp = null;
    }
    w.mode = 'play';
    w.ruck = null;
    w.tPlay = w.t;
    w.pending = null;
    if (w.dpending && w.dpending.kind === 'druck') w.dpending = null;
    if (w.queuedRuns) {
      for (const id in w.queuedRuns) { const p = w.players[id]; if (p && free(p) && w.ball.holder !== p.id) p.run = { pts: w.queuedRuns[id], i: 0, active: true }; }
      w.queuedRuns = null;
    }
    w.A.forEach((p) => { if (p.run) p.run.active = true; });
    // re-assign the defensive wall with everyone now available
    const f = focusPoint(w);
    defenceShape(w, w.Lx, w.refY, w.dir);
    void f;
  }

  // ---------- advantage ----------
  function endAdvantageCheck(w, x) {
    const a = w.advantage;
    if (!a) return;
    w.advantage = null;
    if (x - a.fromX >= 10) { say(w, 'Advantage over.', 'neutral'); return; }
    stopPlay(w, { type: 'penalty_us', x: a.x, y: a.y, why: a.why });
  }

  // ---------- options / previews ----------
  function passTarget(w, h, side, type) {
    let best = null, bs = -1e9;
    for (const p of w.A) {
      if (p === h || !free(p) || p.id === (w.ruck && w.ruck.carrier) || p.kOff || p.role === 'toRuck') continue;
      const lat = (p.y - h.y) * side;
      if (lat < 1.5) continue;
      if (p.x > h.x + 0.4) continue;
      const dd = hyp(p.x - h.x, p.y - h.y);
      if (type === 'pop' ? lat > 9.5 || dd > 11 : type === 'mid' ? lat < 5 || lat > 15 || dd > 17 : lat < 12 || dd > 27) continue;
      let s;
      if (type === 'pop') s = -lat;
      else if (type === 'mid') s = (p.fwd ? -20 : 0) - lat + (p.num === 10 ? 3 : 0); // first receiver: the 10 or nearest back
      else {
        let md = 1e9;
        for (const d of w.D) if (d.ground <= 0 && !d.bound) md = Math.min(md, hyp(d.x - p.x, d.y - p.y));
        s = Math.min(md, 9) + lat * 0.08;
      }
      if (s > bs) { bs = s; best = p; }
    }
    return best;
  }
  function kickPassTarget(w, h, side) {
    let best = null, bl = 0;
    for (const p of w.A) {
      if (p === h || !free(p)) continue;
      const lat = (p.y - h.y) * side;
      if (lat > 13 && lat > bl && p.x <= h.x + 0.3 && hyp(p.x - h.x, p.y - h.y) < 48) { bl = lat; best = p; }
    }
    return best;
  }

  function options(w) {
    const h = holder(w), pend = w.pending;
    const o = {};
    const no = { ok: false };
    ['passL_pop', 'passL_mid', 'passL_wide', 'run', 'contact', 'passR_pop', 'passR_mid', 'passR_wide', 'burst', 'offload', 'pick_L', 'pick_R', 'kpass_L', 'kpass_R', 'chip', 'grubber', 'kick', 'box', 'k5022', 'drop', 'touch', 'set'].forEach((k) => (o[k] = no));
    if (!h || w.mode === 'stopped') return o;
    // live: your carrier is already running — you can still act at full speed
    const live = !pend && h.team === 'A' && w.mode === 'play' && w.carrier && w.carrier.id === h.id;
    if (!pend && !live) return o;
    const atBase = !!pend && (pend.kind === 'ruck' || pend.kind === 'set');
    const c = w.carrier;
    for (const [k, side, type] of [['passL_pop', -1, 'pop'], ['passL_mid', -1, 'mid'], ['passL_wide', -1, 'wide'], ['passR_pop', 1, 'pop'], ['passR_mid', 1, 'mid'], ['passR_wide', 1, 'wide']]) {
      const t = passTarget(w, h, side, type);
      if (t) o[k] = { ok: true, kind: 'pass', to: { x: t.x, y: t.y }, who: t.num };
    }
    o.run = { ok: true, kind: 'run', to: { x: h.x + 8, y: h.y } };
    o.contact = { ok: true, kind: 'run', to: { x: h.x + 5, y: h.y } };
    if (!atBase && !(c && c.burstUsed)) o.burst = { ok: true, kind: 'run', to: { x: h.x + 10, y: h.y } };
    if (!atBase && !(c && c.offload)) o.offload = { ok: true, kind: 'run', to: { x: h.x + 4, y: h.y } };
    if (pend && pend.kind === 'ruck' && w.ruck) {
      for (const [k, side] of [['pick_L', -1], ['pick_R', 1]]) {
        const ly = w.ruck.y + side * 1.4;
        if (ly > 2 && ly < 68) o[k] = { ok: true, kind: 'run', to: { x: w.ruck.x + 4, y: ly } };
      }
    }
    // kicking: anyone can kick; backs and the 9 have the full menu
    const kicker = !h.fwd || atBase;
    if (kicker) {
      for (const [k, side] of [['kpass_L', -1], ['kpass_R', 1]]) {
        const t = kickPassTarget(w, h, side);
        if (t) o[k] = { ok: true, kind: 'kick', to: { x: Math.min(t.x + 4, 108), y: t.y }, who: t.num };
      }
      { const dp = goalProb(h.x, h.y, true) * (0.25 + 0.8 * h.kick); if (dp >= 0.15) o.drop = { ok: true, kind: 'kick', to: { x: 100, y: 35 }, pct: dp }; }
    }
    if (100 - h.x > 6) o.grubber = { ok: true, kind: 'kick', to: { x: Math.min(h.x + 16, 109), y: h.y } };
    if (!atBase && 100 - h.x > 4) o.chip = { ok: true, kind: 'kick', to: chipSpot(w, h) };
    o.kick = { ok: true, kind: 'kick', to: longSpot(w, h) };
    if (atBase && h.id === w.halfback) o.box = { ok: true, kind: 'kick', to: boxSpot(w, h) };
    if (h.x < 50 && kicker) o.k5022 = { ok: can5022(w, h), kind: 'kick', to: spot5022(w, h) };
    o.touch = { ok: true, kind: 'kick', to: w.clockRed || h.x < 22 ? touchSpot(w, h) : bounceTouchSpot(w, h), end: w.clockRed };
    if (atBase) o.set = { ok: true };
    return o;
  }
  function boxSpot(w, h) {
    const d = w.dir || openDirAt(h.y);
    const y = clamp(h.y - d * 9, 6, 64);
    return { x: Math.min(h.x + 33, 104), y };
  }
  // 50:22: kicked from your own half, down the NEAR touchline, to bounce inside their 22 and roll out
  function spot5022(w, h) {
    const tY = h.y < 35 ? 5 : 65;
    return { x: 84, y: tY };
  }
  function can5022(w, h) {
    if (h.x >= 50 || h.fwd || (h.kick || 0) < 0.55) return false;
    for (const d of w.D) if (d.ground <= 0 && hyp(d.x - h.x, d.y - h.y) < 4) return false; // no time to set up a 50m kick
    const sp = spot5022(w, h);
    return hyp(sp.x - h.x, sp.y - h.y) <= kickRange(w, h);
  }
  function longSpot(w, h) {
    const dist = Math.round(kickRange(w, h) * 0.78);
    const lx = Math.min(h.x + dist, 104);
    let best = 35, bs = -1;
    for (const y of [10, 22, 35, 48, 60]) {
      let md = 1e9;
      for (const d of w.D) if (d.ground <= 0) md = Math.min(md, hyp(d.x - lx, d.y - y));
      const sc = md - Math.abs(y - h.y) * 0.05;
      if (sc > bs) { bs = sc; best = y; }
    }
    return { x: lx, y: best };
  }
  function chipSpot(w, h) { return { x: Math.min(h.x + 11, 106), y: clamp(h.y + (w.dir || 1) * 1.5, 3, 67) }; }
  function bounceTouchSpot(w, h) {
    const tY = h.y < 35 ? 4 : 66;
    return { x: Math.min(h.x + 32, 95), y: tY };
  }
  function touchSpot(w, h) {
    const tY = h.y < 35 ? -1 : 71;
    return { x: Math.min(h.x + 32, 95), y: tY };
  }

  // ---------- actions ----------
  // Aimed kick: clamp the cursor spot to the kicker's range and keep it in play.
  function aimSpot(w, h, aim) {
    const range = kickRange(w, h);
    let dx = aim.x - h.x, dy = aim.y - h.y;
    if (dx < -5) dx = -5;
    const d = hyp(dx, dy);
    if (d > range) { dx *= range / d; dy *= range / d; }
    return { x: clamp(h.x + dx, -2, 108), y: clamp(h.y + dy, 2, 68) };
  }
  function kickRange(w, h) { return Math.round(22 + 34 * (h.kick != null ? h.kick : 0.8)); }

  // ---------- their defence learns you ----------
  // Every call you make is filed by habit; calls in a possession that ends in a line break or a try count
  // extra. As the match goes on (faster for better rivals) they read your favourite and adjust to kill it.
  const HABITS = {
    wide: ['your wide game', 'their edge is shooting up on the wide pass'],
    blind: ['your blind-side play', 'an extra man is covering the short side'],
    close: ['your pick-and-go and pods', 'their inside defenders are rushing'],
    kickin: ['your chips and grubbers', 'two men are staying back'],
    k5022: ['your 50:22s', 'a wing is dropping into the corner'],
    play: ['your set plays', 'they are jumping the first pass'],
  };
  function learnInit(w) { if (!w.learn) w.learn = { use: {}, hit: {}, poss: [], told: {}, n: 0 }; return w.learn; }
  function habitOf(w, id, h, atBase) {
    if (id === 'k5022') return 'k5022';
    if (id === 'chip' || id === 'grubber') return 'kickin';
    if (/_wide$/.test(id)) return 'wide';
    if (atBase && /^(pass[LR]_|pick_)/.test(id)) {
      const side = id.includes('L') ? -1 : 1, short = h.y < 35 ? -1 : 1;
      if (side === short && Math.min(h.y, 70 - h.y) < 25) return 'blind';
      if (/_pop$|^pick_/.test(id)) return 'close';
    }
    return null;
  }
  function noteHabit(w, k) {
    if (w.userDefending) return;
    const L = learnInit(w);
    L.n++; // every call you make is more for them to read
    if (!k) return;
    L.use[k] = (L.use[k] || 0) + 1;
    if (!L.poss.includes(k)) L.poss.push(k);
  }
  function creditHabits(w, amount) { // a line break or try: whatever you did this possession worked
    if (w.userDefending) return;
    const L = learnInit(w);
    for (const k of L.poss) L.hit[k] = (L.hit[k] || 0) + amount;
  }
  // how well they've read a habit: 0..1
  function threat(w, k) {
    const L = w.learn; if (!L) return 0;
    const exp = clamp(L.n / 120, 0.25, 1) * clamp(0.6 + 0.5 * (w.opp.tackle - 0.7) / 0.2, 0.5, 1.1); // the longer the match (and the better the rivals), the sharper the read
    const t = clamp(((L.use[k] || 0) * 0.06 + (L.hit[k] || 0) * 0.45) * exp, 0, 1);
    if (t >= 0.5 && !L.told[k]) { L.told[k] = true; say(w, 'THEY\'VE READ ' + HABITS[k][0].toUpperCase() + ' — ' + HABITS[k][1] + '. Mix it up.', 'bad'); }
    return t;
  }
  function act(w, id, aim) {
    const o = options(w)[id];
    if (!o || !o.ok || id === 'set') return false;
    const h = holder(w);
    const atBase = !!w.pending && (w.pending.kind === 'ruck' || w.pending.kind === 'set');
    const ruck = w.ruck;
    w.queued = null;
    if (!w.userDefending) { w.lastHabit = habitOf(w, id, h, atBase); noteHabit(w, w.lastHabit); }
    if (atBase) ballPlayed(w);
    w.pending = null;
    switch (id) {
      case 'passL_pop': case 'passR_pop': case 'passL_mid': case 'passR_mid': case 'passL_wide': case 'passR_wide': {
        const side = id[4] === 'L' ? -1 : 1, type = id.endsWith('pop') ? 'pop' : id.endsWith('mid') ? 'mid' : 'wide';
        doPass(w, h, passTarget(w, h, side, type) || w.players.find((p) => p.num === o.who && p.team === 'A'), type);
        break;
      }
      case 'run':
        if (w.carrier && w.carrier.id === h.id) w.carrier.mode = 'run';
        else w.carrier = { id: h.id, mode: 'run', startX: h.x };
        break;
      case 'burst': {
        if (!w.carrier || w.carrier.id !== h.id) w.carrier = { id: h.id, mode: 'run', startX: h.x };
        const c = w.carrier;
        c.mode = 'run'; c.burstUsed = true; c.burstUntil = w.t + 1.6; c.laneT = 0;
        say(w, '#' + h.num + ' hits the gas — step and burst!', 'neutral');
        break;
      }
      case 'contact':
        if (w.carrier && w.carrier.id === h.id) { w.carrier.mode = 'contact'; w.carrier.laneT = 0; }
        else w.carrier = { id: h.id, mode: 'contact', startX: h.x };
        break;
      case 'offload': {
        if (!w.carrier || w.carrier.id !== h.id) w.carrier = { id: h.id, mode: 'run', startX: h.x };
        w.carrier.mode = 'run'; w.carrier.offload = true;
        say(w, '#' + h.num + ' carries with the ball free for the offload.', 'neutral');
        break;
      }
      case 'pick_L': case 'pick_R': {
        const side = id.endsWith('L') ? -1 : 1;
        // a forward at the ruck picks it up
        const picker = w.A.filter((p) => p.fwd && p.ground < 1 && p.id !== h.id && p.id !== ruck.carrier && hyp(p.x - ruck.x, p.y - ruck.y) < 5)
          .sort((a, b) => (a.y - b.y) * -side)[0] || h;
        picker.ground = 0; picker.bound = false;
        picker.x = ruck.x - 0.8; picker.y = ruck.y + side * 0.6;
        w.ball.state = 'held'; w.ball.holder = picker.id;
        w.carrier = { id: picker.id, mode: 'run', pick: true, px: ruck.x + 10, py: clamp(ruck.y + side * 1.4, 2, 68), startX: picker.x };
        break;
      }
      case 'kpass_L': case 'kpass_R': {
        const side = id.endsWith('L') ? -1 : 1;
        const t = kickPassTarget(w, h, side);
        kick(w, h, 'kpass', { x: Math.min(t.x + 4, 108), y: t.y }, 1.7, 8, t);
        break;
      }
      case 'grubber': grubber(w, h); break;
      case 'chip': { const cs = chipSpot(w, h); cs.x += (w.rng() - 0.4) * 4; cs.y = clamp(cs.y + (w.rng() - 0.5) * 3.5, 3, 67); kick(w, h, 'chip', cs, 1.0, 5, h); break; }
      case 'kick': {
        const to = aim ? aimSpot(w, h, aim) : longSpot(w, h);
        const dist = hyp(to.x - h.x, to.y - h.y);
        kick(w, h, 'long', to, 1.1 + dist / 22, 4 + dist * 0.3, null);
        break;
      }
      case 'box': kick(w, h, 'box', boxSpot(w, h), 3.4, 20, null); break;
      case 'k5022': { const sp = spot5022(w, h); sp.x += (w.rng() - 0.5) * 8; sp.y += (sp.y < 35 ? 1 : -1) * (w.rng() * 4 - 1.5); kick(w, h, '5022', sp, 1.2 + hyp(sp.x - h.x, sp.y - h.y) / 38, 13, null); break; } // a 50m kick to land a few metres from touch: hard to land exactly
      case 'drop': dropGoal(w, h); break;
      case 'touch':
        if (w.clockRed || h.x < 22) kick(w, h, 'touch', touchSpot(w, h), 2.2, 13, null);
        else kick(w, h, 'touchb', bounceTouchSpot(w, h), 2.2, 12, null);
        break;
    }
    return true;
  }

  function doPass(w, h, t, type, scripted) {
    if (!t) return;
    // they've read your wide game / your set plays: the nearest man shoots up on the pass
    if (!w.userDefending) {
      const hb = scripted ? 'play' : type === 'wide' ? 'wide' : w.lastHabit;
      const th = hb && hb !== 'k5022' && hb !== 'kickin' ? threat(w, hb) * (hb === 'play' ? 0.8 : 1) : 0;
      if (th >= 0.3 && w.rng() < th * 0.7) {
        const sh = w.D.filter((d) => free(d) && d.role !== 'bf' && d.x > t.x - 1).sort((a, c) => hyp(a.x - t.x, a.y - t.y) - hyp(c.x - t.x, c.y - t.y))[0];
        if (sh && hyp(sh.x - t.x, sh.y - t.y) < 12) { sh.shoot = { target: t.id, until: w.t + 1.6, good: true, at: w.t }; sh.shooter = true; say(w, 'Their #' + sh.num + ' reads it and shoots up!', 'bad'); }
      }
    }
    const dd = hyp(t.x - h.x, t.y - h.y);
    const spd = type === 'wide' ? 17 : type === 'mid' ? 15 : 13;
    const dur = dd / spd + 0.12;
    // receivers attack the ball: lead him forward as if he runs onto it at ~5.5 m/s
    // lead him only as far as HE can get in the ball's flight time (from his current speed, his acceleration)
    const v0 = Math.max(0, t.vx), acc0 = t.acc || 7;
    const tUp = Math.max(0, (t.maxV - v0) / acc0);
    const reach = dur <= tUp ? v0 * dur + 0.5 * acc0 * dur * dur : v0 * tUp + 0.5 * acc0 * tUp * tUp + t.maxV * (dur - tUp);
    let lx = t.x + Math.min(Math.max(v0, 6) * dur, reach * 0.8), ly = t.y + t.vy * dur;
    if (t.run && t.run.active) { lx = t.x + t.vx * dur; ly = t.y + t.vy * dur; }
    const lx0 = lx;
    lx = Math.min(lx, h.x - (type === 'pop' ? 0.2 : 0.7)); // just behind flat: he runs ONTO it from depth, never forward
    const capped = lx < lx0 - 1; // he'd be past the passer at full tilt: he has to time it, not sprint
    w.ball.state = 'air';
    w.ball.air = { kind: 'pass', type, from: { x: h.x, y: h.y }, to: { x: lx, y: clamp(ly, 0.5, 69.5) }, t0: w.t, dur, target: t.id, apex: type === 'wide' ? 1.6 : type === 'mid' ? 1.2 : 0.9, kicker: h.id, scripted, capped };
    w.ball.holder = -1;
    w.carrier = null;
    w.stats.passes++;
    // pressure on the passer
    let press = 0;
    for (const d of w.D) if (free(d) && hyp(d.x - h.x, d.y - h.y) < 2) press++;
    w.ball.air.press = press;
    for (const d of w.D) if (d.shoot && d.shoot.target === t.id && w.t - d.shoot.at < 1.0) d.shoot.good = true;
    w.ball.air.checked = new Set();
  }

  // Law 10: team-mates in front of the kicker are offside until an onside player runs past them.
  function markKickOffside(w, h) {
    for (const p of w.A) p.kOff = p !== h && p.x > h.x + 0.3;
  }
  function kickOnside(w) {
    let front = -1e9;
    for (const p of w.A) if (!p.kOff && p.ground <= 0) front = Math.max(front, p.x);
    for (const p of w.A) if (p.kOff && p.x < front) p.kOff = false;
  }

  // The fastest onside man behind the play sprints through to put team-mates onside (Law 10.7).
  function pickOnsider(w, h, chasers) {
    const offs = w.A.filter((q) => q.kOff);
    if (!offs.length) return;
    const minX = Math.min(...offs.map((q) => q.x)), my = offs.reduce((a, q) => a + q.y, 0) / offs.length;
    const cands = w.A.filter((q) => free(q) && !q.kOff && q.x <= minX + 0.5 && !(chasers || []).includes(q));
    if (!cands.includes(h) && free(h)) cands.push(h);
    cands.sort((a, b) => (hyp(a.x - minX, a.y - my) / a.maxV) - (hyp(b.x - minX, b.y - my) / b.maxV));
    if (cands[0]) cands[0].role = 'onsider';
  }

  function kick(w, h, kind, to, dur, apex, target) {
    markKickOffside(w, h);
    // the kicker's foot: a 10 lands it where he wants; a prop... doesn't
    if (kind !== 'drop' && h.kick != null) {
      const sk = h.kick, d0 = hyp(to.x - h.x, to.y - h.y), r = w.rng;
      const err = (1 - sk) * (0.15 + d0 * 0.035);
      to = { x: to.x + (r() - 0.5) * 2 * err * (kind === 'chip' ? 3 : 4), y: to.y + (r() - 0.5) * 2 * err * 4 };
      if (r() < (1 - sk) * 0.3) { // shanked
        const f = 0.45 + r() * 0.3;
        to = { x: h.x + (to.x - h.x) * f, y: clamp(h.y + (to.y - h.y) * f + (r() < 0.5 ? -1 : 1) * (6 + r() * 10), -1, 71) };
        say(w, 'Shanked it! #' + h.num + ' slices the kick.', h.team === 'A' && !w.userDefending ? 'bad' : 'good');
      }
      to.x = clamp(to.x, h.x - 6, 110);
      if (kind === 'ko') to.y = clamp(to.y, -2, 72); // (a restart can go out on the full: Law 12.8)
      else if (kind !== 'touch') to.y = clamp(to.y, 1, 69);
    }
    w.ball.state = 'air';
    w.ball.air = { kind, from: { x: h.x, y: h.y }, to: { x: to.x, y: to.y }, t0: w.t, dur, apex, kicker: h.id, kickerX: h.x, target: target ? target.id : null };
    w.ball.holder = -1;
    w.carrier = null;
    // chasers
    w.A.forEach((p) => { if (p.role === 'chase') p.role = ''; });
    const chasers = w.A.filter((p) => free(p) && p !== h && !p.kOff).sort((a, b) => hyp(a.x - to.x, a.y - to.y) - hyp(b.x - to.x, b.y - to.y)).slice(0, kind === 'box' ? 3 : kind === 'chip' ? 1 : 2);
    if (target && !chasers.includes(target) && !target.kOff) chasers.push(target);
    if (kind === 'chip') { h.vx = Math.max(h.vx, 4); h.chipSlow = w.t + 1.2; }
    chasers.forEach((p) => (p.role = 'chase'));
    pickOnsider(w, h, chasers);
    w.chaseTo = { x: Math.min(to.x, 104), y: clamp(to.y, 1, 69) };
    w.tPlay = w.t;
    // charge-down: your line pushing up (hold →) gets a man at the kicker; or anyone right on top of him
    const pushing = w.userDefending && w.ctrl && w.ctrl.fwd > 0;
    for (const d of w.D) if (free(d) && ((pushing && d.role !== 'bf' && hyp(d.x - h.x, d.y - h.y) < 5 && w.rng() < 0.2) || (d.charge > w.t && hyp(d.x - h.x, d.y - h.y) < 3.2 && w.rng() < 0.55) || (hyp(d.x - h.x, d.y - h.y) < 1.6 && d.x > h.x && w.rng() < 0.3))) {
      if (w.userDefending) w.stats.dTurnovers++;
      say(w, 'CHARGED DOWN!', 'bad');
      w.ball.state = 'loose'; w.ball.x = h.x + 1; w.ball.y = h.y; w.ball.vx = -3 + w.rng() * 2; w.ball.vy = (w.rng() - 0.5) * 6; w.ball.h = 0; w.ball.lastKick = null;
      return;
    }
    const names = { ko: null, box: 'Box kick goes up...', kpass: 'Crossfield kick!', '5022': 'Going for the 50:22...', touch: 'Kicked for touch.', touchb: 'Kicked for touch.', long: 'Long kick downfield.', chip: 'Chip over the top!' };
    if (names[kind]) say(w, names[kind], 'neutral');
  }
  function grubber(w, h) {
    markKickOffside(w, h);
    w.ball.state = 'loose'; w.ball.holder = -1;
    w.ball.x = h.x + 0.8; w.ball.y = h.y; w.ball.h = 0;
    const sk = h.kick != null ? h.kick : 0.8;
    w.ball.vx = 8 + sk * 5 + w.rng() * 3; w.ball.vy = (w.rng() - 0.5) * (3 + (1 - sk) * 9); // a forward's grubber goes anywhere
    w.ball.lastKick = { by: 'A', x: h.x, bounced: true, kind: 'grubber' };
    w.ball.hopAt = w.t + 0.3; w.ball.hopSaid = false;
    w.ball.looseT = w.t; w.ball.ignore = h.id; w.ball.ignoreUntil = w.t + 0.6;
    w.carrier = null;
    w.A.forEach((p) => { if (p.role === 'chase') p.role = ''; });
    h.role = 'chase';
    w.A.filter((p) => free(p) && p !== h && !p.kOff).sort((a, b) => hyp(a.x - h.x - 10, a.y - h.y) - hyp(b.x - h.x - 10, b.y - h.y)).slice(0, 2).forEach((p) => (p.role = 'chase'));
    w.chaseTo = { x: h.x + 15, y: h.y };
    pickOnsider(w, h, [h]);
    say(w, 'Grubber through the line!', 'neutral');
  }
  function dropGoal(w, h) {
    const p = goalProb(h.x, h.y, true) * (h.kick != null ? 0.25 + 0.8 * h.kick : 1);
    kick(w, h, 'drop', { x: 101, y: 35 }, 1.1, 6, null);
    if (w.ball.state === 'air') w.ball.air.prob = p;
  }

  // ---------- ball update ----------
  function ballUpdate(w, dt) {
    const b = w.ball, r = w.rng;
    if (b.state === 'held') {
      const h = w.players[b.holder]; b.x = h.x; b.y = h.y; b.h = 0; return;
    }
    if (b.state === 'air') {
      const a = b.air;
      const u = clamp((w.t - a.t0) / a.dur);
      b.x = lerp(a.from.x, a.to.x, u); b.y = lerp(a.from.y, a.to.y, u); b.h = Math.sin(Math.PI * u) * a.apex;
      if (a.kind === 'pass') {
        // interception: a defender gets a hand on it
        for (const d of w.D) {
          if (!free(d) || a.checked.has(d.id)) continue;
          const called = w.icept && w.icept.id === d.id && w.icept.air === a;
          if (hyp(d.x - b.x, d.y - b.y) < (called ? 1.8 : d.shooter ? 1.4 : 0.9) && u > 0.15 && u < 0.92) {
            a.checked.add(d.id);
            const pI = called ? (a.type === 'wide' ? 0.6 : a.type === 'mid' ? 0.45 : 0.3) : d.shooter ? (a.type === 'wide' ? 0.45 : a.type === 'mid' ? 0.3 : 0.16) : a.type === 'wide' ? 0.2 : a.type === 'mid' ? 0.12 : 0.06;
            if (r() < pI * (0.5 + 0.6 * (d.hands || 0.7))) { // real Tests: under one a match
              w.stats.intercepts++;
              if (w.userDefending) w.stats.dIntercepts++;
              say(w, 'INTERCEPTED!', 'bad');
              d.x = b.x; d.y = b.y;
              return stopPlay(w, { type: 'turnover', x: b.x, y: b.y, bonus: 0.35, why: 'Intercept', live: true, holder: d.id });
            }
          }
          // he didn't catch it, but a ball can't pass THROUGH a man: if it's at body height and he's in its path, it hits him
          if (u > 0.12 && u < 0.95 && b.h < 2.0 && hyp(d.x - b.x, d.y - b.y) < 0.75 && !a.blocked) {
            a.blocked = true; a.checked.add(d.id);
            const ang = Math.atan2(b.y - d.y, b.x - d.x) + (r() - 0.5) * 1.6, sp = 2 + r() * 3;
            b.state = 'loose'; b.air = null; b.vx = Math.cos(ang) * sp; b.vy = Math.sin(ang) * sp;
            b.looseT = w.t; b.ignore = d.id; b.lastKick = null; b.hopAt = 0;
            say(w, 'Knocked down by #' + d.num + ' — the pass hit him!', w.userDefending ? 'good' : 'bad');
            return;
          }
        }
        // the receiver gets there
        const t = w.players[a.target];
        if (u >= 1) {
          const close = hyp(t.x - b.x, t.y - b.y) < 3.5 && free(t);
          let near = 0;
          for (const d of w.D) if (free(d) && hyp(d.x - t.x, d.y - t.y) < 1.2) near = 1;
          const ps = w.players[a.kicker] || t;
          const pErr = ((a.type === 'wide' ? 0.03 : a.type === 'mid' ? 0.018 : 0.01) * (1 + (0.85 - ps.hands) * (a.type === 'wide' ? 4 : 2.5)) + Math.min(0.04, a.press * 0.02) + near * 0.03 + w.fatigue * 0.02) * (1 + (0.75 - t.hands) * 1.4);
          if (!close || r() < pErr) {
            w.stats.knockOns++;
            say(w, close ? 'KNOCK-ON! Spilled under pressure.' : 'Pass goes to ground — knock-on.', 'bad');
            return stopPlay(w, { type: 'turnover', x: b.x, y: b.y, why: 'Knock-on' });
          }
          t.x = lerp(t.x, b.x, 0.5); t.y = lerp(t.y, b.y, 0.5);
          b.state = 'held'; b.holder = t.id;
          if (t.run) t.run = null;
          w.carrier = { id: t.id, mode: 'hold', startX: t.x };
          if (a.scripted && w.script) { w.script.nextAt = w.t + (w.script.steps[w.script.i] && w.script.steps[w.script.i].after || 0.12); }
          else {
            w.pending = { kind: 'catch', t: w.t };
            if (w.queued && !w.userDefending) { const q = w.queued; w.queued = null; if (!act(w, q)) w.pending = { kind: 'catch', t: w.t }; }
          }
        }
        return;
      }
      if (a.kind === 'throw') return;
      if (u >= 1) return kickLanded(w);
      return;
    }
    if (b.state === 'loose') {
      const v = hyp(b.vx, b.vy);
      if (v > 0) { const nv = Math.max(0, v - 5 * dt); b.vx *= nv / v; b.vy *= nv / v; }
      if (r() < dt * 3) b.vy += (r() - 0.5) * 2; // bobble
      // a kicked ball takes real hops until it settles: some sit up, some skid on, some go anywhere
      if (b.lastKick && b.hopAt && w.t >= b.hopAt && v > 2) bounce(w, b, false);
      b.x += b.vx * dt; b.y += b.vy * dt; b.h = Math.abs(Math.sin(w.t * 9)) * Math.min(0.6, v * 0.05);
      // out of play
      if (b.y <= 0 || b.y >= 70) {
        const lk = b.lastKick;
        if (lk && lk.by === 'A' && lk.x < 50 && b.x >= 78 && b.x < 100 && lk.bounced) {
          say(w, '50:22! Bounces out in their 22 — YOUR throw.', 'good');
          return stopPlay(w, { type: 'lineout_us', x: b.x, y: b.y, side: b.y <= 0 ? 1 : -1 });
        }
        say(w, lk && lk.by === 'A' ? 'Kick finds touch at the ' + Math.round(b.x) + '. Their lineout.' : 'Ball runs into touch. Their lineout.', 'neutral');
        return stopPlay(w, { type: 'touch_them', x: Math.min(b.x, 95), y: b.y });
      }
      if (b.x >= 110) { say(w, 'Dead-ball line. Goal-line drop-out.', 'neutral'); return stopPlay(w, { type: 'dropout' }); }
      // pick-up
      let best = null, bd = 0.9;
      for (const p of w.players) {
        if (!free(p)) continue;
        if (b.ignore === p.id && w.t < b.ignoreUntil) continue;
        if (p.team === 'A' && p.kOff) continue;
        const dd = hyp(p.x - b.x, p.y - b.y);
        if (dd < bd) { bd = dd; best = p; }
      }
      if (!best && w.t - (b.looseT || 0) > 4) best = w.players.filter(free).sort((a, c) => hyp(a.x - b.x, a.y - b.y) - hyp(c.x - b.x, c.y - b.y))[0];
      if (best) {
        b.hopAt = 0;
        if (best.team === 'A') {
          if (b.x >= 100) { say(w, 'Grounded in-goal!', 'good'); return stopPlay(w, { type: 'try', y: clamp(b.y, 1, 69) }); }
          b.state = 'held'; b.holder = best.id; w.chaseTo = null;
          w.A.forEach((p) => { if (p.role === 'chase') p.role = ''; });
          w.carrier = { id: best.id, mode: 'hold', startX: best.x };
          w.pending = { kind: 'gather', t: w.t };
          say(w, (w.userDefending ? 'They regather — #' : 'Regathered by your #') + best.num + '!', w.userDefending ? 'bad' : 'good');
        } else {
          if (b.x >= 100) { say(w, 'They touch it down. Goal-line drop-out.', 'neutral'); return stopPlay(w, { type: 'dropout' }); }
          say(w, 'Their #' + best.num + ' scoops up the loose ball.', 'bad');
          return stopPlay(w, { type: 'turnover', x: b.x, y: b.y, why: 'Loose ball', live: true, holder: best.id });
        }
      }
    }
  }

  // An oval ball's bounce. ~35% sits up for the chaser, ~40% skids on roughly straight, ~25% a bad hop
  // anywhere from sideways to straight back. That is the risk in every kick along or over the ground.
  function bounce(w, b, landing) {
    const r = w.rng, v = Math.max(3, hyp(b.vx, b.vy)), dir = Math.atan2(b.vy, b.vx), roll = r();
    let ang = dir, sp = v;
    if (roll < 0.35) { sp = v * (landing ? 0.35 : 0.5); ang = dir + (r() - 0.5) * 0.4; if (landing && !b.hopSaid) { b.hopSaid = true; say(w, 'It sits up!', 'neutral'); } }
    else if (roll < 0.75) { sp = v * (0.8 + r() * 0.3); ang = dir + (r() - 0.5) * 0.8; }
    else {
      const side = r() < 0.5 ? -1 : 1;
      ang = dir + side * (1 + r() * 1.8); sp = v * (0.8 + r() * 0.5);
      if (!b.hopSaid) { b.hopSaid = true; say(w, 'Wicked bounce!', 'neutral'); }
    }
    b.vx = Math.cos(ang) * sp; b.vy = Math.sin(ang) * sp;
    b.hopAt = w.t + 0.35 + r() * 0.35;
    b.ignoreUntil = Math.min(b.ignoreUntil || 0, w.t + 0.2);
  }
  function kickLanded(w) {
    const b = w.ball, a = b.air, r = w.rng;
    const L = a.to;
    if (a.kind === 'drop') {
      if (r() < a.prob) { say(w, 'DROP GOAL! Over.', 'score'); return stopPlay(w, { type: 'dropgoal' }); }
      say(w, 'Drop goal is wide. 22 drop-out.', 'neutral');
      return stopPlay(w, { type: 'dropout', kind: '22' });
    }
    if (a.kind === 'touch') {
      if (w.clockRed) { say(w, 'Kicked dead. That is the half.', 'neutral'); return stopPlay(w, { type: 'halfend' }); }
      say(w, 'Out at the ' + Math.round(L.x) + '. Their lineout.', 'neutral');
      return stopPlay(w, { type: 'touch_them', x: L.x, y: L.y });
    }
    if (a.kind === '5022' || a.kind === 'touchb') {
      // lands in field and rolls for touch
      b.state = 'loose'; b.x = L.x; b.y = L.y; b.h = 0;
      const tY = L.y < 35 ? -1 : 1;
      b.vx = 4 + r() * 3; b.vy = tY * (6 + r() * 3);
      b.lastKick = { by: 'A', x: a.kickerX, kind: a.kind, bounced: true };
      b.looseT = w.t; b.ignore = -1;
      b.hopSaid = false; if (r() < 0.6) bounce(w, b, true); // it runs true 40% of the time; otherwise the oval ball decides
      return;
    }
    // restarts (Law 12): out on the full, short of the line it has to reach, or dead in their in-goal
    if (a.kind === 'ko') {
      if (L.y <= 0 || L.y >= 70) { say(w, 'Straight into touch on the full!', 'bad'); return stopPlay(w, { type: 'ko_touch', kind: a.ko.kind, x: L.x, y: L.y }); }
      if (L.x < a.ko.minX) { say(w, a.ko.kind === 'ko' ? 'It doesn\'t go ten metres!' : 'It doesn\'t cross the line!', 'bad'); return stopPlay(w, { type: 'ko_short', kind: a.ko.kind, x: L.x, y: L.y }); }
      if (L.x >= 100) { say(w, 'Into the in-goal — they ground it.', 'neutral'); return stopPlay(w, { type: 'ko_dead', kind: a.ko.kind, x: L.x, y: L.y }); }
    }
    // contestable kicks: box / kick pass / restarts
    let ours = null, od = 2.2, theirs = null, td = 2.2;
    for (const p of w.A) if (free(p) && !p.kOff) { const dd = hyp(p.x - L.x, p.y - L.y); if (dd < od) { od = dd; ours = p; } }
    for (const p of w.D) if (free(p)) { const dd = hyp(p.x - L.x, p.y - L.y); if (dd < td) { td = dd; theirs = p; } }
    let winner = null;
    if (ours && theirs) winner = r() < (a.kind === 'ko' ? a.ko.win : a.kind === 'kpass' ? 0.5 : a.kind === 'chip' ? 0.42 : 0.42) ? ours : theirs;
    else winner = ours || theirs;
    if (!winner) {
      b.state = 'loose'; b.x = L.x; b.y = L.y; b.h = 0;
      b.vx = 5; b.vy = 0; b.looseT = w.t; b.ignore = -1;
      b.lastKick = { by: 'A', x: a.kickerX, kind: a.kind, bounced: true };
      say(w, 'Nobody takes it clean — it bounces loose!', 'neutral');
      b.hopSaid = false; bounce(w, b, true);
      return;
    }
    // a receiver under the restart can still spill it (more often with a chaser in his face)
    if (a.kind === 'ko' && winner.team === 'D' && r() < (ours ? 0.08 : 0.025) * (1.6 - (winner.hands || 0.7))) {
      say(w, 'KNOCK-ON by #' + winner.num + ' under the restart!', w.userDefending ? 'bad' : 'good');
      return stopPlay(w, { type: 'ko_knock', x: L.x, y: L.y });
    }
    if (winner.team === 'A') {
      winner.x = L.x; winner.y = L.y;
      if (L.x >= 100) { say(w, 'Caught in-goal — TRY!', 'good'); return stopPlay(w, { type: 'try', y: clamp(L.y, 1, 69) }); }
      if (a.kind === 'ko') { const d = openDirAt(L.y); w.halfback = (byNum(w.A, 9) || winner).id; attackShape(w, L.x + 4, L.y, d); defenceShape(w, L.x + 6, L.y, d, { bf: 1 }); w.tPlay = w.t; }
      b.state = 'held'; b.holder = winner.id; w.chaseTo = null;
      w.A.forEach((p) => { if (p.role === 'chase') p.role = ''; });
      w.carrier = { id: winner.id, mode: 'hold', startX: winner.x };
      w.pending = { kind: 'gather', t: w.t };
      say(w, (a.kind === 'ko' ? 'Restart REGATHERED by #' + winner.num + '!' : a.kind === 'kpass' ? 'Crossfield kick caught by #' + winner.num + '!' : a.kind === 'chip' ? 'Chip and regather by #' + winner.num + '!' : 'Contest WON in the air by #' + winner.num + '!'), 'good');
    } else {
      if (L.x >= 100) { say(w, 'They claim it in-goal. Goal-line drop-out.', 'neutral'); return stopPlay(w, { type: 'dropout' }); }
      say(w, 'Their #' + winner.num + ' takes the high ball.', 'bad');
      winner.x = L.x; winner.y = L.y;
      if (a.kind !== 'ko' && w.userDefending && w.dcall.aggr !== 'aggressive' && !ours && L.x >= 78) { // (no mark from a restart)
        w.markCall = false;
        say(w, '"MARK!" Clean catch in your 22 — free kick.', 'good');
        return stopPlay(w, { type: 'mark', x: L.x, y: L.y });
      }
      w.markCall = false;
      return stopPlay(w, { type: 'turnover', x: L.x, y: L.y, why: a.kind === 'ko' ? 'Restart fielded' : 'Kick claimed', kicked: true, live: true, holder: winner.id });
    }
  }

  // ---------- contact ----------
  // How much a carrier/tackler pairing shifts the tackle odds (+ = more likely made).
  // Good tacklers tackle; elusive runners in space get away; a big man running at a small one carries him;
  // and a quick back with room is very hard for a forward to lay a hand on.
  function matchup(h, tk, hv, chasing, helpers) {
    let m = (tk.tackle - 0.72) * 0.45;
    const space = clamp((hv - 3) / 4, 0, 1) * (helpers ? 0.5 : 1);
    m -= (h.evade - 0.5) * 0.2 * space;
    m -= clamp((h.maxV - tk.maxV) * 0.045, -0.06, 0.14) * space * (chasing ? 1.5 : 1);
    m -= (h.power - tk.power) * 0.14; // big on small carries him; small on big gets swallowed
    return m + 0.05;
  }
  function contact(w, dt) {
    const h = holder(w);
    if (!h || h.team !== 'A') return;
    if (w.pending && (w.pending.kind === 'ruck' || w.pending.kind === 'set')) return;
    if (w.mode !== 'play') return;
    const r = w.rng;
    // try / touch
    if (h.x >= 100) {
      // over the line with time to spare: run it round towards the posts (the kick is taken in line with where
      // it's grounded), and dive the moment a defender closes, he's under the posts, or he runs out of in-goal
      let near = 1e9;
      for (const d of w.D) if (d.ground <= 0) near = Math.min(near, hyp(d.x - h.x, d.y - h.y));
      const off = Math.abs(h.y - 35);
      if (off > 3 && near > 3 && h.x < 108 && !h.dove) {
        if (!h.goPosts) { h.goPosts = true; say(w, '#' + h.num + ' takes it round towards the posts...', 'good'); }
        w.pending = null;
        return;
      }
      h.goPosts = false;
      say(w, off <= 3 ? 'TRY! #' + h.num + ' dots it down under the posts.' : 'TRY! #' + h.num + ' gets over.', 'score');
      return stopPlay(w, { type: 'try', y: clamp(h.y, 1, 69) });
    }
    if (h.y <= 0.2 || h.y >= 69.8) {
      say(w, 'Bundled into touch. Their lineout.', 'bad');
      return stopPlay(w, { type: 'touch_them', x: h.x, y: h.y });
    }
    // line break: past the wall with nobody square in front
    const c = w.carrier;
    if (c && !c.broke) {
      let inFront = 0;
      for (const d of w.D) if (free(d) && d.role !== 'bf' && d.x > h.x - 0.3 && Math.abs(d.y - h.y) < 8) inFront++;
      let lx = 0, ln = 0;
      for (const d of w.D) if ((d.role === 'line' || d.role === 'guard') && Math.abs(d.y - h.y) < 15) { lx += d.x; ln++; }
      const past = ln ? h.x > lx / ln + 2 : true;
      if (inFront === 0 && past && h.x - (c.startX || h.x) > 4) {
        c.broke = true; w.stats.lineBreaks++; creditHabits(w, 1);
        say(w, 'LINE BREAK by #' + h.num + '!', 'good');
      }
    }
    if (c && c.broke && !c.breakAsked && !w.pending) {
      let near = 1e9;
      for (const d of w.D) if (free(d)) near = Math.min(near, hyp(d.x - h.x, d.y - h.y));
      if (near < 7) { c.breakAsked = true; c.mode = 'run'; w.pending = { kind: 'break', t: w.t }; }
    }
    // RUN (not run-to-contact): slow-mo just before the hit so you can still pass, offload, step or take it in
    if (!w.userDefending && c && c.mode === 'run' && !c.pick && !c.preAsked && !w.pending) {
      let nd = 1e9;
      for (const d of w.D) {
        if (!free(d) || d.retreat) continue;
        const dd = hyp(d.x - h.x, d.y - h.y);
        const closing = (d.x - h.x) * (h.vx - d.vx) + (d.y - h.y) * (h.vy - d.vy) > 0 || d.x > h.x;
        if (closing) nd = Math.min(nd, dd);
      }
      if (nd < 4.5) { c.preAsked = true; w.pending = { kind: 'contact', t: w.t }; }
    }
    // tackle
    // your defence: decide the tackle as the carrier arrives
    let tk = null, td = 1.5;
    for (const d of w.D) { if (!free(d) || d.retreat) continue; const dd = hyp(d.x - h.x, d.y - h.y); if (dd < td) { td = dd; tk = d; } }
    if (!tk) return;
    // your tackle type comes from your aggression (passive/balanced chop, aggressive smash); the arrows override it
    let tt = w.userDefending ? TACKLE_OF[w.dcall.aggr] || 'chop' : 'std';
    if (w.userDefending && w.ctrl && w.ctrl.fwd) {
      tt = w.ctrl.fwd > 0 ? 'smash' : 'chop';
      say(w, w.ctrl.fwd > 0 ? 'DRIVING TACKLE!' : 'Safe tackle — wrap and hold.', 'neutral');
    }
    // tap Space just as he runs into your man = a bigger hit (optional)
    const bigHit = w.userDefending && w.hitAt != null && w.t - w.hitAt >= 0 && w.t - w.hitAt < HIT_WINDOW;
    if (bigHit) w.hitAt = null;
    const hv = hyp(h.vx, h.vy);
    const chasing = tk.x < h.x - 0.3;
    let helpers = 0;
    for (const d of w.D) if (d !== tk && free(d) && hyp(d.x - h.x, d.y - h.y) < 2.6) helpers++;
    let p = w.opp.tackle + 0.06 - Math.max(0, td - 1.1) * 0.3 + (helpers ? 0.08 : 0) - (hv > 6.5 ? 0.05 : 0) - (chasing ? 0.25 : 0);
    if (c && c.pick) p += 0.08;
    if (c && c.burstUntil > w.t) p -= h.fwd ? 0.08 : 0.15;
    if (w.userDefending) p = 0.87 - Math.max(0, td - 1.1) * 0.3 + (helpers ? 0.08 : 0) - (chasing ? 0.25 : 0) - (c && c.burstUntil > w.t ? 0.12 : 0) + ({ chop: 0.06, smash: -0.07 }[tt] || 0) + (bigHit ? 0.06 : 0)
      + ({ passive: 0.03, balanced: 0, aggressive: -0.04 }[w.dcall.aggr] || 0)
      + (tk.shoot && tk.shoot.target === h.id && tk.shoot.good ? 0.12 : 0);
    p += matchup(h, tk, hv, chasing, helpers);
    // the touchline is an extra defender: a tackler on the INSIDE shoulder of a man near touch squeezes him out
    const toTouch = Math.min(h.y, 70 - h.y), inside = (35 - h.y) * (tk.y - h.y) > 0 || Math.abs(tk.y - h.y) < 0.6;
    if (toTouch < 7 && inside && !chasing) {
      p += 0.16 * (1 - toTouch / 7);
      if (toTouch < 3 && r() < 0.25) { tk.ground = 0.4; say(w, 'Bundled into touch by #' + tk.num + '!', h.team === 'A' && !w.userDefending ? 'bad' : 'good'); return stopPlay(w, { type: 'touch_them', x: h.x, y: h.y < 35 ? 0 : 70 }); }
    }
    p -= (1 - (tk.stam != null ? tk.stam : 100) / 100) * 0.12; // a tired tackler misses
    spendGas(w, 0.4); tk.stam = clamp((tk.stam || 100) - 3, 0, 100); // the tackler pays most
    if (r() < clamp(p, 0.3, 0.96)) {
      if (w.userDefending) w.stats.dTackles++;
      const closing = (tk.vx * (h.x - tk.x) + tk.vy * (h.y - tk.y)) / Math.max(0.3, hyp(h.x - tk.x, h.y - tk.y));
      let pDom = closing > 5 && helpers ? 0.25 : closing > 5 ? 0.1 : 0.03;
      if (tt === 'smash') pDom = Math.max(0.35, pDom * 2);
      if (tt === 'chop') pDom *= 0.5;
      if (w.userDefending) pDom *= { passive: 0.6, balanced: 1, aggressive: 1.5 }[w.dcall.aggr] || 1;
      pDom = clamp(pDom + (tk.power - h.power) * 0.35, 0, 0.95); // size tells in the collision
      if (bigHit) { pDom = Math.max(0.6, pDom * 2); say(w, 'BIG HIT! #' + tk.num + ' times it perfectly!', 'good'); }
      // a well-timed shoot: man and ball — he's hit as he catches it
      if (w.userDefending && tk.shoot && tk.shoot.target === h.id && tk.shoot.good) {
        pDom = Math.max(pDom, 0.5);
        if (r() < 0.25) {
          tk.ground = 0.6; tk.shoot = null; tk.shooter = false;
          w.stats.dTurnovers++;
          say(w, 'MAN AND BALL! Your shooter jolts it loose!', 'good');
          w.ball.state = 'loose'; w.ball.holder = -1; w.ball.x = h.x; w.ball.y = h.y; w.ball.h = 0;
          w.ball.vx = (r() - 0.5) * 4; w.ball.vy = (r() - 0.5) * 4; w.ball.looseT = w.t; w.ball.ignore = h.id; w.ball.ignoreUntil = w.t + 0.8; w.ball.lastKick = null;
          h.ground = 0.8; w.carrier = null;
          return;
        }
      }
      const dominant = r() < pDom;
      if (tt === 'smash' && r() < 0.06) {
        tk.ground = 1;
        say(w, 'Too high! PENALTY against your defence — high tackle.', 'bad');
        return stopPlay(w, { type: 'penalty_us', x: h.x, y: h.y, why: 'high tackle' });
      }
      // offload in the tackle
      if (c && c.offload && !dominant) {
        const sup = w.A.filter((q) => q !== h && free(q) && hyp(q.x - h.x, q.y - h.y) < 4 && q.x <= h.x + 0.5).sort((a2, b2) => hyp(a2.x - h.x, a2.y - h.y) - hyp(b2.x - h.x, b2.y - h.y))[0];
        if (sup && r() < 0.28 + 0.28 * h.hands + 0.12 * h.power) {
          tk.ground = 1.0;
          w.stats.offloads++;
          say(w, 'OFFLOAD! #' + h.num + ' gets the ball away to #' + sup.num + '.', 'good');
          h.ground = 0.8;
          doPass(w, h, sup, 'pop');
          w.ball.air.dur = 0.35;
          return;
        }
        if (r() < 0.15) {
          w.stats.knockOns++;
          say(w, 'Offload goes to ground! Knock-on.', 'bad');
          return stopPlay(w, { type: 'turnover', x: h.x, y: h.y, why: 'Knock-on' });
        }
      }
      let fall = dominant ? -0.6 - r() * 0.6 : (0.6 + h.power) * (1 + Math.max(0, h.power - tk.power)) * clamp(hv / 6, 0.3, 1.2) + r() * 0.7 + (c && c.pick ? 0.5 : 0);
      const nx = h.x + fall;
      tk.ground = 1.0;
      if (nx >= 100) {
        if (r() < 0.3) { say(w, 'HELD UP over the line! Goal-line drop-out.', 'bad'); return stopPlay(w, { type: 'dropout' }); }
        say(w, 'TRY! #' + h.num + ' reaches out and grounds it.', 'score');
        return stopPlay(w, { type: 'try', y: clamp(h.y, 1, 69) });
      }
      if (c && c.broke && hyp(h.vx, h.vy) > 4 && !h.fwd) w.stats.offloads += 0;
      w.securedCarry = !!(c && c.mode === 'contact');
      startRuck(w, c && c.mode === 'contact' ? nx + 0.3 : nx, h.y, h, dominant);
    } else {
      tk.ground = 1.1;
      tk.vx *= 0.2; tk.vy *= 0.2;
      h.vx *= 0.85; h.vy *= 0.85;
      w.stats.tacklesBeaten++;
      if (c) c.preAsked = false; // next defender: ask again
      if (w.userDefending) { w.stats.dMissed++; if (c) c.tackleAsked = false; }
      say(w, '#' + h.num + ' beats the tackle!', 'good');
    }
    void dt;
  }

  // ---------- maul (lineout drive) ----------
  function maulUpdate(w, dt) {
    const M = w.maul, r = w.rng;
    const age = w.t - M.t0;
    M.v = Math.max(0, M.v - dt * (0.35 + r() * 0.2));
    M.x += M.v * dt;
    for (const id of M.att) { const p = w.players[id]; p.x = M.x - 0.8 - (id % 3) * 0.5; p.tx = p.x; p.ty = p.y; }
    for (const id of M.def) { const p = w.players[id]; p.x = M.x + 0.8 + (id % 3) * 0.4; p.tx = p.x; p.ty = p.y; }
    if (!M.rolled && age > 0.7) {
      M.rolled = true;
      if (r() < 0.12) {
        if (M.x > 95 && r() < 0.45) { say(w, 'They collapse the maul on the line — PENALTY TRY!', 'score'); return stopPlay(w, { type: 'pentry', y: M.y }); }
        say(w, 'PENALTY to you — they pull the maul down.', 'good');
        return stopPlay(w, { type: 'penalty_us', x: M.x, y: clamp(M.y, 15, 55), why: 'collapsing the maul' });
      }
    }
    w.ball.x = M.x - 0.5; w.ball.y = M.y;
    if (M.x >= 100) {
      say(w, 'The maul rumbles over! TRY!', 'score');
      return stopPlay(w, { type: 'try', y: M.y });
    }
    if ((M.v <= 0.05 && age > 1.2) || age > 7) {
      say(w, 'Maul stopped — "use it!"', 'neutral');
      [...M.att, ...M.def].forEach((id) => { w.players[id].lock = null; w.players[id].bound = false; });
      w.maul = null;
      const jumper = w.players[M.carrier];
      startRuck(w, M.x, M.y, jumper, false);
    }
  }

  // ---------- scripted plays ----------
  function runScript(w) {
    const S = w.script;
    if (!S || w.mode !== 'play') return;
    const h = holder(w);
    if (!h || S.nextAt == null || w.t < S.nextAt) return;
    const step = S.steps[S.i];
    if (!step) { w.script = null; w.pending = { kind: 'catch', t: w.t }; return; }
    S.i++;
    const t = resolveRef(w, step.to);
    if (!t || !free(t) || t === h) { w.script = null; w.pending = { kind: 'catch', t: w.t }; return; }
    S.nextAt = null;
    doPass(w, h, t, step.type || 'pop', true);
    if (S.i >= S.steps.length) w.ball.air.scripted = false, (w.script = null);
  }
  function resolveRef(w, ref) {
    if (typeof ref === 'number') return byNum(w.A, ref);
    const d = w.dir;
    const wings = wingNums(d);
    if (ref === 'openWing') return byNum(w.A, wings.open);
    if (ref === 'blindWing') return byNum(w.A, wings.blind);
    if (ref === 'pod' || ref === 'pod2') {
      const base = w.attRef || { x: w.ball.x, y: w.ball.y };
      const pods = w.A.filter((p) => p.fwd && free(p)).sort((a, b) => hyp(a.x - (base.x - 3.5), a.y - (base.y + d * 4.5)) - hyp(b.x - (base.x - 3.5), b.y - (base.y + d * 4.5)));
      return pods[ref === 'pod' ? 0 : 1];
    }
    return null;
  }

  // Apply a playbook play at the base: runner lines + an automatic pass sequence.
  function applyPlay(w, play) {
    if (!w.pending || !(w.pending.kind === 'ruck' || w.pending.kind === 'set')) return false;
    if (!w.userDefending) noteHabit(w, 'play');
    const h = holder(w);
    const rx = h.x + 1, ry = h.y, d = w.dir;
    const runs = {};
    for (const ref in play.runs || {}) {
      const p = resolveRef(w, isNaN(+ref) ? ref : +ref);
      if (!p || p === h) continue;
      runs[p.id] = play.runs[ref].map(([dx, dy]) => [rx + dx, clamp(ry + d * dy, 1.5, 68.5)]);
    }
    w.queuedRuns = Object.assign(w.queuedRuns || {}, runs);
    if (!play.steps || !play.steps.length) return true;
    ballPlayed(w);
    const first = resolveRef(w, play.steps[0].to);
    if (!first) { w.pending = { kind: 'catch', t: w.t }; return true; }
    w.script = { steps: play.steps, i: 1, nextAt: null };
    doPass(w, h, first, play.steps[0].type || 'pop', true);
    if (play.steps.length === 1) { w.ball.air.scripted = false; w.script = null; }
    say(w, 'Play called: ' + play.name, 'neutral');
    return true;
  }
  // Preview a play without applying it: runner lines + pass chain (absolute coords).
  function previewPlay(w, play) {
    const h = holder(w);
    if (!h) return null;
    const rx = h.x + 1, ry = h.y, d = w.dir;
    const runs = [];
    for (const ref in play.runs || {}) {
      const p = resolveRef(w, isNaN(+ref) ? ref : +ref);
      if (!p || p === h) continue;
      runs.push({ num: p.num, from: { x: p.x, y: p.y }, pts: play.runs[ref].map(([dx, dy]) => ({ x: rx + dx, y: clamp(ry + d * dy, 1.5, 68.5) })) });
    }
    const passes = [];
    let from = { x: h.x, y: h.y };
    for (const st of play.steps || []) {
      const t = resolveRef(w, st.to);
      if (!t) break;
      const r = runs.find((q) => q.num === t.num);
      const to = r ? r.pts[Math.min(r.pts.length - 1, 1)] : { x: t.x, y: t.y };
      passes.push({ from, to, type: st.type || 'pop' });
      from = to;
    }
    return { runs, passes };
  }
  // Defensive calls (user defending).
  // Strategy calls stay until you change them; one-time calls (o_*) depend on timing.
  const TACKLE_OF = { passive: 'chop', balanced: 'chop', aggressive: 'smash' };
  const HIT_WINDOW = 0.45; // seconds before contact that a Space tap still counts
  const MASH_N = 6;        // Space presses at a ruck to get bodies over the ball
  function defOptions(w) { void w; return {}; }
  function flashT(w, good, text) { say(w, text, good ? 'good' : 'bad'); }
  function defCall(w, id) {
    const D = w.dcall, r = w.rng;
    switch (id) {
      case 'd_passive': case 'd_balanced': case 'd_aggressive':
        D.aggr = id.slice(2);
        return true;
      case 'd_compete': D.compete = true; return true;
      case 'df_drift': case 'df_rush': case 'df_hybrid': case 'df_umbrella': case 'df_jam':
        D.sys = D.form = id.slice(3); return true;
      case 'd_fan': D.compete = false; return true;
      case 'd_up': D.shift = D.shift === -1 ? 0 : -1; redoDefence(w); return true;
      case 'd_down': D.shift = D.shift === 1 ? 0 : 1; redoDefence(w); return true;
      case 'd_bf1': D.bf = D.bf === 1 ? 0 : 1; redoDefence(w); return true;
      case 'd_bf2': D.bf = D.bf === 2 ? 0 : 2; redoDefence(w); return true;
    }
    if (id === 'space') return spaceTap(w);
    return false;
  }
  // Space tap on defence: at a ruck it's a mash to jackal / counter-ruck; in open play it times a big hit
  function spaceTap(w) {
    if (!w.userDefending) return false;
    const R = w.ruck;
    if (w.mode === 'ruck' && R && !R.available && !R.countered) {
      R.mash = (R.mash || 0) + 1;
      spendGas(w, 0.5); // every shove at the ruck costs legs
      if (R.mash === 1) R.mash0 = w.t;
      if (R.mash >= MASH_N) counterRuck(w, w.t - R.mash0);
      return true;
    }
    const b = w.ball;
    if (b.state === 'air' && b.air.kind === 'pass' && !w.icept) {
      const a = b.air, u0 = clamp((w.t - a.t0) / a.dur, 0, 1);
      // the man who can get to the ball's line soonest goes for it
      let best = null, bt = 1e9, bu = 0;
      for (const d of w.D) {
        if (!free(d) || d.retreat) continue;
        for (let u = Math.max(0.2, u0 + 0.05); u <= 0.92; u += 0.06) {
          const px = lerp(a.from.x, a.to.x, u), py = lerp(a.from.y, a.to.y, u);
          const need = hyp(d.x - px, d.y - py) / (d.maxV * 1.05), have = (u - u0) * a.dur;
          if (need <= have + 0.12 && need < bt) { bt = need; best = d; bu = u; break; }
        }
      }
      if (best) {
        w.icept = { id: best.id, air: a, u: bu, at: w.t };
        best.shooter = true;
        spendGas(w, 1);
        say(w, '#' + best.num + ' jumps the pass!', 'neutral');
      } else say(w, 'Nobody can get there — stay in the line!', 'bad');
      return true;
    }
    w.hitAt = w.t;
    return true;
  }
  function counterRuck(w, took) {
    const R = w.ruck, r = w.rng;
    R.countered = true;
    spendGas(w, 2);
    const quick = took < 1.2, early = R.att.length < 2 && w.t - R.t0 < 1.6;
    const jackal = w.dcall.compete;
    const bodies = w.D.filter((p) => free(p) && !p.retreat && p.role !== 'bf').sort((a, c) => hyp(a.x - R.x, a.y - R.y) - hyp(c.x - R.x, c.y - R.y)).slice(0, jackal ? 1 : 2);
    bodies.forEach((p) => { p.x = R.x + 0.7; p.y = R.y + (r() - 0.5); p.bound = true; R.def.push(p.id); p.stam = clamp((p.stam || 100) - 4, 0, 100); });
    if (r() < 0.06) { flashT(w, false, (jackal ? 'Jackal' : 'Counter-ruck') + ' off your feet — PENALTY against you.'); stopPlay(w, { type: 'penalty_us', x: R.x, y: R.y, why: 'off feet at the ruck' }); return true; }
    const pWin = ((early ? 0.13 : 0.04) + (quick ? 0.05 : 0) + (jackal ? 0.02 : 0)) * (bodies[0] ? (jackal ? 0.45 + 0.85 * bodies[0].jackal : 0.6 + 0.5 * bodies[0].power) : 1);
    if (r() < pWin) {
      w.stats.dTurnovers++;
      if (jackal) { flashT(w, true, 'JACKAL! #' + (bodies[0] ? bodies[0].num : '') + ' gets his hands on it — PENALTY to you!'); stopPlay(w, { type: 'penalty_them', x: R.x, y: R.y, why: 'holding on' }); }
      else { flashT(w, true, 'COUNTER-RUCK! You drive over the ball!'); stopPlay(w, { type: 'turnover', x: R.x, y: R.y, why: 'Counter-ruck', live: true, holder: bodies[0] ? bodies[0].id : null }); }
      return true;
    }
    R.availAt = (R.availAt || w.t) + (early ? 1.2 : 0.6); R.slowed = true;
    flashT(w, early, early ? (jackal ? 'Jackal slows their ball right down.' : 'Counter-ruck slows their ball right down.') : 'Too late at the ruck — ' + bodies.length + ' out of your line.');
    return true;
  }
  // Drawn runner lines (absolute points) for the next phase.
  function setRuns(w, runs) { w.queuedRuns = Object.assign(w.queuedRuns || {}, runs); }

  // ---------- stop ----------
  function stopPlay(w, s) {
    if (w.mode === 'stopped') return;
    if (s.type === 'try') creditHabits(w, 2);
    if (w.advantage && (s.type === 'turnover' || s.type === 'touch_them' || s.type === 'penalty_them')) {
      const a = w.advantage; w.advantage = null;
      say(w, 'Back for the penalty — ' + a.why + '.', 'good');
      s = { type: 'penalty_us', x: a.x, y: a.y, why: a.why };
    } else if (s.type === 'try') w.advantage = null;
    // a turnover in open play is NOT a stoppage: possession just changes hands
    if (s.type === 'turnover' && s.live && w.allowSwap && s.holder != null) return swapPossession(w, s.holder, s.why);
    w.mode = 'stopped'; w.stop = s; w.pending = null; w.carrier = null; w.script = null;
  }

  // Flip the world so the team that just won the ball becomes the attacking side
  // (the sim always has the attack going towards +x). Positions are mirrored, so
  // nothing jumps on screen — the renderer mirrors the other way.
  function swapPossession(w, holderId, why) {
    if (w.learn) w.learn.poss = [];
    const newHolder = w.players[holderId];
    for (const p of w.players) {
      p.x = 100 - p.x; p.vx = -p.vx; p.tx = 100 - p.tx;
      p.team = p.team === 'A' ? 'D' : 'A';
      p.bound = false; p.lock = null; p.run = null; p.retreat = false; p.kOff = false; p.shooter = false; p.shoot = null; p.charge = 0;
      if (p.role === 'chase' || p.role === 'toRuck') p.role = '';
      if (p.ground > 1.2) p.ground = 0.6;
    }
    const t = w.A; w.A = w.D; w.D = t;
    w.userDefending = !w.userDefending;
    w.swaps = (w.swaps || 0) + 1;
    w.mode = 'play'; w.ruck = null; w.sp = null; w.maul = null; w.script = null; w.queuedRuns = null;
    w.chaseTo = null; w.spTimer = null; w.advantage = null; w.dpending = null; w.queued = null; w.jackalNext = false;
    w.phase = 0;
    newHolder.ground = 0;
    w.ball.state = 'held'; w.ball.holder = newHolder.id; w.ball.x = newHolder.x; w.ball.y = newHolder.y; w.ball.h = 0;
    w.carrier = { id: newHolder.id, mode: 'hold', startX: newHolder.x };
    w.pending = { kind: 'gather', t: w.t };
    const d = openDirAt(newHolder.y);
    w.halfback = (byNum(w.A, 9) || newHolder).id;
    attackShape(w, newHolder.x + 6, newHolder.y, d);
    defenceShape(w, newHolder.x + 9, newHolder.y, d, { bf: 1 });
    w.tPlay = w.t;
    say(w, w.userDefending ? 'Turnover (' + (why || '').toLowerCase() + ') — they counter. DEFEND!' : 'TURNOVER — your ball! Play on.', w.userDefending ? 'bad' : 'good');
  }

  // ---------- step ----------
  // ---------- defensive gas ----------
  const gasKey = (w) => (w.userDefending ? 'us' : 'them');
  // stamina lives on each player; the 'gas' numbers are each side's average (what the bar shows)
  const sideOf = (w, p) => ((p.team === 'A') !== w.userDefending ? 'us' : 'them');
  function syncGas(w) {
    const t = { us: 0, them: 0 }, n = { us: 0, them: 0 };
    for (const p of w.players) { const k = sideOf(w, p); t[k] += p.stam != null ? p.stam : 100; n[k]++; }
    w.gas = { us: t.us / Math.max(1, n.us), them: t.them / Math.max(1, n.them) };
  }
  function defGas(w) { return w.gas ? w.gas[gasKey(w)] : 100; }
  function spendGas(w, n) { for (const p of w.D) p.stam = clamp((p.stam != null ? p.stam : 100) - n, 0, 100); syncGas(w); }
  // Fatigue, two ways (research: rugby work:rest is about 1:4 for forwards, 1:6 for backs; the quick muscle fuel,
  // phosphocreatine, is ~65% back after 90s and ~85% after 6 min). STAM is short-term: it comes back fast at
  // stoppages and while walking/jogging. CAP is match fatigue: hard work wears it down slowly and stam can only
  // recover up to it. Half-time gives back about half the cap.
  const TAU_REST = 70, TAU_JOG = 45; // seconds
  function recover(w, secs) {
    for (const p of w.players) {
      if (p.stam == null) p.stam = 100; if (p.cap == null) p.cap = 100;
      p.stam += (p.cap - p.stam) * (1 - Math.exp(-secs / TAU_REST));
    }
    syncGas(w);
  }
  function halfTime(w) { for (const p of w.players) { p.cap = (p.cap != null ? p.cap : 100) + (100 - (p.cap != null ? p.cap : 100)) * 0.5; p.stam = p.cap; } syncGas(w); }
  function restGas(w, n) { if (n >= 100) halfTime(w); else recover(w, n); }
  // every metre the defence runs costs; holding intensity costs a lot; the attacking side gets a little back
  function burnGas(w, dt) {
    if (!w.gas) return;
    const C = w.userDefending ? w.ctrl : null;
    let team = 0;
    if (C && C.fwd > 0) team += 0.35;
    if (C && C.lat) team += 0.15;
    if (w.intense && w.userDefending) team += 5;
    // everyone pays for his own running (sprinting costs far more than jogging; defenders also pay the team's
    // effort); walking or jogging gets breath back; hard work slowly wears down the match cap
    for (const p of w.players) {
      if (p.stam == null) p.stam = 100; if (p.cap == null) p.cap = 100;
      const v = p.ground > 0 ? 0 : hyp(p.vx, p.vy) / Math.max(5, p.maxV);
      const def = p.team === 'D';
      const burn = ((v > 0.45 ? v * v * (def ? 1.6 : 1.1) : 0) + (def ? team : 0) + (p.bound ? 0.8 : 0)) * (p.fwd ? 1.15 : 1); // forwards: more contact, less rest
      if (burn > 0) { p.stam -= burn * dt; p.cap -= burn * dt * 0.06; }
      else p.stam += (p.cap - p.stam) * (1 - Math.exp(-dt / TAU_JOG));
      p.cap = clamp(p.cap, 45, 100); p.stam = clamp(p.stam, 0, p.cap);
    }
    syncGas(w);
    if (defGas(w) <= 0) w.intense = false;
  }
  function step(w, dt) {
    if (w.mode === 'stopped' || w.mode === 'idle') return;
    w.t += dt;
    const lt = w.userDefending && w.ctrl ? w.ctrl.lat * 7 : 0;
    w.lineShift = (w.lineShift || 0) + clamp(lt - (w.lineShift || 0), -7 * dt, 7 * dt);
    aiAttack(w);
    aiDefence(w);
    integrate(w, dt);
    burnGas(w, dt);
    if (w.mode === 'ruck' && w.ruck) ruckUpdate(w);
    if (w.mode === 'maul' && w.maul) maulUpdate(w, dt);
    if (w.mode === 'stopped') return;
    if (w.maul && w.maulWeak) w.maul.v *= 0.97;
    if (w.spTimer && w.t >= w.spTimer.at) { const fn = w.spTimer.fn; w.spTimer = null; fn(); }
    ballUpdate(w, dt);
    if (w.mode === 'stopped') return;
    contact(w, dt);
    runScript(w);
    for (const p of w.D) if (p.shoot && p.shoot.until <= w.t) {
      if (!p.shoot.good && w.userDefending) say(w, 'Your shooter jumped early — there was a hole behind him.', 'bad');
      p.shoot = null; p.shooter = false;
    }
    if (w.ball.state === 'held' || w.mode === 'ruck') { for (const p of w.A) p.kOff = false; } else kickOnside(w);
    if (w.advantage && w.t - w.advantage.t > 5) { w.advantage = null; say(w, 'Advantage over.', 'neutral'); }
  }

  // ---------- scenario setups ----------
  function resetPlayers(w) {
    for (const p of w.players) p.goPosts = false;
    w.icept = null; w.spCover = null;
    if (w.learn) w.learn.poss = [];
    w.players.forEach((p) => { p.ground = 0; p.bound = false; p.lock = null; p.run = null; p.retreat = false; p.role = ''; p.vx = 0; p.vy = 0; p.shoot = null; p.charge = 0; p.shooter = false; p.kOff = false; });
    w.markCall = false;
    w.mode = 'play'; w.ruck = null; w.sp = null; w.maul = null; w.pending = null; w.carrier = null; w.script = null;
    w.queuedRuns = null; w.advantage = null; w.stop = null; w.chaseTo = null; w.spTimer = null; w.events = [];
    w.phase = 0; w.tPlay = w.t; w.dpending = null; w.jackalNext = false;
    const r = w.rng;
    void r;
  }
  function place(p, x, y) { p.x = x; p.y = clamp(y, 0.5, 69.5); p.tx = p.x; p.ty = p.y; }

  // Open-play ruck (turnover won, restart regather, etc.)
  function setupRuck(w, x, y, opts = {}) {
    resetPlayers(w);
    const r = w.rng, d = openDirAt(y);
    // rough positions first, then let the shape functions place targets
    w.A.forEach((p) => place(p, x - 4 - r() * 12, y + (r() - 0.5) * 40));
    w.D.forEach((p) => place(p, x + 2 + r() * (opts.scrambled ? 6 : 12), y + (r() - 0.5) * 50));
    if (opts.scrambled) w.D.slice(0, 5).forEach((p) => place(p, x - 1 - r() * 5, y + (r() - 0.5) * 12));
    const c = byNum(w.A, 6); place(c, x, y);
    const nine = byNum(w.A, 9); place(nine, x - 3, y - d * 2);
    w.halfback = nine.id;
    attackShape(w, x, y, d);
    if (!opts.scrambled) w.A.forEach((p) => { if (p !== c && p !== nine) place(p, p.slotX + (r() - 0.5) * 3, p.slotY + (r() - 0.5) * 3); });
    startRuck(w, x, y, c, false);
    if (!opts.scrambled) w.D.forEach((p) => { if (!p.retreat && p.role !== 'toRuck') place(p, p.slotX + (r() - 0.5) * 2, p.slotY + (r() - 0.5) * 3); });
    w.phase = 0;
  }

  // A player of yours holding the ball with the opposition chasing (kick return / restart).
  function setupCatch(w, x, y, chaseGap) {
    resetPlayers(w);
    const r = w.rng, d = openDirAt(y);
    const c = byNum(w.A, 15); place(c, x, y);
    w.A.forEach((p) => { if (p !== c) place(p, x + 3 + r() * 22, y + (r() - 0.5) * 46); });
    const wing1 = byNum(w.A, 11), wing2 = byNum(w.A, 14);
    place(wing1, x + 2, clamp(y - 12, 3, 67)); place(wing2, x + 2, clamp(y + 12, 3, 67));
    const gap = chaseGap || 14;
    w.D.forEach((p, i) => place(p, x + gap + r() * 10, 4 + i * 4.4 + (r() - 0.5) * 3));
    w.halfback = byNum(w.A, 9).id;
    attackShape(w, x + 8, y, d);
    defenceShape(w, x + gap, y, d, { bf: 1 });
    w.tPlay = w.t - 0.2;
    w.ball.state = 'held'; w.ball.holder = c.id;
    w.carrier = { id: c.id, mode: 'hold', startX: x };
    w.pending = { kind: 'gather', t: w.t };
  }

  // ---------- kick-offs and restarts (Law 12) ----------
  // The kicking team is A, kicking towards +x: a kick-off from the centre of halfway (it must reach their 10m line), a
  // 22 drop-out from the kicker's 22 or a goal-line drop-out from his goal line (it must cross the 22 / the 5m line).
  // The chase line stands level with the ball, seven forwards split either side of the kicker, wings on the edges, two
  // back; the receivers stand at least 10m away (beyond the sanction line for a drop-out) in pods, the back three deep.
  // Real teams rarely kick to the middle: it goes left or right, high to the 10m line, high to the 22, or long and deep.
  const RESTART = { ko: { x0: 50, min: 10, name: 'KICK-OFF' }, '22': { x0: 22, min: 0.5, name: '22 DROP-OUT' }, gl: { x0: 0.5, min: 4.5, name: 'GOAL-LINE DROP-OUT' } };
  const KO_KICKS = { // depth past the kicker; hang time; apex; the kicking team's chance when both sides are under it
    short: { d: 11.5, dur: 3.3, apex: 16, win: 0.3 }, // hung up just past their 10m for your forwards (retained about 1 in 4 at Test level)
    mid: { d: 27, dur: 4.3, apex: 22, win: 0.2 }, // high to the receivers' 22 (or 10m past halfway on a drop-out): wings and centres contest
    long: { d: 43, dur: 3.7, apex: 15, win: 0.05 }, // long and deep to the corner: no contest; pin them in and make them kick out
  };
  const RECV = { // the receiving team's set-up: who stands where (x = metres past the kicker's ball, y = across)
    standard: { pod: 13, mid: 20, wide: 28, back: 36, fb: 42 },
    deep: { pod: 14, mid: 24, wide: 36, back: 41, fb: 45 }, // the back three deep: wait for the long one
    front: { pod: 11.5, mid: 15, wide: 20, back: 27, fb: 37 }, // stack the front: forwards and centres up for the short one
  };
  function setupRestart(w, kind = 'ko', recv = 'standard') {
    resetPlayers(w);
    const R = RESTART[kind] || RESTART.ko, x0 = R.x0, r = w.rng;
    w.restart = { kind, x0, minX: x0 + R.min, recv, name: R.name };
    const kicker = byNum(w.A, kind === 'ko' ? 10 : r() < 0.5 ? 10 : 15);
    place(kicker, x0 - 0.6, 35);
    const fwd = [1, 2, 3, 4, 5, 6, 7, 8], ys = [13, 19, 25, 30.5, 39.5, 45, 51, 57];
    fwd.forEach((n, i) => { const p = byNum(w.A, n); if (p !== kicker) place(p, x0 - 1.4 - r() * 0.8, ys[i]); });
    const set = (n, x, y) => { const p = byNum(w.A, n); if (p && p !== kicker) place(p, x, y); };
    set(11, x0 - 1.6, 4); set(14, x0 - 1.6, 66); set(12, x0 - 1.8, 8.5); set(13, x0 - 1.8, 61.5);
    set(9, x0 - 9, 35); set(15, x0 - 18, 35); set(10, x0 - 12, 30);
    placeReceivers(w, recv);
    for (const p of w.players) { p.slotX = p.x; p.slotY = p.y; }
    w.Lx = x0 + R.min + 0.5; w.halfback = byNum(w.A, 9).id;
    w.ball.state = 'held'; w.ball.holder = kicker.id; w.ball.x = kicker.x + 0.6; w.ball.y = 35; w.ball.h = 0;
    w.carrier = null; w.pending = null; w.mode = 'idle'; w.tPlay = w.t;
    return kicker;
  }
  function placeReceivers(w, recv) {
    const R = w.restart, x0 = R.x0, F = RECV[recv] || RECV.standard, r = w.rng, base = Math.max(R.minX + 0.5, x0 + F.pod) - x0;
    R.recv = recv;
    const at = (n, dx, y) => { const p = byNum(w.D, n); if (p) place(p, x0 + Math.max(base, dx) + (r() - 0.5) * 0.8, y + (r() - 0.5) * 1.2); };
    // front pods (a jumper with a lifter each side) on both sides, the 8 and 7 behind, 9 in the middle, 10 deep
    at(2, F.pod, 12); at(4, F.pod + 0.8, 15.5); at(1, F.pod, 19); at(3, F.pod, 51); at(5, F.pod + 0.8, 54.5); at(6, F.pod, 58);
    at(8, F.mid, 27); at(7, F.mid, 43); at(9, F.mid + 2, 35);
    at(12, F.wide, 22); at(13, F.wide, 48); at(10, F.back - 4, 35);
    at(11, F.back, 9); at(14, F.back, 61); at(15, F.fb, 35);
    for (const p of w.D) { p.slotX = p.x; p.slotY = p.y; }
  }
  // the receivers change their set-up before the kick (and the kicking team can read it)
  function setReceive(w, recv) { if (w.restart) placeReceivers(w, recv); }
  // where each restart kick will land (before the kicker's own error): 'short' / 'mid' / 'long', side -1 = his left
  function restartSpot(w, type, side) {
    const R = w.restart, K = KO_KICKS[type] || KO_KICKS.long;
    const y = type === 'long' ? (side < 0 ? 8 : 62) : side < 0 ? 15 : 55;
    return { x: Math.min(R.x0 + K.d, 97), y };
  }
  function restartKick(w, type, side) {
    const R = w.restart; if (!R) return false;
    const h = holder(w) || byNum(w.A, 10), K = KO_KICKS[type] || KO_KICKS.long, to = restartSpot(w, type, side), r = w.rng;
    to.x += (r() - 0.5) * 2; to.y += (r() - 0.5) * 3;
    // the receivers' set-up changes the odds: stacked at the front kills the short one, sitting deep gifts it
    const recvMod = { standard: 1, front: { short: 0.6, mid: 0.9, long: 1 }, deep: { short: 1.4, mid: 0.85, long: 1 } }[R.recv || 'standard'];
    const win = K.win * (typeof recvMod === 'number' ? recvMod : recvMod[type]);
    w.mode = 'play'; w.tPlay = w.t;
    kick(w, h, 'ko', to, K.dur, K.apex);
    if (w.ball.state !== 'air') return true; // (charged down: can't happen at a restart, but be safe)
    w.ball.air.ko = { kind: R.kind, type, minX: R.minX, win };
    // the whole chase line goes (two stay back), straight at where it will land
    const back = new Set([9, 15]);
    w.A.forEach((p) => { if (p !== h && !back.has(p.num) && free(p)) p.role = 'chase'; });
    w.chaseTo = { x: Math.min(w.ball.air.to.x, 104), y: clamp(w.ball.air.to.y, 1, 69) };
    say(w, (R.kind === 'ko' ? 'Kick-off' : R.kind === '22' ? 'Drop-out' : 'Goal-line drop-out') + ': ' + (type === 'short' ? 'hung up short' : type === 'mid' ? 'high and contestable' : 'long and deep') + '...', 'neutral');
    w.restart = null;
    return true;
  }

  // Quick tap at a penalty / free kick.
  function setupTap(w, x, y) {
    resetPlayers(w);
    const r = w.rng, d = openDirAt(y);
    const c = byNum(w.A, 9); place(c, x, y);
    w.A.forEach((p) => { if (p !== c) place(p, x - 2 - r() * 12, y + (r() - 0.5) * 44); });
    w.halfback = c.id;
    attackShape(w, x + 1, y, d);
    w.D.forEach((p) => place(p, x + 1 + r() * 7, y + (r() - 0.5) * 40));
    defenceShape(w, x + 10, y, d);
    w.D.forEach((p) => { p.retreat = true; });
    w.Lx = x + 10;
    w.tPlay = w.t;
    w.ball.state = 'held'; w.ball.holder = c.id;
    w.carrier = { id: c.id, mode: 'hold', startX: x };
    w.pending = { kind: 'catch', t: w.t };
  }

  function setupLineout(w, x, side) {
    resetPlayers(w);
    x = clamp(x, 6, 94);
    const touchY = side > 0 ? 0 : 70, inn = side > 0 ? 1 : -1;
    const at = (m) => touchY + inn * m;
    const d = inn; // open side is away from the touchline
    w.dir = d;
    const fw = w.A.filter((p) => p.fwd && p.num !== 2);
    place(byNum(w.A, 2), x, at(-0.6));
    fw.forEach((p, i) => { place(p, x - 0.6, at(5.5 + i * 1.4)); p.lock = 'lineout'; });
    byNum(w.A, 2).lock = 'lineout';
    const nine = byNum(w.A, 9); place(nine, x - 2, at(13)); w.halfback = nine.id;
    attackShape(w, x - 1, at(13), d);
    w.A.forEach((p) => { if (!p.fwd && p !== nine) place(p, Math.min(p.slotX, x - 9), p.slotY); });
    const dfw = w.D.filter((p) => p.fwd && p.num !== 2);
    place(byNum(w.D, 2), x + 1.5, at(3));
    dfw.forEach((p, i) => { place(p, x + 0.6, at(5.5 + i * 1.4)); p.lock = 'lineout'; });
    byNum(w.D, 2).lock = 'lineout';
    defenceShape(w, x + 10, at(13), d, { bf: 1, sp: true });
    w.D.forEach((p) => { if (!p.lock) place(p, p.slotX, p.slotY); });
    w.sp = { type: 'lineout', x, y: at(13), touchY, inn };
    w.mode = 'set';
    w.ball.state = 'held'; w.ball.holder = byNum(w.A, 2).id;
    w.attRef = { x: x - 1, y: at(13) };
  }

  // jumpers: front=2nd in line, middle=4th, back=6th
  function lineoutThrow(w, call, won) {
    const sp = w.sp;
    const idx = { front: 1, middle: 3, maul: 3, back: 5, quick: 1 }[call];
    const fw = w.A.filter((p) => p.lock === 'lineout' && p.num !== 2);
    const jumper = fw[idx] || fw[0];
    const hooker = byNum(w.A, 2);
    w.ball.state = 'air';
    w.ball.air = { kind: 'throw', from: { x: hooker.x, y: hooker.y }, to: { x: jumper.x, y: jumper.y }, t0: w.t, dur: 0.7, apex: 3.5 };
    w.spTimer = {
      at: w.t + 0.72, fn: () => {
        if (!won) {
          say(w, call === 'quick' ? 'Quick throw goes astray.' : 'STOLEN! They read the call.', 'bad');
          return stopPlay(w, { type: 'turnover', x: sp.x, y: sp.touchY === 0 ? 10 : 60, why: 'Lineout lost' });
        }
        w.ball.state = 'held'; w.ball.holder = jumper.id;
        if (call === 'maul') {
          const att = [jumper.id, ...w.A.filter((p) => p.fwd && p !== jumper).slice(0, 6).map((p) => p.id)];
          const def = w.D.filter((p) => p.fwd).slice(0, 6).map((p) => p.id);
          att.forEach((id, i) => { const p = w.players[id]; p.lock = 'maul'; p.y = jumper.y + ((i % 3) - 1) * 0.9; });
          def.forEach((id, i) => { const p = w.players[id]; p.lock = 'maul'; p.y = jumper.y + ((i % 3) - 1) * 0.9; });
          w.mode = 'maul'; w.sp = null;
          w.maul = { x: jumper.x, y: jumper.y, v: 1.4 + w.rng() * 0.8, t0: w.t, att, def, carrier: jumper.id };
          w.D.forEach((p) => { if (!p.lock) p.retreat = false; });
          defenceShape(w, jumper.x + 1, jumper.y, w.dir);
          return;
        }
        // off the top to the 9
        const nine = w.players[w.halfback];
        w.ball.state = 'air';
        w.ball.air = { kind: 'throw', from: { x: jumper.x, y: jumper.y }, to: { x: nine.x, y: nine.y }, t0: w.t, dur: 0.35, apex: 1 };
        w.spTimer = { at: w.t + 0.36, fn: () => { w.ball.state = 'held'; w.ball.holder = nine.id; w.pending = { kind: 'set', t: w.t }; } };
      },
    };
  }

  function setupScrum(w, x, y) {
    resetPlayers(w);
    x = clamp(x, 6, 94); y = clamp(y, 15, 55);
    const d = openDirAt(y);
    w.dir = d;
    const pack = [[-0.8, -1.2], [-0.8, 0], [-0.8, 1.2], [-2, -0.6], [-2, 0.6], [-2.4, -1.9], [-2.4, 1.9], [-3.4, 0]];
    w.A.filter((p) => p.fwd).forEach((p, i) => { place(p, x + pack[i][0], y + pack[i][1]); p.lock = 'scrum'; });
    w.D.filter((p) => p.fwd).forEach((p, i) => { place(p, x - pack[i][0], y + pack[i][1]); p.lock = 'scrum'; });
    const nine = byNum(w.A, 9); place(nine, x - 1, y - d * 2.2); w.halfback = nine.id;
    attackShape(w, x - 1, y, d);
    w.A.forEach((p) => { if (!p.fwd && p !== nine) place(p, Math.min(p.slotX, x - 5.5), p.slotY); });
    place(byNum(w.D, 9), x + 1, y + d * 2.2); // their 9 tracks the ball on the open side
    byNum(w.D, 9).lock = 'scrum';
    defenceShape(w, x + 5, y, d, { bf: 1, sp: true });
    w.D.forEach((p) => { if (!p.lock) place(p, p.slotX, p.slotY); });
    w.sp = { type: 'scrum', x, y };
    w.mode = 'set';
    w.ball.state = 'ruck'; w.ball.x = x - 0.3; w.ball.y = y; w.ball.holder = -1;
    w.attRef = { x: x - 1, y };
  }
  function scrumBall(w, call) {
    const sp = w.sp;
    if (call === 'eight') {
      w.spTimer = { at: w.t + 1.2, fn: () => {
        const eight = byNum(w.A, 8);
        ballPlayed(w);
        eight.ground = 0;
        w.ball.state = 'held'; w.ball.holder = eight.id;
        // No. 8 picks and swings round the blind side of the scrum: out wide behind his
        // own flanker first, then turns upfield — never straight through the packs
        const bs = -w.dir;
        w.carrier = {
          id: eight.id, mode: 'run', pick: true, startX: eight.x,
          pts: [[sp.x - 2.4, clamp(sp.y + bs * 3.0, 3, 67)], [sp.x + 0.8, clamp(sp.y + bs * 4.2, 3, 67)]], wp: 0,
          px: sp.x + 12, py: clamp(sp.y + bs * 5.0, 3, 67),
        };
        // their pack is still bound for a moment as he breaks off the base
        w.D.forEach((p) => { if (p.fwd) p.ground = Math.max(p.ground, 0.55); });
      } };
      return;
    }
    w.spTimer = { at: w.t + (call === 'slow' ? 2.2 : 1.2), fn: () => {
      const nine = w.players[w.halfback];
      w.ball.state = 'held'; w.ball.holder = nine.id;
      w.pending = { kind: 'set', t: w.t };
    } };
  }

  // Conversion / penalty kick at goal: kicker on the tee, defenders where the law puts them.
  function setupGoalKick(w, x, y, type) {
    resetPlayers(w);
    const r = w.rng;
    const k = byNum(w.A, 10);
    place(k, x - 1, y);
    w.A.forEach((p) => { if (p !== k) place(p, x - 6 - r() * 12, clamp(y + (r() - 0.5) * 40, 2, 68)); });
    if (type === 'conv') w.D.forEach((p, i) => place(p, 100.6 + (i % 3) * 0.8, clamp(22 + i * 1.9, 2, 68))); // behind their try line
    else w.D.forEach((p, i) => place(p, Math.min(108, x + 11 + (i % 4) * 3), clamp(10 + i * 3.6, 2, 68)));
    w.ball.state = 'tee'; w.ball.holder = -1; w.ball.x = x; w.ball.y = y; w.ball.h = 0;
    w.mode = 'idle'; w.userDefending = false;
    w.kickerId = k.id;
  }
  function moveGoalKick(w, x, y) {
    const k = w.players[w.kickerId];
    if (k) place(k, x - 1, y);
    w.ball.x = x; w.ball.y = y;
  }

  return {
    goalProbSpot, bestBack, setupGoalKick, moveGoalKick,
    createWorld, step, options, act, aimSpot, kickRange, defOptions, applyPlay, setRuns, previewPlay, defCall,
    setupRuck, setupCatch, setupTap, setupRestart, setReceive, restartSpot, restartKick, KO_KICKS, setupLineout, lineoutThrow, setupScrum, scrumBall,
    goalProb, convProb, makeRng, holder, defGas, restGas, PROFILE, DEF_SYSTEMS, DEF_FORMS, ATK_FORMS, ATK_ORDER, setAttackForm,
  };
});
