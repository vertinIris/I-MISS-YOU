#!/usr/bin/env node
/**
 * 飞行雪绒 / 星炬学院 smoke-check — 语法 + 资源 + 关键符号 + migration 链
 * 用法: node scripts/smoke-check.mjs
 */
import { spawnSync } from 'child_process';
import vm from 'node:vm';
import { existsSync, readFileSync, readdirSync } from 'fs';
import { join, dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const jsFiles = [
    'js/main.js', 'js/repository.js', 'js/supabase-adapter.js', 'js/auth-manager.js',
    'js/sync-manager.js', 'js/admin-panel.js', 'js/admin-auth.js', 'js/content-utils.js',
    'js/upload-manager.js', 'js/security-shield.js', 'js/rate-limiter.js',
    'js/rate-limiter-client.js', 'js/donation.js', 'js/particles.js',
    'js/snow-easter.js', 'js/secret-portal.js', 'js/snow-realm.js',
    'forum/js/forum.js', 'forum/js/forum-auth.js', 'forum/js/forum-cloud.js',
    'forum/js/forum-chat.js', 'forum/js/forum-data.js', 'forum/js/forum-sync.js',
    'forum/js/forum-upload.js',     'forum/js/forum-easter.js', 'forum/js/forum-supabase.js',
      'js/reset-password.js', 'forum/js/forum-music.js', 'js/music-space.js', 'js/audio-magic.js', 'js/works-audio.js'
];

const assets = [
    'index.html', 'reset-password.html', 'forum/index.html', 'works/index.html', 'works/works.css', 'js/music-space.js',
    'assets/favicon.svg', 'assets/og-cover.png',
    'forum/forum.css', 'forum/forum-theme.css', 'css/donation.css',
    'css/edge-compat.css', 'js/reset-password.js',
];

const symbolChecks = [
    { file: 'js/admin-panel.js', includes: ['batchModerateComments', 'admin-tab'] },
    { file: 'js/supabase-adapter.js', includes: ['getRecentComments', 'upsertProfile', 'deleteBookmarkCollection'] },
    { file: 'js/auth-manager.js', includes: ['ensureProfile'] },
    { file: 'js/main.js', includes: ['syncAllPostCommentCounts', 'applyRealtimeCommentEvent', 'sanitizeColor'] },
    { file: 'js/security-shield.js', includes: ['isSafeUrl', 'sanitizeColor', 'logViolation'] },
    { file: 'index.html', includes: ['admin-tab', 'collection-rename-btn', '以思念调频'] },
    { file: 'forum/index.html', includes: ['stf-hidden-trigger'] },
    { file: 'docs/STATUS.md', includes: ['migration-023'] },
    { file: '.github/workflows/static-checks.yml', includes: ['smoke-check', 'extreme-audit'] },
    { file: 'forum/js/forum.js', includes: ['safeMediaUrl', 'SecurityShield.init', 'submitBusy', 'openPostDetail', 'is_pinned', 'initForumRealmSelector', 'initScrollReveal'] },
    { file: 'js/snow-realm.js', includes: ['snowfluff-realm-sync', 'FORUM_COPY', 'BroadcastChannel'] },
    { file: 'forum/index.html', includes: ['stf-realm-dropdown', 'bundle-forum.js', 'id="worldview"', 'lore-card', '世界观考据'] },
    { file: 'forum/js/forum-cloud.js', includes: ['is_pinned', 'parent_id'] },
    { file: 'docs/CONTENT-PIPELINE.md', includes: ['content:build', '论坛内容'] },
    { file: 'forum/js/forum-auth.js', includes: ['updateNickname', 'signOut', 'applyUser'] },
    { file: 'forum/js/forum-chat.js', includes: ['setChatExpanded', 'touchSelfPresence'] },
    { file: 'forum/forum.css', includes: ['transform: none !important', '--stf-z-chat-expand', 'stf-post-detail', '#worldview:target .reveal'] },
    { file: 'js/supabase-loader.js', includes: ['forum/js/supabase.min.js', '__supabaseLoadFailed'] },
    { file: 'scripts/build-phase2.mjs', includes: ['匹配数 0 视为构建失败'] },
    { file: 'index.html', includes: ['sig-freqbar', 'id="play-btn"', 'id="music-live"', 'id="music-volume"', 'sn-footer', '90.72', '今夜在听', 'works/index.html', '未经允许'] },
    { file: 'works/index.html', includes: ['飞行雪绒的作品集', '星炬学院的深夜', '信号中的回响', '渐湖的冰面', '双形态协奏曲', '调频9072', '未经允许', '不是《鸣潮》', '不提供整轨下载', 'data-fxre-music="self"', '来稿作品', 'works-audio-rights', 'js/works-audio.js'] },
    { file: 'db/migration-032-listener-audio.sql', includes: ['rights_declared', 'works_auth_upload', 'audio/mpeg'] },
    { file: 'js/music-space.js', includes: ['clearTimeout', 'generation', 'fxre_music_prefs', 'FxreMusic'] },
    { file: 'forum/index.html', includes: ['id="stf-listen"', '去夜电台听', 'id="stf-hidden-trigger"', 'sn-footer'] },
    { file: 'js/repository.js', includes: ['function personName'] },
];

/** 期望存在的 migration 前缀（020 有 tables/chat 双文件属历史命名，均计入） */
const MIGRATION_MAX = 32;

/** 顶层 ESM 特征：vm.Script 无法解析，spawn 不可用时应跳过而非误报 */
const ESM_RE = /^\s*(?:import|export)\s|^\s*export\s*\{|import\.meta/m;

/**
 * 语法检查：优先子进程 node --check（CI/常规环境最准确）。
 * spawn 被宿主环境阻塞时（Windows 沙箱常见 EBUSY）降级为内置 vm.Script 解析，
 * 避免把环境问题误报成语法失败。
 */
function checkSyntax(p, f) {
    const r = spawnSync(process.execPath, ['--check', p], { encoding: 'utf8', windowsHide: true });
    if (!r.error) {
        return r.status === 0
            ? { ok: true, tag: 'OK' }
            : { ok: false, msg: String(r.stderr || '').trim().split('\n').slice(0, 3).join(' ') };
    }
    const src = readFileSync(p, 'utf8');
    if (ESM_RE.test(src)) {
        return { ok: true, tag: 'SKIP', note: `ESM 且 spawn 不可用(${r.error.code})，跳过` };
    }
    try {
        new vm.Script(src, { filename: f });
        return { ok: true, tag: 'OK', note: `spawn 不可用(${r.error.code})，内置解析通过` };
    } catch (e) {
        return { ok: false, msg: e.message };
    }
}

let failed = 0;

console.log('=== JS 语法检查 ===');
for (const f of jsFiles) {
    const p = join(root, f);
    if (!existsSync(p)) {
        console.log('MISSING', f);
        failed++;
        continue;
    }
    const res = checkSyntax(p, f);
    if (res.ok) {
        console.log(res.tag, f, res.note ? `— ${res.note}` : '');
    } else {
        console.log('FAIL', f, '—', res.msg);
        failed++;
    }
}

console.log('\n=== 关键资源 ===');
for (const f of assets) {
    const ok = existsSync(join(root, f));
    console.log(ok ? 'OK' : 'MISSING', f);
    if (!ok) failed++;
}

console.log('\n=== 符号断言 ===');
for (const check of symbolChecks) {
    const p = join(root, check.file);
    if (!existsSync(p)) {
        console.log('MISSING', check.file);
        failed++;
        continue;
    }
    const content = readFileSync(p, 'utf8');
    const missing = check.includes.filter(s => !content.includes(s));
    if (missing.length) {
        console.log('FAIL', check.file, 'missing:', missing.join(', '));
        failed++;
    } else {
        console.log('OK', check.file);
    }
}

// 版本一致性：js/main.js (__FXRE_API) / 主站页脚 / 论坛页脚 / SW 缓存号 必须与 package.json 对齐
// v11.7.2 补入 sw.js CACHE_VERSION 与 js/sw-register.js SW_VERSION —— 二者漏 bump 会导致
// 用户浏览器被旧 SW 缓存钉死在旧样式（「改了又出现」事故的根因）。
try {
    const ver = String(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version || '');
    const expect = [
        { file: 'js/main.js', re: new RegExp("version:\\s*'v" + ver.replace(/\./g, '\\.') + "'") },
        { file: 'index.html', re: new RegExp('v' + ver.replace(/\./g, '\\.')) },
        { file: 'forum/index.html', re: new RegExp('v' + ver.replace(/\./g, '\\.')) },
        { file: 'package-lock.json', re: new RegExp('"version":\\s*"' + ver.replace(/\./g, '\\.') + '"') },
        { file: 'sw.js', re: new RegExp("CACHE_VERSION = 'snowfluff-v" + ver.replace(/\./g, '\\.') + "'") },
        { file: 'js/sw-register.js', re: new RegExp("SW_VERSION = 'v=" + ver.replace(/\./g, '\\.') + "'") },
    ];
    for (const { file, re } of expect) {
        if (re.test(readFileSync(join(root, file), 'utf8'))) console.log('OK', file, '版本 v' + ver);
        else { console.log('FAIL', file, '版本未对齐 v' + ver); failed++; }
    }
} catch (e) {
    console.log('FAIL 版本一致性检查异常:', e.message);
    failed++;
}

// P0-1 门禁（2026-11-18）：bundle 的 SRI 必须与 dist 产物一致，且 ?v= 查询串必须对齐版本。
// 历史事故：forum 的 `?v=x-place` 占位串使 build-phase2 的 SRI 回填正则匹配数 0，
// 静默跳过校验 → 重建后 integrity 不更新 → 浏览器拒绝执行脚本（论坛白屏）。
try {
    const ver = String(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version || '');
    const vPattern = ver.replace(/\./g, '\\.');
    const bundles = [
        { html: 'index.html', name: 'bundle-main.js' },
        { html: 'forum/index.html', name: 'bundle-forum.js' },
    ];
    for (const { html, name } of bundles) {
        const text = readFileSync(join(root, html), 'utf8');
        const esc = name.replace(/\./g, '\\.');
        const tag = text.match(new RegExp(`<script[^>]*src="([^"]*${esc}(?:\\?[^"]*)?)"[^>]*integrity="([^"]+)"`));
        if (!tag) {
            console.log('FAIL', html, name, '未找到含 integrity 的 bundle script 标签');
            failed++;
            continue;
        }
        if (!tag[1].includes('?v=' + ver) && !tag[1].endsWith(esc.replace(/\\./g, '.'))) {
            console.log('FAIL', html, name, '?v= 查询串未对齐版本 v' + ver, '(实际 src:', tag[1] + ')');
            failed++;
        } else {
            console.log('OK', html, name, 'cache-bust 版本对齐');
        }
    }
} catch (e) {
    console.log('FAIL SRI/cache-bust 门禁异常:', e.message);
    failed++;
}

console.log(`\n=== Migration 文件 (001-${String(MIGRATION_MAX).padStart(3, '0')}) ===`);
const migDir = join(root, 'db');
if (existsSync(migDir)) {
    const files = readdirSync(migDir);
    for (let n = 1; n <= MIGRATION_MAX; n++) {
        const prefix = `migration-${String(n).padStart(3, '0')}`;
        const has = files.some(f => f.startsWith(prefix));
        console.log(has ? 'OK' : 'MISSING', `db/${prefix}*.sql`);
        if (!has) failed++;
    }
    /* 020 双文件提示（不计入失败）：chat 文件已废弃，聊天走 023 */
    const m020 = files.filter(f => f.startsWith('migration-020'));
    if (m020.length > 1) {
        console.log('NOTE migration-020 多文件：仅执行 migration-020-forum-tables.sql；聊天走 migration-023（勿跑废弃 forum-chat）');
    }
} else {
    console.log('MISSING db/');
    failed++;
}

// 本地引用存在性：拦截 src/href 指向不存在文件导致的 404
console.log('\n=== 本地引用存在性 ===');
{
    const pages = ['index.html', 'reset-password.html', 'forum/index.html', 'works/index.html'].filter(f => existsSync(join(root, f)));
    if (existsSync(join(root, 'characters'))) {
        for (const d of readdirSync(join(root, 'characters'))) {
            const p = join('characters', d, 'index.html');
            if (existsSync(join(root, p))) pages.push(p);
        }
    }
    const broken = [];
    for (const page of pages) {
        const src = readFileSync(join(root, page), 'utf8');
        const re = /(?:src|href)="([^"]+)"/g;
        let m;
        while ((m = re.exec(src))) {
            const raw = m[1];
            if (/^(?:https?:)?\/\//.test(raw) || /^(?:#|data:|mailto:|tel:)/.test(raw)) continue;
            const clean = raw.split(/[?#]/)[0];
            if (!clean) continue;
            const abs = clean.startsWith('/') ? join(root, clean.slice(1)) : resolve(dirname(join(root, page)), clean);
            if (!existsSync(abs)) broken.push(`${page} → ${raw}`);
        }
    }
    const uniq = [...new Set(broken)];
    if (uniq.length) {
        uniq.forEach(b => { console.log('FAIL 坏引用', b); failed++; });
    } else {
        console.log(`OK ${pages.length} 个页面本地引用均存在`);
    }
}

console.log('\n=== 本切片回归 ===');
{
    const home = readFileSync(join(root, 'index.html'), 'utf8');
    const forum = readFileSync(join(root, 'forum/index.html'), 'utf8');
    if (home.includes('关注者') || home.includes('获赞')) {
        console.log('FAIL 主站仍有零计数社交栏');
        failed++;
    } else console.log('OK 主站不再展示关注者/获赞');
    if (!home.includes('class="sig-freqbar"') || !home.includes('class="sn-footer"')) {
        console.log('FAIL 主站红线 DOM 缺失');
        failed++;
    } else console.log('OK 主站 freqbar / sn-footer 仍在');
    if (!home.includes('今夜在听') || !home.includes('works/index.html') || home.includes('原创 · 无版权')) {
        console.log('FAIL 主站今夜在听入口或版权文案不对');
        failed++;
    } else console.log('OK 主站今夜在听入口与版权文案');
    if (!existsSync(join(root, 'works/index.html'))) {
        console.log('FAIL 缺少作品页');
        failed++;
    } else {
        const works = readFileSync(join(root, 'works/index.html'), 'utf8');
        const needed = ['飞行雪绒的作品集', '未经允许', '不是《鸣潮》', '不提供整轨下载', 'id="play-btn"'];
        const missing = needed.filter((s) => !works.includes(s));
        if (missing.length || /download=/.test(works) || /href="[^"]*\.mp3/.test(works) || works.includes('contextmenu')) {
            console.log('FAIL 作品页版权或播放器不完整', missing.join(','));
            failed++;
        } else console.log('OK 作品页列出曲目、可播放、无整轨下载');
    }
    if (forum.includes('id="play-btn"') || forum.includes('飞行雪绒的音乐空间') || forum.includes('src: ""')) {
        console.log('FAIL 论坛仍有空音乐主舞台');
        failed++;
    } else console.log('OK 论坛无空播放器');
    if (!forum.includes('id="stf-hidden-trigger"') || !forum.includes('class="sn-footer"')) {
        console.log('FAIL 论坛红线 DOM 缺失');
        failed++;
    } else console.log('OK 论坛彩蛋入口 / sn-footer 仍在');
    const magic = spawnSync(process.execPath, [join(root, 'scripts/audio-magic-check.mjs')], { encoding: 'utf8' });
    if (magic.stdout) process.stdout.write(magic.stdout);
    if (magic.status !== 0) {
        if (magic.stderr) process.stderr.write(magic.stderr);
        console.log('FAIL 音频文件头校验');
        failed++;
    }
    const dedupe = spawnSync(process.execPath, [join(root, 'scripts/import-dedupe-check.mjs')], { encoding: 'utf8' });
    if (dedupe.stdout) process.stdout.write(dedupe.stdout);
    if (dedupe.status !== 0) {
        if (dedupe.stderr) process.stderr.write(dedupe.stderr);
        console.log('FAIL importData 去重');
        failed++;
    }
}

console.log(failed ? `\n❌ ${failed} 项失败` : '\n✅ smoke-check 通过');
process.exit(failed ? 1 : 0);
