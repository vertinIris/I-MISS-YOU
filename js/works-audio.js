/* 作品页来稿：登录才可上传，勾选权利声明后写入 submissions + works 桶。
   列表本身由 FxreMusic.refreshGuests 拉。访客只听。 */
(function() {
    'use strict';

    var form = document.getElementById('works-audio-form');
    if (!form) return;

    var note = document.getElementById('works-upload-note');
    var titleInput = document.getElementById('works-audio-title');
    var fileInput = document.getElementById('works-audio-file');
    var rights = document.getElementById('works-audio-rights');
    var submitBtn = document.getElementById('works-audio-submit');
    var statusEl = document.getElementById('works-audio-status');
    var busy = false;

    function setStatus(text) {
        if (statusEl) statusEl.textContent = text || '';
    }

    function isRealUser(user) {
        if (!user) return false;
        if (user.is_anonymous === true) return false;
        var provider = user.app_metadata && user.app_metadata.provider;
        if (provider === 'anonymous') return false;
        return !!(user.email || user.phone);
    }

    function displayName(user, profile) {
        var nick = profile && profile.nickname ? String(profile.nickname).trim() : '';
        if (nick && nick !== '匿名信号源') return nick.slice(0, 50);
        if (user && user.email && user.email.indexOf('@') > 0) return user.email.split('@')[0].slice(0, 50);
        return '听众';
    }

    function readDuration(file) {
        return new Promise(function(resolve) {
            var url = URL.createObjectURL(file);
            var audio = document.createElement('audio');
            var settled = false;
            function finish(value) {
                if (settled) return;
                settled = true;
                URL.revokeObjectURL(url);
                resolve(value);
            }
            var timer = setTimeout(function() { finish(null); }, 2500);
            audio.preload = 'metadata';
            audio.addEventListener('loadedmetadata', function() {
                clearTimeout(timer);
                var d = audio.duration;
                finish(isFinite(d) && d > 0 && d < 7200 ? Math.round(d) : null);
            });
            audio.addEventListener('error', function() {
                clearTimeout(timer);
                finish(null);
            });
            audio.src = url;
        });
    }

    function paintGate(user, name) {
        if (!note) return;
        note.textContent = '';
        if (isRealUser(user)) {
            note.appendChild(document.createTextNode('将以「' + name + '」署名。访客只能听，不能替你上传。'));
            if (submitBtn) submitBtn.disabled = false;
            return;
        }
        note.appendChild(document.createTextNode('先回首页登录，再回到这一页上传。'));
        var link = document.createElement('a');
        link.href = '../index.html';
        link.textContent = '去首页登录';
        note.appendChild(document.createTextNode(' '));
        note.appendChild(link);
        if (submitBtn) submitBtn.disabled = true;
    }

    function boot() {
        if (!window.SupabaseAdapter || typeof window.SupabaseAdapter.init !== 'function') {
            paintGate(null, '');
            setStatus('云端还没连上，暂时只能听站点原创。');
            return;
        }
        window.SupabaseAdapter.init().then(function() {
            var client = window.supabaseClient;
            if (!client) {
                paintGate(null, '');
                return;
            }
            client.auth.getSession().then(function(result) {
                var user = result && result.data && result.data.session && result.data.session.user;
                if (!isRealUser(user)) {
                    paintGate(null, '');
                    return;
                }
                client.from('profiles').select('nickname').eq('id', user.id).maybeSingle().then(function(profile) {
                    paintGate(user, displayName(user, profile && profile.data));
                }, function() {
                    paintGate(user, displayName(user, null));
                });
            });
            if (window.FxreMusic && window.FxreMusic.refreshGuests) window.FxreMusic.refreshGuests();
        });
    }

    form.addEventListener('submit', function(e) {
        e.preventDefault();
        if (busy) return;
        var client = window.supabaseClient;
        if (!client) {
            setStatus('云端还没连上。');
            return;
        }
        if (!rights || !rights.checked) {
            setStatus('要先勾选权利声明。');
            return;
        }
        var title = (titleInput && titleInput.value || '').trim();
        if (!title || title.length > 100) {
            setStatus('曲名要在 1 到 100 字之间。');
            return;
        }
        var file = fileInput && fileInput.files && fileInput.files[0];
        if (!file) {
            setStatus('还没有选择音频文件。');
            return;
        }
        if (window.RateLimiter && window.RateLimiter.checkSubmission) {
            var gate = window.RateLimiter.checkSubmission();
            if (!gate.allowed) {
                setStatus(gate.reason || '上传太频繁，请稍后再试。');
                return;
            }
        }
        busy = true;
        if (submitBtn) submitBtn.disabled = true;
        setStatus('正在核对文件…');
        client.auth.getSession().then(function(result) {
            var user = result && result.data && result.data.session && result.data.session.user;
            if (!isRealUser(user)) {
                setStatus('登录后才能上传。');
                busy = false;
                paintGate(null, '');
                return null;
            }
            return client.from('profiles').select('nickname, avatar_color').eq('id', user.id).maybeSingle().then(function(profile) {
                var name = displayName(user, profile && profile.data);
                var color = (profile && profile.data && profile.data.avatar_color) || '#F4729B';
                return window.UploadManager.prepareAudio(file).then(function(checked) {
                    if (!checked.ok) {
                        setStatus(checked.reason || '文件没有通过核对。');
                        return null;
                    }
                    return readDuration(file).then(function(duration) {
                        setStatus('正在上传…');
                        return window.UploadManager.uploadAudio(file, user.id).then(function(uploaded) {
                            if (!uploaded.ok) {
                                setStatus(uploaded.reason || '上传失败。');
                                return null;
                            }
                            var token = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
                            return client.from('submissions').insert({
                                type: '音乐',
                                title: title,
                                content: '听众来稿。作者已声明有权在本站非商业同人范围内分享，并授权本站在站内播放。',
                                author_id: user.id,
                                author_name: name,
                                author_color: color,
                                audio_url: uploaded.url,
                                audio_path: uploaded.path,
                                audio_mime: uploaded.mime,
                                duration_sec: duration,
                                rights_declared: true,
                                delete_token: token
                            }).select('id').single().then(function(inserted) {
                                if (inserted.error) {
                                    var msg = inserted.error.message || '';
                                    if (/audio_url|column|schema cache/i.test(msg)) {
                                        setStatus('来稿还写不进列表。请先在 Supabase 执行 migration-032。');
                                    } else {
                                        setStatus(msg || '没有写进列表。');
                                    }
                                    return null;
                                }
                                if (window.RateLimiter && window.RateLimiter.recordSubmission) window.RateLimiter.recordSubmission();
                                try {
                                    var bag = JSON.parse(localStorage.getItem('fxre_delete_tokens') || '{}');
                                    bag[inserted.data.id] = token;
                                    localStorage.setItem('fxre_delete_tokens', JSON.stringify(bag));
                                } catch (_) {}
                                setStatus('已经在来稿列表里。');
                                form.reset();
                                if (window.FxreMusic && window.FxreMusic.refreshGuests) return window.FxreMusic.refreshGuests();
                                return null;
                            });
                        });
                    });
                });
            });
        }).catch(function(err) {
            setStatus((err && err.message) || '上传没有完成。');
        }).then(function() {
            busy = false;
            client.auth.getSession().then(function(result) {
                var user = result && result.data && result.data.session && result.data.session.user;
                if (isRealUser(user) && submitBtn) submitBtn.disabled = false;
            });
        });
    });

    document.addEventListener('click', function(e) {
        var btn = e.target.closest && e.target.closest('.guest-remove');
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        var client = window.supabaseClient;
        if (!client) return;
        var id = parseInt(btn.getAttribute('data-id'), 10);
        var path = btn.getAttribute('data-path') || '';
        if (!id) return;
        btn.disabled = true;
        var removal = client.rpc('delete_submission_with_token', {
            p_submission_id: id,
            p_delete_token: ''
        });
        removal.then(function(result) {
            if (result.error || (result.data && result.data.success === false)) {
                setStatus((result.data && result.data.reason) || (result.error && result.error.message) || '撤不下来。');
                btn.disabled = false;
                return;
            }
            if (path) {
                client.storage.from('works').remove([path]).catch(function() {});
            }
            setStatus('已从可听列表撤下。');
            if (window.FxreMusic && window.FxreMusic.refreshGuests) window.FxreMusic.refreshGuests();
        });
    });

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
})();
