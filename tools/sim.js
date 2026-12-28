// Headless balance + stability check. Usage: node tools/sim.js [matches] [bot]
const Sim = require('../src/sim.js');
const Match = require('../src/match.js');
const { PLAYS } = require('../src/plays.js');
const N = +process.argv[2] || 20;
const only = process.argv[3];

function pick(r, a) { return a[Math.floor(r() * a.length)]; }

const bots = {
  random(m, r) {
    const o = Sim.options(m.w);
    const ids = Object.keys(o).filter((k) => o[k].ok && k !== 'set');
    if (o.set.ok && r() < 0.15) return { play: pick(r, PLAYS) };
    return { id: pick(r, ids) };
  },
  smart(m, r) {
    const w = m.w, o = Sim.options(w), h = Sim.holder(w);
    const k = w.pending.kind;
    const has = (id) => o[id] && o[id].ok;
    if (w.clockRed && has('touch') && m.score.us > m.score.them) return { id: 'touch' };
    if (h.x < 22 && has('touch') && k !== 'break') return { id: 'touch' };
    if (k === 'ruck' || k === 'set') {
      if (100 - h.x < 6) return { id: r() < 0.5 ? 'pick_L' : 'pick_R' };
      if (h.x < 40 && has('box') && r() < 0.6) return { id: 'box' };
      if (has('set') && r() < 0.35) return { play: pick(r, PLAYS) };
      const side = w.dir > 0 ? 'R' : 'L';
      return { id: has('pass' + side + '_pop') && r() < 0.5 ? 'pass' + side + '_pop' : has('pass' + side + '_wide') ? 'pass' + side + '_wide' : 'run' };
    }
    if (k === 'break') {
      const side = w.dir > 0 ? 'R' : 'L';
      return { id: has('pass' + side + '_pop') && r() < 0.4 ? 'pass' + side + '_pop' : 'run' };
    }
    // catch / gather: pass on once if outside man is in space, else run
    const side = w.dir > 0 ? 'R' : 'L';
    if (has('grubber') && 100 - h.x < 22 && r() < 0.15) return { id: 'grubber' };
    if (has('drop') && o.drop.pct > 0.6 && Math.abs(m.score.us - m.score.them) <= 3 && w.clockRed) return { id: 'drop' };
    if (has('pass' + side + '_pop') && r() < 0.35) return { id: 'pass' + side + '_pop' };
    if (has('pass' + side + '_wide') && r() < 0.25) return { id: 'pass' + side + '_wide' };
    return { id: 'run' };
  },
};
function panelPick(m, r, bot) {
  const P = m.panel;
  const ok = P.options.filter((o) => o.ok !== false);
  if (bot === 'random') return pick(r, ok).id;
  if (P.type === 'penalty') {
    const g = P.options.find((o) => o.id === 'goal');
    if (g.ok !== false && g.pct > 0.72) return 'goal';
    if (100 - P.ctx.x < 10) return 'tap';
    return 'corner';
  }
  if (P.type === 'lineout') {
    const cand = ok.filter((o) => !(o.id === P.ctx.cue || (o.id === 'maul' && P.ctx.cue === 'middle')));
    return (cand.find((o) => o.id === 'maul') || cand.find((o) => o.id === 'quick') || cand[0] || ok[0]).id;
  }
  if (P.type === 'scrum') return 'nine';
  if (P.type === 'dlineout') return bot === 'random' ? pick(r, ok).id : (P.chips[0][1] || 'FRONT').toLowerCase();
  if (P.type === 'dscrum') return 'hold';
  if (P.type === 'restart') return P.options.some((o) => o.id === 'long') ? 'long' : pick(r, ['long_l', 'long_r', 'long_l', 'mid_l', 'mid_r', 'short_l', 'short_r']);
  if (P.type === 'receive') return pick(r, ['standard', 'standard', 'deep', 'front']);
  if (P.type === 'kofail') return P.options.some((o) => o.id === 'lineout') ? 'lineout' : 'scrum';
  return ok[0].id;
}

const dt = 1 / 30;
for (const [name, bot] of Object.entries(bots)) {
  if (only && only !== name) continue;
  let oppT = 0, dT = 0, dM = 0, dTO = 0;
  let us = 0, them = 0, wins = 0, dec = 0, stuck = 0, breaks = 0, tries = 0, rucks = 0, ruckT = 0, passes = 0, ko = 0, beaten = 0, errors = 0;
  for (let i = 0; i < N; i++) {
    const r = Sim.makeRng(1000 + i);
    const m = Match.create({ seed: i + 1, oppStrength: 0.5, length: 'standard' });
    let steps = 0, sinceDecision = 0;
    try {
      while (!m.over && steps++ < 400000) {
        m.events.length = 0;
        if (m.next) { Match.advance(m); continue; }
        if (m.kicking) { // an average human: timing error of about ±0.16 on the accuracy bar, ±0.07 on power
          m.kicking.phase = 'meter'; const Z = Match.kickZone(m);
          Match.strike(m, Z.center + (r() - 0.5) * 0.32, Z.need + 0.05 + (r() - 0.5) * 0.14); Match.finishKick(m); continue; }
        if (m.panel) { Match.choosePanel(m, panelPick(m, r, name)); sinceDecision = 0; continue; }
        if (m.w.pending && !m.w.userDefending) {
          const c = bot(m, r);
          if (c.play) Sim.applyPlay(m.w, c.play); else Match.act(m, c.id);
          sinceDecision = 0;
        }
        if (m.w.dpending) {
          if (m.w.dpending.kind === 'druck') {
            if (name === 'smart') { Sim.defCall(m.w, r() < 0.3 ? 'd_compete' : 'd_fan'); Sim.defCall(m.w, 'd_balanced'); }
            else Sim.defCall(m.w, pick(r, ['d_passive', 'd_balanced', 'd_aggressive']));
          }
          m.w.dpending = null;
          sinceDecision = 0;
        }
        if (m.w.userDefending && m.w.pending) sinceDecision = 0;
        // Space: random taps (big-hit timing is luck for a bot); the smart bot mashes at rucks
        if (m.w.userDefending && r() < (name === 'smart' && m.w.mode === 'ruck' ? 0.25 : 0.01)) Sim.defCall(m.w, 'space');
        Match.update(m, dt);
        sinceDecision += dt;
        if (sinceDecision > 60) { stuck++; console.log('STUCK', name, i, m.w.mode, m.w.ball.state, m.w.pending, m.w.ruck && { avail: m.w.ruck.available, att: m.w.ruck.att.length }); break; }
      }
    } catch (e) { errors++; console.log('ERR', e.stack.split('\n').slice(0, 4).join(' | ')); }
    us += m.score.us; them += m.score.them; if (m.score.us > m.score.them) wins++;
    oppT += m.stats.oppTries; dT += m.w.stats.dTackles; dM += m.w.stats.dMissed; dTO += m.w.stats.dTurnovers;
    dec += m.stats.decisions; tries += m.stats.tries; breaks += m.w.stats.lineBreaks; rucks += m.w.stats.rucks; ruckT += m.w.stats.ruckTime; passes += m.w.stats.passes; ko += m.w.stats.knockOns; beaten += m.w.stats.tacklesBeaten;
  }
  console.log(name.padEnd(7), 'score', (us / N).toFixed(1), '-', (them / N).toFixed(1), '| win', Math.round((wins / N) * 100) + '%',
    '| decisions', (dec / N).toFixed(0), '| tries', (tries / N).toFixed(2), '| breaks', (breaks / N).toFixed(1),
    '| rucks', (rucks / N).toFixed(0), 'avg ruck', (ruckT / Math.max(1, rucks)).toFixed(2) + 's', '| passes', (passes / N).toFixed(0),
    '| opp tries', (oppT / N).toFixed(2), '| def tackles', (dT / N).toFixed(0), 'missed', (dM / N).toFixed(0), 'def TOs', (dTO / N).toFixed(1),
    '| knock-ons', (ko / N).toFixed(1), '| beaten', (beaten / N).toFixed(1), stuck ? '| STUCK ' + stuck : '', errors ? '| ERRORS ' + errors : '');
}
