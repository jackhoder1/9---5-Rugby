/* 9-5 Rugby — renderer, time control and input. Rules live in sim.js / match.js. */
(function () {
  'use strict';
  const { Sim, Match, Plays } = window;
  const $ = (id) => document.getElementById(id);
  const cv = $('cv'), g = cv.getContext('2d');
  const VW = cv.width, VH = cv.height;
  const PPM = 9.4; // pixels per metre at zoom 1 — the full width of the pitch fits
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const COL = {
    grassA: '#2f7a3a', grassB: '#2a6f35', ingoal: '#276a31', line: '#e8f2e0',
    us: '#3d7bff', usDark: '#122a73', them: '#e5483b', themDark: '#6e140d',
    gold: '#ffd23f', ball: '#c47a2c',
  };
  const KEYS = { q: 'passL_pop', a: 'passL_mid', z: 'passL_wide', w: 'run', ' ': 'run', e: 'passR_pop', d: 'passR_mid', c: 'passR_wide', 1: 'pick_L', 2: 'pick_R', 3: 'kpass_L', 4: 'kpass_R', x: 'contact', g: 'grubber', b: 'box', f: 'k5022', r: 'drop', t: 'touch', m: 'mark', s: 'set', k: 'kick', h: 'chip', j: 'burst', shift: 'burst', o: 'offload' };
  const DKEYS = { q: 'd_passive', w: 'd_balanced', e: 'd_aggressive', a: 'd_compete', s: 'd_fan', z: 'd_up', x: 'd_down', c: 'd_bf1', v: 'd_bf2', 5: 't_chop', 6: 't_smash', 7: 't_choke', 8: 't_jackal', 1: 'o_shoot', 2: 'o_cruck', 3: 'o_charge', 4: 'o_mark' };
  const QUEUEABLE = ['passL_pop', 'passL_mid', 'passL_wide', 'run', 'contact', 'passR_pop', 'passR_mid', 'passR_wide', 'burst', 'offload', 'kick', 'chip', 'grubber', 'kpass_L', 'kpass_R'];
  const DEF = () => !!(M && M.w.userDefending);

  // ---------- settings / screens ----------
  const settings = { length: 'standard', opp: 0.5, think: 0.04, sound: true, live: true };
  function show(id) { document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id)); }
  $('btnHow').onclick = () => show('how');
  $('btnBack').onclick = () => show('title');
  $('btnMenu').onclick = () => show('title');
  $('btnPlay').onclick = startMatch;
  $('btnAgain').onclick = startMatch;

  // ---------- sound ----------
  let actx = null;
  function beep(freq, dur, type = 'square', vol = 0.05) {
    if (!settings.sound) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const o = actx.createOscillator(), v = actx.createGain();
      o.type = type; o.frequency.value = freq;
      v.gain.setValueAtTime(vol, actx.currentTime);
      v.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + dur);
      o.connect(v); v.connect(actx.destination); o.start(); o.stop(actx.currentTime + dur);
    } catch (e) { /* no audio */ }
  }
  const whistle = () => { beep(2400, 0.12, 'sine', 0.06); setTimeout(() => beep(2600, 0.35, 'sine', 0.06), 130); };

  // ---------- state ----------
  let M = null;
  let scale = 1;           // current time scale (eases towards target)
  let paused = false;
  let holdUntil = 0;       // real-time hold before advancing a dead ball
  let cam = { x: 50, y: 35, z: 1.0 };
  let hoverId = null;
  let bookOpen = false, bookTab = 'plays', bookSel = null, bookHover = null;
  let aiming = false, aimPt = null; // Kick: aim with the cursor
  // Defence focus: hold SPACE (or the FOCUS button) to slow the game; drains a bar that refills
  const FOCUS_DRAIN = 28, FOCUS_REGEN = 7; // per real second (full bar ≈ 3.6s of focus, ≈ 14s to refill)
  let focus = 100, focusHeld = false;
  const arrows = { up: false, down: false, left: false, right: false };
  const downAt = { up: 0, down: 0, left: 0, right: 0, space: 0 };
  const TAP_MS = 180; // shorter than this = a tap (switch player); longer = hold (move / focus)
  let ctrlId = null, spaceDown = false;
  const heldLong = (k) => arrows[k] && performance.now() - downAt[k] >= TAP_MS;
  // switch to the next defender along the line (← = next one up the screen, → = next one down)
  function switchNeighbour(dir) {
    const w = M.w, cur = w.players[ctrlId];
    const line = w.D.filter((p) => p.ground <= 0 && !p.bound && !p.lock).sort((a, b) => a.y - b.y);
    if (!line.length) return;
    let i = cur ? line.indexOf(cur) : -1;
    if (i < 0) { const sug = Sim.pickControl(w, null); i = line.findIndex((p) => p.id === sug); }
    const n = line[Math.max(0, Math.min(line.length - 1, i + dir))];
    if (n) { ctrlId = n.id; beep(620, 0.03); }
  }
  const focusing = () => focusHeld && focus > 0 && DEF() && !M.panel && !M.next;
  let drawRuns = {};       // id -> [[x,y]]
  let drag = null;
  let panelOpenedAt = 0;
  let lastPendingKey = '';

  function loadSaved() { try { return JSON.parse(localStorage.getItem('95rugby.plays') || '[]'); } catch (e) { return []; } }
  function savePlays(list) { try { localStorage.setItem('95rugby.plays', JSON.stringify(list)); } catch (e) { /* ignore */ } }

  function startMatch() {
    settings.length = $('optLength').value;
    settings.opp = +$('optOpp').value;
    settings.think = +$('optThink').value;
    settings.sound = $('optSound').checked;
    settings.live = $('optDef').value === 'live';
    M = Match.create({ oppStrength: settings.opp, length: settings.length, liveDefence: settings.live });
    focus = 100; focusHeld = false;
    M.teams.us = 'NINE-FIVE';
    $('feed').innerHTML = '';
    closeBook();
    show('match');
    whistle();
    cam = { x: 50, y: 35, z: 1.0 };
    scale = 1;
  }

  // ---------- events ----------
  let evQueue = [], evNext = 0;
  function pumpEvents(now) {
    while (M.events.length) evQueue.push(M.events.shift());
    if (!evQueue.length || now < evNext) return;
    const e = evQueue.shift();
    const div = document.createElement('div');
    div.className = e.tone; div.textContent = e.text;
    const feed = $('feed'); feed.appendChild(div);
    while (feed.children.length > 4) feed.removeChild(feed.firstChild);
    const t = e.text;
    if (e.tone === 'score') { flash(/DROP/.test(t) ? 'DROP GOAL!' : /PENALTY TRY/.test(t) ? 'PENALTY TRY!' : /Penalty goal/.test(t) ? 'GOAL!' : /TRY/.test(t) ? 'TRY!' : '', ''); beep(523, 0.1); setTimeout(() => beep(784, 0.2), 110); }
    else if (e.tone === 'oppscore') beep(160, 0.25, 'sawtooth', 0.04);
    else if (e.tone === 'whistle') { whistle(); if (/TIME/.test(t)) flash(t.split('  ')[0], ''); }
    else if (/LINE BREAK/.test(t)) flash('LINE BREAK!', 'good');
    else if (/INTERCEPT|KNOCK-ON|JACKAL|STOLEN|CHARGED/.test(t)) flash(t.match(/INTERCEPT|KNOCK-ON|JACKAL|STOLEN|CHARGED/)[0] + '!', 'bad');
    else if (/PENALTY to you|50:22|TURNOVER|ADVANTAGE/.test(t)) flash(t.match(/PENALTY|50:22|TURNOVER|ADVANTAGE/)[0] + (/ADVANTAGE/.test(t) ? '' : '!'), 'good');
    else if (/PENALTY against/.test(t)) flash('PENALTY', 'bad');
    evNext = now + (e.tone === 'score' || e.tone === 'whistle' ? 900 : 380);
  }
  function flash(text, kind) {
    if (!text) return;
    const f = $('flash'); f.className = ''; void f.offsetWidth;
    f.textContent = text; f.className = 'show ' + (kind || '');
  }

  // ---------- HUD / chips / buttons ----------
  function updateHud() {
    $('usScore').textContent = M.score.us; $('themScore').textContent = M.score.them;
    $('clock').textContent = Math.min(99, Math.floor(M.clock / 60)) + "'";
    $('halfLbl').textContent = M.half === 1 ? '1ST HALF' : '2ND HALF';
    $('clock').parentElement.classList.toggle('red', M.clock >= (M.half === 1 ? Match.HALF : Match.HALF * 2));
  }
  function chip(cls, k, v) { return '<span class="' + cls + '">' + k + ' <b>' + v + '</b></span>'; }
  function updateChips() {
    const w = M.w;
    let h = '';
    if (w.mode !== 'idle' && w.userDefending) {
      const D = w.dcall;
      h += chip('r', 'YOU ARE', 'DEFENDING');
      h += chip(D.aggr === 'aggressive' ? 'r' : 'y', 'AGGRESSION', (D.aggr || 'balanced').toUpperCase());
      h += chip(D.compete ? 'y' : '', 'RUCK', D.compete ? 'COMPETE' : 'FAN OUT');
      h += chip('', 'DEEP', D.bf || 'AUTO');
      if (D.shift) h += chip('', 'SHIFT', D.shift < 0 ? '↑' : '↓');
      if (w.markCall) h += chip('g', 'MARK', 'CALLED');
      h += chip(D.tackle ? 'y' : 'r', 'TACKLE', D.tackle ? D.tackle.toUpperCase() : 'NOT SET');
      h += chip('', 'THEIR PHASE', w.phase);
      h += chip('', 'TACKLES', w.stats.dTackles + ' MADE / ' + w.stats.dMissed + ' MISSED');
      const off = w.A.filter((p) => p.ground <= 0 && w.ruck && p.x > w.ruck.x + 1).length;
      void off;
    } else if (w.mode !== 'idle') {
      h += chip(w.opp.sys === 'rush' ? 'y' : '', 'DEFENCE', Sim.DEF_SYSTEMS[w.opp.sys].name);
      h += chip('', 'PHASE', w.phase);
      if (w.lastRuckSpeed) { const rs = w.lastRuckSpeed; h += chip(rs < 3 ? 'g' : rs < 5 ? 'y' : 'r', 'RUCK', rs.toFixed(1) + 's ' + (rs < 3 ? 'QUICK' : rs < 5 ? 'OK' : 'SLOW')); }
      h += chip(w.fatigue > 0.6 ? 'r' : w.fatigue > 0.3 ? 'y' : 'g', 'FORWARDS', w.fatigue > 0.6 ? 'GASSED' : w.fatigue > 0.3 ? 'BLOWING' : 'FRESH');
      const off = w.D.filter((p) => p.retreat && p.ground <= 0).length;
      if (off && (w.mode === 'ruck' || w.pending)) h += chip('g', 'OFFSIDE / RETREATING', off);
      if (w.pending && w.pending.kind === 'ruck' && w.ruck && w.ruck.useItAt) h += chip('y', 'USE IT', Math.max(0, w.ruck.useItAt - w.t).toFixed(1) + 's');
      if (w.advantage) h += chip('g', 'ADVANTAGE', 'PLAYING ON');
    }
    $('chips').innerHTML = h;
  }

  let lastOpts = null;
  function markAvailable() {
    const w = M.w, h = Sim.holder(w);
    return !!(w.pending && w.pending.kind === 'gather' && h && h.x <= 22 && !M.panel);
  }
  function queueState() {
    const w = M.w, b = w.ball;
    return !w.userDefending && b.state === 'air' && b.air.kind === 'pass' && !b.air.scripted && w.players[b.air.target].team === 'A' && !M.panel && !M.next;
  }
  function updateDefButtons() {
    const w = M.w, D = w.dcall, dp = w.dpending;
    const ok = !M.panel && !M.next && w.mode !== 'idle' && w.mode !== 'stopped';
    const once = Sim.defOptions(w);
    const f = focusing();
    $('dbar').classList.toggle('ask', !!dp);
    $('dbar').classList.toggle('focusing', f);
    $('focusFill').style.transform = 'scaleX(' + (focus / 100).toFixed(3) + ')';
    $('focusBox').classList.toggle('low', focus < 25);
    document.querySelectorAll('#dbar button').forEach((b) => {
      const id = b.dataset.id;
      if (!id) return;
      const on = ok && (id.startsWith('o_') ? !!once[id] && f : true);
      b.classList.toggle('on', on); b.classList.toggle('off', !on);
      const sel = id === 'd_' + (D.aggr || 'balanced') || (id === 'd_compete' && D.compete) || (id === 'd_fan' && !D.compete) ||
        (id === 'd_up' && D.shift === -1) || (id === 'd_down' && D.shift === 1) || (id === 'd_bf1' && D.bf === 1) || (id === 'd_bf2' && D.bf === 2) ||
        id === 't_' + D.tackle || (id === 'o_mark' && w.markCall);
      b.classList.toggle('sel', !!sel);
      const asked = dp && dp.kind === 'dtackle' && /^t_/.test(id);
      b.style.borderColor = asked ? 'var(--gold)' : '';
    });
  }
  function updateButtons() {
    const def = DEF();
    $('bar').classList.toggle('hidden', def);
    $('dbar').classList.toggle('hidden', !def);
    if (def) { lastOpts = null; return updateDefButtons(); }
    const ready = !M.panel && !M.next && !bookOpen;
    const o = ready ? Sim.options(M.w) : null;
    const q = ready && queueState();
    const live = ready && (!!M.w.pending || Object.values(o).some((x) => x.ok));
    lastOpts = o;
    $('bar').classList.toggle('live', !!M.w.pending);
    document.querySelectorAll('#bar button').forEach((b) => {
      const id = b.dataset.id;
      let ok = live && (id === 'mark' ? markAvailable() : o[id] && o[id].ok);
      if (q && QUEUEABLE.includes(id)) ok = true;
      b.classList.toggle('on', !!ok); b.classList.toggle('off', !ok);
      b.classList.toggle('queued', !!(M.w.queued === id && q));
      if (id === 'drop' && o && o.drop.ok) b.firstChild.textContent = 'DROP ' + Math.round(o.drop.pct * 100) + '%';
      else if (id === 'drop') b.firstChild.textContent = 'DROP GOAL';
      if (id === 'touch' && o && o.touch.ok && o.touch.end) b.firstChild.textContent = 'KICK DEAD';
      else if (id === 'touch') b.firstChild.textContent = 'KICK TO TOUCH';
    });
  }
  function press(id) {
    if (!M || paused) return;
    if (DEF()) {
      if (M.panel || M.next) return;
      if (id.startsWith('o_') && !focusing()) { flash('HOLD SPACE TO FOCUS', 'bad'); return; }
      if (Sim.defCall(M.w, id)) beep(660, 0.05);
      return;
    }
    if (id === 'set') { if (bookOpen) closeBook(); else openBook(); return; }
    if (bookOpen || M.panel || M.next) return;
    if (!M.w.pending && queueState() && QUEUEABLE.includes(id)) { M.w.queued = M.w.queued === id ? null : id; beep(520, 0.04); return; }
    if (id === 'mark') { if (markAvailable()) { Match.callMark(M); beep(700, 0.06); } return; }
    const o = Sim.options(M.w)[id];
    if (!o || !o.ok) return;
    if (id === 'kick') {
      if (!aiming) { aiming = true; aimPt = aimPt || { x: o.to.x, y: o.to.y }; beep(520, 0.04); return; }
      return fireKick(null); // K again = kick to the default spot
    }
    if (Object.keys(drawRuns).length) { Sim.setRuns(M.w, drawRuns); drawRuns = {}; }
    aiming = false;
    if (Match.act(M, id)) { beep(660, 0.05); hoverId = null; }
  }
  function fireKick(pt) {
    aiming = false;
    if (Object.keys(drawRuns).length) { Sim.setRuns(M.w, drawRuns); drawRuns = {}; }
    if (Match.act(M, 'kick', pt)) beep(660, 0.05);
    aimPt = null;
  }
  document.querySelectorAll('#bar button, #dbar button').forEach((b) => {
    b.addEventListener('click', () => press(b.dataset.id));
    b.addEventListener('mouseenter', () => (hoverId = b.dataset.id));
    b.addEventListener('mouseleave', () => { if (hoverId === b.dataset.id) hoverId = null; });
  });

  // ---------- call card (set pieces / penalties) ----------
  let shownPanel = null;
  function renderPanel() {
    const P = M.panel;
    const card = $('callCard');
    if (P === shownPanel) {
      if (P) P.options.forEach((o, i) => { if (o.expires) { const el = $('callOpts').children[i]; el.classList.toggle('off', (performance.now() - panelOpenedAt) / 1000 > o.expires); } });
      return;
    }
    shownPanel = P;
    if (!P) { card.classList.add('hidden'); return; }
    panelOpenedAt = performance.now();
    card.classList.remove('hidden');
    $('callTitle').textContent = P.title;
    $('callChips').innerHTML = (P.chips || []).map((c) => '<span>' + c[0] + ' <b>' + c[1] + '</b></span>').join('');
    const box = $('callOpts'); box.innerHTML = '';
    P.options.forEach((o, i) => {
      const b = document.createElement('button');
      b.className = 'copt' + (o.ok === false ? ' off' : '');
      b.innerHTML = '<span><span class="k">' + (i + 1) + '</span> ' + o.label + (o.pct != null ? ' <span class="pct">' + Math.round(o.pct * 100) + '%</span>' : '') + '</span><span class="d">' + o.desc + '</span>';
      b.onclick = () => choosePanel(i);
      box.appendChild(b);
    });
  }
  function choosePanel(i) {
    const P = M.panel; if (!P) return;
    const o = P.options[i]; if (!o || o.ok === false) return;
    if (o.expires && (performance.now() - panelOpenedAt) / 1000 > o.expires) return;
    beep(660, 0.05);
    Match.choosePanel(M, o.id);
  }

  // ---------- playbook (S) ----------
  function allPlays() { return Plays.PLAYS.concat(loadSaved()); }
  function openBook() {
    const o = M.w.pending && Sim.options(M.w);
    if (!o || !o.set.ok || M.panel) return;
    bookOpen = true; bookSel = null;
    $('book').classList.remove('hidden');
    renderBook();
  }
  function closeBook() { bookOpen = false; drag = null; bookHover = null; $('book').classList.add('hidden'); }
  function renderBook() {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.dataset.tab === bookTab));
    $('tabPlays').classList.toggle('hidden', bookTab !== 'plays');
    $('tabDraw').classList.toggle('hidden', bookTab !== 'draw');
    const list = $('playList'); list.innerHTML = '';
    allPlays().forEach((p, i) => {
      const b = document.createElement('button');
      b.className = 'copt' + (bookSel === i ? ' sel' : '');
      b.innerHTML = '<span><span class="k">' + (i + 1) + '</span> ' + p.name + '</span>';
      b.onclick = () => { bookSel = i; renderBook(); };
      b.onmouseenter = () => { bookHover = i; showPlayDesc(); };
      b.onmouseleave = () => { if (bookHover === i) { bookHover = null; showPlayDesc(); } };
      b.ondblclick = () => { bookSel = i; runSelected(); };
      list.appendChild(b);
    });
    $('btnRunPlay').disabled = bookSel == null;
    showPlayDesc();
  }
  function showPlayDesc() {
    const sp = allPlays()[bookHover != null ? bookHover : bookSel];
    $('playDesc').textContent = sp ? sp.name + ' — ' + (sp.desc || 'Your drawn play: runner lines only.') : 'Hover a play to preview it on the pitch. Click to select, Enter / double-click to run.';
  }
  function runSelected() {
    const p = allPlays()[bookSel]; if (!p) return;
    closeBook();
    if (Object.keys(drawRuns).length) { Sim.setRuns(M.w, drawRuns); drawRuns = {}; }
    Sim.applyPlay(M.w, p);
    M.stats.decisions++;
    beep(660, 0.05);
  }
  document.querySelectorAll('.tab').forEach((t) => (t.onclick = () => { bookTab = t.dataset.tab; renderBook(); }));
  $('btnRunPlay').onclick = runSelected;
  $('btnUseRuns').onclick = () => { closeBook(); };
  $('btnClearRuns').onclick = () => { drawRuns = {}; };
  $('btnSaveRuns').onclick = () => {
    const h = Sim.holder(M.w); if (!h || !Object.keys(drawRuns).length) return;
    const runs = {};
    for (const id in drawRuns) {
      const p = M.w.players[id];
      runs[p.num] = drawRuns[id].map(([x, y]) => [+(x - (h.x + 1)).toFixed(1), +((y - h.y) * M.w.dir).toFixed(1)]);
    }
    const saved = loadSaved();
    saved.push({ id: 'my' + Date.now(), name: 'My Play ' + (saved.length + 1), desc: 'Drawn runner lines (' + Object.keys(runs).length + ' runners).', runs, steps: [] });
    savePlays(saved);
    flash('SAVED', 'good');
  };

  // drag-to-draw on the pitch
  function toWorld(ev) {
    const rc = cv.getBoundingClientRect();
    const sx = ((ev.clientX - rc.left) / rc.width) * VW, sy = ((ev.clientY - rc.top) / rc.height) * VH;
    const ppm = PPM * cam.z;
    const ux = cam.x + (sx - VW / 2) / ppm;
    return { x: DEF() ? 100 - ux : ux, y: cam.y + (sy - VH / 2) / ppm };
  }
  cv.addEventListener('pointermove', (ev) => { if (aiming) aimPt = toWorld(ev); });
  cv.addEventListener('contextmenu', (ev) => { if (aiming) { ev.preventDefault(); aiming = false; } });
  cv.addEventListener('pointerdown', (ev) => {
    if (M && M.kicking) { kickPointer(ev); kickPress(); return; }
    if (aiming) {
      if (ev.button === 2) { aiming = false; return; }
      const o = M && M.w && Sim.options(M.w).kick;
      if (!o || !o.ok) { aiming = false; return; }
      return fireKick(toWorld(ev));
    }
    if (!bookOpen || bookTab !== 'draw') return;
    const p = toWorld(ev), h = Sim.holder(M.w);
    let best = null, bd = 2.5;
    for (const a of M.w.A) { if (a === h) continue; const d = Math.hypot(a.x - p.x, a.y - p.y); if (d < bd) { bd = d; best = a; } }
    if (best) { drag = { id: best.id, x: p.x, y: p.y }; cv.setPointerCapture(ev.pointerId); }
  });
  cv.addEventListener('pointermove', (ev) => { if (drag) { const p = toWorld(ev); drag.x = p.x; drag.y = clamp(p.y, 1, 69); } });
  cv.addEventListener('pointerup', () => {
    if (!drag) return;
    const a = M.w.players[drag.id];
    if (Math.hypot(drag.x - a.x, drag.y - a.y) > 1.5) drawRuns[drag.id] = [[drag.x, drag.y]];
    drag = null;
  });

  // ---------- input ----------
  function togglePause() {
    if (!M || !$('match').classList.contains('active')) return;
    paused = !paused;
    $('pausedOverlay').classList.toggle('show', paused);
  }
  $('pausedOverlay').onclick = togglePause;
  window.addEventListener('keydown', (e) => {
    if (!M || !$('match').classList.contains('active')) return;
    const k = e.key.toLowerCase();
    if (k === 'p') return togglePause();
    if (k === 'escape') { if (aiming) aiming = false; else if (bookOpen) closeBook(); else togglePause(); return; }
    if (aiming && k === 'enter') return fireKick(aimPt);
    if (M.kicking) {
      e.preventDefault();
      if (k === ' ' || k === 'enter') { if (!e.repeat) kickPress(); }
      else if (k === 'arrowup' || k === 'w') Match.setKickBack(M, M.kicking.back + 1);
      else if (k === 'arrowdown' || k === 's') Match.setKickBack(M, M.kicking.back - 1);
      return;
    }
    if (M.panel && /^[1-6]$/.test(k)) return choosePanel(+k - 1);
    if (bookOpen && /^[1-9]$/.test(k)) { bookSel = +k - 1; renderBook(); return; }
    if (bookOpen && k === 'enter') return runSelected();
    if (DEF()) {
      // SPACE: tap = jump to the suggested defender, hold = focus (1-4 calls live while holding)
      if (k === ' ') { e.preventDefault(); if (!e.repeat) { spaceDown = true; downAt.space = performance.now(); } return; }
      const ak = { arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right' }[k];
      if (ak) { e.preventDefault(); if (!e.repeat) { arrows[ak] = true; downAt[ak] = performance.now(); } return; }
      if (DKEYS[k]) { e.preventDefault(); press(DKEYS[k]); }
      return;
    }
    if (KEYS[k]) { e.preventDefault(); press(KEYS[k]); }
  });

  window.addEventListener('keyup', (e) => {
    const now = performance.now();
    if (e.key === ' ') {
      if (spaceDown && now - downAt.space < TAP_MS && DEF() && M && M.w) { ctrlId = Sim.pickControl(M.w, null); beep(760, 0.03); }
      spaceDown = false; focusHeld = false;
    }
    const ak = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }[e.key];
    if (ak) {
      // a quick tap of ← / → switches player; a hold moves him
      if ((ak === 'left' || ak === 'right') && now - downAt[ak] < TAP_MS && DEF() && M) switchNeighbour(ak === 'left' ? -1 : 1);
      arrows[ak] = false;
    }
  });
  window.addEventListener('blur', () => { focusHeld = false; spaceDown = false; for (const a in arrows) arrows[a] = false; });
  // touch / mouse: press and hold the FOCUS box
  const fb = $('focusBox');
  fb.addEventListener('pointerdown', (e) => { e.preventDefault(); focusHeld = true; fb.setPointerCapture(e.pointerId); });
  fb.addEventListener('pointerup', () => { focusHeld = false; });
  fb.addEventListener('pointercancel', () => { focusHeld = false; });

  function drawCtrl(w, ppm) {
    const C = w.ctrl; if (!C || !w.userDefending) return;
    const sug = Sim.pickControl(w, null);
    if (sug != null && sug !== C.id) {
      const q = w.players[sug], [qx, qy] = S(q.x, q.y);
      g.strokeStyle = 'rgba(111,227,255,0.45)'; g.lineWidth = 2; g.setLineDash([4, 4]);
      g.beginPath(); g.arc(qx, qy, 14, 0, Math.PI * 2); g.stroke(); g.setLineDash([]);
    }
    const p = w.players[C.id]; if (!p) return;
    const [x, y] = S(p.x, p.y);
    g.strokeStyle = '#6fe3ff'; g.lineWidth = 3;
    g.beginPath(); g.arc(x, y, 16, 0, Math.PI * 2); g.stroke();
    g.font = '11px "Press Start 2P", monospace'; g.textAlign = 'center';
    const tag = (C.fwd > 0 ? (w.ball.state === 'air' && w.ball.air.kind === 'pass' ? 'SHOOT UP' : 'DRIVE') : C.fwd < 0 ? 'SAFE' : C.lat ? 'SHIFT' : 'YOU') + (w.focusing ? ' ★' : '');
    g.fillStyle = '#000'; g.fillText(tag, x + 1, y - 23); g.fillStyle = '#6fe3ff'; g.fillText(tag, x, y - 24);
    g.font = '9px "Press Start 2P", monospace'; g.fillStyle = 'rgba(111,227,255,0.85)';
    g.fillText('HOLD → DRIVE  ← SAFE  ↑↓ SHIFT · TAP ←→ SWITCH · TAP SPACE = NEAREST', x, y + 32);
    g.textAlign = 'start';
    if (Math.abs(w.lineShift || 0) > 0.5) {
      const [sx0, sy0] = S(w.Lx, 35 + w.lineShift * 2);
      void sx0; void sy0;
    }
  }

  // ---------- goal kicking ----------
  let kickT0 = 0, flightT0 = 0, meterPos = 0, flightTarget = null;
  function kickSpeed(K) { return 2.4 + Math.hypot(K.back, K.y - 35) / 18; } // longer kicks: faster meter
  function kickPress() {
    const K = M && M.kicking; if (!K) return;
    if (K.phase === 'aim') { K.phase = 'meter'; kickT0 = performance.now(); beep(500, 0.05); return; }
    if (K.phase === 'meter') { Match.strike(M, Math.abs(meterPos)); beep(220, 0.08, 'triangle', 0.08); }
  }
  function updateKick(now, rdt) {
    const K = M.kicking, card = $('kickCard');
    if (!K) { card.classList.add('hidden'); return; }
    card.classList.remove('hidden');
    card.classList.toggle('aim', K.phase === 'aim');
    // keep the card off the kicking line: tries near the bottom touchline put it at the top
    card.style.top = K.y > 42 ? '44px' : ''; card.style.bottom = K.y > 42 ? 'auto' : '';
    const p = Match.kickProb(M);
    $('kTitle').textContent = (K.type === 'conv' ? 'CONVERSION' : 'PENALTY KICK AT GOAL') + ' — ' + (K.phase === 'aim' ? 'PICK YOUR SPOT' : K.phase === 'meter' ? 'STRIKE IT' : '');
    $('kPct').textContent = Math.round(p * 100) + '%';
    $('kDist').textContent = Math.round(Math.hypot(K.back, K.y - 35)) + 'M';
    $('kClock').textContent = Math.max(0, Math.ceil(K.clock)) + 's';
    $('kHint').textContent = K.phase === 'aim'
      ? (K.type === 'conv' ? 'Slide along the line through where you scored' : 'Slide back from the mark') + ' — mouse or ↑/↓. Click or SPACE to start the run-up.'
      : K.phase === 'meter' ? 'Click or SPACE as the marker crosses the gold zone.' : '';
    if (K.phase === 'aim' || K.phase === 'meter') {
      K.clock -= rdt * 2; // 60 game seconds over ~30 real seconds
      if (K.clock <= 0) { Match.kickTimeout(M); flightT0 = 0; return; }
    }
    if (K.phase === 'meter') {
      meterPos = Math.sin(((now - kickT0) / 1000) * kickSpeed(K));
      $('kMark').style.left = (50 + meterPos * 48) + '%';
    }
    if (K.phase === 'flight') {
      const R = K.result, b = M.w.ball;
      if (!flightT0) {
        flightT0 = now;
        const sx = 100 - K.back;
        flightTarget = R.timeout ? null : R.charged ? { x: sx + 3, y: K.y, h: 0.5 }
          : R.made ? { x: 103, y: 35 + (Math.random() - 0.5) * 3.5, h: 6 }
          : R.short ? { x: 99, y: 35 + R.side * 1.5, h: 1.5 }
          : { x: 103, y: 35 + R.side * (3.6 + Math.random() * 3), h: 6 };
        b.fx = sx; b.fy = K.y;
      }
      const u = clamp((now - flightT0) / 1300);
      if (flightTarget) {
        b.state = 'tee';
        b.x = lerp(b.fx, flightTarget.x, u); b.y = lerp(b.fy, flightTarget.y, u);
        b.h = Math.sin(Math.PI * Math.min(1, u * 0.9 + 0.1)) * (6 + K.back * 0.25) * (u < 1 ? 1 : 0) + (u >= 1 ? flightTarget.h * 0 : 0);
      }
      if (u >= 1 && !K.flashed) { K.flashed = true; flash(R.made ? 'GOAL!' : R.charged ? 'CHARGED DOWN' : R.timeout ? 'SHOT CLOCK' : R.short ? 'SHORT' : 'WIDE', R.made ? '' : 'bad'); }
      if (now - flightT0 > 2300) { flightT0 = 0; Match.finishKick(M); scale = 1; }
    }
  }
  function drawKick(w) {
    const K = M.kicking; if (!K) return;
    // the kicking line (Law 8: through where the try was scored, parallel to touch)
    const [x0, y0] = S(100, K.y), [x1] = S(100 - 50, K.y);
    dashed(x0, y0, x1, y0, 'rgba(255,255,255,0.55)', 2, [8, 6]);
    for (let b = 5; b <= 50; b += 5) { const [tx, ty] = S(100 - b, K.y); g.fillStyle = 'rgba(255,255,255,0.5)'; g.fillRect(tx - 1, ty - 5, 2, 10); }
    const sx = 100 - K.back;
    if (K.phase === 'aim' || K.phase === 'meter') {
      // sight lines to each post show the angle you are kicking through
      const [kx, ky] = S(sx, K.y), [pa, pay] = S(100, 32.2), [, pby] = S(100, 37.8);
      g.fillStyle = 'rgba(255,210,63,0.18)'; g.beginPath(); g.moveTo(kx, ky); g.lineTo(pa, pay); g.lineTo(pa, pby); g.closePath(); g.fill();
      g.strokeStyle = COL.gold; g.lineWidth = 3; g.beginPath(); g.arc(kx, ky, 12, 0, Math.PI * 2); g.stroke();
      g.font = '14px "Press Start 2P", monospace'; g.fillStyle = COL.gold;
      g.fillText(Math.round(Match.kickProb(M) * 100) + '%', kx - 20, ky - 22);
    }
  }
  function kickPointer(ev) {
    const K = M && M.kicking; if (!K || K.phase !== 'aim') return;
    const p = toWorld(ev);
    Match.setKickBack(M, Math.round((100 - p.x) * 2) / 2);
  }
  cv.addEventListener('pointermove', kickPointer);
  cv.addEventListener('wheel', (ev) => { const K = M && M.kicking; if (K && K.phase === 'aim') { ev.preventDefault(); Match.setKickBack(M, K.back + (ev.deltaY > 0 ? 1 : -1)); } }, { passive: false });

  // ---------- fit the pitch to the window (no scrolling, whatever the browser) ----------
  let lastFit = '';
  function fitCanvas() {
    const match = $('match');
    if (!match.classList.contains('active')) return;
    const vis = (id) => { const e = $(id); return e && !e.classList.contains('hidden') ? e.getBoundingClientRect().height : 0; };
    const cs = getComputedStyle(match);
    const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const availH = Math.max(120, window.innerHeight - pad - vis('hud') - vis('book') - vis('bar') - vis('dbar') - 2);
    const availW = $('stage').clientWidth || window.innerWidth;
    const h = Math.floor(Math.min(availH, availW * 9 / 16));
    const key = h + 'x' + availW + 'x' + availH;
    if (key === lastFit) return;
    lastFit = key;
    $('stage').style.height = availH + 'px';
    cv.style.height = h + 'px';
    cv.style.width = Math.floor(h * 16 / 9) + 'px';
  }
  window.addEventListener('resize', () => { lastFit = ''; fitCanvas(); });

  // ---------- main loop ----------
  let lastT = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    const rdt = Math.min(0.05, (now - lastT) / 1000); lastT = now;
    if (!M || !$('match').classList.contains('active')) return;
    fitCanvas();
    pumpEvents(now);
    if (!paused) updateKick(now, rdt);
    if (!paused) {
      const w = M.w;
      let target = 1;
      if (aiming && !Sim.options(w).kick.ok) aiming = false;
      // on defence you always control the defender nearest the ball with the arrows (screen directions:
      // the attack comes from the right, so → = drive at them, ← = back off, ↑/↓ = slide, line shifts with you)
      if (spaceDown && performance.now() - downAt.space >= TAP_MS && !focusHeld && focus > 0) focusHeld = true;
      if (w.userDefending) {
        ctrlId = Sim.pickControl(w, ctrlId);
        w.ctrl = ctrlId == null ? null : { id: ctrlId, fwd: (heldLong('right') ? 1 : 0) - (heldLong('left') ? 1 : 0), lat: (arrows.down ? 1 : 0) - (arrows.up ? 1 : 0) };
      } else { w.ctrl = null; ctrlId = null; }
      // focus (hold Space) is an edge: slow-mo, 1-4 calls, and your man reads it better
      w.focusing = focusing();
      if (w.focusing) {
        focus = Math.max(0, focus - FOCUS_DRAIN * rdt);
        if (focus <= 0) { focusHeld = false; flash('OUT OF FOCUS', 'bad'); }
      } else focus = Math.min(100, focus + FOCUS_REGEN * rdt * (M.next || M.panel ? 2 : 1));
      if (M.panel || M.next || bookOpen || aiming) target = 0;
      else if (w.userDefending) target = focusing() ? (settings.think === 0 ? 0.08 : 0.22) : 1; // defence: you choose when to slow it
      else if (w.pending && !w.userDefending) { target = settings.think; if (w.pending.kind === 'contact') scale = Math.min(scale, 0.2); } // the hit is close: brake hard
      // ease into slow-mo, snap back out quickly once you have chosen
      const k = target < scale ? 1 - Math.exp(-rdt * 9) : 1 - Math.exp(-rdt * 6);
      scale = lerp(scale, target, k);
      if (Math.abs(scale - target) < 0.002) scale = target;
      let gdt = rdt * scale;
      while (gdt > 0) { const d = Math.min(gdt, 1 / 60); Match.update(M, d); gdt -= d; if (M.next || M.panel) break; }
      if (M.next) {
        if (!holdUntil) holdUntil = now + 1100;
        if (now >= holdUntil && !evQueue.length && !M.events.length) { holdUntil = 0; Match.advance(M); scale = 1; }
      }
      if (M.over && !evQueue.length && !M.events.length) return fullTime();
      // a new decision: chime once
      const pk = w.dpending ? w.dpending.kind + w.dpending.t.toFixed(2) : w.pending && !w.userDefending ? w.pending.kind + w.pending.t.toFixed(2) : '';
      if (pk && pk !== lastPendingKey) beep(990, 0.04, 'triangle', 0.03);
      lastPendingKey = pk;
    }
    renderPanel();
    updateButtons();
    updateHud();
    updateChips();
    draw(now);
  }

  // ---------- drawing ----------
  // Sim coordinates -> screen. When you defend, the sim's attacking team is the rival,
  // so the picture is mirrored to keep YOUR try line on the left.
  function S(x, y) { const ppm = PPM * cam.z; const ux = DEF() ? 100 - x : x; return [VW / 2 + (ux - cam.x) * ppm, VH / 2 + (y - cam.y) * ppm]; }
  function draw() {
    const w = M.w;
    const slow = 1 - clamp(scale);
    const zTarget = 1.0 + slow * 0.05;
    cam.z = lerp(cam.z, zTarget, 0.08);
    const ppm = PPM * cam.z;
    const halfW = VW / 2 / ppm, halfH = VH / 2 / ppm;
    let fx = (w.userDefending ? 100 - w.ball.x - 6 : w.ball.x + 6), fy = w.ball.y;
    if (M.kicking) { fx = 100 - M.kicking.back / 2 + 4; fy = 35; }
    cam.x = lerp(cam.x, clamp(fx, -12 + halfW, 112 - halfW), 0.06);
    cam.y = lerp(cam.y, halfH * 2 >= 74 ? 35 : clamp(fy, -2 + halfH, 72 - halfH), 0.06);
    g.fillStyle = '#1d4f26'; g.fillRect(0, 0, VW, VH);
    drawPitch();
    drawLines(w);
    drawRunsLayer(w);
    drawPlayers(w, ppm);
    drawBall(w, ppm);
    drawPreview(w);
    drawAim(w);
    drawKick(w);
    drawCtrl(w, ppm);
    if (slow > 0.02) {
      g.fillStyle = 'rgba(0,0,0,' + (0.1 * slow).toFixed(3) + ')';
      for (let yy = 0; yy < VH; yy += 4) g.fillRect(0, yy, VW, 1);
      const grd = g.createRadialGradient(VW / 2, VH / 2, VH * 0.35, VW / 2, VH / 2, VW * 0.7);
      grd.addColorStop(0, 'rgba(0,0,0,0)'); grd.addColorStop(1, 'rgba(0,0,0,' + (0.45 * slow).toFixed(3) + ')');
      g.fillStyle = grd; g.fillRect(0, 0, VW, VH);
      const txt = w.userDefending ? (focusing() ? 'FOCUS ★ — SHARPER TACKLES · 1-4 CALLS' : '') : w.pending && !w.userDefending ? (w.pending.kind === 'contact' ? 'INTO CONTACT — PASS, OFFLOAD, STEP OR TAKE IT IN' : 'YOUR CALL') : '';
      if (txt && !M.panel) {
        g.font = '14px "Press Start 2P", monospace'; g.fillStyle = COL.gold; g.textAlign = 'right';
        g.fillText((settings.think === 0 ? '' : 'SLOW-MO · ') + txt, VW - 16, 30); g.textAlign = 'start';
      }
    }
  }

  function drawPitch() {
    for (let m = -10; m < 110; m += 5) {
      const [x0, y0] = S(m, 0), [x1, y1] = S(m + 5, 70);
      g.fillStyle = m < 0 || m >= 100 ? COL.ingoal : Math.floor(m / 5) % 2 ? COL.grassA : COL.grassB;
      g.fillRect(Math.floor(x0), y0, Math.ceil(x1 - x0) + 1, y1 - y0);
    }
    g.fillStyle = COL.line;
    const vline = (m, dashed) => {
      const [x, y0] = S(m, 0), [, y1] = S(m, 70);
      if (!dashed) g.fillRect(x - 1, y0, 3, y1 - y0);
      else for (let yy = y0; yy < y1; yy += 16) g.fillRect(x, yy, 2, 8);
    };
    [0, 22, 50, 78, 100].forEach((m) => vline(m)); [40, 60, 5, 95].forEach((m) => vline(m, true)); vline(-10); vline(110);
    const hline = (yy, dashed) => {
      const [x0, y] = S(-10, yy), [x1] = S(110, yy);
      if (!dashed) g.fillRect(x0, y - 1, x1 - x0, 3);
      else for (let m = 0; m <= 100; m += 5) { const [x] = S(m, yy); g.fillRect(x - 3, y, 6, 2); }
    };
    hline(0); hline(70); [5, 15, 55, 65].forEach((yy) => hline(yy, true));
    [0, 100].forEach((m) => { const [x, y0] = S(m, 32.2), [, y1] = S(m, 37.8); g.fillStyle = '#fff'; g.fillRect(x - 2, y0, 5, y1 - y0); g.fillRect(x - 4, y0 - 3, 9, 6); g.fillRect(x - 4, y1 - 3, 9, 6); });
    g.font = '12px "Press Start 2P", monospace'; g.fillStyle = 'rgba(232,242,224,0.3)';
    [[22, '22'], [50, '50'], [78, '22']].forEach(([m, t]) => { const [x, y] = S(m, 2.5); g.fillText(t, x + 6, y + 10); });
    const [ax, ay] = S(105, 35); g.fillStyle = 'rgba(255,210,63,0.35)'; g.fillText(DEF() ? '<<' : '>>', ax - 12, ay + 6);
  }

  function dashed(x0, y0, x1, y1, col, wdt, dash) {
    g.strokeStyle = col; g.lineWidth = wdt; g.setLineDash(dash || [10, 8]);
    g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); g.setLineDash([]);
  }
  function drawLines(w) {
    if (w.mode === 'ruck' || w.mode === 'set' || (w.pending && (w.pending.kind === 'ruck' || w.pending.kind === 'set'))) {
      // gain line and the defence's offside line
      const gx = w.ruck ? w.ruck.x : w.sp ? w.sp.x : w.ball.x;
      const [a0, b0] = S(gx, 0), [, b1] = S(gx, 70);
      dashed(a0, b0, a0, b1, 'rgba(255,210,63,0.45)', 2, [6, 10]);
      const [c0, d0] = S(w.Lx, 0), [, d1] = S(w.Lx, 70);
      dashed(c0, d0, c0, d1, 'rgba(229,72,59,0.55)', 2, [12, 8]);
    }
  }
  function arrow(from, to, col, wdt, dash) {
    const [x0, y0] = S(from.x, from.y), [x1, y1] = S(to.x, to.y);
    dashed(x0, y0, x1, y1, col, wdt, dash);
    const a = Math.atan2(y1 - y0, x1 - x0);
    g.fillStyle = col; g.beginPath();
    g.moveTo(x1, y1); g.lineTo(x1 - 12 * Math.cos(a - 0.4), y1 - 12 * Math.sin(a - 0.4)); g.lineTo(x1 - 12 * Math.cos(a + 0.4), y1 - 12 * Math.sin(a + 0.4)); g.fill();
  }
  function drawRunsLayer(w) {
    // runs drawn in the editor
    for (const id in drawRuns) { const p = w.players[id]; drawRuns[id].forEach((pt) => arrow(p, { x: pt[0], y: pt[1] }, 'rgba(120,170,255,0.9)', 3, [8, 6])); }
    if (drag) arrow(w.players[drag.id], drag, 'rgba(255,210,63,0.9)', 3, [8, 6]);
    // queued runs (from a play) and active runs
    for (const p of w.A) if (p.run && p.run.active) { let from = p; for (let i = p.run.i; i < p.run.pts.length; i++) { const pt = { x: p.run.pts[i][0], y: p.run.pts[i][1] }; arrow(from, pt, 'rgba(120,170,255,0.5)', 2, [6, 6]); from = pt; } }
    // play preview in the book
    const pvIdx = bookHover != null ? bookHover : bookSel;
    if (bookOpen && bookTab === 'plays' && pvIdx != null) {
      const pv = Sim.previewPlay(w, allPlays()[pvIdx]);
      if (pv) {
        pv.runs.forEach((r) => { let from = r.from; r.pts.forEach((pt) => { arrow(from, pt, 'rgba(120,170,255,0.95)', 3, [8, 6]); from = pt; }); });
        pv.passes.forEach((ps) => arrow(ps.from, ps.to, 'rgba(255,210,63,0.95)', 3, [3, 5]));
      }
    }
  }

  function drawPlayers(w, ppm) {
    const sz = Math.max(8, Math.round(ppm * 0.95));
    const h = Sim.holder(w);
    const one = (p) => {
      const [x, y] = S(p.x, p.y);
      const us = (p.team === 'A') !== w.userDefending;
      const col = us ? COL.us : COL.them, dark = us ? COL.usDark : COL.themDark;
      g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(x - sz / 2 + 2, y - sz / 2 + 3, sz, sz);
      if (p.ground > 0 && !p.bound) {
        g.fillStyle = dark; g.fillRect(x - sz * 0.8, y - sz * 0.3, sz * 1.6, sz * 0.6);
        return;
      }
      g.fillStyle = dark; g.fillRect(x - sz / 2 - 2, y - sz / 2 - 2, sz + 4, sz + 4);
      g.fillStyle = p.retreat ? (us ? '#9fc0ff' : '#ff9a8f') : col; g.fillRect(x - sz / 2, y - sz / 2, sz, sz);
      if (p === h) { g.strokeStyle = COL.gold; g.lineWidth = 3; g.strokeRect(x - sz / 2 - 5, y - sz / 2 - 5, sz + 10, sz + 10); }
      g.font = 'bold 10px monospace'; g.fillStyle = '#fff'; g.textAlign = 'center';
      g.fillText(String(p.num), x, y + 4); g.textAlign = 'start';
    };
    w.D.forEach(one); w.A.forEach(one);
  }

  function drawBall(w, ppm) {
    const b = w.ball;
    if (b.state === 'dead') return;
    const [x, y] = S(b.x, b.y);
    const lift = b.h * ppm * 0.5;
    g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(x - 4, y + 2, 9, 3);
    g.fillStyle = '#fff'; g.fillRect(x - 6, y - 4 - lift, 12, 8);
    g.fillStyle = COL.ball; g.fillRect(x - 4, y - 2 - lift, 8, 4);
    if (b.state === 'air' && b.air.kind !== 'pass' && b.air.kind !== 'throw') {
      const [lx, ly] = S(b.air.to.x, b.air.to.y);
      g.strokeStyle = 'rgba(255,255,255,0.6)'; g.lineWidth = 2; g.beginPath(); g.arc(lx, ly, 10, 0, Math.PI * 2); g.stroke();
    }
  }

  function drawPreview(w) {
    if (!hoverId || !lastOpts) return;
    const o = lastOpts[hoverId], h = Sim.holder(w);
    if (!o || !o.ok || !h || !o.to) return;
    const col = o.kind === 'kick' ? 'rgba(255,255,255,0.9)' : o.kind === 'run' ? 'rgba(95,224,138,0.9)' : 'rgba(255,210,63,0.95)';
    arrow(h, o.to, col, 3, o.kind === 'kick' ? [4, 6] : [10, 6]);
    const [x, y] = S(o.to.x, o.to.y);
    g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 14, 0, Math.PI * 2); g.stroke();
  }

  function drawAim(w) {
    const h = Sim.holder(w);
    if (!aiming || !h || !aimPt) return;
    const to = Sim.aimSpot(w, h, aimPt);
    const [hx, hy] = S(h.x, h.y);
    const ppm = PPM * cam.z;
    g.strokeStyle = 'rgba(255,255,255,0.25)'; g.lineWidth = 2; g.setLineDash([4, 8]);
    g.beginPath(); g.arc(hx, hy, Sim.kickRange(w, h) * ppm, 0, Math.PI * 2); g.stroke(); g.setLineDash([]);
    arrow(h, to, 'rgba(255,255,255,0.95)', 3, [4, 6]);
    const [x, y] = S(to.x, to.y);
    g.strokeStyle = COL.gold; g.lineWidth = 3;
    g.beginPath(); g.arc(x, y, 16, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.moveTo(x - 24, y); g.lineTo(x + 24, y); g.moveTo(x, y - 24); g.lineTo(x, y + 24); g.stroke();
    g.font = '12px "Press Start 2P", monospace'; g.fillStyle = COL.gold;
    g.fillText(Math.round(Math.hypot(to.x - h.x, to.y - h.y)) + 'M', x + 20, y - 18);
    g.textAlign = 'center'; g.fillText('AIM THE KICK — CLICK TO KICK · K = AUTO · ESC = CANCEL', VW / 2, VH - 24); g.textAlign = 'start';
  }

  // ---------- full time ----------
  function fullTime() {
    const st = M.stats, ws = M.w.stats;
    const won = M.score.us > M.score.them, drew = M.score.us === M.score.them;
    $('ftScore').innerHTML = '<span class="u">' + M.teams.us + ' ' + M.score.us + '</span> - <span class="t">' + M.score.them + ' ' + M.teams.them + '</span>';
    let v = won ? 'WIN! ' : drew ? 'DRAW. ' : 'DEFEAT. ';
    if (st.turnovers > 10) v += 'Too loose — you gave it away ' + st.turnovers + ' times.';
    else if (ws.lineBreaks < 2) v += 'Not enough line breaks. Find the thin part of the wall.';
    else v += 'Smart rugby. The 9 and the 5 ran the show.';
    $('ftVerdict').textContent = v;
    const rows = [
      ['Tries', st.tries], ['Conversions', st.conversions], ['Penalty goals', st.penGoals], ['Drop goals', st.dropGoals],
      ['Line breaks', ws.lineBreaks], ['Defenders beaten', ws.tacklesBeaten], ['Rucks', ws.rucks],
      ['Avg ruck speed', ws.rucks ? (ws.ruckTime / ws.rucks).toFixed(1) + 's' : '-'], ['Longest phase run', st.maxPhases],
      ['Passes', ws.passes], ['Knock-ons', ws.knockOns], ['Intercepts thrown', ws.intercepts],
      ['Penalties won', st.pensWon], ['Penalties conceded', st.pensConceded], ['Turnovers', st.turnovers],
      ['Lineouts won', st.lineoutsWon + '/' + (st.lineoutsWon + st.lineoutsLost)], ['Rival tries', st.oppTries],
      ['DEFENCE — tackles made', ws.dTackles], ['Tackles missed', ws.dMissed], ['Turnovers won', ws.dTurnovers + ws.dIntercepts],
      ['Lineout steals', st.lineoutSteals], ['Offloads', ws.offloads],
    ];
    $('ftStats').innerHTML = rows.map((r) => '<tr><td>' + r[0] + '</td><td>' + r[1] + '</td></tr>').join('');
    M = null;
    show('ft');
  }

  requestAnimationFrame(frame);
  window.__game = { get M() { return M; }, press, choosePanel, openBook, closeBook, get scale() { return scale; } };
})();
