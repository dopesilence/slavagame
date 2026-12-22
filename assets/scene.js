/*
 * slavagame — 2D vector scene engine (pure SVG, procedural, no bitmaps)
 *
 * Composition:
 *   • Скоростной поезд «Сапсан» едет ВПРАВО (world scrolls left past the camera).
 *   • На крыше, справа налево: квадроцикл BRP DS 450 на задних колёсах (wheelie) с райдером
 *     во всём чёрном в вязаной балаклаве — стоит и смотрит ВПРАВО (по ходу).
 *   • Оператор: сидит на крыше, весь в чёрном, балаклава с прорезью для глаз, смотрит ВЛЕВО
 *     и снимает на камеру.
 *   • Висельник: держится за крышевой дефлектор, смотрит ВЛЕВО, на ветру развевается флагом
 *     и срывается/улетает ВЛЕВО на максимальной скорости.
 *
 * Relative wind on the roof blows toward -x (to the left / rear of the train): the train moves
 * +x through still air, so everything loose streams to the left and a detached body is left
 * behind — i.e. it "flies off to the left".
 *
 * Public API: SlavagameScene.createStage(svgElement) -> { applyPalette, update, rip helpers, G }
 */
(function (global) {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var SVGW = 1600, SVGH = 900;

  /* ------------------------------------------------------------- primitives */
  function el(tag, attrs, parent) {
    var n = document.createElementNS(NS, tag);
    if (attrs) for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }
  function set(n, attrs) { for (var k in attrs) n.setAttribute(k, attrs[k]); return n; }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function P(x, y) { return { x: x, y: y }; }
  function mixp(a, b, t) { return P(lerp(a.x, b.x, t), lerp(a.y, b.y, t)); }

  /* polyline through points, smoothed, as a path string. pts = [P,P,...] */
  function flow(pts) {
    var d = 'M' + pts[0].x.toFixed(1) + ' ' + pts[0].y.toFixed(1);
    for (var i = 1; i < pts.length - 1; i++) {
      var a = pts[i], b = pts[i + 1];
      d += ' Q' + a.x.toFixed(1) + ' ' + a.y.toFixed(1) + ' ' + ((a.x + b.x) / 2).toFixed(1) + ' ' + ((a.y + b.y) / 2).toFixed(1);
    }
    var last = pts[pts.length - 1];
    d += ' L' + last.x.toFixed(1) + ' ' + last.y.toFixed(1);
    return d;
  }
  /* tapered ribbon along a spine (torso, coat) */
  function ribbon(a, b, wa, wb, round) {
    var dx = b.x - a.x, dy = b.y - a.y, L = Math.sqrt(dx * dx + dy * dy) || 1;
    var nx = -dy / L, ny = dx / L;
    var p1 = P(a.x + nx * wa, a.y + ny * wa), p2 = P(b.x + nx * wb, b.y + ny * wb);
    var p3 = P(b.x - nx * wb, b.y - ny * wb), p4 = P(a.x - nx * wa, a.y - ny * wa);
    var cap = round === false ? ('L' + p2.x.toFixed(1) + ' ' + p2.y.toFixed(1))
      : ('C' + (b.x + nx * wb * 1.5).toFixed(1) + ' ' + (b.y + ny * wb * 1.5).toFixed(1) +
         ' ' + (b.x - nx * wb * 1.5).toFixed(1) + ' ' + (b.y - ny * wb * 1.5).toFixed(1) +
         ' ' + p3.x.toFixed(1) + ' ' + p3.y.toFixed(1));
    return 'M' + p1.x.toFixed(1) + ' ' + p1.y.toFixed(1) + ' L' + p2.x.toFixed(1) + ' ' + p2.y.toFixed(1) +
      ' ' + cap + ' L' + p4.x.toFixed(1) + ' ' + p4.y.toFixed(1) +
      ' C' + (a.x - nx * wa * 1.4).toFixed(1) + ' ' + (a.y - ny * wa * 1.4).toFixed(1) +
      ' ' + (a.x + nx * wa * 1.4).toFixed(1) + ' ' + (a.y + ny * wa * 1.4).toFixed(1) +
      ' ' + p1.x.toFixed(1) + ' ' + p1.y.toFixed(1) + ' Z';
  }
  /* a cloth tail streaming from (p) toward dir over `len`, rippling with time */
  function stream(p, dir, len, amp, t, phase, waves) {
    var pts = [P(p.x, p.y)], n = waves || 4, i;
    for (i = 1; i <= n; i++) {
      var f = i / n;
      var dy = p.y + amp * f * Math.sin(t * 8.5 + phase + f * 3.6) + amp * 0.25 * f + 10 * f * f;
      pts.push(P(p.x + dir * len * f, dy));
    }
    return pts;
  }
  function makeRnd(seed) {
    var s = seed >>> 0;
    return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  }

  /* ============================================================ figure rig */
  /* key-point driven humanoid, drawn in LOCAL coords, faces -x.
     Root of the local system = the point given by the actor's group transform.
     Shared by every scene (train roof + the standalone quad game). */
  var FS = 0.76;   /* figure scale — the rig is authored ~210u tall */
  function makeFigure(parent) {
    var g = el('g', null, parent);
    var inner = el('g', null, g);          /* scaled per actor; the pose lives inside */
    var legFar = el('path', { fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'stroke-width': 23 }, inner);
    var legNear = el('path', { fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'stroke-width': 26 }, inner);
    var tail = el('path', { fill: 'none', 'stroke-linecap': 'round', 'stroke-width': 15 }, inner);   /* coat tail */
    var torso = el('path', {}, inner);
    var armFar = el('path', { fill: 'none', 'stroke-linecap': 'round', 'stroke-width': 18 }, inner);
    var scarf = el('path', { fill: 'none', 'stroke-linecap': 'round', 'stroke-width': 16 }, inner);
    var headG = el('g', null, inner);
    /* balaclava (local head space: centre of the skull at 0,0, face toward -x) */
    el('path', { d: 'M-2 30 C 22 30 34 14 34 -10 C 34 -36 18 -52 -4 -52 C -28 -52 -42 -34 -42 -10 C -42 12 -26 30 -2 30 Z', fill: '#0e1217' }, headG);
    var knit = el('g', { opacity: 0.45 }, headG);
    for (var ki = 0; ki < 6; ki++) {
      el('path', { d: 'M' + (-38 + ki * 13) + ' -30 C ' + (-42 + ki * 13) + ' -10 ' + (-42 + ki * 13) + ' 8 ' + (-38 + ki * 13) + ' 26',
        stroke: '#232b36', 'stroke-width': 3, fill: 'none' }, knit);
    }
    var rim = el('path', { d: 'M-4 -52 C 18 -52 34 -34 34 -10 C 34 10 24 24 8 29', fill: 'none', 'stroke-width': 5, 'stroke-linecap': 'round' }, headG);
    /* eye slit: skin gap, brow shadow, two eyes looking -x */
    var slit = el('path', { d: 'M-40 -16 C -32 -26 -12 -26 -4 -16 C -12 -6 -32 -6 -40 -16 Z', fill: '#e8c9a6' }, headG);
    var eyeL = el('circle', { cx: -30, cy: -16, r: 4.6, fill: '#10161d' }, headG);
    var eyeR = el('circle', { cx: -14, cy: -16, r: 4.2, fill: '#10161d' }, headG);
    el('path', { d: 'M-41 -19 C -32 -30 -11 -30 -3 -19', stroke: '#05080c', 'stroke-width': 4.5, fill: 'none' }, headG);
    el('path', { d: 'M-40 -8 C -30 -3 -12 -3 -4 -8', stroke: '#05080c', 'stroke-width': 3, fill: 'none', opacity: 0.8 }, headG);
    /* balaclava knot at the back of the skull, blown by the wind */
    var knot = el('path', { fill: 'none', 'stroke-linecap': 'round', 'stroke-width': 12 }, headG);
    var acc = el('g', null, inner);
    return {
      g: g, inner: inner, legFar: legFar, legNear: legNear, torso: torso, armFar: armFar, armNear: null,
      tail: tail, scarf: scarf, headG: headG, knot: knot, acc: acc,
      rim: rim, slit: slit, knit: knit, eyeL: eyeL, eyeR: eyeR, skull: headG.firstChild
    };
  }
  /* add the near arm after the head so it overlaps the torso */
  function addArm(st) {
    st.armNear = el('path', { fill: 'none', 'stroke-linecap': 'round', 'stroke-width': 20 }, st.inner);
    return st;
  }
  function paintFigure(st, pal) {
    st.torso.setAttribute('fill', pal.figure);
    st.legFar.setAttribute('stroke', pal.figureBack);
    st.legNear.setAttribute('stroke', pal.figure);
    st.armFar.setAttribute('stroke', pal.figureBack);
    if (st.armNear) st.armNear.setAttribute('stroke', pal.figure);
    st.tail.setAttribute('stroke', pal.figureBack);
    st.scarf.setAttribute('stroke', pal.figureBack);
    st.knot.setAttribute('stroke', pal.figure);
    st.rim.setAttribute('stroke', pal.rim);
    st.rim.setAttribute('opacity', (pal.rimOp * 0.8).toFixed(2));
    st.skull.setAttribute('fill', pal.figure);
    st.slit.setAttribute('fill', pal.skin);
    Array.prototype.forEach.call(st.knit.childNodes, function (n) { n.setAttribute('stroke', pal.headband); });
    st.eyeL.setAttribute('fill', pal.band); st.eyeR.setAttribute('fill', pal.band);
  }
  /* --------------------------------------------------- figure pose applier */
  /* pose = { hip, chest, head, headA, kneeF, footF, kneeN, footN, elbowF, handF,
             elbowN, handN, tail, scarf, knot, acc } */
  /* groupTransform must already contain the figure scale (FS) and the facing flip */
  function applyPose(st, pose, groupTransform) {
    set(st.g, { transform: groupTransform });
    st.torso.setAttribute('d', ribbon(pose.hip, pose.chest, pose.wHip || 21, pose.wChest || 27));
    st.legFar.setAttribute('d', flow([pose.hip, pose.kneeF, pose.footF]));
    st.legNear.setAttribute('d', flow([pose.hip, pose.kneeN, pose.footN]));
    st.armFar.setAttribute('d', flow([mixp(pose.chest, pose.hip, 0.18), pose.elbowF, pose.handF]));
    if (st.armNear) st.armNear.setAttribute('d', flow([mixp(pose.chest, pose.hip, 0.26), pose.elbowN, pose.handN]));
    set(st.headG, { transform: 'translate(' + pose.head.x.toFixed(1) + ',' + pose.head.y.toFixed(1) + ') rotate(' + (pose.headA || 0).toFixed(1) + ')' });
    st.tail.setAttribute('d', flow(pose.tail));
    st.scarf.setAttribute('d', flow(pose.scarf));
    st.knot.setAttribute('d', flow(pose.knot));
    if (pose.acc) set(st.acc, { transform: pose.acc, opacity: pose.accOp === undefined ? 1 : pose.accOp });
    else st.acc.setAttribute('opacity', 0);
  }
  /* wind helper: cloth streaming toward -x (rear) in local space */
  function cloth(p, len, amp, t, ph, dir) { return stream(p, dir === undefined ? -1 : dir, len, amp, t, ph, 4); }
  /* shared pose for a body torn off and flying away */
  function flyerPose(a, t) {
    var f1 = Math.sin(t * 11 + a.phase), f2 = Math.cos(t * 12.6 + a.phase);
    return {
      hip: P(0, 4), chest: P(-6, -66), wHip: 22, wChest: 28,
      head: P(-10, -108), headA: f1 * 16,
      kneeF: P(-40, 26 + f1 * 14), footF: P(-72, 4 + f1 * 26),
      kneeN: P(-30, 42 - f2 * 12), footN: P(-64, 44 - f2 * 20),
      elbowF: P(-40, -80 + f2 * 14), handF: P(-66, -104 + f2 * 22),
      elbowN: P(24, -74 - f1 * 12), handN: P(52, -92 - f1 * 18),
      tail: cloth(P(-6, -30), 46, 13, t, a.phase, -1),
      scarf: cloth(P(-12, -84), 58, 15, t, a.phase + 1.2, -1),
      knot: cloth(P(20, -112), 26, 10, t, a.phase + 2, 1)
    };
  }

  /* ------------------------------------------------------------ geometry */
  var G = {
    W: SVGW, H: SVGH,
    horizon: 552,
    roofY: 356,
    skirtY: 682,
    railY: 744,
    wheelY: 712,
    wheelR: 32,
    winTop: 400,
    winBot: 474,
    carBack: -620,
    roofFlatEnd: 1150,   /* where the nose curve begins */
    noseTip: 1524,
    wireY: 172,          /* contact wire */
    /* roof anchors, right to left */
    quadX: 1012,         /* rear-wheel contact point of the quad */
    camX: 706,           /* cameraman seat */
    ventX: 474,          /* the vent the hanging guy holds */
    pantX: 196
  };

  /* ------------------------------------------------------------- palettes */
  var PALETTE = {
    day: {
      label: 'День',
      skyTop: '#2f80c8', skyMid: '#7dbce8', skyBot: '#d8eefb',
      sun: '#fff7d4', sunX: 1270, sunY: 132, sunR: 50, sunOp: 1, moonOp: 0, starOp: 0,
      cloud: '#ffffff', cloudOp: 0.95,
      ridgeFar: '#9fc0b1', ridgeMid: '#7fa892', hillNear: '#5f8f72',
      tree: '#356f4c', treeDark: '#28583c', trunk: '#4a3a2c',
      field: '#9dc47f', ground: '#7fae64', groundDark: '#5f8b4d',
      pole: '#7d7365', wire: '#4f5b64',
      tie: '#6a564a', ballast: '#a49a8c', rail: '#c3ccd2',
      body: '#f4f8fb', bodyShade: '#c6d2dc', band: '#153353', stripe: '#d81f37',
      stripe2: '#2a72b0', glass: '#2a4459', glassLit: '#9fdcf7', skirt: '#3b4854',
      metal: '#5d6a76', shadow: '#1d2a31', shadowOp: 0.26,
      figure: '#0e1217', figureBack: '#171d25', figureEdge: '#8fa9bd', rim: '#ffffff', rimOp: 0.3,
      skin: '#e8c9a6', headband: '#20272f',
      headlight: 0, spark: 0.3, glow: 0,
      ui: { panel: '#0d1b26', panel2: '#14293a', text: '#e9f3f9', accent: '#57c6ff', warn: '#ff8a3d' }
    },
    evening: {
      label: 'Вечер',
      skyTop: '#2a2154', skyMid: '#94506b', skyBot: '#f7b173',
      sun: '#ffd9a0', sunX: 1440, sunY: 428, sunR: 76, sunOp: 1, moonOp: 0.12, starOp: 0.3,
      cloud: '#f7bd92', cloudOp: 0.85,
      ridgeFar: '#5f4c72', ridgeMid: '#4a3d5e', hillNear: '#38314c',
      tree: '#241f38', treeDark: '#191627', trunk: '#241d24',
      field: '#6b5266', ground: '#4e4059', groundDark: '#3a3046',
      pole: '#332a40', wire: '#3d3450',
      tie: '#3a2f33', ballast: '#5b4f57', rail: '#93817d',
      body: '#e8dade', bodyShade: '#a98f98', band: '#241d38', stripe: '#c8213f',
      stripe2: '#3d5b91', glass: '#1d1730', glassLit: '#ffca7a', skirt: '#2b2438',
      metal: '#4a4156', shadow: '#191325', shadowOp: 0.34,
      figure: '#0f0f18', figureBack: '#1a1a26', figureEdge: '#d79a63', rim: '#ffc489', rimOp: 0.6,
      skin: '#e6bb92', headband: '#241f2c',
      headlight: 0.55, spark: 0.7, glow: 0.4,
      ui: { panel: '#190f24', panel2: '#2a1836', text: '#ffeadd', accent: '#ffb46b', warn: '#ff6b57' }
    },
    night: {
      label: 'Ночь',
      skyTop: '#04081a', skyMid: '#0b1636', skyBot: '#1a2c56',
      sun: '#e9f0ff', sunX: 336, sunY: 120, sunR: 38, sunOp: 1, moonOp: 1, starOp: 1,
      cloud: '#1e2b4d', cloudOp: 0.8,
      ridgeFar: '#142241', ridgeMid: '#101b34', hillNear: '#0c1428',
      tree: '#080f22', treeDark: '#050a18', trunk: '#0a0f1a',
      field: '#131f3c', ground: '#0f1830', groundDark: '#0a1122',
      pole: '#182236', wire: '#263a55',
      tie: '#141a26', ballast: '#242e40', rail: '#54708c',
      body: '#93a3b8', bodyShade: '#5b6b80', band: '#0a1424', stripe: '#7a1a2a',
      stripe2: '#1b3f66', glass: '#08111c', glassLit: '#ffd27a', skirt: '#101722',
      metal: '#39485c', shadow: '#03060c', shadowOp: 0.5,
      figure: '#070a10', figureBack: '#0f151e', figureEdge: '#5f92c4', rim: '#a8d8ff', rimOp: 0.75,
      skin: '#c9a785', headband: '#151c26',
      headlight: 1, spark: 1, glow: 1,
      ui: { panel: '#060c17', panel2: '#0e1a2c', text: '#dce9f7', accent: '#6ce0c8', warn: '#ff7a45' }
    }
  };

  /* ============================================================ the stage */
  function createStage(svg) {
    var rnd = makeRnd(20261222);
    set(svg, { viewBox: '0 0 ' + SVGW + ' ' + SVGH });
    var defs = el('defs', null, svg);

    /* ---- gradients / filters ---- */
    var sky = el('linearGradient', { id: 'g-sky', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    var skyStops = [
      el('stop', { offset: '0%', 'stop-color': '#2f80c8' }, sky),
      el('stop', { offset: '55%', 'stop-color': '#7dbce8' }, sky),
      el('stop', { offset: '100%', 'stop-color': '#d8eefb' }, sky)
    ];
    var sunG = el('radialGradient', { id: 'g-sun' }, defs);
    el('stop', { offset: '0%', 'stop-color': '#fff7d4', 'stop-opacity': 0.9 }, sunG);
    el('stop', { offset: '45%', 'stop-color': '#ffe9a8', 'stop-opacity': 0.4 }, sunG);
    el('stop', { offset: '100%', 'stop-color': '#ffe9a8', 'stop-opacity': 0 }, sunG);

    var bodyG = el('linearGradient', { id: 'g-body', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    var bodyStops = [
      el('stop', { offset: '0%', 'stop-color': '#ffffff' }, bodyG),
      el('stop', { offset: '40%', 'stop-color': '#f4f8fb' }, bodyG),
      el('stop', { offset: '100%', 'stop-color': '#c6d2dc' }, bodyG)
    ];
    var glassG = el('linearGradient', { id: 'g-glass', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    var glassStops = [
      el('stop', { offset: '0%', 'stop-color': '#43607a' }, glassG),
      el('stop', { offset: '46%', 'stop-color': '#2a4459' }, glassG),
      el('stop', { offset: '100%', 'stop-color': '#1b2c3c' }, glassG)
    ];
    var wheelG = el('linearGradient', { id: 'g-wheel', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    el('stop', { offset: '0%', 'stop-color': '#59646f' }, wheelG);
    el('stop', { offset: '100%', 'stop-color': '#1b222a' }, wheelG);
    var beamG = el('linearGradient', { id: 'g-beam', x1: 0, y1: 0, x2: 1, y2: 0 }, defs);
    el('stop', { offset: '0%', 'stop-color': '#fff6d2', 'stop-opacity': 0.5 }, beamG);
    el('stop', { offset: '100%', 'stop-color': '#fff6d2', 'stop-opacity': 0 }, beamG);
    var vigG = el('linearGradient', { id: 'g-vig', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    el('stop', { offset: '0%', 'stop-color': '#000000', 'stop-opacity': 0.22 }, vigG);
    el('stop', { offset: '34%', 'stop-color': '#000000', 'stop-opacity': 0 }, vigG);
    el('stop', { offset: '100%', 'stop-color': '#000000', 'stop-opacity': 0.3 }, vigG);
    var blur1 = el('filter', { id: 'f-b1', x: '-25%', y: '-25%', width: '150%', height: '150%' }, defs);
    el('feGaussianBlur', { stdDeviation: 3 }, blur1);
    var blur2 = el('filter', { id: 'f-b2', x: '-35%', y: '-35%', width: '170%', height: '170%' }, defs);
    el('feGaussianBlur', { stdDeviation: 9 }, blur2);

    /* ---- layer order: sky, celestial, clouds, ridges, village, trees, masts,
           wires, ground, track, train, actors, foreground, fx ---- */
    var skyRect = el('rect', { x: 0, y: 0, width: SVGW, height: SVGH, fill: 'url(#g-sky)' }, svg);
    var L = {};
    L.celestial = el('g', { id: 'celestial' }, svg);
    var sunHalo = el('circle', { cx: 1270, cy: 132, r: 190, fill: 'url(#g-sun)' }, L.celestial);
    var sunDisc = el('circle', { cx: 1270, cy: 132, r: 50, fill: '#fff7d4' }, L.celestial);
    var moon = el('g', { opacity: 0 }, L.celestial);
    el('circle', { cx: 336, cy: 120, r: 38, fill: '#e9f0ff' }, moon);
    el('circle', { cx: 322, cy: 108, r: 7, fill: '#c7d5ef', opacity: 0.75 }, moon);
    el('circle', { cx: 350, cy: 136, r: 5, fill: '#c7d5ef', opacity: 0.65 }, moon);
    el('circle', { cx: 340, cy: 104, r: 3.5, fill: '#c7d5ef', opacity: 0.6 }, moon);
    var stars = el('g', { opacity: 0 }, L.celestial);
    for (var i = 0; i < 130; i++) {
      var st = el('circle', {
        cx: (rnd() * SVGW).toFixed(1), cy: (rnd() * 420).toFixed(1), r: (0.7 + rnd() * 1.8).toFixed(1),
        fill: '#eaf2ff', opacity: (0.3 + rnd() * 0.7).toFixed(2)
      }, stars);
    }

    L.clouds = el('g', { id: 'clouds' }, svg);
    L.ridgeFar = el('g', { id: 'ridge-far' }, svg);
    L.ridgeMid = el('g', { id: 'ridge-mid' }, svg);
    L.village = el('g', { id: 'village' }, svg);
    L.trees = el('g', { id: 'trees' }, svg);
    L.masts = el('g', { id: 'masts' }, svg);
    L.wires = el('g', { id: 'wires' }, svg);
    L.ground = el('g', { id: 'ground' }, svg);
    L.track = el('g', { id: 'track' }, svg);

    /* ---- clouds ---- */
    var cloudItems = [];
    for (i = 0; i < 8; i++) {
      var cg = el('g', null, L.clouds);
      var cw = 110 + rnd() * 200;
      el('ellipse', { cx: 0, cy: 0, rx: cw * 0.5, ry: cw * 0.15 }, cg);
      el('ellipse', { cx: -cw * 0.2, cy: -cw * 0.08, rx: cw * 0.3, ry: cw * 0.17 }, cg);
      el('ellipse', { cx: cw * 0.14, cy: -cw * 0.1, rx: cw * 0.26, ry: cw * 0.15 }, cg);
      el('ellipse', { cx: cw * 0.34, cy: -cw * 0.02, rx: cw * 0.18, ry: cw * 0.11 }, cg);
      cloudItems.push({ n: cg, x: rnd() * 2600, y: 60 + rnd() * 200, s: 0.6 + rnd() * 0.8 });
    }

    /* ---- recycled scenery ---- */
    function recycler(group, count, span, factor, y, smin, smax, factory) {
      var items = [];
      for (var i2 = 0; i2 < count; i2++) {
        items.push({
          n: factory(i2, group), x: (i2 / count) * span + (rnd() - 0.5) * (span / count) * 0.9,
          y: y + (rnd() - 0.5) * 14, s: lerp(smin, smax, rnd())
        });
      }
      return {
        items: items, span: span, factor: factor,
        draw: function (off) {
          for (var k = 0; k < items.length; k++) {
            var it = items[k], x = it.x - off * this.factor;
            x = ((x % this.span) + this.span) % this.span;
            if (x > this.span - 140) x -= this.span;
            it.cur = x - 140;
            set(it.n, { transform: 'translate(' + it.cur.toFixed(1) + ',' + it.y.toFixed(1) + ') scale(' + it.s.toFixed(3) + ')' });
          }
        }
      };
    }

    /* ---- distant ridges (they rise ABOVE the train roof so parallax reads) ---- */
    var RIDGE_SPAN = 2600;
    function ridgePath(h, amp1, amp2, step) {
      var d = 'M0 ' + h, x, y;
      for (x = 0; x <= RIDGE_SPAN + 300; x += step) {
        y = h - (h * 0.22) - (Math.sin(x * 0.0032) * 0.5 + 0.5) * amp1 - (Math.sin(x * 0.0091 + 1.4) * 0.5 + 0.5) * amp2;
        d += ' L' + x + ' ' + y.toFixed(1);
      }
      d += ' L' + (RIDGE_SPAN + 300) + ' ' + h + ' L0 ' + h + ' Z';
      return d;
    }
    var ridgeFarH = 300;
    var ridgeFar = el('path', { d: ridgePath(ridgeFarH, 150, 70, 30) }, L.ridgeFar);
    var ridgeMid = el('path', { d: ridgePath(240, 110, 60, 26) }, L.ridgeMid);

    /* ---- village / industrial silhouettes on the horizon ---- */
    function makeHouse(k, parent) {
      var g = el('g', null, parent);
      var w = 34 + rnd() * 44, h = 40 + rnd() * 54;
      if (k % 3 === 0) { /* pylon-ish tower */
        el('path', { d: 'M-14 0 L-6 ' + (-h) + ' L6 ' + (-h) + ' L14 0 Z M-10 ' + (-h * 0.6) + ' L10 ' + (-h * 0.6), 'stroke-width': 5, fill: 'none' }, g);
      } else {
        el('rect', { x: -w / 2, y: -h, width: w, height: h }, g);
        el('path', { d: 'M' + (-w / 2 - 7) + ' ' + (-h) + ' L0 ' + (-h - 20) + ' L' + (w / 2 + 7) + ' ' + (-h) + ' Z' }, g);
        if (rnd() > 0.55) el('rect', { x: -w / 2 + 4, y: -h - 40, width: 10, height: 40 }, g);
      }
      return g;
    }
    var village = recycler(L.village, 6, 2600, 0.24, G.horizon + 14, 1.0, 1.7, makeHouse);

    /* ---- trees ---- */
    function makeTree(k, parent) {
      var g = el('g', null, parent);
      var h = 90 + rnd() * 100, w = 30 + rnd() * 30, spruce = rnd() < 0.45;
      el('rect', { x: -6, y: -h * 0.36, width: 12, height: h * 0.38, rx: 3 }, g);
      if (spruce) {
        el('path', { d: 'M0 ' + (-h) + ' L' + w * 0.6 + ' ' + (-h * 0.34) + ' L' + (-w * 0.6) + ' ' + (-h * 0.34) + ' Z' }, g);
        el('path', { d: 'M0 ' + (-h * 0.9) + ' L' + w * 0.85 + ' ' + (-h * 0.06) + ' L' + (-w * 0.85) + ' ' + (-h * 0.06) + ' Z', opacity: 0.8 }, g);
      } else {
        el('ellipse', { cx: 0, cy: -h * 0.68, rx: w * 0.9, ry: h * 0.4 }, g);
        el('ellipse', { cx: -w * 0.5, cy: -h * 0.5, rx: w * 0.55, ry: h * 0.26, opacity: 0.85 }, g);
        el('ellipse', { cx: w * 0.44, cy: -h * 0.56, rx: w * 0.5, ry: h * 0.24, opacity: 0.85 }, g);
      }
      return g;
    }
    var trees = recycler(L.trees, 18, 2400, 0.36, G.horizon + 30, 0.8, 1.35, makeTree);

    /* ---- catenary masts ---- */
    function makeMast(k, parent) {
      var g = el('g', null, parent);
      el('rect', { x: -9, y: -624, width: 18, height: 624, rx: 5 }, g);
      el('path', { d: 'M9 -560 L34 -616 L40 -616 L17 -560 Z' }, g);            /* brace */
      el('rect', { x: 4, y: -612, width: 118, height: 11, rx: 5 }, g);          /* cantilever */
      el('rect', { x: 4, y: -572, width: 96, height: 9, rx: 4 }, g);
      el('rect', { x: 112, y: -604, width: 9, height: 30, rx: 4 }, g);          /* insulator */
      el('circle', { cx: 116, cy: -574, r: 7 }, g);
      el('rect', { x: -20, y: -14, width: 42, height: 16, rx: 3 }, g);
      return g;
    }
    var masts = recycler(L.masts, 5, 2100, 1.0, G.railY + 44, 1, 1, makeMast);

    /* ---- wires ---- */
    var wireContact = el('path', { d: '', stroke: '#4f5b64', 'stroke-width': 3.5, fill: 'none' }, L.wires);
    var wireMess = el('path', { d: '', stroke: '#4f5b64', 'stroke-width': 2.5, fill: 'none', opacity: 0.8 }, L.wires);
    var wireDrop = el('path', { d: '', stroke: '#4f5b64', 'stroke-width': 2, fill: 'none', opacity: 0.7 }, L.wires);

    /* ---- ground ---- */
    var fieldFar = el('rect', { x: -100, y: G.horizon, width: SVGW + 200, height: SVGH - G.horizon }, L.ground);
    var fieldNear = el('rect', { x: -100, y: G.horizon + 96, width: SVGW + 200, height: SVGH }, L.ground);
    var grassStrip = el('g', null, L.ground);
    var grassItems = [];
    for (i = 0; i < 20; i++) grassItems.push({ n: el('ellipse', { rx: 46, ry: 12 }, grassStrip), x: i * 128, y: G.horizon + 92, s: 1 });
    var fenceG = el('g', null, L.ground);
    var fenceItems = [];
    for (i = 0; i < 18; i++) {
      var fg = el('g', null, fenceG);
      el('rect', { x: -4, y: -56, width: 8, height: 56, rx: 3 }, fg);
      el('rect', { x: -40, y: -50, width: 76, height: 6, rx: 3 }, fg);
      el('rect', { x: -40, y: -28, width: 76, height: 6, rx: 3 }, fg);
      fenceItems.push({ n: fg, x: i * 146, y: G.railY + 62, s: 1 });
    }

    /* ---- track ---- */
    var ballast = el('path', {
      d: 'M-100 ' + (G.railY + 92) + ' L' + (SVGW + 100) + ' ' + (G.railY + 92) +
         ' L' + (SVGW + 100) + ' ' + (G.railY - 30) + ' L-100 ' + (G.railY - 30) + ' Z'
    }, L.track);
    var tiesG = el('g', null, L.track);
    var tieItems = [];
    for (i = 0; i < 36; i++) tieItems.push({ n: el('rect', { x: -19, y: -8, width: 38, height: 17, rx: 4 }, tiesG), x: i * 62, y: G.railY + 14, s: 1 });
    var railFar = el('rect', { x: -100, y: G.railY - 16, width: SVGW + 200, height: 8, rx: 4 }, L.track);
    var railNear = el('rect', { x: -100, y: G.railY + 34, width: SVGW + 200, height: 11, rx: 5 }, L.track);

    /* ================================================================ TRAIN */
    var trainShadow = el('ellipse', { cx: 460, cy: G.railY + 46, rx: 1080, ry: 22, fill: '#000', opacity: 0.25 }, svg);
    var train = el('g', { id: 'train' }, svg);
    var body = el('g', { id: 'train-body' }, train);

    var clipShell = el('clipPath', { id: 'clip-shell' }, defs);
    var shellD = 'M' + G.carBack + ' ' + G.roofY +
      ' L' + (G.roofFlatEnd - 120) + ' ' + G.roofY +
      ' C1330 ' + (G.roofY + 4) + ' 1418 396 1478 474' +
      ' C' + G.noseTip + ' 512 ' + (G.noseTip + 4) + ' 566 ' + (G.noseTip - 22) + ' 606' +
      ' C1478 646 1432 668 1390 674' +
      ' L' + G.carBack + ' ' + G.skirtY + ' Z';
    el('path', { d: shellD, fill: 'url(#g-body)' }, body);
    el('path', { d: shellD }, clipShell);
    var skin = el('g', { 'clip-path': 'url(#clip-shell)' }, body);

    /* roof sheen + rain gutter */
    el('path', {
      d: 'M' + G.carBack + ' ' + G.roofY + ' L1030 ' + G.roofY +
         ' C1200 ' + (G.roofY + 3) + ' 1320 372 1400 400 L1400 412 C1320 384 1200 366 1030 364 L' + G.carBack + ' 364 Z',
      fill: '#ffffff', opacity: 0.5
    }, body);
    var roofEdge = el('rect', { x: G.carBack, y: G.roofY - 9, width: 1160, height: 10, rx: 5 }, body);

    /* window band */
    el('path', {
      d: 'M' + G.carBack + ' ' + G.winTop + ' L1120 ' + G.winTop +
         ' C1206 ' + (G.winTop + 2) + ' 1276 ' + (G.winTop + 26) + ' 1336 ' + (G.winTop + 70) +
         ' L1336 ' + G.winBot + ' L' + G.carBack + ' ' + G.winBot + ' Z',
      fill: 'url(#g-glass)'
    }, body);
    /* coach windows (lit at night) */
    var winGlow = el('g', { id: 'win-glow', opacity: 0 }, body);
    for (i = 0; i < 12; i++) {
      var wx = -600 + i * 142;
      if (wx > 1090) break;
      el('rect', { x: wx, y: G.winTop + 10, width: 104, height: 62, rx: 12, fill: '#ffd27a' }, winGlow);
    }
    /* window mullions */
    var mull = el('g', { opacity: 0.5 }, body);
    for (i = 0; i < 13; i++) {
      var mx = -600 + i * 142 + 118;
      if (mx > 1100) break;
      el('rect', { x: mx, y: G.winTop, width: 12, height: 76, fill: '#c6d2dc' }, mull);
    }
    /* doors */
    [140, 800].forEach(function (dx) {
      el('rect', { x: dx, y: G.winTop - 10, width: 52, height: 264, rx: 14, fill: '#cdd8e2', opacity: 0.5 }, body);
      el('rect', { x: dx + 6, y: G.winTop + 8, width: 40, height: 64, rx: 9, fill: '#22384b' }, body);
    });

    /* livery: blue sweep + red stripe (РЖД-ish) */
    el('path', { d: 'M' + G.carBack + ' 592 L1500 592 L1500 618 L' + G.carBack + ' 618 Z', fill: '#2a72b0' }, skin);
    var stripeRed = el('path', { d: 'M' + G.carBack + ' 620 L1500 620 L1500 646 L' + G.carBack + ' 646 Z', fill: '#d81f37' }, skin);
    /* skirt shadow band */
    el('path', { d: 'M' + G.carBack + ' 646 L1500 646 L1500 700 L' + G.carBack + ' 700 Z', fill: '#3b4854' }, skin);
    /* nose sweep accent following the shell */
    el('path', { d: 'M1300 592 C1390 594 1452 610 1500 640 L1500 656 C1446 624 1386 612 1300 612 Z', fill: '#2a72b0', opacity: 0.9 }, skin);
    /* car joints (two more cars behind, off-screen but the seam reads) */
    [-260, 380].forEach(function (jx) {
      el('rect', { x: jx, y: G.roofY + 6, width: 16, height: 640, fill: '#a7b5c1', opacity: 0.55 }, body);
      el('path', { d: 'M' + (jx - 26) + ' ' + G.roofY + ' L' + (jx - 26) + ' 682 L' + (jx + 42) + ' 682 L' + (jx + 42) + ' ' + G.roofY + ' Z', fill: '#8d9caa', opacity: 0.28 }, body);
    });

    /* nose: cockpit glass, headlights, lettering */
    el('path', {
      d: 'M1216 388 C1310 402 1388 448 1452 512 L1396 532 C1344 476 1288 440 1216 424 Z', fill: '#0f1f2c'
    }, body);
    el('path', { d: 'M1226 396 C1298 410 1360 448 1414 500 L1400 508 C1350 460 1294 428 1226 414 Z', fill: '#5d89a8', opacity: 0.5 }, body);
    el('path', { d: 'M1216 372 C1330 382 1420 424 1492 494 L1478 506 C1410 442 1326 402 1214 392 Z', fill: '#ffffff', opacity: 0.4 }, body);
    var lightsG = el('g', null, body);
    var hlMain = el('path', { d: 'M1402 596 C1424 592 1444 598 1458 610 C1444 622 1422 626 1402 620 Z', fill: '#fff6d2' }, lightsG);
    var hlTail = el('path', { d: 'M1356 626 C1372 622 1386 626 1396 634 C1386 644 1370 646 1356 642 Z', fill: '#ff6b5e' }, lightsG);
    var logo = el('text', {
      x: 96, y: 552, 'font-family': "'Arial Narrow', 'DejaVu Sans', sans-serif", 'font-size': 62,
      'font-weight': 'bold', fill: '#153353', 'letter-spacing': '6'
    }, body);
    logo.textContent = 'САПСАН';
    var numTxt = el('text', {
      x: 900, y: 582, 'font-family': "'DejaVu Sans', sans-serif", 'font-size': 26, fill: '#7c8b98', 'letter-spacing': '3'
    }, body);
    numTxt.textContent = 'ВСМ · 151';

    /* headlight beam (night / evening) */
    var beam = el('g', { id: 'beam', opacity: 0 }, body);
    el('path', { d: 'M1440 604 L' + (SVGW + 300) + ' 430 L' + (SVGW + 300) + ' 780 Z', fill: 'url(#g-beam)' }, beam);
    el('ellipse', { cx: 1450, cy: 606, rx: 44, ry: 26, fill: '#fff6d2', opacity: 0.5, filter: 'url(#f-b2)' }, beam);

    /* bogies */
    var wheels = [];
    [240, 940].forEach(function (bx) {
      el('rect', { x: bx - 126, y: G.wheelY - 40, width: 252, height: 58, rx: 14, fill: '#242c35' }, body);
      el('path', { d: 'M' + (bx - 120) + ' ' + (G.wheelY - 30) + ' L' + (bx + 120) + ' ' + (G.wheelY - 30), stroke: '#3a4550', 'stroke-width': 6, fill: 'none' }, body);
      [bx - 72, bx + 72].forEach(function (cxx) {
        var wg = el('g', { transform: 'translate(' + cxx + ',' + G.wheelY + ')' }, body);
        el('circle', { r: G.wheelR + 5, fill: '#101820' }, wg);
        el('circle', { r: G.wheelR, fill: 'url(#g-wheel)' }, wg);
        var spin = el('g', null, wg);
        for (i = 0; i < 6; i++) el('rect', { x: -3.5, y: -G.wheelR + 6, width: 7, height: G.wheelR * 2 - 12, rx: 3, fill: '#0c1218', transform: 'rotate(' + (i * 30) + ')' }, spin);
        el('circle', { r: 9, fill: '#65727e' }, spin);
        el('circle', { r: 3.5, fill: '#20282f' }, spin);
        wheels.push(spin);
      });
    });

    /* pantograph reaching the contact wire */
    var panto = el('g', { id: 'panto' }, train);
    var pBase = el('rect', { x: -54, y: -12, width: 108, height: 14, rx: 5, fill: '#39424d' }, panto);
    var pArms = el('path', { d: '', stroke: '#495664', 'stroke-width': 9, fill: 'none', 'stroke-linecap': 'round' }, panto);
    var pHead = el('g', null, panto);
    el('rect', { x: -46, y: -8, width: 92, height: 9, rx: 4, fill: '#6b7480' }, pHead);
    el('rect', { x: -40, y: -18, width: 12, height: 12, rx: 3, fill: '#4c5866' }, pHead);
    el('rect', { x: 28, y: -18, width: 12, height: 12, rx: 3, fill: '#4c5866' }, pHead);
    var pSpark = el('g', { opacity: 0 }, panto);
    el('circle', { cx: 0, cy: -14, r: 14, fill: '#fff6d2', opacity: 0.75, filter: 'url(#f-b1)' }, pSpark);
    el('path', { d: 'M0 -14 L20 -34 M0 -14 L-16 -32 M0 -14 L26 -6 M0 -14 L-24 -4', stroke: '#ffe9a8', 'stroke-width': 3, fill: 'none' }, pSpark);

    /* roof gear: the vent the hanging guy holds + AC units + handrail */
    var roof = el('g', { id: 'roof-gear' }, train);
    var AC = [];
    [G.ventX, 640, 880, 120].forEach(function (ax, k) {
      var g = el('g', { transform: 'translate(' + ax + ',' + G.roofY + ')' }, roof);
      var w = k === 0 ? 132 : 96;
      el('rect', { x: -w / 2, y: -34, width: w, height: 34, rx: 9, fill: '#8d9aa6' }, g);
      el('rect', { x: -w / 2 + 7, y: -30, width: w - 14, height: 9, rx: 4, fill: '#5f6d79' }, g);
      for (var s = 0; s < Math.round(w / 26); s++) el('rect', { x: -w / 2 + 12 + s * 26, y: -18, width: 12, height: 14, rx: 4, fill: '#6e7c88' }, g);
      AC.push(g);
    });
    el('path', { d: 'M' + G.carBack + ' ' + (G.roofY - 5) + ' L1146 ' + (G.roofY - 5), stroke: '#9dabb7', 'stroke-width': 6, fill: 'none' }, roof);

    /* ============================================================ ACTORS */
    var actors = el('g', { id: 'actors' }, train);

    var camGuy = addArm(makeFigure(actors, {}));
    var gripGuy = addArm(makeFigure(actors, {}));

    /* --- quad BRP DS 450 (rear wheel is the wheelie pivot) --- */
    var quad = el('g', { id: 'quad' }, actors);
    var quadTurn = el('g', null, quad);           /* wheelie rotation */
    var QUAD = { rw: -80, fw: 96, r: 52 };
    function makeWheel(cx) {
      var wg = el('g', { transform: 'translate(' + cx + ',' + (-QUAD.r) + ')' }, quadTurn);
      el('circle', { r: QUAD.r, fill: '#101418' }, wg);
      el('circle', { r: QUAD.r - 6, fill: '#1c232b' }, wg);
      var sp = el('g', null, wg);
      for (i = 0; i < 10; i++) el('path', { d: 'M0 ' + (-QUAD.r + 2) + ' L0 ' + (-QUAD.r + 20), stroke: '#2e3742', 'stroke-width': 9, transform: 'rotate(' + (i * 36) + ')' }, sp);
      el('circle', { r: 22, fill: '#d8351d' }, sp);
      el('circle', { r: 20, fill: '#f0e6d8', opacity: 0.15 }, sp);
      el('circle', { r: 8, fill: '#161c22' }, sp);
      return sp;
    }
    var qWheelR = makeWheel(QUAD.rw), qWheelF = makeWheel(QUAD.fw);
    function farWheel(cx) {
      var wg = el('g', { transform: 'translate(' + (cx - 7) + ',' + (-QUAD.r - 9) + ')' }, quadTurn);
      el('circle', { r: QUAD.r - 5, fill: '#0a0e12' }, wg);
      el('circle', { r: QUAD.r - 19, fill: '#131920' }, wg);
      el('circle', { r: 14, fill: '#7c1f10' }, wg);
      return wg;
    }
    farWheel(QUAD.rw); farWheel(QUAD.fw);
    var qShell = el('g', null, quadTurn);
    el('path', { d: 'M-104 -52 C-96 -88 -66 -104 -30 -104 L26 -100 C 60 -96 86 -78 100 -52 L74 -46 L-76 -46 Z', fill: '#d8351d' }, qShell);
    el('path', { d: 'M-108 -60 C-90 -62 -72 -54 -64 -44 L-118 -44 C-126 -52 -122 -60 -108 -60 Z', fill: '#d8351d' }, qShell);  /* rear fender */
    el('path', { d: 'M86 -64 C104 -64 118 -54 124 -44 L70 -44 C66 -56 70 -64 86 -64 Z', fill: '#d8351d' }, qShell);           /* front fender */
    el('path', { d: 'M-96 -56 L-160 -46 L-150 -30 L-90 -36 Z', fill: '#8f9aa5' }, qShell);                                    /* rear rack */
    el('path', { d: 'M-56 -100 C-40 -116 -4 -118 20 -108 L14 -84 L-48 -88 Z', fill: '#1b2026' }, qShell);                     /* seat/tank */
    el('path', { d: 'M-20 -84 L30 -80 L24 -60 L-16 -64 Z', fill: '#22282f' }, qShell);                                        /* deck */
    el('path', { d: 'M44 -96 L64 -130 M44 -96 L22 -126 M44 -96 L54 -60', stroke: '#2c333b', 'stroke-width': 11, fill: 'none', 'stroke-linecap': 'round' }, qShell);  /* bars */
    el('rect', { x: 52, y: -146, width: 34, height: 15, rx: 7, fill: '#0f1318', transform: 'rotate(-16 52 -146)' }, qShell);
    el('rect', { x: 16, y: -142, width: 30, height: 14, rx: 7, fill: '#0f1318', transform: 'rotate(16 16 -142)' }, qShell);
    el('path', { d: 'M92 -84 L126 -76 L122 -58 L88 -62 Z', fill: '#fff6d2' }, qShell);                                        /* headlight */
    var qBadge = el('text', {
      x: -96, y: -70, 'font-family': "'DejaVu Sans', sans-serif", 'font-size': 17, 'font-weight': 'bold',
      fill: '#fff2e6', 'letter-spacing': '1'
    }, qShell);
    qBadge.textContent = 'DS 450';

    var quadGuy = addArm(makeFigure(actors, {}));

    /* --- flying bodies (drawn above the roof gear) --- */
    var flyG = el('g', { id: 'fly' }, train);

    /* --- foreground grass / speed FX / vignette --- */
    L.fore = el('g', { id: 'fore' }, svg);
    var foreItems = [];
    L.fore.setAttribute('filter', 'url(#f-b1)');
    for (i = 0; i < 16; i++) {
      var fgg = el('g', null, L.fore);
      /* low bush / grass clump: wide, flat, a few blades */
      el('path', { d: 'M-86 4 C-70 -26 -40 -40 -6 -42 C 30 -44 62 -28 86 4 Z' }, fgg);
      el('path', { d: 'M-18 -38 C-24 -56 -18 -68 -8 -80 M14 -40 C12 -60 20 -72 32 -82', fill: 'none', 'stroke-width': 8, 'stroke-linecap': 'round' }, fgg);
      foreItems.push({ n: fgg, x: i * 210, y: SVGH + 16, s: 0.85 + rnd() * 0.55 });
    }
    var fxG = el('g', { id: 'fx' }, svg);
    var linesG = el('g', { id: 'speed-lines' }, fxG);
    var lines = [];
    for (i = 0; i < 34; i++) {
      /* band it: mostly just above the roof + in the sky, so it never muddies the figures */
      var band = rnd();
      lines.push({
        n: el('rect', { x: 0, y: 0, width: 80, height: 2.5, rx: 1.25, fill: '#fff', opacity: 0.25 }, linesG),
        x: rnd() * SVGW, y: band < 0.45 ? rnd() * 240 : (band < 0.78 ? 380 + rnd() * 260 : 700 + rnd() * 180),
        s: 0.4 + rnd() * 1.9, ph: rnd()
      });
    }
    var gustG = el('g', { id: 'gusts', opacity: 0 }, fxG);
    var gusts = [];
    for (i = 0; i < 7; i++) {
      gusts.push({
        n: el('path', { d: '', fill: 'none', stroke: '#fff', 'stroke-width': 5, 'stroke-linecap': 'round', opacity: 0.35 }, gustG),
        x: rnd() * SVGW, y: 150 + rnd() * 170, s: 0.5 + rnd() * 1.1, ph: rnd() * 6
      });
    }
    /* the foreground layer scrolls with the draw loop */
    var fore = { items: foreItems, span: 3360, draw: function (off) {
      for (var q = 0; q < this.items.length; q++) {
        var it = this.items[q], x = it.x - off * 1.8;
        x = ((x % this.span) + this.span) % this.span;
        if (x > this.span - 220) x -= this.span;
        set(it.n, { transform: 'translate(' + (x - 120).toFixed(1) + ',' + it.y + ') scale(' + it.s.toFixed(2) + ',' + (it.s * 1.25).toFixed(2) + ')' });
      }
    } };

    var vig = el('rect', { x: 0, y: 0, width: SVGW, height: SVGH, fill: 'url(#g-vig)', 'pointer-events': 'none' }, svg);
    var flash = el('rect', { x: 0, y: 0, width: SVGW, height: SVGH, fill: '#fff', opacity: 0, 'pointer-events': 'none' }, svg);

    /* =============================================================== API */
    var api = {
      svg: svg, G: G, PALETTE: PALETTE, pal: PALETTE.day,
      nodes: { camGuy: camGuy, gripGuy: gripGuy, quadGuy: quadGuy, quad: quad, flash: flash },
      rip: { grip: 0, quad: 0 }
    };

    api.applyPalette = function (pal) {
      api.pal = pal;
      skyStops[0].setAttribute('stop-color', pal.skyTop);
      skyStops[1].setAttribute('stop-color', pal.skyMid);
      skyStops[2].setAttribute('stop-color', pal.skyBot);
      set(sunDisc, { cx: pal.sunX, cy: pal.sunY, r: pal.sunR, fill: pal.sun, opacity: pal.sunOp });
      set(sunHalo, { cx: pal.sunX, cy: pal.sunY, opacity: pal.sunOp });
      set(moon, { opacity: pal.moonOp });
      stars.setAttribute('opacity', pal.starOp);
      Array.prototype.forEach.call(L.clouds.childNodes, function (n) { set(n, { fill: pal.cloud, opacity: pal.cloudOp }); });
      set(ridgeFar, { fill: pal.ridgeFar });
      set(ridgeMid, { fill: pal.ridgeMid });
      set(fieldFar, { fill: pal.field });
      set(fieldNear, { fill: pal.ground });
      Array.prototype.forEach.call(grassStrip.childNodes, function (n) { set(n, { fill: pal.groundDark, opacity: 0.85 }); });
      Array.prototype.forEach.call(L.village.childNodes, function (n) { set(n, { fill: pal.hillNear }); });
      Array.prototype.forEach.call(L.trees.childNodes, function (n) { set(n, { fill: pal.tree }); });
      Array.prototype.forEach.call(L.masts.childNodes, function (n) { set(n, { fill: pal.pole, stroke: pal.pole }); });
      Array.prototype.forEach.call(fenceG.childNodes, function (n) { set(n, { fill: pal.treeDark }); });
      Array.prototype.forEach.call(L.fore.childNodes, function (n) {
        set(n, { fill: pal.groundDark });
        Array.prototype.forEach.call(n.childNodes, function (c) {
          if (c.hasAttribute('stroke-width')) c.setAttribute('stroke', pal.groundDark);
        });
      });
      set(wireContact, { stroke: pal.wire }); set(wireMess, { stroke: pal.wire }); set(wireDrop, { stroke: pal.wire });
      set(ballast, { fill: pal.ballast });
      Array.prototype.forEach.call(tiesG.childNodes, function (n) { set(n, { fill: pal.tie }); });
      set(railFar, { fill: pal.rail }); set(railNear, { fill: pal.rail });
      bodyStops[1].setAttribute('stop-color', pal.body);
      bodyStops[2].setAttribute('stop-color', pal.bodyShade);
      glassStops[1].setAttribute('stop-color', pal.glass);
      glassStops[2].setAttribute('stop-color', pal.band);
      set(roofEdge, { fill: pal.bodyShade });
      logo.setAttribute('fill', pal.band);
      numTxt.setAttribute('fill', pal.bodyShade);
      stripeRed.setAttribute('fill', pal.stripe);
      set(hlMain, { fill: pal.headlight > 0.2 ? '#fff6d2' : pal.bodyShade });
      set(hlTail, { fill: pal.headlight > 0.2 ? '#ff6b5e' : pal.stripe });
      beam.setAttribute('opacity', pal.headlight);
      Array.prototype.forEach.call(winGlow.childNodes, function (n) { n.setAttribute('fill', pal.glassLit); });
      Array.prototype.forEach.call(AC, function (g) {
        Array.prototype.forEach.call(g.childNodes, function (n, i) {
          n.setAttribute('fill', i === 0 ? pal.bodyShade : (i === 1 ? pal.skirt : pal.metal));
        });
      });
      set(trainShadow, { fill: pal.shadow, opacity: pal.shadowOp });
      /* quad livery keeps its red but the plastics darken at night */
      Array.prototype.forEach.call(qShell.childNodes, function (n, k) {
        if (k < 5) n.setAttribute('fill', pal.headlight > 0.5 ? '#a82a18' : '#d8351d');
      });
      paintFigure(camGuy, pal); paintFigure(gripGuy, pal); paintFigure(quadGuy, pal);
      var root = global.document && global.document.documentElement;
      if (root) for (var k in pal.ui) root.style.setProperty('--ui-' + k, pal.ui[k]);
      return api;
    };


    /* ---------------------------------------------------------- CAMERAMAN */
    function drawCamGuy(S, sn, t, pal) {
      var st = camGuy;
      var shake = sn * sn * 2.6;
      var x = G.camX + Math.sin(t * 31) * shake * 0.5;
      var y = G.roofY + Math.sin(t * 17) * shake * 0.35;
      /* seated, leaning back into the wind, camera out to the left */
      var lean = clamp(6 + sn * 16 + camGuyFlinch * 16, 0, 40) * Math.PI / 180;
      var hip = P(26, -10), chest = P(hip.x - 40 * Math.sin(lean) - 8, hip.y - 84 * Math.cos(lean));
      var head = P(chest.x - 18, chest.y - 40);
      var shF = P(chest.x - 14, chest.y + 12);
      var pose = {
        hip: hip, chest: chest, wHip: 25, wChest: 31,
        head: head, headA: -8 - sn * 6 + Math.sin(t * 22) * shake * 0.6,
        /* legs: knee up, foot planted on the roof */
        kneeF: P(-30, -52 + Math.sin(t * 9) * 2), footF: P(-52, -10),
        kneeN: P(-16, -46), footN: P(-38, -6),
        elbowF: P(shF.x - 32, shF.y + 22), handF: P(shF.x - 58, shF.y + 8),
        elbowN: P(shF.x - 22, shF.y + 38), handN: P(shF.x - 54, shF.y + 28),
        tail: cloth(P(hip.x + 18, hip.y - 24), 24 + sn * 44, 7 + sn * 16, t, 0.8, 1),
        scarf: cloth(P(chest.x - 6, chest.y + 6), 30 + sn * 62, 9 + sn * 20, t, 2.1, -1),
        knot: cloth(P(head.x + 24, head.y - 12), 13 + sn * 26, 7 + sn * 13, t, 1.4, 1),
        acc: 'translate(' + (shF.x - 66) + ',' + (shF.y + 6 + Math.sin(t * 27) * shake * 0.6) + ') rotate(' + (-4 - sn * 5).toFixed(1) + ')'
      };
      applyPose(st, pose, 'translate(' + x.toFixed(1) + ',' + y.toFixed(1) + ') scale(' + FS + ',' + FS + ')');
      /* the camcorder lives in the hands */
      var cam = st.acc;
      if (!cam.built) {
        cam.built = 1;
        el('rect', { x: -6, y: -26, width: 76, height: 42, rx: 9, fill: '#1e252d' }, cam);
        el('rect', { x: -34, y: -20, width: 32, height: 28, rx: 7, fill: '#12181e' }, cam);
        el('circle', { cx: -30, cy: -6, r: 11, fill: '#3f6a8c' }, cam);
        el('circle', { cx: -30, cy: -6, r: 5, fill: '#0d1319' }, cam);
        el('rect', { x: 30, y: -46, width: 40, height: 24, rx: 5, fill: '#28313b' }, cam);
        var scr = el('rect', { x: 33, y: -43, width: 34, height: 18, rx: 3, fill: '#6ce0c8' }, cam);
        el('path', { d: 'M40 -52 L64 -52 L52 -34 Z', fill: '#1e252d' }, cam);
        cam.scr = scr;
        cam.rec = el('circle', { cx: 62, cy: -12, r: 5, fill: '#ff3b30' }, cam);
        el('rect', { x: 4, y: -34, width: 26, height: 8, rx: 4, fill: '#3a4552' }, cam);
      }
      cam.scr.setAttribute('fill', S.rec ? pal.glassLit : '#38424e');
      cam.rec.setAttribute('opacity', S.rec ? (Math.sin(t * 6.2) > -0.3 ? 1 : 0.15) : 0.15);
    }
    var camGuyFlinch = 0;
    api.flinch = function (v) { camGuyFlinch = Math.max(camGuyFlinch, v || 1); };

    /* ------------------------------------------------------------ GRIP GUY */
    /* hangs from the vent: t=0 → crouched upright beside it, t=1 → blown flat into a flag */
    function drawGripGuy(S, sn, t, pal) {
      var a = S.grip.actor, st = gripGuy;
      if (a.mode === 'fly') return;                       /* drawn by drawFlyer */
      st.g.setAttribute('opacity', a.mode === 'gone' ? 0 : 1);
      if (a.mode === 'gone') return;
      var ax = G.ventX + 64, ay = G.roofY - 34;           /* hands: the top-right corner of the vent */
      var slack = 1 - clamp(S.gripMeter, 0, 1);
      var tt = clamp(Math.pow(sn, 1.5) * 0.72 + slack * 0.4, 0, 1);
      var flap = Math.sin(t * (6 + sn * 16)) * (1.5 + sn * 8);
      var f2 = Math.sin(t * (8 + sn * 19) + 1.6) * (1 + sn * 7);
      /* calm: crouched on the vent housing, both hands gripping its top corner, facing LEFT */
      var up = {
        sh: P(ax - 26, ay - 58), hip: P(ax - 2, ay - 26), head: P(ax - 42, ay - 92),
        kF: P(ax - 16, ay - 10), fF: P(ax - 32, ay + 2), kN: P(ax + 18, ay - 12), fN: P(ax + 2, ay + 2)
      };
      /* blown flat: dragged to the LEFT, body stretched over the vent, legs lifted by the wind */
      var flat = {
        sh: P(ax - 58, ay - 34), hip: P(ax - 132, ay - 26 + flap * 0.25), head: P(ax - 94, ay - 56),
        kF: P(ax - 198, ay - 24), fF: P(ax - 266, ay - 42 + flap),
        kN: P(ax - 184, ay - 10), fN: P(ax - 250, ay - 26 + f2)
      };
      var chest = mixp(up.sh, flat.sh, tt), hip = mixp(up.hip, flat.hip, tt), head = mixp(up.head, flat.head, tt);
      var R = function (q) { return P(q.x - ax, q.y - ay); };      /* anchor-relative */
      var cR = R(chest), hR = R(hip), hdR = R(head);
      var pose = {
        hip: hR, chest: cR, wHip: 22, wChest: 31,
        head: hdR, headA: lerp(-6, -26, tt) + flap * 0.9,
        kneeF: R(mixp(up.kF, flat.kF, tt)), footF: R(mixp(up.fF, flat.fF, tt)),
        kneeN: R(mixp(up.kN, flat.kN, tt)), footN: R(mixp(up.fN, flat.fN, tt)),
        handF: P(0, 0), elbowF: P((cR.x) / 2 + 5, (cR.y) / 2 - 12 + flap * 0.4),
        handN: P(-11, 8), elbowN: P(cR.x / 2 - 7, cR.y / 2 + 6),
        tail: cloth(P(hR.x + 6, hR.y + 8), 26 + sn * 44, 7 + sn * 18, t, 1.1, -1),
        scarf: cloth(P(cR.x - 8, cR.y + 10), 30 + sn * 62, 10 + sn * 20, t, 2.6, -1),
        knot: cloth(P(hdR.x + 18, hdR.y - 14), 12 + sn * 26, 7 + sn * 14, t, 0.5, -1)
      };
      applyPose(st, pose, 'translate(' + ax + ',' + ay + ') scale(' + FS + ',' + FS + ')');
    }

    /* ---------------------------------------------------------- QUAD GUY */
    /* stands on the deck of the wheelie-ing quad, facing the direction of travel */
    function drawQuadGuy(S, sn, t, lift) {
      var a = S.quad.actor, st = quadGuy;
      if (a.mode === 'fly') { st.g.setAttribute('opacity', 0); return; }
      st.g.setAttribute('opacity', a.mode === 'gone' ? 0 : 1);
      if (a.mode === 'gone') return;
      /* deck point (quad-local) rotated by the wheelie around the rear contact patch,
         then lifted into train space — the rig lives in the actors layer so the very
         same node can be reused for the flying-off animation */
      var lx = 4, ly = -66, rad = -lift * Math.PI / 180, px = QUAD.rw, py = 0;
      var dx = G.quadX + px + (lx - px) * Math.cos(rad) - (ly - py) * Math.sin(rad);
      var dy = G.roofY + py + (lx - px) * Math.sin(rad) + (ly - py) * Math.cos(rad);
      var qn2 = clamp((S.quadSpeed === undefined ? sn : S.quadSpeed / S.maxSpeed), 0, 1.3);
      var sway = Math.sin(t * (4.6 + qn2 * 8)) * (2 + qn2 * 7);
      var bend = lerp(0, 12, qn2) + sway * 0.3;          /* leans back (wind on his chest) */
      var pose = {
        hip: P(0, -78), chest: P(-6 - bend, -152), wHip: 22, wChest: 28,
        head: P(-10 - bend * 1.2, -188), headA: 4 - bend * 0.4 + sway * 0.4,
        kneeF: P(-26, -40), footF: P(-34, -4),
        kneeN: P(18, -42), footN: P(24, -4),
        elbowF: P(-44, -150 + sway), handF: P(-72, -162 + sway * 1.6),
        elbowN: P(34, -148), handN: P(66, -160 - sway),
        tail: cloth(P(4, -86), 28 + qn2 * 54, 9 + qn2 * 20, t, 0.7, 1),
        scarf: cloth(P(14, -150), 34 + qn2 * 70, 10 + qn2 * 22, t, 2.2, 1),
        knot: cloth(P(26, -184), 13 + qn2 * 28, 7 + qn2 * 15, t, 1.6, 1)
      };
      /* mirrored (scale -1) so the figure faces +x = the direction of travel;
         local cloth streaming toward +x therefore reads as streaming to the LEFT on screen */
      applyPose(st, pose, 'translate(' + dx.toFixed(1) + ',' + dy.toFixed(1) + ') rotate(' + (-lift).toFixed(1) +
        ') scale(' + (-FS) + ',' + FS + ') rotate(' + (sway * 0.4).toFixed(1) + ')');
    }

    /* ---------------------------------------------------------- FLYER */
    function drawFlyer(S, st, a, t) {
      st.g.setAttribute('opacity', 1);
      var pose = flyerPose(a, t);
      applyPose(st, pose, 'translate(' + a.x.toFixed(1) + ',' + a.y.toFixed(1) + ') rotate(' + a.rot.toFixed(1) + ')' +
        ' scale(' + (a.face === 'r' ? -FS : FS) + ',' + FS + ')');
    }

    /* -------------------------------------------------------------- UPDATE */
    api.update = function (S, dt) {
      var pal = api.pal, t = S.time, sn = clamp(S.speed / S.maxSpeed, 0, 1.3), off = S.worldX;
      camGuyFlinch *= Math.pow(0.03, dt || 0.016);

      /* --- scroll everything past the camera --- */
      var hf = -((off * 0.1) % RIDGE_SPAN), hm = -((off * 0.17) % RIDGE_SPAN);
      set(ridgeFar, { transform: 'translate(' + hf.toFixed(1) + ',' + (G.horizon - ridgeFarH) + ')' });
      set(ridgeMid, { transform: 'translate(' + hm.toFixed(1) + ',' + (G.horizon - 240) + ')' });
      village.draw(off); trees.draw(off); masts.draw(off); fore.draw(off);
      var cI = cloudItems;
      for (var i = 0; i < cI.length; i++) {
        var it = cI[i], cx = it.x - off * 0.05;
        cx = ((cx % 2800) + 2800) % 2800; if (cx > 2700) cx -= 2800;
        set(it.n, { transform: 'translate(' + cx.toFixed(1) + ',' + it.y + ') scale(' + it.s + ')' });
      }
      for (i = 0; i < grassItems.length; i++) {
        var gi = grassItems[i], gx = gi.x - off * 0.5;
        gx = ((gx % 2560) + 2560) % 2560; if (gx > 2480) gx -= 2560;
        set(gi.n, { cx: (gx - 120).toFixed(1), cy: gi.y, rx: 52, ry: 11 });
      }
      for (i = 0; i < fenceItems.length; i++) {
        var fi = fenceItems[i], fxx = fi.x - off * 0.78;
        fxx = ((fxx % 2628) + 2628) % 2628; if (fxx > 2560) fxx -= 2628;
        set(fi.n, { transform: 'translate(' + (fxx - 100).toFixed(1) + ',' + fi.y + ')' });
      }
      for (i = 0; i < tieItems.length; i++) {
        var tI = tieItems[i], tx = tI.x - off * 1.06;
        tx = ((tx % 2232) + 2232) % 2232; if (tx > 2180) tx -= 2232;
        set(tI.n, { transform: 'translate(' + (tx - 100).toFixed(1) + ',' + tI.y + ')' });
      }
      /* catenary strung between the masts that are on screen */
      var mp = masts.items.map(function (m) { return m.cur + 104; }).sort(function (a, b) { return a - b; });
      var dC = '', dM = '', dD = '';
      for (i = 0; i < mp.length - 1; i++) {
        var s0 = mp[i], s1 = mp[i + 1];
        if (s1 - s0 > 1500 || s1 < -120 || s0 > SVGW + 120) continue;
        var mxx = (s0 + s1) / 2;
        dC += ' M' + s0 + ' ' + G.wireY + ' Q' + mxx + ' ' + (G.wireY + 18) + ' ' + s1 + ' ' + G.wireY;
        dM += ' M' + s0 + ' ' + (G.wireY - 46) + ' L' + mxx + ' ' + (G.wireY - 12) + ' L' + s1 + ' ' + (G.wireY - 46);
        for (var dd = 0.22; dd < 0.85; dd += 0.28) {
          var dxp = s0 + (s1 - s0) * dd;
          dD += ' M' + dxp.toFixed(1) + ' ' + (G.wireY - 40).toFixed(1) + ' L' + dxp.toFixed(1) + ' ' + (G.wireY - 2).toFixed(1);
        }
      }
      set(wireContact, { d: dC || 'M0 0' });
      set(wireMess, { d: dM || 'M0 0' });
      wireDrop.setAttribute('opacity', 0);

      /* --- train: bob, yaw, wheels --- */
      var bob = Math.sin(t * 6.2) * 1.5 * sn + Math.sin(t * 2.3) * 1.2;
      var yaw = Math.sin(t * 1.9) * 0.32 * sn + Math.sin(t * 0.7) * 0.12;
      set(train, { transform: 'translate(' + (Math.sin(t * 3.1) * sn * 1.6).toFixed(2) + ',' + bob.toFixed(2) + ') rotate(' + yaw.toFixed(3) + ',700,640)' });
      set(trainShadow, { opacity: (pal.shadowOp * (1 - sn * 0.3)).toFixed(2), cy: G.railY + 48 });
      for (i = 0; i < wheels.length; i++) set(wheels[i], { transform: 'rotate(' + ((S.wheelAngle * (i % 2 ? 1.02 : 1)) % 360).toFixed(1) + ')' });
      /* interior lights: on after dusk, flickering a little as the car passes the masts */
      var lit = clamp(pal.glow + pal.headlight * 0.6, 0, 1);
      winGlow.setAttribute('opacity', (lit * (0.82 + 0.18 * Math.sin(t * 3.3))).toFixed(2));

      /* pantograph: geometry so the head touches the contact wire */
      var headY = G.wireY - G.roofY + 6;              /* local y of the pan head */
      var panBob = Math.sin(t * 12.5) * 1.4 * sn;
      set(panto, { transform: 'translate(' + G.pantX + ',' + (G.roofY - 10) + ')' });
      var span = 66;
      set(pArms, { d: 'M-34 -6 L-4 ' + (headY + panBob + 8) + ' M34 -6 L-4 ' + (headY + panBob + 8) + ' M-4 ' + (headY + panBob + 8) + ' L' + span + ' ' + (headY + panBob + 6) });
      set(pHead, { transform: 'translate(' + (span / 2) + ',' + (headY + panBob + 4) + ')' });
      set(pSpark, { transform: 'translate(' + (span / 2) + ',' + (headY + panBob) + ')', opacity: (pal.spark * sn * (0.3 + 0.7 * Math.abs(Math.sin(t * 5.7 + Math.sin(t * 1.9) * 2)))).toFixed(2) });

      /* --- roof actors --- */
      drawCamGuy(S, sn, t, pal);
      drawGripGuy(S, sn, t, pal);
      var qn = clamp((S.quadSpeed === undefined ? sn : S.quadSpeed / S.maxSpeed), 0, 1.3);
      var lift = lerp(0, 34, Math.pow(qn, 1.5)) + Math.sin(t * (5 + qn * 7)) * (0.8 + qn * 2.6);
      if (S.quad.actor.mode !== 'ride') lift = Math.min(lift, 8);
      set(quad, { transform: 'translate(' + G.quadX + ',' + G.roofY + ')' });
      set(quadTurn, { transform: 'rotate(' + (-lift).toFixed(2) + ',' + QUAD.rw + ',0)' });
      var qspin = ((S.wheelAngle * 0.6) + (S.quadSpeed || 0) * 9) % 360;
      set(qWheelR, { transform: 'rotate(' + qspin.toFixed(1) + ')' });
      set(qWheelF, { transform: 'rotate(' + qspin.toFixed(1) + ')' });
      drawQuadGuy(S, sn, t, lift);

      /* --- flyers --- */
      if (S.grip.actor.mode === 'fly') drawFlyer(S, gripGuy, S.grip.actor, t);
      if (S.quad.actor.mode === 'fly') drawFlyer(S, quadGuy, S.quad.actor, t);

      /* --- speed lines + gust curls --- */
      linesG.setAttribute('opacity', (0.05 + sn * 0.55).toFixed(2));
      for (i = 0; i < lines.length; i++) {
        var l = lines[i];
        l.x -= (260 + sn * 2600) * l.s * dt;
        if (l.x < -320) { l.x = SVGW + rnd() * 380; l.y = rnd() * SVGH; l.ph = rnd(); }
        set(l.n, {
          x: l.x.toFixed(1), y: l.y.toFixed(1), width: (30 + sn * 250 * l.s).toFixed(1),
          opacity: ((0.1 + sn * 0.45) * (0.35 + l.ph * 0.65)).toFixed(2),
          fill: l.ph > 0.72 ? pal.rim : '#ffffff', height: (1.4 + l.ph * 2.4).toFixed(1)
        });
      }
      gustG.setAttribute('opacity', (sn * sn * 0.9).toFixed(2));
      for (i = 0; i < gusts.length; i++) {
        var gg = gusts[i];
        gg.x -= (320 + sn * 1600) * gg.s * dt;
        if (gg.x < -420) { gg.x = SVGW + 200 + rnd() * 300; gg.y = 140 + rnd() * 190; }
        var L2 = 150 * gg.s;
        set(gg.n, {
          d: 'M' + gg.x.toFixed(0) + ' ' + gg.y.toFixed(0) +
             ' c' + (-L2) + ' ' + (10 * Math.sin(t * 3 + gg.ph)).toFixed(0) + ' ' + (-L2 * 1.4) + ' ' + (-24).toFixed(0) + ' ' + (-L2 * 0.5).toFixed(0) + ' ' + (-40).toFixed(0),
          opacity: (0.08 + 0.16 * Math.abs(Math.sin(t * 2 + gg.ph))).toFixed(2),
          stroke: pal.rim, 'stroke-width': (2.5 + gg.s * 1.5).toFixed(1)
        });
      }
      flash.setAttribute('opacity', clamp(S.flash, 0, 1).toFixed(3));
      return api;
    };

    return api;
  }

  /* ====================================================== QUAD GAME STAGE */
  /* Отдельная сцена для игры «BRP DS 450»: квадрик едет ВПРАВО на задних
     колёсах (wheelie), райдер стоит на деке и смотрит ВПРАВО (по ходу).
     На максимальной скорости (160 км/ч) его срывает, и ветер уносит ВЛЕВО.
     Тот же SVG-движок, те же палитры, тот же риг человека. */
  function createQuadStage(svg) {
    var rnd = makeRnd(19850607);
    var QG = {
      horizon: 462,        /* линия горизонта */
      groundY: 700,        /* точка контакта заднего колеса с землёй */
      quadX: 520,          /* x точки контакта */
      r: 74,               /* радиус колеса (локально) */
      fw: 252,             /* переднее колесо (локальные координаты) */
      deck: P(112, -92),   /* подножка, где стоит райдер (локальные координаты) */
      k: 1.32,             /* общий масштаб квадрика */
      riderFS: 0.95        /* масштаб рига райдера (локально) */
    };
    var RIDGE_SPAN2 = 2600;

    set(svg, { viewBox: '0 0 ' + SVGW + ' ' + SVGH });
    var defs = el('defs', null, svg);

    /* ---- gradients & filters (префикс q-, чтобы не конфликтовать со сценой поезда) ---- */
    var sky = el('linearGradient', { id: 'q-sky', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    var skyStops = [
      el('stop', { offset: '0%', 'stop-color': '#2f80c8' }, sky),
      el('stop', { offset: '55%', 'stop-color': '#7dbce8' }, sky),
      el('stop', { offset: '100%', 'stop-color': '#d8eefb' }, sky)
    ];
    var sunG = el('radialGradient', { id: 'q-sun' }, defs);
    el('stop', { offset: '0%', 'stop-color': '#fff7d4', 'stop-opacity': 0.9 }, sunG);
    el('stop', { offset: '45%', 'stop-color': '#ffe9a8', 'stop-opacity': 0.4 }, sunG);
    el('stop', { offset: '100%', 'stop-color': '#ffe9a8', 'stop-opacity': 0 }, sunG);
    var blur1 = el('filter', { id: 'q-b1', x: '-30%', y: '-30%', width: '160%', height: '160%' }, defs);
    el('feGaussianBlur', { stdDeviation: 4 }, blur1);
    var blur2 = el('filter', { id: 'q-b2', x: '-40%', y: '-40%', width: '180%', height: '180%' }, defs);
    el('feGaussianBlur', { stdDeviation: 13 }, blur2);
    var vigG = el('linearGradient', { id: 'q-vig', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    el('stop', { offset: '0%', 'stop-color': '#000000', 'stop-opacity': 0.24 }, vigG);
    el('stop', { offset: '36%', 'stop-color': '#000000', 'stop-opacity': 0 }, vigG);
    el('stop', { offset: '100%', 'stop-color': '#000000', 'stop-opacity': 0.34 }, vigG);

    /* ---- layers ---- */
    el('rect', { x: 0, y: 0, width: SVGW, height: SVGH, fill: 'url(#q-sky)' }, svg);
    var L = {};
    L.celestial = el('g', null, svg);
    var sunHalo = el('circle', { cx: 1270, cy: 132, r: 200, fill: 'url(#q-sun)' }, L.celestial);
    var sunDisc = el('circle', { cx: 1270, cy: 132, r: 52, fill: '#fff7d4' }, L.celestial);
    var moon = el('g', { opacity: 0 }, L.celestial);
    el('circle', { cx: 336, cy: 118, r: 38, fill: '#e9f0ff' }, moon);
    el('circle', { cx: 322, cy: 106, r: 7, fill: '#c7d5ef', opacity: 0.75 }, moon);
    el('circle', { cx: 350, cy: 134, r: 5, fill: '#c7d5ef', opacity: 0.65 }, moon);
    var stars = el('g', { opacity: 0 }, L.celestial);
    for (var i = 0; i < 130; i++) {
      el('circle', {
        cx: (rnd() * SVGW).toFixed(1), cy: (rnd() * 420).toFixed(1), r: (0.7 + rnd() * 1.9).toFixed(1),
        fill: '#eaf2ff', opacity: (0.3 + rnd() * 0.7).toFixed(2)
      }, stars);
    }
    L.clouds = el('g', null, svg);
    L.ridgeFar = el('g', null, svg);
    L.ridgeMid = el('g', null, svg);
    L.forest = el('g', null, svg);
    L.ground = el('g', null, svg);
    L.quad = el('g', { id: 'quad-stage' }, svg);
    L.actors = el('g', { id: 'quad-actors' }, svg);
    L.fore = el('g', null, svg);
    L.fx = el('g', null, svg);

    /* ---- clouds ---- */
    var cloudItems = [];
    for (i = 0; i < 7; i++) {
      var cg = el('g', null, L.clouds);
      var cw = 130 + rnd() * 220;
      el('ellipse', { cx: 0, cy: 0, rx: cw * 0.5, ry: cw * 0.15 }, cg);
      el('ellipse', { cx: -cw * 0.2, cy: -cw * 0.08, rx: cw * 0.3, ry: cw * 0.17 }, cg);
      el('ellipse', { cx: cw * 0.14, cy: -cw * 0.1, rx: cw * 0.26, ry: cw * 0.15 }, cg);
      el('ellipse', { cx: cw * 0.34, cy: -cw * 0.02, rx: cw * 0.18, ry: cw * 0.11 }, cg);
      cloudItems.push({ n: cg, x: rnd() * 2600, y: 50 + rnd() * 190, s: 0.6 + rnd() * 0.9 });
    }

    /* ---- ridges ---- */
    function ridge(h, a1, a2, step) {
      var d = 'M0 ' + h, x, y;
      for (x = 0; x <= RIDGE_SPAN2 + 300; x += step) {
        y = h - (h * 0.22) - (Math.sin(x * 0.0032) * 0.5 + 0.5) * a1 - (Math.sin(x * 0.0091 + 1.4) * 0.5 + 0.5) * a2;
        d += ' L' + x + ' ' + y.toFixed(1);
      }
      d += ' L' + (RIDGE_SPAN2 + 300) + ' ' + h + ' L0 ' + h + ' Z';
      return d;
    }
    var ridgeFar = el('path', { d: ridge(520, 190, 80, 30) }, L.ridgeFar);
    var ridgeMid = el('path', { d: ridge(486, 140, 66, 26) }, L.ridgeMid);

    /* ---- forest band ---- */
    var forestItems = [];
    for (i = 0; i < 26; i++) {
      var tg = el('g', null, L.forest);
      var th = 70 + rnd() * 80, tw = 26 + rnd() * 16;
      el('rect', { x: -4, y: -18, width: 8, height: 20, fill: '#4a3a2c' }, tg);
      el('path', { d: 'M0 ' + (-th) + ' L' + tw + ' -14 L' + (-tw) + ' -14 Z' }, tg);
      el('path', { d: 'M0 ' + (-th * 0.78) + ' L' + (tw * 0.86) + ' -44 L' + (-tw * 0.86) + ' -44 Z' }, tg);
      forestItems.push({ n: tg, x: (i / 26) * 2400 + (rnd() - 0.5) * 70, y: QG.horizon + 16 + rnd() * 10, s: 0.7 + rnd() * 0.8 });
    }

    /* ---- ground: field, dirt track, foreground grass ---- */
    var field = el('rect', { x: -100, y: QG.horizon, width: SVGW + 200, height: SVGH - QG.horizon, fill: '#9dc47f' }, L.ground);
    var fieldDark = el('rect', { x: -100, y: QG.groundY - 90, width: SVGW + 200, height: SVGH }, L.ground);
    var verge = el('rect', { x: -100, y: QG.groundY - 26, width: SVGW + 200, height: 30, fill: '#7fae64' }, L.ground);
    var track = el('rect', { x: -100, y: QG.groundY + 2, width: SVGW + 200, height: 132, fill: '#a49a8c' }, L.ground);
    var trackEdge = el('rect', { x: -100, y: QG.groundY + 2, width: SVGW + 200, height: 8, fill: '#c3ccd2' }, L.ground);
    var dashes = el('g', null, L.ground);
    var dashItems = [];
    for (i = 0; i < 16; i++) {
      var dg = el('g', null, dashes);
      el('rect', { x: -60, y: 0, width: 120, height: 9, rx: 4 }, dg);
      dashItems.push({ n: dg, x: i * 180, y: QG.groundY + 58, s: 1 });
    }

    /* ---- foreground grass (blurred, fast) ---- */
    L.fore.setAttribute('filter', 'url(#q-b2)');
    var foreItems = [];
    for (i = 0; i < 18; i++) {
      var fgg = el('g', null, L.fore);
      el('path', { d: 'M-92 10 C-74 -28 -40 -44 -4 -46 C 34 -48 68 -30 92 10 Z' }, fgg);
      el('path', { d: 'M-20 -42 C-26 -62 -20 -76 -8 -88 M16 -44 C14 -66 22 -80 36 -90', fill: 'none', 'stroke-width': 9, 'stroke-linecap': 'round' }, fgg);
      foreItems.push({ n: fgg, x: i * 220, y: SVGH + 18, s: 0.9 + rnd() * 0.6 });
    }

    /* ---- the quad ---- */
    var quadG = el('g', null, L.quad);
    var quadShadow = el('ellipse', { cx: 0, cy: 0, rx: 230, ry: 20, fill: '#1d2a31', opacity: 0.3, filter: 'url(#q-b1)' }, quadG);
    var quadTurn = el('g', null, quadG);
    var dustG = el('g', { filter: 'url(#q-b1)' }, L.quad);
    quadG.insertBefore(dustG, quadShadow);

    function quadWheel(cx, far) {
      var wg = el('g', { transform: 'translate(' + cx + ',' + (-QG.r + (far ? -10 : 0)) + ')' }, quadTurn);
      var R = QG.r - (far ? 5 : 0);
      el('circle', { r: R, fill: far ? '#0a0e12' : '#101418' }, wg);
      el('circle', { r: R - 7, fill: far ? '#12181e' : '#1c232b' }, wg);
      if (far) {
        el('circle', { r: R * 0.3, fill: '#7c1f10' }, wg);
        return null;
      }
      var sp = el('g', null, wg);
      for (var k = 0; k < 12; k++) {
        el('path', { d: 'M0 ' + (-R + 3) + ' L0 ' + (-R + 26), stroke: '#2e3742', 'stroke-width': 12, transform: 'rotate(' + (k * 30) + ')' }, sp);
      }
      el('circle', { r: R * 0.42, fill: '#d8351d' }, sp);
      el('circle', { r: R * 0.38, fill: '#f0e6d8', opacity: 0.15 }, sp);
      el('circle', { r: R * 0.15, fill: '#161c22' }, sp);
      return sp;
    }
    quadWheel(QG.fw, true); quadWheel(0, true);           /* дальние колёса */
    var qWheelR = quadWheel(0, false), qWheelF = quadWheel(QG.fw, false);

    var qShell = el('g', null, quadTurn);
    /* заднее крыло — плотно обходит заднее колесо */
    el('path', { d: 'M-74 -106 C-66 -148 -26 -164 18 -158 L34 -118 C-10 -124 -46 -116 -74 -106 Z', fill: '#d8351d' }, qShell);
    /* сиденье */
    el('path', { d: 'M-36 -140 L-40 -192 C-36 -208 -14 -212 16 -210 L70 -202 L78 -140 Z', fill: '#15191f' }, qShell);
    el('path', { d: 'M-40 -192 C-16 -202 38 -204 72 -196 L72 -186 C34 -194 -12 -192 -38 -182 Z', fill: '#0f1318' }, qShell);
    /* бак / корпус */
    el('path', { d: 'M74 -136 C84 -186 132 -210 196 -206 C246 -203 278 -182 290 -148 L284 -102 L82 -102 Z', fill: '#d8351d' }, qShell);
    el('path', { d: 'M82 -102 L284 -102 L290 -82 C238 -72 138 -72 86 -82 Z', fill: '#a82a18' }, qShell);
    /* рама и подножка */
    el('path', { d: 'M70 -106 L146 -102 L146 -78 L72 -82 Z', fill: '#22282f' }, qShell);
    el('path', { d: 'M100 -106 L142 -103 L142 -84 L100 -86 Z', fill: '#171c22' }, qShell);
    /* переднее крыло — обходит переднее колесо */
    el('path', { d: 'M180 -98 C188 -140 232 -158 276 -146 L296 -112 L196 -84 Z', fill: '#d8351d' }, qShell);
    /* руль */
    el('path', { d: 'M258 -184 L272 -218 M258 -184 L238 -214 M258 -184 L266 -142', stroke: '#39424d', 'stroke-width': 18, fill: 'none', 'stroke-linecap': 'round' }, qShell);
    el('rect', { x: 268, y: -236, width: 62, height: 26, rx: 13, fill: '#0f1318', transform: 'rotate(-18 268 -223)' }, qShell);
    el('rect', { x: 188, y: -232, width: 54, height: 24, rx: 12, fill: '#0f1318', transform: 'rotate(18 188 -220)' }, qShell);
    /* фара */
    el('path', { d: 'M292 -138 L340 -126 L334 -100 L288 -108 Z', fill: '#fff6d2' }, qShell);
    var qBadge = el('text', {
      x: 150, y: -128, 'font-family': "'DejaVu Sans', sans-serif", 'font-size': 26, 'font-weight': 'bold',
      fill: '#fff2e6', 'letter-spacing': '1'
    }, qShell);
    qBadge.textContent = 'DS 450';

    /* ---- dust from the rear tyre ---- */
    var dust = [];
    for (i = 0; i < 8; i++) {
      dust.push({
        n: el('circle', { r: 26, fill: '#cbbfa6', opacity: 0 }, dustG),
        ph: rnd(), life: rnd()
      });
    }

    /* ---- the rider ---- */
    var rider = addArm(makeFigure(L.actors, {}));

    /* ---- speed lines ---- */
    var linesG = el('g', null, L.fx);
    var lines = [];
    for (i = 0; i < 30; i++) {
      lines.push({
        n: el('rect', { x: 0, y: 0, width: 80, height: 3, rx: 1.5, fill: '#fff', opacity: 0.25 }, linesG),
        x: rnd() * SVGW, y: rnd() * SVGH, s: 0.5 + rnd() * 1.8, ph: rnd()
      });
    }
    var vig = el('rect', { x: 0, y: 0, width: SVGW, height: SVGH, fill: 'url(#q-vig)', 'pointer-events': 'none' }, svg);
    var flash = el('rect', { x: 0, y: 0, width: SVGW, height: SVGH, fill: '#fff', opacity: 0, 'pointer-events': 'none' }, svg);

    /* =============================================================== API */
    var api = {
      svg: svg, G: QG, PALETTE: PALETTE, pal: PALETTE.day,
      nodes: { quadGuy: rider, flash: flash },
      kind: 'quad'
    };

    api.applyPalette = function (pal) {
      api.pal = pal;
      skyStops[0].setAttribute('stop-color', pal.skyTop);
      skyStops[1].setAttribute('stop-color', pal.skyMid);
      skyStops[2].setAttribute('stop-color', pal.skyBot);
      set(sunDisc, { cx: pal.sunX, cy: pal.sunY, r: pal.sunR, fill: pal.sun, opacity: pal.sunOp });
      set(sunHalo, { cx: pal.sunX, cy: pal.sunY, opacity: pal.sunOp });
      set(moon, { opacity: pal.moonOp });
      stars.setAttribute('opacity', pal.starOp);
      Array.prototype.forEach.call(L.clouds.childNodes, function (n) { set(n, { fill: pal.cloud, opacity: pal.cloudOp }); });
      set(ridgeFar, { fill: pal.ridgeFar });
      set(ridgeMid, { fill: pal.ridgeMid });
      Array.prototype.forEach.call(L.forest.childNodes, function (n) {
        set(n, { fill: pal.tree });
        Array.prototype.forEach.call(n.childNodes, function (c) { if (c.hasAttribute('height')) c.setAttribute('fill', pal.trunk); });
      });
      set(field, { fill: pal.field });
      set(fieldDark, { fill: pal.ground });
      set(verge, { fill: pal.groundDark });
      set(track, { fill: pal.ballast });
      set(trackEdge, { fill: pal.rail });
      Array.prototype.forEach.call(dashes.childNodes, function (n) { set(n, { fill: pal.rail, opacity: 0.55 }); });
      Array.prototype.forEach.call(L.fore.childNodes, function (n) {
        set(n, { fill: pal.groundDark });
        Array.prototype.forEach.call(n.childNodes, function (c) {
          if (c.hasAttribute('stroke-width')) c.setAttribute('stroke', pal.groundDark);
        });
      });
      Array.prototype.forEach.call(qShell.childNodes, function (n, k) {
        if (k < 6) n.setAttribute('fill', pal.headlight > 0.5 ? '#a82a18' : '#d8351d');
      });
      set(quadShadow, { fill: pal.shadow, opacity: pal.shadowOp });
      set(qBadge, { fill: pal.headlight > 0.5 ? '#ffd9c4' : '#fff2e6' });
      paintFigure(rider, pal);
      var root = global.document && global.document.documentElement;
      if (root) for (var uk in pal.ui) root.style.setProperty('--ui-' + uk, pal.ui[uk]);
      return api;
    };

    /* ---- the wheelie angle: the faster we go, the higher the nose ---- */
    function wheelieAngle(sn, t) {
      return lerp(4, 44, Math.pow(clamp(sn, 0, 1), 1.35)) + Math.sin(t * 3.1) * 0.8;
    }

    api.update = function (S, dt) {
      var pal = api.pal, t = S.time;
      var sn = clamp(S.speed / S.maxSpeed, 0, 1.3);
      var off = S.worldX;

      /* --- scroll the world --- */
      var hf = -((off * 0.08) % RIDGE_SPAN2), hm = -((off * 0.16) % RIDGE_SPAN2);
      set(ridgeFar, { transform: 'translate(' + hf.toFixed(1) + ',0)' });
      set(ridgeMid, { transform: 'translate(' + hm.toFixed(1) + ',0)' });
      for (var i = 0; i < cloudItems.length; i++) {
        var ci = cloudItems[i], cx = ci.x - off * 0.05;
        cx = ((cx % 2600) + 2600) % 2600; if (cx > 2500) cx -= 2600;
        set(ci.n, { transform: 'translate(' + cx.toFixed(1) + ',' + ci.y + ') scale(' + ci.s.toFixed(2) + ')' });
      }
      for (i = 0; i < forestItems.length; i++) {
        var fi = forestItems[i], fx = fi.x - off * 0.42;
        fx = ((fx % 2400) + 2400) % 2400; if (fx > 2330) fx -= 2400;
        set(fi.n, { transform: 'translate(' + fx.toFixed(1) + ',' + fi.y + ') scale(' + fi.s.toFixed(2) + ')' });
      }
      for (i = 0; i < dashItems.length; i++) {
        var di = dashItems[i], dx = di.x - off * 1.05;
        dx = ((dx % 2880) + 2880) % 2880; if (dx > 2800) dx -= 2880;
        set(di.n, { transform: 'translate(' + dx.toFixed(1) + ',' + di.y + ')' });
      }
      for (i = 0; i < foreItems.length; i++) {
        var qi = foreItems[i], qx = qi.x - off * 2.1;
        qx = ((qx % 3960) + 3960) % 3960; if (qx > 3800) qx -= 3960;
        set(qi.n, { transform: 'translate(' + (qx - 120).toFixed(1) + ',' + qi.y + ') scale(' + qi.s.toFixed(2) + ',' + (qi.s * 1.25).toFixed(2) + ')' });
      }

      /* --- the quad --- */
      var ang = wheelieAngle(sn, t);
      var a = S.quad.actor;
      var riding = a.mode === 'ride';
      set(quadG, { transform: 'translate(' + QG.quadX + ',' + QG.groundY + ') scale(' + QG.k + ')' });
      set(quadTurn, { transform: 'rotate(' + (-ang).toFixed(2) + ')' });
      set(quadShadow, { transform: 'translate(60,4) scale(' + (riding ? 1 : 0.7) + ')' });
      var spin = ((S.wheelAngle * 0.9) + S.speed * 7) % 360;
      if (qWheelR) set(qWheelR, { transform: 'rotate(' + spin.toFixed(1) + ')' });
      if (qWheelF) set(qWheelF, { transform: 'rotate(' + spin.toFixed(1) + ')' });

      /* --- dust --- */
      for (i = 0; i < dust.length; i++) {
        var du = dust[i];
        var life = ((t * (0.8 + sn * 2.2) + du.ph) % 1);
        var dx2 = -life * (90 + sn * 260) - 10;
        var dy2 = -life * (40 + sn * 90) + 6;
        set(du.n, {
          cx: dx2.toFixed(1), cy: dy2.toFixed(1), r: (20 + life * (70 + sn * 80)).toFixed(1),
          opacity: ((1 - life) * (0.08 + sn * 0.42)).toFixed(2)
        });
      }

      /* --- the rider on the deck --- */
      if (a.mode === 'fly') {
        rider.g.setAttribute('opacity', 1);
        applyPose(rider, flyerPose(a, t),
          'translate(' + a.x.toFixed(1) + ',' + a.y.toFixed(1) + ') rotate(' + a.rot.toFixed(1) + ') scale(' +
          (a.face === 'r' ? -FS : FS) + ',' + FS + ')');
      } else if (a.mode === 'gone') {
        rider.g.setAttribute('opacity', 0);
      } else {
        rider.g.setAttribute('opacity', 1);
        var rad = -ang * Math.PI / 180;
        var px = QG.deck.x, py = QG.deck.y;
        var rx = px * Math.cos(rad) - py * Math.sin(rad);
        var ry = px * Math.sin(rad) + py * Math.cos(rad);
        var dx = QG.quadX + rx * QG.k, dy = QG.groundY + ry * QG.k;
        var sway = Math.sin(t * (4.4 + sn * 7)) * (2 + sn * 7);
        var bend = lerp(0, 14, sn) + sway * 0.35;
        var pose = {
          hip: P(0, -78), chest: P(-6 - bend, -152), wHip: 22, wChest: 28,
          head: P(-10 - bend * 1.2, -188), headA: 4 - bend * 0.4 + sway * 0.4,
          kneeF: P(-22, -42), footF: P(-30, -2),
          kneeN: P(20, -44), footN: P(28, -2),
          elbowF: P(-44, -150 + sway), handF: P(-74, -158 + sway * 1.6),
          elbowN: P(34, -148), handN: P(68, -156 - sway),
          tail: cloth(P(4, -86), 28 + sn * 54, 9 + sn * 20, t, 0.7, 1),
          scarf: cloth(P(14, -150), 34 + sn * 70, 10 + sn * 22, t, 2.2, 1),
          knot: cloth(P(26, -184), 13 + sn * 28, 7 + sn * 15, t, 1.6, 1)
        };
        applyPose(rider, pose, 'translate(' + dx.toFixed(1) + ',' + dy.toFixed(1) + ') rotate(' + (-ang * 0.55).toFixed(1) +
          ') scale(' + (-QG.riderFS * QG.k).toFixed(3) + ',' + (QG.riderFS * QG.k).toFixed(3) + ') rotate(' + (sway * 0.4).toFixed(1) + ')');
      }

      /* --- speed lines --- */
      linesG.setAttribute('opacity', (0.05 + sn * 0.55).toFixed(2));
      for (i = 0; i < lines.length; i++) {
        var l = lines[i];
        l.x -= (300 + sn * 3000) * l.s * dt;
        if (l.x < -360) { l.x = SVGW + rnd() * 400; l.y = rnd() * SVGH; l.ph = rnd(); }
        set(l.n, {
          x: l.x.toFixed(1), y: l.y.toFixed(1), width: (30 + sn * 280 * l.s).toFixed(1),
          opacity: ((0.1 + sn * 0.5) * (0.35 + l.ph * 0.65)).toFixed(2),
          fill: l.ph > 0.72 ? pal.rim : '#ffffff', height: (1.6 + l.ph * 2.8).toFixed(1)
        });
      }
      flash.setAttribute('opacity', clamp(S.flash, 0, 1).toFixed(3));
      return api;
    };

    return api;
  }

  global.SlavagameScene = {
    createStage: createStage, createQuadStage: createQuadStage,
    G: G, PALETTE: PALETTE, SVGW: SVGW, SVGH: SVGH,
    el: el, set: set, flow: flow, ribbon: ribbon
  };
})(typeof window !== 'undefined' ? window : globalThis);
