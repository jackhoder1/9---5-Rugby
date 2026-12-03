// Balance check: plays thousands of matches with simple bots.
// Usage: node tools/sim.js [matches]
const E = require('../src/engine.js');
const N = +process.argv[2] || 2000;

const bots = {
  // Picks randomly, at a random speed.
  random: (s, r) => ({ id: pick(r, s.decision.options).id, t: r() * 4.5 }),
  // Always the first option, decided instantly.
  instant: (s) => ({ id: s.decision.options[0].id, t: 0.3 }),
  // Too slow: always times out.
  slow: () => ({ id: '__timeout', t: 99 }),
  // A sensible human: reads the situation.
  smart: (s, r) => {
    const d = s.decision, c = d.ctx, ids = d.options.map((o) => o.id);
    const has = (k) => ids.includes(k);
    if (d.type === 'breakdown') {
      if (has('kickdead') && s.score.us > s.score.them) return { id: 'kickdead', t: 0.5 };
      if (c.x < 22 && has('clear')) return { id: 'clear', t: 1 };
      if (100 - c.x < 4 && has('pick')) return { id: 'pick', t: 0.6 };
      if (c.d0 < 0.35 && has('wide') && c.a0 > 0.3) return { id: 'wide', t: 1.4 };
      if (c.d0 < 0.35 && has('blind')) return { id: 'blind', t: 0.6 };
      if (c.narrow > 0.6 && has('wide')) return { id: 'wide', t: 2.2 };
      if (c.narrow > 0.6 && has('cross')) return { id: 'cross', t: 1.5 };
      if (c.backfield === 0 && has('grubber')) return { id: 'grubber', t: 1 };
      if (c.x < 40 && has('box')) return { id: 'box', t: 1.5 };
      return { id: has('pod9') ? 'pod9' : ids[0], t: c.ruck === 'poor' ? 0.6 : 1.5 };
    }
    if (d.type === 'penalty') {
      if (has('goal') && d.options.find((o) => o.id === 'goal').pct > 0.7) return { id: 'goal', t: 2 };
      if (100 - c.x < 8) return { id: 'tap', t: 0.8 };
      return { id: has('touch') ? 'touch' : 'tap', t: 2 };
    }
    if (d.type === 'lineout') {
      if (has('quick')) return { id: 'quick', t: 0.8 };
      const avoid = c.cue;
      const choice = ['maul', 'front', 'middle', 'back'].find((k) => has(k) && !(k === avoid || (k === 'maul' && avoid === 'middle')));
      return { id: choice || ids[0], t: 1.5 };
    }
    if (d.type === 'kickreturn') {
      if (has('mark')) return { id: 'mark', t: 0.5 };
      return { id: c.chase < 0.35 ? 'counter' : 'carry', t: 0.6 };
    }
    if (d.type === 'scrum') return { id: 100 - c.x < 6 ? 'eight' : 'strike', t: 2 };
    if (d.type === 'restart') return { id: 'long', t: 1 };
    return { id: ids[0], t: 1 };
  },
};
function pick(r, a) { return a[Math.floor(r() * a.length)]; }

for (const [name, bot] of Object.entries(bots)) {
  let us = 0, them = 0, wins = 0, decisions = 0, tries = 0, breaks = 0, guard = 0;
  const r = E.makeRng(42);
  for (let i = 0; i < N; i++) {
    const s = E.newMatch({ seed: i + 1, timeScale: +(process.env.TS||4) });
    let steps = 0;
    while (!s.over && steps++ < 2000) {
      const { id, t } = bot(s, r);
      E.resolve(s, id, t);
    }
    if (steps >= 2000) guard++;
    us += s.score.us; them += s.score.them; if (s.score.us > s.score.them) wins++;
    decisions += s.stats.decisions; tries += s.stats.tries; breaks += s.stats.lineBreaks;
  }
  console.log(name.padEnd(8), 'avg', (us / N).toFixed(1), '-', (them / N).toFixed(1),
    '| win', ((wins / N) * 100).toFixed(0) + '%', '| decisions/match', (decisions / N).toFixed(1),
    '| tries', (tries / N).toFixed(2), '| breaks', (breaks / N).toFixed(2), guard ? '| STUCK ' + guard : '');
}
