#!/usr/bin/env node
/** 音频文件头：真 WAV/MP3 通过，改了后缀的 MZ 被拦住。 */
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import vm from 'node:vm';

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../js/audio-magic.js'), 'utf8');
const sandbox = { window: {}, Uint8Array, globalThis: {} };
sandbox.globalThis = sandbox;
vm.runInNewContext(src, sandbox);
const magic = sandbox.window.FxreAudioMagic;
if (!magic) {
    console.log('FAIL FxreAudioMagic 未挂上');
    process.exit(1);
}

function bytes(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i);
    return out;
}

let failed = 0;
function check(cond, msg) {
    if (cond) console.log('OK ', msg);
    else { console.log('FAIL', msg); failed++; }
}

const wav = new Uint8Array(16);
wav.set(bytes('RIFF'), 0);
wav[4] = 36;
wav.set(bytes('WAVE'), 8);
check(magic.match(wav, 'audio/wav'), 'WAV 头通过');
check(magic.match(bytes('ID3' + 'xxxx'), 'audio/mpeg'), 'ID3 通过');
const mz = bytes('MZ' + '\0\0fake-mp3');
check(!magic.match(mz, 'audio/mpeg'), 'MZ 伪装 mp3 被拦');
const ftyp = new Uint8Array(16);
ftyp.set(bytes('ftyp'), 4);
check(magic.match(ftyp, 'audio/mp4'), 'ftyp 通过');
check(magic.match(bytes('OggSxxxx'), 'audio/ogg'), 'OggS 通过');
check(!magic.match(wav, 'audio/mpeg'), 'WAV 不能冒充 mp3');

process.exit(failed ? 1 : 0);
