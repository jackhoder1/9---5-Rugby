/*
 * 9-5 Rugby — match engine (pure logic, no DOM).
 *
 * Coordinates: x = metres from YOUR try line (0) to THEIR try line (100).
 *              y = metres across the pitch, 0..70 (touchlines at 0 and 70).
 * You always attack towards x = 100. Defence is simulated (offense-only build).
 *
 * Every decision has a time window. The engine takes the option the player chose
 * and how long they took (seconds), and resolves it. Timing matters because
 * BOTH teams reorganise while the player thinks:
 *   attack shape  a(t) = a0 + (1-a0) * min(1, t / ATT_SET_TIME)
 *   defence shape d(t) = d0 + (1-d0) * min(1, t / DEF_SET_TIME)
 * Options that need structure (shifting wide) want a high a(t).
 * Options that exploit a broken defence want a low d(t).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Engine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ATT_SET_TIME = 2.2;   // seconds for your pods/backline to get in shape
  const DEF_SET_TIME = 3.2;   // seconds for the defence to realign (quick ball ~ <3s)
  const HALF = 2400;          // 40 minutes in game seconds

  const WINDOWS = {
    breakdown: 5,   // Law 15.17: "use it" — 5 seconds to play the ball
    lineout: 8,     // 30-second set-piece shot clock (compressed)
    scrum: 8,
    penalty: 10,    // Law 20.5: must be taken without delay
    freekick: 8,
    kickreturn: 4,
    restart: 8,
  };

  // ---------- helpers ----------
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
  const sig = (z) => 1 / (1 + Math.exp(-z));
  const pct = (p) => Math.round(p * 100) + '%';
  function normal(r, mu, sd) {
    const u = Math.max(1e-6, r()), v = r();
    return mu + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  const pickOne = (r, arr) => arr[Math.floor(r() * arr.length)];

  // Goal-kick success: falls with distance and with angle (more so when close to the line).
  function goalProb(x, y, drop) {
    const dx = 100 - x, dy = Math.abs(y - 35);
    const D = Math.hypot(dx, dy);
    const ang = (dy / 35) * clamp(1 - dx / 45, 0, 1);
    return clamp(sig(4.0 - 0.085 * D - 2.2 * ang - (drop ? 1.1 : 0)), 0.02, 0.97);
  }
  // Conversion: kicker walks back along the line through where the try was scored.
  function convProb(y) {
    const dy = Math.abs(y - 35);
    const back = clamp(10 + dy * 0.5, 10, 30);
    return goalProb(100 - back, y, false);
  }

  // ---------- state ----------
  function newMatch(opts = {}) {
    const seed = opts.seed != null ? opts.seed : Math.floor(Math.random() * 1e9);
    const s = {
      seed, rng: makeRng(seed),
      teams: { us: opts.usName || 'NINE-FIVE', them: opts.themName || 'RIVALS' },
      score: { us: 0, them: 0 },
      half: 1, clock: 0,
      timeScale: opts.timeScale || 4,          // Quick=4, Standard=2, Full=1
      oppStrength: opts.oppStrength != null ? opts.oppStrength : 0.5,
      fatigue: 0, narrow: 0.4, phase: 0,
      decision: null, over: false,
      stats: {
        tries: 0, conversions: 0, penGoals: 0, dropGoals: 0, lineBreaks: 0,
        turnovers: 0, pensWon: 0, pensConceded: 0, phases: 0, maxPhases: 0,
        decisions: 0, decisionTime: 0, timeouts: 0, oppTries: 0, lineoutsWon: 0, lineoutsLost: 0,
      },
    };
    const ev = [];
    ev.push(say('Kick-off! ' + s.teams.them + ' kick to you.', 'neutral'));
    kickoffReceive(s, ev);
    s.openingEvents = ev;
    return s;
  }

  const say = (text, tone = 'neutral') => ({ text, tone });
  const halfEnd = (s) => (s.half === 1 ? HALF : HALF * 2);
  function advance(s, secs) { s.clock += secs * s.timeScale; }
  function minute(s) { return Math.floor(s.clock / 60); }

  // Ball is dead: check the clock before restarting.
  function dead(s, ev, next) {
    if (s.clock >= halfEnd(s)) return endHalf(s, ev);
    next();
  }
  function endHalf(s, ev) {
    if (s.half === 1) {
      ev.push(say('HALF TIME  ' + s.score.us + ' - ' + s.score.them, 'whistle'));
      s.half = 2; s.clock = HALF; s.fatigue = 0; s.narrow = 0.4; s.phase = 0;
      ev.push(say('Second half. You kick off.', 'neutral'));
      setRestart(s);
    } else {
      ev.push(say('FULL TIME  ' + s.score.us + ' - ' + s.score.them, 'whistle'));
      s.over = true;
      s.decision = { type: 'fulltime', options: [], window: 0, ctx: { x: 50, y: 35 } };
    }
  }

  // ---------- decision builders ----------
  function makeOpt(id, label, desc, extra) { return Object.assign({ id, label, desc }, extra || {}); }

  function setBreakdown(s, p) {
    const r = s.rng;
    const x = clamp(p.x, 1, 99.5), y = clamp(p.y, 3, 67);
    const openDir = y < 35 ? 1 : -1;                 // which way is the wide side
    const openW = openDir > 0 ? 70 - y : y;
    const shortW = 70 - openW;
    const narrowNow = s.narrow;
    let backfield = narrowNow > 0.6 ? (r() < 0.55 ? 0 : 1) : (r() < 0.35 ? 1 : 2);
    if (p.d0 < 0.3 && r() < 0.5) backfield = Math.max(0, backfield - 1);
    const rush = r() < 0.35;
    const ctx = {
      x, y, openDir, openW, shortW, backfield, rush,
      a0: clamp(p.a0 - s.fatigue * 0.25, 0.05, 0.95), d0: clamp(p.d0, 0.05, 0.95),
      ruck: p.ruck || 'neutral', narrow: narrowNow, fatigue: s.fatigue,
      phase: s.phase + 1, layoutSeed: Math.floor(r() * 1e9),
      overtime: s.clock >= halfEnd(s) && (s.half === 1 || s.score.us >= s.score.them),
    };
    s.decision = { type: 'breakdown', window: WINDOWS.breakdown, ctx, options: breakdownOptions(s, ctx) };
  }

  function breakdownOptions(s, c) {
    const r = s.rng, dist = 100 - c.x;
    const cand = [];
    cand.push(['pick', 1 + (dist < 10 ? 2.5 : 0)]);
    cand.push(['pod9', 1.5]);
    if (c.openW >= 24) cand.push(['pod10', 1.0]);
    if (c.openW >= 28) cand.push(['wide', 1.4]);
    if (c.shortW >= 8 && c.shortW <= 25) cand.push(['blind', 1.5]);
    if (c.x < 50) cand.push(['clear', c.x < 22 ? 3.5 : 1.6]);
    if (c.x < 72) cand.push(['box', c.x < 40 ? 2 : 0.9]);
    if (dist <= 28 && dist > 5) cand.push(['grubber', 1.2]);
    if (dist <= 38 && dist > 6 && c.openW >= 30) cand.push(['cross', 1.1]);
    if (dist <= 42 && goalProb(c.x, c.y, true) >= 0.2) cand.push(['drop', 1.0]);
    cand.forEach((k) => (k[1] += r() * 1.2));
    cand.sort((a, b) => b[1] - a[1]);
    const n = Math.min(cand.length, 3 + Math.floor(r() * 3));
    let ids = cand.slice(0, n).map((k) => k[0]);
    if (!ids.includes('pick') && !ids.includes('pod9')) ids[ids.length - 1] = r() < 0.5 ? 'pick' : 'pod9';
    if (c.overtime) { if (ids.length >= 5) ids.pop(); ids.push('kickdead'); }
    const order = ['pick', 'pod9', 'pod10', 'wide', 'blind', 'box', 'clear', 'grubber', 'cross', 'drop', 'kickdead'];
    ids.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    return ids.map((id) => breakdownOptDef(id, c));
  }

  function breakdownOptDef(id, c) {
    switch (id) {
      case 'pick': return makeOpt(id, 'Pick & Go', 'Forward picks from the base. Low risk, short gain. Sucks defenders in.');
      case 'pod9': return makeOpt(id, 'Pod off 9', '9 hits a 3-man forward pod. Solid go-forward if the pod is set.');
      case 'pod10': return makeOpt(id, 'Pod off 10', '10 tips on to a forward runner. Moves the point of attack. Needs shape.');
      case 'wide': return makeOpt(id, 'Shift It Wide', 'Spin to the backs. Big reward vs a narrow, scrambling D. Risky if you are not set.');
      case 'blind': return makeOpt(id, 'Attack Blindside', '9 and the wing hit the short side. Deadly when the D has folded open.');
      case 'box': return makeOpt(id, 'Box Kick', '9 kicks high to contest. Trades the ball for territory.');
      case 'clear': return c.x < 22
        ? makeOpt(id, 'Clear to Touch', 'Inside your 22 you can kick straight out and keep the ground. Their lineout.')
        : makeOpt(id, 'Kick for 50:22', 'Kick from your half to bounce out in their 22 = YOUR lineout. Needs an empty backfield.');
      case 'grubber': return makeOpt(id, 'Grubber in Behind', 'Kick through the line. Works vs a rush D or an empty backfield.');
      case 'cross': return makeOpt(id, 'Crossfield Kick', '10 kicks to the far wing. Best when the D is narrow.');
      case 'drop': return makeOpt(id, 'Drop Goal', '3 points if it goes over. Best off quick, clean ball.', { pct: goalProb(c.x, c.y, true) });
      case 'kickdead': return makeOpt(id, 'Kick It Dead', 'Clock is red. Boot it out to end the half.');
    }
  }

  function setLineout(s, x, side, p = {}) {
    const r = s.rng;
    x = clamp(x, 5, 95);
    const y = side > 0 ? 0 : 70; // touchline the lineout is on
    const read = pickOne(r, ['front', 'middle', 'back']);
    const cueTrue = r() < 0.75;
    const cue = cueTrue ? read : pickOne(r, ['front', 'middle', 'back'].filter((k) => k !== read));
    const dist = 100 - x;
    const opts = [];
    if (p.quick) opts.push(makeOpt('quick', 'Quick Throw', 'Throw it in before their lineout forms. Gone in 2 seconds.', { expires: 2 }));
    opts.push(makeOpt('front', 'Front Ball → Peel', 'Safest throw. Forwards peel round the front.'));
    if (dist <= 25) opts.push(makeOpt('maul', 'Middle → Drive the Maul', 'Catch and drive. A maul inside their 22 is a try machine.'));
    else opts.push(makeOpt('middle', 'Middle → 9 to Pod', 'Middle jumper, 9 feeds a pod off the top.'));
    opts.push(makeOpt('back', 'Back Ball → Strike Move', 'Long throw, straight to the backs. Their backs are 10m away.'));
    s.decision = {
      type: 'lineout', window: WINDOWS.lineout, options: opts,
      ctx: { x, y: side > 0 ? 8 : 62, touchY: y, side, read, cue, layoutSeed: Math.floor(r() * 1e9) },
    };
  }

  function setScrum(s, x, y) {
    const r = s.rng;
    x = clamp(x, 5, 95); y = clamp(y, 15, 55); // scrum mark is at least 15m in, 5m out
    const openW = Math.max(y, 70 - y), shortW = 70 - openW;
    const opts = [
      makeOpt('eight', 'No. 8 Pick-Up', 'Power off the base. Great close to the line.'),
      makeOpt('strike', '9-10 Strike Move', 'First-phase backs move. Their backs must stay 5m back.'),
    ];
    if (shortW >= 12) opts.push(makeOpt('blind', 'Blindside Wing Move', '9 and the blind wing attack the short side.'));
    opts.push(makeOpt('drive', 'Drive for a Penalty', 'Squeeze their pack. Win a penalty... or give one away.'));
    s.decision = {
      type: 'scrum', window: WINDOWS.scrum, options: opts,
      ctx: { x, y, openDir: y < 35 ? 1 : -1, openW, shortW, layoutSeed: Math.floor(r() * 1e9) },
    };
  }

  function setPenalty(s, x, y, reason) {
    const r = s.rng;
    x = clamp(x, 5, 95); y = clamp(y, 5, 65);
    const gp = goalProb(x, y, false);
    const opts = [];
    if (gp >= 0.12) opts.push(makeOpt('goal', 'Kick at Goal', '3 points. 60-second shot clock, no pressure.', { pct: gp }));
    if (x < 95) opts.push(makeOpt('touch', 'Kick to the Corner', 'Kick for touch. YOUR throw at the lineout.'));
    opts.push(makeOpt('tap', 'Quick Tap & Go', 'Tap it fast before they retreat 10m. Speed is everything.'));
    opts.push(makeOpt('scrum', 'Take the Scrum', 'Choose a scrum instead. Backs get space off the set piece.'));
    s.decision = {
      type: 'penalty', window: WINDOWS.penalty, options: opts,
      ctx: { x, y, reason, gp, layoutSeed: Math.floor(r() * 1e9) },
    };
  }

  function setFreeKick(s, x, y, reason) {
    const r = s.rng;
    x = clamp(x, 5, 95); y = clamp(y, 5, 65);
    s.decision = {
      type: 'freekick', window: WINDOWS.freekick,
      options: [
        makeOpt('tap', 'Quick Tap & Go', 'Tap and run before they are back. No shot at goal from a free kick.'),
        makeOpt('kick', x < 22 ? 'Kick to Touch' : 'Kick for Territory', x < 22 ? 'From your 22 it goes out where it lands. Their throw.' : 'Long punt downfield. Their ball, your field position.'),
      ],
      ctx: { x, y, reason, layoutSeed: Math.floor(r() * 1e9) },
    };
  }

  function setKickReturn(s, x, y) {
    const r = s.rng;
    x = clamp(x, 2, 80); y = clamp(y, 8, 62);
    const chase = r(); // 0 = ragged chase, 1 = organised wall
    const opts = [makeOpt('counter', 'Counter-Attack', 'Run it back at a ragged chase. Isolation risk.')];
    if (x <= 22) opts.push(makeOpt('mark', 'Call a Mark', 'Clean catch in your 22: shout "Mark!" for a free kick.'));
    opts.push(makeOpt('kickback', 'Kick It Back', 'Return the kick. Play for territory.'));
    opts.push(makeOpt('carry', 'Carry & Set a Ruck', 'Take contact, wait for support. Safe.'));
    s.decision = {
      type: 'kickreturn', window: WINDOWS.kickreturn, options: opts,
      ctx: { x, y, chase, d0: chase, a0: 0.2, layoutSeed: Math.floor(r() * 1e9) },
    };
  }

  function setRestart(s) {
    const r = s.rng;
    s.decision = {
      type: 'restart', window: WINDOWS.restart,
      options: [
        makeOpt('short', 'Short Contestable', 'Hang it up 10m for your forwards to regather.'),
        makeOpt('long', 'Long to Their 22', 'Pin them deep. Make them kick it back.'),
      ],
      ctx: { x: 50, y: 35, layoutSeed: Math.floor(r() * 1e9) },
    };
  }

  // Opponent kicks off to you (start of match, after you score).
  function kickoffReceive(s, ev) {
    const r = s.rng;
    s.phase = 0;
    const x = 22 + r() * 14, y = 12 + r() * 46;
    if (r() < 0.08) {
      ev.push(say('Knock-on from the kick-off! Their scrum.', 'bad'));
      s.stats.turnovers++;
      return simOpp(s, x, ev, {});
    }
    ev.push(say('Clean catch at the restart.', 'neutral'));
    setBreakdown(s, { x, y, a0: 0.5, d0: 0.75, ruck: 'neutral' });
  }

  // ---------- live read (what the defence/attack look like at time t) ----------
  function read(dec, t) {
    const c = dec.ctx;
    const a = c.a0 != null ? c.a0 + (1 - c.a0) * clamp(t / ATT_SET_TIME) : 1;
    const d = c.d0 != null ? c.d0 + (1 - c.d0) * clamp(t / DEF_SET_TIME) : 1;
    const out = { a, d };
    if (dec.type === 'breakdown') {
      out.overlap = clamp((c.narrow - 0.35) * 3.5 + (1 - d) * 2.2 - (c.rush ? 0.3 : 0) - 0.3, -1, 3);
      const shortDef = c.narrow > 0.6 && d < 0.75 ? 0 : d < 0.5 ? 0 : 1;
      out.shortAtt = c.shortW >= 8 ? 2 : 1;
      out.shortDef = shortDef;
    }
    return out;
  }

  // ---------- resolve ----------
  function resolve(s, optId, t) {
    const dec = s.decision;
    const ev = [], an = [];
    s.stats.decisions++;
    s.stats.decisionTime += Math.min(t, dec.window);
    const timedOut = t >= dec.window || optId === '__timeout';
    if (timedOut) s.stats.timeouts++;
    const ctx = Object.assign({ an }, dec.ctx);
    switch (dec.type) {
      case 'breakdown': resolveBreakdown(s, dec, optId, t, timedOut, ev, an); break;
      case 'lineout': resolveLineout(s, dec, optId, t, timedOut, ev, an); break;
      case 'scrum': resolveScrum(s, dec, optId, t, timedOut, ev, an); break;
      case 'penalty': resolvePenalty(s, dec, optId, t, timedOut, ev, an); break;
      case 'freekick': resolveFreeKick(s, dec, optId, t, timedOut, ev, an); break;
      case 'kickreturn': resolveKickReturn(s, dec, optId, t, timedOut, ev, an); break;
      case 'restart': resolveRestart(s, dec, optId, t, timedOut, ev, an); break;
    }
    void ctx;
    return { events: ev, anim: an };
  }

  // Animation helpers (the renderer just follows these segments).
  const P = (x, y) => ({ x, y });
  function seg(an, kind, from, to, dur, label) { an.push({ kind, from, to, dur: dur || 0.6, label }); }

  // A generic carry. Returns nothing; sets next decision.
  function carry(s, ev, an, o) {
    const r = s.rng;
    const x0 = o.x0, y0 = o.y0;
    const ry = clamp(o.recvY != null ? o.recvY : y0, 3, 67);
    const recv = P(Math.max(-5, x0 - (o.depth || 0)), ry);
    if (o.depth || Math.abs(ry - y0) > 1) seg(an, 'pass', P(x0 - 0.5, y0), recv, 0.35 + Math.abs(ry - y0) / 60);
    const errP = clamp(o.errP + 0.003 * s.phase, 0, 0.6);

    if (r() < errP) {
      const inter = r() < (o.interceptShare || 0.2);
      s.stats.turnovers++;
      s.phase = 0;
      if (inter) {
        seg(an, 'pass', recv, P(recv.x + 3, ry), 0.3, 'INTERCEPT');
        ev.push(say('INTERCEPTED! Their winger reads it and is away.', 'bad'));
        return simOpp(s, recv.x + 3, ev, { tryBonus: 0.35 });
      }
      seg(an, 'run', recv, P(recv.x + 1.5, ry), 0.35, 'KNOCK-ON');
      ev.push(say(pickOne(r, ['Knock-on! Ball goes forward in contact.', 'Dropped it. Knock-on, their scrum.', 'Forward pass! Scrum to them.']), 'bad'));
      return dead(s, ev, () => simOpp(s, recv.x, ev, {}));
    }

    const dist = 100 - recv.x;
    // Line break
    if (r() < o.breakP) {
      s.stats.lineBreaks++;
      const gain = 14 + r() * 36;
      const nx = recv.x + gain;
      const ny = clamp(ry + (r() - 0.5) * 14, 4, 66);
      const rem = 100 - nx;
      if (nx >= 100 || r() < (rem < 20 ? 0.6 : rem < 40 ? 0.35 : 0.12)) {
        seg(an, 'run', recv, P(102, ny), 1.2, 'LINE BREAK');
        ev.push(say('LINE BREAK! ' + o.label + ' cuts them open...', 'good'));
        return scoreTry(s, ev, an, ny, 'runs in untouched');
      }
      seg(an, 'run', recv, P(nx, ny), 1.0, 'LINE BREAK');
      seg(an, 'tackle', P(nx, ny), P(nx, ny), 0.3);
      ev.push(say('LINE BREAK! +' + Math.round(nx - x0) + 'm before the cover scrambles back.', 'good'));
      advance(s, 30);
      s.phase++; s.stats.phases++;
      s.narrow = 0.3;
      return setBreakdown(s, { x: nx, y: ny, a0: 0.25, d0: 0.1, ruck: r() < 0.25 ? 'poor' : 'dominant' });
    }

    // Close-range finish
    if (o.tryP && dist <= (o.reach || 3)) {
      if (r() < o.tryP) {
        seg(an, 'run', recv, P(101, ry), 0.6);
        ev.push(say(o.label + ' — over the line!', 'good'));
        return scoreTry(s, ev, an, ry, 'powers over');
      }
    }

    let gain = normal(r, o.mu, o.sd);
    gain = Math.max(-2.5, gain);
    let nx = recv.x + gain;
    let ny = clamp(ry + (o.drift || 0) + (r() - 0.5) * 3, 2, 68);
    if (nx >= 100) {
      if (r() < 0.72) {
        seg(an, 'run', recv, P(101, ny), 0.7);
        ev.push(say(o.label + ' — reaches out and grounds it!', 'good'));
        return scoreTry(s, ev, an, ny, 'reaches over');
      }
      seg(an, 'run', recv, P(100.5, ny), 0.7, 'HELD UP');
      ev.push(say('HELD UP over the line! Goal-line drop-out to them.', 'bad'));
      s.phase = 0;
      return dead(s, ev, () => { ev.push(say('Drop-out lands at their 35. Your ball.', 'neutral')); setKickReturn(s, 62 + r() * 6, 15 + r() * 40); });
    }
    nx = Math.min(nx, 99.3);
    seg(an, 'run', recv, P(nx, ny), 0.5 + Math.max(0, gain) / 25);

    // Bundled into touch
    if ((ny < 6 || ny > 64) && r() < (o.touchP || 0.1)) {
      seg(an, 'tackle', P(nx, ny), P(nx, ny < 35 ? -1 : 71), 0.3, 'TOUCH');
      ev.push(say('Bundled into touch! Their lineout.', 'bad'));
      s.stats.turnovers++; s.phase = 0;
      return dead(s, ev, () => simOpp(s, nx, ev, {}));
    }

    seg(an, 'tackle', P(nx, ny), P(nx, ny), 0.3);
    let rq = 'neutral';
    if (gain >= o.mu + 1) rq = 'dominant';
    else if (gain < 1 || r() < (o.poorBias || 0)) rq = 'poor';

    // Defence infringes (advantage -> penalty)
    if (r() < (o.penForP || 0)) {
      s.stats.pensWon++;
      ev.push(say(pickOne(r, ['PENALTY to you! Defender offside at the ruck.', 'PENALTY to you! Hands in the ruck.', 'PENALTY to you! Not rolling away.', 'PENALTY to you! High tackle.']), 'good'));
      advance(s, 25);
      return setPenalty(s, nx, ny, 'Defensive infringement');
    }

    const g = Math.round(gain);
    const gtxt = g > 0 ? '+' + g + 'm' : g === 0 ? 'no gain' : g + 'm';
    const rtxt = rq === 'dominant' ? 'Dominant carry — quick ball!' : rq === 'poor' ? 'Isolated — slow ball, jackal threat.' : 'Ruck secured.';
    ev.push(say(o.label + ': ' + gtxt + '. ' + rtxt, rq === 'dominant' ? 'good' : rq === 'poor' ? 'bad' : 'neutral'));
    advance(s, 20 + r() * 12);
    s.phase++; s.stats.phases++;
    s.stats.maxPhases = Math.max(s.stats.maxPhases, s.phase);
    s.narrow = clamp(s.narrow + (o.narrowD || 0));
    s.fatigue = clamp(s.fatigue + (o.fatD || 0));
    const d0 = clamp(0.72 - 0.05 * gain - (rq === 'dominant' ? 0.2 : 0) + (rq === 'poor' ? 0.18 : 0), 0.1, 0.9);
    setBreakdown(s, { x: nx, y: ny, a0: o.nextA0 != null ? o.nextA0 : 0.5, d0, ruck: rq });
  }

  function scoreTry(s, ev, an, y, how) {
    const r = s.rng;
    s.score.us += 5; s.stats.tries++;
    ev.push(say('TRY! ' + s.teams.us + ' ' + (how || 'score') + '.  +5', 'score'));
    const cp = convProb(y);
    if (r() < cp) { s.score.us += 2; s.stats.conversions++; ev.push(say('Conversion is good (' + pct(cp) + ').  +2', 'score')); }
    else ev.push(say('Conversion misses (' + pct(cp) + ').', 'neutral'));
    an.push({ kind: 'try', from: P(101, y), to: P(101, y), dur: 1.2, label: 'TRY!' });
    advance(s, 70);
    s.phase = 0; s.fatigue = clamp(s.fatigue - 0.3); s.narrow = 0.4;
    dead(s, ev, () => { ev.push(say(s.teams.them + ' kick off to you.', 'neutral')); kickoffReceive(s, ev); });
  }

  // Simulated opposition possession (no defence controls in this build).
  function simOpp(s, x, ev, m = {}) {
    const r = s.rng, str = s.oppStrength;
    s.phase = 0; s.fatigue = clamp(s.fatigue - 0.35); s.narrow = 0.4;
    advance(s, 50 + r() * 80);
    const prox = clamp(1 - x / 100);
    const pTry = clamp((0.05 + 0.4 * prox * prox) * (0.55 + 0.9 * str) + (m.tryBonus || 0), 0, 0.9);
    const pPen = 0.05 + (x < 50 ? 0.09 : 0.02) + (m.penBonus || 0);
    const roll = r();
    const name = s.teams.them;
    if (roll < pTry) {
      const y = 5 + r() * 60;
      s.score.them += 5; s.stats.oppTries++;
      ev.push(say(pickOne(r, [name + ' go through the phases and score. TRY.', name + ' break down the wing — TRY.', name + ' maul it over. TRY.']) + '  +5', 'oppscore'));
      if (r() < convProb(y) * (0.8 + 0.3 * str)) { s.score.them += 2; ev.push(say('They convert.  +2', 'oppscore')); }
      return dead(s, ev, () => { ev.push(say('Your kick-off.', 'neutral')); setRestart(s); });
    }
    if (roll < pTry + pPen) {
      const gx = clamp(x, 15, 60);
      if (r() < goalProb(100 - gx, 35, false) + 0.1) {
        s.score.them += 3;
        ev.push(say('You concede a penalty and ' + name + ' kick the goal.  +3', 'oppscore'));
        return dead(s, ev, () => { ev.push(say('Your kick-off.', 'neutral')); setRestart(s); });
      }
      ev.push(say(name + ' miss a penalty goal. 22 drop-out... it is your ball.', 'good'));
      return dead(s, ev, () => setKickReturn(s, 22 + r() * 16, 10 + r() * 50));
    }
    // No score
    if (x < 35) {
      if (r() < 0.55) {
        const nx = Math.max(2, x - r() * 8);
        ev.push(say('Goal-line stand! You turn them over at the ' + Math.round(nx) + '.', 'good'));
        return setBreakdown(s, { x: nx, y: 10 + r() * 50, a0: 0.3, d0: 0.35, ruck: 'neutral' });
      }
      s.stats.pensWon++;
      ev.push(say('They are penalised holding on. PENALTY to you.', 'good'));
      return dead(s, ev, () => setPenalty(s, Math.max(5, x - r() * 6), 10 + r() * 50, 'Holding on'));
    }
    const r2 = r();
    if (r2 < 0.12 + (m.turnBonus || 0)) {
      const nx = clamp(x - r() * 20, 5, 90);
      ev.push(say('TURNOVER! Your jackal wins it back at the ' + Math.round(nx) + '. Their D is a mess.', 'good'));
      return dead(s, ev, () => setBreakdown(s, { x: nx, y: 8 + r() * 54, a0: 0.3, d0: 0.15, ruck: 'neutral' }));
    }
    if (r2 < 0.55) {
      const lx = clamp(x - 15 - r() * 25, 6, 90);
      ev.push(say(name + ' kick for touch. Your lineout at the ' + Math.round(lx) + '.', 'neutral'));
      return dead(s, ev, () => setLineout(s, lx, r() < 0.5 ? 1 : -1, { quick: r() < 0.5 }));
    }
    const cx = clamp(x - 25 - r() * 20, 3, 70);
    ev.push(say(name + ' kick long. You field it at the ' + Math.round(cx) + '.', 'neutral'));
    return dead(s, ev, () => setKickReturn(s, cx, 10 + r() * 50));
  }

  function oppPenalty(s, x, y, ev, why) {
    s.stats.pensConceded++;
    ev.push(say('PENALTY against you: ' + why + '.', 'bad'));
    s.phase = 0;
    simOpp(s, x, ev, { penBonus: 0.25, tryBonus: x < 40 ? 0.05 : 0 });
  }

  // ---------- breakdown resolution ----------
  function resolveBreakdown(s, dec, id, t, timedOut, ev, an) {
    const r = s.rng, c = dec.ctx;
    const x = c.x, y = c.y, dist = 100 - x;
    if (timedOut) {
      ev.push(say('"USE IT!" ...5 seconds gone. Scrum to them (Law 15.17).', 'bad'));
      s.stats.turnovers++; s.phase = 0;
      return dead(s, ev, () => simOpp(s, x, ev, {}));
    }
    // Jackal threat grows the longer the ball sits at a poor ruck.
    const pJ = c.ruck === 'poor' ? 0.04 + 0.06 * t : c.ruck === 'neutral' ? 0.01 + 0.008 * t : 0;
    if (r() < pJ) {
      seg(an, 'tackle', P(x, y), P(x, y), 0.4, 'JACKAL');
      return oppPenalty(s, x, y, ev, 'their 7 jackals the ball, holding on');
    }
    const R = read(dec, t);
    const a = R.a, d = R.d, q = 1 - d, fat = s.fatigue;
    const edge = (need) => q * 0.9 - (1 - a) * need * 1.2;
    const dir = c.openDir;
    const dom = c.ruck === 'dominant' ? 1 : 0;
    seg(an, 'ruck', P(x, y), P(x, y), 0.25, c.ruck === 'dominant' ? 'QUICK BALL' : null);

    switch (id) {
      case 'pick': return carry(s, ev, an, {
        label: 'Pick & go', x0: x, y0: y, depth: 0.5, recvY: y + dir * 0.8,
        mu: 1.2 + 2.2 * q - 2.5 * fat + 0.8 * dom, sd: 1.2,
        breakP: 0.01 + 0.03 * q, errP: 0.015 + 0.06 * fat,
        tryP: clamp(0.3 + 0.3 * q - 0.35 * fat + 0.1 * dom, 0.05, 0.85), reach: 3,
        penForP: 0.03 + 0.06 * q + (dist < 10 ? 0.05 : 0),
        narrowD: 0.15, fatD: 0.12, nextA0: 0.65,
      });
      case 'pod9': { const e = edge(0.35); return carry(s, ev, an, {
        label: 'Forward pod', x0: x, y0: y, depth: 3, recvY: y + dir * 5,
        mu: 2.2 + 3 * e - 2 * fat + 0.5 * dom, sd: 1.8,
        breakP: 0.02 + 0.08 * Math.max(0, e), errP: 0.025 + 0.04 * fat + 0.05 * Math.max(0, -e),
        tryP: clamp(0.22 + 0.3 * q - 0.3 * fat, 0.05, 0.7), reach: 4,
        penForP: 0.03 + 0.05 * q, narrowD: 0.1, fatD: 0.08, nextA0: 0.5,
      }); }
      case 'pod10': { const e = edge(0.55); return carry(s, ev, an, {
        label: 'Pod off 10', x0: x, y0: y, depth: 7, recvY: y + dir * 12,
        mu: 2.8 + 3.5 * e - 1.5 * fat, sd: 2.2,
        breakP: 0.04 + 0.12 * Math.max(0, e) + (c.rush ? 0 : 0.03), errP: 0.03 + 0.07 * Math.max(0, -e) + 0.02 * fat,
        penForP: 0.025, narrowD: 0.05, fatD: 0.05, nextA0: 0.4, poorBias: 0.1 * (1 - a),
      }); }
      case 'wide': {
        const e = edge(0.8), ov = R.overlap;
        const wingY = dir > 0 ? 64 : 6;
        return carry(s, ev, an, {
          label: 'Wide shift', x0: x, y0: y, depth: 9, recvY: wingY - dir * 6, drift: dir * 3,
          mu: 3 + 3.2 * ov + 4 * e, sd: 4,
          breakP: clamp(0.03 + 0.09 * Math.max(0, ov) + 0.1 * Math.max(0, e) + 0.06 * c.narrow, 0, 0.6),
          errP: 0.05 + 0.13 * (1 - a) + (c.rush ? 0.06 : 0), interceptShare: c.rush ? 0.5 : 0.2,
          touchP: 0.12, penForP: 0.02, narrowD: -1, fatD: -0.15, nextA0: 0.2, poorBias: 0.35 * (1 - a),
        });
      }
      case 'blind': {
        const adv = R.shortAtt - R.shortDef;
        const by = dir > 0 ? 4 : 66;
        return carry(s, ev, an, {
          label: 'Blindside raid', x0: x, y0: y, depth: 2, recvY: (y + by) / 2,
          mu: 3 + 6 * q * (adv >= 1 ? 1 : 0.3), sd: 3, drift: -dir * 2,
          breakP: 0.04 + (adv >= 1 ? 0.3 * q : 0.02), errP: 0.04 + (adv < 1 ? 0.04 : 0),
          touchP: 0.18, penForP: 0.02, narrowD: -0.05, fatD: 0, nextA0: 0.3, poorBias: 0.2,
        });
      }
      case 'box': {
        const charge = 0.02 + (c.ruck === 'poor' ? 0.06 : 0);
        if (r() < charge) {
          seg(an, 'kick', P(x - 1, y), P(x + 1, y), 0.3, 'CHARGED DOWN');
          ev.push(say('Box kick CHARGED DOWN!', 'bad'));
          s.stats.turnovers++;
          return simOpp(s, x - 2, ev, { tryBonus: 0.25 });
        }
        const land = Math.min(97, x + 30 + r() * 12);
        const ly = clamp(y + dir * (6 + r() * 8), 6, 64);
        seg(an, 'kick', P(x - 1, y), P(land, ly), 1.4, 'BOX KICK');
        advance(s, 35);
        s.fatigue = clamp(s.fatigue - 0.1); s.narrow = 0.4; s.phase = 0;
        const regather = clamp(0.18 + 0.17 * a - (c.backfield >= 2 ? 0.05 : 0));
        const rr = r();
        if (rr < regather) {
          ev.push(say('Box kick contested and WON back at the ' + Math.round(land) + '!', 'good'));
          return setBreakdown(s, { x: land, y: ly, a0: 0.3, d0: 0.25, ruck: 'neutral' });
        }
        if (rr < regather + 0.08) {
          ev.push(say('They spill the high ball! Knock-on — your scrum.', 'good'));
          return dead(s, ev, () => setScrum(s, land, ly));
        }
        ev.push(say('Their fullback claims the box kick at the ' + Math.round(land) + '.', 'neutral'));
        return simOpp(s, land, ev, {});
      }
      case 'clear': {
        s.fatigue = clamp(s.fatigue - 0.1); s.narrow = 0.4; s.phase = 0;
        advance(s, 30);
        if (x < 22) {
          const lx = Math.min(70, x + 25 + r() * 17);
          seg(an, 'kick', P(x - 8, y), P(lx, dir > 0 ? 0 : 70), 1.3, 'CLEARANCE');
          ev.push(say('Cleared to touch at the ' + Math.round(lx) + '. Their lineout.', 'neutral'));
          return dead(s, ev, () => simOpp(s, lx, ev, {}));
        }
        const p5022 = 0.08 + (c.backfield === 0 ? 0.3 : c.backfield === 1 ? 0.12 : 0.02) + 0.05 * q;
        if (r() < p5022) {
          const lx = 78 + r() * 15;
          seg(an, 'kick', P(x - 8, y), P(lx, dir > 0 ? 70 : 0), 1.5, '50:22!');
          ev.push(say('50:22! Bounces into touch at the ' + Math.round(lx) + ' — YOUR throw.', 'good'));
          return dead(s, ev, () => setLineout(s, lx, dir > 0 ? -1 : 1, {}));
        }
        const land = Math.min(96, x + 32 + r() * 15);
        seg(an, 'kick', P(x - 8, y), P(land, clamp(y + dir * 20, 8, 62)), 1.4, 'KICK');
        ev.push(say('50:22 attempt stays in — fielded at the ' + Math.round(land) + '.', 'neutral'));
        return simOpp(s, land, ev, {});
      }
      case 'grubber': {
        const pT = clamp(0.08 + 0.25 * (c.backfield === 0 ? 1 : 0) + (c.rush ? 0.12 : 0) + 0.1 * q - 0.05 * (dist / 28), 0.03, 0.6);
        const rr = r();
        if (rr < pT) {
          seg(an, 'kick', P(x - 2, y), P(100.5, y + dir * 4), 0.9, 'GRUBBER');
          ev.push(say('Grubber skids through and is chased down...', 'good'));
          return scoreTry(s, ev, an, y + dir * 4, 'win the race to the ball');
        }
        if (rr < pT + 0.25) {
          seg(an, 'kick', P(x - 2, y), P(102, y + dir * 4), 0.9, 'DEAD');
          ev.push(say('Grubber runs dead in-goal. Goal-line drop-out — your ball back.', 'neutral'));
          s.phase = 0;
          return dead(s, ev, () => setKickReturn(s, 60 + r() * 8, 15 + r() * 40));
        }
        if (rr < pT + 0.45) {
          const nx = Math.min(98, x + 4 + r() * 8);
          seg(an, 'kick', P(x - 2, y), P(nx, y), 0.8, 'REGATHER');
          ev.push(say('Regathered! Tackled at the ' + Math.round(nx) + '.', 'good'));
          s.phase++;
          return setBreakdown(s, { x: nx, y, a0: 0.25, d0: 0.25, ruck: 'neutral' });
        }
        seg(an, 'kick', P(x - 2, y), P(Math.min(99, x + 10), y), 0.8, 'CLEARED');
        ev.push(say('Defender scoops up the grubber and clears.', 'bad'));
        s.stats.turnovers++;
        return simOpp(s, Math.min(99, x + 10), ev, {});
      }
      case 'cross': {
        const wingY = dir > 0 ? 66 : 4;
        const catchP = clamp(0.3 + (c.narrow > 0.6 ? 0.25 : 0) + (c.rush ? 0.15 : 0) + 0.1 * q - (c.backfield >= 2 ? 0.1 : 0), 0.1, 0.8);
        const lx = Math.min(99, x + Math.min(dist - 1, 10 + r() * 10));
        seg(an, 'kick', P(x - 8, y), P(lx, wingY), 1.2, 'CROSSFIELD');
        if (r() < catchP) {
          if (100 - lx < 12 && r() < 0.7) {
            ev.push(say('Your winger plucks the crossfield kick out of the sky...', 'good'));
            seg(an, 'run', P(lx, wingY), P(101, wingY), 0.5);
            return scoreTry(s, ev, an, wingY, 'finish in the corner');
          }
          ev.push(say('Crossfield kick caught! Tackled at the ' + Math.round(lx + 3) + '.', 'good'));
          s.phase++;
          return setBreakdown(s, { x: lx + 3, y: wingY, a0: 0.15, d0: 0.15, ruck: 'neutral' });
        }
        ev.push(say('Their winger reads the crossfield kick and takes it.', 'bad'));
        s.stats.turnovers++;
        return simOpp(s, lx, ev, {});
      }
      case 'drop': {
        const p = goalProb(x, y, true) * (0.75 + 0.25 * q) * (c.ruck === 'poor' ? 0.8 : 1);
        if (r() < 0.03 + 0.07 * d) {
          seg(an, 'kick', P(x - 8, y), P(x - 6, y), 0.3, 'CHARGED DOWN');
          ev.push(say('Drop goal CHARGED DOWN.', 'bad'));
          s.stats.turnovers++;
          return simOpp(s, x - 6, ev, { tryBonus: 0.1 });
        }
        seg(an, 'kick', P(x - 8, y), P(102, 35), 1.0, 'DROP GOAL');
        advance(s, 40); s.phase = 0;
        if (r() < p) {
          s.score.us += 3; s.stats.dropGoals++;
          ev.push(say('DROP GOAL! Sails over.  +3', 'score'));
          return dead(s, ev, () => { ev.push(say(s.teams.them + ' kick off to you.', 'neutral')); kickoffReceive(s, ev); });
        }
        ev.push(say('Drop goal is wide. 22 drop-out — they kick it back.', 'neutral'));
        return dead(s, ev, () => setKickReturn(s, 55 + r() * 10, 12 + r() * 46));
      }
      case 'kickdead': {
        seg(an, 'kick', P(x - 2, y), P(x + 15, dir > 0 ? 0 : 70), 1.0, 'DEAD');
        ev.push(say('Ball kicked into touch.', 'neutral'));
        return endHalf(s, ev);
      }
    }
  }

  // ---------- lineout: the 5 calls it ----------
  function resolveLineout(s, dec, id, t, timedOut, ev, an) {
    const r = s.rng, c = dec.ctx;
    const x = c.x, y = c.y, dist = 100 - x, inward = c.side > 0 ? 1 : -1;
    if (timedOut) {
      ev.push(say('Shot clock! Too slow to form the lineout — free kick to them.', 'bad'));
      s.stats.turnovers++;
      return simOpp(s, x, ev, {});
    }
    if (id === 'quick' && t > 2) id = 'front'; // lineout already formed
    advance(s, 30);
    s.phase = 0;
    const target = id === 'front' ? 'front' : id === 'back' ? 'back' : id === 'quick' ? 'quick' : 'middle';
    let win = { front: 0.95, middle: 0.9, back: 0.82, quick: 0.97 }[target];
    if (target === c.read) win -= 0.2;
    win += 0.04 * (1 - t / dec.window);
    const throwFrom = P(x, c.touchY);
    const jumpY = c.touchY === 0 ? { front: 6, middle: 10, back: 14, quick: 7 }[target] : 70 - { front: 6, middle: 10, back: 14, quick: 7 }[target];
    seg(an, 'pass', throwFrom, P(x, jumpY), 0.5, target === 'quick' ? 'QUICK THROW' : 'THROW');
    if (r() > win) {
      s.stats.lineoutsLost++; s.stats.turnovers++;
      ev.push(say(target === c.read ? 'STOLEN! They read the call and picked it off.' : 'Lineout lost — crooked throw / tap back to them.', 'bad'));
      return simOpp(s, x, ev, {});
    }
    s.stats.lineoutsWon++;
    if (target === 'quick') {
      ev.push(say('Quick throw taken — their defence is still walking back!', 'good'));
      return carry(s, ev, an, { label: 'Quick throw', x0: x, y0: jumpY, depth: 1, recvY: jumpY + inward * 6, mu: 5, sd: 3, breakP: 0.14, errP: 0.05, touchP: 0.05, penForP: 0.03, narrowD: 0, fatD: 0, nextA0: 0.3 });
    }
    if (id === 'maul') {
      ev.push(say('Clean take. Maul set...', 'neutral'));
      const gain = 2 + r() * 7 + (dist < 10 ? 2 : 0);
      const roll = r();
      if (dist <= 5 && roll < 0.08) {
        s.score.us += 7; s.stats.tries++; s.stats.pensWon++;
        seg(an, 'run', P(x, jumpY), P(101, jumpY), 0.8, 'PENALTY TRY');
        ev.push(say('They collapse the maul! PENALTY TRY.  +7', 'score'));
        an.push({ kind: 'try', from: P(101, jumpY), to: P(101, jumpY), dur: 1.2, label: 'PENALTY TRY' });
        advance(s, 60); s.fatigue = clamp(s.fatigue - 0.3);
        return dead(s, ev, () => { ev.push(say(s.teams.them + ' kick off to you.', 'neutral')); kickoffReceive(s, ev); });
      }
      if (roll < 0.15) {
        s.stats.pensWon++;
        seg(an, 'run', P(x, jumpY), P(x + 2, jumpY + inward * 2), 0.6, 'MAUL');
        ev.push(say('PENALTY to you — they pull the maul down.', 'good'));
        return setPenalty(s, x + 2, 15 * (c.touchY === 0 ? 1 : 0) + (c.touchY === 0 ? 0 : 55), 'Collapsing the maul');
      }
      if (x + gain >= 100) {
        seg(an, 'run', P(x, jumpY), P(101, jumpY + inward * 3), 1.2, 'MAUL');
        ev.push(say('The maul rumbles over!', 'good'));
        return scoreTry(s, ev, an, jumpY + inward * 3, 'drive the maul over');
      }
      const nx = x + gain;
      seg(an, 'run', P(x, jumpY), P(nx, jumpY + inward * 3), 1.2, 'MAUL');
      ev.push(say('Maul drives ' + Math.round(gain) + 'm then stops. "Use it!" (maul stopped once).', 'neutral'));
      s.fatigue = clamp(s.fatigue + 0.1); s.narrow = clamp(s.narrow + 0.2);
      return setBreakdown(s, { x: nx, y: jumpY + inward * 3, a0: 0.6, d0: 0.8, ruck: 'neutral' });
    }
    if (target === 'front') {
      ev.push(say('Won at the front. Peel!', 'neutral'));
      return carry(s, ev, an, { label: 'Lineout peel', x0: x, y0: jumpY, depth: 1, recvY: jumpY + inward * 3, mu: 3, sd: 2, breakP: 0.04, errP: 0.03, tryP: 0.3, reach: 4, penForP: 0.04, narrowD: 0.1, fatD: 0.05, nextA0: 0.6 });
    }
    if (target === 'middle') {
      ev.push(say('Won in the middle. 9 to the pod.', 'neutral'));
      return carry(s, ev, an, { label: 'Pod off the lineout', x0: x, y0: jumpY, depth: 3, recvY: jumpY + inward * 8, mu: 3, sd: 2, breakP: 0.05, errP: 0.03, penForP: 0.03, narrowD: 0.1, fatD: 0.05, nextA0: 0.5 });
    }
    ev.push(say('Won at the back — straight to the backs.', 'neutral'));
    return carry(s, ev, an, { label: 'Strike move', x0: x, y0: jumpY, depth: 8, recvY: jumpY + inward * 22, mu: 4.5, sd: 4, breakP: 0.15, errP: 0.05, interceptShare: 0.15, penForP: 0.02, narrowD: -0.2, fatD: -0.05, nextA0: 0.35 });
  }

  // ---------- scrum ----------
  function resolveScrum(s, dec, id, t, timedOut, ev, an) {
    const r = s.rng, c = dec.ctx;
    const x = c.x, y = c.y, dist = 100 - x, dir = c.openDir;
    if (timedOut) {
      ev.push(say('Shot clock! Scrum not set in time — free kick to them.', 'bad'));
      s.stats.turnovers++;
      return simOpp(s, x, ev, {});
    }
    advance(s, 45);
    s.phase = 0;
    const str = s.oppStrength;
    seg(an, 'ruck', P(x, y), P(x, y), 0.6, 'SCRUM');
    if (id === 'drive') {
      const roll = r();
      const pFor = 0.32 - 0.15 * (str - 0.5), pAg = 0.14 + 0.12 * (str - 0.5);
      if (roll < pFor) {
        s.stats.pensWon++;
        if (dist <= 5 && r() < 0.3) {
          s.score.us += 7; s.stats.tries++;
          ev.push(say('Their scrum goes backwards and collapses on the line. PENALTY TRY.  +7', 'score'));
          an.push({ kind: 'try', from: P(101, y), to: P(101, y), dur: 1.2, label: 'PENALTY TRY' });
          advance(s, 60);
          return dead(s, ev, () => { ev.push(say(s.teams.them + ' kick off to you.', 'neutral')); kickoffReceive(s, ev); });
        }
        ev.push(say('Your pack marches them back. PENALTY to you!', 'good'));
        return setPenalty(s, x, y, 'Scrum penalty');
      }
      if (roll < pFor + pAg) return oppPenalty(s, x, y, ev, 'your tighthead is pinged for angling in');
      ev.push(say('Stalemate. Ball out slowly — their D is set.', 'neutral'));
      s.fatigue = clamp(s.fatigue + 0.08);
      return setBreakdown(s, { x: x + 0.5, y, a0: 0.75, d0: 0.85, ruck: 'neutral' });
    }
    if (id === 'eight') return carry(s, ev, an, { label: 'No. 8', x0: x, y0: y, depth: 2, recvY: y + dir * 2, mu: 3 + r() * 2, sd: 1.8, breakP: 0.05, errP: 0.03, tryP: 0.35, reach: 6, penForP: 0.04, narrowD: 0.1, fatD: 0.05, nextA0: 0.5 });
    if (id === 'blind') return carry(s, ev, an, { label: 'Blindside move', x0: x, y0: y, depth: 3, recvY: y - dir * 8, mu: 4, sd: 3, breakP: 0.12, errP: 0.04, touchP: 0.15, penForP: 0.02, narrowD: -0.05, fatD: 0, nextA0: 0.35 });
    return carry(s, ev, an, { label: 'Strike move', x0: x, y0: y, depth: 8, recvY: y + dir * 18, mu: 5, sd: 4.5, breakP: 0.14, errP: 0.05, interceptShare: 0.15, penForP: 0.02, narrowD: -0.2, fatD: -0.05, nextA0: 0.35 });
  }

  // ---------- penalty ----------
  function resolvePenalty(s, dec, id, t, timedOut, ev, an) {
    const r = s.rng, c = dec.ctx;
    const x = c.x, y = c.y, dist = 100 - x;
    if (timedOut) {
      ev.push(say('Too slow! Penalty must be taken without delay — scrum to them (Law 20.5).', 'bad'));
      s.stats.turnovers++;
      return simOpp(s, x, ev, {});
    }
    s.phase = 0;
    if (id === 'goal') {
      advance(s, 60);
      seg(an, 'kick', P(x, y), P(102, 35), 1.3, 'PENALTY GOAL');
      if (r() < c.gp) {
        s.score.us += 3; s.stats.penGoals++;
        ev.push(say('Penalty goal is GOOD (' + pct(c.gp) + ').  +3', 'score'));
        return dead(s, ev, () => { ev.push(say(s.teams.them + ' kick off to you.', 'neutral')); kickoffReceive(s, ev); });
      }
      ev.push(say('Penalty goal MISSES (' + pct(c.gp) + ').', 'bad'));
      if (r() < 0.6) return dead(s, ev, () => { ev.push(say('Ball dead — 22 drop-out. They kick it to you.', 'neutral')); setKickReturn(s, 55 + r() * 12, 10 + r() * 50); });
      ev.push(say('It drops short — they gather and clear.', 'neutral'));
      return simOpp(s, 96, ev, {});
    }
    if (id === 'touch') {
      advance(s, 40);
      const gain = 18 + r() * 18;
      const lx = Math.min(95, x + gain);
      const side = y < 35 ? 1 : -1;
      seg(an, 'kick', P(x, y), P(lx, side > 0 ? 0 : 70), 1.3, 'TO TOUCH');
      if (r() < 0.07) {
        ev.push(say('Kick fails to find touch! They counter.', 'bad'));
        s.stats.turnovers++;
        return simOpp(s, lx, ev, {});
      }
      ev.push(say('Found touch at the ' + Math.round(lx) + '. Your throw — the 5 is calling it.', 'good'));
      return dead(s, ev, () => setLineout(s, lx, side, {}));
    }
    if (id === 'scrum') {
      ev.push(say('You take the scrum.', 'neutral'));
      return setScrum(s, x, y);
    }
    // Tap & go
    const quick = t < 2.5;
    const d = quick ? 0.15 : 0.75;
    ev.push(say(quick ? 'QUICK TAP! Their D is still retreating.' : 'Tap taken — but they are back 10m and set.', quick ? 'good' : 'neutral'));
    advance(s, 15);
    return carry(s, ev, an, {
      label: 'Tap & go', x0: x, y0: y, depth: 0.5, recvY: y,
      mu: 2 + 6 * (1 - d), sd: 2.5, breakP: quick ? 0.16 : 0.03, errP: 0.03,
      tryP: quick ? 0.6 : 0.25, reach: quick ? 6 : 3, penForP: quick ? 0.05 : 0.02,
      narrowD: 0.1, fatD: 0.06, nextA0: 0.4,
    });
    void dist;
  }

  function resolveFreeKick(s, dec, id, t, timedOut, ev, an) {
    const r = s.rng, c = dec.ctx;
    const x = c.x, y = c.y;
    if (timedOut) {
      ev.push(say('Too slow at the free kick — scrum to them.', 'bad'));
      s.stats.turnovers++;
      return simOpp(s, x, ev, {});
    }
    s.phase = 0;
    if (id === 'kick') {
      advance(s, 30);
      if (x < 22) {
        const lx = Math.min(70, x + 28 + r() * 14);
        seg(an, 'kick', P(x, y), P(lx, y < 35 ? 0 : 70), 1.3, 'TO TOUCH');
        ev.push(say('Kicked out at the ' + Math.round(lx) + '. Their throw.', 'neutral'));
        return dead(s, ev, () => simOpp(s, lx, ev, {}));
      }
      const land = Math.min(96, x + 35 + r() * 15);
      seg(an, 'kick', P(x, y), P(land, 35), 1.4, 'KICK');
      ev.push(say('Long kick downfield to the ' + Math.round(land) + '.', 'neutral'));
      return simOpp(s, land, ev, {});
    }
    const quick = t < 2.5;
    ev.push(say(quick ? 'Quick tap from the free kick!' : 'Free kick tapped, defence set.', quick ? 'good' : 'neutral'));
    return carry(s, ev, an, {
      label: 'Tap & go', x0: x, y0: y, depth: 0.5, recvY: y,
      mu: quick ? 6 : 2.5, sd: 2.5, breakP: quick ? 0.12 : 0.03, errP: 0.03,
      tryP: quick ? 0.5 : 0.2, reach: quick ? 5 : 3, penForP: 0.03, narrowD: 0.1, fatD: 0.05, nextA0: 0.4,
    });
  }

  // ---------- kick return ----------
  function resolveKickReturn(s, dec, id, t, timedOut, ev, an) {
    const r = s.rng, c = dec.ctx;
    const x = c.x, y = c.y;
    s.phase = 0;
    if (timedOut) {
      seg(an, 'tackle', P(x, y), P(x, y), 0.4, 'ISOLATED');
      if (r() < 0.5) return oppPenalty(s, x, y, ev, 'catcher isolated, holding on');
      ev.push(say('Caught dithering — smashed and they win the turnover.', 'bad'));
      s.stats.turnovers++;
      return simOpp(s, x, ev, { tryBonus: 0.08 });
    }
    const R = read(dec, t);
    const d = R.d;
    if (id === 'mark') {
      ev.push(say('"MARK!" Clean catch in your 22 — free kick.', 'good'));
      return setFreeKick(s, x, y, 'Mark');
    }
    if (id === 'kickback') {
      advance(s, 30);
      const land = Math.min(95, x + 35 + r() * 15);
      seg(an, 'kick', P(x, y), P(land, clamp(70 - y, 8, 62)), 1.4, 'KICK');
      ev.push(say('Kick tennis — you send it back to the ' + Math.round(land) + '.', 'neutral'));
      return simOpp(s, land, ev, {});
    }
    if (id === 'carry') {
      return carry(s, ev, an, { label: 'Kick return carry', x0: x, y0: y, depth: 0, recvY: y, mu: 4, sd: 2, breakP: 0.02, errP: 0.02, penForP: 0.02, narrowD: 0, fatD: 0.03, nextA0: 0.55 });
    }
    // counter
    return carry(s, ev, an, {
      label: 'Counter-attack', x0: x, y0: y, depth: 0, recvY: y + (r() - 0.5) * 10,
      mu: 6 + 20 * (1 - d), sd: 6, breakP: 0.06 + 0.35 * (1 - d) * (1 - d), errP: 0.04 + 0.05 * d,
      penForP: 0.02, narrowD: -0.1, fatD: 0, nextA0: 0.2, poorBias: 0.3 * d,
    });
  }

  // ---------- your restart kick ----------
  function resolveRestart(s, dec, id, t, timedOut, ev, an) {
    const r = s.rng;
    advance(s, 20);
    if (timedOut) id = 'long';
    if (id === 'short') {
      const ly = 15 + r() * 40;
      seg(an, 'kick', P(50, 35), P(61, ly), 1.3, 'KICK-OFF');
      if (r() < 0.05) {
        ev.push(say('Kick-off doesn\'t go 10m! Scrum to them at halfway.', 'bad'));
        return simOpp(s, 50, ev, {});
      }
      if (r() < 0.3) {
        ev.push(say('Short kick-off REGATHERED by your lock!', 'good'));
        return setBreakdown(s, { x: 61, y: ly, a0: 0.3, d0: 0.3, ruck: 'neutral' });
      }
      ev.push(say('They take the short kick-off at the 60.', 'neutral'));
      return simOpp(s, 61, ev, {});
    }
    seg(an, 'kick', P(50, 35), P(82, 35), 1.4, 'KICK-OFF');
    ev.push(say('Long kick-off — they take it at their 22.', 'neutral'));
    return simOpp(s, 82, ev, { tryBonus: -0.02 });
  }

  return {
    newMatch, resolve, read, goalProb, convProb, minute, makeRng,
    WINDOWS, ATT_SET_TIME, DEF_SET_TIME, HALF,
  };
});
