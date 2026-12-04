/* ========================================
   飞行雪绒 · 音乐空间（Web Audio 原创合成）
   首页「今夜在听」与作品页共用。不自动播放。

   DSP（每颗音符汇入同一条总线）：
     oscillator(s) → [filter] → noteGain → masterGain → analyser → destination
     drone 另加一条：预生成 noiseBuffer → noiseGain → noteGain
   masterGain 是听众音量（默认 0.15，记在 fxre_music_prefs）。
   切歌 / 暂停 / 拖进度会作废上一代调度（generation + clearTimeout），
   避免旧曲子的 setTimeout 在新曲子里继续发声。
   来稿音文件不走合成器，改用 HTMLAudioElement，切过去会先停掉另一路。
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
            tracks: TRACKS,
            guests: [],
            cursor: 0,
            media: null,
            guestResolved: false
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
            partial = partial || {};
            var item = currentItem();
            var kind = partial.kind;
            if (kind == null) {
                if (!player.guestResolved && prev.kind === 'file') kind = 'file';
                else kind = item ? item.kind : (prev.kind || 'synth');
            }
            var fileId = partial.fileId;
            if (fileId == null) {
                if (kind === 'file' && item && item.kind === 'file') fileId = item.id;
                else if (kind === 'file') fileId = prev.fileId || '';
                else fileId = '';
            }
            var track = partial.track;
            if (track == null) {
                if (item && item.kind === 'synth') track = item.officialIndex;
                else if (typeof prev.track === 'number') track = prev.track;
                else track = player.currentTrack;
            }
            safeSetItem(PREFS_KEY, JSON.stringify({
                track: track,
                volume: partial.volume != null ? partial.volume : player.volume,
                kind: kind,
                fileId: fileId || ''
            }));
        }
        var prefs = readPrefs();
        if (typeof prefs.volume === 'number' && isFinite(prefs.volume)) {
            player.volume = Math.max(0, Math.min(1, prefs.volume));
        }
        if (typeof prefs.track === 'number' && prefs.track >= 0 && prefs.track < player.tracks.length) {
            player.currentTrack = prefs.track;
            player.cursor = prefs.track;
        }

        function formatTime(sec) {
            var m = Math.floor(sec / 60);
            var s = Math.floor(sec % 60);
            return m + ':' + (s < 10 ? '0' + s : s);
        }

        function fullQueue() {
            var q = [];
            var i;
            for (i = 0; i < player.tracks.length; i++) {
                var t = player.tracks[i];
                q.push({
                    kind: 'synth',
                    key: 'synth-' + i,
                    officialIndex: i,
                    name: t.name,
                    meta: '飞行雪绒 · ' + t.meta,
                    author: '飞行雪绒',
                    duration: t.duration,
                    synth: t
                });
            }
            for (i = 0; i < player.guests.length; i++) {
                var row = player.guests[i];
                if (!row || !row.url) continue;
                q.push({
                    kind: 'file',
                    key: 'file-' + row.id,
                    id: String(row.id),
                    name: row.title || '未命名来稿',
                    meta: (row.author || '听众') + (row.extLabel ? ' · ' + row.extLabel : ''),
                    author: row.author || '听众',
                    duration: row.duration || 0,
                    url: row.url,
                    mime: row.mime || '',
                    path: row.path || ''
                });
            }
            return q;
        }

        function currentItem() {
            var q = fullQueue();
            if (!q.length) return null;
            if (player.cursor < 0 || player.cursor >= q.length) player.cursor = 0;
            var item = q[player.cursor];
            if (item.kind === 'synth') player.currentTrack = item.officialIndex;
            return item;
        }

        function itemKey(node) {
            if (!node) return '';
            if (node.getAttribute('data-key')) return node.getAttribute('data-key');
            var track = node.getAttribute('data-track');
            if (track != null && track !== '') return 'synth-' + track;
            return '';
        }

        function updateTrackInfo() {
            var item = currentItem();
            if (!item) return;
            if (trackName) trackName.textContent = item.name;
            if (trackMeta) trackMeta.textContent = item.meta;
            if (totalTime) totalTime.textContent = item.duration ? formatTime(item.duration) : '--:--';
            var nodes = root.querySelectorAll('#playlist .track-item, .music-playlist .track-item');
            for (var i = 0; i < nodes.length; i++) {
                var on = itemKey(nodes[i]) === item.key;
                nodes[i].classList.toggle('active', on);
                nodes[i].setAttribute('aria-current', on ? 'true' : 'false');
            }
            writePrefs({});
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
            var item = currentItem();
            if (live && item) {
                var lead = playing ? '正在播出' : (state === 'paused' ? '已暂停' : '未播出');
                if (playing && player.volume <= 0.001) lead += ' · 音量是 0';
                live.textContent = lead + ' · ' + item.name;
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
            if (player.media) player.media.volume = player.volume;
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
                var item = currentItem();
                if (gen !== player.generation || !player.isPlaying || !item || item.kind !== 'synth' || !player.audioCtx) return;
                var elapsed = player.audioCtx.currentTime - player.playStartTime;
                if (elapsed >= item.duration) { nextTrack(); return; }
                paintProgress(elapsed, item.duration);
                player.progressTimer = setTimeout(tick, 500);
            }
            tick();
        }

        function silenceFile() {
            if (!player.media) return;
            try {
                player.media.pause();
                player.media.removeAttribute('src');
                player.media.load();
            } catch (_) {}
        }

        function ensureMedia() {
            if (player.media) return player.media;
            var audio = document.createElement('audio');
            audio.preload = 'metadata';
            audio.addEventListener('timeupdate', function() {
                var item = currentItem();
                if (!player.isPlaying || !item || item.kind !== 'file') return;
                var dur = (isFinite(audio.duration) && audio.duration > 0) ? audio.duration : (item.duration || 0);
                if (dur && totalTime) totalTime.textContent = formatTime(dur);
                paintProgress(audio.currentTime || 0, dur);
            });
            audio.addEventListener('ended', function() {
                var item = currentItem();
                if (player.isPlaying && item && item.kind === 'file') nextTrack();
            });
            audio.addEventListener('error', function() {
                if (!player.isPlaying) return;
                var item = currentItem();
                if (live) {
                    var ogg = item && item.mime && item.mime.indexOf('ogg') >= 0;
                    live.textContent = ogg ? '这台浏览器播不了 Ogg，请换 mp3 或 m4a' : '这段声音播不出来';
                }
                player.isPlaying = false;
                setPlayChrome('paused');
            });
            player.media = audio;
            return audio;
        }

        function playFile(item) {
            haltSound();
            var probe = document.createElement('audio');
            if (item.mime && item.mime.indexOf('ogg') >= 0 && probe.canPlayType && !probe.canPlayType('audio/ogg')) {
                player.isPlaying = false;
                setPlayChrome('paused');
                if (live) live.textContent = '这台浏览器播不了 Ogg，请换 mp3 或 m4a · ' + item.name;
                return;
            }
            var audio = ensureMedia();
            audio.volume = player.volume;
            if (audio.src !== item.url) audio.src = item.url;
            var startAt = player.elapsed || 0;
            var begin = function() {
                if (startAt > 0.05 && isFinite(audio.duration)) {
                    audio.currentTime = Math.min(startAt, Math.max(0, audio.duration - 0.05));
                }
            };
            if (audio.readyState >= 1) begin();
            else audio.addEventListener('loadedmetadata', begin, { once: true });
            var pending = audio.play();
            player.isPlaying = true;
            setPlayChrome('playing');
            if (pending && typeof pending.then === 'function') {
                pending.then(null, function() {
                    player.isPlaying = false;
                    setPlayChrome('paused');
                    if (live) live.textContent = '这段声音播不出来 · ' + item.name;
                });
            }
        }

        function playSynth() {
            silenceFile();
            var item = currentItem();
            if (!item || item.kind !== 'synth') return;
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
                            live.textContent = '声音没有开起来 · ' + item.name;
                        }
                    }, function() {
                        if (live) live.textContent = '声音没有开起来';
                    });
                }
            }
            haltSound();
            player.isPlaying = true;
            player.playStartTime = ctx.currentTime - player.elapsed;
            scheduleNotes(item.synth);
            setPlayChrome('playing');
            startVisualizer();
            scheduleProgress();
        }

        function playTrack() {
            var item = currentItem();
            if (!item) return;
            if (item.kind === 'file') playFile(item);
            else playSynth();
        }

        function pauseTrack() {
            var item = currentItem();
            if (item && item.kind === 'file' && player.media && player.isPlaying) {
                player.elapsed = player.media.currentTime || 0;
                player.media.pause();
                player.isPlaying = false;
                setPlayChrome('paused');
                paintProgress(player.elapsed, item.duration || player.media.duration || 0);
                return;
            }
            if (player.audioCtx && player.isPlaying) {
                player.elapsed = Math.max(0, player.audioCtx.currentTime - player.playStartTime);
            }
            haltSound();
            setPlayChrome('paused');
            if (item) paintProgress(player.elapsed, item.duration || 0);
        }

        function skipVisual() {
            var module = root.querySelector('.music-module');
            if (!module || reduceMotion) return;
            module.classList.add('sig-tape-skip');
            setTimeout(function() { module.classList.remove('sig-tape-skip'); }, 300);
        }

        function goToCursor(index) {
            if (player.advancing) return;
            var q = fullQueue();
            if (!q.length) return;
            player.advancing = true;
            skipVisual();
            if (player.isPlaying) pauseTrack();
            else haltSound();
            silenceFile();
            player.elapsed = 0;
            var len = q.length;
            player.cursor = ((index % len) + len) % len;
            updateTrackInfo();
            var item = currentItem();
            paintProgress(0, item && item.duration ? item.duration : 0);
            playTrack();
            player.advancing = false;
        }

        function indexOfKey(key) {
            var q = fullQueue();
            for (var i = 0; i < q.length; i++) if (q[i].key === key) return i;
            return -1;
        }

        function nextTrack() { goToCursor(player.cursor + 1); }
        function prevTrack() { goToCursor(player.cursor - 1); }

        function seekTo(elapsedSec) {
            var item = currentItem();
            if (!item) return;
            var dur = item.duration || 0;
            if (item.kind === 'file' && player.media && isFinite(player.media.duration) && player.media.duration > 0) {
                dur = player.media.duration;
            }
            if (!dur) return;
            player.elapsed = Math.max(0, Math.min(dur, elapsedSec));
            if (player.elapsed >= dur - 0.05) {
                nextTrack();
                return;
            }
            paintProgress(player.elapsed, dur);
            if (!player.isPlaying) return;
            if (item.kind === 'file' && player.media) {
                try { player.media.currentTime = player.elapsed; } catch (_) {}
                return;
            }
            haltSound();
            player.isPlaying = true;
            if (player.audioCtx) player.playStartTime = player.audioCtx.currentTime - player.elapsed;
            scheduleNotes(item.synth);
            setPlayChrome('playing');
            startVisualizer();
            scheduleProgress();
        }

        playBtn.addEventListener('click', function() {
            if (player.isPlaying) pauseTrack();
            else playTrack();
        });
        if (nextBtn) nextBtn.addEventListener('click', nextTrack);
        if (prevBtn) prevBtn.addEventListener('click', prevTrack);

        function activateItem(node) {
            if (!node) return;
            var key = itemKey(node);
            var idx = indexOfKey(key);
            if (idx < 0) return;
            goToCursor(idx);
        }

        var playlist = root.querySelector('#playlist') || root.querySelector('.music-playlist');
        if (playlist) {
            playlist.addEventListener('click', function(e) {
                if (e.target.closest('.guest-remove')) return;
                activateItem(e.target.closest('.track-item'));
            });
            playlist.addEventListener('keydown', function(e) {
                var node = e.target.closest ? e.target.closest('.track-item') : null;
                if (!node) return;
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    activateItem(node);
                }
            });
        }

        function renderGuests() {
            var host = root.querySelector('#playlist-guest');
            if (!host) return;
            var old = host.querySelectorAll('.track-item');
            for (var i = 0; i < old.length; i++) old[i].parentNode.removeChild(old[i]);
            var empty = host.querySelector('.guest-empty');
            if (empty) empty.hidden = player.guests.length > 0;
            for (var g = 0; g < player.guests.length; g++) {
                var row = player.guests[g];
                var el = document.createElement('div');
                el.className = 'track-item';
                el.setAttribute('data-key', 'file-' + row.id);
                el.setAttribute('data-kind', 'file');
                el.setAttribute('role', 'button');
                el.setAttribute('tabindex', '0');
                var dur = row.duration ? formatTime(row.duration) : '';
                el.innerHTML =
                    '<span class="track-number">' + (g + 1 < 10 ? '0' : '') + (g + 1) + '</span>' +
                    '<div class="track-details"><span class="track-title"></span><span class="track-desc"></span></div>' +
                    '<span class="track-duration"></span>';
                el.querySelector('.track-title').textContent = row.title || '未命名来稿';
                el.querySelector('.track-desc').textContent = row.author || '听众';
                el.querySelector('.track-duration').textContent = dur;
                if (row.canRemove) {
                    var rm = document.createElement('button');
                    rm.type = 'button';
                    rm.className = 'guest-remove';
                    rm.setAttribute('data-id', String(row.id));
                    if (row.path) rm.setAttribute('data-path', row.path);
                    rm.textContent = '撤下';
                    el.appendChild(rm);
                }
                host.appendChild(el);
            }
        }

        function safeStorageUrl(url) {
            if (!url || typeof url !== 'string') return '';
            if (url.indexOf('blob:') === 0) return url;
            /* 无头验收夹具：只放行本机 http，生产列表仍必须是 works 桶的 https 地址。 */
            if (window.__fxreGuestFixture && url.indexOf('http://127.0.0.1:') === 0) return url;
            if (url.indexOf('https://') !== 0) return '';
            if (url.indexOf('/storage/v1/object/public/works/') === -1) return '';
            return url;
        }

        function extLabel(mime) {
            if (!mime) return '';
            if (mime.indexOf('mpeg') >= 0) return 'mp3';
            if (mime.indexOf('mp4') >= 0 || mime.indexOf('aac') >= 0) return 'm4a';
            if (mime.indexOf('ogg') >= 0) return 'ogg';
            if (mime.indexOf('wav') >= 0 || mime.indexOf('wave') >= 0) return 'wav';
            return '';
        }

        function setGuestTracks(rows) {
            var prev = currentItem();
            var prevKey = prev ? prev.key : '';
            var wasPlaying = player.isPlaying;
            var list = [];
            rows = rows || [];
            for (var i = 0; i < rows.length; i++) {
                var row = rows[i];
                var url = safeStorageUrl(row && row.url);
                if (!row || !url || row.hidden) continue;
                list.push({
                    id: String(row.id),
                    title: row.title || '未命名来稿',
                    author: row.author || '听众',
                    url: url,
                    mime: row.mime || '',
                    extLabel: extLabel(row.mime),
                    duration: (typeof row.duration === 'number' && isFinite(row.duration) && row.duration > 0) ? row.duration : 0,
                    path: row.path || '',
                    canRemove: !!row.canRemove
                });
            }
            player.guests = list;
            player.guestResolved = true;
            renderGuests();
            var kept = prevKey ? indexOfKey(prevKey) : -1;
            if (prevKey && prevKey.indexOf('file-') === 0 && kept < 0) {
                player.cursor = 0;
                player.elapsed = 0;
                silenceFile();
                haltSound();
                updateTrackInfo();
                setPlayChrome(wasPlaying ? 'paused' : 'idle');
                paintProgress(0, player.tracks[0].duration);
                if (wasPlaying) playTrack();
                return;
            }
            if (kept >= 0) player.cursor = kept;
            else if (readPrefs().kind === 'file' && readPrefs().fileId) {
                var saved = indexOfKey('file-' + readPrefs().fileId);
                if (saved >= 0 && !wasPlaying) player.cursor = saved;
                else if (saved < 0) writePrefs({ kind: 'synth', fileId: '' });
            }
            updateTrackInfo();
            if (!wasPlaying) setPlayChrome('idle');
        }

        function refreshGuests() {
            /* 无头验收注入来稿夹具时不要再向 Supabase 拉列表，以免把夹具冲掉。 */
            if (window.__fxreGuestFixture) return Promise.resolve();
            var client = window.supabaseClient;
            if (!client || !root.querySelector('#playlist-guest')) return Promise.resolve();
            return client.auth.getSession().then(function(sessionResult) {
                var user = sessionResult && sessionResult.data && sessionResult.data.session && sessionResult.data.session.user;
                var uid = user && user.id;
                var anon = !user || user.is_anonymous === true;
                var rolePromise = (!anon && uid)
                    ? client.from('profiles').select('role').eq('id', uid).maybeSingle()
                    : Promise.resolve({ data: null });
                return rolePromise.then(function(profile) {
                    var role = profile && profile.data && profile.data.role;
                    return client.from('submissions')
                        .select('id,title,author_name,author_id,audio_url,audio_path,audio_mime,duration_sec,is_hidden')
                        .eq('type', '音乐')
                        .not('audio_url', 'is', null)
                        .order('created_at', { ascending: false })
                        .limit(40)
                        .then(function(result) {
                            if (result.error) {
                                if (window.console) console.warn('[music] 来稿列表还不可用:', result.error.message);
                                var note = root.querySelector('#guest-migrate');
                                if (note && /audio_url|column/.test(result.error.message || '')) note.hidden = false;
                                return;
                            }
                            var rows = [];
                            (result.data || []).forEach(function(row) {
                                if (!row || row.is_hidden) return;
                                rows.push({
                                    id: row.id,
                                    title: row.title,
                                    author: row.author_name,
                                    url: row.audio_url,
                                    path: row.audio_path,
                                    mime: row.audio_mime,
                                    duration: row.duration_sec,
                                    canRemove: !!uid && !anon && (row.author_id === uid || role === 'moderator' || role === 'admin')
                                });
                            });
                            setGuestTracks(rows);
                        });
                });
            }).catch(function() {});
        }

        var guestPoll = 0;
        var guestTimer = setInterval(function() {
            guestPoll += 1;
            if (!root.querySelector('#playlist-guest')) {
                clearInterval(guestTimer);
                return;
            }
            if (window.supabaseClient) {
                clearInterval(guestTimer);
                refreshGuests();
                return;
            }
            if (guestPoll > 40) clearInterval(guestTimer);
        }, 500);

        root.__fxreSetGuestTracks = setGuestTracks;
        root.__fxreRefreshGuests = refreshGuests;

        if (progressBar) {
            progressBar.addEventListener('click', function(e) {
                var rect = progressBar.getBoundingClientRect();
                if (!rect.width) return;
                var ratio = (e.clientX - rect.left) / rect.width;
                var item = currentItem();
                var dur = item && item.duration ? item.duration : 0;
                if (item && item.kind === 'file' && player.media && isFinite(player.media.duration) && player.media.duration > 0) {
                    dur = player.media.duration;
                }
                seekTo(ratio * dur);
            });
            progressBar.addEventListener('keydown', function(e) {
                var item = currentItem();
                var track = { duration: item && item.duration ? item.duration : 0 };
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
        var first = currentItem();
        paintProgress(0, first && first.duration ? first.duration : 0);
    }

    var mounts = [];
    var pendingGuests = null;
    var origMount = mount;
    mount = function(root) {
        origMount(root);
        root = root || document;
        if (root.__fxreSetGuestTracks) {
            mounts.push(root);
            if (pendingGuests) root.__fxreSetGuestTracks(pendingGuests);
        }
    };

    window.FxreMusic = {
        mount: mount,
        tracks: TRACKS,
        setGuestTracks: function(rows) {
            pendingGuests = rows;
            for (var i = 0; i < mounts.length; i++) {
                if (mounts[i].__fxreSetGuestTracks) mounts[i].__fxreSetGuestTracks(rows);
            }
        },
        refreshGuests: function() {
            var jobs = [];
            for (var i = 0; i < mounts.length; i++) {
                if (mounts[i].__fxreRefreshGuests) jobs.push(mounts[i].__fxreRefreshGuests());
            }
            return Promise.all(jobs);
        }
    };

    function maybeSelfBoot() {
        if (!document.documentElement || document.documentElement.getAttribute('data-fxre-music') !== 'self') return;
        mount(document);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', maybeSelfBoot);
    else maybeSelfBoot();
})();
