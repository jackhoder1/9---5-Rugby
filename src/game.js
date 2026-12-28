/* Boxkick Rugby — renderer, time control and input. Rules live in sim.js / match.js. */
(function () {
  'use strict';
  const { Sim, Match, Plays } = window;
  const $ = (id) => document.getElementById(id);
  const cv = $('cv'), g = cv.getContext('2d');
  // VW x VH is always the LANDSCAPE drawing space (along the pitch x across it). Portrait phones draw the same
  // picture rotated -90deg on a tall canvas (your attack goes up the screen); text is counter-rotated to stay upright.
  let VW = cv.width, VH = cv.height, VERT = false;
  const fillText0 = g.fillText.bind(g);
  g.fillText = function (t, x, y, mw) {
    if (!VERT) return mw == null ? fillText0(t, x, y) : fillText0(t, x, y, mw);
    g.save(); g.translate(x, y); g.rotate(Math.PI / 2); if (mw == null) fillText0(t, 0, 0); else fillText0(t, 0, 0, mw); g.restore();
  };
  const PPM = 9.4; // pixels per metre at zoom 1 — the full width of the pitch fits
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const COL = {
    grassA: '#2f7a3a', grassB: '#2a6f35', ingoal: '#276a31', line: '#e8f2e0',
    us: '#3d7bff', usDark: '#122a73', them: '#e5483b', themDark: '#6e140d',
    gold: '#ffd23f', ball: '#c47a2c',
  };
  const KEYS = { q: 'passL_pop', a: 'passL_mid', z: 'passL_wide', w: 'run', e: 'passR_pop', d: 'passR_mid', c: 'passR_wide', 1: 'pick_L', 2: 'pick_R', 3: 'kpass_L', 4: 'kpass_R', x: 'contact', g: 'grubber', b: 'box', f: 'k5022', r: 'drop', t: 'touch', m: 'mark', s: 'set', k: 'kick', h: 'chip', j: 'burst', shift: 'burst', o: 'offload' };
  const DKEYS = { q: 'd_passive', w: 'd_balanced', e: 'd_aggressive', a: 'd_compete', s: 'd_fan', c: 'd_bf1', v: 'd_bf2', };
  const QUEUEABLE = ['passL_pop', 'passL_mid', 'passL_wide', 'run', 'contact', 'passR_pop', 'passR_mid', 'passR_wide', 'burst', 'offload', 'kick', 'chip', 'grubber', 'kpass_L', 'kpass_R'];
  const DEF = () => !!(M && M.w.userDefending);

  // ---------- settings / screens ----------
  const settings = { length: 'standard', opp: 0.5, think: 0.04, sound: true, live: true, phone: 'auto' };
  // phone controls: auto = a touch screen that's phone-sized
  const phoneMode = () => settings.phone === 'on' || (settings.phone === 'auto' && window.matchMedia('(pointer: coarse)').matches && Math.min(window.innerWidth, window.innerHeight) < 700);
  function show(id) { document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id)); }
  $('btnHow').onclick = () => show('how');
  $('btnBack').onclick = () => show('title');
  $('btnMenu').onclick = () => show('title');
  $('btnPlay').onclick = startMatch;
  $('btnAgain').onclick = startMatch;
  $('btnLog').onclick = saveLog;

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
  // BIG HIT: a deep body thud (pitch dropping 140 -> 38 Hz), a crack of impact (filtered noise burst)
  // and a short crowd "ooh" (two detuned voices swelling up). size 0..1 scales it.
  function bigHitSound(size = 1) {
    if (!settings.sound) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const t = actx.currentTime, out = actx.createGain();
      out.gain.value = 0.45 + 0.35 * size; out.connect(actx.destination);
      // thud
      const o = actx.createOscillator(), og = actx.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(38, t + 0.28);
      og.gain.setValueAtTime(0.0001, t); og.gain.exponentialRampToValueAtTime(0.9, t + 0.008); og.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
      o.connect(og); og.connect(out); o.start(t); o.stop(t + 0.45);
      // crack: 120ms of noise through a low-pass that closes fast
      const len = Math.floor(actx.sampleRate * 0.12), buf = actx.createBuffer(1, len, actx.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.5);
      const n = actx.createBufferSource(), lp = actx.createBiquadFilter(), ng = actx.createGain();
      n.buffer = buf; lp.type = 'lowpass'; lp.frequency.setValueAtTime(2600, t); lp.frequency.exponentialRampToValueAtTime(300, t + 0.12);
      ng.gain.value = 0.7; n.connect(lp); lp.connect(ng); ng.connect(out); n.start(t);
      // crowd "ooh"
      if (size > 0.5) for (const f of [196, 247]) {
        const c = actx.createOscillator(), cf = actx.createBiquadFilter(), cg = actx.createGain();
        c.type = 'sawtooth'; c.frequency.setValueAtTime(f, t + 0.12); c.frequency.linearRampToValueAtTime(f * 0.86, t + 1.0);
        cf.type = 'bandpass'; cf.frequency.value = 520; cf.Q.value = 1.4;
        cg.gain.setValueAtTime(0.0001, t + 0.1); cg.gain.linearRampToValueAtTime(0.05, t + 0.35); cg.gain.exponentialRampToValueAtTime(0.0001, t + 1.05);
        c.connect(cf); cf.connect(cg); cg.connect(out); c.start(t + 0.1); c.stop(t + 1.1);
      }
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
  // Defence GAS: the bar is your defence's energy (M.w.gas.us, run by the sim). Every metre, tackle and ruck
  // costs some; hold SPACE (or the bar) for INTENSITY = faster legs, burns it fast. It comes back slowly.
  let focusHeld = false, ffHeld = false; // ffHeld: Space held on attack = wait at full speed
  const gasUs = () => (M && M.w && M.w.gas ? M.w.gas.us : 100);
  const arrows = { up: false, down: false, left: false, right: false };
  // Space on defence: every press is a tap (big hit / ruck mash); held past HOLD_MS it becomes intensity
  const HOLD_MS = 200;
  let spaceDown = false, spaceAt = 0;
  function spaceTap() {
    if (!M || paused || M.panel || M.next || !DEF()) return;
    const w = M.w;
    if (Sim.defCall(w, 'space')) {
      const R = w.ruck;
      if (w.mode === 'ruck' && R && R.mash && !R.countered) beep(380 + R.mash * 70, 0.03);
      else beep(240, 0.03);
    }
  }
  const focusing = () => focusHeld && gasUs() > 0 && DEF() && !M.panel && !M.next;
  let drawRuns = {};       // id -> [[x,y]]
  let drag = null;
  let panelOpenedAt = 0;
  let lastPendingKey = '';

  function loadSaved() { try { return JSON.parse(localStorage.getItem('95rugby.plays') || '[]'); } catch (e) { return []; } }
  function savePlays(list) { try { localStorage.setItem('95rugby.plays', JSON.stringify(list)); } catch (e) { /* ignore */ } }

  // ---------- match log: everything that happened, to save and send for review ----------
  let LOG = null;
  function snap() {
    const w = M.w, h = Sim.holder(w);
    // positions in screen terms: x 0 = your try line, 100 = theirs; 'u' = your players, 't' = theirs
    const ux = (x) => Math.round((w.userDefending ? 100 - x : x) * 10) / 10;
    const pl = (p) => [(p.team === 'A') !== w.userDefending ? 'u' : 't', p.num, ux(p.x), Math.round(p.y * 10) / 10];
    return { mode: w.mode, phase: w.phase, defending: w.userDefending, ball: { st: w.ball.state, x: ux(w.ball.x), y: Math.round(w.ball.y * 10) / 10, holder: h ? pl(h).slice(0, 2) : null },
      gas: w.gas && { us: Math.round(w.gas.us), them: Math.round(w.gas.them) }, players: w.players.map(pl) };
  }
  function logE(kind, data, withSnap) {
    if (!LOG || !M) return;
    const c = Math.max(0, M.clock || 0);
    const e = { half: M.half, clock: Math.floor(c / 60) + ':' + String(Math.floor(c % 60)).padStart(2, '0'), score: M.score.us + '-' + M.score.them, kind, ...data };
    if (withSnap) e.snap = snap();
    LOG.entries.push(e);
  }
  function saveLog() {
    if (!LOG) { flash('NO MATCH TO SAVE', 'bad'); return; }
    LOG.saved = new Date().toISOString(); LOG.final = M ? M.score.us + '-' + M.score.them : null;
    const blob = new Blob([JSON.stringify(LOG)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'boxkick-match-log-' + LOG.started.slice(0, 16).replace(/[:T]/g, '-') + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    flash('MATCH LOG SAVED', '');
  }
  // their decisions too (the opposition AI acts through Sim.act while you defend)
  const simAct = Sim.act;
  Sim.act = function (w, id, aim) { if (LOG && M && w === M.w && w.userDefending && w.pending) logE('them', { a: id, at: w.pending.kind }, true); return simAct.apply(this, arguments); };
  const simPlay = Sim.applyPlay;
  Sim.applyPlay = function (w, p) { if (LOG && M && w === M.w) logE(w.userDefending ? 'them' : 'you', { play: p && (p.name || p.id) }, true); return simPlay.apply(this, arguments); };
  // ---------- formations: stay set until you change them (and are remembered between matches) ----------
  let forms = { atk: '1331', def: 'drift' };
  try { const f = JSON.parse(localStorage.getItem('bk_forms') || 'null'); if (f) forms = { ...forms, ...f }; } catch (e) { /* no storage */ }
  function applyForms() { if (!M) return; Sim.setAttackForm(M.w, 'us', forms.atk); Sim.defCall(M.w, 'df_' + forms.def); }
  function cycleForm(dir) {
    if (!M || M.over) return;
    const def = DEF();
    const list = def ? Sim.DEF_FORMS : Sim.ATK_ORDER, key = def ? 'def' : 'atk';
    forms[key] = list[(list.indexOf(forms[key]) + dir + list.length) % list.length];
    applyForms();
    try { localStorage.setItem('bk_forms', JSON.stringify(forms)); } catch (e) { /* no storage */ }
    const info = def ? Sim.DEF_SYSTEMS[forms.def] : Sim.ATK_FORMS[forms.atk];
    flash((def ? 'DEFENCE: ' : 'ATTACK: ') + info.name, '');
    beep(600, 0.05);
    logE('you', { formation: forms[key], side: key });
  }
  $('chips').addEventListener('click', (e) => { if (e.target.closest('.clk')) cycleForm(1); });
  function startMatch() {
    settings.length = $('optLength').value;
    settings.opp = +$('optOpp').value;
    settings.think = +$('optThink').value;
    settings.sound = $('optSound').checked;
    settings.phone = $('optPhone').value;
    settings.live = $('optDef').value === 'live';
    M = Match.create({ oppStrength: settings.opp, length: settings.length, liveDefence: settings.live });
    focusHeld = false;
    M.teams.us = 'BOXKICK';
    applyForms();
    LOG = { game: 'Boxkick Rugby', started: new Date().toISOString(), settings: { ...settings }, rivals: M.teams.them, entries: [] };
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
    while (M.events.length) {
      const ev = M.events.shift();
      // the hit sound fires the instant it happens, not when the feed line shows
      if (/BIG HIT|MAN AND BALL/.test(ev.text)) bigHitSound(1);
      else if (/Dominant tackle/i.test(ev.text)) bigHitSound(0.6);
      evQueue.push(ev);
    }
    if (!evQueue.length || now < evNext) return;
    const e = evQueue.shift();
    logE('event', { text: e.text, tone: e.tone }, /TRY|TURNOVER|Turnover|KNOCK|INTERCEPT|STOLEN|PENALTY|LINE BREAK|50:22/i.test(e.text));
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
  let lastChips = '';
  function chip(cls, k, v) { return '<span class="' + cls + '">' + k + ' <b>' + v + '</b></span>'; }
  function updateChips() {
    const w = M.w;
    let h = '';
    if (w.mode !== 'idle' && w.userDefending) {
      const D = w.dcall;
      h += chip('r', 'YOU ARE', 'DEFENDING');
      h += chip('y clk', 'FORMATION', Sim.DEF_SYSTEMS[D.form || 'drift'].name + ' [N]');
      h += chip('', 'THEIR SHAPE', Sim.ATK_FORMS[w.form.them].name);
      h += chip(D.aggr === 'aggressive' ? 'r' : 'y', 'AGGRESSION', (D.aggr || 'balanced').toUpperCase());
      h += chip(D.compete ? 'y' : '', 'RUCK', D.compete ? 'COMPETE' : 'FAN OUT');
      h += chip('', 'DEEP', D.bf || 'AUTO');
      if (D.shift) h += chip('', 'SHIFT', D.shift < 0 ? '↑' : '↓');
      h += chip(D.aggr === 'aggressive' ? 'r' : 'y', 'TACKLE', D.aggr === 'aggressive' ? 'SMASH' : 'CHOP');
      h += chip('', 'THEIR PHASE', w.phase);
      h += gasChip('YOUR D', w.gas.us, true);
      h += chip('', 'TACKLES', w.stats.dTackles + ' MADE / ' + w.stats.dMissed + ' MISSED');
      const off = w.A.filter((p) => p.ground <= 0 && w.ruck && p.x > w.ruck.x + 1).length;
      void off;
    } else if (w.mode !== 'idle') {
      h += chip('y clk', 'FORMATION', Sim.ATK_FORMS[w.form.us].name + ' [N]');
      h += chip(w.opp.sys === 'rush' ? 'y' : '', 'THEIR DEFENCE', Sim.DEF_SYSTEMS[w.opp.sys].name);
      h += chip('', 'PHASE', w.phase);
      h += gasChip('THEIR D', w.gas.them);
      if (w.lastRuckSpeed) { const rs = w.lastRuckSpeed; h += chip(rs < 3 ? 'g' : rs < 5 ? 'y' : 'r', 'RUCK', rs.toFixed(1) + 's ' + (rs < 3 ? 'QUICK' : rs < 5 ? 'OK' : 'SLOW')); }
      h += chip(w.fatigue > 0.6 ? 'r' : w.fatigue > 0.3 ? 'y' : 'g', 'FORWARDS', w.fatigue > 0.6 ? 'GASSED' : w.fatigue > 0.3 ? 'BLOWING' : 'FRESH');
      const off = w.D.filter((p) => p.retreat && p.ground <= 0).length;
      if (off && (w.mode === 'ruck' || w.pending)) h += chip('g', 'OFFSIDE / RETREATING', off);
      if (w.pending && w.pending.kind === 'ruck' && w.ruck && w.ruck.useItAt) h += chip('y', 'USE IT', Math.max(0, w.ruck.useItAt - w.t).toFixed(1) + 's');
      if (w.advantage) h += chip('g', 'ADVANTAGE', 'PLAYING ON');
    }
    if (h !== lastChips) { $('chips').innerHTML = h; lastChips = h; } // only when changed: keeps the chips clickable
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
  // tired is red for your D, green for theirs
  const gasChip = (lbl, g, mine) => chip(g < 30 ? (mine ? 'r' : 'g') : g < 60 ? 'y' : '', lbl, g < 30 ? 'GASSED' : g < 60 ? 'BLOWING' : 'FRESH');
  function updateDefButtons() {
    const w = M.w, D = w.dcall, dp = w.dpending;
    const ok = !M.panel && !M.next && w.mode !== 'idle' && w.mode !== 'stopped';
    const f = focusing();
    $('dbar').classList.toggle('ask', !!dp);
    $('dbar').classList.toggle('focusing', f);
    $('focusFill').style.transform = 'scaleX(' + (gasUs() / 100).toFixed(3) + ')';
    $('focusBox').classList.toggle('low', gasUs() < 25);
    document.querySelectorAll('#dbar button').forEach((b) => {
      const id = b.dataset.id;
      if (!id) return;
      const on = ok;
      b.classList.toggle('on', on); b.classList.toggle('off', !on);
      const sel = id === 'd_' + (D.aggr || 'balanced') || (id === 'd_compete' && D.compete) || (id === 'd_fan' && !D.compete) ||
        (id === 'd_bf1' && D.bf === 1) || (id === 'd_bf2' && D.bf === 2);
      b.classList.toggle('sel', !!sel);
    });
  }
  function updateButtons() {
    const def = DEF();
    const ph = phoneMode();
    document.body.classList.toggle('phone', ph);
    $('mbar').classList.toggle('hidden', !ph);
    $('vbar').classList.toggle('hidden', !ph || !VERT || bookOpen);
    if (ph && VERT) $('mbar').classList.add('hidden');
    if (ph) { $('bar').classList.add('hidden'); $('dbar').classList.add('hidden'); lastOpts = null; return VERT ? updateVert(def) : updatePhone(def); }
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
  // ---------- phone controls ----------
  // the sensible pass: the first receiver (mid), else the nearest man, else wide
  const phonePass = (o, side) => ['mid', 'pop', 'wide'].map((k) => 'pass' + side + '_' + k).find((id) => o[id] && o[id].ok);
  // the sensible kick for where you are (offload instead when you're about to be hit)
  function phoneKick(o) {
    const w = M.w, h = Sim.holder(w), k = w.pending && w.pending.kind, has = (id) => o[id] && o[id].ok;
    if (k === 'contact' && has('offload')) return ['offload', 'OFFLOAD'];
    if (!h) return null;
    const base = k === 'ruck' || k === 'set';
    const list = h.x < 22 ? [['touch', 'TOUCH'], ['box', 'BOX KICK'], ['kick', 'KICK']]
      : h.x < 50 ? (base ? [['box', 'BOX KICK'], ['kick', 'KICK'], ['touch', 'TOUCH']] : [['kick', 'KICK'], ['touch', 'TOUCH']])
      : h.x < 78 ? [['kick', 'KICK'], ['chip', 'CHIP'], ['grubber', 'GRUBBER']]
      : [['grubber', 'GRUBBER'], ['chip', 'CHIP']];
    return list.find(([id]) => has(id)) || null;
  }
  function updatePhone(def) {
    fitButtons();
    $('mbar').classList.toggle('def', def);
    if (def) { $('mGas').style.transform = 'scaleX(' + (gasUs() / 100).toFixed(3) + ')'; return; }
    const ready = !M.panel && !M.next && !bookOpen && !M.kicking;
    const o = ready ? Sim.options(M.w) : {};
    const q = ready && queueState();
    const kk = ready ? phoneKick(o) : null;
    $('mKick').firstChild.textContent = kk ? kk[1] : 'KICK';
    const okOf = { passL: !!phonePass(o, 'L') || q, passR: !!phonePass(o, 'R') || q, run: !!(o.run && o.run.ok), kick: !!kk, play: !!(o.set && o.set.ok) || bookOpen, wait: !!(M.w.pending && !M.w.userDefending) };
    document.querySelectorAll('#mbar button.a').forEach((b) => b.classList.toggle('off', !okOf[b.dataset.m]));
  }
  // portrait controls: passes stacked either side (pop at the bottom, wide at the top), the rest in the middle
  const pickSide = (o) => ['pick_L', 'pick_R'].filter((id) => o[id] && o[id].ok).sort((a, b) => { const h = Sim.holder(M.w); const open = h && h.y < 35 ? 'R' : 'L'; return (b.endsWith(open) ? 1 : 0) - (a.endsWith(open) ? 1 : 0); })[0];
  // shrink a phone button's text until it fits (any screen width)
  let fitKey = '';
  function fitButtons() {
    const key = window.innerWidth + 'x' + window.innerHeight + (VERT ? 'v' : 'h') + ($('vKick') ? $('vKick').textContent : '') + ($('mKick') ? $('mKick').textContent : '');
    if (key === fitKey) return; fitKey = key;
    document.querySelectorAll('#vbar button, #mbar button').forEach((b) => {
      b.style.fontSize = '';
      if (!b.offsetWidth) return;
      let fs = parseFloat(getComputedStyle(b).fontSize), n = 0;
      while ((b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1) && fs > 5 && n++ < 12) { fs -= 0.5; b.style.fontSize = fs + 'px'; }
    });
  }
  function updateVert(def) {
    fitButtons();
    $('vbar').classList.toggle('def', def);
    if (def) { $('vGas').style.transform = 'scaleX(' + (gasUs() / 100).toFixed(3) + ')'; return; }
    const ready = !M.panel && !M.next && !bookOpen && !M.kicking;
    const o = ready ? Sim.options(M.w) : {};
    const q = ready && queueState();
    const kk = ready ? phoneKick(o) : null;
    $('vKick').firstChild.textContent = kk && kk[0] !== 'offload' ? kk[1] : 'KICK';
    document.querySelectorAll('#vbar button.a').forEach((b) => {
      const id = b.dataset.id, m = b.dataset.m;
      let ok = id ? !!(o[id] && o[id].ok) || (q && QUEUEABLE.includes(id)) : m === 'kick' ? !!(kk && kk[0] !== 'offload') : m === 'pick' ? !!pickSide(o) : m === 'play' ? !!(o.set && o.set.ok) || bookOpen : m === 'wait' ? !!(M.w.pending && !M.w.userDefending) : false;
      b.classList.toggle('off', !ok);
    });
  }
  function phonePress(m) {
    if (!M || paused) return;
    if (M.kicking) { kickPress(); return; }
    const o = Sim.options(M.w);
    if (m === 'passL' || m === 'passR') { const id = phonePass(o, m === 'passL' ? 'L' : 'R') || 'pass' + (m === 'passL' ? 'L' : 'R') + '_mid'; return press(id); }
    if (m === 'run') return press('run');
    if (m === 'pick') { const id = pickSide(o); if (id) press(id); return; }
    if (m === 'play') return press('set');
    if (m === 'kick') { const kk = phoneKick(o); if (!kk) return; if (kk[0] === 'kick') return fireKick(null); return press(kk[0]); }
  }
  document.querySelectorAll('#mbar button, #vbar button').forEach((b) => {
    const down = (e) => {
      e.preventDefault(); b.classList.add('down');
      try { b.setPointerCapture(e.pointerId); } catch (x) { /* fine */ }
      if (b.dataset.a) { arrows[b.dataset.a] = true; return; }
      const m = b.dataset.m;
      if (m === 'wait') { ffHeld = true; return; }
      if (m === 'space') { spaceDown = true; spaceAt = performance.now(); spaceTap(); return; }
      if (b.dataset.id) { if (M && M.kicking) kickPress(); else press(b.dataset.id); return; }
      phonePress(m);
    };
    const up = () => {
      b.classList.remove('down');
      if (b.dataset.a) arrows[b.dataset.a] = false;
      if (b.dataset.m === 'wait') ffHeld = false;
      if (b.dataset.m === 'space') { spaceDown = false; focusHeld = false; }
    };
    b.addEventListener('pointerdown', down);
    b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('lostpointercapture', up);
    b.addEventListener('contextmenu', (e) => e.preventDefault());
  });
  function press(id) {
    if (!M || paused) return;
    if (DEF()) {
      if (M.panel || M.next) return;
      if (Sim.defCall(M.w, id)) { beep(660, 0.05); logE('you', { call: id }); }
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
    const pk = M.w.pending && M.w.pending.kind;
    if (Match.act(M, id)) { beep(660, 0.05); hoverId = null; logE('you', { a: id, at: pk }, true); }
  }
  function fireKick(pt) {
    aiming = false;
    if (Object.keys(drawRuns).length) { Sim.setRuns(M.w, drawRuns); drawRuns = {}; }
    if (Match.act(M, 'kick', pt)) { beep(660, 0.05); logE('you', { a: 'kick', aim: pt && { x: Math.round(pt.x), y: Math.round(pt.y) } }, true); }
    aimPt = null;
  }
  document.querySelectorAll('#match button').forEach((b) => b.addEventListener('mousedown', (e) => e.preventDefault())); // no focus = Space can't re-press them
  document.querySelectorAll('#bar button, #dbar button').forEach((b) => {
    b.addEventListener('click', () => press(b.dataset.id));
    b.addEventListener('mouseenter', () => (hoverId = b.dataset.id));
    b.addEventListener('mouseleave', () => { if (hoverId === b.dataset.id) hoverId = null; });
  });

  // ---------- call card (set pieces / penalties) ----------
  let shownPanel = null, panelHover = null; // (panelHover: a restart option under the mouse: its landing spot is drawn)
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
      b.addEventListener('mouseenter', () => (panelHover = o)); b.addEventListener('mouseleave', () => { if (panelHover === o) panelHover = null; });
      box.appendChild(b);
    });
  }
  function choosePanel(i) {
    const P = M.panel; if (!P) return;
    const o = P.options[i]; if (!o || o.ok === false) return;
    if (o.expires && (performance.now() - panelOpenedAt) / 1000 > o.expires) return;
    beep(660, 0.05);
    logE('you', { panel: P.type, choice: o.id });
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
      b.innerHTML = '<span><span class="k">' + ('1234567890-='[i] || '') + '</span> ' + p.name + '</span>';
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
    const fx = (ev.clientX - rc.left) / rc.width, fy = (ev.clientY - rc.top) / rc.height;
    // portrait: canvas x = across the pitch (landscape y), canvas y = along it reversed (landscape x)
    const sx = VERT ? VW - fy * VW : fx * VW, sy = VERT ? fx * VH : fy * VH;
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
    // a clicked button keeps focus, and Space/Enter would 'press' it again (with a beep): never let that happen
    if ((k === ' ' || k === 'enter') && document.activeElement && document.activeElement.tagName === 'BUTTON') { document.activeElement.blur(); e.preventDefault(); }
    if (k === 'p') return togglePause();
    if (k === 'n') return cycleForm(e.shiftKey ? -1 : 1); // formation (attack shape / defensive system)
    if (k === 'l' && e.shiftKey) return saveLog(); // Shift+L: save the match log so far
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
    const BK = '1234567890-='; // playbook: 1-9, 0, -, =
    if (bookOpen && BK.includes(k) && k.length === 1) { bookSel = BK.indexOf(k); renderBook(); return; }
    if (bookOpen && k === 'enter') return runSelected();
    if (DEF()) {
      // SPACE: tap = big hit as he runs into you / mash at a ruck to contest; hold = intensity. Arrows steer the whole line.
      if (k === ' ') { e.preventDefault(); if (!e.repeat) { spaceDown = true; spaceAt = performance.now(); spaceTap(); } return; }
      const ak = { arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right' }[k];
      if (ak) { e.preventDefault(); arrows[ak] = true; return; }
      if (DKEYS[k]) { e.preventDefault(); press(DKEYS[k]); }
      return;
    }
    // SPACE on attack: hold to play on at full speed while your men get back into shape; let go to make the call
    if (k === ' ') { e.preventDefault(); ffHeld = true; return; }
    if (KEYS[k]) { e.preventDefault(); press(KEYS[k]); }
  });

  window.addEventListener('keyup', (e) => {
    if (e.key === ' ' && $('match').classList.contains('active')) e.preventDefault();
    if (e.key === ' ') { focusHeld = false; spaceDown = false; ffHeld = false; }
    const ak = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }[e.key];
    if (ak) arrows[ak] = false;
  });
  window.addEventListener('blur', () => { focusHeld = false; spaceDown = false; ffHeld = false; for (const a in arrows) arrows[a] = false; });
  // touch / mouse: press and hold the INTENSITY box
  const fb = $('focusBox');
  fb.addEventListener('pointerdown', (e) => { e.preventDefault(); spaceDown = true; spaceAt = performance.now(); spaceTap(); fb.setPointerCapture(e.pointerId); });
  fb.addEventListener('pointerup', () => { focusHeld = false; spaceDown = false; });
  fb.addEventListener('pointercancel', () => { focusHeld = false; spaceDown = false; });

  // the whole defensive line is yours: show what it's doing just above it, and the controls under the pitch
  function drawCtrl(w) {
    const C = w.ctrl; if (!C || !w.userDefending || M.panel || M.next) return;
    const line = w.D.filter((p) => p.ground <= 0 && !p.bound && !p.lock && p.role !== 'bf');
    if (!line.length) return;
    let mx = 0, top = 70; for (const p of line) { mx += p.x; top = Math.min(top, p.y); } mx /= line.length;
    const [x, y] = S(mx, Math.max(2, top - 4));
    const pass = w.ball.state === 'air' && w.ball.air.kind === 'pass';
    const tag = (C.fwd > 0 ? (pass ? '→ SHOOT UP' : '→ PUSH UP') : C.fwd < 0 ? '← SIT BACK' : '') + (C.lat ? (C.fwd ? ' · ' : '') + (C.lat < 0 ? '↑ SHIFT' : '↓ SHIFT') : '') + (w.intense ? ' ▲ INTENSITY' : '');
    g.textAlign = 'center';
    if (tag.trim()) {
      g.font = '11px "Press Start 2P", monospace';
      g.fillStyle = '#000'; g.fillText('LINE ' + tag.trim(), x + 1, y + 1); g.fillStyle = '#6fe3ff'; g.fillText('LINE ' + tag.trim(), x, y);
    }
    // their ruck: mash Space to contest it
    const R = w.ruck;
    if (w.mode === 'ruck' && R && !R.available && !R.countered) {
      const n = Math.min(6, R.mash || 0), [rx, ry0] = S(R.x, R.y), ry = Math.max(ry0, 70);
      const t = 'MASH SPACE · ' + (w.dcall.compete ? 'JACKAL' : 'COUNTER-RUCK');
      g.font = '10px "Press Start 2P", monospace';
      g.fillStyle = '#000'; g.fillText(t, rx + 1, ry - 29); g.fillStyle = COL.gold; g.fillText(t, rx, ry - 30);
      for (let i = 0; i < 6; i++) { g.fillStyle = i < n ? COL.gold : 'rgba(0,0,0,0.6)'; g.fillRect(rx - 33 + i * 11, ry - 24, 9, 6); }
    }
    if (!phoneMode()) {
    g.font = '9px "Press Start 2P", monospace'; g.fillStyle = 'rgba(111,227,255,0.8)';
    g.fillText('HOLD → PUSH UP · ← SIT BACK · ↑↓ SHIFT · TAP SPACE AT CONTACT = BIG HIT · HOLD SPACE = INTENSITY', VW / 2, VH - 10);
    }
    g.textAlign = 'start';
  }

  // ---------- goal kicking ----------
  let kickT0 = 0, flightT0 = 0, meterPos = 0, flightTarget = null, kickPower = null;
  function kickSpeed(K) { return 3.2 + Math.hypot(K.back, K.y - 35) / 13; } // longer kicks: faster marker
  // power bar: sweeps 0 -> 1 -> 0 (about 1.5s each way, quicker for long kicks)
  const powerAt = (K, now) => { const t = ((now - kickT0) / 1000) * (0.6 + Math.hypot(K.back, K.y - 35) / 120); const u = t % 2; return u < 1 ? u : 2 - u; };
  function kickPress() {
    const K = M && M.kicking; if (!K) return;
    const now = performance.now();
    if (K.phase === 'aim') { K.phase = 'power'; kickT0 = now; kickPower = null; beep(500, 0.05); return; }
    if (K.phase === 'power') { kickPower = powerAt(K, now); K.phase = 'meter'; kickT0 = now; beep(420, 0.05); return; }
    if (K.phase === 'meter') {
      const Z = Match.kickZone(M);
      Match.strike(M, meterPos, kickPower); beep(220, 0.08, 'triangle', 0.08);
      logE('you', { goalKick: K.type, distM: Math.round(Math.hypot(K.back, K.y - 35)), wind: K.wind, power: +(kickPower || 0).toFixed(2), needPower: +Z.need.toFixed(2), acc: +meterPos.toFixed(2), sweetSpot: +Z.center.toFixed(2), width: +Z.tol.toFixed(3), made: !!(K.result && K.result.made) });
    }
  }
  function updateKick(now, rdt) {
    const K = M.kicking, card = $('kickCard');
    if (!K) { card.classList.add('hidden'); return; }
    card.classList.remove('hidden');
    card.classList.toggle('aim', K.phase === 'aim');
    // keep the card off the kicking line: tries near the bottom touchline put it at the top
    card.style.top = K.y > 42 ? '44px' : ''; card.style.bottom = K.y > 42 ? 'auto' : '';
    const p = Match.kickProb(M);
    $('kTitle').textContent = (K.type === 'conv' ? 'CONVERSION' : 'PENALTY KICK AT GOAL') + ' — ' + (K.phase === 'aim' ? 'PICK YOUR SPOT' : K.phase === 'power' ? 'POWER' : K.phase === 'meter' ? 'ACCURACY' : '');
    $('kPct').textContent = Math.round(p * 100) + '%';
    $('kDist').textContent = Math.round(Math.hypot(K.back, K.y - 35)) + 'M';
    $('kClock').textContent = Math.max(0, Math.ceil(K.clock)) + 's';
    $('kHint').textContent = K.phase === 'aim'
      ? (K.type === 'conv' ? 'Slide along the line through where you scored' : 'Slide back from the mark') + ' — mouse or ↑/↓. Click or SPACE to start the run-up.'
      : K.phase === 'power' ? 'Stop the bar inside the gold band. Short of it drops short; well past it is hard to keep straight.'
      : K.phase === 'meter' ? 'Stop the marker on the gold. The wind moves it; long and wide kicks shrink it.' : '';
    const Z = Match.kickZone(M), wd = K.wind;
    $('kWind').textContent = (Math.abs(wd) < 0.08 ? 'CALM' : (wd > 0 ? '↓ ' : '↑ ') + Math.round(Math.abs(wd) * 30) + ' KM/H');
    if (K.phase === 'aim' || K.phase === 'meter' || K.phase === 'power') {
      K.clock -= rdt * 2; // 60 game seconds over ~30 real seconds
      if (K.clock <= 0) { Match.kickTimeout(M); flightT0 = 0; return; }
    }
    const zone = $('kZone'), mark = $('kMark'), fill = $('kFill');
    if (K.phase === 'power') {
      const pw = powerAt(K, now);
      zone.style.left = (Z.need * 100) + '%'; zone.style.width = (Z.band * 100) + '%';
      fill.style.width = (pw * 100) + '%'; fill.style.display = 'block'; mark.style.display = 'none';
    } else if (K.phase === 'meter') {
      meterPos = Math.sin(((now - kickT0) / 1000) * kickSpeed(K));
      zone.style.left = (50 + (Z.center - Z.tol) * 50) + '%'; zone.style.width = (Z.tol * 100) + '%';
      fill.style.display = 'none'; mark.style.display = 'block';
      mark.style.left = (50 + meterPos * 50) + '%';
    }
    if (K.phase === 'flight') {
      const R = K.result, b = M.w.ball;
      if (!flightT0) {
        flightT0 = now;
        const sx = 100 - K.back;
        R.side = R.side || 1;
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
    if (K.phase === 'aim' || K.phase === 'meter' || K.phase === 'power') {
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
    const vert = phoneMode() && window.innerHeight > window.innerWidth;
    document.body.classList.toggle('vert', vert);
    if (vert) {
      // portrait phone: the stage is a grid row (about half the screen); fill it with a tall canvas
      const st = $('stage'); st.style.height = '';
      const sw = Math.max(200, st.clientWidth), sh = Math.max(200, st.clientHeight);
      const key = 'v' + sw + 'x' + sh;
      if (key === lastFit && VERT) return;
      lastFit = key; VERT = true;
      cv.width = 720; cv.height = Math.round(720 * sh / sw);
      VW = cv.height; VH = cv.width;
      cv.style.width = sw + 'px'; cv.style.height = sh + 'px';
      return;
    }
    if (VERT || cv.width !== 1280) { VERT = false; cv.width = 1280; cv.height = 720; VW = 1280; VH = 720; lastFit = ''; g.setTransform(1, 0, 0, 1, 0, 0); }
    const vis = (id) => { const e = $(id); return e && !e.classList.contains('hidden') ? e.getBoundingClientRect().height : 0; };
    const cs = getComputedStyle(match);
    const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const availH = Math.max(120, window.innerHeight - pad - vis('hud') - vis('feed') - vis('book') - vis('bar') - vis('dbar') - vis('mbar') - 2);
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
      // on defence the arrows steer the whole line (screen directions: the attack comes from the right,
      // so → = push up / driving tackles, ← = sit back / safe tackles, ↑/↓ = shift the line)
      if (spaceDown && !focusHeld && gasUs() > 0 && performance.now() - spaceAt >= HOLD_MS) focusHeld = true;
      w.ctrl = w.userDefending ? { fwd: (arrows.right ? 1 : 0) - (arrows.left ? 1 : 0), lat: (arrows.down ? 1 : 0) - (arrows.up ? 1 : 0) } : null;
      // intensity (hold Space): faster legs only, paid for in gas (the sim burns it) — no slow-mo
      w.intense = focusing();
      if (focusHeld && gasUs() <= 0) { focusHeld = false; flash('OUT OF GAS', 'bad'); }
      if (M.panel || M.next || bookOpen || aiming) target = 0;
      else if (w.userDefending) target = 1; // defence always runs at full speed
      else if (w.pending && !w.userDefending && ffHeld && w.pending.kind !== 'contact') target = 1; // holding: let them reset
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
      if (pk && pk !== lastPendingKey && !ffHeld) beep(990, 0.04, 'triangle', 0.03); // quiet while you fast-forward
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
    if (VERT) g.setTransform(0, -1, 1, 0, 0, VW); else g.setTransform(1, 0, 0, 1, 0, 0);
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
    drawPreview(w); drawPanelPreview(w);
    drawAim(w);
    drawKick(w);
    drawCtrl(w);
    if (slow > 0.02 || (ffHeld && w.pending && !w.userDefending)) {
      g.fillStyle = 'rgba(0,0,0,' + (0.1 * slow).toFixed(3) + ')';
      for (let yy = 0; yy < VH; yy += 4) g.fillRect(0, yy, VW, 1);
      const grd = g.createRadialGradient(VW / 2, VH / 2, VH * 0.35, VW / 2, VH / 2, VW * 0.7);
      grd.addColorStop(0, 'rgba(0,0,0,0)'); grd.addColorStop(1, 'rgba(0,0,0,' + (0.45 * slow).toFixed(3) + ')');
      g.fillStyle = grd; g.fillRect(0, 0, VW, VH);
      const txt = w.userDefending ? '' : w.pending && !w.userDefending ? (w.pending.kind === 'contact' ? 'INTO CONTACT — PASS, OFFLOAD, STEP OR TAKE IT IN' : ffHeld ? '▶▶ RESETTING — LET GO OF SPACE TO CALL IT' : 'YOUR CALL') : '';
      if (txt && !M.panel) {
        g.font = '14px "Press Start 2P", monospace'; g.fillStyle = COL.gold; g.textAlign = 'right';
        if (!VERT) g.fillText((settings.think === 0 || ffHeld ? '' : 'SLOW-MO · ') + txt, VW - 16, 30); g.textAlign = 'start'; // portrait: the feed line says it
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
      (VERT ? g.fillText(String(p.num), x - 4, y) : g.fillText(String(p.num), x, y + 4)); g.textAlign = 'start';
      // tired legs: a stamina bar under any player below 70% (yours and theirs, so you can see who to run at)
      const st = p.stam != null ? p.stam : 100;
      if (st < 70) {
        const bw = sz + 4, by = y + sz / 2 + 4;
        g.fillStyle = 'rgba(0,0,0,0.65)'; g.fillRect(x - bw / 2, by, bw, 3);
        g.fillStyle = st < 30 ? '#ff5a4e' : st < 50 ? '#ffd23f' : '#9be27a'; g.fillRect(x - bw / 2, by, bw * st / 100, 3);
      }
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

  // a restart option under the mouse: where it lands (and the line it has to reach)
  function drawPanelPreview(w) {
    const o = panelHover; if (!o || !o.to || !M.panel || !M.panel.options.includes(o)) return;
    const b = w.ball, [x, y] = S(o.to.x, o.to.y);
    arrow({ x: b.x, y: b.y }, o.to, 'rgba(255,255,255,0.9)', 3, [4, 6]);
    g.strokeStyle = COL.gold; g.lineWidth = 3; g.beginPath(); g.arc(x, y, 18, 0, Math.PI * 2); g.stroke();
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
    g.textAlign = 'center'; if (VERT) g.fillText('TAP WHERE TO KICK', 24, VH / 2); else g.fillText('AIM THE KICK — CLICK TO KICK · K = AUTO · ESC = CANCEL', VW / 2, VH - 24); g.textAlign = 'start';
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
