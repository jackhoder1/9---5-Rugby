/* 9-5 Rugby — rendering + UI. All rules live in engine.js. */
(function () {
  'use strict';
  const E = window.Engine;
  const $ = (id) => document.getElementById(id);
  const cv = $('cv');
  const g = cv.getContext('2d');
  const VW = cv.width, VH = cv.height;
  const PPM = 5; // pixels per metre at zoom 1 (whole pitch width fits)
  const SLOWMO_Z = 1.4;
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const ease = (t) => 1 - Math.pow(1 - clamp(t), 3);

  const COL = {
    grassA: '#2f7a3a', grassB: '#2a6f35', line: '#e8f2e0', ingoal: '#276a31',
    us: '#3d7bff', usDark: '#16348a', them: '#e5483b', themDark: '#7a1710',
    ball: '#c47a2c', shadow: 'rgba(0,0,0,0.35)', gold: '#ffd23f',
  };

  // ---------- settings / screens ----------
  const settings = { timeScale: 2, opp: 0.5, tips: true, sound: true };
  function show(id) { document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id)); }
  $('btnHow').onclick = () => show('how');
  $('btnBack').onclick = () => show('title');
  $('btnMenu').onclick = () => show('title');
  $('btnPlay').onclick = startMatch;
  $('btnAgain').onclick = startMatch;

  // ---------- sound (tiny square-wave blips) ----------
  let actx = null;
  function beep(freq, dur, type = 'square', vol = 0.05) {
    if (!settings.sound) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const o = actx.createOscillator(), v = actx.createGain();
      o.type = type; o.frequency.value = freq;
      v.gain.setValueAtTime(vol, actx.currentTime);
      v.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + dur);
      o.connect(v); v.connect(actx.destination);
      o.start(); o.stop(actx.currentTime + dur);
    } catch (e) { /* audio unavailable */ }
  }
  const whistle = () => { beep(2400, 0.12, 'sine', 0.06); setTimeout(() => beep(2600, 0.35, 'sine', 0.06), 130); };

  // ---------- match state ----------
  let S = null;            // engine state
  let mode = 'idle';       // 'enter' | 'decide' | 'anim' | 'hold' | 'idle'
  let decStart = 0, pausedAt = 0, paused = false;
  let lay = null;          // current formation
  let players = { att: [], def: [] }; // live positions
  let ball = { x: 50, y: 35, h: 0 };
  let cam = { x: 50, y: 35, z: 1.15 };
  let anim = null;         // { segs, i, t, startBall, startPlayers }
  let pendingEvents = [];
  let holdUntil = 0;
  let enterT = 0;
  let shake = 0;
  let lastTick = -1;

  function startMatch() {
    settings.timeScale = +$('optLength').value;
    settings.opp = +$('optOpp').value;
    settings.tips = $('optTips').checked;
    settings.sound = $('optSound').checked;
    document.body.classList.toggle('notips', !settings.tips);
    S = E.newMatch({ timeScale: settings.timeScale, oppStrength: settings.opp });
    $('feed').innerHTML = '';
    show('match');
    updateHud();
    players = { att: [], def: [] };
    queueEvents(S.openingEvents || []);
    whistle();
    beginDecision();
  }

  // ---------- formations ----------
  // Each player has a scrambled spot (s) and a set spot (t). We blend by how
  // organised that team is right now (a(t) for attack, d(t) for defence).
  function P(x, y, label) { return { sx: x, sy: y, tx: x, ty: y, label }; }
  function scr(p, r, dx0, dx1, dy) { p.sx = p.tx + lerp(dx0, dx1, r()); p.sy = clamp(p.ty + (r() - 0.5) * 2 * dy, 1, 69); return p; }
  const cy = (y) => clamp(y, 1.5, 68.5);

  function buildLayout(dec) {
    const c = dec.ctx, r = E.makeRng(c.layoutSeed || 1);
    const att = [], def = [];
    const x = c.x, y = c.y;
    if (dec.type === 'breakdown') {
      const dir = c.openDir;
      const openTouch = dir > 0 ? 67 : 3, shortTouch = dir > 0 ? 3 : 67;
      // Attack
      att.push(P(x - 0.6, y - 0.9), P(x - 0.6, y + 0.9), P(x - 1.4, y));
      att.push(P(x - 2.2, cy(y - dir * 0.6), '9'));
      [-1.6, 0, 1.6].forEach((o) => att.push(P(x - 4, cy(y + dir * 5 + o))));
      [-1.6, 1.6].forEach((o) => att.push(P(x - 5.5, cy(y + dir * 14 + o))));
      att.push(P(x - 8, cy(y + dir * 9), '10'));
      att.push(P(x - 10, cy(y + dir * 17)));
      att.push(P(x - 11.5, cy(y + dir * 24)));
      att.push(P(x - 12, cy(openTouch - dir * 3)));
      att.push(P(x - 17, cy(y + dir * 20)));
      att.push(P(x - 6, cy((y + shortTouch) / 2)));
      att.forEach((p, i) => (i < 3 ? scr(p, r, -0.5, 0.5, 0.5) : scr(p, r, -10, 3, 9)));
      // Defence
      const off = x + 1.3;
      def.push(P(x + 0.6, y - 0.8), P(x + 0.6, y + 0.8)); // in the ruck
      def.push(P(off + 0.4, cy(y - 1.8)), P(off + 0.4, cy(y + 1.8))); // guards
      const R0 = E.read(dec, 0);
      const ov = Math.max(0, Math.round(R0.overlap));
      const shortN = 1 + (R0.shortDef || 0);
      const back = c.backfield;
      const openN = 15 - 4 - shortN - back;
      const spread = Math.max(10, c.openW - 6) * (1 - 0.45 * c.narrow);
      for (let i = 0; i < openN; i++) {
        const f = (i + 1) / openN;
        let px = off + (c.rush ? -f * 2.5 : f * 3);
        let py = y + dir * (3 + f * spread);
        const p = P(px, cy(py));
        if (i >= openN - ov) { p.tx = x + 4 + r() * 4; p.ty = cy(y + dir * (1 + r() * 5)); } // out of position = overlap
        def.push(p);
      }
      for (let i = 0; i < shortN; i++) def.push(P(off + 1, cy(y - dir * (4 + i * Math.max(3, (c.shortW - 4) / 2)))));
      for (let i = 0; i < back; i++) def.push(P(x + 18 + r() * 8, cy(35 + (i === 0 ? dir * 6 : -dir * 14))));
      def.forEach((p, i) => (i < 2 ? scr(p, r, -0.3, 0.3, 0.3) : scr(p, r, 3, 15, 10)));
      // two defenders still on the floor near the ruck when scrambled
      def[2].sx = x + 0.3; def[2].sy = y + 2.5; def[3].sx = x - 0.2; def[3].sy = y - 2.4;
      return { att, def, ball: { x: x - 1, y }, att_f: 'a', def_f: 'd' };
    }
    if (dec.type === 'lineout') {
      const ty = c.touchY, inn = ty === 0 ? 1 : -1;
      const at = (m) => ty + inn * m;
      att.push(P(x, at(-0.8), '2')); // hooker on the touchline
      for (let i = 0; i < 7; i++) att.push(P(x - 0.6, at(5.5 + i * 1.4), i === 3 ? '5' : null));
      att.push(P(x - 2, at(16), '9'));
      att.push(P(x - 10, at(22), '10'));
      att.push(P(x - 11, at(30)), P(x - 12, at(38)), P(x - 13, at(48)), P(x - 14, at(60)), P(x - 22, at(40)));
      const shift = { front: -2.5, middle: 0, back: 2.5 }[c.cue] || 0;
      def.push(P(x + 1, at(4)));
      for (let i = 0; i < 7; i++) def.push(P(x + 0.6, at(5.5 + i * 1.1 + shift + (i > 2 ? 1 : 0))));
      def.push(P(x + 2, at(17)));
      def.push(P(x + 10, at(22)), P(x + 10, at(30)), P(x + 11, at(38)), P(x + 12, at(48)), P(x + 12, at(60)), P(x + 24, at(40)));
      def.forEach((p) => scr(p, r, 0, 0, 0)); att.forEach((p) => scr(p, r, 0, 0, 0));
      return { att, def, ball: { x, y: ty }, att_f: 1, def_f: 1 };
    }
    if (dec.type === 'scrum') {
      const dir = c.openDir;
      [[-0.8, -1.2], [-0.8, 0], [-0.8, 1.2], [-2, -0.6], [-2, 0.6], [-2.4, -1.9], [-2.4, 1.9], [-3.4, 0]].forEach(([dx, dy], i) => att.push(P(x + dx, y + dy, i === 7 ? '8' : null)));
      att.push(P(x - 1, y - dir * 2.2, '9'));
      att.push(P(x - 6, cy(y + dir * 7), '10'));
      att.push(P(x - 7, cy(y + dir * 14)), P(x - 8, cy(y + dir * 21)), P(x - 9, cy(y + dir * 29)), P(x - 12, cy(y + dir * 20)), P(x - 5, cy(y - dir * 9)));
      [[0.8, -1.2], [0.8, 0], [0.8, 1.2], [2, -0.6], [2, 0.6], [2.4, -1.9], [2.4, 1.9], [3.4, 0]].forEach(([dx, dy]) => def.push(P(x + dx, y + dy)));
      def.push(P(x + 1, y - dir * 2.2));
      def.push(P(x + 5.5, cy(y + dir * 7)), P(x + 6, cy(y + dir * 14)), P(x + 6.5, cy(y + dir * 21)), P(x + 7, cy(y + dir * 29)), P(x + 6, cy(y - dir * 9)), P(x + 20, cy(y + dir * 12)));
      def.forEach((p) => scr(p, r, 0, 0, 0)); att.forEach((p) => scr(p, r, 0, 0, 0));
      return { att, def, ball: { x: x - 0.2, y }, att_f: 1, def_f: 1 };
    }
    if (dec.type === 'penalty' || dec.type === 'freekick') {
      att.push(P(x - 0.5, y, 'C'));
      for (let i = 1; i < 15; i++) att.push(P(x - 2 - r() * 10, cy(y + (r() - 0.5) * 50)));
      att.forEach((p) => scr(p, r, -2, 2, 3));
      for (let i = 0; i < 15; i++) {
        const p = P(x + 10 + (i > 12 ? 12 : 0), cy(4 + (i % 13) * 5));
        p.sx = x + 1 + r() * 6; p.sy = cy(y + (r() - 0.5) * 30);
        def.push(p);
      }
      return { att, def, ball: { x, y }, att_f: 1, def_f: 'retreat' };
    }
    if (dec.type === 'kickreturn') {
      att.push(P(x, y, '15'));
      for (let i = 1; i < 15; i++) att.push(P(x + 3 + r() * 20, cy(y + (r() - 0.5) * 50)));
      att.forEach((p, i) => { if (i) { p.tx = x + 2 + (i % 3) * 2; p.ty = cy(y + ((i % 7) - 3) * 4); p.sx = x + 5 + r() * 25; p.sy = cy(y + (r() - 0.5) * 50); } });
      for (let i = 0; i < 15; i++) {
        const p = P(x + 9, cy(5 + i * 4.3));
        p.sx = x + 6 + r() * 30; p.sy = cy(5 + i * 4.3 + (r() - 0.5) * 8);
        def.push(p);
      }
      return { att, def, ball: { x, y }, att_f: 'a', def_f: 'd' };
    }
    // restart (your kick-off)
    for (let i = 0; i < 15; i++) att.push(P(i === 0 ? 50 : 47 - (i % 3) * 4, i === 0 ? 35 : cy(5 + (i % 12) * 5.5), i === 0 ? '10' : null));
    for (let i = 0; i < 15; i++) def.push(P(i < 10 ? 62 + (i % 3) * 3 : 75 + (i % 3) * 6, cy(i < 10 ? 6 + i * 6.5 : 12 + (i - 10) * 11)));
    att.forEach((p) => scr(p, r, 0, 0, 0)); def.forEach((p) => scr(p, r, 0, 0, 0));
    return { att, def, ball: { x: 50, y: 35 }, att_f: 1, def_f: 1 };
  }

  function factors(t) {
    const dec = S.decision, R = E.read(dec, t);
    const f = (k) => (k === 'a' ? R.a : k === 'd' ? R.d : k === 'retreat' ? clamp(t / 2.5) : k);
    return { fa: f(lay.att_f), fd: f(lay.def_f), R };
  }
  function placeFromLayout(t, blend) {
    const { fa, fd } = factors(t);
    const put = (arr, live, f) => arr.forEach((p, i) => {
      const nx = lerp(p.sx, p.tx, f), ny = lerp(p.sy, p.ty, f);
      if (!live[i]) live[i] = { x: nx, y: ny, label: p.label };
      const q = live[i];
      q.label = p.label;
      if (blend < 1) { q.x = lerp(q.fx, nx, ease(blend)); q.y = lerp(q.fy, ny, ease(blend)); }
      else { q.x = nx; q.y = ny; }
    });
    put(lay.att, players.att, fa);
    put(lay.def, players.def, fd);
  }

  // ---------- decision flow ----------
  const TITLES = {
    breakdown: 'BREAKDOWN — THE 9 CALLS IT',
    lineout: 'LINEOUT — THE 5 CALLS IT',
    scrum: 'SCRUM — YOUR FEED',
    penalty: 'PENALTY — CAPTAIN\'S CALL',
    freekick: 'FREE KICK',
    kickreturn: 'KICK RETURN — BALL IN THE AIR',
    restart: 'KICK-OFF — YOUR RESTART',
  };

  function beginDecision() {
    if (S.over) return fullTime();
    const dec = S.decision;
    lay = buildLayout(dec);
    // remember where everyone is so the new formation blends in
    for (const k of ['att', 'def']) {
      lay[k].forEach((p, i) => {
        const q = players[k][i];
        if (q) { q.fx = q.x; q.fy = q.y; } else players[k][i] = { x: p.sx, y: p.sy, fx: p.sx, fy: p.sy, label: p.label };
      });
    }
    ball.x = lay.ball.x; ball.y = lay.ball.y; ball.h = 0;
    mode = 'enter'; enterT = performance.now();
    $('panel').classList.add('idle');
    $('decTitle').textContent = TITLES[dec.type] || '';
    $('decWhere').textContent = where(dec.ctx.x);
    renderOptions(dec);
    $('timerFill').style.transform = 'scaleX(1)';
    $('timerLbl').textContent = '';
    lastTick = -1;
    updateHud();
  }

  function where(x) {
    const d = Math.round(100 - x);
    if (x < 22) return 'YOUR 22 · ' + d + 'M TO GO';
    if (x < 50) return 'YOUR HALF · ' + d + 'M TO GO';
    if (x < 78) return 'THEIR HALF · ' + d + 'M TO GO';
    return 'THEIR 22 · ' + d + 'M OUT';
  }

  function renderOptions(dec) {
    const box = $('opts');
    box.innerHTML = '';
    dec.options.forEach((o, i) => {
      const b = document.createElement('button');
      b.className = 'opt';
      b.dataset.id = o.id;
      b.innerHTML = '<span><span class="k">' + (i + 1) + '</span> ' + o.label +
        (o.pct != null ? ' <span class="pct">' + Math.round(o.pct * 100) + '%</span>' : '') + '</span>' +
        '<span class="d">' + o.desc + '</span>';
      b.onclick = () => choose(o.id);
      box.appendChild(b);
    });
  }

  function decisionElapsed() {
    return ((paused ? pausedAt : performance.now()) - decStart) / 1000;
  }

  function choose(id) {
    if (mode !== 'decide' || paused) return;
    const dec = S.decision;
    const t = decisionElapsed();
    const opt = dec.options.find((o) => o.id === id);
    if (opt && opt.expires && t > opt.expires) return;
    beep(660, 0.06);
    runResolution(id, t);
  }

  function timeout() {
    whistle();
    runResolution('__timeout', S.decision.window + 0.01);
  }

  function runResolution(id, t) {
    const before = { att: players.att.map((p) => ({ ...p })), def: players.def.map((p) => ({ ...p })) };
    const res = E.resolve(S, id, t);
    $('panel').classList.add('idle');
    queueEvents(res.events);
    anim = { segs: res.anim, i: 0, t0: performance.now(), startBall: { x: ball.x, y: ball.y }, before };
    if (!anim.segs.length) anim.segs = [{ kind: 'ruck', from: { x: ball.x, y: ball.y }, to: { x: ball.x, y: ball.y }, dur: 0.5 }];
    mode = 'anim';
  }

  // ---------- events / flash ----------
  let evQueue = [], evNext = 0;
  function queueEvents(list) { list.forEach((e) => evQueue.push(e)); }
  function pumpEvents(now) {
    if (!evQueue.length || now < evNext) return;
    const e = evQueue.shift();
    const div = document.createElement('div');
    div.className = e.tone;
    div.textContent = e.text;
    const feed = $('feed');
    feed.appendChild(div);
    while (feed.children.length > 4) feed.removeChild(feed.firstChild);
    if (e.tone === 'score') { flash(e.text.startsWith('TRY') ? 'TRY!' : e.text.startsWith('DROP') ? 'DROP GOAL!' : e.text.startsWith('Pen') ? 'GOAL!' : '', 'gold'); beep(523, 0.1); setTimeout(() => beep(784, 0.2), 110); }
    if (e.tone === 'oppscore') beep(180, 0.25, 'sawtooth', 0.04);
    if (e.tone === 'whistle') { whistle(); flash(e.text.split('  ')[0], 'gold'); }
    if (e.tone === 'bad' && /PENALTY against|INTERCEPT|STOLEN|CHARGED/.test(e.text)) flash(e.text.match(/PENALTY|INTERCEPT|STOLEN|CHARGED/)[0] + '!', 'bad');
    if (e.tone === 'good' && /PENALTY to you|50:22|TURNOVER/.test(e.text)) flash(e.text.match(/PENALTY|50:22|TURNOVER/)[0] + '!', 'good');
    updateHud();
    evNext = now + (e.tone === 'score' || e.tone === 'whistle' ? 900 : 450);
  }
  function flash(text, kind) {
    if (!text) return;
    const f = $('flash');
    f.className = '';
    void f.offsetWidth;
    f.textContent = text;
    f.className = 'show ' + (kind || '');
  }

  // ---------- HUD ----------
  function updateHud() {
    if (!S) return;
    $('usName').textContent = S.teams.us;
    $('themName').textContent = S.teams.them;
    $('usScore').textContent = S.score.us;
    $('themScore').textContent = S.score.them;
    const m = Math.min(Math.floor(S.clock / 60), 99);
    $('clock').textContent = m + "'";
    $('halfLbl').textContent = S.half === 1 ? '1ST HALF' : '2ND HALF';
    $('clock').parentElement.classList.toggle('red', S.clock >= (S.half === 1 ? E.HALF : E.HALF * 2));
  }

  function chip(cls, k, v) { return '<span class="' + cls + '">' + k + ' <b>' + v + '</b></span>'; }
  function renderRead(t) {
    const dec = S.decision, c = dec.ctx, R = E.read(dec, t);
    const st = (v, a, b, c2) => (v < 0.45 ? a : v < 0.8 ? b : c2);
    let h = '';
    if (dec.type === 'breakdown') {
      h += chip(c.ruck === 'dominant' ? 'g' : c.ruck === 'poor' ? 'r' : '', 'RUCK', c.ruck === 'poor' ? 'POOR · JACKAL!' : c.ruck.toUpperCase());
      h += chip(R.d < 0.45 ? 'g' : R.d < 0.8 ? 'y' : 'r', 'DEFENCE', st(R.d, 'SCRAMBLING', 'REALIGNING', 'SET'));
      h += chip(R.a < 0.45 ? 'r' : R.a < 0.8 ? 'y' : 'g', 'YOUR SHAPE', st(R.a, 'SCATTERED', 'FORMING', 'SET'));
      const ov = Math.round(R.overlap);
      h += chip(ov > 0 ? 'g' : ov < 0 ? 'r' : '', 'OPEN ' + Math.round(c.openW) + 'M', ov > 0 ? '+' + ov + ' OVERLAP' : ov < 0 ? 'OUTNUMBERED' : 'EVEN');
      if (c.shortW >= 6) h += chip(R.shortAtt > R.shortDef ? 'g' : '', 'BLIND ' + Math.round(c.shortW) + 'M', R.shortAtt + 'V' + R.shortDef);
      h += chip(c.backfield === 0 ? 'g' : '', 'BACKFIELD', c.backfield === 0 ? 'EMPTY' : c.backfield + ' DEEP');
      h += chip(c.rush ? 'y' : '', 'LINE', c.rush ? 'RUSHING' : 'DRIFTING');
      h += chip(S.fatigue > 0.6 ? 'r' : S.fatigue > 0.3 ? 'y' : 'g', 'FORWARDS', S.fatigue > 0.6 ? 'GASSED' : S.fatigue > 0.3 ? 'BLOWING' : 'FRESH');
      h += chip('', 'PHASE', c.phase);
    } else if (dec.type === 'lineout') {
      h += chip('y', 'THEIR JUMPERS', 'STACKED ' + c.cue.toUpperCase());
      h += chip('', 'TO GO', Math.round(100 - c.x) + 'M');
      if (dec.options.some((o) => o.id === 'quick')) h += chip(t < 2 ? 'g' : 'r', 'QUICK THROW', t < 2 ? 'ON' : 'GONE');
    } else if (dec.type === 'scrum') {
      h += chip('', 'OPEN SIDE', Math.round(c.openW) + 'M');
      h += chip('', 'BLIND SIDE', Math.round(c.shortW) + 'M');
      h += chip('', 'THEIR PACK', settings.opp > 0.6 ? 'HEAVY' : settings.opp < 0.4 ? 'LIGHT' : 'EVEN');
    } else if (dec.type === 'penalty' || dec.type === 'freekick') {
      const back = Math.round(10 * clamp(t / 2.5));
      h += chip(back < 10 ? 'g' : 'r', 'THEIR D RETREAT', back + '/10M');
      if (c.gp != null && c.gp >= 0.12) h += chip(c.gp > 0.7 ? 'g' : c.gp > 0.45 ? 'y' : 'r', 'GOAL', Math.round(c.gp * 100) + '%');
      if (c.reason) h += chip('', 'FOR', c.reason.toUpperCase());
    } else if (dec.type === 'kickreturn') {
      h += chip(R.d < 0.45 ? 'g' : R.d < 0.8 ? 'y' : 'r', 'THEIR CHASE', st(R.d, 'RAGGED', 'CLOSING', 'ORGANISED'));
      h += chip(R.a < 0.45 ? 'r' : 'g', 'YOUR SUPPORT', R.a < 0.45 ? 'ISOLATED' : 'ARRIVING');
    } else if (dec.type === 'restart') {
      const diff = S.score.us - S.score.them;
      h += chip(diff >= 0 ? 'g' : 'r', 'SCORE', diff > 0 ? 'UP ' + diff : diff < 0 ? 'DOWN ' + -diff : 'LEVEL');
    }
    $('read').innerHTML = h;
  }

  // ---------- main loop ----------
  function frame(now) {
    requestAnimationFrame(frame);
    if (!S || !$('match').classList.contains('active')) return;
    pumpEvents(now);
    if (paused) { draw(now); return; }
    const dec = S.decision;

    if (mode === 'enter') {
      const b = (now - enterT) / 450;
      placeFromLayout(0, b);
      cam.z = lerp(cam.z, SLOWMO_Z, 0.12);
      if (b >= 1 && !evQueue.length) {
        mode = 'decide';
        decStart = now;
        $('panel').classList.remove('idle');
        renderRead(0);
      } else renderRead(0);
    } else if (mode === 'decide') {
      const t = decisionElapsed();
      const w = dec.window;
      placeFromLayout(t, 1);
      cam.z = lerp(cam.z, SLOWMO_Z, 0.08);
      renderRead(t);
      const left = Math.max(0, w - t);
      $('timerFill').style.transform = 'scaleX(' + left / w + ')';
      const tm = $('timer');
      tm.classList.toggle('warn', left < w * 0.5 && left >= w * 0.25);
      tm.classList.toggle('danger', left < w * 0.25);
      $('timerLbl').textContent = (dec.type === 'breakdown' ? '"USE IT!"  ' : dec.type === 'lineout' || dec.type === 'scrum' ? 'SHOT CLOCK  ' : '') + left.toFixed(1) + 's';
      const sec = Math.ceil(left);
      if (sec !== lastTick && sec <= 2 && sec > 0) { beep(880, 0.05); lastTick = sec; }
      document.querySelectorAll('.opt').forEach((b) => {
        const o = dec.options.find((x) => x.id === b.dataset.id);
        if (o && o.expires) b.classList.toggle('expired', t > o.expires);
      });
      if (t >= w) timeout();
    } else if (mode === 'anim') {
      stepAnim(now);
    } else if (mode === 'hold') {
      if (now >= holdUntil && !evQueue.length) beginDecision();
    }
    draw(now);
  }

  function stepAnim(now) {
    const seg = anim.segs[anim.i];
    const u = clamp((now - anim.t0) / 1000 / seg.dur);
        cam.z = lerp(cam.z, 1.0, 0.05); // back to full pace
    if (u > 0 && !seg.flashed) {
      seg.flashed = true;
      if (seg.label && !['THROW', 'KICK', 'SCRUM'].includes(seg.label)) flash(seg.label, /INTERCEPT|KNOCK|CHARGED|HELD|TOUCH|JACKAL|ISOLATED|CLEARED|DEAD/.test(seg.label) ? 'bad' : seg.kind === 'try' ? '' : 'good');
      if (seg.kind === 'kick') beep(300, 0.08, 'triangle', 0.08);
      if (seg.kind === 'tackle') { shake = 6; beep(90, 0.12, 'square', 0.06); }
    }
    const e = seg.kind === 'kick' ? u : ease(u);
    const bx = lerp(seg.from.x, seg.to.x, e), by = lerp(seg.from.y, seg.to.y, e);
    ball.x = bx; ball.y = by;
    ball.h = seg.kind === 'kick' ? Math.sin(Math.PI * u) * Math.min(18, 4 + Math.hypot(seg.to.x - seg.from.x, seg.to.y - seg.from.y) * 0.35) : seg.kind === 'pass' ? Math.sin(Math.PI * u) * 1.2 : 0;
    // carrier: nearest attacker runs with the ball
    if (seg.kind === 'run' || seg.kind === 'pass' || seg.kind === 'try') {
      if (seg.carrier == null) seg.carrier = nearest(players.att, seg.to);
      if (seg.kind !== 'pass' || u > 0.95) { const c = players.att[seg.carrier]; c.x = bx; c.y = by; }
    }
    // everybody drifts with play; defenders hunt the ball
    const dt = 1 / 60;
    players.att.forEach((p, i) => { if (seg.carrier !== i) { p.x += (ball.x - 3 - p.x) * 0.012; p.y += (ball.y - p.y) * 0.004; } });
    players.def.forEach((p) => {
      const dx = ball.x - p.x, dy = ball.y - p.y, d = Math.hypot(dx, dy) || 1;
      const sp = d < 25 ? 9 : 3;
      p.x += (dx / d) * sp * dt; p.y += (dy / d) * sp * dt;
    });
    if (u >= 1) {
      anim.i++;
      anim.t0 = now;
      if (anim.i >= anim.segs.length) {
        mode = 'hold';
        holdUntil = now + 500;
        updateHud();
      }
    }
  }
  function nearest(arr, pt) {
    let bi = 0, bd = 1e9;
    arr.forEach((p, i) => { const d = Math.hypot(p.x - pt.x, p.y - pt.y); if (d < bd && i !== 0) { bd = d; bi = i; } });
    return bi;
  }

  // ---------- drawing ----------
  function toScreen(x, y) {
    const ppm = PPM * cam.z;
    return [Math.round(VW / 2 + (x - cam.x) * ppm), Math.round(VH / 2 + (y - cam.y) * ppm)];
  }
  function draw(now) {
    // camera follows the ball
    const ppm = PPM * cam.z;
    const halfW = VW / 2 / ppm, halfH = VH / 2 / ppm;
    let fx = ball.x + 4, fy = ball.y;
    if ((mode === 'decide' || mode === 'enter') && S && S.decision && S.decision.ctx) {
      const c = S.decision.ctx;
      fx = c.x + 3;
      fy = c.openDir ? c.y + c.openDir * 10 : (c.y != null ? c.y : 35); // look towards the open side
    }
    const tx = clamp(fx, -12 + halfW, 112 - halfW);
    const ty = halfH * 2 >= 74 ? 35 : clamp(fy, -2 + halfH, 72 - halfH);
    cam.x = lerp(cam.x, tx, 0.1); cam.y = lerp(cam.y, ty, 0.1);
    const sx = shake ? (Math.random() - 0.5) * shake : 0, sy = shake ? (Math.random() - 0.5) * shake : 0;
    shake = Math.max(0, shake - 0.5);
    g.save();
    g.translate(sx, sy);
    g.fillStyle = '#1d4f26'; g.fillRect(-10, -10, VW + 20, VH + 20);
    drawPitch(ppm);
    drawPlayers(ppm);
    drawBall(ppm);
    g.restore();
    // slow-mo treatment
    if (mode === 'decide' || mode === 'enter') {
      g.fillStyle = 'rgba(0,0,0,0.12)';
      for (let yy = 0; yy < VH; yy += 3) g.fillRect(0, yy, VW, 1);
      const grd = g.createRadialGradient(VW / 2, VH / 2, VH * 0.3, VW / 2, VH / 2, VW * 0.65);
      grd.addColorStop(0, 'rgba(0,0,0,0)'); grd.addColorStop(1, 'rgba(0,0,0,0.55)');
      g.fillStyle = grd; g.fillRect(0, 0, VW, VH);
      g.font = '8px "Press Start 2P", monospace';
      g.fillStyle = COL.gold;
      g.fillText('SLOW-MO', 10, 18);
      if (paused) return;
    }
  }

  function drawPitch(ppm) {
    // grass stripes every 5m, in-goals 10m
    for (let m = -10; m < 110; m += 5) {
      const [x0, y0] = toScreen(m, 0), [x1, y1] = toScreen(m + 5, 70);
      g.fillStyle = m < 0 || m >= 100 ? COL.ingoal : (Math.floor(m / 5) % 2 ? COL.grassA : COL.grassB);
      g.fillRect(x0, y0, x1 - x0 + 1, y1 - y0);
    }
    g.fillStyle = COL.line;
    const vline = (m, dashed) => {
      const [x, y0] = toScreen(m, 0), [, y1] = toScreen(m, 70);
      if (!dashed) g.fillRect(x, y0, 2, y1 - y0);
      else for (let yy = y0; yy < y1; yy += 10) g.fillRect(x, yy, 1, 5);
    };
    [0, 22, 50, 78, 100].forEach((m) => vline(m));
    [40, 60, 5, 95].forEach((m) => vline(m, true));
    vline(-10); vline(110);
    const hline = (yy, dashed) => {
      const [x0, y] = toScreen(-10, yy), [x1] = toScreen(110, yy);
      if (!dashed) g.fillRect(x0, y, x1 - x0, 2);
      else for (let m = 0; m <= 100; m += 5) { const [x] = toScreen(m, yy); g.fillRect(x - 2, y, 4, 1); }
    };
    hline(0); hline(70);
    [5, 15, 55, 65].forEach((yy) => hline(yy, true));
    // posts
    [0, 100].forEach((m) => {
      const [x, y0] = toScreen(m, 32.2), [, y1] = toScreen(m, 37.8);
      g.fillStyle = '#fff';
      g.fillRect(x - 1, y0, 4, y1 - y0);
      g.fillRect(x - 2, y0 - 2, 6, 4); g.fillRect(x - 2, y1 - 2, 6, 4);
    });
    // labels
    g.font = '8px "Press Start 2P", monospace';
    g.fillStyle = 'rgba(232,242,224,0.35)';
    [[22, '22'], [50, '50'], [78, '22']].forEach(([m, t]) => { const [x, y] = toScreen(m, 2.5); g.fillText(t, x + 4, y + 8); });
    // attacking arrow
    const [ax, ay] = toScreen(104, 35);
    g.fillStyle = 'rgba(255,210,63,0.35)';
    g.fillText('>>', ax - 6, ay + 4);
  }

  function drawPlayers(ppm) {
    const sz = Math.max(4, Math.round(ppm * 0.9));
    const one = (p, col, dark) => {
      const [x, y] = toScreen(p.x, p.y);
      g.fillStyle = COL.shadow; g.fillRect(x - sz / 2 + 1, y - sz / 2 + 2, sz, sz);
      g.fillStyle = dark; g.fillRect(x - sz / 2 - 1, y - sz / 2 - 1, sz + 2, sz + 2);
      g.fillStyle = col; g.fillRect(x - sz / 2, y - sz / 2, sz, sz);
      if (p.label && cam.z > 1.25) {
        g.font = '8px "Press Start 2P", monospace';
        g.fillStyle = '#000'; g.fillText(p.label, x - 3, y - sz / 2 - 3);
        g.fillStyle = COL.gold; g.fillText(p.label, x - 4, y - sz / 2 - 4);
      }
    };
    players.def.forEach((p) => one(p, COL.them, COL.themDark));
    players.att.forEach((p) => one(p, COL.us, COL.usDark));
  }

  function drawBall(ppm) {
    const [x, y] = toScreen(ball.x, ball.y);
    const lift = Math.round(ball.h * ppm * 0.6);
    g.fillStyle = COL.shadow; g.fillRect(x - 2, y, 5, 2);
    g.fillStyle = '#fff'; g.fillRect(x - 3, y - 2 - lift, 7, 5);
    g.fillStyle = COL.ball; g.fillRect(x - 2, y - 1 - lift, 5, 3);
  }

  // ---------- full time ----------
  function fullTime() {
    mode = 'idle';
    const st = S.stats;
    const won = S.score.us > S.score.them, drew = S.score.us === S.score.them;
    $('ftScore').innerHTML = '<span class="u">' + S.teams.us + ' ' + S.score.us + '</span> - <span class="t">' + S.score.them + ' ' + S.teams.them + '</span>';
    const avg = st.decisions ? st.decisionTime / st.decisions : 0;
    let verdict = won ? 'WIN! ' : drew ? 'DRAW. ' : 'DEFEAT. ';
    if (st.timeouts > 2) verdict += 'Too many "use it" calls — you are bleeding possession.';
    else if (st.turnovers > st.tries * 3 + 4) verdict += 'Too loose. Earn the right to go wide.';
    else if (st.lineBreaks < 2) verdict += 'Not enough line breaks. Hit them before they reset.';
    else verdict += 'Smart rugby. The 9 and the 5 ran the show.';
    $('ftVerdict').textContent = verdict;
    const rows = [
      ['Tries', st.tries], ['Conversions', st.conversions], ['Penalty goals', st.penGoals], ['Drop goals', st.dropGoals],
      ['Line breaks', st.lineBreaks], ['Phases played', st.phases], ['Longest phase run', st.maxPhases],
      ['Penalties won', st.pensWon], ['Penalties conceded', st.pensConceded], ['Turnovers lost', st.turnovers],
      ['Lineouts won', st.lineoutsWon + '/' + (st.lineoutsWon + st.lineoutsLost)], ['"Use it" timeouts', st.timeouts],
      ['Avg decision time', avg.toFixed(1) + 's'], ['Rival tries', st.oppTries],
    ];
    $('ftStats').innerHTML = rows.map((r) => '<tr><td>' + r[0] + '</td><td>' + r[1] + '</td></tr>').join('');
    setTimeout(() => show('ft'), 1200);
  }

  // ---------- input ----------
  function togglePause() {
    if (!S || !$('match').classList.contains('active') || mode !== 'decide') return;
    if (!paused) { paused = true; pausedAt = performance.now(); }
    else { decStart += performance.now() - pausedAt; paused = false; }
    $('pausedOverlay').classList.toggle('show', paused);
  }
  window.addEventListener('keydown', (e) => {
    if (e.key === 'p' || e.key === 'P' || e.key === 'Escape') return togglePause();
    const n = parseInt(e.key, 10);
    if (n >= 1 && n <= 5 && S && S.decision && S.decision.options[n - 1]) choose(S.decision.options[n - 1].id);
  });
  $('pausedOverlay').onclick = togglePause;

  requestAnimationFrame(frame);
  // test hook
  window.__game = { get state() { return S; }, get mode() { return mode; }, choose };
})();
