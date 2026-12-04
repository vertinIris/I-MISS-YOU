/* ========================================
   飞行雪绒 · 音乐空间（Web Audio 原创合成）
   首页「今夜在听」与作品页共用。不自动播放。

   DSP（每颗音符汇入同一条总线）：
     oscillator(s) → [filter] → noteGain → masterGain → analyser → destination
     drone 另加一条：预生成 noiseBuffer → noiseGain → noteGain
   masterGain 是听众音量（默认 0.15，记在 fxre_music_prefs）。
   切歌 / 暂停 / 拖进度会作废上一代调度（generation + clearTimeout），
   避免旧曲子的 setTimeout 在新曲子里继续发声。
   ======================================== */
(function() {
    'use strict';

    var PREFS_KEY = 'fxre_music_prefs';
    var rAF = window.requestAnimationFrame || window.webkitRequestAnimationFrame || function(cb) { return setTimeout(cb, 16); };
    var cAF = window.cancelAnimationFrame || window.webkitCancelAnimationFrame || clearTimeout;

    var TRACKS = [
        { name: '星炬学院的深夜', meta: '钢琴 + 合成器 · 温柔而孤独', duration: 200, notes: [60, 64, 67, 72, 67, 64], type: 'piano' },
        { name: '信号中的回响', meta: '电子 · 模拟信号漂流感', duration: 255, notes: [55, 59, 62, 55, 67, 59], type: 'electronic' },
        { name: '渐湖的冰面', meta: '环境音 · 冰层下鱼游过的震动', duration: 330, notes: [72, 76, 79, 84, 79, 76], type: 'crystal' },
        { name: '双形态协奏曲', meta: '少女与机兵的协奏 · 两种感知重叠的瞬间', duration: 225, notes: [57, 60, 64, 57, 65, 60], type: 'dual' },
        { name: '调频9072', meta: '深夜广播 · 凌晨一点信号最清晰', duration: 480, notes: [48, 52, 55, 48, 60, 52], type: 'drone' }
    ];

    function midiToFreq(midi) { return 440 * Math.pow(2, (midi - 69) / 12); }

    function safeGetItem(key) {
        try { return window.localStorage.getItem(key); } catch (_) { return null; }
    }
    function safeSetItem(key, value) {
        try { window.localStorage.setItem(key, value); return true; } catch (_) { return false; }
    }

    function mount(root) {
        root = root || document;
        if (root.__fxreMusicMounted) return;
        var playBtn = root.querySelector('#play-btn');
        if (!playBtn) return;
        root.__fxreMusicMounted = true;

        var prevBtn = root.querySelector('#prev-track');
        var nextBtn = root.querySelector('#next-track');
        var trackItems = root.querySelectorAll('#playlist .track-item');
        var trackName = root.querySelector('#track-name');
        var trackMeta = root.querySelector('#track-meta');
        var totalTime = root.querySelector('#total-time');
        var disc = root.querySelector('#music-disc');
        var live = root.querySelector('#music-live');
        var volumeInput = root.querySelector('#music-volume');
        var progressBar = root.querySelector('#progress-bar');
        var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        var player = {
            audioCtx: null,
            masterGain: null,
            analyser: null,
            noiseBuffer: null,
            activeNodes: [],
            timers: [],
            progressTimer: null,
            generation: 0,
            vizCanvas: root.querySelector('#viz-canvas'),
            vizCtx: null,
            vizRAF: null,
            currentTrack: 0,
            isPlaying: false,
            advancing: false,
            playStartTime: 0,
            elapsed: 0,
            volume: 0.15,
            tracks: TRACKS
        };

        function readPrefs() {
            try {
                var raw = safeGetItem(PREFS_KEY);
                if (!raw) return {};
                var data = JSON.parse(raw);
                return (data && typeof data === 'object') ? data : {};
            } catch (_) { return {}; }
        }
        function writePrefs(partial) {
            var prev = readPrefs();
            var next = {
                track: partial.track != null ? partial.track : (typeof prev.track === 'number' ? prev.track : player.currentTrack),
                volume: partial.volume != null ? partial.volume : (typeof prev.volume === 'number' ? prev.volume : player.volume)
            };
            safeSetItem(PREFS_KEY, JSON.stringify(next));
        }
        var prefs = readPrefs();
        if (typeof prefs.volume === 'number' && isFinite(prefs.volume)) {
            player.volume = Math.max(0, Math.min(1, prefs.volume));
        }
        if (typeof prefs.track === 'number' && prefs.track >= 0 && prefs.track < player.tracks.length) {
            player.currentTrack = prefs.track;
        }

        function formatTime(sec) {
            var m = Math.floor(sec / 60);
            var s = Math.floor(sec % 60);
            return m + ':' + (s < 10 ? '0' + s : s);
        }

        function updateTrackInfo() {
            var track = player.tracks[player.currentTrack];
            if (trackName) trackName.textContent = track.name;
            if (trackMeta) trackMeta.textContent = '飞行雪绒 · ' + track.meta;
            if (totalTime) totalTime.textContent = formatTime(track.duration);
            for (var i = 0; i < trackItems.length; i++) {
                var on = parseInt(trackItems[i].getAttribute('data-track'), 10) === player.currentTrack;
                trackItems[i].classList.toggle('active', on);
                trackItems[i].setAttribute('aria-current', on ? 'true' : 'false');
            }
            writePrefs({ track: player.currentTrack });
        }

        function paintProgress(elapsed, duration) {
            var ratio = duration ? Math.max(0, Math.min(1, elapsed / duration)) : 0;
            var progressFill = root.querySelector('#progress-fill');
            var currentTime = root.querySelector('#current-time');
            if (progressFill) progressFill.style.width = (ratio * 100) + '%';
            if (currentTime) currentTime.textContent = formatTime(elapsed);
            if (progressBar) {
                progressBar.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
                progressBar.setAttribute('aria-valuetext', formatTime(elapsed) + ' / ' + formatTime(duration || 0));
            }
        }

        function setPlayChrome(state) {
            var playing = state === 'playing';
            var playIcon = playBtn.querySelector('.play-icon');
            var pauseIcon = playBtn.querySelector('.pause-icon');
            if (playIcon) playIcon.style.display = playing ? 'none' : '';
            if (pauseIcon) pauseIcon.style.display = playing ? '' : 'none';
            playBtn.setAttribute('aria-pressed', playing ? 'true' : 'false');
            playBtn.setAttribute('aria-label', playing ? '暂停' : '播放');
            if (disc) disc.classList.toggle('playing', playing);
            var tapeDeck = root.querySelector('.tape-deck');
            if (tapeDeck) tapeDeck.classList.toggle('playing', playing);
            var track = player.tracks[player.currentTrack];
            if (live) {
                var lead = playing ? '正在播出' : (state === 'paused' ? '已暂停' : '未播出');
                if (playing && player.volume <= 0.001) lead += ' · 音量是 0';
                live.textContent = lead + ' · ' + track.name;
            }
        }

        function ensureContext() {
            if (player.audioCtx) return true;
            var Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return false;
            try {
                player.audioCtx = new Ctx();
                player.masterGain = player.audioCtx.createGain();
                player.masterGain.gain.value = player.volume;
                player.analyser = player.audioCtx.createAnalyser();
                player.analyser.fftSize = 128;
                player.masterGain.connect(player.analyser);
                player.analyser.connect(player.audioCtx.destination);
                var seconds = 2;
                var bufferSize = player.audioCtx.sampleRate * seconds;
                player.noiseBuffer = player.audioCtx.createBuffer(1, bufferSize, player.audioCtx.sampleRate);
                var data = player.noiseBuffer.getChannelData(0);
                for (var i = 0; i < bufferSize; i++) data[i] = (Math.random() * 2 - 1) * 0.5;
                return true;
            } catch (e) {
                if (window.console) console.warn('Web Audio API not available:', e);
                return false;
            }
        }

        function applyVolume(v) {
            player.volume = Math.max(0, Math.min(1, v));
            if (player.masterGain && player.audioCtx) {
                var gain = player.masterGain.gain;
                var now = player.audioCtx.currentTime;
                gain.cancelScheduledValues(now);
                gain.setValueAtTime(gain.value, now);
                gain.linearRampToValueAtTime(player.volume, now + 0.08);
            }
            writePrefs({ volume: player.volume });
            if (player.isPlaying) setPlayChrome('playing');
        }

        /* 作废当前一代：清掉未触发的音符定时器，并在 50ms 内关掉已经响着的节点。 */
        function haltSound() {
            player.generation += 1;
            if (player.progressTimer) {
                clearTimeout(player.progressTimer);
                player.progressTimer = null;
            }
            var timers = player.timers;
            player.timers = [];
            for (var i = 0; i < timers.length; i++) clearTimeout(timers[i]);

            var ctx = player.audioCtx;
            var now = ctx ? ctx.currentTime : 0;
            var nodes = player.activeNodes;
            player.activeNodes = [];
            for (var j = 0; j < nodes.length; j++) {
                var node = nodes[j];
                try {
                    if (node.gain && typeof node.gain.setValueAtTime === 'function') {
                        node.gain.cancelScheduledValues(now);
                        node.gain.setValueAtTime(Math.max(node.gain.value, 0.0001), now);
                        node.gain.linearRampToValueAtTime(0.0001, now + 0.04);
                    }
                    if (typeof node.stop === 'function') node.stop(now + 0.05);
                } catch (_) {}
            }
            player.isPlaying = false;
            stopVisualizer();
        }

        function rememberNode(node) {
            player.activeNodes.push(node);
        }

        function playPianoNote(freq, time, duration) {
            var ctx = player.audioCtx;
            var osc = ctx.createOscillator();
            var gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.value = freq;
            gain.gain.setValueAtTime(0.0001, time);
            gain.gain.linearRampToValueAtTime(0.3, time + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, time + duration);
            osc.connect(gain);
            gain.connect(player.masterGain);
            osc.start(time);
            osc.stop(time + duration);
            rememberNode(osc);
            rememberNode(gain);
        }

        function playElectronicNote(freq, time, duration) {
            var ctx = player.audioCtx;
            var osc = ctx.createOscillator();
            var gain = ctx.createGain();
            var filter = ctx.createBiquadFilter();
            osc.type = 'sawtooth';
            osc.frequency.value = freq;
            filter.type = 'lowpass';
            filter.frequency.setValueAtTime(800, time);
            filter.frequency.linearRampToValueAtTime(200, time + duration);
            gain.gain.setValueAtTime(0.0001, time);
            gain.gain.linearRampToValueAtTime(0.15, time + 0.05);
            gain.gain.exponentialRampToValueAtTime(0.001, time + duration);
            osc.connect(filter);
            filter.connect(gain);
            gain.connect(player.masterGain);
            osc.start(time);
            osc.stop(time + duration);
            rememberNode(osc);
            rememberNode(gain);
            rememberNode(filter);
        }

        function playCrystalNote(freq, time, duration) {
            var ctx = player.audioCtx;
            var osc1 = ctx.createOscillator();
            var osc2 = ctx.createOscillator();
            var gain = ctx.createGain();
            osc1.type = 'sine';
            osc1.frequency.value = freq;
            osc2.type = 'sine';
            osc2.frequency.value = freq * 2.01;
            gain.gain.setValueAtTime(0.0001, time);
            gain.gain.linearRampToValueAtTime(0.12, time + 0.1);
            gain.gain.exponentialRampToValueAtTime(0.001, time + duration);
            osc1.connect(gain);
            osc2.connect(gain);
            gain.connect(player.masterGain);
            osc1.start(time);
            osc2.start(time);
            osc1.stop(time + duration);
            osc2.stop(time + duration);
            rememberNode(osc1);
            rememberNode(osc2);
            rememberNode(gain);
        }

        function playMetallicNote(freq, time, duration) {
            var ctx = player.audioCtx;
            var osc = ctx.createOscillator();
            var gain = ctx.createGain();
            var filter = ctx.createBiquadFilter();
            osc.type = 'square';
            osc.frequency.value = freq;
            filter.type = 'bandpass';
            filter.frequency.value = freq * 3;
            filter.Q.value = 5;
            gain.gain.setValueAtTime(0.0001, time);
            gain.gain.linearRampToValueAtTime(0.08, time + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, time + duration);
            osc.connect(filter);
            filter.connect(gain);
            gain.connect(player.masterGain);
            osc.start(time);
            osc.stop(time + duration);
            rememberNode(osc);
            rememberNode(gain);
            rememberNode(filter);
        }

        function playDroneNote(freq, time, duration) {
            var ctx = player.audioCtx;
            var osc = ctx.createOscillator();
            var noise = ctx.createBufferSource();
            var noiseGain = ctx.createGain();
            var gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.value = freq;
            noise.buffer = player.noiseBuffer;
            noise.loop = true;
            noiseGain.gain.value = 0.04;
            gain.gain.setValueAtTime(0.0001, time);
            gain.gain.linearRampToValueAtTime(0.1, time + 0.5);
            gain.gain.exponentialRampToValueAtTime(0.001, time + duration);
            osc.connect(gain);
            noise.connect(noiseGain);
            noiseGain.connect(gain);
            gain.connect(player.masterGain);
            osc.start(time);
            noise.start(time);
            osc.stop(time + duration);
            noise.stop(time + duration);
            rememberNode(osc);
            rememberNode(noise);
            rememberNode(gain);
            rememberNode(noiseGain);
        }

        function noteIntervalFor(track) {
            if (track.type === 'drone') return 4;
            if (track.type === 'crystal') return 1.5;
            return 1.2;
        }

        function scheduleNotes(track) {
            if (!player.audioCtx || !player.isPlaying) return;
            var gen = player.generation;
            var ctx = player.audioCtx;
            var noteInterval = noteIntervalFor(track);
            var noteIdx = Math.floor(player.elapsed / noteInterval);

            function playNextNote() {
                if (gen !== player.generation || !player.isPlaying) return;
                var elapsed = ctx.currentTime - player.playStartTime;
                if (elapsed >= track.duration) {
                    nextTrack();
                    return;
                }
                var midi = track.notes[noteIdx % track.notes.length];
                var freq = midiToFreq(midi);
                var time = ctx.currentTime;
                if (track.type === 'piano') playPianoNote(freq, time, 2.5);
                else if (track.type === 'electronic') playElectronicNote(freq, time, 1.8);
                else if (track.type === 'crystal') playCrystalNote(freq, time, 3);
                else if (track.type === 'dual') {
                    playPianoNote(freq, time, 2);
                    playMetallicNote(freq * 0.5, time, 2.5);
                } else if (track.type === 'drone') playDroneNote(freq, time, 5);
                noteIdx++;
                var timer = setTimeout(playNextNote, noteInterval * 1000);
                player.timers.push(timer);
            }

            var into = player.elapsed % noteInterval;
            var delayMs = (player.elapsed > 0.05 && into > 0.05) ? (noteInterval - into) * 1000 : 0;
            if (delayMs <= 16) playNextNote();
            else player.timers.push(setTimeout(playNextNote, delayMs));
        }

        function startVisualizer() {
            if (reduceMotion) return;
            if (!player.vizCanvas || !player.analyser) return;
            var gen = player.generation;
            var canvas = player.vizCanvas;
            player.vizCtx = canvas.getContext('2d');
            if (!player.vizCtx) return;
            var dpr = window.devicePixelRatio || 1;
            var cssW = canvas.offsetWidth || canvas.parentNode && canvas.parentNode.clientWidth || 0;
            var cssH = canvas.offsetHeight || canvas.parentNode && canvas.parentNode.clientHeight || 0;
            if (!cssW || !cssH) return;
            canvas.width = Math.max(1, Math.floor(cssW * dpr));
            canvas.height = Math.max(1, Math.floor(cssH * dpr));
            player.vizCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
            var bufferLength = player.analyser.frequencyBinCount;
            var dataArray = new Uint8Array(bufferLength);
            function draw() {
                if (gen !== player.generation || !player.isPlaying) return;
                player.vizRAF = rAF(draw);
                player.analyser.getByteFrequencyData(dataArray);
                var w = canvas.offsetWidth || cssW;
                var h = canvas.offsetHeight || cssH;
                player.vizCtx.clearRect(0, 0, w, h);
                var barCount = 32;
                var barWidth = w / barCount;
                for (var i = 0; i < barCount; i++) {
                    var value = dataArray[Math.floor(i * bufferLength / barCount)] || 0;
                    var barHeight = (value / 255) * h * 0.8 + 2;
                    var x = i * barWidth;
                    var grad = player.vizCtx.createLinearGradient(0, h, 0, Math.max(0, h - barHeight));
                    grad.addColorStop(0, 'rgba(244, 114, 155, 0.85)');
                    grad.addColorStop(1, 'rgba(168, 216, 255, 0.45)');
                    player.vizCtx.fillStyle = grad;
                    player.vizCtx.fillRect(x + 1, h - barHeight, Math.max(1, barWidth - 2), barHeight);
                }
            }
            draw();
        }

        function stopVisualizer() {
            if (player.vizRAF) {
                cAF(player.vizRAF);
                player.vizRAF = null;
            }
            if (player.vizCtx && player.vizCanvas) {
                player.vizCtx.clearRect(0, 0, player.vizCanvas.offsetWidth || player.vizCanvas.width, player.vizCanvas.offsetHeight || player.vizCanvas.height);
            }
        }

        function scheduleProgress() {
            var gen = player.generation;
            if (player.progressTimer) clearTimeout(player.progressTimer);
            function tick() {
                if (gen !== player.generation || !player.isPlaying || !player.audioCtx) return;
                var track = player.tracks[player.currentTrack];
                var elapsed = player.audioCtx.currentTime - player.playStartTime;
                if (elapsed >= track.duration) { nextTrack(); return; }
                paintProgress(elapsed, track.duration);
                player.progressTimer = setTimeout(tick, 500);
            }
            tick();
        }

        function playTrack() {
            if (!ensureContext()) {
                if (live) live.textContent = '这台浏览器播不了声音';
                setPlayChrome('idle');
                return;
            }
            var ctx = player.audioCtx;
            if (ctx.state === 'suspended') {
                var pending = ctx.resume();
                if (pending && typeof pending.then === 'function') {
                    pending.then(function() {
                        if (player.isPlaying && ctx.state !== 'running' && live) {
                            live.textContent = '声音没有开起来 · ' + player.tracks[player.currentTrack].name;
                        }
                    }, function() {
                        if (live) live.textContent = '声音没有开起来';
                    });
                }
            }
            haltSound();
            player.isPlaying = true;
            player.playStartTime = ctx.currentTime - player.elapsed;
            scheduleNotes(player.tracks[player.currentTrack]);
            setPlayChrome('playing');
            startVisualizer();
            scheduleProgress();
        }

        function pauseTrack() {
            if (player.audioCtx && player.isPlaying) {
                player.elapsed = Math.max(0, player.audioCtx.currentTime - player.playStartTime);
            }
            haltSound();
            setPlayChrome('paused');
            var track = player.tracks[player.currentTrack];
            paintProgress(player.elapsed, track.duration);
        }

        function skipVisual() {
            var module = root.querySelector('.music-module');
            if (!module || reduceMotion) return;
            module.classList.add('sig-tape-skip');
            setTimeout(function() { module.classList.remove('sig-tape-skip'); }, 300);
        }

        function goTo(index, keepElapsed) {
            if (player.advancing) return;
            player.advancing = true;
            skipVisual();
            var wasPlaying = player.isPlaying;
            if (wasPlaying) pauseTrack();
            else haltSound();
            if (!keepElapsed) player.elapsed = 0;
            var len = player.tracks.length;
            player.currentTrack = ((index % len) + len) % len;
            updateTrackInfo();
            paintProgress(player.elapsed, player.tracks[player.currentTrack].duration);
            playTrack();
            player.advancing = false;
        }

        function nextTrack() { goTo(player.currentTrack + 1, false); }
        function prevTrack() { goTo(player.currentTrack - 1, false); }

        function seekTo(elapsedSec) {
            var track = player.tracks[player.currentTrack];
            player.elapsed = Math.max(0, Math.min(track.duration, elapsedSec));
            if (player.elapsed >= track.duration - 0.05) {
                nextTrack();
                return;
            }
            paintProgress(player.elapsed, track.duration);
            if (player.isPlaying) {
                haltSound();
                player.isPlaying = true;
                if (player.audioCtx) player.playStartTime = player.audioCtx.currentTime - player.elapsed;
                scheduleNotes(track);
                setPlayChrome('playing');
                startVisualizer();
                scheduleProgress();
            }
        }

        playBtn.addEventListener('click', function() {
            if (player.isPlaying) pauseTrack();
            else playTrack();
        });
        if (nextBtn) nextBtn.addEventListener('click', nextTrack);
        if (prevBtn) prevBtn.addEventListener('click', prevTrack);

        for (var i = 0; i < trackItems.length; i++) {
            (function(item) {
                if (!item.hasAttribute('role')) item.setAttribute('role', 'button');
                if (!item.hasAttribute('tabindex')) item.setAttribute('tabindex', '0');
                item.addEventListener('click', function() {
                    var index = parseInt(item.getAttribute('data-track'), 10);
                    if (!isFinite(index)) index = 0;
                    goTo(index, false);
                });
                item.addEventListener('keydown', function(e) {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        item.click();
                    }
                });
            })(trackItems[i]);
        }

        if (progressBar) {
            progressBar.addEventListener('click', function(e) {
                var rect = progressBar.getBoundingClientRect();
                if (!rect.width) return;
                var ratio = (e.clientX - rect.left) / rect.width;
                var track = player.tracks[player.currentTrack];
                seekTo(ratio * track.duration);
            });
            progressBar.addEventListener('keydown', function(e) {
                var track = player.tracks[player.currentTrack];
                var step = (e.key === 'PageUp' || e.key === 'PageDown') ? 15 : 5;
                if (e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'PageUp') {
                    e.preventDefault();
                    seekTo(player.elapsed + step);
                } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown' || e.key === 'PageDown') {
                    e.preventDefault();
                    seekTo(player.elapsed - step);
                } else if (e.key === 'Home') {
                    e.preventDefault();
                    seekTo(0);
                } else if (e.key === 'End') {
                    e.preventDefault();
                    seekTo(track.duration);
                }
            });
        }

        if (volumeInput) {
            volumeInput.value = String(Math.round(player.volume * 100));
            volumeInput.addEventListener('input', function() {
                applyVolume((parseInt(volumeInput.value, 10) || 0) / 100);
            });
        }

        updateTrackInfo();
        setPlayChrome('idle');
        paintProgress(0, player.tracks[player.currentTrack].duration);
    }

    window.FxreMusic = { mount: mount, tracks: TRACKS };

    function maybeSelfBoot() {
        if (!document.documentElement || document.documentElement.getAttribute('data-fxre-music') !== 'self') return;
        mount(document);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', maybeSelfBoot);
    else maybeSelfBoot();
})();
