/*
 * 9-5 Rugby — match flow: score, clock, restarts, set-piece calls, penalties,
 * and the simulated opposition possessions (offense-only build).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./sim.js'));
  else root.Match = factory(root.Sim);
})(typeof self !== 'undefined' ? self : this, function (Sim) {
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
      teams: { us: 'NINE-FIVE', them: 'RIVALS' },
      score: { us: 0, them: 0 }, half: 1, clock: 0,
      factor: LENGTHS[opts.length || 'standard'] || 5,
      str: opts.oppStrength != null ? opts.oppStrength : 0.5,
      panel: null, next: null, over: false, events: [],
      stats: { tries: 0, conversions: 0, penGoals: 0, dropGoals: 0, pensWon: 0, pensConceded: 0, turnovers: 0, lineoutsWon: 0, lineoutsLost: 0, oppTries: 0, maxPhases: 0, decisions: 0 },
    };
    say(m, 'Kick-off! ' + m.teams.them + ' kick to you.', 'whistle');
    kickoffReceive(m);
    return m;
  }

  function say(m, text, tone = 'neutral') { m.events.push({ text, tone }); }
  const halfEnd = (m) => (m.half === 1 ? HALF : HALF * 2);
  function drainWorld(m) { while (m.w.events.length) m.events.push(m.w.events.shift()); }

  // Called every frame with game-time dt (already slowed by the UI).
  function update(m, dt) {
    if (m.over || m.panel || m.next) return;
    const w = m.w;
    Sim.step(w, dt);
    if (w.mode !== 'stopped') m.clock += dt * m.factor;
    w.clockRed = m.clock >= halfEnd(m) && (m.half === 1 || m.score.us >= m.score.them);
    m.stats.maxPhases = Math.max(m.stats.maxPhases, w.phase);
    drainWorld(m);
    if (w.mode === 'stopped' && w.stop) {
      const s = w.stop; w.stop = null;
      handleStop(m, s);
    }
  }

  // Ball is dead: run `fn` unless the half is over.
  function dead(m, fn) {
    if (m.clock >= halfEnd(m)) { m.next = () => endHalf(m); return; }
    m.next = fn;
  }
  function advance(m) { if (m.next) { const f = m.next; m.next = null; f(); drainWorld(m); } }

  function endHalf(m) {
    if (m.half === 1) {
      say(m, 'HALF TIME  ' + m.score.us + ' - ' + m.score.them, 'whistle');
      m.half = 2; m.clock = HALF; m.w.fatigue = 0;
      say(m, 'Second half. You kick off.', 'neutral');
      restartPanel(m);
    } else {
      say(m, 'FULL TIME  ' + m.score.us + ' - ' + m.score.them, 'whistle');
      m.over = true;
    }
  }

  function handleStop(m, s) {
    const r = m.r, w = m.w;
    m.clock += 25;
    switch (s.type) {
      case 'try': case 'pentry': {
        const pts = s.type === 'pentry' ? 7 : 5;
        m.score.us += pts; m.stats.tries++;
        say(m, (s.type === 'pentry' ? 'PENALTY TRY' : 'TRY') + '!  +' + pts, 'score');
        if (s.type === 'try') {
          const cp = Sim.convProb(s.y);
          if (r() < cp) { m.score.us += 2; m.stats.conversions++; say(m, 'Conversion is good (' + pct(cp) + ').  +2', 'score'); }
          else say(m, 'Conversion misses (' + pct(cp) + ').', 'neutral');
        }
        m.clock += 60;
        return dead(m, () => { say(m, m.teams.them + ' kick off to you.', 'neutral'); kickoffReceive(m); });
      }
      case 'dropgoal':
        m.score.us += 3; m.stats.dropGoals++;
        say(m, 'DROP GOAL!  +3', 'score');
        return dead(m, () => { say(m, m.teams.them + ' kick off to you.', 'neutral'); kickoffReceive(m); });
      case 'turnover':
        m.stats.turnovers++;
        return simOpp(m, s.x, { tryBonus: s.bonus || 0, kicked: s.kicked });
      case 'touch_them':
        m.stats.turnovers++;
        return simOpp(m, s.x, {});
      case 'penalty_us':
        m.stats.pensWon++;
        say(m, 'PENALTY to you: ' + s.why + '.', 'good');
        return dead(m, () => penaltyPanel(m, s.x, s.y, s.why));
      case 'penalty_them':
        m.stats.pensConceded++;
        say(m, 'PENALTY against you: ' + s.why + '.', 'bad');
        return simOpp(m, s.x, { penBonus: 0.25, tryBonus: s.x < 40 ? 0.05 : 0 });
      case 'lineout_us':
        return dead(m, () => lineoutPanel(m, s.x, s.side, {}));
      case 'dropout':
        return dead(m, () => { say(m, 'Drop-out comes to you.', 'neutral'); Sim.setupCatch(w, 58 + r() * 8, 12 + r() * 46, 15); });
      case 'halfend':
        m.clock = Math.max(m.clock, halfEnd(m));
        return (m.next = () => endHalf(m));
    }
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
      return dead(m, () => Sim.setupCatch(m.w, 25 + r() * 12, 10 + r() * 50, 14));
    }
    if (x < 35) {
      if (r() < 0.55) {
        const nx = Math.max(3, x - r() * 8);
        say(m, 'Goal-line stand! You turn them over at the ' + Math.round(nx) + '.', 'good');
        return dead(m, () => Sim.setupRuck(m.w, nx, 10 + r() * 50, { scrambled: true }));
      }
      m.stats.pensWon++;
      say(m, 'They are pinged for holding on. PENALTY to you.', 'good');
      return dead(m, () => penaltyPanel(m, Math.max(6, x - r() * 6), 12 + r() * 46, 'holding on'));
    }
    const r2 = r();
    if (r2 < 0.12) {
      const nx = clamp(x - r() * 20, 6, 90);
      say(m, 'TURNOVER! Your jackal wins it back at the ' + Math.round(nx) + ' — their D is scrambled.', 'good');
      return dead(m, () => Sim.setupRuck(m.w, nx, 8 + r() * 54, { scrambled: true }));
    }
    if (r2 < 0.55) {
      const lx = clamp(x - 15 - r() * 25, 6, 90);
      say(m, name + ' kick to touch. Your lineout at the ' + Math.round(lx) + '.', 'neutral');
      return dead(m, () => lineoutPanel(m, lx, r() < 0.5 ? 1 : -1, { quick: r() < 0.4 }));
    }
    const cx = clamp(x - 25 - r() * 20, 4, 70);
    say(m, name + ' kick long. You field it at the ' + Math.round(cx) + '.', 'neutral');
    return dead(m, () => Sim.setupCatch(m.w, cx, 10 + r() * 50, 16 + r() * 8));
  }

  function kickoffReceive(m) {
    const r = m.r;
    const x = 22 + r() * 14, y = 12 + r() * 46;
    if (r() < 0.07) {
      say(m, 'Knock-on from the kick-off! Their scrum.', 'bad');
      m.stats.turnovers++;
      return simOpp(m, x, {});
    }
    Sim.setupCatch(m.w, x, y, 11);
  }

  // ---------- panels (set-piece & penalty calls) ----------
  const opt = (id, label, desc, extra) => Object.assign({ id, label, desc }, extra || {});

  function lineoutPanel(m, x, side, o) {
    const r = m.r;
    Sim.setupLineout(m.w, x, side);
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
    Sim.setupScrum(m.w, x, y);
    m.panel = {
      type: 'scrum', title: 'SCRUM — YOUR FEED', ctx: { x, y },
      options: [
        opt('nine', 'Ball to the 9', 'Clean ball to the 9. Their backs must stay 5m back. Call a play with S.'),
        opt('eight', 'No. 8 Pick & Go', 'The 8 picks from the base and drives. Great close to the line.'),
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
    Sim.setupTap(m.w, x, y); m.w.pending = null; m.w.mode = 'idle';
    m.panel = { type: 'penalty', title: 'PENALTY — CAPTAIN\'S CALL', options, ctx: { x, y, gp }, chips: [['FOR', why.toUpperCase()], ['GOAL', pct(gp)]] };
  }
  function freeKickPanel(m, x, y) {
    Sim.setupTap(m.w, x, y); m.w.pending = null; m.w.mode = 'idle';
    m.panel = {
      type: 'freekick', title: 'FREE KICK — MARK!', ctx: { x, y },
      options: [
        opt('tap', 'Quick Tap & Go', 'No shot at goal or scrum from a free kick (2024 law).'),
        opt('kick', 'Kick to Touch', 'From your 22 it goes out where it lands. Their throw.'),
      ],
      chips: [],
    };
  }
  function restartPanel(m) {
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
        m.clock += 60;
        if (r() < c.gp) { m.score.us += 3; m.stats.penGoals++; say(m, 'Penalty goal is GOOD (' + pct(c.gp) + ').  +3', 'score'); return dead(m, () => { say(m, m.teams.them + ' kick off to you.', 'neutral'); kickoffReceive(m); }); }
        say(m, 'Penalty goal MISSES (' + pct(c.gp) + ').', 'bad');
        return dead(m, () => { say(m, '22 drop-out — they kick it to you.', 'neutral'); Sim.setupCatch(w, 55 + r() * 12, 10 + r() * 50, 15); });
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
      Sim.setupTap(w, c.x, c.y);
      return;
    }
    if (P.type === 'freekick') {
      if (id === 'kick') { const lx = Math.min(70, c.x + 28 + r() * 14); say(m, 'Kicked out at the ' + Math.round(lx) + '. Their throw.', 'neutral'); return simOpp(m, lx, {}); }
      Sim.setupTap(w, c.x, c.y); return;
    }
    if (P.type === 'restart') {
      if (id === 'short') {
        if (r() < 0.3) { say(m, 'Short kick-off REGATHERED!', 'good'); return Sim.setupRuck(w, 61, 15 + r() * 40, { scrambled: true }); }
        say(m, 'They take the short kick-off.', 'neutral');
        return simOpp(m, 61, {});
      }
      say(m, 'Long kick-off — they take it at their 22.', 'neutral');
      return simOpp(m, 82, { tryBonus: -0.02 });
    }
  }

  // The world's own decision (open-play buttons).
  function act(m, id) {
    const ok = Sim.act(m.w, id);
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

  return { create, update, advance, choosePanel, act, callMark, HALF, LENGTHS };
});
