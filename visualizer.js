/**
 * Low-power audio-reactive gradient wave visualizer.
 *
 * Mobile heat & battery safeguards:
 * - Internal canvas resolution capped at 1x CSS pixels (max 960px wide) — 4-9x fewer pixels than Retina 3x.
 * - Zero ctx.filter, zero ctx.shadowBlur (fake glow via cheap double stroke).
 * - Frame rate capped to ~30 FPS (~33ms interval).
 * - Complete sleep (0 FPS, no requestAnimationFrame) when idle, paused, or tab hidden.
 */
(function (global) {
  'use strict';

  var MAX_WIDTH = 960;
  var MAX_HEIGHT = 960;
  var FRAME_INTERVAL_MS = 33; // ~30 FPS: silky for smooth waves, half the GPU/CPU load

  function hexToRgba(hex, alpha) {
    if (typeof hex !== 'string') return 'rgba(155,107,255,' + alpha + ')';
    var clean = hex.replace('#', '').trim();
    if (clean.length === 3) {
      clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
    }
    var num = parseInt(clean, 16);
    if (isNaN(num)) return 'rgba(155,107,255,' + alpha + ')';
    var r = (num >> 16) & 255;
    var g = (num >> 8) & 255;
    var b = num & 255;
    return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
  }

  function WaveVisualizer(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true, desynchronized: true });
    this.width = 360;
    this.height = 640;
    this.colors = ['#ff6b9d', '#9b6bff', '#4cc9f0'];

    this.audioCtx = null;
    this.analyser = null;
    this.sourceNode = null;
    this.freqData = null;
    this.audioConnected = false;

    this.running = false;
    this.settling = false;
    this.rafId = null;
    this.lastFrameTime = 0;
    this.phase = 0;

    // Smoothed frequency bands (0..1)
    this.bass = 0;
    this.mid = 0;
    this.treble = 0;
    this.zeroFrames = 0;

    this.reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.onFrame = this.onFrame.bind(this);
    this.resize = this.resize.bind(this);

    this.resize();
    window.addEventListener('resize', this.resize, { passive: true });
  }

  WaveVisualizer.prototype.setColors = function (colors) {
    if (Array.isArray(colors) && colors.length >= 2) {
      this.colors = [
        colors[0],
        colors[1],
        colors[2] || colors[0]
      ];
      this.buildGradients();
      if (!this.running) {
        this.draw(0, 0, 0);
      }
    }
  };

  WaveVisualizer.prototype.resize = function () {
    var rectW = window.innerWidth || 360;
    var rectH = window.innerHeight || 640;
    // Keep 1x CSS resolution and cap large viewports to save GPU fill-rate
    var scale = Math.min(1, MAX_WIDTH / rectW, MAX_HEIGHT / rectH);
    this.width = Math.max(240, Math.round(rectW * scale));
    this.height = Math.max(320, Math.round(rectH * scale));

    this.canvas.width = this.width;
    this.canvas.height = this.height;
    this.buildGradients();

    if (!this.running) {
      this.draw(this.bass, this.mid, this.treble);
    }
  };

  WaveVisualizer.prototype.buildGradients = function () {
    var ctx = this.ctx;
    var w = this.width;
    var h = this.height;
    var c1 = this.colors[0];
    var c2 = this.colors[1];
    var c3 = this.colors[2];

    this.strokeGrad1 = ctx.createLinearGradient(0, 0, w, 0);
    this.strokeGrad1.addColorStop(0, hexToRgba(c1, 0.85));
    this.strokeGrad1.addColorStop(0.5, hexToRgba(c2, 0.95));
    this.strokeGrad1.addColorStop(1, hexToRgba(c3, 0.85));

    this.strokeGrad2 = ctx.createLinearGradient(0, 0, w, 0);
    this.strokeGrad2.addColorStop(0, hexToRgba(c3, 0.7));
    this.strokeGrad2.addColorStop(0.5, hexToRgba(c1, 0.85));
    this.strokeGrad2.addColorStop(1, hexToRgba(c2, 0.7));

    this.fillGrad1 = ctx.createLinearGradient(0, h * 0.42, 0, h);
    this.fillGrad1.addColorStop(0, hexToRgba(c2, 0.24));
    this.fillGrad1.addColorStop(0.55, hexToRgba(c1, 0.12));
    this.fillGrad1.addColorStop(1, hexToRgba(c3, 0.02));

    this.fillGrad2 = ctx.createLinearGradient(0, h * 0.48, 0, h);
    this.fillGrad2.addColorStop(0, hexToRgba(c3, 0.22));
    this.fillGrad2.addColorStop(0.6, hexToRgba(c2, 0.10));
    this.fillGrad2.addColorStop(1, hexToRgba(c1, 0.01));

    this.fillGrad3 = ctx.createLinearGradient(0, h * 0.55, 0, h);
    this.fillGrad3.addColorStop(0, hexToRgba(c1, 0.18));
    this.fillGrad3.addColorStop(1, 'rgba(0,0,0,0)');
  };

  /**
   * Must be called synchronously inside a user gesture (Play click) for iOS Safari.
   */
  WaveVisualizer.prototype.connectAudio = function (audioEl) {
    var AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;

    try {
      if (!this.audioCtx) {
        this.audioCtx = new AudioCtx();
      }
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume();
      }
      if (!this.audioConnected) {
        this.sourceNode = this.audioCtx.createMediaElementSource(audioEl);
        this.analyser = this.audioCtx.createAnalyser();
        this.analyser.fftSize = 256; // 128 bins — very fast
        this.analyser.smoothingTimeConstant = 0.82;
        this.freqData = new Uint8Array(this.analyser.frequencyBinCount);

        this.sourceNode.connect(this.analyser);
        this.analyser.connect(this.audioCtx.destination);
        this.audioConnected = true;
      }
      return true;
    } catch (err) {
      // Fallback to gentle procedural wave if Web Audio fails in restricted WebViews
      return false;
    }
  };

  WaveVisualizer.prototype.start = function () {
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      try {
        this.audioCtx.resume();
      } catch (_) {
        // Ignore resume failure
      }
    }
    this.settling = false;
    this.zeroFrames = 0;
    if (this.running) return;
    this.running = true;
    this.lastFrameTime = 0;
    this.rafId = requestAnimationFrame(this.onFrame);
  };

  WaveVisualizer.prototype.pause = function () {
    if (!this.running) return;
    // Gently settle wave back to calm state, then stop RAF completely (0 FPS)
    this.settling = true;
  };

  WaveVisualizer.prototype.stopImmediate = function () {
    this.running = false;
    this.settling = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  };

  WaveVisualizer.prototype.sampleBands = function () {
    if (this.settling) {
      return { bass: 0, mid: 0, treble: 0 };
    }

    if (this.analyser && this.freqData) {
      this.analyser.getByteFrequencyData(this.freqData);

      var bassSum = 0;
      for (var i = 0; i < 8; i++) bassSum += this.freqData[i];
      var midSum = 0;
      for (var j = 8; j < 36; j++) midSum += this.freqData[j];
      var highSum = 0;
      for (var k = 36; k < 80; k++) highSum += this.freqData[k];

      var b = bassSum / (8 * 255);
      var m = midSum / (28 * 255);
      var t = highSum / (44 * 255);

      if (b + m + t < 0.004) {
        this.zeroFrames++;
      } else {
        this.zeroFrames = 0;
      }

      // If Web Audio returns silence for ~25 frames (~0.8s) due to WebView quirks,
      // gently animate a soft procedural breathing wave instead of staying flat.
      if (this.zeroFrames < 25) {
        return { bass: b, mid: m, treble: t };
      }
    }

    var p = this.phase;
    return {
      bass: 0.28 + 0.16 * Math.sin(p * 1.4),
      mid: 0.24 + 0.14 * Math.sin(p * 2.1 + 1.2),
      treble: 0.18 + 0.10 * Math.cos(p * 3.0)
    };
  };

  WaveVisualizer.prototype.onFrame = function (now) {
    if (!this.running) return;
    this.rafId = requestAnimationFrame(this.onFrame);

    if (document.hidden) return;
    if (this.lastFrameTime && now - this.lastFrameTime < FRAME_INTERVAL_MS) {
      return;
    }
    var dt = this.lastFrameTime ? Math.min(0.1, (now - this.lastFrameTime) / 1000) : 0.033;
    this.lastFrameTime = now;

    var raw = this.sampleBands();
    var smooth = this.settling ? 0.12 : 0.22;
    this.bass += (raw.bass - this.bass) * smooth;
    this.mid += (raw.mid - this.mid) * smooth;
    this.treble += (raw.treble - this.treble) * smooth;

    var speed = this.reducedMotion ? 0.45 : (1.05 + this.mid * 1.6);
    this.phase += dt * speed;

    this.draw(this.bass, this.mid, this.treble);

    if (this.settling && this.bass < 0.005 && this.mid < 0.005 && this.treble < 0.005) {
      this.bass = 0;
      this.mid = 0;
      this.treble = 0;
      this.draw(0, 0, 0);
      this.stopImmediate();
    }
  };

  WaveVisualizer.prototype.drawWaveLayer = function (opts) {
    var ctx = this.ctx;
    var w = this.width;
    var h = this.height;
    var segments = 26; // Very few points -> fast Bezier curve
    var step = w / segments;
    var baseY = h * opts.yRatio;
    var amp = opts.baseAmp + opts.energy * h * opts.energyScale;

    var ptsX = new Float32Array(segments + 1);
    var ptsY = new Float32Array(segments + 1);

    for (var i = 0; i <= segments; i++) {
      var x = i * step;
      var nx = i / segments;
      // Edge envelope keeps corners calm and puts visual weight in the middle
      var env = Math.sin(nx * Math.PI);
      var envSoft = 0.25 + 0.75 * env;
      var y =
        baseY +
        Math.sin(nx * opts.freq1 + this.phase * opts.speed1 + opts.offset) * amp * envSoft +
        Math.sin(nx * opts.freq2 - this.phase * opts.speed2 + opts.offset * 1.7) * (amp * 0.42) * envSoft;
      ptsX[i] = x;
      ptsY[i] = y;
    }

    // Filled ribbon down to bottom
    ctx.beginPath();
    ctx.moveTo(0, h);
    ctx.lineTo(ptsX[0], ptsY[0]);
    for (var j = 0; j < segments; j++) {
      var midX = (ptsX[j] + ptsX[j + 1]) * 0.5;
      var midY = (ptsY[j] + ptsY[j + 1]) * 0.5;
      ctx.quadraticCurveTo(ptsX[j], ptsY[j], midX, midY);
    }
    ctx.lineTo(ptsX[segments], ptsY[segments]);
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fillStyle = opts.fill;
    ctx.fill();

    // Crest line (cheap double-pass glow instead of heavy shadowBlur)
    ctx.beginPath();
    ctx.moveTo(ptsX[0], ptsY[0]);
    for (var k = 0; k < segments; k++) {
      var mx = (ptsX[k] + ptsX[k + 1]) * 0.5;
      var my = (ptsY[k] + ptsY[k + 1]) * 0.5;
      ctx.quadraticCurveTo(ptsX[k], ptsY[k], mx, my);
    }
    ctx.lineTo(ptsX[segments], ptsY[segments]);

    ctx.lineWidth = opts.glowWidth;
    ctx.globalAlpha = opts.glowAlpha;
    ctx.strokeStyle = opts.stroke;
    ctx.stroke();

    ctx.lineWidth = opts.lineWidth;
    ctx.globalAlpha = opts.lineAlpha;
    ctx.strokeStyle = opts.stroke;
    ctx.stroke();
    ctx.globalAlpha = 1;
  };

  WaveVisualizer.prototype.draw = function (bass, mid, treble) {
    var ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    var motionFactor = this.reducedMotion ? 0.35 : 1;

    // Back bass wave
    this.drawWaveLayer({
      yRatio: 0.64,
      baseAmp: 10,
      energy: bass * motionFactor,
      energyScale: 0.13,
      freq1: 4.2,
      freq2: 7.4,
      speed1: 0.9,
      speed2: 0.65,
      offset: 0.0,
      fill: this.fillGrad1,
      stroke: this.strokeGrad1,
      glowWidth: 7,
      glowAlpha: 0.16,
      lineWidth: 1.6,
      lineAlpha: 0.65
    });

    // Middle vocal wave
    this.drawWaveLayer({
      yRatio: 0.70,
      baseAmp: 8,
      energy: mid * motionFactor,
      energyScale: 0.11,
      freq1: 5.8,
      freq2: 10.2,
      speed1: 1.25,
      speed2: 0.9,
      offset: 2.1,
      fill: this.fillGrad2,
      stroke: this.strokeGrad2,
      glowWidth: 6,
      glowAlpha: 0.18,
      lineWidth: 1.8,
      lineAlpha: 0.8
    });

    // Foreground treble wave
    this.drawWaveLayer({
      yRatio: 0.77,
      baseAmp: 6,
      energy: (treble * 0.7 + bass * 0.3) * motionFactor,
      energyScale: 0.085,
      freq1: 7.5,
      freq2: 13.0,
      speed1: 1.55,
      speed2: 1.15,
      offset: 4.3,
      fill: this.fillGrad3,
      stroke: this.strokeGrad1,
      glowWidth: 5,
      glowAlpha: 0.14,
      lineWidth: 1.3,
      lineAlpha: 0.55
    });
  };

  global.WaveVisualizer = WaveVisualizer;
})(window);
