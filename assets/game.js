/*
 * САПСАН: КРЫША / BRP DS 450 — game loop, controls, scoring.
 *
 * Две игры в одном приложении (выбор на стартовом экране):
 *   • "train" — «Сапсан: Крыша»: поезд едет вправо, на крыше оператор с камерой
 *     и висельник (оба в чёрных балаклавах, оба смотрят влево).
 *   • "quad"  — «BRP DS 450»: квадрик на задних колёсах, райдер стоит на деке
 *     и смотрит вправо; на 160 км/ч его срывает и уносит влево.
 *
 * Режимы: "anim" (интерактивная анимация, скорость задаёт ползунок)
 *         "game" (очки, множитель, шкала хвата/баланса, 3 жизни, рекорд).
 *
 * Управление адаптируется под ПК или мобилу (device: 'pc' | 'mobile').
 */
(function (global) {
  'use strict';

  var doc = global.document;
  var Scene = global.SlavagameScene;
  var G = Scene.G;

  var MAX_SPEED = 160;      /* км/ч — предельная скорость: на ней срывает с крыши */
  var PX_PER_KMH = 9;       /* насколько быстро мир уезжает на 1 км/ч */
  var LIVES = 3;

  /* ------------------------------------------------------------- реестр игр */
  var GAMES = {
    train: {
      id: 'train', title: 'САПСАН', sub: 'Сапсан: Крыша',
      create: Scene.createStage, trainSpeed: true, hero: 'grip',
      reset: 'На крышу'
    },
    quad: {
      id: 'quad', title: 'BRP DS 450', sub: 'BRP DS 450',
      create: Scene.createQuadStage, trainSpeed: false, hero: 'quad',
      reset: 'На квадрик'
    }
  };

  /* --------------------------------------------------------------- dom refs */
  var $ = function (id) { return doc.getElementById(id); };
  var svg = $('stage');
  var elSpeed = $('speed'), elSpeedOut = $('speedOut'), elTod = $('tod');
  var elHudSpeed = $('hudSpeed'), elGripFill = $('gripFill');
  var elScore = $('hudScore'), elDist = $('hudDist'), elBest = $('hudBest'), elLives = $('hudLives');
  var elQuadSpeed = $('quadSpeed'), elQuadSpeedOut = $('quadSpeedOut'), elQuadTag = $('quadTag');
  var btnQuadLink = $('btnQuadLink');
  var tagMode = $('tagMode'), tagGame = $('tagGame'), tagRec = $('tagRec'), tagWarn = $('tagWarn');
  var ovMenu = $('overlayMenu'), ovPause = $('overlayPause'), ovOver = $('overlayOver');
  var btnPause = $('btnPause'), icPause = $('icPause');
  var btnMenu = $('btnMenu'), btnGrip = $('btnGrip'), btnCam = $('btnCam');
  var elGripLabel = $('gripLabel');
  var btnRespawn = $('btnRespawn'), btnMode = $('btnMode');
  var keysHint = $('keysHint');

  /* ------------------------------------------------------------------ state */
  var S = {
    game: 'train',
    mode: 'anim',
    started: false,
    paused: false,
    device: 'pc',
    time: 0,
    dt: 0.016,
    speed: 0,
    target: 0,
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
    quadSpeed: 0,           /* текущая скорость BRP DS 450, км/ч */
    quadTarget: 0,          /* заданная ползунком */
    quadLink: true,         /* едет ли квадрик следом за поездом */
    grip: { actor: { mode: 'hold', x: 0, y: 0, vx: 0, vy: 0, rot: 0, vr: 0, phase: 0, face: 'l' } },
    quad: { actor: { mode: 'ride', x: 0, y: 0, vx: 0, vy: 0, rot: 0, vr: 0, phase: 2, face: 'r' } },
    respawn: [],
    over: false,
    hiSpeedTimer: 0
  };

  var scene = null;

  /* --------------------------------------------------------- сборка сцены */
  function buildScene(id) {
    var g = GAMES[id];
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    scene = g.create(svg);
    scene.applyPalette(Scene.PALETTE[S.tod]);
  }
  buildScene(S.game);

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
  function setQuadFill() {
    var pct = (S.quadTarget / MAX_SPEED) * 100;
    elQuadSpeed.style.setProperty('--fill', pct.toFixed(1) + '%');
    elQuadSpeed.classList.toggle('hot', pct > 85);
    elQuadSpeedOut.classList.toggle('hot', pct > 85);
  }
  function readSlider() {
    S.target = Math.max(0, Math.min(MAX_SPEED, parseFloat(elSpeed.value) || 0));
    setSliderFill();
  }
  function readQuadSlider() {
    S.quadTarget = Math.max(0, Math.min(MAX_SPEED, parseFloat(elQuadSpeed.value) || 0));
    if (S.game === 'quad') { S.target = S.quadTarget; setSliderFill(); }
    setQuadFill();
  }
  elSpeed.addEventListener('input', readSlider);
  elQuadSpeed.addEventListener('input', function () {
    /* ручное движение ползунка отключает связь с поездом */
    if (S.game === 'train') { S.quadLink = false; setQuadLinkChip(); }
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

  /* --------------------------------------------------------- выбор игры/устройства */
  function selectGame(id) {
    if (!GAMES[id] || id === S.game) return;
    S.game = id;
    buildScene(id);
    applyGameUi();
    resetActors(true);
    S.speed = 0; S.target = 0; S.quadSpeed = 0; S.quadTarget = 0;
    elSpeed.value = 0; elQuadSpeed.value = 0;
    setSliderFill(); setQuadFill();
    S.gripMeter = 1;
  }
  function applyGameUi() {
    var g = GAMES[S.game];
    doc.body.setAttribute('data-game', S.game);
    tagGame.textContent = g.title;
    btnRespawn.textContent = g.reset;
    btnCam.hidden = (S.game === 'quad');
    elGripLabel.textContent = (S.game === 'quad') ? 'БАЛАНС' : 'ХВАТ';
    /* в квадроцикле ползунок скорости — главный, «скорость поезда» прячем */
    elSpeed.closest('.ctl-speed').hidden = !g.trainSpeed;
    btnQuadLink.hidden = (S.game === 'quad');
    elQuadSpeed.closest('.ctl-quad').classList.toggle('ctl-main', S.game === 'quad');
    Array.prototype.forEach.call(doc.querySelectorAll('.gcard'), function (c) {
      c.classList.toggle('is-active', c.dataset.game === S.game);
      c.setAttribute('aria-pressed', String(c.dataset.game === S.game));
    });
  }
  function setDevice(d) {
    S.device = (d === 'mobile') ? 'mobile' : 'pc';
    doc.documentElement.setAttribute('data-device', S.device);
    Array.prototype.forEach.call(doc.querySelectorAll('[data-device]'), function (b) {
      if (b.tagName === 'BUTTON') b.classList.toggle('is-active', b.dataset.device === S.device);
    });
    applyLayout();
    try { localStorage.setItem('slavagame.device', S.device); } catch (e) {}
  }
  /* компактная раскладка включается по выбору пользователя ИЛИ по узкому экрану */
  function applyLayout() {
    var narrow = (global.innerWidth || 1200) < 900;
    doc.documentElement.classList.toggle('mobile-layout', S.device === 'mobile' || narrow);
    doc.documentElement.classList.toggle('desktop-layout', !(S.device === 'mobile' || narrow));
  }
  global.addEventListener('resize', applyLayout);
  Array.prototype.forEach.call(doc.querySelectorAll('button[data-device]'), function (b) {
    b.addEventListener('click', function () { setDevice(b.dataset.device); });
  });
  try {
    var savedDev = localStorage.getItem('slavagame.device');
    setDevice(savedDev || ((global.matchMedia && global.matchMedia('(pointer: coarse)').matches) ? 'mobile' : 'pc'));
  } catch (e) { setDevice('pc'); }

  /* ---------------------------------------------------------- пауза/меню */
  function syncPauseBtn() {
    btnPause.setAttribute('aria-pressed', String(S.paused));
    btnPause.setAttribute('aria-label', S.paused ? 'Продолжить' : 'Пауза');
    icPause.setAttribute('d', S.paused ? 'M8 5l11 7-11 7z' : 'M8 5h3v14H8zM13 5h3v14h-3z');
  }
  function setPaused(p) {
    S.paused = p;
    syncPauseBtn();
    show(ovPause, p && S.started && !S.over && !menuOpen);
    if (audio.on) audio.wind(p ? 0 : Math.min(1, S.speed / MAX_SPEED));
  }
  btnPause.addEventListener('click', function () { setPaused(!S.paused); });

  var menuOpen = true;
  function setMenu(open) {
    menuOpen = open;
    show(ovMenu, open);
    show(ovPause, false);
    if (open) { S.paused = true; S.started = false; syncPauseBtn(); }
    else { setPaused(false); }
  }
  btnMenu.addEventListener('click', function () { setMenu(true); });

  btnGrip.addEventListener('pointerdown', function (e) { e.preventDefault(); grab(true); this.classList.add('armed'); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
    btnGrip.addEventListener(ev, function () { grab(false); this.classList.remove('armed'); });
  });
  btnCam.addEventListener('click', toggleRec);
  btnRespawn.addEventListener('click', function () { resetActors(true); toast(GAMES[S.game].reset); });
  btnMode.addEventListener('click', function () { S.mode === 'game' ? toAnim() : toGame(); });
  $('btnPlayGame').addEventListener('click', function () { setMenu(false); toGame(); });
  $('btnPlayAnim').addEventListener('click', function () { setMenu(false); toAnim(); });
  $('btnRestart').addEventListener('click', function () { startGame(); });
  $('btnToAnim').addEventListener('click', function () { setMenu(false); toAnim(); });
  Array.prototype.forEach.call(doc.querySelectorAll('[data-resume]'), function (b) {
    b.addEventListener('click', function () { setPaused(false); });
  });
  $('btnFull').addEventListener('click', toggleFull);
  Array.prototype.forEach.call(doc.querySelectorAll('.gcard'), function (c) {
    c.addEventListener('click', function () { selectGame(c.dataset.game); });
  });

  function show(node, on) { if (node) node.hidden = !on; }

  function toggleFull() {
    var wrap = doc.querySelector('.stage-wrap');
    if (!doc.fullscreenElement) { (wrap.requestFullscreen || wrap.webkitRequestFullscreen || function () {}).call(wrap); }
    else { (doc.exitFullscreen || doc.webkitExitFullscreen || function () {}).call(doc); }
  }

  /* ------------------------------------------------------------- keyboard */
  var keys = {};
  doc.addEventListener('keydown', function (e) {
    if (e.repeat) { return; }
    var k = e.key.toLowerCase();
    keys[k] = true;
    if (k === ' ' || e.code === 'Space') { e.preventDefault(); grab(true); btnGrip.classList.add('armed'); }
    if (k === 'p' || k === 'з') { setPaused(!S.paused); }
    if (k === 'c' || k === 'с') { toggleRec(); }
    if (k === 's' || k === 'ы') { toggleSound(); }
    if (k === 'f' || k === 'а') { toggleFull(); }
    if (k === 'r' || k === 'к') { resetActors(true); }
    if (k === 'escape' || k === 'escape') { setMenu(!menuOpen); }
    if (k === '1') setTod('day');
    if (k === '2') setTod('evening');
    if (k === '3') setTod('night');
    if (k === 'enter' && menuOpen) { setMenu(false); toGame(); }
    if (e.key === 'ArrowUp') {
      var sl = (S.game === 'quad') ? elQuadSpeed : elSpeed;
      sl.value = Math.min(MAX_SPEED, (parseFloat(sl.value) || 0) + 5);
      (S.game === 'quad') ? readQuadSlider() : readSlider();
    }
    if (e.key === 'ArrowDown') {
      var sl2 = (S.game === 'quad') ? elQuadSpeed : elSpeed;
      sl2.value = Math.max(0, (parseFloat(sl2.value) || 0) - 5);
      (S.game === 'quad') ? readQuadSlider() : readSlider();
    }
  });
  doc.addEventListener('keyup', function (e) {
    var k = e.key.toLowerCase();
    keys[k] = false;
    if (k === ' ' || e.code === 'Space') { grab(false); btnGrip.classList.remove('armed'); }
  });
  doc.addEventListener('visibilitychange', function () { if (doc.hidden && S.started) setPaused(true); });

  var gripping = false;
  function grab(on) {
    gripping = !!on;
  }

  /* --------------------------------------------------------- камера/съёмка */
  function toggleRec() {
    if (S.game === 'quad') return;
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

  /* -------------------------------------------------------------- actors */
  function handPos() {
    return { x: G.ventX + 64, y: G.roofY - 34 };
  }
  function ripGrip(reason) {
    var a = S.grip.actor;
    if (a.mode !== 'hold') return;
    var h = handPos();
    a.mode = 'fly';
    a.x = h.x - 34; a.y = h.y - 6;
    a.vx = -(PX_PER_KMH * S.speed) * 0.55 - 260;   /* влево, против хода */
    a.vy = -260 - 320 * (S.speed / MAX_SPEED);
    a.vr = -240 - Math.random() * 260;
    a.rot = 0;
    S.flash = Math.max(S.flash, 0.35);
    scene.flinch && scene.flinch(1);
    toast('СРЫВАЕТ ВИСЕЛЬНИКА!', true);
    audio.thud();
    if (S.mode === 'game') loseLife(reason || 'viselnik');
    S.respawn.push({ who: 'grip', t: S.time + (S.mode === 'game' ? 2.6 : 3.4) });
  }
  function ripQuad() {
    var a = S.quad.actor;
    if (a.mode !== 'ride') return;
    a.mode = 'fly';
    if (S.game === 'quad') {
      /* срывается прямо с деки: подножка ≈ (542, 506) */
      a.x = 520; a.y = 486;
      a.vx = -(PX_PER_KMH * S.speed) * 0.6 - 320;   /* улетает ВЛЕВО */
      a.vy = -420;
    } else {
      a.x = G.quadX - 46; a.y = G.roofY - 190;
      a.vx = -(PX_PER_KMH * S.speed) * 0.6 - 320;
      a.vy = -420;
    }
    a.vr = -300 - Math.random() * 200;
    a.rot = 0;
    S.flash = Math.max(S.flash, 0.4);
    toast(S.game === 'quad' ? 'РАЙДЕР УЛЕТЕЛ ВЛЕВО!' : 'РАЙДЕР УЛЕТЕЛ ВЛЕВО!', true);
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
      a.vy += 1150 * dt;           /* гравитация */
      a.vx *= (1 - 0.25 * dt);
      a.rot += a.vr * dt;
      if (a.y > G.railY + 120 || a.x < -300) a.mode = 'gone';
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
          if (S.mode === 'anim') toast(r.who === 'grip' ? 'Висельник вернулся на крышу' : 'Райдер снова на месте');
        }
        S.gripMeter = Math.max(S.gripMeter, 0.55);
      }
    }
  }

  /* ----------------------------------------------------------- game flow */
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
    show(ovMenu, false); show(ovOver, false); show(ovPause, false);
    menuOpen = false;
    setPaused(false);
    renderLives();
    btnMode.textContent = '→ Анимация';
    toast('Газуй, но держись!');
  }
  function toGame() { show(ovMenu, false); menuOpen = false; startGame(); }
  function toAnim() {
    S.mode = 'anim';
    S.started = true;
    S.over = false;
    tagMode.textContent = 'АНИМАЦИЯ';
    btnMode.textContent = '→ Игра';
    resetActors(true);
    show(ovMenu, false); show(ovOver, false);
    menuOpen = false;
    /* в режиме анимации поезд сразу едет: возвращаем ползунок на крейсерскую скорость */
    if (parseFloat(elSpeed.value) < 1) elSpeed.value = 120;
    S.target = parseFloat(elSpeed.value) || 120;
    setSliderFill();
    if (S.game === 'quad') { S.quadTarget = S.target; elQuadSpeed.value = S.quadTarget; setQuadFill(); }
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
      var len = this.ctx.sampleRate * 2, buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate), ch = buf.getChannelData(0);
      for (var i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * 0.7;
      this.src = this.ctx.createBufferSource(); this.src.buffer = buf; this.src.loop = true;
      this.lp = this.ctx.createBiquadFilter(); this.lp.type = 'lowpass'; this.lp.frequency.value = 520;
      this.gain = this.ctx.createGain(); this.gain.gain.value = 0;
      this.src.connect(this.lp).connect(this.gain).connect(this.ctx.destination);
      this.src.start();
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
    if (menuOpen) {
      /* за меню сцена живёт: медленный проезд на фоне, но панель не трогаем */
      var real = S.speed;
      S.speed = 70; S.time += dt; S.worldX += 70 * PX_PER_KMH * dt;
      scene.update(S, dt);
      S.speed = real;
    } else {
      if (!S.paused) step(dt);
      scene.update(S, S.paused ? 0.0001 : dt);
    }
    uiClock += dt;
    if (uiClock > 0.1) { uiClock = 0; paintUI(); }
    requestAnimationFrame(frame);
  }

  function step(dt) {
    if (S.paused) return;                 /* пока пауза — ничего не двигается */
    S.dt = dt;
    S.time += dt;

    /* --- скорость: ползунок — это газ, мотор от него отстаёт --- */
    var follow = S.mode === 'game' ? 0.75 : 4.5;
    S.speed += (S.target - S.speed) * Math.min(1, follow * dt);
    if (Math.abs(S.target - S.speed) < 0.05) S.speed = S.target;
    var sn = S.speed / MAX_SPEED;

    /* --- BRP DS 450: своя скорость (в игре «BRP» это и есть главный газ) --- */
    if (S.game === 'quad') {
      S.quadTarget = S.target;
      elQuadSpeed.value = S.target; setQuadFill();
    } else if (S.quadLink) {
      S.quadTarget = S.target; elQuadSpeed.value = S.quadTarget; setQuadFill();
    }
    S.quadSpeed += (S.quadTarget - S.quadSpeed) * Math.min(1, 3.2 * dt);
    if (Math.abs(S.quadTarget - S.quadSpeed) < 0.05) S.quadSpeed = S.quadTarget;

    /* --- мир прокручивается --- */
    var scroll = S.speed * PX_PER_KMH;
    S.worldX += scroll * dt;
    S.wheelAngle += scroll * dt * (360 / (2 * Math.PI * (G.wheelR + 4))) * 0.25;
    S.distance += S.speed / 3600 * dt;

    /* --- шкала хвата: у висельника — хват, у райдера — равновесие --- */
    var hero = GAMES[S.game].hero;
    var act = S[hero].actor;
    var attached = (act.mode === 'hold' || act.mode === 'ride');
    if (attached) {
      var drain, refil;
      if (S.mode === 'game') {
        /* ветер вырывает хват; кнопка «ДЕРЖИСЬ!» (пробел) держит */
        drain = 0.04 + Math.pow(Math.max(0, sn - 0.3), 2.4) * 1.2;
        refil = gripping ? 1.5 : 0.02;
      } else {
        /* в анимации срывает только на максимуме, а шкала показывает, как близко к пределу */
        drain = sn > 0.88 ? (sn - 0.88) * 6 : 0;
        refil = 0.08;
      }
      S.gripMeter = clamp01(S.gripMeter + (refil - drain) * dt);
      if (S.mode === 'game' && S.gripMeter <= 0.001) {
        if (hero === 'grip') ripGrip(); else ripQuad();
      }
      /* предел: на максимальной скорости ветер срывает висельника */
      if (hero === 'grip' && S.speed >= MAX_SPEED - 0.4) ripGrip();
    } else {
      S.gripMeter = clamp01(S.gripMeter + 0.25 * dt);
    }

    /* --- райдер квадрика: на 160 км/ч его уносит ВЛЕВО --- */
    if (S.quad.actor.mode === 'ride' && S.quadSpeed >= MAX_SPEED - 0.4) {
      ripQuad();
      audio.blow();
    }

    /* --- очки --- */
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

    /* --- затухание эффектов --- */
    S.flash *= Math.pow(0.02, dt);
    if (S.flash < 0.002) S.flash = 0;

    /* автофлеши во время съёмки */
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
    /* ползунок показывает реальную скорость в режиме игры (мотор отстаёт) */
    if (S.mode === 'game' && doc.activeElement !== elSpeed && doc.activeElement !== elQuadSpeed) {
      elSpeed.value = S.target; setSliderFill();
      elQuadSpeed.value = S.quadTarget; setQuadFill();
    }
  }

  /* --------------------------------------------------------------- boot */
  S.target = parseFloat(elSpeed.value) || 0;
  S.quadTarget = parseFloat(elQuadSpeed.value) || 0;
  S.quadSpeed = S.quadTarget;
  setSliderFill(); setQuadFill(); setQuadLinkChip();
  applyGameUi();
  renderLives();
  S.speed = 0; S.target = 0;
  S.started = false;
  setMenu(true);
  requestAnimationFrame(frame);

  /* dev/test hook: headless-рендеры управляют сценой детерминированно */
  global.Slavagame = {
    S: S, scene: scene, step: step, frame: frame,
    tick: function (dt) { if (!S.paused) step(dt); scene.update(S, S.paused ? 0.0001 : dt); },
    setTod: setTod, setSpeed: function (v) { S.speed = S.target = v; },
    setQuadSpeed: function (v) { S.quadSpeed = S.quadTarget = v; elQuadSpeed.value = v; setQuadFill(); },
    selectGame: selectGame, setDevice: setDevice, setMenu: setMenu,
    ripGrip: ripGrip, ripQuad: ripQuad, resetActors: resetActors,
    startGame: startGame, toAnim: toAnim, shoot: shoot, toast: toast,
    get sceneApi() { return scene; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
