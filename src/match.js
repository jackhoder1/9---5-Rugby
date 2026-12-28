/*
 * Boxkick Rugby — match flow: score, clock, restarts, set-piece calls, penalties,
 * and the simulated opposition possessions (offense-only build).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./sim.js'), require('./plays.js'));
  else root.Match = factory(root.Sim, root.Plays);
})(typeof self !== 'undefined' ? self : this, function (Sim, Plays) {
  const PLAYBOOK = (Plays && Plays.PLAYS) || [];
  'use strict';
  const HALF = 2400;
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const pct = (p) => Math.round(p * 100) + '%';
  const pick = (r, arr) => arr[Math.floor(r() * arr.length)];
  const LENGTHS = { quick: 10, standard: 5, full: 2.5 };

  function create(opts = {}) {
    const w = Sim.createWorld({ seed: opts.seed, oppStrength: opts.oppStrength });
    const m = {
      w, r: w.rng,
      teams: { us: 'BOXKICK', them: 'RIVALS' },
      score: { us: 0, them: 0 }, half: 1, clock: 0,
      factor: LENGTHS[opts.length || 'standard'] || 5,
      live: opts.liveDefence !== false,
      str: opts.oppStrength != null ? opts.oppStrength : 0.5,
      panel: null, next: null, over: false, events: [],
      stats: { tries: 0, conversions: 0, penGoals: 0, dropGoals: 0, pensWon: 0, pensConceded: 0, turnovers: 0, lineoutsWon: 0, lineoutsLost: 0, oppTries: 0, maxPhases: 0, decisions: 0, oppPoints: 0, lineoutSteals: 0 },
    };
    say(m, 'Kick-off! ' + m.teams.them + ' kick to you.', 'whistle');
    kickoffReceive(m);
    return m;
  }

  function say(m, text, tone = 'neutral') { m.events.push({ text, tone }); }
  // Which side the user is on for the next scenario.
  function ATK(m) { m.w.userDefending = false; return Sim; }
  function DEF(m) { m.w.userDefending = true; return Sim; }
  const halfEnd = (m) => (m.half === 1 ? HALF : HALF * 2);
  function drainWorld(m) { while (m.w.events.length) m.events.push(m.w.events.shift()); }

  // Called every frame with game-time dt (already slowed by the UI).
  // their attacking shape is 'set' when 85% of the free men are within 2m of their slot
  function shapeSet(w) {
    let n = 0, ok = 0;
    for (const p of w.A) {
      if (p.bound || p.lock || p.num === 9 || p.ground > 0 || p.slotX == null || (p.role !== 'pod' && p.role !== 'back')) continue;
      n++; if (Math.hypot(p.x - p.slotX, p.y - p.slotY) < 2) ok++;
    }
    return n === 0 || ok / n >= 0.85;
  }
  function postStep(m, w, wasDef, swaps, dt) {
    if ((w.swaps || 0) !== swaps) { w.aiAt = null; if (!wasDef && w.userDefending) m.stats.turnovers++; }
    if (w.mode !== 'stopped') m.clock += dt * m.factor;
    w.clockRed = m.clock >= halfEnd(m) && (m.half === 1 || m.score.us >= m.score.them);
    m.stats.maxPhases = Math.max(m.stats.maxPhases, w.phase);
    drainWorld(m);
  }
  function update(m, dt) {
    if (m.over || m.panel || m.next || m.kicking) return;
    const w = m.w;
    if (m.koQueue) { m.koQueue.wait -= dt; if (m.koQueue.wait > 0) return; const q = m.koQueue; m.koQueue = null; Sim.restartKick(w, q.type, q.side); drainWorld(m); }
    w.allowSwap = m.live;
    const wasDef = w.userDefending, swaps = w.swaps || 0;
    if (w.userDefending && w.pending && w.mode !== 'stopped') {
      if (w.aiAt == null) w.aiAt = w.t + ((w.pending.kind === 'ruck' || w.pending.kind === 'set') ? 0.2 + m.r() * 0.3 : 0.05 + m.r() * 0.12);
      // at a ruck their 9 waits for the shape (pods and backs on their diagonal) like a real 9, unless your men are
      // still retreating (quick ball), they're on your line, or the use-it clock is getting close
      let hold = false;
      if (w.t >= w.aiAt && w.pending.kind === 'ruck' && w.ruck && !shapeSet(w)) {
        const waited = w.t - (w.pending.t || w.t), offside = w.D.filter((p) => p.retreat && p.ground <= 0).length;
        hold = !(offside >= 2 || w.ruck.x > 95 || waited > 2.8);
      }
      if (w.t >= w.aiAt && !hold) { w.aiAt = null; oppDecide(m); }
    } else w.aiAt = null;
    Sim.step(w, dt);
    postStep(m, w, wasDef, swaps, dt);
    if (w.mode === 'stopped' && w.stop) {
      const s = w.stop; w.stop = null;
      handleStop(m, s);
    }
  }

  // Ball is dead: run `fn` unless the half is over.
  // how long the ball is really dead for each stoppage (s): everyone gets that long to recover
  const STOP_SECS = { try: 95, pentry: 95, penalty_us: 45, penalty_them: 45, touch_us: 35, touch_them: 35, '5022': 35,
    knockon: 60, knockon_them: 60, turnover: 60, held: 60, scrum: 60, dead: 40, drop: 60, goal: 60, mark: 35 };
  function dead(m, fn) {
    // a breather while the ball is dead: as long as that stoppage takes in a real game
    Sim.restGas(m.w, m.stopSecs || 40); m.stopSecs = null;
    if (m.clock >= halfEnd(m)) { m.next = () => endHalf(m); return; }
    m.next = fn;
  }
  function advance(m) { if (m.next) { const f = m.next; m.next = null; f(); drainWorld(m); } }

  function endHalf(m) {
    if (m.half === 1) {
      say(m, 'HALF TIME  ' + m.score.us + ' - ' + m.score.them, 'whistle');
      m.half = 2; m.clock = HALF; m.w.fatigue = 0; Sim.restGas(m.w, 100);
      // their coach may change things at the break
      if (m.r() < 0.5) m.w.form.them = Sim.ATK_ORDER[Math.floor(m.r() * 4)];
      if (m.r() < 0.4) m.w.opp.sys = Sim.DEF_FORMS[Math.floor(m.r() * Sim.DEF_FORMS.length)];
      say(m, 'Second half. You kick off.', 'neutral');
      restartPanel(m);
    } else {
      say(m, 'FULL TIME  ' + m.score.us + ' - ' + m.score.them, 'whistle');
      m.over = true;
    }
  }

  function handleStop(m, s) {
    const r = m.r, w = m.w;
    m.stopSecs = STOP_SECS[s.type] || 40;
    m.clock += 25;
    if (w.userDefending) return handleDefStop(m, s);
    switch (s.type) {
      case 'try': case 'pentry': {
        const pts = s.type === 'pentry' ? 7 : 5;
        m.score.us += pts; m.stats.tries++;
        say(m, (s.type === 'pentry' ? 'PENALTY TRY' : 'TRY') + '!  +' + pts, 'score');
        m.clock += 40;
        if (s.type === 'try') return startKick(m, 'conv', clamp(s.y, 1, 69), 5);
        return dead(m, () => { say(m, m.teams.them + ' kick off to you.', 'neutral'); kickoffReceive(m); });
      }
      case 'dropgoal':
        m.score.us += 3; m.stats.dropGoals++;
        say(m, 'DROP GOAL!  +3', 'score');
        return dead(m, () => { say(m, m.teams.them + ' kick off to you.', 'neutral'); kickoffReceive(m); });
      case 'turnover':
        m.stats.turnovers++;
        if (!m.live) return simOpp(m, s.x, { tryBonus: s.bonus || 0, kicked: s.kicked });
        return dead(m, () => theirBall(m, 100 - s.x, s.y, s.why));
      case 'touch_them':
        m.stats.turnovers++;
        if (!m.live) return simOpp(m, s.x, {});
        return dead(m, () => defLineoutPanel(m, 100 - s.x, s.y < 35 ? 1 : -1));
      case 'penalty_us':
        m.stats.pensWon++;
        say(m, 'PENALTY to you: ' + s.why + '.', 'good');
        return dead(m, () => penaltyPanel(m, s.x, s.y, s.why));
      case 'penalty_them':
        m.stats.pensConceded++;
        say(m, 'PENALTY against you: ' + s.why + '.', 'bad');
        if (!m.live) return simOpp(m, s.x, { penBonus: 0.25, tryBonus: s.x < 40 ? 0.05 : 0 });
        return dead(m, () => oppPenalty(m, 100 - s.x, s.y));
      case 'lineout_us':
        return dead(m, () => lineoutPanel(m, s.x, s.side, {}));
      case 'dropout':
        return dead(m, () => { say(m, (s.kind === '22' ? '22 drop-out' : 'Goal-line drop-out') + ': it comes to you.', 'neutral'); receiveRestart(m, s.kind === '22' ? '22' : 'gl'); });
      case 'ko_knock':
        say(m, 'Scrum to you.', 'good');
        return dead(m, () => scrumPanel(m, clamp(s.x, 5, 95), clamp(s.y, 5, 65)));
      case 'ko_short': case 'ko_dead': case 'ko_touch': { // they choose: a lineout (from touch) or a scrum where you kicked from
        m.stats.turnovers++;
        const xs = 100 - (SANCTION_X[s.kind] || 50);
        if (s.type === 'ko_touch' && r() < 0.6) { say(m, 'They take the lineout.', 'bad'); return dead(m, () => defLineoutPanel(m, xs, s.y < 35 ? 1 : -1)); }
        say(m, 'They take the scrum.', 'bad');
        return dead(m, () => defScrumPanel(m, xs, 35));
      }
      case 'halfend':
        m.clock = Math.max(m.clock, halfEnd(m));
        return (m.next = () => endHalf(m));
    }
  }

  // ---------- live defence: their ball ----------
  // x here is in THEIR attacking frame (they attack towards 100).
  function theirBall(m, xs, y, why) {
    const w = m.w;
    xs = clamp(xs, 3, 97);
    if (why === 'Knock-on' || why === 'Use it') return defScrumPanel(m, xs, y);
    if (why === 'Kick claimed') { say(m, 'They field your kick. DEFEND.', 'neutral'); return DEF(m).setupCatch(w, xs, y, 13); }
    if (why === 'Intercept') { say(m, 'They are away on the intercept — scramble!', 'bad'); return DEF(m).setupCatch(w, xs, y, 6); }
    say(m, 'Their ball. DEFEND.', 'neutral');
    DEF(m).setupRuck(w, xs, y, { scrambled: true });
  }

  function handleDefStop(m, s) {
    const r = m.r, w = m.w, name = m.teams.them;
    switch (s.type) {
      case 'try': case 'pentry': {
        const pts = s.type === 'pentry' ? 7 : 5;
        m.score.them += pts; m.stats.oppTries++; m.stats.oppPoints += pts;
        say(m, name + (s.type === 'pentry' ? ' get a PENALTY TRY' : ' SCORE') + '.  +' + pts, 'oppscore');
        if (s.type === 'try') {
          const cp = Sim.convProb(s.y) * (0.8 + 0.3 * m.str);
          if (r() < cp) { m.score.them += 2; m.stats.oppPoints += 2; say(m, 'They convert.  +2', 'oppscore'); }
          else say(m, 'Conversion misses.', 'neutral');
        }
        m.clock += 60;
        return dead(m, () => { say(m, 'Your kick-off.', 'neutral'); restartPanel(m); });
      }
      case 'dropgoal':
        m.score.them += 3; m.stats.oppPoints += 3;
        say(m, name + ' drop a goal.  +3', 'oppscore');
        return dead(m, () => { say(m, 'Your kick-off.', 'neutral'); restartPanel(m); });
      case 'turnover': {
        const x = clamp(100 - s.x, 3, 97);
        if (s.why === 'Knock-on' || s.why === 'Use it' || /choke/.test(s.why || '')) {
          say(m, 'Scrum to you.', 'good');
          return dead(m, () => scrumPanel(m, x, s.y));
        }
        if (s.why === 'Kick claimed') return dead(m, () => { say(m, 'You field their kick.', 'neutral'); ATK(m).setupCatch(w, x, s.y, 13); });
        say(m, 'TURNOVER! Your ball.', 'good');
        return dead(m, () => ATK(m).setupRuck(w, x, s.y, { scrambled: true }));
      }
      case 'touch_them':
        say(m, 'Your lineout.', 'neutral');
        return dead(m, () => lineoutPanel(m, 100 - s.x, s.y < 35 ? 1 : -1, {}));
      case 'penalty_us': // their attack won a penalty off your defence
        m.stats.pensConceded++;
        say(m, 'PENALTY to ' + name + ': ' + s.why + '.', 'bad');
        return dead(m, () => oppPenalty(m, s.x, s.y));
      case 'penalty_them': // their attack infringed
        m.stats.pensWon++;
        say(m, 'PENALTY to you: ' + s.why + '.', 'good');
        return dead(m, () => penaltyPanel(m, 100 - s.x, s.y, s.why));
      case 'mark':
        return dead(m, () => freeKickPanel(m, 100 - s.x, s.y));
      case 'lineout_us':
        say(m, 'Their 50:22 — their throw.', 'bad');
        return dead(m, () => defLineoutPanel(m, s.x, s.side));
      case 'dropout':
        say(m, s.kind === '22' ? 'Your 22 drop-out.' : 'Your goal-line drop-out.', 'neutral');
        if (!m.live) return dead(m, () => DEF(m).setupCatch(w, 58 + r() * 8, 12 + r() * 46, 15));
        return dead(m, () => kickRestart(m, s.kind === '22' ? '22' : 'gl'));
      case 'ko_knock': // you spilled their restart
        say(m, 'Their scrum.', 'bad');
        return dead(m, () => defScrumPanel(m, clamp(s.x, 5, 95), clamp(s.y, 5, 65)));
      case 'ko_short': case 'ko_dead': case 'ko_touch':
        return dead(m, () => koFailPanel(m, s));
      case 'halfend':
        m.clock = Math.max(m.clock, halfEnd(m));
        return (m.next = () => endHalf(m));
    }
  }

  // Their penalty (xs in their frame): goal, corner, or tap.
  function oppPenalty(m, xs, y) {
    const r = m.r, w = m.w, name = m.teams.them;
    xs = clamp(xs, 6, 94); y = clamp(y, 5, 65);
    const gp = Sim.goalProb(xs, y, false);
    if (100 - xs < 8 && r() < 0.35) { say(m, name + ' tap and go!', 'bad'); return DEF(m).setupTap(w, xs, y); }
    if (gp > 0.62) {
      m.clock += 60;
      if (r() < gp) {
        m.score.them += 3; m.stats.oppPoints += 3;
        say(m, name + ' kick the penalty goal (' + pct(gp) + ').  +3', 'oppscore');
        return dead(m, () => { say(m, 'Your kick-off.', 'neutral'); restartPanel(m); });
      }
      say(m, name + ' miss the penalty (' + pct(gp) + '). Your 22 drop-out.', 'good');
      return dead(m, () => kickRestart(m, '22'));
    }
    const lx = Math.min(94, xs + 18 + r() * 16);
    say(m, name + ' kick to touch. Their lineout at your ' + Math.round(100 - lx) + '.', 'bad');
    return dead(m, () => defLineoutPanel(m, lx, y < 35 ? 1 : -1));
  }

  // Their lineout: you choose where to contest.
  function defLineoutPanel(m, xs, side) {
    const r = m.r;
    xs = clamp(xs, 6, 94);
    DEF(m).setupLineout(m.w, xs, side);
    const dist = 100 - xs;
    const calls = dist <= 25 ? ['front', 'middle', 'back', 'maul', 'maul'] : ['front', 'front', 'middle', 'middle', 'back'];
    const call = pick(r, calls);
    const zone = call === 'maul' ? 'middle' : call;
    const tell = r() < 0.65 ? zone : pick(r, ['front', 'middle', 'back'].filter((k) => k !== zone));
    m.panel = {
      type: 'dlineout', title: 'THEIR LINEOUT — CONTEST IT', ctx: { xs, side, call },
      options: [
        opt('front', 'Contest Front', 'Lift at the front. Steal chance if they throw there.'),
        opt('middle', 'Contest Middle', 'Lift in the middle.'),
        opt('back', 'Contest Back', 'Lift at the back.'),
        opt('sack', 'Stay Down — Sack the Maul', 'No jump. Bodies ready to stop the drive.'),
      ],
      chips: [['THEIR HOOKER EYEING', tell.toUpperCase()], ['FROM YOUR LINE', Math.round(dist) + 'M']],
    };
  }
  function defScrumPanel(m, xs, y) {
    DEF(m).setupScrum(m.w, xs, y);
    m.panel = {
      type: 'dscrum', title: 'THEIR SCRUM — YOUR PACK', ctx: { xs, y },
      options: [
        opt('push', 'Go for the Shove', 'Win a penalty or a turnover... or give one away.'),
        opt('hold', 'Hold Steady', 'Safe. Let them have it, defend the next phase.'),
      ],
      chips: [['THEIR PACK', m.str > 0.6 ? 'HEAVY' : m.str < 0.4 ? 'LIGHT' : 'EVEN']],
    };
  }

  // Their attack's decision maker (when you are defending). Reads your line like a real 9/10:
  // overlaps, offside retreaters, a tired or rushing line, an empty backfield.
  const hyp = Math.hypot;
  const upright = (p) => p.ground <= 0 && !p.bound;
  // attackers minus defenders on that side (their whole team counts: men covering from deep still make tackles)
  function edgeOf(w, h, side) {
    let a = 0, d = 0;
    for (const p of w.A) if (p !== h && upright(p)) { const l = (p.y - h.y) * side; if (l > 2 && l < 25 && p.x <= h.x + 1) a++; }
    for (const p of w.D) if (upright(p)) { const l = (p.y - h.y) * side; if (l > 2 && l < 25) d++; }
    return a - d;
  }
  function readDefence(w, h) {
    const C = w.ctrl || {};
    const rushing = C.fwd > 0 || w.dcall.aggr === 'aggressive';
    const soft = C.fwd < 0 || w.dcall.aggr === 'passive';
    const gas = w.gas ? w.gas.us : 100;
    const offside = w.D.filter((p) => p.retreat && upright(p)).length;
    const deep = w.D.filter((p) => upright(p) && p.x > h.x + 14).length; // anyone home at the back?
    let front = 1e9;
    for (const d of w.D) if (upright(d) && d.x > h.x - 1 && Math.abs(d.y - h.y) < 12) front = Math.min(front, hyp(d.x - h.x, d.y - h.y));
    return { rushing, soft, gas, tired: gas < 45, offside, deep, front };
  }
  function oppDecide(m) {
    const w = m.w, r = m.r, h = Sim.holder(w);
    if (!h || !w.pending) return;
    const o = Sim.options(w);
    const has = (id) => o[id] && o[id].ok;
    const k = w.pending.kind, toLine = 100 - h.x;
    const eL = edgeOf(w, h, -1), eR = edgeOf(w, h, 1);
    const S = eR >= eL ? 'R' : 'L', edge = Math.max(eL, eR);
    const R = readDefence(w, h);
    const sharp = r() < 0.45 + 0.5 * m.str; // did they make the good read this time?
    const go = (id) => (has(id) ? Sim.act(w, id) : Sim.act(w, 'run'));
    const pass = (side, ...kinds) => { for (const kd of kinds) if (has('pass' + side + '_' + kd)) return go('pass' + side + '_' + kd); return go('run'); };
    if (w.clockRed && m.score.them > m.score.us && has('touch')) return go('touch');

    if (k === 'ruck' || k === 'set') {
      // A phase plan, modelled on the modern 1-3-3-1: the pods carry close for a couple of phases to fix
      // defenders, then the 10 pulls it back and they hit the edge; when they run out of width they turn back.
      const wid = (d) => (d > 0 ? 70 - h.y : h.y); // metres of width on that side
      let P = w.oppPlan;
      if (!P || w.phase <= 1 || P.swaps !== w.swaps) {
        P = w.oppPlan = { dir: wid(1) >= wid(-1) ? 1 : -1, n: 0, swaps: w.swaps };
      } else if (wid(P.dir) < 14 || P.n >= 4) { P.dir = -P.dir; P.n = 0; } // out of room / pattern done: change direction
      P.n++;
      // they go where the numbers are; the width pattern only decides when the numbers are even
      if (eR !== eL && (sharp || r() < 0.5)) { const nd = eR > eL ? 1 : -1; if (nd !== P.dir) { P.dir = nd; P.n = Math.max(P.n, 2); } }
      const D = P.dir > 0 ? 'R' : 'L', dEdge = P.dir > 0 ? eR : eL;
      const quick = w.lastRuckSpeed > 0 && w.lastRuckSpeed < 1.6; // genuinely quick ball = a scattered defence

      // on your line: pick and drive, or pop to a pod (get it forward off the ground)
      if (toLine < 5) return r() < 0.55 ? go('pick_' + D) : pass(D, 'pop');
      // deep in their own half: kick for territory
      if (h.x < 22) return go(r() < 0.55 && has('box') ? 'box' : 'touch');
      if (h.x < 40 && P.n >= 2 && r() < (R.deep === 0 && sharp ? 0.45 : 0.22) && has('box')) return go('box');
      // first phase off a set piece: a called play (40% of real tries are first-phase)
      if (w.phase <= 1 && PLAYBOOK.length && h.x > 30 && toLine > 10 && r() < 0.08 + 0.12 * m.str) {
        const blindy = wid(-P.dir) > 14 && r() < 0.25;
        const pool = PLAYBOOK.filter((pl) => (blindy ? pl.id === 'blind' : pl.id !== 'blind'));
        const play = pool[Math.floor(r() * pool.length)];
        if (play && Sim.applyPlay(w, play)) return;
      }
      // your men are still getting back onside: attack that side right now
      if (sharp && R.offside >= 2) return pass(D, R.offside >= 3 ? 'mid' : 'pop');
      // a real overlap on the plan side, or quick ball / a gassed line with an edge: hit the edge
      if (dEdge >= 3 && (sharp || r() < 0.4)) return pass(D, 'wide', 'mid');
      if (dEdge >= 2 && (quick || R.tired || P.n >= 2) && sharp) return pass(D, r() < 0.5 ? 'wide' : 'mid', 'mid');
      // a rushing line: short ball inside it (pods), the odd pull-back behind it
      if (R.rushing) return r() < 0.75 ? pass(D, 'pop') : pass(D, 'mid');
      // the pattern: pods carry close (phase 1-2 of this direction), then the pull-back to the 10
      if (P.n <= 1) return r() < 0.2 && toLine < 30 ? go('pick_' + D) : r() < 0.6 ? pass(D, 'pop') : pass(D, 'mid');
      if (P.n === 2) return pass(D, 'mid', 'pop');
      return pass(D, dEdge >= 1 ? 'wide' : 'mid', 'mid');
    }

    // In space? Keep running — don't throw the ball back to men behind you.
    const broke = (w.carrier && w.carrier.broke) || k === 'break';
    if (broke || R.front > 9) {
      // last man back or nobody home: grubber / chip for the chasers to finish
      if (R.front < 6 && R.deep === 0 && toLine < 30 && sharp && r() < 0.25) return go(has('grubber') ? 'grubber' : 'chip');
      if (R.front < 3.5) {
        // about to be caught: give it to a support runner who is in more space
        let best = null, bs = 5;
        for (const q of w.A) {
          if (q === h || !upright(q) || q.x > h.x + 0.4 || hyp(q.x - h.x, q.y - h.y) > 10) continue;
          let md = 1e9; for (const d of w.D) if (d.ground <= 0) md = Math.min(md, hyp(d.x - q.x, d.y - q.y));
          if (md > bs) { bs = md; best = q; }
        }
        if (best) {
          const side = best.y < h.y ? 'L' : 'R', lat = Math.abs(best.y - h.y);
          const id = 'pass' + side + (lat <= 9.5 ? '_pop' : '_mid');
          if (has(id)) return go(id);
        }
        if (has('offload')) return go('offload');
      }
      if (R.front < 7 && has('burst') && r() < 0.25 + 0.5 * m.str) return go('burst'); // better sides have more gas
      return go('run');
    }
    // the hit is coming: offload if a support man is right there and free, otherwise take it in and set the ruck
    if (k === 'contact') {
      const sup = w.A.some((q) => q !== h && upright(q) && q.x <= h.x + 0.5 && hyp(q.x - h.x, q.y - h.y) < 4.5);
      if (sup && has('offload') && r() < (R.tired ? 0.55 : 0.3) * (0.6 + 0.8 * m.str)) return go('offload');
      if (edge >= 1 && sharp && r() < 0.4) return pass(S, 'pop');
      return go(has('contact') ? 'contact' : 'run');
    }
    if (k === 'gather' && h.x < 22) return go(r() < 0.7 ? 'kick' : 'run');
    if (k === 'gather' && h.x < 45 && r() < (R.deep === 0 ? 0.6 : 0.4)) return go('kick');
    // a rushing line with nobody behind it: chip over / grubber through
    if (R.rushing && R.deep <= 1 && R.front < 8 && sharp && r() < 0.18 && has('chip')) return go(toLine < 25 && has('grubber') ? 'grubber' : 'chip');
    if (toLine < 18 && R.deep === 0 && r() < 0.12 && has('grubber')) return go('grubber');
    // pass to the overlap, run at a short side
    if (edge >= 3 && (sharp || r() < 0.4)) return pass(S, 'wide', 'mid');
    if (edge >= 2 && r() < 0.5) return pass(S, 'mid', 'pop');
    if (edge >= 1 && r() < 0.55) return pass(S, 'pop');
    if (R.tired && r() < 0.3) return pass(S, 'mid', 'pop');
    if (r() < 0.1 && has('offload')) return go('offload');
    return go('run');
  }

  // ---------- opposition possession (simulated) ----------
  function simOpp(m, x, mods) {
    const r = m.r, str = m.str, name = m.teams.them;
    m.clock += 50 + r() * 100;
    const prox = clamp(1 - x / 100);
    const pTry = clamp((0.035 + 0.3 * prox * prox) * (0.55 + 0.9 * str) + (mods.tryBonus || 0), 0, 0.9);
    const pPen = 0.04 + (x < 50 ? 0.07 : 0.02) + (mods.penBonus || 0);
    const roll = r();
    if (roll < pTry) {
      const y = 5 + r() * 60;
      m.score.them += 5; m.stats.oppTries++;
      say(m, pick(r, [name + ' go through the phases and score.', name + ' break down the wing.', name + ' maul it over.']) + '  TRY +5', 'oppscore');
      if (r() < Sim.convProb(y) * (0.8 + 0.3 * str)) { m.score.them += 2; say(m, 'They convert.  +2', 'oppscore'); }
      return dead(m, () => { say(m, 'Your kick-off.', 'neutral'); restartPanel(m); });
    }
    if (roll < pTry + pPen) {
      const gx = clamp(x, 15, 60);
      if (r() < Sim.goalProb(100 - gx, 35, false) + 0.1) {
        m.score.them += 3;
        say(m, name + ' kick a penalty goal.  +3', 'oppscore');
        return dead(m, () => { say(m, 'Your kick-off.', 'neutral'); restartPanel(m); });
      }
      say(m, name + ' miss a penalty goal. Drop-out to you.', 'good');
      return dead(m, () => ATK(m).setupCatch(m.w, 25 + r() * 12, 10 + r() * 50, 14));
    }
    if (x < 35) {
      if (r() < 0.55) {
        const nx = Math.max(3, x - r() * 8);
        say(m, 'Goal-line stand! You turn them over at the ' + Math.round(nx) + '.', 'good');
        return dead(m, () => ATK(m).setupRuck(m.w, nx, 10 + r() * 50, { scrambled: true }));
      }
      m.stats.pensWon++;
      say(m, 'They are pinged for holding on. PENALTY to you.', 'good');
      return dead(m, () => penaltyPanel(m, Math.max(6, x - r() * 6), 12 + r() * 46, 'holding on'));
    }
    const r2 = r();
    if (r2 < 0.12) {
      const nx = clamp(x - r() * 20, 6, 90);
      say(m, 'TURNOVER! Your jackal wins it back at the ' + Math.round(nx) + ' — their D is scrambled.', 'good');
      return dead(m, () => ATK(m).setupRuck(m.w, nx, 8 + r() * 54, { scrambled: true }));
    }
    if (r2 < 0.55) {
      const lx = clamp(x - 15 - r() * 25, 6, 90);
      say(m, name + ' kick to touch. Your lineout at the ' + Math.round(lx) + '.', 'neutral');
      return dead(m, () => lineoutPanel(m, lx, r() < 0.5 ? 1 : -1, { quick: r() < 0.4 }));
    }
    const cx = clamp(x - 25 - r() * 20, 4, 70);
    say(m, name + ' kick long. You field it at the ' + Math.round(cx) + '.', 'neutral');
    return dead(m, () => ATK(m).setupCatch(m.w, cx, 10 + r() * 50, 16 + r() * 8));
  }

  function kickoffReceive(m) { return receiveRestart(m, 'ko'); }
  // ---------- restarts, live (Law 12) ----------
  // Their restart to you: pick your receiving set-up, then watch it come (they read your set-up when they can).
  const RNAME = { ko: 'KICK-OFF', '22': '22 DROP-OUT', gl: 'GOAL-LINE DROP-OUT' };
  function receiveRestart(m, kind) {
    const r = m.r, w = m.w;
    if (!m.live) {
      if (kind !== 'ko') return ATK(m).setupCatch(w, kind === '22' ? 55 + r() * 12 : 58 + r() * 8, 12 + r() * 46, 15);
      return legacyReceive(m);
    }
    DEF(m).setupRestart(w, kind, 'standard');
    m.panel = {
      type: 'receive', title: RNAME[kind] + ' — THEIR RESTART', ctx: { kind },
      options: [
        opt('standard', 'Standard Set-up', 'Pods of three at the front, the back three spread deep. Covers everything, nothing extra.'),
        opt('deep', 'Back Three Deep', 'Sit deep for the long one. Clean catch and a long exit, but a short kick is up for grabs.'),
        opt('front', 'Stack the Front', 'Forwards and centres right up. Kills the short kick; a long one has your 15 running back.'),
      ],
      chips: [['THEY USUALLY', 'GO LONG OR HIGH'], ['THEIR PACK', m.str > 0.6 ? 'HEAVY' : m.str < 0.4 ? 'LIGHT' : 'EVEN']],
    };
  }
  // their kicker's call: teams mostly go long (pin you in) or high to the 22, sometimes short; stronger rivals read
  // your set-up (deep -> short, stacked front -> long)
  function theirRestartKick(m, recv, kind) {
    const r = m.r;
    let type = (() => { const x = r(); return kind === 'ko' ? (x < 0.45 ? 'long' : x < 0.8 ? 'mid' : 'short') : (x < 0.6 ? 'long' : x < 0.85 ? 'mid' : 'short'); })();
    if (r() < 0.25 + 0.4 * m.str) { if (recv === 'deep') type = 'short'; else if (recv === 'front') type = 'long'; }
    return { type, side: r() < 0.5 ? -1 : 1 };
  }
  // Your restart: the panel shows your chase line and their receivers on the pitch; pick the kick.
  function kickRestart(m, kind) {
    const w = m.w;
    if (!m.live && kind !== 'ko') return simOpp(m, kind === '22' ? 40 : 30, {});
    ATK(m).setupRestart(w, kind, ['standard', 'standard', 'deep', 'front'][Math.floor(m.r() * 4)]);
    const R = w.restart, ko = kind === 'ko';
    const spot = (t, sd) => Sim.restartSpot(w, t, sd);
    const what = { short: ko ? 'just past their 10m' : 'just over the line', mid: ko ? 'onto their 22' : 'to halfway', long: ko ? 'deep, to the corner' : 'long into their half' };
    m.panel = {
      type: 'restart', title: RNAME[kind] + ' — YOUR RESTART', ctx: { kind },
      options: [
        opt('short_l', 'Short — Left', 'Hang it ' + what.short + ' for your forwards to contest. Won back about 1 in 4.', { to: spot('short', -1) }),
        opt('short_r', 'Short — Right', 'Same, to the right.', { to: spot('short', 1) }),
        opt('mid_l', 'High to the ' + (ko ? '22' : 'Middle') + ' — Left', 'A high contestable ' + what.mid + ': wings and centres chase. Their catch or yours.', { to: spot('mid', -1) }),
        opt('mid_r', 'High to the ' + (ko ? '22' : 'Middle') + ' — Right', 'Same, to the right.', { to: spot('mid', 1) }),
        opt('long_l', 'Long — Left', 'Kick it ' + what.long + '. No contest: pin them in and make them kick it back.', { to: spot('long', -1) }),
        opt('long_r', 'Long — Right', 'Same, to the right.', { to: spot('long', 1) }),
      ],
      chips: [['THEY SET UP', (R.recv === 'deep' ? 'DEEP' : R.recv === 'front' ? 'STACKED FRONT' : 'STANDARD')], ['SCORE', m.score.us === m.score.them ? 'LEVEL' : m.score.us > m.score.them ? 'UP ' + (m.score.us - m.score.them) : 'DOWN ' + (m.score.them - m.score.us)]],
    };
  }
  // a restart that broke Law 12 (out on the full, short of its line, dead in-goal): the receivers choose
  const SANCTION_X = { ko: 50, '22': 22, gl: 5 };
  function koFailPanel(m, s) {
    const xs = SANCTION_X[s.kind] || 50, x = 100 - xs; // (your frame: their restart spot / sanction line)
    const options = [
      opt('scrum', 'Scrum to You', s.kind === 'ko' ? 'Your feed on halfway.' : 'Your feed on their ' + (s.kind === '22' ? '22' : '5m line') + '.'),
      opt('rekick', 'Make Them Kick Again', 'Another go: they have to get it right this time.'),
    ];
    if (s.type === 'ko_touch') options.unshift(opt('lineout', 'Lineout to You', 'Your throw where they kicked it from.'));
    m.panel = { type: 'kofail', title: 'BAD RESTART — YOUR CHOICE', ctx: { kind: s.kind, x, y: s.y, touch: s.type === 'ko_touch' }, options, chips: [['LAW 12', s.type === 'ko_touch' ? 'OUT ON THE FULL' : s.type === 'ko_dead' ? 'DEAD IN-GOAL' : 'SHORT']] };
  }
  function legacyReceive(m) {
    const r = m.r;
    const x = 22 + r() * 14, y = 12 + r() * 46;
    if (r() < 0.07) {
      say(m, 'Knock-on from the kick-off! Their scrum.', 'bad');
      m.stats.turnovers++;
      return simOpp(m, x, {});
    }
    ATK(m).setupCatch(m.w, x, y, 11);
  }

  // ---------- panels (set-piece & penalty calls) ----------
  const opt = (id, label, desc, extra) => Object.assign({ id, label, desc }, extra || {});

  function lineoutPanel(m, x, side, o) {
    const r = m.r;
    ATK(m).setupLineout(m.w, x, side);
    const read = pick(r, ['front', 'middle', 'back']);
    const cue = r() < 0.75 ? read : pick(r, ['front', 'middle', 'back'].filter((k) => k !== read));
    const dist = 100 - x;
    const options = [];
    if (o.quick) options.push(opt('quick', 'Quick Throw', 'Before their lineout forms. Gone once you think about it.', { expires: 2 }));
    options.push(opt('front', 'Front Ball', 'Safest throw (95%). Ball off the top to the 9.'));
    options.push(dist <= 25 ? opt('maul', 'Drive the Maul', 'Catch in the middle and drive. A maul near their line is a try machine.') : opt('middle', 'Middle Ball', 'Middle jumper (90%), 9 gets it at the 15.'));
    options.push(opt('back', 'Back Ball', 'Long throw (82%). Their backs are 10m away — space to strike.'));
    m.panel = { type: 'lineout', title: 'LINEOUT — THE 5 CALLS IT', options, ctx: { x, side, read, cue }, chips: [['THEIR JUMPERS', 'STACKED ' + cue.toUpperCase()], ['TO GO', Math.round(dist) + 'M']] };
  }
  function scrumPanel(m, x, y) {
    ATK(m).setupScrum(m.w, x, y);
    m.panel = {
      type: 'scrum', title: 'SCRUM — YOUR FEED', ctx: { x, y },
      options: [
        opt('nine', 'Ball to the 9', 'Clean ball to the 9. Their backs must stay 5m back. Call a play with S.'),
        opt('eight', 'No. 8 Pick & Go', 'The 8 picks from the base and attacks the blind side. Great close to the line.'),
        opt('drive', 'Drive for a Penalty', 'Squeeze their pack. Win a penalty... or give one away.'),
      ],
      chips: [['THEIR PACK', m.str > 0.6 ? 'HEAVY' : m.str < 0.4 ? 'LIGHT' : 'EVEN']],
    };
  }
  function penaltyPanel(m, x, y, why) {
    x = clamp(x, 6, 94); y = clamp(y, 5, 65);
    const gp = Sim.goalProb(x, y, false);
    const options = [];
    options.push(opt('goal', 'Kick at Goal', '3 points. Shot clock, no pressure.', { pct: gp, ok: gp >= 0.12 }));
    options.push(opt('corner', 'Kick to the Corner', 'Kick for touch. YOUR throw at the lineout — the 5 calls it.'));
    options.push(opt('tap', 'Quick Tap & Go', 'Tap it now while they are still retreating 10m.'));
    options.push(opt('scrum', 'Take the Scrum', 'Backs get space off the set piece.'));
    ATK(m).setupTap(m.w, x, y); m.w.pending = null; m.w.mode = 'idle';
    m.panel = { type: 'penalty', title: 'PENALTY — CAPTAIN\'S CALL', options, ctx: { x, y, gp }, chips: [['FOR', why.toUpperCase()], ['GOAL', pct(gp)]] };
  }
  function freeKickPanel(m, x, y) {
    ATK(m).setupTap(m.w, x, y); m.w.pending = null; m.w.mode = 'idle';
    m.panel = {
      type: 'freekick', title: 'FREE KICK — MARK!', ctx: { x, y },
      options: [
        opt('tap', 'Quick Tap & Go', 'No shot at goal or scrum from a free kick (2024 law).'),
        opt('kick', 'Kick to Touch', 'From your 22 it goes out where it lands. Their throw.'),
      ],
      chips: [],
    };
  }
  function restartPanel(m) { if (m.live) return kickRestart(m, 'ko'); return legacyRestartPanel(m); }
  function legacyRestartPanel(m) {
    m.w.mode = 'idle';
    m.panel = {
      type: 'restart', title: 'KICK-OFF — YOUR RESTART', ctx: {},
      options: [
        opt('short', 'Short Contestable', 'Hang it up 10m for your forwards to regather (~30%).'),
        opt('long', 'Long to Their 22', 'Pin them deep and make them kick it back.'),
      ],
      chips: [['SCORE', m.score.us === m.score.them ? 'LEVEL' : m.score.us > m.score.them ? 'UP ' + (m.score.us - m.score.them) : 'DOWN ' + (m.score.them - m.score.us)]],
    };
  }

  function choosePanel(m, id) {
    const P = m.panel, r = m.r, w = m.w;
    if (!P) return;
    const o = P.options.find((x) => x.id === id);
    if (!o || o.ok === false) return;
    m.panel = null;
    m.stats.decisions++;
    const c = P.ctx;
    if (P.type === 'lineout') {
      let win = { front: 0.95, middle: 0.9, maul: 0.9, back: 0.82, quick: 0.97 }[id];
      const target = id === 'maul' ? 'middle' : id === 'quick' ? 'front' : id;
      if (target === c.read && id !== 'quick') win -= 0.2;
      const won = r() < win;
      if (won) m.stats.lineoutsWon++; else m.stats.lineoutsLost++;
      Sim.lineoutThrow(w, id, won);
      say(m, 'The 5 calls it: ' + o.label.toUpperCase() + '.', 'neutral');
      return;
    }
    if (P.type === 'scrum') {
      if (id === 'drive') {
        const roll = r();
        const pFor = 0.32 - 0.15 * (m.str - 0.5), pAg = 0.14 + 0.12 * (m.str - 0.5);
        if (roll < pFor) {
          m.stats.pensWon++;
          if (100 - c.x <= 6 && r() < 0.3) { w.mode = 'stopped'; handleStop(m, { type: 'pentry', y: c.y }); say(m, 'Their scrum collapses on the line.', 'good'); return; }
          say(m, 'Your pack marches them back. PENALTY!', 'good');
          return penaltyPanel(m, c.x, c.y, 'scrum penalty');
        }
        if (roll < pFor + pAg) { m.stats.pensConceded++; say(m, 'PENALTY against you: tighthead angling in.', 'bad'); return simOpp(m, c.x, { penBonus: 0.25 }); }
        say(m, 'Stalemate. Slow ball out to the 9.', 'neutral');
        return Sim.scrumBall(w, 'slow');
      }
      return Sim.scrumBall(w, id === 'eight' ? 'eight' : 'nine');
    }
    if (P.type === 'penalty') {
      if (id === 'goal') {
        m.clock += 30;
        return startKick(m, 'pen', c.y, 100 - c.x);
      }
      if (id === 'corner') {
        m.clock += 40;
        const lx = Math.min(94, c.x + 18 + r() * 18);
        if (r() < 0.07) { say(m, 'Kick fails to find touch! They counter.', 'bad'); m.stats.turnovers++; return simOpp(m, lx, {}); }
        say(m, 'Found touch at the ' + Math.round(lx) + '. Your throw.', 'good');
        return dead(m, () => lineoutPanel(m, lx, c.y < 35 ? 1 : -1, {}));
      }
      if (id === 'scrum') return scrumPanel(m, c.x, c.y);
      say(m, 'QUICK TAP!', 'good');
      ATK(m).setupTap(w, c.x, c.y);
      return;
    }
    if (P.type === 'freekick') {
      if (id === 'kick') { const lx = Math.min(70, c.x + 28 + r() * 14); say(m, 'Kicked out at the ' + Math.round(lx) + '. Their throw.', 'neutral'); return simOpp(m, lx, {}); }
      ATK(m).setupTap(w, c.x, c.y); return;
    }
    if (P.type === 'restart' && id.includes('_')) { // live: kick it
      const [type, sd] = id.split('_');
      return Sim.restartKick(w, type, sd === 'l' ? -1 : 1);
    }
    if (P.type === 'receive') {
      Sim.setReceive(w, id);
      const k = theirRestartKick(m, id, c.kind);
      m.koQueue = { wait: 0.9, type: k.type, side: k.side };
      return;
    }
    if (P.type === 'kofail') {
      if (id === 'rekick') return receiveRestart(m, c.kind);
      if (id === 'lineout') return lineoutPanel(m, clamp(c.x, 6, 94), c.y < 35 ? 1 : -1, {});
      return scrumPanel(m, clamp(c.x, 5, 95), 35);
    }
    if (P.type === 'restart') {
      if (id === 'short') {
        if (r() < 0.3) { say(m, 'Short kick-off REGATHERED!', 'good'); return ATK(m).setupRuck(w, 61, 15 + r() * 40, { scrambled: true }); }
        say(m, 'They take the short kick-off.', 'neutral');
        if (!m.live) return simOpp(m, 61, {});
        return DEF(m).setupCatch(w, 39, 15 + r() * 40, 7);
      }
      say(m, 'Long kick-off — they take it at their 22.', 'neutral');
      if (!m.live) return simOpp(m, 82, { tryBonus: -0.02 });
      return DEF(m).setupCatch(w, 16 + r() * 6, 12 + r() * 46, 16);
    }
    if (P.type === 'dlineout') {
      const call = c.call, zone = call === 'maul' ? 'middle' : call;
      let win = { front: 0.95, middle: 0.9, maul: 0.9, back: 0.84 }[call];
      if (id === zone) win -= 0.33;
      if (id === 'sack') win += 0.04;
      const won = r() < win;
      w.maulWeak = id === 'sack' && call === 'maul';
      if (!won) m.stats.lineoutSteals++;
      say(m, won ? 'Their ' + zone + ' ball is safe.' : 'STOLEN! You read the throw.', won ? 'neutral' : 'good');
      return Sim.lineoutThrow(w, call, won);
    }
    if (P.type === 'dscrum') {
      if (id === 'push') {
        const roll = r();
        const pFor = 0.22 - 0.12 * (m.str - 0.5), pAg = 0.14 + 0.12 * (m.str - 0.5);
        if (roll < pFor) { m.stats.pensWon++; say(m, 'Your pack drives them off the ball — PENALTY to you!', 'good'); return penaltyPanel(m, 100 - c.xs, c.y, 'scrum penalty'); }
        if (roll < pFor + pAg) { m.stats.pensConceded++; say(m, 'Your loosehead goes down — PENALTY to them.', 'bad'); return oppPenalty(m, c.xs, c.y); }
        say(m, 'Shove holds. Ball out to their 9.', 'neutral');
      }
      return Sim.scrumBall(w, 'nine');
    }
  }

  // ---------- goal kicking (conversions & penalty goals) ----------
  // Law 8: conversion on a line through where the try was scored, parallel to touch, any distance back;
  // penalty kick at goal from the mark or behind it on a line through the mark. 60 seconds for both.
  function startKick(m, type, y, minBack) {
    const back = Sim.bestBack(y, minBack);
    // wind: -1..1 across the posts (+ = pushes the ball towards the +y post); it moves the sweet spot
    const wind = Math.round((m.r() - 0.5) * 2 * 100) / 100;
    m.kicking = { type, y, minBack, back, phase: 'aim', clock: 60, result: null, wind };
    Sim.setupGoalKick(m.w, 100 - back, y, type);
    say(m, type === 'conv' ? 'Conversion: pick your spot on the line, then strike it.' : 'Kick at goal: pick your spot, then strike it.', 'neutral');
  }
  function kickProb(m) { const K = m.kicking; return K ? Sim.goalProbSpot(100 - K.back, K.y) : 0; }
  function setKickBack(m, back) {
    const K = m.kicking; if (!K || K.phase !== 'aim') return;
    K.back = clamp(back, K.minBack, 50);
    Sim.moveGoalKick(m.w, 100 - K.back, K.y);
  }
  // The strike is two presses. POWER: stop the bar inside the band for this distance (under = short,
  // well over = harder to keep straight). ACCURACY: stop the marker on the sweet spot, which the wind
  // shifts and which narrows with distance and angle. Meter units: -1..1 across the bar.
  function kickZone(m) {
    const K = m.kicking; if (!K) return null;
    const base = kickProb(m), D = Math.hypot(K.back, K.y - 35);
    return {
      center: clamp(-K.wind * 0.45, -0.6, 0.6),
      tol: 0.035 + 0.1 * base * base,
      need: clamp(0.25 + D / 62, 0.3, 0.92), band: 0.1,
    };
  }
  // acc: marker position (-1..1) when you pressed; power: 0..1 (omit = perfect)
  function strike(m, acc, power) {
    const K = m.kicking, r = m.r; if (!K || K.phase !== 'meter') return;
    const Z = kickZone(m);
    const pw = power == null ? Z.need + 0.04 : power;
    const over = Math.max(0, pw - (Z.need + Z.band));
    const tol = Z.tol * (over > 0 ? Math.max(0.35, 1 - over * 4) : 1);
    const off = acc - Z.center, miss = Math.abs(off) / tol;
    const D = Math.hypot(K.back, K.y - 35);
    const p = pw < Z.need - 0.02 ? (pw < Z.need - 0.08 ? 0 : 0.25) : miss <= 0.8 ? 0.97 : miss <= 1 ? 0.75 : miss <= 1.3 ? 0.25 : 0;
    const base = kickProb(m);
    // short conversions can be charged down once the kicker starts his run-up (Law 8.15)
    const charged = K.type === 'conv' && r() < clamp(0.12 - (K.back - 5) * 0.012, 0, 0.12);
    const made = !charged && r() < p;
    const short = !made && !charged && (pw < Z.need - 0.02 || (D > 40 && r() < 0.3));
    const side = off < 0 ? -1 : 1;
    K.result = { made, charged, short, side, p, dev: Math.min(1, miss / 3), base };
    K.phase = 'flight';
    m.stats.decisions++;
    const pts = K.type === 'conv' ? 2 : 3;
    if (made) {
      m.score.us += pts;
      if (K.type === 'conv') m.stats.conversions++; else m.stats.penGoals++;
      say(m, (K.type === 'conv' ? 'Conversion' : 'Penalty goal') + ' is GOOD (' + pct(p) + ').  +' + pts, 'score');
    } else say(m, charged ? 'CHARGED DOWN! They got to it off the line.' : (K.type === 'conv' ? 'Conversion' : 'Penalty') + (short ? ' drops short' : side < 0 ? ' goes wide left' : ' goes wide right') + ' (' + pct(p) + ').', 'bad');
  }
  function kickTimeout(m) {
    const K = m.kicking; if (!K || (K.phase !== 'aim' && K.phase !== 'meter' && K.phase !== 'power')) return;
    K.result = { made: false, timeout: true }; K.phase = 'flight';
    say(m, '60-second shot clock! Kick disallowed' + (K.type === 'pen' ? ' — scrum to them.' : '.'), 'bad');
  }
  function finishKick(m) {
    const K = m.kicking; if (!K) return;
    m.kicking = null;
    const r = m.r, w = m.w;
    if (K.type === 'conv' || K.result.made) return dead(m, () => { say(m, m.teams.them + ' kick off to you.', 'neutral'); kickoffReceive(m); });
    if (K.result.timeout) {
      if (!m.live) return simOpp(m, 100 - K.back, {});
      return dead(m, () => defScrumPanel(m, K.back, K.y));
    }
    if (r() < 0.6) return dead(m, () => { say(m, '22 drop-out — they kick it to you.', 'neutral'); receiveRestart(m, '22'); });
    say(m, 'It drops in-field — they gather and clear.', 'neutral');
    if (!m.live) return simOpp(m, 96, {});
    return dead(m, () => DEF(m).setupCatch(w, 6, K.y, 14));
  }

  // The world's own decision (open-play buttons).
  function act(m, id, aim) {
    const ok = Sim.act(m.w, id, aim);
    if (ok) m.stats.decisions++;
    // a mark: clean catch from a kick inside your 22
    return ok;
  }
  function callMark(m) {
    const w = m.w, h = Sim.holder(w);
    if (!h || !w.pending || w.pending.kind !== 'gather' || h.x > 22) return false;
    say(m, '"MARK!" Clean catch in your 22 — free kick.', 'good');
    freeKickPanel(m, h.x, h.y);
    return true;
  }

  return { create, update, advance, choosePanel, act, callMark, kickProb, kickZone, setKickBack, strike, kickTimeout, finishKick, HALF, LENGTHS };
});
