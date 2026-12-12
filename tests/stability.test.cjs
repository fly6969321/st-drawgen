/*
 * 稳定性回归（v1.7.3）
 * 盯住三件她实际遇到的事：
 *   ① 标记 image###…### 识别不稳定 —— 模型井号写多写少、全角、漏闭合
 *   ② 注入「落盘」不稳定 —— 酒馆会用 swipe_info[swipe_id].extra 覆盖 msg.extra
 *   ③ 输入框清空后偷偷退回老默认值
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

function fixture(t, settings, chat) {
    const dom = new JSDOM('<!doctype html><body><div id="extensions_settings"></div><div id="chat"></div><textarea id="send_textarea"></textarea></body>', {
        url: 'https://tavern.test/', runScripts: 'outside-only', virtualConsole: new VirtualConsole().on('jsdomError', error => { throw error; }),
    });
    t.after(() => dom.window.close());
    const w = dom.window;
    const tasks = [];
    w.setTimeout = fn => (tasks.push(fn), tasks.length);
    w.clearTimeout = () => {};
    w.confirm = () => true;
    let saves = 0;
    const context = { chat: chat || [], extensionSettings: { 'st-drawgen': settings || {} }, saveSettingsDebounced() {}, saveChat() { saves++; } };
    w.SillyTavern = { getContext: () => context };
    w.eval(source);
    tasks.shift()();
    return { w, debug: w.__sdgDebug, ctx: context, settings: context.extensionSettings['st-drawgen'], saveCount: () => saves, flush: () => { while (tasks.length) tasks.shift()(); } };
}

/* ── ① 标记识别 ───────────────────────────────────────────── */

test('findAllTags tolerates hash-count and full-width variants', t => {
    const { debug } = fixture(t);
    /* findAllTags 返回的是 jsdom realm 的数组，deepStrictEqual 会因为 prototype 不同而失败，
       先搬回 Node realm 再比 */
    const inners = txt => Array.from(debug.findAllTags(txt)).map(x => x.inner);

    assert.deepEqual(inners('前文 image###a girl### 中间 image###a cat### 尾'), ['a girl', 'a cat'], '标准写法两个都认');
    assert.deepEqual(inners('image##a girl##'), ['a girl'], '少写一个井号也要认');
    assert.deepEqual(inners('image####a girl####'), ['a girl'], '多写井号不该把 # 带进提示词');
    assert.deepEqual(inners('image＃＃＃a girl＃＃＃'), ['a girl'], '全角井号也要认');
    assert.deepEqual(inners('IMAGE###a girl###'), ['a girl'], '大写也要认');
    assert.deepEqual(inners('<draw>a girl</draw>'), ['a girl'], 'draw 标签照旧');
});

test('a tag missing its closing hashes does not swallow the next tag', t => {
    const { debug } = fixture(t);
    /* 老实现会匹配成一个错标记（inner 里混进 "image"）并把后面那个真标记整个吞掉 */
    const got = Array.from(debug.findAllTags('image###a girl 中间文字 image###a cat###'));
    assert.deepEqual(got.map(x => x.inner), ['a cat'], '残缺的那个丢掉，后面完好的必须留下');
    got.forEach(g => assert.ok(!/image[#＃]/i.test(g.inner), 'inner 里不该混进另一个标记头'));
});

test('tagInner strips hash variants cleanly', t => {
    const { debug } = fixture(t);
    assert.equal(debug.tagInner('image###a girl###'), 'a girl');
    assert.equal(debug.tagInner('image##a girl##'), 'a girl');
    assert.equal(debug.tagInner('image####a dog####'), 'a dog', '多井号不能剩下 #');
    assert.equal(debug.tagInner('image＃＃＃a cat＃＃＃'), 'a cat');
});

test('stripImageTag removes hash variants so the sub-AI never sees last round output', t => {
    const { debug } = fixture(t);
    /* 剥不干净的话，上一轮的提示词会随正文发给副AI，它会照抄 */
    ['剧情 image###a girl###', '剧情 image##a girl##', '剧情 image####a girl####', '剧情 image＃＃＃a girl＃＃＃']
        .forEach(txt => {
            const out = debug.stripImageTag(txt);
            assert.ok(!/image[#＃]/i.test(out), '剥干净: ' + JSON.stringify(txt) + ' → ' + JSON.stringify(out));
            assert.ok(out.includes('剧情'), '正文要留着');
        });
});

/* ── ② 落盘：swipe_info 同步 ──────────────────────────────── */

function msgWithSwipes(mes) {
    return {
        name: 'AI', is_user: false, mes: mes,
        swipe_id: 0, swipes: [mes, '另一个回复'],
        swipe_info: [{ extra: {} }, { extra: {} }],
        extra: {}
    };
}

test('injecting mirrors our records into swipe_info so swiping away cannot wipe them', t => {
    const msg = msgWithSwipes('剧情文字');
    const { debug, ctx } = fixture(t, {}, [msg]);

    const r = debug.injectDescToMessage('a girl in the forest', 0, null);
    assert.ok(r.injected, '注入成功');
    assert.ok(msg.mes.includes('image###'), '正文里有标记');
    assert.equal(msg.swipes[0], msg.mes, 'swipes[swipe_id] 同步了正文');

    /* 关键：酒馆切 swipe 时会拿 swipe_info[swipe_id].extra 覆盖 msg.extra，
       所以我们的记录必须也写在那儿 */
    const si = msg.swipe_info[0].extra;
    assert.equal(si.sdg_desc, 'a girl in the forest', 'sdg_desc 落进 swipe_info');
    assert.ok(si.sdg_tag || si.sdg_env, '标记本身也落进 swipe_info');
    assert.equal(ctx.chat[0], msg);
});

test('restoreSwipeExtra brings records back after SillyTavern overwrites extra', t => {
    const msg = msgWithSwipes('剧情文字');
    const { debug } = fixture(t, {}, [msg]);
    debug.injectDescToMessage('a girl', 0, null);

    /* 模拟酒馆切 swipe：extra 被 swipe_info 那份整个替换掉 */
    const mirrored = JSON.parse(JSON.stringify(msg.swipe_info[0].extra));
    msg.extra = {};
    assert.equal(debug.injectRecord(msg), null, '覆盖后记录确实没了（这就是她看到的"落盘不稳定"）');

    msg.swipe_info[0].extra = mirrored;
    assert.equal(debug.restoreSwipeExtra(msg), true, '补回来了');
    const rec = debug.injectRecord(msg);
    assert.ok(rec, '记录恢复');
    assert.equal(rec.desc, 'a girl');
});

test('restoring merges the gallery instead of clobbering images from other swipes', t => {
    const msg = msgWithSwipes('剧情');
    const { debug } = fixture(t, {}, [msg]);

    msg.extra.sdg_gal = { '1': { '0': { list: ['新图-swipe1'], cur: 0 } } };
    msg.swipe_info[0].extra = { sdg_gal: { '0': { '0': { list: ['旧图-swipe0'], cur: 0 } } } };

    debug.restoreSwipeExtra(msg);
    const g = msg.extra.sdg_gal;
    assert.ok(g['0'] && g['0']['0'], 'swipe_info 里的旧图补进来了');
    assert.ok(g['1'] && g['1']['0'], '内存里别的 swipe 的图没被挤掉');
    assert.equal(g['1']['0'].list[0], '新图-swipe1');
});

test('syncSwipeExtra is a no-op on messages without swipe_info', t => {
    const { debug } = fixture(t);
    const bare = { mes: 'x', extra: { sdg_desc: 'd' } };
    debug.syncSwipeExtra(bare);            /* 不该抛 */
    assert.equal(bare.extra.sdg_desc, 'd');
});

/* ── ③ 输入框清空不许偷偷退回老默认 ───────────────────────── */

test('clearing the delay box falls back to 800, not the old 1800', t => {
    const { w, settings } = fixture(t);
    const el = w.document.querySelector('#sdg-delay');
    assert.ok(el, '延迟框渲染了');

    el.value = '';
    el.dispatchEvent(new w.Event('change', { bubbles: true }));
    assert.equal(settings.autoDelay, 800, '清空 → 800（老代码会存成 1800，直接废掉上一轮提速）');
    assert.equal(el.value, '800', '生效值要回显到框里，别让她以为是空的');

    el.value = '0';
    el.dispatchEvent(new w.Event('change', { bubbles: true }));
    assert.equal(settings.autoDelay, 800, '填 0 同样退回 800');

    el.value = '50';
    el.dispatchEvent(new w.Event('change', { bubbles: true }));
    assert.equal(settings.autoDelay, 100, '低于下限抬到 100');
    assert.equal(el.value, '100', '抬过的值也要回显');

    el.value = '600';
    el.dispatchEvent(new w.Event('change', { bubbles: true }));
    assert.equal(settings.autoDelay, 600, '正常值原样存');
});

test('clearing the image-width box falls back to 100, not the old 60', t => {
    const { w, settings } = fixture(t);
    const el = w.document.querySelector('#sdg-imgw');
    el.value = '';
    el.dispatchEvent(new w.Event('change', { bubbles: true }));
    assert.equal(settings.imageMaxWidth, 100, '清空 → 100（老代码存 60，图会永久变窄）');
    assert.equal(el.value, '100');

    el.value = '150';
    el.dispatchEvent(new w.Event('change', { bubbles: true }));
    assert.equal(settings.imageMaxWidth, 100, '上限封到 100');
});

test('extraction timeout stays unlimited by default and the forced 180 is rolled back', t => {
    /* 0 = 不限 是她原来的行为。thinking 模型想得久，强塞 180 秒会把慢站点掐断
       （"一个站点就是一直提取不了"）。死锁交给看门狗兜，不替她改请求行为。 */
    const fresh = fixture(t, {});
    assert.equal(fresh.settings.requestTimeout, 0, '新安装默认不限');

    /* 1.8.1 的迁移把老的 0 抬成了 180，要回退掉 */
    const migrated = fixture(t, { requestTimeout: 180, migrated173: true });
    assert.equal(migrated.settings.requestTimeout, 0, '迁移强加的 180 退回 0');

    /* 她自己填的值一概不动 */
    const custom = fixture(t, { requestTimeout: 90, migrated173: true });
    assert.equal(custom.settings.requestTimeout, 90, '她自己设过的 90 不动');
    const custom2 = fixture(t, { requestTimeout: 240, migrated173: true, migrated182: true });
    assert.equal(custom2.settings.requestTimeout, 240, '已回退过就不再碰');
});

test('the timeout box accepts 0 as "unlimited"', t => {
    const { w, settings } = fixture(t);
    const el = w.document.querySelector('#sdg-timeout');
    assert.ok(el, '超时框渲染了');
    el.value = '0';
    el.dispatchEvent(new w.Event('change', { bubbles: true }));
    assert.equal(settings.requestTimeout, 0, '0 必须能存进去（= 不限），别被归一化成默认值');
    el.value = '300';
    el.dispatchEvent(new w.Event('change', { bubbles: true }));
    assert.equal(settings.requestTimeout, 300);
});

/* ── 分层 NO_CHANGE 不该静默抹空 ──────────────────────────── */

test('NO_CHANGE with no previous value leaves the layer empty (and is detectable)', t => {
    const { debug } = fixture(t);
    const parsed = { camera: 'NO_CHANGE', env: 'a forest', mood: '', chars: '', outfit: '', pose: '' };
    const merged = debug.mergeLayers(parsed, null, {});
    assert.equal(merged.camera, '', '没有旧值可沿用时该层是空的');
    assert.equal(merged.env, 'a forest');
    /* runExtract 靠 isNoChange + 空值这个组合来提示她，别静默丢层 */
    assert.equal(debug.isNoChange(parsed.camera), true);
    assert.equal(debug.isNoChange(parsed.env), false);
});

test('NO_CHANGE carries the previous value forward when there is one', t => {
    const { debug } = fixture(t);
    const merged = debug.mergeLayers({ camera: 'NO_CHANGE' }, { camera: 'close-up shot' }, {});
    assert.equal(merged.camera, 'close-up shot', '有旧值就沿用');
});

/* ── 提取锁不许圈住生图（最大提速项，必须防回归）───────────── */

test('image generation happens outside the extraction lock', t => {
    const fn = source.slice(source.indexOf('async function runExtract'),
                            source.indexOf('async function generateForFloor'));
    assert.ok(fn.length > 200, '截到了 runExtract');

    const unlock = fn.indexOf('processing = false;');
    const gen = fn.indexOf('await generateForFloor(');
    assert.ok(unlock > 0, '找到解锁');
    assert.ok(gen > 0, '找到生图调用');
    /* 生图原来被圈在锁内到 finally 才解锁，下一楼的提取得干等整张图生完（几十秒），
       runPendingAutoExtract 还每 300ms 空转一次 */
    assert.ok(gen > unlock, '生图必须在解锁之后才调用');
    assert.ok(/pendingGen = \{/.test(fn), '锁内只登记参数，不直接生图');

    /* 生图失败不该再落进提取的 catch 去触发「提取重试」白烧一次提取 */
    const retry = fn.indexOf('scheduleRetry(');
    assert.ok(retry > 0 && retry < gen, 'scheduleRetry 留在提取自己的 catch 里');
});

test('automatic generation waits until the extracted prompt is injected, saved, and painted', t => {
    const fn = source.slice(source.indexOf('async function runExtract'),
                            source.indexOf('async function generateForFloor'));
    const inject = fn.indexOf('const shouldInject =');
    const save = fn.indexOf('await persistChat("自动生图前保存注入提示词")');
    const paint = fn.indexOf('await waitForUiPaint();');
    const generate = fn.indexOf('pendingGen = {');
    assert.ok(inject >= 0 && inject < save && save < paint && paint < generate,
        '注入、保存和绘制都必须先于登记自动生图');
    assert.match(fn, /if \(promptReady\) \{\s*const saved = await savedPromptMatches\(target\)/,
        '注入失败时不能越过前置步骤直接生图');
    assert.match(fn, /cfg\(\)\.autoGenerate && cfg\(\)\.enabled/,
        '自动生图开启时必须满足注入前置条件');
});

test('extraction has a watchdog so the lock cannot stay stuck', t => {
    const fn = source.slice(source.indexOf('async function runExtract'),
                            source.indexOf('async function generateForFloor'));
    assert.ok(/guard = setTimeout\(/.test(fn), '有看门狗');
    assert.ok(/if \(guard\) \{ clearTimeout\(guard\)/.test(fn), '正常结束要撤掉看门狗');
});

test('a response arriving after the watchdog cannot overwrite a newer extraction', async t => {
    const { w, debug } = fixture(t, { extEndpoint: 'https://extract.test/v1', extModel: 'model' }, [{ mes: '剧情', is_user: false, extra: {} }]);
    const timers = new Map();
    let timerId = 0;
    w.setTimeout = fn => { const id = ++timerId; timers.set(id, fn); return id; };
    w.clearTimeout = id => timers.delete(id);
    let resolveOld, calls = 0;
    w.fetch = () => {
        calls++;
        if (calls === 1) return new Promise(resolve => { resolveOld = resolve; });
        return Promise.resolve({
            ok: true, status: 200,
            text: async () => JSON.stringify({ choices: [{ message: { content: 'new prompt' } }] }),
        });
    };

    const oldRun = debug.runExtract('old request', '', { auto: false, targetIdx: 0 });
    assert.equal(timers.size, 1, '旧请求有看门狗');
    const [watchdogId, watchdog] = Array.from(timers.entries())[0];
    timers.delete(watchdogId);
    watchdog();

    await debug.runExtract('new request', '', { auto: false, targetIdx: 0 });
    assert.equal(w.document.querySelector('#sdg-preview').value, 'new prompt');
    resolveOld({
        ok: true, status: 200,
        text: async () => JSON.stringify({ choices: [{ message: { content: 'stale prompt' } }] }),
    });
    await oldRun;
    assert.equal(w.document.querySelector('#sdg-preview').value, 'new prompt', '迟到的旧结果无权覆盖新结果');
});

test('fetchWithTimeout keeps guarding while the body is read', t => {
    const fn = source.slice(source.indexOf('function fetchWithTimeout'),
                            source.indexOf('function normalizeApiBase'));
    /* 之前是 fetch(...).finally(clearTimeout)：headers 一到就撤了闸门，
       站点半途不发 body 就永久挂着 */
    assert.ok(!/\.finally\(function \(\) \{ clearTimeout\(timer\); \}\)/.test(fn),
        '不许在 fetch resolve 时就撤掉超时');
    assert.ok(!/timeoutMs < 30000/.test(fn), '不许把她填的小超时静默抬到 30 秒');
});

test('a thinking-only response produces a readable error, not raw JSON', t => {
    /* 正文空但有思考内容时，要告诉她「模型只输出了思考」，而不是甩一串原始 JSON */
    const fn = source.slice(source.indexOf('async function callSubAI'),
                            source.indexOf('function directHeaders'));
    assert.ok(/hadReasoning/.test(fn), '要识别「只有思考没有正文」这种情况');
    assert.ok(/只输出了思考内容/.test(fn), '错误消息要说人话');
    assert.ok(/finish_reason=length/.test(fn), '被截断时也要说清');
});

test('reasoning_content alone is rejected instead of being used as the generated prompt', async t => {
    const { w, debug } = fixture(t, { extEndpoint: 'https://extract.test/v1', extModel: 'thinking-model' });
    const body = JSON.stringify({ choices: [{ finish_reason: 'stop', message: { reasoning_content: 'I should draw a girl in the forest.' } }] });
    w.fetch = async () => ({ ok: true, status: 200, text: async () => body });
    await assert.rejects(debug.callSubAI('剧情正文', '', null), /模型只输出了思考内容、没给正文/);
    assert.equal(debug.parseChatResponse(JSON.parse(body)), '', '解析器只取正文，不能把思考当成提示词');
});

test('coalesced chat saves resolve every caller after one save', async t => {
    const { w, debug, ctx } = fixture(t);
    const timers = new Map();
    let id = 0, saves = 0;
    w.setTimeout = fn => { const next = ++id; timers.set(next, fn); return next; };
    w.clearTimeout = timerId => timers.delete(timerId);
    ctx.saveChat = () => { saves++; };
    const first = debug.persistChat('first change');
    const second = debug.persistChat('second change');
    assert.equal(timers.size, 1, '同帧落盘请求被合并');
    Array.from(timers.values()).forEach(fn => fn());
    assert.deepEqual(await Promise.all([first, second]), [true, true], '两个等待者都完成');
    assert.equal(saves, 1, '只调用一次 saveChat');
});

test('trimSourceText keeps long source text intact up to 9000 chars', t => {
    const { debug } = fixture(t);
    const long = '剧'.repeat(12000);
    const out = debug.trimSourceText(long);
    assert.ok(out.length > 8500, '上限是 9000 字档');
    assert.ok(out.includes('正文末尾片段'), '真超长时截断要说明');

    const normal = '剧'.repeat(7000);
    assert.equal(debug.trimSourceText(normal), normal, '没超上限就原样不动');

    /* 真截断时留下的必须是最新的尾部，不是开头 */
    const tail = '最后这句必须留着';
    const out2 = debug.trimSourceText('开头'.repeat(6000) + tail);
    assert.ok(out2.includes(tail), '保留的是末尾最新剧情');
});

/* ── 跨段落的长标记必须能变成槽（她 2026-10-12 报的：
      "头尾都有、已经生成过图了，文字形式停在楼层里半天没转成图片"）── */

/* 她截图里那条标记的真实形态：内容跨四段，中间有空行 */
const LONG_INNER = [
    'Main shot: Medium shot from a slightly low angle, composed in depth with Fang Yikai seated in the foreground.',
    'Bubble 1 (largest, POV focus): Extreme close-up of Xin Ruohe\'s piercing eyes looking downward.',
    'Bubble 2 (medium, psychological focus): Extreme close-up of the freshly slapped paper contract.',
    'Bubble 3 (small, POV focus): Extreme close-up of the console\'s LED volume meter in sharp red peaks.'
].join('\n\n');

function floorDom(w, mes) {
    /* 酒馆 messageFormatting 会把空行拆成多个段落 —— 标记就这样被切进了不同文本节点 */
    const doc = w.document;
    const mesEl = doc.createElement('div');
    mesEl.className = 'mes';
    mesEl.setAttribute('mesid', '0');
    const txt = doc.createElement('div');
    txt.className = 'mes_text';
    txt.innerHTML = mes.split('\n\n').map(s => '<p>' + s + '</p>').join('');
    mesEl.appendChild(txt);
    doc.querySelector('#chat').appendChild(mesEl);
    return txt;
}

test('per-node replacement cannot handle a marker split across paragraphs', t => {
    const { w, debug } = fixture(t);
    const el = floorDom(w, 'image###' + LONG_INNER + '###');
    /* 逐个文本节点跑正则，每个节点里只有标记的一截 → 一个槽都建不出来。
       这就是她看到的病状：标记文字赖在楼里，图没地方显示。 */
    assert.equal(debug.replaceMarkersInDom(el), 0, '复现：逐节点替换建不出槽');
    assert.equal(el.querySelectorAll('.sdg-slot').length, 0);
});

test('cross-node replacement turns the split marker into one slot', t => {
    const { w, debug } = fixture(t);
    const el = floorDom(w, 'image###' + LONG_INNER + '###');

    assert.equal(debug.replaceMarkersAcrossNodes(el), 1, '跨节点建出 1 个槽');
    assert.equal(el.querySelectorAll('.sdg-slot').length, 1);

    const tag = el.querySelector('.sdg-slot .sdg-tag').textContent;
    assert.ok(tag.includes('Main shot'), '第一段在');
    assert.ok(tag.includes('Bubble 3'), '最后一段也在（不是只截到第一段）');

    /* 标记头尾都不该再留在正文里 */
    assert.ok(!/image[#＃]{2,}/i.test(el.textContent), '正文里不该再有标记头');
});

test('cross-node replacement handles two split markers in one floor', t => {
    const { w, debug } = fixture(t);
    const el = floorDom(w, 'image###甲\n\n第二段甲###\n\n中间旁白\n\nimage###乙\n\n第二段乙###');
    assert.equal(debug.replaceMarkersAcrossNodes(el), 2, '两条都建出来');
    const tags = Array.from(el.querySelectorAll('.sdg-slot .sdg-tag')).map(x => x.textContent);
    assert.ok(tags[0].includes('甲') && tags[0].includes('第二段甲'));
    assert.ok(tags[1].includes('乙') && tags[1].includes('第二段乙'));
    assert.ok(el.textContent.includes('中间旁白'), '标记之间的正文要留着');
});

test('cross-node replacement leaves surrounding prose alone', t => {
    const { w, debug } = fixture(t);
    const el = floorDom(w, '前面的剧情\n\nimage###甲\n\n乙###\n\n后面的剧情');
    debug.replaceMarkersAcrossNodes(el);
    assert.ok(el.textContent.includes('前面的剧情'), '标记前的正文保留');
    assert.ok(el.textContent.includes('后面的剧情'), '标记后的正文保留');
});

test('cross-node replacement is a no-op when there is no marker', t => {
    const { w, debug } = fixture(t);
    const el = floorDom(w, '就是普通剧情\n\n没有任何标记');
    assert.equal(debug.replaceMarkersAcrossNodes(el), 0, '没标记就别动 DOM');
    assert.equal(el.querySelectorAll('.sdg-slot').length, 0);
    assert.ok(el.textContent.includes('普通剧情'));
});

test('markdown hashes inside the marker body do not cut it short', t => {
    const { debug } = fixture(t);
    /* 上一轮把结束符放宽成「两个以上井号」，正文里的 ## 会把标记提前截断。
       现在首尾井号必须是同一串。 */
    const got = Array.from(debug.findAllTags('image###a girl ## 还有 ### 更多 内容###'));
    assert.equal(got.length, 1);
    assert.ok(got[0].inner.includes('还有'), '内容里的 ## 不该截断标记');
});

test('renderFloorImage shows the image for a marker split across paragraphs', t => {
    const mes = 'image###' + LONG_INNER + '###';
    const msg = {
        name: 'AI', is_user: false, mes: mes,
        swipe_id: 0, swipes: [mes], swipe_info: [{ extra: {} }],
        extra: { sdg_gal: { '0': { '0': { list: ['data:image/png;base64,AAAA'], cur: 0 } } } }
    };
    const { w, debug } = fixture(t, {}, [msg]);
    const el = floorDom(w, mes);

    /* 端到端：她的实际情形 —— 标记跨段 + 图已经生成好了 */
    assert.equal(debug.renderFloorImage(0), true, '渲染成功');
    const img = el.querySelector('.sdg-slot img.sdg-img') || el.querySelector('img.sdg-img');
    assert.ok(img, '图显示出来了（之前这里什么都不做，文字就赖在楼里）');
    assert.equal(img.getAttribute('src'), 'data:image/png;base64,AAAA');
});

/* ── 旧图清理：只保留 N 天内的图 ──────────────────────────── */

/* 带时间戳的插件图片路径；age 为天数 */
function imgPath(ageDays, ch) {
    const t = Date.now() - ageDays * 86400000;
    return 'images/' + (ch || '小明') + '/sdg_' + t + '_abc123.png';
}

function galMsg(paths) {
    return {
        name: 'AI', is_user: false, mes: 'image###x###',
        swipe_id: 0, swipes: ['image###x###'], swipe_info: [{ extra: {} }],
        extra: { sdg_gal: { '0': { '0': { list: paths.slice(), cur: paths.length - 1 } } } }
    };
}

test('sdgFileTime reads the timestamp out of plugin filenames only', t => {
    const { debug } = fixture(t);
    const now = Date.now();
    assert.ok(Math.abs(debug.sdgFileTime('images/ch/sdg_' + now + '_x.png') - now) < 5, '认得出自己的图');

    /* 别人的图、用户自己传的图、没有时间戳的 —— 一律返回 0（= 永远不清） */
    [
        'images/ch/photo.png',
        'https://other.test/img/sdg_' + now + '_abc123.png',
        'images/sdg_' + now + '_abc123.png/my-photo.png',
        'images/ch/photo.png?name=sdg_' + now + '_abc123.png',
        'images/ch/sdg_' + now + '_abc123.png.backup.jpg',
        'images/ch/sdg_abc_x.png',
        'images/ch/screenshot_2024.png',
        'images/ch/sdg_123_x.png',          /* 时间戳太短，不是毫秒级 */
        'data:image/png;base64,AAAA',
        '', null, undefined
    ].forEach(p => assert.equal(debug.sdgFileTime(p), 0, '不该认: ' + p));
});

test('dropExpiredRefs removes only images older than the cutoff', t => {
    const fresh = imgPath(1), old = imgPath(30);
    const msg = galMsg([old, fresh]);
    const { debug } = fixture(t, {}, [msg]);

    const cutoff = Date.now() - 7 * 86400000;
    const dropped = Array.from(debug.dropExpiredRefs(cutoff));
    assert.equal(dropped.length, 1, '只摘掉一条');
    assert.equal(dropped[0], old);

    const rec = msg.extra.sdg_gal['0']['0'];
    assert.equal(rec.list.length, 1, '新图留着');
    assert.equal(rec.list[0], fresh);
    assert.equal(rec.cur, 0, 'cur 跟着收进有效范围');
});

test('a slot whose images all expired is removed so the button comes back', t => {
    const msg = galMsg([imgPath(30), imgPath(20)]);
    const { debug } = fixture(t, {}, [msg]);
    debug.dropExpiredRefs(Date.now() - 7 * 86400000);
    /* 槽记录整条删掉 → 楼层回到「生成图片」按钮，可以重新生成 */
    assert.equal(msg.extra.sdg_gal['0'], undefined, '空了的 swipe 分组也清掉');
});

test('dropExpiredRefs never touches images it did not create', t => {
    const mine = imgPath(30);
    const msg = galMsg([mine, 'images/小明/我自己存的图.png', 'data:image/png;base64,AAAA']);
    const { debug } = fixture(t, {}, [msg]);
    debug.dropExpiredRefs(Date.now() - 7 * 86400000);

    const list = Array.from(msg.extra.sdg_gal['0']['0'].list);
    assert.equal(list.length, 2, '只摘掉自己那张');
    assert.ok(!list.includes(mine));
    assert.ok(list.includes('images/小明/我自己存的图.png'), '别人的图不碰');
    assert.ok(list.includes('data:image/png;base64,AAAA'), '内嵌图不碰');
});

test('dropExpiredRefs mirrors the change into swipe_info', t => {
    const msg = galMsg([imgPath(30), imgPath(1)]);
    const { debug } = fixture(t, {}, [msg]);
    debug.dropExpiredRefs(Date.now() - 7 * 86400000);
    /* 不同步的话，切 swipe 回来酒馆会用 swipe_info 把旧的一堆引用again盖回来 */
    const mirrored = msg.swipe_info[0].extra.sdg_gal;
    assert.ok(mirrored, 'swipe_info 里有镜像');
    assert.equal(mirrored['0']['0'].list.length, 1, '镜像也是清理后的状态');
});

test('expired references are removed from every swipe snapshot and cannot be restored later', t => {
    const old = imgPath(30), fresh = imgPath(1);
    const msg = galMsg([old, fresh]);
    msg.swipe_info.push({ extra: { sdg_gal: {
        '0': { '0': { list: [old], cur: 0 } },
        '1': { '0': { list: [old], cur: 0 } },
    } } });
    const { debug } = fixture(t, {}, [msg]);
    debug.dropExpiredRefs(Date.now() - 7 * 86400000);
    assert.equal(msg.swipe_info[0].extra.sdg_gal['0']['0'].list[0], fresh, '当前快照保留新图');
    assert.equal(msg.swipe_info[1].extra.sdg_gal['0'], undefined, '另一条 swipe 的过期图也摘掉');
    msg.extra = JSON.parse(JSON.stringify(msg.swipe_info[1].extra));
    msg.swipe_id = 1;
    debug.restoreSwipeExtra(msg);
    assert.ok(!msg.extra.sdg_gal || !msg.extra.sdg_gal['0'], '恢复快照不会让过期图复活');
});

test('cleanupOldImages does nothing when 保留张数 is 0', async t => {
    const msg = galMsg([imgPath(300)]);
    const { w, debug, ctx } = fixture(t, { imageKeepCount: 0 }, [msg]);
    let calls = 0;
    w.fetch = () => { calls++; return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) }); };
    ctx.getRequestHeaders = () => ({});

    assert.equal(await debug.cleanupOldImages(true), 0, '0 = 不清理');
    assert.equal(calls, 0, '一个请求都不该发');
    assert.equal(msg.extra.sdg_gal['0']['0'].list.length, 1, '引用也不碰');
});

test('cleanupOldImages keeps only the newest N server files and deletes the rest', async t => {
    const { w, debug, ctx, settings } = fixture(t, { imageKeepCount: 2 }, []);
    const now = Date.now();
    const names = [
        'sdg_' + (now - 3 * 86400000) + '_oldest.png',
        'sdg_' + (now - 2 * 86400000) + '_older.png',
        'sdg_' + (now - 86400000) + '_fresh.png',
        'sdg_' + now + '_newest.png',
        '别人的图.png',
        'my_backup_sdg_' + (now - 4 * 86400000) + '_abc123.png',
    ];
    const deleted = [];
    ctx.getRequestHeaders = () => ({});
    w.fetch = (url, opt) => {
        const body = opt && opt.body ? JSON.parse(opt.body) : {};
        if (String(url).includes('/api/images/folders')) return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(['小明']) });
        if (String(url).includes('/api/images/list')) return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(names) });
        if (String(url).includes('/api/images/delete')) { deleted.push(body.path); return Promise.resolve({ ok: true, status: 200 }); }
        return Promise.resolve({ ok: false, status: 404 });
    };

    const killed = await debug.cleanupOldImages(true);
    assert.equal(killed, 2, '4 张自己的图只留最新 2 张，删 2 张；别人的图不碰');
    assert.deepEqual(deleted.sort(), ['user/images/小明/' + names[0], 'user/images/小明/' + names[1]].sort(), '路径和上传返回的一致（user/images/<目录>/<文件>）');
    assert.equal(settings.imageKeepCutoff, now - 86400000, '分界线 = 第 N 新那张的时间戳');
    assert.ok(settings.imageCleanAt > 0, '记下清理时间，用于节流');
});

test('cleanupOldImages throttles itself unless forced', async t => {
    const { w, debug, ctx } = fixture(t, { imageKeepCount: 200, imageCleanAt: Date.now() }, []);
    let calls = 0;
    ctx.getRequestHeaders = () => ({});
    w.fetch = () => { calls++; return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) }); };

    assert.equal(await debug.cleanupOldImages(false), 0, '刚清理过就跳过');
    assert.equal(calls, 0, '不发请求');
});

test('cleanup throttle skips the server scan but still drops over-limit refs in the newly opened chat', async t => {
    const msg = galMsg([imgPath(30)]);
    const { w, debug, ctx } = fixture(t, { imageKeepCount: 200, imageCleanAt: Date.now(), imageKeepCutoff: Date.now() - 86400000 }, [msg]);
    let calls = 0;
    ctx.getRequestHeaders = () => ({});
    w.fetch = () => { calls++; return Promise.resolve({ ok: true, status: 200, json: async () => [] }); };
    assert.equal(await debug.cleanupOldImages(false), 0, '服务器扫描仍受节流');
    assert.equal(calls, 0, '没有扫描服务器目录');
    assert.equal(msg.extra.sdg_gal['0'], undefined, '当前聊天中比分界线旧的引用仍然被摘掉');
});

test('a 404 from the delete endpoint still counts as cleaned', async t => {
    const { w, debug, ctx } = fixture(t, { imageKeepCount: 1 }, []);
    const now = Date.now();
    const oldName = 'sdg_' + (now - 30 * 86400000) + '_gone.png', newName = 'sdg_' + now + '_keep.png';
    ctx.getRequestHeaders = () => ({});
    w.fetch = (url) => {
        if (String(url).includes('/folders')) return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(['小明']) });
        if (String(url).includes('/list')) return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([oldName, newName]) });
        /* 文件本来就没了 */
        return Promise.resolve({ ok: false, status: 404 });
    };
    assert.equal(await debug.cleanupOldImages(true), 1, '文件早就不在也算清掉，不要反复重试');
});

test('整段提取保留站点分成多个内容块返回的全部正文', async t => {
    const mes = '车站告别，上车，过桥，夜里抵达。';
    const { w, debug } = fixture(t, {
        extEndpoint: 'https://mock.test/v1', extModel: 'demo', extProxy: false, layered: false
    }, [msgWithSwipes(mes)]);
    const content = [
        { type: 'thinking', thinking: 'internal' }, { type: 'text', text: 'At the station.' },
        'On the train.', { type: 'tool_use', text: 'tool metadata' },
        { text: 'Across the bridge.' }, { type: 'output_text', text: 'Arrival at night.' }
    ];
    w.fetch = async () => ({ ok: true, text: async () => JSON.stringify({ content, stop_reason: 'end_turn' }) });
    await debug.runExtract(mes, '', { targetIdx: 0 });
    assert.equal(w.document.querySelector('#sdg-preview').value, 'At the station.\nOn the train.\nAcross the bridge.\nArrival at night.');
    assert.equal(w.document.querySelector('#sdg-status').textContent, '提取完成');
});

test('提取用完输出额度时保留部分正文并在面板标出截断', async t => {
    const mes = '列车已经抵达。';
    const { w, debug } = fixture(t, {
        extEndpoint: 'https://mock.test/v1', extModel: 'demo', extProxy: false, layered: false,
    }, [msgWithSwipes(mes)]);
    const partial = 'On the platform';
    for (const response of [
        { choices: [{ message: { content: partial }, finish_reason: 'length' }] },
        { content: [{ type: 'text', text: partial }], stop_reason: 'max_tokens' },
    ]) {
        w.fetch = async () => ({ ok: true, text: async () => JSON.stringify(response) });
        await debug.runExtract(mes, '', { targetIdx: 0 });
        assert.equal(w.document.querySelector('#sdg-preview').value, partial);
        assert.match(w.document.querySelector('#sdg-status').textContent, /输出上限/);
    }
});

test('直连提取保留分段正文和结束原因，详情只显示当前请求的统计与分层正文', async t => {
    const mes = '剧情开头'.repeat(2300) + '最后一格。';
    const { w, debug } = fixture(t, {
        sdgBuiltinSeeded17: true, extEndpoint: 'https://extract.test/v1', extModel: 'model-a',
        extProxy: false, extKey: 'private-key', layered: true, extRules: '分四格。', extAnchors: '角色外貌',
    }, [msgWithSwipes(mes)]);
    const first = '<camera>Wide.</camera>';
    const last = '<pose>Waving.</pose>';
    const calls = [];
    w.fetch = async (url, options) => {
        calls.push({ url, body: JSON.parse(options.body) });
        return { ok: true, text: async () => JSON.stringify({
            model: 'model-b', choices: [{ message: { content: first }, finish_reason: 'stop' }],
            responseContent: { parts: [{ text: 'internal', thought: true }, { text: first }, { text: last }] },
            usage: { prompt_tokens: 1234, completion_tokens: 52 },
        }) };
    };
    await debug.runExtract(mes, '', { targetIdx: 0 });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://extract.test/v1/chat/completions');
    const body = calls[0].body;
    assert.deepEqual(Object.keys(body).sort(), ['messages', 'model', 'stream', 'temperature']);
    assert.equal(body.model, 'model-a');
    assert.equal(body.stream, false);
    const prompt = body.messages[1].content;
    for (const part of ['分四格。', '角色外貌', '最后一格。', '<camera>', '<pose>']) assert.ok(prompt.includes(part));
    const $ = sel => w.document.querySelector(sel);
    assert.equal($('#sdg-preview').value, 'Wide. Waving.');
    $('.sdg-grip[data-target="sdg-preview"]').click();
    const details = $('.sdg-extract-info').textContent;
    for (const item of ['model-a', 'model-b', 'stop', '9000', '1234', '52', '空白层']) assert.ok(details.includes(item));
    assert.doesNotMatch(details, /private-key|internal|剧情开头|角色外貌|分四格/);
    assert.equal($('.sdg-extract-original div').textContent, first + '\n' + last);
});

test('直连站点返回流式片段时，等整条正文到齐再交给分层解析，漏尾时提示中断', async t => {
    const { w, debug } = fixture(t, { sdgBuiltinSeeded17: true, extEndpoint: 'https://extract.test', extModel: 'model' });
    const chunks = ['<came', 'ra>Panel 1 ', 'and Panel 4.</camera>'].map(content =>
        'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }));
    w.fetch = async () => ({ ok: true, text: async () => chunks.join('\n\n') });
    await assert.rejects(debug.callSubAI('场景'), /中断/);
    chunks.push('data: {"choices":[{"delta":{},"finish_reason":"length"}]}', 'data: [DONE]');
    const info = {};
    assert.equal(await debug.callSubAI('场景', '', null, info), '<camera>Panel 1 and Panel 4.</camera>');
    assert.equal(info.outputLimited, true);
});

test('连续分层提取区分送去参考的旧层和实际沿用的旧层', async t => {
    const mes = '同一座车站，列车已经出发。';
    const { w, debug } = fixture(t, {
        sdgBuiltinSeeded17: true, extEndpoint: 'https://extract.test/v1', extModel: 'model', layered: true,
    }, [msgWithSwipes(mes)]);
    const sent = [];
    w.fetch = async (url, options) => {
        sent.push(JSON.parse(options.body).messages[1].content);
        const content = sent.length === 1
            ? '<env>Station.</env><mood>Sunrise.</mood><outfit>Coat.</outfit>'
            : '<env>NO_CHANGE</env><mood>Cloudy.</mood><outfit>NO_CHANGE</outfit>';
        return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content } }] }) };
    };
    await debug.runExtract(mes, '', { targetIdx: 0 });
    await debug.runExtract(mes, '', { targetIdx: 0 });
    assert.doesNotMatch(sent[0], /Station\./);
    assert.match(sent[1], /Station\.[\s\S]+Sunrise\.[\s\S]+Coat\./);
    const $ = sel => w.document.querySelector(sel);
    assert.equal($('#sdg-preview').value, 'Station. Cloudy. Coat.');
    $('.sdg-grip[data-target="sdg-preview"]').click();
    const report = $('.sdg-extract-stats').textContent;
    assert.match(report, /发送时参考\s+环境、氛围、服装/);
    assert.match(report, /沿用旧值\s+环境、服装/);
});
