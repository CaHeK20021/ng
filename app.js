(function () {
  'use strict';

  var els = {
    screenLoading: document.getElementById('screen-loading'),
    screenEmpty: document.getElementById('screen-empty'),
    screenPlayer: document.getElementById('screen-player'),
    emptyTitle: document.getElementById('empty-title'),
    emptyDesc: document.getElementById('empty-desc'),
    btnRetry: document.getElementById('btn-retry'),

    recipientName: document.getElementById('recipient-name'),
    greetingText: document.getElementById('greeting-text'),
    noLyricsGreeting: document.getElementById('no-lyrics-greeting'),

    introStage: document.getElementById('intro-stage'),
    btnHeroPlay: document.getElementById('btn-hero-play'),

    lyricsStage: document.getElementById('lyrics-stage'),
    lyricsScroll: document.getElementById('lyrics-scroll'),
    lyricsList: document.getElementById('lyrics-list'),
    noLyricsCard: document.getElementById('no-lyrics-card'),

    playerControls: document.getElementById('player-controls'),
    statusBanner: document.getElementById('status-banner'),
    seekSlider: document.getElementById('seek-slider'),
    seekFill: document.getElementById('seek-fill'),
    timeCurrent: document.getElementById('time-current'),
    timeDuration: document.getElementById('time-duration'),

    btnRepeat: document.getElementById('btn-repeat'),
    btnBack: document.getElementById('btn-back'),
    btnToggle: document.getElementById('btn-toggle'),
    btnForward: document.getElementById('btn-forward'),
    btnDownload: document.getElementById('btn-download'),
    iconPlay: document.getElementById('icon-play'),
    iconPause: document.getElementById('icon-pause'),
    iconBuffer: document.getElementById('icon-buffer'),

    audio: document.getElementById('audio'),
    canvas: document.getElementById('wave-canvas')
  };

  var visualizer = new window.WaveVisualizer(els.canvas);
  visualizer.setAnchor(els.playerControls);

  var state = {
    track: null,
    started: false,
    isSeeking: false,
    isTimedLyrics: false,
    lyrics: [],
    lyricNodes: [],
    lyricWords: [],
    themeColors: ['#ff6b9d', '#9b6bff', '#4cc9f0'],
    activeIndex: -1,
    previewNextIdx: -1,
    browseIdx: -1,
    lastScrolledIdx: -1,
    defaultHeader: 'Песня для тебя',
    headerPhrases: [],
    headerIntervalMs: 7000,
    headerOrder: 'sequential',
    headerQueue: [],
    headerIdx: -1,
    headerLastText: '',
    headerTimer: null,
    headerFadeTimer: null,
    introRevealDone: false,
    introBoosted: false,
    introStartTime: 0,
    introBtnDelayMs: 0,
    introRevealTimer: null,
    returnIntroTimer: null,
    clockMediaTime: 0,
    clockPerfTime: 0,
    clockSmoothTime: 0,
    syncRafId: null,
    wakeLock: null
  };

  function showScreen(name) {
    els.screenLoading.classList.toggle('hidden', name !== 'loading');
    els.screenEmpty.classList.toggle('hidden', name !== 'empty');
    els.screenPlayer.classList.toggle('hidden', name !== 'player');
  }

  function showEmpty(title, desc, canRetry) {
    els.emptyTitle.textContent = title;
    els.emptyDesc.textContent = desc;
    els.btnRetry.classList.toggle('hidden', !canRetry);
    showScreen('empty');
  }

  function showStatus(msg) {
    if (!msg) {
      els.statusBanner.classList.add('hidden');
      els.statusBanner.textContent = '';
      return;
    }
    els.statusBanner.textContent = msg;
    els.statusBanner.classList.remove('hidden');
  }

  function formatTime(sec) {
    if (!isFinite(sec) || sec < 0) return '0:00';
    var total = Math.floor(sec);
    var m = Math.floor(total / 60);
    var s = total % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function setPlayIcon(mode) {
    // mode: 'play' | 'pause' | 'buffer'
    els.iconPlay.classList.toggle('hidden', mode !== 'play');
    els.iconPause.classList.toggle('hidden', mode !== 'pause');
    els.iconBuffer.classList.toggle('hidden', mode !== 'buffer');
  }

  /**
   * Parse standard LRC string: "[01:23.45] Line text"
   */
  function parseLrc(lrcText) {
    var lines = String(lrcText || '').split(/\r?\n/);
    var out = [];
    var tagRe = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;

    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i].trim();
      if (!raw) continue;
      var times = [];
      var match;
      tagRe.lastIndex = 0;
      while ((match = tagRe.exec(raw)) !== null) {
        var mins = parseInt(match[1], 10);
        var secs = parseInt(match[2], 10);
        var frac = match[3] ? parseInt(match[3].padEnd(3, '0'), 10) / 1000 : 0;
        times.push(mins * 60 + secs + frac);
      }
      if (!times.length) continue;
      var text = raw.replace(tagRe, '').trim();
      for (var j = 0; j < times.length; j++) {
        out.push({ t: times[j], text: text });
      }
    }
    out.sort(function (a, b) {
      return a.t - b.t;
    });
    return out;
  }

  function normalizeLyrics(track) {
    if (Array.isArray(track.lyrics) && track.lyrics.length > 0) {
      var first = track.lyrics[0];
      if (typeof first === 'string') {
        return {
          timed: false,
          items: track.lyrics.map(function (line) {
            return { t: null, text: String(line) };
          })
        };
      }
      var timedItems = track.lyrics
        .filter(function (item) {
          return item && typeof item.t === 'number' && isFinite(item.t);
        })
        .map(function (item) {
          var out = { t: item.t, text: String(item.text || '').trim() };
          if (Array.isArray(item.w) && item.w.length > 0) {
            out.w = item.w;
          }
          return out;
        })
        .sort(function (a, b) {
          return a.t - b.t;
        });
      return { timed: true, items: timedItems };
    }

    if (typeof track.lrc === 'string' && track.lrc.trim()) {
      var parsed = parseLrc(track.lrc);
      if (parsed.length > 0) {
        return { timed: true, items: parsed };
      }
    }

    return { timed: false, items: [] };
  }

  function parseHexRgb(hex) {
    var clean = String(hex || '').replace('#', '').trim();
    if (clean.length === 3) {
      clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
    }
    var n = parseInt(clean, 16);
    if (isNaN(n)) return [155, 107, 255];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function sampleThemeColor(colors, t) {
    var clamped = Math.max(0, Math.min(1, t));
    var cA, cB, localT;
    if (clamped <= 0.5) {
      cA = parseHexRgb(colors[0]);
      cB = parseHexRgb(colors[1]);
      localT = clamped * 2;
    } else {
      cA = parseHexRgb(colors[1]);
      cB = parseHexRgb(colors[2] || colors[0]);
      localT = (clamped - 0.5) * 2;
    }
    var r = Math.round(cA[0] + (cB[0] - cA[0]) * localT);
    var g = Math.round(cA[1] + (cB[1] - cA[1]) * localT);
    var b = Math.round(cA[2] + (cB[2] - cA[2]) * localT);
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }

  function applyTheme(theme) {
    var root = document.documentElement;
    var bg = (theme && theme.bg) || '#070912';
    var colors = (theme && Array.isArray(theme.colors) && theme.colors.length >= 2)
      ? theme.colors
      : ['#ff6b9d', '#9b6bff', '#4cc9f0'];

    state.themeColors = [colors[0], colors[1], colors[2] || colors[0]];

    root.style.setProperty('--bg', bg);
    root.style.setProperty('--c1', colors[0]);
    root.style.setProperty('--c2', colors[1]);
    root.style.setProperty('--c3', colors[2] || colors[0]);

    var themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) themeMeta.setAttribute('content', bg);

    visualizer.setColors(colors);
  }

  function renderLyrics() {
    els.lyricsList.innerHTML = '';
    state.lyricNodes = [];
    state.lyricWords = [];
    state.activeIndex = -1;

    if (state.lyrics.length === 0) {
      els.lyricsScroll.classList.add('hidden');
      els.noLyricsCard.classList.remove('hidden');
      els.noLyricsGreeting.textContent =
        (state.track && state.track.greeting) || 'Слушай и наслаждайся';
      return;
    }

    els.lyricsScroll.classList.remove('hidden');
    els.noLyricsCard.classList.add('hidden');

    var frag = document.createDocumentFragment();
    for (var i = 0; i < state.lyrics.length; i++) {
      var item = state.lyrics[i];
      var isInstrumental = state.isTimedLyrics && item.text === '';
      var el = document.createElement(state.isTimedLyrics ? 'button' : 'p');
      if (state.isTimedLyrics) {
        el.type = 'button';
      }
      el.className = 'lyric-line';
      var wordsMeta = [];

      if (isInstrumental) {
        el.classList.add('is-instrumental');
        el.textContent = '';
        el.setAttribute('aria-hidden', 'true');
        el.tabIndex = -1;
      } else if (state.isTimedLyrics) {
        // Split line into word spans; glue standalone dashes (—/–/-) to previous word with NBSP so they never orphan
        var rawTokens = item.text.split(/\s+/).filter(Boolean);
        var tokens = [];
        for (var rt = 0; rt < rawTokens.length; rt++) {
          var tk = rawTokens[rt];
          if ((tk === '—' || tk === '–' || tk === '-') && tokens.length > 0) {
            tokens[tokens.length - 1] += '\u00A0' + tk;
          } else {
            tokens.push(tk);
          }
        }
        var totalWeight = 0;
        for (var tw = 0; tw < tokens.length; tw++) {
          totalWeight += Math.max(1, tokens[tw].length) + 0.5;
        }
        var acc = 0;
        for (var wIdx = 0; wIdx < tokens.length; wIdx++) {
          var word = tokens[wIdx];
          var weight = Math.max(1, word.length);
          var wStart = totalWeight > 0 ? acc / totalWeight : 0;
          var wEnd = totalWeight > 0 ? (acc + weight) / totalWeight : 1;
          acc += weight + 0.5;

          var span = document.createElement('span');
          span.className = 'lyric-word';
          span.textContent = word;
          span.setAttribute('data-text', word);
          span.style.setProperty('--wc1', sampleThemeColor(state.themeColors, wStart));
          span.style.setProperty('--wc2', sampleThemeColor(state.themeColors, wEnd));
          span.style.setProperty('--wp', '0%');
          el.appendChild(span);

          if (wIdx < tokens.length - 1) {
            el.appendChild(document.createTextNode(' '));
          }
          var wt = (Array.isArray(item.w) && item.w.length === tokens.length && Array.isArray(item.w[wIdx]))
            ? item.w[wIdx]
            : null;
          var tStart = (wt && typeof wt[0] === 'number' && isFinite(wt[0])) ? wt[0] : null;
          var tEnd = (wt && typeof wt[1] === 'number' && isFinite(wt[1])) ? wt[1] : null;
          wordsMeta.push({
            el: span,
            start: wStart,
            end: wEnd,
            tStart: tStart,
            tEnd: tEnd,
            lastWp: '0%'
          });
        }
      } else {
        el.textContent = item.text;
      }

      if (!state.isTimedLyrics) {
        el.classList.add('is-static');
      } else {
        el.dataset.index = String(i);
        el.addEventListener('click', onLyricClick);
      }

      frag.appendChild(el);
      state.lyricNodes.push(el);
      state.lyricWords.push(wordsMeta);
    }

    els.lyricsList.appendChild(frag);
  }

  function onLyricClick(e) {
    // Only allow browsing lyrics while paused; never move audio playback position
    if (!els.audio.paused || !state.started || !state.isTimedLyrics) return;
    var idx = parseInt(e.currentTarget.dataset.index, 10);
    if (isNaN(idx) || !state.lyrics[idx] || state.lyrics[idx].text === '') return;

    state.browseIdx = idx;
    applyBrowseWindow(idx);
    scrollToLyric(idx, false);
  }

  function findActiveLyricIndex(time) {
    var items = state.lyrics;
    var lo = 0;
    var hi = items.length - 1;
    var ans = -1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (items[mid].t <= time + 0.08) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  function findNeighborTextIndex(startIdx, step) {
    var i = startIdx + step;
    while (i >= 0 && i < state.lyrics.length) {
      if (state.lyrics[i].text !== '') return i;
      i += step;
    }
    return -1;
  }

  function scrollToLyric(idx, instant) {
    var node = state.lyricNodes[idx];
    if (!node) return;
    var jump = state.lastScrolledIdx >= 0 ? Math.abs(idx - state.lastScrolledIdx) : 0;
    state.lastScrolledIdx = idx;
    var container = els.lyricsScroll;
    var y = container.clientHeight * 0.36 - (node.offsetTop + node.offsetHeight * 0.5);

    // Jump immediately on initial layout or large seeks (>3 lines) so visible lines never lag off-screen
    if (instant || (state.isSeeking && jump > 2) || jump > 5) {
      els.lyricsList.classList.add('no-transition');
      els.lyricsList.style.transform = 'translate3d(0, ' + Math.round(y) + 'px, 0)';
      void els.lyricsList.offsetHeight;
      els.lyricsList.classList.remove('no-transition');
    } else {
      els.lyricsList.style.transform = 'translate3d(0, ' + Math.round(y) + 'px, 0)';
    }
  }

  window.addEventListener('resize', function () {
    if (state.started && state.lastScrolledIdx >= 0) {
      scrollToLyric(state.lastScrolledIdx, true);
    }
  }, { passive: true });

  var UPCOMING_LEAD_SEC = 0.5;

  function computeUpcomingIdx(idx, time) {
    var upcoming = findNeighborTextIndex(idx, 1);
    if (upcoming >= 0 && state.lyrics[upcoming].t - time <= UPCOMING_LEAD_SEC) {
      return upcoming;
    }
    return -1;
  }

  function applyVisibleWindow(idx, time) {
    var isCurrentEmpty = idx >= 0 && state.lyrics[idx] && state.lyrics[idx].text === '';
    var prevIdx = -1;
    var nextIdx = -1;

    if (idx === -1 || isCurrentEmpty) {
      // During intro or instrumental pauses, stay clean and reveal the upcoming line 0.5s before vocals
      nextIdx = computeUpcomingIdx(idx, time);
      state.previewNextIdx = nextIdx;
    } else {
      // Do not show lines across an instrumental pause (empty entry) before or after the current line
      prevIdx = (idx > 0 && state.lyrics[idx - 1].text !== '') ? idx - 1 : -1;
      nextIdx = (idx + 1 < state.lyrics.length && state.lyrics[idx + 1].text !== '') ? idx + 1 : -1;
      state.previewNextIdx = -1;
    }

    for (var i = 0; i < state.lyricNodes.length; i++) {
      var n = state.lyricNodes[i];
      n.classList.remove('is-browse-focus');
      n.classList.toggle('is-active', !isCurrentEmpty && i === idx);
      n.classList.toggle('is-prev', i === prevIdx);
      n.classList.toggle('is-next', i === nextIdx);
    }
  }

  function applyBrowseWindow(idx) {
    var prevIdx = findNeighborTextIndex(idx, -1);
    var nextIdx = findNeighborTextIndex(idx, 1);
    for (var i = 0; i < state.lyricNodes.length; i++) {
      var n = state.lyricNodes[i];
      n.classList.remove('is-active');
      n.classList.toggle('is-browse-focus', i === idx);
      n.classList.toggle('is-prev', i === prevIdx);
      n.classList.toggle('is-next', i === nextIdx);
    }
  }

  function stepPausedBrowse(dir) {
    if (!state.started || !state.isTimedLyrics || !els.audio.paused || state.lyrics.length === 0) {
      return;
    }
    var base = state.browseIdx;
    if (base === -1) {
      if (state.activeIndex >= 0 && state.lyrics[state.activeIndex].text !== '') {
        base = state.activeIndex;
      } else {
        var nearNext = findNeighborTextIndex(state.activeIndex, 1);
        var nearPrev = findNeighborTextIndex(state.activeIndex, -1);
        base = nearNext >= 0 ? nearNext : nearPrev;
        if (base >= 0) {
          state.browseIdx = base;
          applyBrowseWindow(base);
          scrollToLyric(base, false);
          return;
        }
      }
    }
    if (base === -1) return;
    var target = findNeighborTextIndex(base, dir);
    if (target === -1) return;
    state.browseIdx = target;
    applyBrowseWindow(target);
    scrollToLyric(target, false);
  }

  function exitPausedBrowse(time) {
    if (state.browseIdx === -1) return;
    state.browseIdx = -1;
    var t = typeof time === 'number' ? time : els.audio.currentTime;
    var idx = findActiveLyricIndex(t);
    state.activeIndex = idx;
    applyVisibleWindow(idx, t);
    var isCurrentEmpty = idx >= 0 && state.lyrics[idx] && state.lyrics[idx].text === '';
    var scrollIdx = idx >= 0 && !isCurrentEmpty
      ? idx
      : findNeighborTextIndex(idx, 1);
    if (scrollIdx >= 0) {
      scrollToLyric(scrollIdx, false);
    }
    if (idx >= 0 && !isCurrentEmpty) {
      updateActiveLineFill(idx, t);
    }
  }

  function updateActiveLineFill(idx, time) {
    if (idx < 0 || !state.lyricWords[idx] || state.lyricWords[idx].length === 0) return;
    var words = state.lyricWords[idx];
    var hasExactWords = words[0].tStart !== null && words[0].tEnd !== null;

    if (hasExactWords) {
      for (var j = 0; j < words.length; j++) {
        var ww = words[j];
        var wp;
        if (ww.tStart === null || ww.tEnd === null) {
          wp = '0%';
        } else if (time >= ww.tEnd) {
          wp = '122%';
        } else if (time <= ww.tStart) {
          wp = '0%';
        } else {
          var span = Math.max(0.06, ww.tEnd - ww.tStart);
          var wFrac = (time - ww.tStart) / span;
          wp = (wFrac * 122).toFixed(1) + '%';
        }
        if (wp !== ww.lastWp) {
          ww.lastWp = wp;
          ww.el.style.setProperty('--wp', wp);
        }
      }
      return;
    }

    var curr = state.lyrics[idx];
    var next = state.lyrics[idx + 1];
    var dur = 3.2;
    if (next && typeof next.t === 'number') {
      dur = Math.max(0.55, Math.min((next.t - curr.t) * 0.88, 5.2));
    } else if (isFinite(els.audio.duration) && els.audio.duration > curr.t) {
      dur = Math.max(0.8, Math.min((els.audio.duration - curr.t) * 0.85, 4.2));
    }

    var p = Math.max(0, Math.min(1, (time - curr.t) / dur));
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      var wpFallback;
      if (p >= w.end) {
        wpFallback = '122%';
      } else if (p <= w.start) {
        wpFallback = '0%';
      } else {
        var frac = (p - w.start) / (w.end - w.start);
        wpFallback = (frac * 122).toFixed(1) + '%';
      }
      if (wpFallback !== w.lastWp) {
        w.lastWp = wpFallback;
        w.el.style.setProperty('--wp', wpFallback);
      }
    }
  }

  function updateLyricsPosition(time, forceScroll) {
    if (!state.isTimedLyrics || state.lyrics.length === 0) return;

    var idx = findActiveLyricIndex(time);
    var isCurrentEmpty = idx >= 0 && state.lyrics[idx] && state.lyrics[idx].text === '';

    if (idx !== state.activeIndex) {
      state.activeIndex = idx;
      applyVisibleWindow(idx, time);
      // Do NOT yank the list away when entering an instrumental pause — let the previous line fade out in place.
      // Only scroll when an actual lyric line is active or when the upcoming line is within the 0.5s reveal window.
      if (idx >= 0 && !isCurrentEmpty) {
        scrollToLyric(idx, false);
      } else if (state.previewNextIdx >= 0) {
        scrollToLyric(state.previewNextIdx, false);
      }
    } else if (idx === -1 || isCurrentEmpty) {
      var upcoming = computeUpcomingIdx(idx, time);
      if (upcoming !== state.previewNextIdx) {
        if (upcoming >= 0) {
          // Position silently before fading in the upcoming line so it appears cleanly in center
          scrollToLyric(upcoming, true);
        }
        applyVisibleWindow(idx, time);
      }
    } else if (forceScroll && idx >= 0) {
      scrollToLyric(idx, false);
    }

    if (idx >= 0 && !isCurrentEmpty) {
      updateActiveLineFill(idx, time);
    }
  }

  function updateSeekUI(current, duration) {
    els.timeCurrent.textContent = formatTime(current);
    if (isFinite(duration) && duration > 0) {
      els.timeDuration.textContent = formatTime(duration);
      var pct = Math.min(100, Math.max(0, (current / duration) * 100));
      if (!state.isSeeking) {
        els.seekSlider.max = String(duration);
        els.seekSlider.value = String(current);
        els.seekFill.style.width = pct + '%';
      }
    }
  }

  function resetSmoothClock(time) {
    var t = typeof time === 'number' && isFinite(time) ? time : (els.audio.currentTime || 0);
    state.clockMediaTime = t;
    state.clockPerfTime = performance.now();
    state.clockSmoothTime = t;
  }

  // Smooth 60/144 FPS clock interpolated via performance.now() between coarse browser audio.currentTime ticks
  function getSmoothAudioTime() {
    var raw = els.audio.currentTime || 0;
    var nowMs = performance.now();
    if (els.audio.paused || els.audio.ended || state.isSeeking) {
      resetSmoothClock(raw);
      return raw;
    }
    if (raw !== state.clockMediaTime) {
      if (Math.abs(raw - state.clockSmoothTime) > 0.16) {
        state.clockSmoothTime = raw;
      }
      state.clockMediaTime = raw;
      state.clockPerfTime = nowMs;
    }
    var rate = els.audio.playbackRate || 1;
    var dt = Math.min(0.09, Math.max(0, (nowMs - state.clockPerfTime) * 0.001));
    var projected = state.clockMediaTime + dt * rate;
    if (projected >= state.clockSmoothTime) {
      state.clockSmoothTime = state.clockSmoothTime + (projected - state.clockSmoothTime) * 0.55;
    } else if (state.clockSmoothTime - projected > 0.08) {
      state.clockSmoothTime = projected;
    }
    return state.clockSmoothTime;
  }

  function syncLoop() {
    if (els.audio.paused || els.audio.ended) {
      state.syncRafId = null;
      return;
    }
    if (!state.isSeeking) {
      var smoothNow = getSmoothAudioTime();
      updateSeekUI(els.audio.currentTime, els.audio.duration);
      updateLyricsPosition(smoothNow, false);
    }
    state.syncRafId = requestAnimationFrame(syncLoop);
  }

  function setHeaderText(text) {
    if (!els.recipientName) return;
    // Always cancel any pending fade first to prevent race conditions on rapid Play/Pause
    clearTimeout(state.headerFadeTimer);
    state.headerFadeTimer = null;
    if (els.recipientName.textContent === text) {
      els.recipientName.classList.remove('is-fading');
      return;
    }
    els.recipientName.classList.add('is-fading');
    state.headerFadeTimer = setTimeout(function () {
      state.headerFadeTimer = null;
      els.recipientName.textContent = text;
      els.recipientName.classList.remove('is-fading');
    }, 240);
  }

  function pickNextHeaderPhrase() {
    var list = state.headerPhrases;
    if (!list || list.length === 0) return state.defaultHeader;
    if (list.length === 1) return list[0];

    if (state.headerOrder === 'random') {
      if (state.headerQueue.length === 0) {
        state.headerQueue = list.slice();
        // Fisher-Yates shuffle
        for (var i = state.headerQueue.length - 1; i > 0; i--) {
          var j = Math.floor(Math.random() * (i + 1));
          var tmp = state.headerQueue[i];
          state.headerQueue[i] = state.headerQueue[j];
          state.headerQueue[j] = tmp;
        }
        // Avoid repeating the same phrase back-to-back across deck reshuffles
        if (state.headerQueue[0] === state.headerLastText && state.headerQueue.length > 1) {
          var swap = state.headerQueue[0];
          state.headerQueue[0] = state.headerQueue[1];
          state.headerQueue[1] = swap;
        }
      }
      var picked = state.headerQueue.shift();
      state.headerLastText = picked;
      return picked;
    }

    state.headerIdx = (state.headerIdx + 1) % list.length;
    state.headerLastText = list[state.headerIdx];
    return list[state.headerIdx];
  }

  function startHeaderCycle() {
    // Do not reset an already-running cycle when 'playing' re-fires after seek/buffering
    if (state.headerTimer !== null) return;
    if (!state.headerPhrases || state.headerPhrases.length === 0) return;

    els.recipientName.classList.add('is-tappable');

    var firstDelay = Math.min(2500, state.headerIntervalMs);
    state.headerTimer = setTimeout(function () {
      if (els.audio.paused || els.audio.ended) {
        state.headerTimer = null;
        return;
      }
      setHeaderText(pickNextHeaderPhrase());

      if (state.headerPhrases.length > 1) {
        state.headerTimer = setInterval(function () {
          if (els.audio.paused || els.audio.ended || document.hidden) return;
          setHeaderText(pickNextHeaderPhrase());
        }, state.headerIntervalMs);
      } else {
        state.headerTimer = 'single';
      }
    }, firstDelay);
  }

  function advanceHeaderOnTap() {
    if (els.audio.paused || els.audio.ended) return;
    if (!state.headerPhrases || state.headerPhrases.length === 0) return;
    // Ignore rapid spam taps while a fade transition is already in progress
    if (state.headerFadeTimer !== null) return;

    if (typeof state.headerTimer === 'number') {
      clearTimeout(state.headerTimer);
      clearInterval(state.headerTimer);
    }

    setHeaderText(pickNextHeaderPhrase());

    if (state.headerPhrases.length > 1) {
      state.headerTimer = setInterval(function () {
        if (els.audio.paused || els.audio.ended || document.hidden) return;
        setHeaderText(pickNextHeaderPhrase());
      }, state.headerIntervalMs);
    } else {
      state.headerTimer = 'single';
    }
  }

  function stopHeaderCycle() {
    if (typeof state.headerTimer === 'number') {
      clearTimeout(state.headerTimer);
      clearInterval(state.headerTimer);
    }
    state.headerTimer = null;
    els.recipientName.classList.remove('is-tappable');
    setHeaderText(state.defaultHeader);
  }

  function startSyncLoop() {
    if (state.syncRafId !== null) return;
    state.syncRafId = requestAnimationFrame(syncLoop);
  }

  function stopSyncLoop() {
    if (state.syncRafId !== null) {
      cancelAnimationFrame(state.syncRafId);
      state.syncRafId = null;
    }
  }

  function requestWakeLock() {
    if (!('wakeLock' in navigator) || document.hidden) return;
    if (state.wakeLock) return;
    navigator.wakeLock
      .request('screen')
      .then(function (lock) {
        state.wakeLock = lock;
        lock.addEventListener('release', function () {
          state.wakeLock = null;
        });
      })
      .catch(function () {
        // Ignore if battery saver or OS blocks Wake Lock
      });
  }

  function releaseWakeLock() {
    if (!state.wakeLock) return;
    try {
      state.wakeLock.release();
    } catch (_) {
      // Ignore
    }
    state.wakeLock = null;
  }

  function setupMediaSession(track) {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || 'Песня для тебя',
        artist: track.artist || '',
        album: ''
      });
      navigator.mediaSession.setActionHandler('play', function () {
        startPlayback();
      });
      navigator.mediaSession.setActionHandler('pause', function () {
        pausePlayback();
      });
      navigator.mediaSession.setActionHandler('seekbackward', function () {
        seekBy(-10);
      });
      navigator.mediaSession.setActionHandler('seekforward', function () {
        seekBy(10);
      });
    } catch (_) {
      // Some browsers partially implement MediaSession
    }
  }

  function cancelReturnToIntro() {
    if (state.returnIntroTimer !== null) {
      clearTimeout(state.returnIntroTimer);
      state.returnIntroTimer = null;
    }
    els.playerControls.classList.remove('is-leaving');
  }

  function resetAllWordFills() {
    for (var i = 0; i < state.lyricWords.length; i++) {
      var words = state.lyricWords[i];
      for (var j = 0; j < words.length; j++) {
        if (words[j].lastWp !== '0%') {
          words[j].lastWp = '0%';
          words[j].el.style.setProperty('--wp', '0%');
        }
      }
    }
  }

  function returnToIntroView() {
    if (!state.started || state.returnIntroTimer !== null) return;
    els.playerControls.classList.remove('is-revealing');
    els.playerControls.classList.add('is-leaving');

    state.returnIntroTimer = setTimeout(function () {
      state.returnIntroTimer = null;
      els.playerControls.classList.remove('is-leaving');
      els.playerControls.classList.add('hidden');
      els.lyricsStage.classList.add('hidden');

      state.started = false;
      state.activeIndex = -1;
      state.previewNextIdx = -1;
      state.browseIdx = -1;
      resetAllWordFills();

      try {
        els.audio.currentTime = 0;
      } catch (_) {
        // Ignore if audio is not seekable
      }
      resetSmoothClock(0);
      updateSeekUI(0, els.audio.duration);

      // Replay the exact same intro choreography as page load (greeting sweep -> Play button bloom)
      els.introStage.classList.remove('hidden');
      els.btnHeroPlay.classList.add('is-reset');
      void els.btnHeroPlay.offsetWidth;
      renderGreetingWords((state.track && state.track.greeting) || '', 0.15);
      els.btnHeroPlay.classList.remove('is-reset');
    }, 380);
  }

  function enterPlayingView() {
    cancelReturnToIntro();
    if (state.started) return;
    state.started = true;
    state.introRevealDone = true;
    clearTimeout(state.introRevealTimer);
    state.introRevealTimer = null;
    els.introStage.classList.add('hidden');
    els.lyricsStage.classList.remove('hidden');
    els.playerControls.classList.remove('hidden');
    // Measure resting position BEFORE slide-in transform starts so the equalizer anchor stays exact
    visualizer.updateAnchor();
    els.playerControls.classList.add('is-revealing');
    els.playerControls.addEventListener('animationend', function onRevealEnd() {
      els.playerControls.classList.remove('is-revealing');
      visualizer.updateAnchor();
    }, { once: true });
    if (state.isTimedLyrics && state.lyrics.length > 0) {
      applyVisibleWindow(-1, els.audio.currentTime || 0);
      var firstText = findNeighborTextIndex(-1, 1);
      scrollToLyric(firstText >= 0 ? firstText : 0, true);
    }
  }

  function startPlayback() {
    showStatus('');
    // Synchronous Web Audio connect/resume inside click gesture for iOS Safari
    visualizer.connectAudio(els.audio);
    enterPlayingView();
    exitPausedBrowse(els.audio.currentTime);
    setPlayIcon('buffer');

    var playPromise = els.audio.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise
        .then(function () {
          setPlayIcon('pause');
          visualizer.start();
          startSyncLoop();
          requestWakeLock();
        })
        .catch(function () {
          setPlayIcon('play');
          visualizer.pause();
          showStatus('Не удалось запустить звук. Нажми Play ещё раз.');
        });
    } else {
      setPlayIcon('pause');
      visualizer.start();
      startSyncLoop();
      requestWakeLock();
    }
  }

  function pausePlayback() {
    els.audio.pause();
    setPlayIcon('play');
    visualizer.pause();
    stopSyncLoop();
    releaseWakeLock();
  }

  function seekBy(delta) {
    var dur = els.audio.duration;
    if (!isFinite(dur) || dur <= 0) return;
    var next = Math.min(dur, Math.max(0, els.audio.currentTime + delta));
    els.audio.currentTime = next;
    exitPausedBrowse(next);
    updateSeekUI(next, dur);
    updateLyricsPosition(next, true);
  }

  function getTrackKey() {
    var params = new URLSearchParams(window.location.search);
    var raw = params.get('p') || params.get('k') || params.get('id') || '';
    // Allow only safe slug characters to prevent path traversal
    var clean = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '');
    return clean;
  }

  function loadTrack() {
    var key = getTrackKey();
    if (!key) {
      showEmpty(
        'Отсканируй свой QR-код',
        'У каждого конверта своя персональная ссылка с песней.',
        false
      );
      return;
    }

    showScreen('loading');

    // cache: 'no-store' guarantees song replacements are picked up immediately
    fetch('tracks/' + encodeURIComponent(key) + '.json', { cache: 'no-store' })
      .then(function (res) {
        if (res.status === 404) {
          throw { type: 'not_found' };
        }
        if (!res.ok) {
          throw { type: 'network' };
        }
        return res.json();
      })
      .then(function (track) {
        if (!track || !track.audio) {
          throw { type: 'not_found' };
        }
        initTrack(track);
      })
      .catch(function (err) {
        if (err && err.type === 'not_found') {
          showEmpty(
            'Трек не найден',
            'Похоже, ссылка неполная. Попробуй отсканировать QR-код ещё раз.',
            false
          );
        } else {
          showEmpty(
            'Нет связи',
            'Не удалось загрузить песню. Проверь интернет и нажми «Повторить».',
            true
          );
        }
      });
  }

  function renderGreetingWords(text, startDelay) {
    els.greetingText.innerHTML = '';
    els.introStage.classList.remove('is-revealed');
    clearTimeout(state.introRevealTimer);
    state.introRevealTimer = null;
    state.introRevealDone = false;
    state.introBoosted = false;
    state.introStartTime = performance.now();
    var reducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    var baseDelay = typeof startDelay === 'number' ? startDelay : 0.65;
    var clean = String(text || '').trim();
    if (!clean) {
      var emptyDelaySec = typeof startDelay === 'number' ? startDelay : 0.68;
      state.introBtnDelayMs = Math.round(emptyDelaySec * 1000);
      els.btnHeroPlay.style.setProperty('--btn-delay', emptyDelaySec.toFixed(2) + 's');
      if (reducedMotion) {
        state.introRevealDone = true;
        els.introStage.classList.add('is-revealed');
      } else {
        state.introRevealTimer = setTimeout(function () {
          state.introRevealDone = true;
          state.introRevealTimer = null;
          els.introStage.classList.add('is-revealed');
        }, state.introBtnDelayMs);
      }
      return;
    }
    var words = clean.split(/\s+/).filter(Boolean);
    var totalChars = 0;
    for (var c = 0; c < words.length; c++) {
      totalChars += Math.max(1, words[c].length) + 1;
    }
    var totalDur = Math.min(3.2, Math.max(0.85, totalChars * 0.026));
    var acc = 0;
    var frag = document.createDocumentFragment();
    for (var i = 0; i < words.length; i++) {
      var wLen = Math.max(1, words[i].length);
      var wStart = acc / totalChars;
      var wEnd = (acc + wLen) / totalChars;
      acc += wLen + 1;

      var delay = baseDelay + wStart * totalDur;
      var dur = Math.max(0.04, (wEnd - wStart) * totalDur);

      var sp = document.createElement('span');
      sp.className = 'greet-word';
      sp.textContent = words[i];
      sp.style.setProperty('--wc1', sampleThemeColor(state.themeColors, wStart));
      sp.style.setProperty('--wc2', sampleThemeColor(state.themeColors, wEnd));
      sp.style.setProperty('--wd', delay.toFixed(3) + 's');
      sp.style.setProperty('--wdur', dur.toFixed(3) + 's');
      frag.appendChild(sp);
      if (i < words.length - 1) {
        frag.appendChild(document.createTextNode(' '));
      }
    }
    els.greetingText.appendChild(frag);
    var btnDelay = baseDelay + totalDur + 0.08;
    state.introBtnDelayMs = Math.round(btnDelay * 1000);
    els.btnHeroPlay.style.setProperty('--btn-delay', btnDelay.toFixed(2) + 's');
    if (reducedMotion) {
      state.introRevealDone = true;
      els.introStage.classList.add('is-revealed');
    } else {
      state.introRevealTimer = setTimeout(function () {
        state.introRevealDone = true;
        state.introRevealTimer = null;
        els.introStage.classList.add('is-revealed');
      }, state.introBtnDelayMs);
    }
  }

  function skipIntroReveal() {
    if (state.started || state.introRevealDone || state.introBoosted) return;
    state.introBoosted = true;
    clearTimeout(state.introRevealTimer);
    state.introRevealTimer = null;

    var SPEEDUP = 4.5;
    var words = els.greetingText.querySelectorAll('.greet-word');
    var boosted = false;
    if (words.length > 0 && typeof words[0].getAnimations === 'function') {
      for (var i = 0; i < words.length; i++) {
        var anims = words[i].getAnimations();
        for (var j = 0; j < anims.length; j++) {
          anims[j].playbackRate = SPEEDUP;
          boosted = true;
        }
      }
    }

    if (!boosted) {
      // Fallback for browsers without Web Animations API
      state.introRevealDone = true;
      els.introStage.classList.add('is-revealed');
      els.btnHeroPlay.classList.add('is-reset');
      void els.btnHeroPlay.offsetWidth;
      els.btnHeroPlay.style.setProperty('--btn-delay', '0.05s');
      els.btnHeroPlay.classList.remove('is-reset');
      return;
    }

    var elapsed = performance.now() - state.introStartTime;
    var remMs = Math.max(50, Math.round((state.introBtnDelayMs - elapsed) / SPEEDUP));
    els.btnHeroPlay.classList.add('is-reset');
    void els.btnHeroPlay.offsetWidth;
    els.btnHeroPlay.style.setProperty('--btn-delay', (remMs / 1000).toFixed(2) + 's');
    els.btnHeroPlay.classList.remove('is-reset');

    state.introRevealTimer = setTimeout(function () {
      state.introRevealDone = true;
      state.introRevealTimer = null;
      els.introStage.classList.add('is-revealed');
    }, remMs);
  }

  function initTrack(track) {
    state.track = track;
    applyTheme(track.theme);

    var recipient = track.recipient ? 'Песня для ' + track.recipient : 'Песня для тебя';
    state.defaultHeader = recipient;
    state.headerPhrases = Array.isArray(track.headerPhrases)
      ? track.headerPhrases.map(function (s) { return String(s || '').trim(); }).filter(Boolean)
      : [];
    var intervalSec = (typeof track.headerInterval === 'number' && isFinite(track.headerInterval))
      ? Math.max(2, Math.min(60, track.headerInterval))
      : 7;
    state.headerIntervalMs = Math.round(intervalSec * 1000);
    state.headerOrder = track.headerOrder === 'random' ? 'random' : 'sequential';
    state.headerQueue = [];
    state.headerIdx = -1;
    state.headerLastText = '';
    els.recipientName.textContent = recipient;
    renderGreetingWords(track.greeting || '');
    document.title = recipient;

    var parsedLyrics = normalizeLyrics(track);
    state.isTimedLyrics = parsedLyrics.timed;
    state.lyrics = parsedLyrics.items;
    renderLyrics();

    // Version query busts browser audio cache when you swap MP3 for the same QR
    var audioUrl = track.audio;
    if (track.version) {
      var sep = audioUrl.indexOf('?') === -1 ? '?' : '&';
      audioUrl = audioUrl + sep + 'v=' + encodeURIComponent(String(track.version));
    }
    els.audio.src = audioUrl;
    els.audio.load();

    // Configure compact download button with clean filename
    if (els.btnDownload) {
      if (track.allowDownload === false) {
        els.btnDownload.classList.add('hidden');
      } else {
        var extMatch = String(track.audio).split('?')[0].match(/\.[a-zA-Z0-9]+$/);
        var ext = extMatch ? extMatch[0].toLowerCase() : '.mp3';
        var rawName = [track.artist, track.title].filter(Boolean).join(' - ') || 'song';
        var safeName = rawName.replace(/[\\/:*?"<>|]+/g, '').trim() || 'song';
        els.btnDownload.href = audioUrl;
        els.btnDownload.setAttribute('download', safeName + ext);
        els.btnDownload.classList.remove('hidden');
      }
    }

    setupMediaSession(track);
    showScreen('player');
  }

  // Controls events
  els.btnHeroPlay.addEventListener('click', function () {
    if (!state.introRevealDone) return;
    startPlayback();
  });

  els.btnToggle.addEventListener('click', function () {
    if (els.audio.paused || els.audio.ended) {
      startPlayback();
    } else {
      pausePlayback();
    }
  });

  if (els.btnRepeat) {
    els.btnRepeat.addEventListener('click', function () {
      els.audio.loop = !els.audio.loop;
      els.btnRepeat.classList.toggle('is-active', els.audio.loop);
      els.btnRepeat.setAttribute('aria-pressed', els.audio.loop ? 'true' : 'false');
    });
  }

  els.btnBack.addEventListener('click', function () {
    seekBy(-10);
  });

  els.btnForward.addEventListener('click', function () {
    seekBy(10);
  });

  els.btnRetry.addEventListener('click', function () {
    loadTrack();
  });

  els.recipientName.addEventListener('click', advanceHeaderOnTap);

  els.introStage.addEventListener('click', function (e) {
    if (e.target && e.target.closest && e.target.closest('#btn-hero-play')) return;
    skipIntroReveal();
  });

  // Seek slider (live-scrolls lyrics smoothly while dragging without hiding lines on fast scrubs)
  els.seekSlider.addEventListener('input', function () {
    state.isSeeking = true;
    els.lyricsList.classList.add('is-seeking');
    var val = parseFloat(els.seekSlider.value) || 0;
    var dur = els.audio.duration || 0;
    els.timeCurrent.textContent = formatTime(val);
    if (dur > 0) {
      els.seekFill.style.width = Math.min(100, (val / dur) * 100) + '%';
    }
    exitPausedBrowse(val);
    updateLyricsPosition(val, false);
  });

  function finishSeek() {
    if (!state.isSeeking) return;
    var val = parseFloat(els.seekSlider.value) || 0;
    els.audio.currentTime = val;
    state.isSeeking = false;
    els.lyricsList.classList.remove('is-seeking');
    exitPausedBrowse(val);
    updateLyricsPosition(val, true);
  }

  els.seekSlider.addEventListener('change', finishSeek);
  els.seekSlider.addEventListener('pointerup', finishSeek);
  els.seekSlider.addEventListener('touchend', finishSeek);

  // Paused-only 3-line lyrics browsing (wheel + touch swipe), never moves track time
  var wheelAccum = 0;
  var wheelResetTimer = null;
  els.lyricsScroll.addEventListener('wheel', function (e) {
    if (!els.audio.paused || !state.started || !state.isTimedLyrics) return;
    e.preventDefault();
    wheelAccum += e.deltaY;
    clearTimeout(wheelResetTimer);
    wheelResetTimer = setTimeout(function () { wheelAccum = 0; }, 180);
    if (wheelAccum >= 45) {
      wheelAccum = 0;
      stepPausedBrowse(1);
    } else if (wheelAccum <= -45) {
      wheelAccum = 0;
      stepPausedBrowse(-1);
    }
  }, { passive: false });

  var touchLastY = null;
  els.lyricsScroll.addEventListener('touchstart', function (e) {
    if (!els.audio.paused || !state.started || !state.isTimedLyrics) {
      touchLastY = null;
      return;
    }
    if (e.touches && e.touches.length === 1) {
      touchLastY = e.touches[0].clientY;
    }
  }, { passive: true });

  els.lyricsScroll.addEventListener('touchmove', function (e) {
    if (touchLastY === null || !els.audio.paused || !state.started || !state.isTimedLyrics) return;
    if (!e.touches || e.touches.length !== 1) return;
    e.preventDefault();
    var currY = e.touches[0].clientY;
    var diff = touchLastY - currY; // swipe up -> next line (+1)
    if (diff >= 34) {
      touchLastY = currY;
      stepPausedBrowse(1);
    } else if (diff <= -34) {
      touchLastY = currY;
      stepPausedBrowse(-1);
    }
  }, { passive: false });

  els.lyricsScroll.addEventListener('touchend', function () {
    touchLastY = null;
  }, { passive: true });

  // Audio lifecycle events
  els.audio.addEventListener('loadedmetadata', function () {
    updateSeekUI(els.audio.currentTime, els.audio.duration);
  });

  els.audio.addEventListener('waiting', function () {
    if (!els.audio.paused) {
      setPlayIcon('buffer');
    }
  });

  els.audio.addEventListener('playing', function () {
    showStatus('');
    setPlayIcon('pause');
    resetSmoothClock(els.audio.currentTime);
    visualizer.start();
    startSyncLoop();
    startHeaderCycle();
  });

  els.audio.addEventListener('seeked', function () {
    resetSmoothClock(els.audio.currentTime);
  });

  els.audio.addEventListener('pause', function () {
    if (!els.audio.ended) {
      setPlayIcon('play');
      visualizer.pause();
      stopSyncLoop();
      stopHeaderCycle();
      releaseWakeLock();
    }
  });

  els.audio.addEventListener('ended', function () {
    setPlayIcon('play');
    visualizer.pause();
    stopSyncLoop();
    stopHeaderCycle();
    releaseWakeLock();
    if (!els.audio.loop) {
      returnToIntroView();
    }
  });

  els.audio.addEventListener('error', function () {
    setPlayIcon('play');
    visualizer.pause();
    stopSyncLoop();
    showStatus('Ошибка загрузки аудио. Проверь интернет и нажми Play снова.');
  });

  // Save battery when tab goes background; restore wakeLock when returning
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      stopSyncLoop();
      visualizer.stopImmediate();
      releaseWakeLock();
    } else if (!els.audio.paused && !els.audio.ended) {
      visualizer.start();
      startSyncLoop();
      requestWakeLock();
    }
  });

  loadTrack();
})();
