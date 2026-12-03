/**
 * importData 去重回归：只用内存里的合成数据，不碰浏览器 localStorage。
 * 评论对象的人名是 name，不是 author。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function makeStorage(seed) {
    const data = Object.assign({}, seed);
    return {
        getItem(key) {
            return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
        },
        setItem(key, value) { data[key] = String(value); },
        removeItem(key) { delete data[key]; },
        key(index) { return Object.keys(data)[index] || null; },
        get length() { return Object.keys(data).length; },
        snapshot() { return Object.assign({}, data); },
    };
}

function boot(storage) {
    const context = {
        console,
        JSON,
        Date,
        Math,
        Promise,
        setTimeout,
        clearTimeout,
        parseInt,
        isFinite,
        localStorage: storage,
    };
    context.window = context;
    context.globalThis = context;
    vm.createContext(context);
    vm.runInContext(readFileSync(join(root, 'js/repository.js'), 'utf8'), context, { filename: 'repository.js' });
    if (!context.DataRepository || typeof context.DataRepository.importData !== 'function') {
        throw new Error('DataRepository.importData 未挂上');
    }
    return context.DataRepository;
}

function commentsOf(storage, targetId) {
    return JSON.parse(storage.getItem('fxre_comments_' + targetId) || '[]');
}

let failed = 0;
function check(cond, msg) {
    if (cond) console.log('OK ', msg);
    else { console.log('FAIL', msg); failed++; }
}

const storage = makeStorage({
    fxre_content_v19: '1',
    fxre_music_prefs: '{"track":2,"volume":0.4}',
    fxre_comments_post: JSON.stringify([
        { name: '甲', text: '同一句', time: 1 },
        { author: '丙', text: '旧字段', time: 9 },
    ]),
    fxre_submissions: JSON.stringify([
        { title: '已有', name: '甲', content: '留着' },
    ]),
});
const repo = boot(storage);

const first = {
    comments: {
        post: [
            { name: '甲', text: '同一句', time: 2 },
            { name: '乙', text: '同一句', time: 3 },
            { author: '丙', text: '旧字段', time: 10 },
            { author: '丁', text: '旧字段', time: 11 },
        ],
        other: '不是数组',
    },
    submissions: [
        { title: '已有', name: '甲', content: '重复投稿' },
        { title: '已有', name: '乙', content: '同题不同人' },
    ],
};

check(repo.importData(JSON.stringify(first)) === true, '合成导入返回 true');

const post = commentsOf(storage, 'post');
const texts = post.map((c) => (c.name || c.author) + ':' + c.text);
check(post.filter((c) => c.text === '同一句' && c.name === '甲').length === 1, '同文同名只留一条');
check(post.some((c) => c.name === '乙' && c.text === '同一句'), '同文不同名保留（旧 author 去重会丢掉）');
check(post.filter((c) => c.text === '旧字段' && (c.author === '丙' || c.name === '丙')).length === 1, '仅有 author 的旧导出仍按人名去重');
check(post.some((c) => c.author === '丁' && c.text === '旧字段'), '旧字段同文不同 author 保留');
check(!storage.getItem('fxre_comments_other'), '非数组评论桶不写入');

const subs = JSON.parse(storage.getItem('fxre_submissions'));
check(subs.filter((s) => s.title === '已有' && s.name === '甲').length === 1, '投稿仍按 title+name 去重');
check(subs.some((s) => s.title === '已有' && s.name === '乙'), '同题不同名投稿保留');
check(storage.getItem('fxre_music_prefs') === '{"track":2,"volume":0.4}', '导入不改其它本地键');

const again = repo.importData(JSON.stringify(first));
check(again === true, '重复导入仍成功');
check(commentsOf(storage, 'post').length === post.length, '重复导入不增加评论');

check(repo.importData('{"comments":{}}') === false, '缺 submissions 拒绝导入');
check(storage.getItem('fxre_music_prefs') === '{"track":2,"volume":0.4}', '失败导入也不改其它键');

if (failed) {
    console.log('FAIL', failed, '项');
    process.exit(1);
}
console.log('OK importData 去重（合成数据）');
