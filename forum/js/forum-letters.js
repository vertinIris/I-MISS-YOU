/* 私人信笺：只在 stf_letters 表存在且已登录时可用。
   表还没建、或没登录，就说明原因，不编造信件，也不显示 0。 */
(function () {
    'use strict';

    var statusEl = document.getElementById('stf-letters-status');
    var form = document.getElementById('stf-letters-form');
    var list = document.getElementById('stf-letters-list');
    var toInput = document.getElementById('stf-letter-to');
    var bodyInput = document.getElementById('stf-letter-body');
    if (!statusEl || !form || !list) return;

    function say(text) { statusEl.textContent = text; }

    function escapeHTML(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function user() {
        return (window.StarTorchAuth && StarTorchAuth.getUser) ? StarTorchAuth.getUser() : null;
    }

    function cloud() { return window.StarTorchCloud || null; }

    function render(rows) {
        if (!rows || !rows.length) {
            list.innerHTML = '';
            return;
        }
        var me = user();
        list.innerHTML = rows.map(function (row) {
            var mine = me && String(row.sender_id) === String(me.key);
            var who = mine ? ('寄给 ' + row.recipient_name) : ('来自 ' + row.sender_name);
            return '<li><p class="stf-letter-who">' + escapeHTML(who) + '</p><p class="stf-letter-body">' + escapeHTML(row.body) + '</p></li>';
        }).join('');
    }

    function refresh() {
        var u = user();
        var c = cloud();
        if (!u || !u.key) {
            form.hidden = true;
            list.innerHTML = '';
            say('登录之后才能看信、写信。');
            return;
        }
        if (!c || !c.listLetters) {
            form.hidden = true;
            say('信笺柜还没接上。');
            return;
        }
        c.listLetters(function (rows, err) {
            if (err && (err.code === 'PGRST205' || (err.message && /could not find the table/i.test(err.message)))) {
                form.hidden = true;
                list.innerHTML = '';
                say('云端还没有信笺表。建好 migration-031 之后，这里才会有信。');
                return;
            }
            if (err) {
                form.hidden = false;
                say('信笺暂时打不开。');
                return;
            }
            form.hidden = false;
            say(rows && rows.length ? '这些是你寄出或收到的信。' : '还没有信。');
            render(rows);
        });
    }

    form.addEventListener('submit', function (e) {
        e.preventDefault();
        var u = user();
        var c = cloud();
        if (!u || !c || !c.sendLetter) return;
        var recipient = (toInput.value || '').trim();
        var body = (bodyInput.value || '').trim();
        if (!recipient || !body) return;
        c.sendLetter({
            senderName: u.name || '未署名',
            recipientName: recipient,
            body: body
        }, function (ok, err) {
            if (!ok) {
                say((err && err.message) ? ('没寄出：' + err.message) : '没寄出。');
                return;
            }
            bodyInput.value = '';
            say('寄出了。对方要用这个显示名登录，才能在自己的信笺里看到。');
            refresh();
        });
    });

    if (window.StarTorchAuth && StarTorchAuth.onChange) StarTorchAuth.onChange(refresh);
    refresh();
})();
