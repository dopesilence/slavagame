/*
 * САПСАН: КРЫША — game loop, controls, scoring.
 * Modes: "anim" (pure interactive animation, slider drives the train)
 *        "game" (risk/reward: push to 160 km/h for a multiplier, but at the limit
 *                the wind rips the guys off the roof — 3 lives, best score saved locally)
 */
(function (global) {
  'use strict';

  var doc = global.document;
  var Scene = global.SlavagameScene;
  var G = Scene.G;

  var MAX_SPEED = 160;      /* км/ч — предельная скорость: на ней срывает с крыши */
  var PX_PER_KMH = 9;       /* scale: how fast the world scrolls per км/ч        */
  var LIVES = 3;

  /* --------------------------------------------------------------- dom refs */
  var $ = function (id) { return doc.getElementById(id); };
  var svg = $('stage');
  var elSpeed = $('speed'), elSpeedOut = $('speedOut'), elTod = $('tod');
  var elHudSpeed = $('hudSpeed'), elGripFill = $('gripFill');
  var elScore = $('hudScore'), elDist = $('hudDist'), elBest = $('hudBest'), elLives = $('hudLives');
  var elQuadSpeed = $('quadSpeed'), elQuadSpeedOut = $('quadSpeedOut'), elQuadTag = $('quadTag');
  var btnQuadLink = $('btnQuadLink');
  var tagMode = $('tagMode'), tagRec = $('tagRec'), tagWarn = $('tagWarn');
  var ovStart = $('overlayStart'), ovPause = $('overlayPause'), ovOver = $('overlayOver');
  var btnPause = $('btnPause'), icPause = $('icPause');

  /* ------------------------------------------------------------------ state */
  var S = {
    mode: 'anim',
    started: false,
    paused: false,
    time: 0,
    dt: 0.016,
    speed: 0,
    target: 120,
    quadSpeed: 0,          /* текущая скорость BRP DS 450, км/ч */
    quadTarget: 120,       /* заданная ползунком */
    quadLink: true,        /* едет ли квадрик со скоростью поезда */
    maxSpeed: MAX_SPEED,
    worldX: 0,
    wheelAngle: 0,
    distance: 0,            /* км */
    score: 0,
    best: 0,
    lives: LIVES,
    rec: false,
    flash: 0,
    gripMeter: 1,
    gripFailAt: 0,
    tod: 'day',
    grip: { actor: { mode: 'hold', x: 0, y: 0, vx: 0, vy: 0, rot: 0, vr: 0, phase: 0, face: 'l' } },
    quad: { actor: { mode: 'ride', x: 0, y: 0, vx: 0, vy: 0, rot: 0, vr: 0, phase: 2, face: 'r' } },
    respawn: [],
    over: false,
    hiSpeedTimer: 0
  };

  var scene = Scene.createStage(svg);
  scene.applyPalette(Scene.PALETTE[S.tod]);

  /* -------------------------------------------------------------- toasts */
  var toastBox = doc.createElement('div');
  toastBox.className = 'toasts';
  doc.querySelector('.stage-wrap').appendChild(toastBox);
  function toast(text, big) {
    var d = doc.createElement('div');
    d.className = 'toast' + (big ? ' big' : '');
    d.textContent = text;
    toastBox.appendChild(d);
    setTimeout(function () { d.style.transition = 'opacity .4s, transform .4s'; d.style.opacity = 0; d.style.transform = 'translateY(-8px)'; }, 1000);
    setTimeout(function () { d.remove(); }, 1500);
    while (toastBox.children.length > 4) toastBox.firstChild.remove();
  }

  /* ------------------------------------------------------------- controls */
  function setSliderFill() {
    var pct = (S.target / MAX_SPEED) * 100;
    elSpeed.style.setProperty('--fill', pct.toFixed(1) + '%');
    elSpeed.classList.toggle('hot', pct > 85);
    elSpeedOut.classList.toggle('hot', pct > 85);
  }
  function readSlider() {
    S.target = Math.max(0, Math.min(MAX_SPEED, parseFloat(elSpeed.value) || 0));
    setSliderFill();
  }
  elSpeed.addEventListener('input', readSlider);

  function readQuadSlider() {
    S.quadTarget = Math.max(0, Math.min(MAX_SPEED, parseFloat(elQuadSpeed.value) || 0));
    setQuadFill();
    if (!S.quadLink) S.quadSpeed = S.quadTarget;
  }
  function setQuadFill() {
    var pct = (S.quadTarget / MAX_SPEED) * 100;
    elQuadSpeed.style.setProperty('--fill', pct.toFixed(1) + '%');
    elQuadSpeed.classList.toggle('hot', pct > 85);
    elQuadSpeedOut.classList.toggle('hot', pct > 85);
  }
  elQuadSpeed.addEventListener('input', function () {
    /* ручное движение ползунка отключает связь с поездом */
    S.quadLink = false;
    setQuadLinkChip();
    readQuadSlider();
  });
  function setQuadLinkChip() {
    btnQuadLink.setAttribute('aria-pressed', String(S.quadLink));
    btnQuadLink.textContent = S.quadLink ? '⟳ следом за поездом' : '⟳ отдельно от поезда';
    btnQuadLink.classList.toggle('on', S.quadLink);
  }
  btnQuadLink.addEventListener('click', function () {
    S.quadLink = !S.quadLink;
    setQuadLinkChip();
    if (S.quadLink) { S.quadTarget = S.target; elQuadSpeed.value = S.quadTarget; }
    readQuadSlider();
  });

  elTod.addEventListener('change', function () { setTod(elTod.value); });
  Array.prototype.forEach.call(doc.querySelectorAll('.dot'), function (b) {
    b.addEventListener('click', function () { setTod(b.dataset.tod); });
  });
  function setTod(v) {
    if (!Scene.PALETTE[v]) return;
    S.tod = v;
    elTod.value = v;
    scene.applyPalette(Scene.PALETTE[v]);
    Array.prototype.forEach.call(doc.querySelectorAll('.dot'), function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.tod === v));
    });
  }
  setTod(S.tod);

  /* pause in the corner */
  function setPaused(p) {
    S.paused = p;
    btnPause.setAttribute('aria-pressed', String(p));
    btnPause.setAttribute('aria-label', p ? 'Продолжить' : 'Пауза');
    icPause.setAttribute('d', p ? 'M8 5l11 7-11 7z' : 'M8 5h3v14H8zM13 5h3v14h-3z');
    show(ovPause, p && S.started && !S.over);
    if (audio.on) audio.wind(p ? 0 : Math.min(1, S.speed / MAX_SPEED));
  }
  btnPause.addEventListener('click', function () { setPaused(!S.paused); });

  $('btnGrip').addEventListener('pointerdown', function (e) { e.preventDefault(); grab(true); this.classList.add('armed'); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
    $('btnGrip').addEventListener(ev, function () { grab(false); this.classList.remove('armed'); });
  });
  $('btnCam').addEventListener('click', toggleRec);
  $('btnRespawn').addEventListener('click', function () { resetActors(true); toast('Оба на крыше'); });
  $('btnMode').addEventListener('click', function () { S.mode === 'game' ? toAnim() : toGame(); });
  $('btnPlayGame').addEventListener('click', function () { toGame(); });
  $('btnPlayAnim').addEventListener('click', function () { toAnim(); });
  $('btnRestart').addEventListener('click', function () { startGame(); });
  $('btnToAnim').addEventListener('click', function () { toAnim(); });
  Array.prototype.forEach.call(doc.querySelectorAll('[data-resume]'), function (b) {
    b.addEventListener('click', function () { setPaused(false); });
  });
  $('btnFull').addEventListener('click', toggleFull);

  function show(node, on) { node.hidden = !on; }

  function toggleFull() {
    var wrap = doc.querySelector('.stage-wrap');
    if (!doc.fullscreenElement) { (wrap.requestFullscreen || wrap.webkitRequestFullscreen || function () {}).call(wrap); }
    else { (doc.exitFullscreen || doc.webkitExitFullscreen || function () {}).call(doc); }
  }

  /* keyboard */
  var keys = {};
  doc.addEventListener('keydown', function (e) {
    if (e.repeat) { return; }
    var k = e.key.toLowerCase();
    keys[k] = true;
    if (k === ' ' || e.code === 'Space') { e.preventDefault(); grab(true); $('btnGrip').classList.add('armed'); }
    if (k === 'p' || k === 'з') { setPaused(!S.paused); }
    if (k === 'c' || k === 'с') { toggleRec(); }
    if (k === 's' || k === 'ы') { toggleSound(); }
    if (k === 'f' || k === 'а') { toggleFull(); }
    if (k === 'r' || k === 'к') { resetActors(true); }
    if (k === '1') setTod('day');
    if (k === '2') setTod('evening');
    if (k === '3') setTod('night');
    if (k === 'enter' && !S.started) toGame();
    if (e.key === 'ArrowUp') { elSpeed.value = Math.min(MAX_SPEED, S.target + 5); readSlider(); }
    if (e.key === 'ArrowDown') { elSpeed.value = Math.max(0, S.target - 5); readSlider(); }
  });
  doc.addEventListener('keyup', function (e) {
    var k = e.key.toLowerCase();
    keys[k] = false;
    if (k === ' ' || e.code === 'Space') { grab(false); $('btnGrip').classList.remove('armed'); }
  });
  doc.addEventListener('visibilitychange', function () { if (doc.hidden && S.started) setPaused(true); });

  var gripping = false;
  function grab(on) {
    gripping = !!on;
    if (gripping && S.mode === 'game' && S.grip.actor.mode === 'gone') { /* nothing */ }
  }

  /* ------------------------------------------------------------- camera fx */
  function toggleRec() {
    S.rec = !S.rec;
    show(tagRec, S.rec);
    $('btnCam').textContent = S.rec ? '■ Стоп' : 'Камера';
    $('btnCam').classList.toggle('btn-primary', S.rec);
    if (S.rec) { S.flash = 0.22; toast('● Съёмка'); } else { toast('Стоп-кадр сделан'); }
    if (audio.on) audio.click();
  }
  function shoot() {
    S.flash = Math.max(S.flash, 0.7);
    if (S.mode === 'game') { S.score += 40; toast('+40 кадр'); }
  }

  /* ------------------------------------------------------------- actors */
  function handPos() {
    return { x: G.ventX + 64, y: G.roofY - 34 };
  }
  function ripGrip(reason) {
    var a = S.grip.actor;
    if (a.mode !== 'hold') return;
    var h = handPos();
    a.mode = 'fly';
    a.x = h.x - 34; a.y = h.y - 6;
    a.vx = -(PX_PER_KMH * S.speed) * 0.55 - 260;   /* left, against the direction of travel */
    a.vy = -260 - 320 * (S.speed / MAX_SPEED);
    a.vr = -240 - Math.random() * 260;
    a.rot = 0;
    S.flash = Math.max(S.flash, 0.35);
    scene.flinch(1);
    toast('СРЫВАЕТ ВИСЕЛЬНИКА!', true);
    audio.thud();
    if (S.mode === 'game') loseLife(reason || 'viselnik');
    S.respawn.push({ who: 'grip', t: S.time + (S.mode === 'game' ? 2.6 : 3.4) });
  }
  function ripQuad() {
    var a = S.quad.actor;
    if (a.mode !== 'ride') return;
    a.mode = 'fly';
    a.x = G.quadX - 46; a.y = G.roofY - 190;
    a.vx = -(PX_PER_KMH * S.speed) * 0.6 - 320;    /* улетает ВЛЕВО */
    a.vy = -420;
    a.vr = -300 - Math.random() * 200;
    a.rot = 0;
    S.flash = Math.max(S.flash, 0.4);
    toast('РАЙДЕР УЛЕТЕЛ ВЛЕВО!', true);
    audio.thud();
    if (S.mode === 'game') loseLife('rayder');
    S.respawn.push({ who: 'quad', t: S.time + (S.mode === 'game' ? 2.6 : 3.4) });
  }
  function resetActors(all) {
    ['grip', 'quad'].forEach(function (w) {
      var a = S[w].actor;
      if (all || a.mode === 'gone') { a.mode = (w === 'grip' ? 'hold' : 'ride'); a.rot = 0; a.vx = a.vy = a.vr = 0; }
    });
    S.gripMeter = 1;
    if (all) S.respawn.length = 0;
  }
  function updateActors(dt) {
    ['grip', 'quad'].forEach(function (w) {
      var a = S[w].actor;
      if (a.mode !== 'fly') return;
      a.x += a.vx * dt;
      a.y += a.vy * dt;
      a.vy += 1150 * dt;           /* gravity */
      a.vx *= (1 - 0.25 * dt);
      a.rot += a.vr * dt;
      if (a.y > G.railY + 60 || a.x < -260) {
        a.mode = 'gone';
      }
    });
    for (var i = S.respawn.length - 1; i >= 0; i--) {
      if (S.time >= S.respawn[i].t) {
        var r = S.respawn.splice(i, 1)[0];
        var a = S[r.who].actor;
        if (a.mode === 'fly') { S.respawn.push({ who: r.who, t: S.time + 0.6 }); continue; }
        if (a.mode === 'gone') {
          if (S.speed >= MAX_SPEED - 3) { S.respawn.push({ who: r.who, t: S.time + 1.2 }); continue; }
          a.mode = (r.who === 'grip' ? 'hold' : 'ride');
          a.rot = 0;
          if (S.mode === 'anim') toast(r.who === 'grip' ? 'Висельник вернулся на крышу' : 'Райдер снова на квадрике');
        }
        S.gripMeter = Math.max(S.gripMeter, 0.55);
      }
    }
  }

  /* ------------------------------------------------------------- game flow */
  function startGame() {
    S.mode = 'game';
    S.started = true;
    S.over = false;
    S.score = 0; S.distance = 0; S.lives = LIVES; S.time = 0;
    S.speed = 0; S.target = 0; S.quadSpeed = 0; S.quadTarget = 0; S.gripMeter = 1;
    S.worldX = 0; S.wheelAngle = 0;
    resetActors(true);
    elSpeed.value = 0; setSliderFill();
    elQuadSpeed.value = 0; setQuadFill();
    tagMode.textContent = 'ИГРА';
    show(ovStart, false); show(ovOver, false); show(ovPause, false);
    setPaused(false);
    renderLives();
    $('btnMode').textContent = '→ Анимация';
    toast('Газуй, но держись!');
  }
  function toGame() { show(ovStart, false); startGame(); }
  function toAnim() {
    S.mode = 'anim';
    S.started = true;
    S.over = false;
    /* в режиме анимации поезд сразу едет: возвращаем ползунок на крейсерскую скорость */
    if (parseFloat(elSpeed.value) < 1) { elSpeed.value = 120; }
    S.target = parseFloat(elSpeed.value) || 120;
    setSliderFill();
    tagMode.textContent = 'АНИМАЦИЯ';
    $('btnMode').textContent = '→ Игра';
    resetActors(true);
    show(ovStart, false); show(ovOver, false);
    setPaused(false);
    renderLives();
  }
  function loseLife(who) {
    S.lives = Math.max(0, S.lives - 1);
    renderLives();
    if (S.lives === 0) endGame(who);
  }
  function endGame(who) {
    S.over = true;
    S.rec = false; show(tagRec, false);
    if (S.score > S.best) { S.best = Math.round(S.score); saveBest(); }
    $('overTitle').textContent = who === 'rayder' ? 'Райдер улетел' : 'Оба улетели';
    $('overText').textContent = 'На крыше не осталось никого — поезд идёт ' + Math.round(S.speed) + ' км/ч. ' +
      'Чем ближе к 160 км/ч, тем выше множитель и тем сильнее ветер срывает людей.';
    $('overStats').innerHTML = [
      '<div><b>' + Math.round(S.score) + '</b><span>очки</span></div>',
      '<div><b>' + S.distance.toFixed(2) + '</b><span>км</span></div>',
      '<div><b>' + Math.round(S.best) + '</b><span>рекорд</span></div>'
    ].join('');
    show(ovOver, true);
  }
  function renderLives() {
    elLives.innerHTML = '';
    if (S.mode !== 'game') return;
    for (var i = 0; i < LIVES; i++) {
      var d = doc.createElement('span');
      d.className = 'life' + (i < S.lives ? '' : ' off');
      elLives.appendChild(d);
    }
  }
  function saveBest() { try { localStorage.setItem('slavagame.best', String(S.best)); } catch (e) {} }
  try { S.best = parseInt(localStorage.getItem('slavagame.best') || '0', 10) || 0; } catch (e) {}

  /* ---------------------------------------------------------------- audio */
  var audio = {
    on: false, ctx: null, gain: null, lp: null, src: null, rumble: null, rgain: null,
    init: function () {
      var AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return false;
      this.ctx = new AC();
      /* white-ish noise buffer, looped */
      var len = this.ctx.sampleRate * 2, buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate), ch = buf.getChannelData(0);
      for (var i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * 0.7;
      this.src = this.ctx.createBufferSource(); this.src.buffer = buf; this.src.loop = true;
      this.lp = this.ctx.createBiquadFilter(); this.lp.type = 'lowpass'; this.lp.frequency.value = 520;
      this.gain = this.ctx.createGain(); this.gain.gain.value = 0;
      this.src.connect(this.lp).connect(this.gain).connect(this.ctx.destination);
      this.src.start();
      /* low rail rumble */
      this.rumble = this.ctx.createOscillator(); this.rumble.type = 'sawtooth'; this.rumble.frequency.value = 58;
      this.rgain = this.ctx.createGain(); this.rgain.gain.value = 0;
      var rf = this.ctx.createBiquadFilter(); rf.type = 'lowpass'; rf.frequency.value = 140;
      this.rumble.connect(rf).connect(this.rgain).connect(this.ctx.destination);
      this.rumble.start();
      return true;
    },
    wind: function (n) {
      if (!this.on || !this.gain) return;
      var t = this.ctx.currentTime;
      this.gain.gain.setTargetAtTime(0.015 + n * 0.16, t, 0.25);
      this.lp.frequency.setTargetAtTime(320 + n * 2600, t, 0.3);
      if (this.rgain) this.rgain.gain.setTargetAtTime(n * 0.05, t, 0.3);
    },
    thud: function () { this.blip(120, 0.18, 0.12); },
    click: function () { this.blip(880, 0.04, 0.05); },
    blow: function () { this.blip(300, 0.5, 0.1); },
    blip: function (f, d, g) {
      if (!this.on || !this.ctx) return;
      var o = this.ctx.createOscillator(), gg = this.ctx.createGain();
      o.type = 'triangle'; o.frequency.value = f;
      gg.gain.value = g; o.connect(gg).connect(this.ctx.destination);
      var t = this.ctx.currentTime;
      gg.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.start(t); o.stop(t + d + 0.02);
    }
  };
  function toggleSound() {
    if (!audio.on) {
      if (!audio.init()) { toast('Аудио недоступно'); return; }
      audio.on = true;
      $('btnSound').setAttribute('aria-pressed', 'true');
      audio.wind(Math.min(1, S.speed / MAX_SPEED));
    } else {
      audio.on = false;
      $('btnSound').setAttribute('aria-pressed', 'false');
      audio.wind(0);
      if (audio.ctx && audio.ctx.suspend) audio.ctx.suspend();
    }
  }
  $('btnSound').addEventListener('click', toggleSound);

  /* ---------------------------------------------------------------- loop */
  var last = 0, uiClock = 0;
  function frame(ts) {
    var dt = last ? Math.min(0.05, (ts - last) / 1000) : 0.016;
    last = ts;
    if (!S.paused) step(dt);
    scene.update(S, S.paused ? 0.0001 : dt);
    uiClock += dt;
    if (uiClock > 0.1) { uiClock = 0; paintUI(); }
    requestAnimationFrame(frame);
  }

  function step(dt) {
    if (S.paused) return;                 /* nothing moves while paused */
    S.dt = dt;
    S.time += dt;

    /* --- speed: slider is the throttle, the engine lags behind it --- */
    var follow = S.mode === 'game' ? 0.75 : 4.5;
    var prevSpeed = S.speed;
    S.speed += (S.target - S.speed) * Math.min(1, follow * dt);
    if (Math.abs(S.target - S.speed) < 0.05) S.speed = S.target;
    var sn = S.speed / MAX_SPEED;

    /* --- BRP DS 450: своя скорость, по умолчанию следует за поездом --- */
    if (S.quadLink) { S.quadTarget = S.target; elQuadSpeed.value = S.quadTarget; setQuadFill(); }
    S.quadSpeed += (S.quadTarget - S.quadSpeed) * Math.min(1, 3.2 * dt);
    if (Math.abs(S.quadTarget - S.quadSpeed) < 0.05) S.quadSpeed = S.quadTarget;
    var qn = S.quadSpeed / MAX_SPEED;

    /* scrolling world + wheels */
    var scroll = S.speed * PX_PER_KMH;
    S.worldX += scroll * dt;
    S.wheelAngle += scroll * dt * (360 / (2 * Math.PI * (G.wheelR + 4))) * 0.25;

    /* distance in km */
    S.distance += S.speed / 3600 * dt;

    /* --- grip meter: the wind's pull vs. the guy's hands --- */
    var hold = (S.grip.actor.mode === 'hold');
    if (hold) {
      var drain, refil;
      if (S.mode === 'game') {
        /* игра: ветер вырывает хват, SPACE помогает держаться */
        drain = 0.05 + Math.pow(Math.max(0, sn - 0.25), 2.2) * 1.9;
        refil = gripping ? 0.62 : 0.02;
      } else {
        /* анимация: срывает только на максимальной скорости, шкала показывает, как близко к пределу */
        drain = sn > 0.88 ? (sn - 0.88) * 6 : 0;
        refil = 0.08;
      }
      S.gripMeter = clamp01(S.gripMeter + (refil - drain) * dt);
      if (S.mode === 'game' && S.gripMeter <= 0.001) ripGrip();
      /* предел: на максимальной скорости ветер срывает его с крыши */
      if (S.speed >= MAX_SPEED - 0.4) ripGrip();
    } else {
      S.gripMeter = clamp01(S.gripMeter + 0.25 * dt);
    }

    /* --- райдер квадрика: на максимальной скорости (160 км/ч) улетает ВЛЕВО --- */
    if (S.quad.actor.mode === 'ride' && S.quadSpeed >= MAX_SPEED - 0.4) {
      ripQuad();
      audio.blow();
    }

    /* --- scoring --- */
    if (S.mode === 'game' && !S.over) {
      var mult = 1 + Math.pow(clamp01((sn - 0.55) / 0.45), 2) * 5;
      var gain = S.speed * dt * 0.9 * mult;
      if (S.rec && S.speed > 60) gain *= 2;
      S.score += gain;
      if (S.speed > 150) {
        S.hiSpeedTimer += dt;
        if (S.hiSpeedTimer > 3) { S.hiSpeedTimer = 0; S.score += 120; toast('+120 риск x' + mult.toFixed(1)); }
      }
    }

    updateActors(dt);

    /* --- fx decay --- */
    S.flash *= Math.pow(0.02, dt);
    if (S.flash < 0.002) S.flash = 0;

    /* auto "photo" flashes while recording */
    if (S.rec && Math.sin(S.time * 1.7) > 0.995 && S.flash < 0.05) S.flash = 0.16;
  }
  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

  function paintUI() {
    var kmh = Math.round(S.speed);
    elHudSpeed.textContent = kmh;
    elSpeedOut.innerHTML = kmh + '<i>км/ч</i>';
    elGripFill.style.width = (S.gripMeter * 100).toFixed(1) + '%';
    elScore.textContent = Math.round(S.score);
    elDist.textContent = S.distance.toFixed(2) + ' км';
    elBest.textContent = 'рекорд ' + Math.round(S.best);
    var qkmh = Math.round(S.quadSpeed);
    elQuadSpeedOut.innerHTML = (S.quad.actor.mode === 'fly' ? 0 : qkmh) + '<i>км/ч</i>';
    var danger = S.speed >= MAX_SPEED - 20;
    var qDanger = S.quadSpeed >= MAX_SPEED - 20;
    elQuadTag.textContent = S.quad.actor.mode === 'fly' ? 'улетел влево' :
      (S.quad.actor.mode === 'gone' ? 'ждёт замены' : (qDanger ? 'держись!!' : 'улетит на 160'));
    elQuadTag.classList.toggle('danger', qDanger);
    show(tagWarn, S.speed >= MAX_SPEED - 10);
    if (!S.paused && audio.on) audio.wind(Math.min(1, S.speed / MAX_SPEED));
    /* slider mirrors the real speed in the game mode (throttle lag) */
    if (S.mode === 'game' && doc.activeElement !== elSpeed) {
      elSpeed.value = S.target;
      setSliderFill();
    }
  }

  /* --------------------------------------------------------------- boot */
  S.target = parseFloat(elSpeed.value) || 0;
  S.quadTarget = parseFloat(elQuadSpeed.value) || 0;
  S.quadSpeed = S.quadTarget;
  setSliderFill(); setQuadFill(); setQuadLinkChip();
  renderLives();
  /* a calm idle pose until the user picks a mode */
  S.speed = 0; S.target = 0;
  S.started = false;
  show(ovStart, true);
  requestAnimationFrame(frame);

  /* dev/test hook: headless renders drive the scene deterministically */
  global.Slavagame = {
    S: S, scene: scene, step: step, frame: frame,
    tick: function (dt) { if (!S.paused) step(dt); scene.update(S, S.paused ? 0.0001 : dt); },
    setTod: setTod, setSpeed: function (v) { S.speed = S.target = v; },
    setQuadSpeed: function (v) { S.quadSpeed = S.quadTarget = v; elQuadSpeed.value = v; setQuadFill(); },
    ripGrip: ripGrip, ripQuad: ripQuad, resetActors: resetActors,
    startGame: startGame, toAnim: toAnim, shoot: shoot, toast: toast
  };
})(typeof window !== 'undefined' ? window : globalThis);
