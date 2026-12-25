/**
 * Low-power real-time FFT frequency bar equalizer with gradient colors and peak caps.
 *
 * Mobile heat & battery safeguards:
 * - Internal canvas resolution capped at 1x CSS pixels (max 960px).
 * - Zero ctx.filter, zero ctx.shadowBlur (pure fast rounded rects).
 * - Frame rate capped to ~38 FPS (~26ms) for snappy beat response with low GPU load.
 * - Complete sleep (0 FPS, hidden canvas) before Play, on Pause, and when tab is hidden.
 */
(function (global) {
  'use strict';

  var MAX_WIDTH = 960;
  var MAX_HEIGHT = 960;
  var FRAME_INTERVAL_MS = 26; // ~38 FPS: crisp beat punch, low mobile heat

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

  function fillRoundedRect(ctx, x, y, w, h, r) {
    var rad = Math.min(r, w * 0.5, h * 0.5);
    if (rad <= 0.5) {
      ctx.fillRect(x, y, w, h);
      return;
    }
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
    ctx.fill();
  }

  function WaveVisualizer(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true, desynchronized: true });
    this.width = 360;
    this.height = 640;
    this.colors = ['#ff6b9d', '#9b6bff', '#4cc9f0'];
    this.anchorEl = null;
    this.baseRatio = 0.72;

    this.audioCtx = null;
    this.analyser = null;
    this.sourceNode = null;
    this.freqData = null;
    this.audioConnected = false;

    this.barCount = 36;
    this.levels = new Float32Array(this.barCount);
    this.binRanges = [];

    this.running = false;
    this.settling = false;
    this.rafId = null;
    this.lastFrameTime = 0;

    this.reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.onFrame = this.onFrame.bind(this);
    this.resize = this.resize.bind(this);

    this.resize();
    window.addEventListener('resize', this.resize, { passive: true });
  }

  WaveVisualizer.prototype.buildBinMap = function () {
    // Logarithmic frequency mapping from ~45 Hz to ~13.5 kHz with 2048-point FFT (~21.5 Hz/bin)
    var fftBins = this.analyser ? this.analyser.frequencyBinCount : 1024;
    var sampleRate = this.audioCtx ? this.audioCtx.sampleRate : 44100;
    var nyquist = sampleRate * 0.5;
    var minFreq = 45;
    var maxFreq = Math.min(13500, nyquist * 0.85);
    var count = this.barCount;

    this.binRanges = [];
    for (var i = 0; i < count; i++) {
      var f0 = minFreq * Math.pow(maxFreq / minFreq, i / count);
      var f1 = minFreq * Math.pow(maxFreq / minFreq, (i + 1) / count);
      var exactStart = Math.max(1, (f0 / nyquist) * fftBins);
      var exactEnd = Math.min(fftBins - 1, (f1 / nyquist) * fftBins);
      var b0 = Math.floor(exactStart);
      var b1 = Math.ceil(exactEnd);
      var exactCenter = (exactStart + exactEnd) * 0.5;
      // Gentle perceptual tilt boost for highs
      var tilt = 0.86 + 0.44 * (i / (count - 1));
      this.binRanges.push({
        start: b0,
        end: Math.max(b0 + 1, b1),
        center: exactCenter,
        narrow: (exactEnd - exactStart) < 1.25,
        tilt: tilt
      });
    }
  };

  WaveVisualizer.prototype.setColors = function (colors) {
    if (Array.isArray(colors) && colors.length >= 2) {
      this.colors = [
        colors[0],
        colors[1],
        colors[2] || colors[0]
      ];
      this.buildGradients();
      if (!this.running) {
        this.ctx.clearRect(0, 0, this.width, this.height);
      }
    }
  };

  WaveVisualizer.prototype.setAnchor = function (el) {
    this.anchorEl = el || null;
    this.updateAnchor();
  };

  WaveVisualizer.prototype.updateAnchor = function () {
    var vh = window.innerHeight || 640;
    if (this.anchorEl && !this.anchorEl.classList.contains('hidden')) {
      var rect = this.anchorEl.getBoundingClientRect();
      if (rect && rect.height > 0 && rect.top > 120) {
        // Leave clean breathing room above the bottom player panel so neither bars nor reflection overlap it
        var gapPx = Math.max(26, Math.round(vh * 0.048));
        var safeTop = Math.max(vh * 0.56, rect.top - gapPx);
        this.baseRatio = safeTop / vh;
        return;
      }
    }
    this.baseRatio = 0.74;
  };

  WaveVisualizer.prototype.resize = function () {
    var rectW = window.innerWidth || 360;
    var rectH = window.innerHeight || 640;
    var scale = Math.min(1, MAX_WIDTH / rectW, MAX_HEIGHT / rectH);
    this.width = Math.max(240, Math.round(rectW * scale));
    this.height = Math.max(320, Math.round(rectH * scale));

    this.canvas.width = this.width;
    this.canvas.height = this.height;
    this.updateAnchor();

    // Responsive bar count: clean chunky bars on phones, wider spectrum on desktop
    var nextBars = rectW < 440 ? 32 : rectW < 760 ? 40 : 48;
    if (nextBars !== this.barCount || this.binRanges.length === 0) {
      this.barCount = nextBars;
      this.levels = new Float32Array(this.barCount);
      this.buildBinMap();
    }

    this.buildGradients();

    if (!this.running) {
      this.ctx.clearRect(0, 0, this.width, this.height);
    }
  };

  WaveVisualizer.prototype.buildGradients = function () {
    var ctx = this.ctx;
    var w = this.width;
    var c1 = this.colors[0];
    var c2 = this.colors[1];
    var c3 = this.colors[2];

    this.barGrad = ctx.createLinearGradient(0, 0, w, 0);
    this.barGrad.addColorStop(0, hexToRgba(c1, 0.88));
    this.barGrad.addColorStop(0.5, hexToRgba(c2, 0.92));
    this.barGrad.addColorStop(1, hexToRgba(c3, 0.88));

    this.reflectGrad = ctx.createLinearGradient(0, 0, w, 0);
    this.reflectGrad.addColorStop(0, hexToRgba(c1, 0.22));
    this.reflectGrad.addColorStop(0.5, hexToRgba(c2, 0.24));
    this.reflectGrad.addColorStop(1, hexToRgba(c3, 0.22));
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
        this.analyser.fftSize = 2048; // 1024 bins (~21.5 Hz/bin) — crisp sub-bass & kick separation
        this.analyser.smoothingTimeConstant = 0.62; // Punchy real-time response
        this.analyser.minDecibels = -85;
        this.analyser.maxDecibels = -18;
        this.freqData = new Uint8Array(this.analyser.frequencyBinCount);

        this.sourceNode.connect(this.analyser);
        this.analyser.connect(this.audioCtx.destination);
        this.audioConnected = true;
        this.buildBinMap();
      }
      return true;
    } catch (err) {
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
    this.canvas.classList.add('is-visible');
    if (this.running) return;
    this.running = true;
    this.lastFrameTime = 0;
    this.rafId = requestAnimationFrame(this.onFrame);
  };

  WaveVisualizer.prototype.pause = function () {
    this.canvas.classList.remove('is-visible');
    if (!this.running) return;
    this.settling = true;
  };

  WaveVisualizer.prototype.stopImmediate = function () {
    this.running = false;
    this.settling = false;
    this.canvas.classList.remove('is-visible');
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.levels.fill(0);
    this.ctx.clearRect(0, 0, this.width, this.height);
  };

  WaveVisualizer.prototype.onFrame = function (now) {
    if (!this.running) return;
    this.rafId = requestAnimationFrame(this.onFrame);

    if (document.hidden) return;
    if (this.lastFrameTime && now - this.lastFrameTime < FRAME_INTERVAL_MS) {
      return;
    }
    this.lastFrameTime = now;

    var count = this.barCount;
    var hasAudio = !this.settling && this.analyser && this.freqData;
    if (hasAudio) {
      this.analyser.getByteFrequencyData(this.freqData);
    }

    var maxLevel = 0;
    var attack = this.reducedMotion ? 0.25 : 0.62;
    var decay = this.settling ? 0.16 : (this.reducedMotion ? 0.12 : 0.17);

    for (var i = 0; i < count; i++) {
      var target = 0;
      if (hasAudio) {
        var range = this.binRanges[i];
        var raw = 0;
        if (range.narrow) {
          // Interpolate between adjacent FFT bins for smooth, distinct sub-bass bars
          var lo = Math.floor(range.center);
          var hi = Math.min(this.freqData.length - 1, lo + 1);
          var frac = range.center - lo;
          raw = (this.freqData[lo] * (1 - frac) + this.freqData[hi] * frac) / 255;
        } else {
          var peakVal = 0;
          var sumVal = 0;
          var bins = range.end - range.start;
          for (var b = range.start; b < range.end; b++) {
            var v = this.freqData[b];
            sumVal += v;
            if (v > peakVal) peakVal = v;
          }
          // Blend average + peak for punchy transients without jitter
          raw = ((sumVal / bins) * 0.55 + peakVal * 0.45) / 255;
        }
        // Apply noise floor & perceptual curve so quiet passages stay calm and beats pop
        raw = Math.max(0, (raw - 0.05) / 0.95);
        target = Math.min(1, Math.pow(raw, 1.35) * range.tilt);
      }

      var prev = this.levels[i];
      var next = target > prev
        ? prev + (target - prev) * attack
        : prev + (target - prev) * decay;
      if (next < 0.002) next = 0;
      this.levels[i] = next;
      if (next > maxLevel) maxLevel = next;
    }

    this.draw();

    if (this.settling && maxLevel < 0.004) {
      this.stopImmediate();
    }
  };

  WaveVisualizer.prototype.draw = function () {
    var ctx = this.ctx;
    var w = this.width;
    var h = this.height;
    var count = this.barCount;

    ctx.clearRect(0, 0, w, h);

    var sidePad = Math.max(12, Math.round(w * 0.04));
    var usableW = w - sidePad * 2;
    var slotW = usableW / count;
    var gap = Math.max(2, Math.min(5, Math.round(slotW * 0.28)));
    var barW = Math.max(2, slotW - gap);
    var radius = Math.min(4, barW * 0.45);

    // Baseline dynamically anchored above bottom controls; reflection fits cleanly in the gap below it
    var baseY = Math.round(h * this.baseRatio);
    var maxBarH = Math.round(h * (this.reducedMotion ? 0.14 : 0.22));
    var minBarH = 3;
    var maxRefH = Math.max(6, Math.round(h * 0.036));

    // Main frequency bars
    ctx.fillStyle = this.barGrad;
    for (var i = 0; i < count; i++) {
      var x = sidePad + i * slotW + gap * 0.5;
      var barH = minBarH + this.levels[i] * (maxBarH - minBarH);
      fillRoundedRect(ctx, x, baseY - barH, barW, barH, radius);
    }

    // Subtle mirror reflection capped so it never touches the bottom controls
    ctx.fillStyle = this.reflectGrad;
    for (var j = 0; j < count; j++) {
      var rx = sidePad + j * slotW + gap * 0.5;
      var refH = Math.min(maxRefH, Math.max(2, (minBarH + this.levels[j] * (maxBarH - minBarH)) * 0.22));
      fillRoundedRect(ctx, rx, baseY + 3, barW, refH, radius);
    }
  };

  global.WaveVisualizer = WaveVisualizer;
})(window);
