/*
 * Playbook. Positions are relative to the 9 at the base:
 *   [dx, dy]  dx = metres forward (+) / back (-), dy = metres towards the OPEN side (+) or blind side (-).
 * runs:  runner lines (waypoints) for players by shirt number or alias
 *        ('pod' = nearest forward in the first pod, 'openWing', 'blindWing').
 * steps: automatic pass sequence. The last receiver gets your next decision.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Plays = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const PLAYS = [
    {
      id: 'crash12', name: 'Crash Ball 12', key: '1',
      desc: '9 to 10, 12 hits a hard line back into the 10-12 channel. Go-forward, sucks in the inside D.',
      runs: { 12: [[1, 10], [6, 9]], 13: [[-8, 22], [-3, 24]] },
      steps: [{ to: 10, type: 'wide' }, { to: 12, type: 'pop', after: 0.25 }],
    },
    {
      id: 'loop', name: '10 Loop', key: '2',
      desc: '10 gives to 12 and loops round him for the return ball. Creates an extra man out wide.',
      runs: { 12: [[-7, 14], [-5, 16]], 10: [[-6, 11], [-7, 18], [-4, 22], [2, 25]], 13: [[-9, 26], [-4, 30]] },
      steps: [{ to: 10, type: 'wide' }, { to: 12, type: 'pop', after: 0.2 }, { to: 10, type: 'pop', after: 0.75 }],
    },
    {
      id: 'switch', name: 'Switch 13', key: '3',
      desc: '10 drifts across, 13 cuts back inside on the switch. Beats a drift D that slides too early.',
      runs: { 10: [[-6, 13], [-5, 19]], 13: [[-9, 24], [-6, 20], [2, 13]] },
      steps: [{ to: 10, type: 'wide' }, { to: 13, type: 'pop', after: 0.55 }],
    },
    {
      id: 'miss12', name: 'Miss 12', key: '4',
      desc: '12 runs a decoy, 10 skips him to 13. Gets the ball wide fast past a rush D.',
      runs: { 12: [[0, 15], [5, 15]], 13: [[-9, 22], [-5, 25]], openWing: [[-8, 31], [-3, 33]] },
      steps: [{ to: 10, type: 'wide' }, { to: 13, type: 'wide', after: 0.2 }],
    },
    {
      id: 'outback', name: 'Out the Back', key: '5',
      desc: 'Forward pod runs flat at the line, 10 trails behind and takes the ball out the back.',
      runs: { pod: [[1, 5], [4, 5]], 10: [[-5, 6], [-4, 10]], 12: [[-7, 14]], 13: [[-8, 20]] },
      steps: [{ to: 'pod', type: 'pop' }, { to: 10, type: 'pop', after: 0.3 }],
    },
    {
      id: 'blind', name: 'Blindside Wrap', key: '6',
      desc: 'Full-back and blind wing attack the short side. Deadly when the D has folded to the open.',
      runs: { 15: [[-3, -5], [0, -9]], blindWing: [[-2, -12], [3, -14]] },
      steps: [{ to: 15, type: 'wide' }],
    },
    {
      id: 'fbstrike', name: 'Fullback Strike', key: '7',
      desc: '12 runs a decoy at the line, 15 comes from deep into the 12-13 gap and takes it at pace off the 10.',
      runs: { 12: [[0, 13], [4, 13]], 15: [[-9, 12], [-3, 15], [3, 16]], 13: [[-10, 22], [-4, 26]] },
      steps: [{ to: 10, type: 'wide' }, { to: 15, type: 'pop', after: 0.4 }],
    },
    {
      id: 'dummy', name: 'Dummy Switch', key: '8',
      desc: '12 runs the switch line back inside, 10 dummies it and hits 13 instead. Freezes the inside D.',
      runs: { 12: [[-6, 17], [0, 11]], 13: [[-9, 24], [-4, 27]] },
      steps: [{ to: 10, type: 'wide' }, { to: 13, type: 'mid', after: 0.45 }],
    },
    {
      id: 'doublemiss', name: 'Double Miss', key: '9',
      desc: 'Both centres run decoys and the 10 skips them to the wing. Long pass: gets width fast past a narrow D, easy to pick off.',
      runs: { 12: [[0, 14], [4, 14]], 13: [[0, 22], [4, 22]], openWing: [[-9, 30], [-3, 32]] },
      steps: [{ to: 10, type: 'wide' }, { to: 'openWing', type: 'wide', after: 0.25 }],
    },
    {
      id: 'crash13', name: '13 Hard Line', key: '0',
      desc: '10 to 12, and 13 cuts back inside off his shoulder. Hits the D drifting out too early.',
      runs: { 12: [[-7, 15], [-5, 18]], 13: [[-9, 24], [-4, 19], [3, 17]] },
      steps: [{ to: 10, type: 'wide' }, { to: 12, type: 'pop', after: 0.2 }, { to: 13, type: 'pop', after: 0.35 }],
    },
    {
      id: 'tipon', name: 'Pod Tip-On', key: '-',
      desc: 'First-pod forward runs flat and tips it on to a second forward running off his shoulder. Quick go-forward close in.',
      runs: { pod: [[1, 4], [3, 4]], pod2: [[-1, 6], [4, 7]] },
      steps: [{ to: 'pod', type: 'pop' }, { to: 'pod2', type: 'pop', after: 0.35 }],
    },
    {
      id: 'inside10', name: '10 Inside Ball', key: '=',
      desc: '10 drifts across, a forward cuts back on his inside shoulder. Beats a D that folds out early.',
      runs: { 10: [[-5, 9], [-3, 13]], pod2: [[-3, 8], [3, 10]] },
      steps: [{ to: 10, type: 'wide' }, { to: 'pod2', type: 'pop', after: 0.3 }],
    },
  ];
  return { PLAYS };
});
