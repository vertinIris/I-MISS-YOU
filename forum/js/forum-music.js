/* ============================================================
   星炬学院 · 页脚时钟
   夜电台主舞台已从论坛撤下：空 src 假进度与主站同 id，
   违反「学院 = 查/议，不设夜电台主舞台」。听曲子回主站 #music。
   本文件只保留 sn-footer 时钟，不创建 AudioContext，不自动播放。
   ============================================================ */
(function () {
    "use strict";

    var footerTime = document.getElementById("sn-footer-time");
    if (!footerTime) return;

    function tickClock() {
        var d = new Date();
        var p = function (n) { return (n < 10 ? "0" : "") + n; };
        footerTime.textContent = p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
    }

    tickClock();
    setInterval(tickClock, 1000);
})();
