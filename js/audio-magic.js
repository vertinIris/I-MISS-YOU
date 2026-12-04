/* 音频文件头校验。改后缀的可执行文件过不了。
   与 UploadManager 共用，node 测试用 vm 跑这份脚本。 */
(function(root) {
    'use strict';

    function starts(bytes, text, offset) {
        offset = offset || 0;
        if (!bytes || bytes.length < offset + text.length) return false;
        for (var i = 0; i < text.length; i++) {
            if (bytes[offset + i] !== text.charCodeAt(i)) return false;
        }
        return true;
    }

    function isMp3(bytes) {
        if (!bytes || bytes.length < 3) return false;
        if (starts(bytes, 'ID3')) return true;
        /* 帧同步：11 个 1。常见是 FF FB / FF F3 / FF F2 / FF E3 */
        return bytes[0] === 0xFF && (bytes[1] & 0xE0) === 0xE0;
    }

    function isFtyp(bytes) {
        return starts(bytes, 'ftyp', 4);
    }

    function isOgg(bytes) {
        return starts(bytes, 'OggS');
    }

    function isWav(bytes) {
        return starts(bytes, 'RIFF') && starts(bytes, 'WAVE', 8);
    }

    /**
     * @param {Uint8Array} bytes 至少前 16 字节
     * @param {string} mime 已归一的 audio/*
     * @returns {boolean}
     */
    function match(bytes, mime) {
        if (!bytes || !mime) return false;
        if (mime === 'audio/mpeg') return isMp3(bytes);
        if (mime === 'audio/mp4') return isFtyp(bytes);
        if (mime === 'audio/aac') return isFtyp(bytes) || (bytes.length > 1 && bytes[0] === 0xFF && (bytes[1] & 0xF6) === 0xF0);
        if (mime === 'audio/ogg') return isOgg(bytes);
        if (mime === 'audio/wav' || mime === 'audio/wave' || mime === 'audio/x-wav') return isWav(bytes);
        return false;
    }

    root.FxreAudioMagic = { match: match, isMp3: isMp3, isFtyp: isFtyp, isOgg: isOgg, isWav: isWav };
})(typeof window !== 'undefined' ? window : globalThis);
