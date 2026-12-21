/*
 * 角色绑定回归（v1.8.38）
 *  · 画风 / 公共块 / 角色锚点 / 提取规则 可以跟角色卡绑定；站点有专用预设时优先使用
 *  · 没绑定的卡什么都不动；临时手动换掉的，下次切聊天按绑定切回来
 *  · 绑定的某一项被删掉时跳过那一项，其余照切；群聊（酒馆不给角色）不参与
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

const plain = value => JSON.parse(JSON.stringify(value));
const pick = (obj, keys) => plain(Object.fromEntries(keys.map(key => [key, obj[key]])));

function seed() {
    return {
        sdgBuiltinSeeded17: true,
        stylesJson: JSON.stringify([
            { id: 's_default', name: '默认画风', value: '{Description}', common: '' },
            { id: 's_fang', name: '方某某画风', value: 'ink wash, {Description}', common: '' },
            { id: 's_li', name: '李某某画风', value: 'oil painting, {Description}', common: '' },
        ]),
        styleId: 's_default',
        commonsJson: JSON.stringify([
            { id: 'c_general', name: '通用公共块', value: 'general common' },
            { id: 'c_fang', name: '方某某公共块', value: 'fang common' },
        ]),
        commonId: 'c_general',
        anchorsJson: JSON.stringify([
            { id: 'a_default', name: '默认锚点', text: 'default anchor' },
            { id: 'a_fang', name: '方某某锚点', text: 'fang anchor' },
        ]),
        anchorsId: 'a_default',
        rulesJson: JSON.stringify([
            { id: 'r_default', name: '常规', text: 'general rule' },
            { id: 'r_fang', name: '方某某提取', text: 'fang rule' },
            { id: 'r_empty', name: '空规则', text: '' },
        ]),
        rulesId: 'r_default',
    };
}
const FANG_BIND = { name: '方某某', style: 's_fang', common: 'c_fang', anchors: 'a_fang' };

function fixture(t, overrides = {}) {
    const dom = new JSDOM('<!doctype html><body><div id="extensions_settings"></div><div id="chat"></div></body>', {
        url: 'https://tavern.test/', runScripts: 'outside-only', virtualConsole: new VirtualConsole().on('jsdomError', error => { throw error; }),
    });
    t.after(() => dom.window.close());
    const w = dom.window;
    const tasks = [], handlers = {};
    w.setTimeout = (fn, ms) => (tasks.push({ fn, ms }), tasks.length);
    w.clearTimeout = () => {};
    let saves = 0;
    const settings = Object.assign(seed(), overrides);
    const context = {
        chat: [], extensionSettings: { 'st-drawgen': settings },
        saveSettingsDebounced() {}, saveSettings() { saves++; }, saveChat() {},
        characterId: 0,
        characters: [{ name: '方某某', avatar: 'fang.png' }, { name: '李某某', avatar: 'li.png' }],
        event_types: { CHAT_CHANGED: 'CHAT_CHANGED', APP_READY: 'APP_READY' },
        eventSource: { on(name, handler) { (handlers[name] = handlers[name] || []).push(handler); } },
    };
    w.SillyTavern = { getContext: () => context };
    w.eval(source);
    tasks.shift().fn();   /* waitAndInit 排的第一个任务 = init，面板在这里创建 */
    const q = sel => w.document.querySelector(sel);
    const emit = name => { for (const handler of handlers[name] || []) handler(); };
    return {
        w, ctx: context, settings, tasks, q, debug: w.__sdgDebug, saveCount: () => saves,
        openChat: () => emit('CHAT_CHANGED'),
        appReady: () => emit('APP_READY'),
        /* 跑掉插件排在 ms 毫秒后的那些任务（虚拟时钟，不真等） */
        runTimers(ms) { for (const task of Array.from(tasks)) if (task.ms === ms && tasks.splice(tasks.indexOf(task), 1)) task.fn(); },
        choose(sel, value) { const el = q(sel); el.value = value; el.dispatchEvent(new w.Event('change', { bubbles: true })); },
        /* 当前生效的三项（扁平字段 = 下游生图 / 提取真正读的那份） */
        active() {
            const style = JSON.parse(settings.stylesJson).find(p => p.id === settings.styleId);
            return { style: settings.styleId, genStyle: settings.genStyle, styleCommon: style.common, commonId: settings.commonId,
                anchors: settings.anchorsId, extAnchors: settings.extAnchors };
        },
        info() { const el = q('#sdg-cardbind-info'); return el ? el.textContent : ''; },
        status() { const el = q('#sdg-status'); return el ? el.textContent : ''; },
    };
}

const FANG_SET = { style: 's_fang', styleCommon: 'c_fang', anchors: 'a_fang' };

test('面板里有「角色绑定」折叠栏：默认收起，不重复 id', t => {
    const f = fixture(t);
    const fold = f.q('#sdg-panel details.sdg-fold[data-fold="cardbind"]');
    assert.ok(fold, '有这个折叠栏');
    assert.equal(fold.open, false, '默认收起');
    assert.match(fold.querySelector('summary').textContent, /角色绑定/);
    assert.ok(f.q('#sdg-cardbind-save') && f.q('#sdg-cardbind-clear'), '有绑定、解除两个按钮');
    const ids = Array.from(f.w.document.querySelectorAll('#sdg-panel [id]')).map(el => el.id);
    assert.equal(new Set(ids).size, ids.length, '面板里没有重复的 id');
    assert.match(f.info(), /「方某某」还没绑定/);
    assert.equal(f.active().style, 's_default', 'init 本身不切，留给启动后那一遍');
});

test('切到绑定了的卡：画风、公共块、角色锚点自动切过去，面板跟着刷新', t => {
    const f = fixture(t, { cardBinds: { 'fang.png': FANG_BIND } });
    assert.deepEqual(pick(f.active(), ['style', 'anchors']), { style: 's_default', anchors: 'a_default' }, '打开前还是原来那一套');

    f.openChat();

    assert.deepEqual(f.active(), Object.assign({ genStyle: 'ink wash, {Description}', commonId: 'c_fang', extAnchors: 'fang anchor' }, FANG_SET),
        '三项都切到了方某某那一套');
    assert.equal(f.q('#sdg-style').value, 's_fang', '画风下拉显示方某某画风');
    assert.equal(f.q('#sdg-gen-style').value, 'ink wash, {Description}', '画风模板框跟着换');
    assert.equal(f.q('#sdg-style-common').value, 'c_fang', '挂公共块显示方某某公共块');
    assert.equal(f.q('#sdg-common').value, 'c_fang', '公共块编辑区显示方某某公共块');
    assert.equal(f.q('#sdg-anch-p').value, 'a_fang', '锚点下拉显示方某某锚点');
    assert.match(f.status(), /^已按「方某某」的绑定切换：画风「方某某画风」、公共块「方某某公共块」、锚点「方某某锚点」$/);
    assert.match(f.info(), /^「方某某」已绑定：画风「方某某画风」· 公共块「方某某公共块」· 锚点「方某某锚点」· 提取规则「未绑定」$/);
    assert.equal(f.settings.rulesId, 'r_default');
    assert.deepEqual(plain(f.settings.cardBinds['fang.png']), FANG_BIND);
});

test('已经切好的再切一次聊天：不重复写盘、不刷状态', t => {
    const f = fixture(t, { cardBinds: { 'fang.png': FANG_BIND } });
    f.openChat();
    const saves = f.saveCount();
    f.q('#sdg-status').textContent = '其它提示';

    f.openChat();

    assert.equal(f.saveCount(), saves, '没有新的同步保存');
    assert.equal(f.status(), '其它提示', '本来就一致时不动状态条');
    assert.deepEqual(pick(f.active(), ['style', 'styleCommon', 'anchors']), FANG_SET);
});

test('没绑定的卡什么都不动', t => {
    const f = fixture(t, { cardBinds: { 'fang.png': FANG_BIND } });
    f.ctx.characterId = 1;                       /* 李某某，没有绑定 */
    const before = f.active(), saves = f.saveCount();
    f.openChat();
    assert.deepEqual(f.active(), before);
    assert.equal(f.saveCount(), saves);
    assert.match(f.info(), /^「李某某」还没绑定/);
    assert.equal(f.q('#sdg-cardbind-clear').disabled, true, '没绑定时「解除绑定」是灰的');
    assert.equal(f.q('#sdg-cardbind-save').disabled, false);
});

test('临时手动换成别的，下次切聊天按绑定切回来', t => {
    const f = fixture(t, { cardBinds: { 'fang.png': FANG_BIND } });
    f.openChat();
    f.choose('#sdg-style', 's_default');         /* 聊天途中手动换成默认画风 */
    f.choose('#sdg-anch-p', 'a_default');
    assert.deepEqual(pick(f.active(), ['style', 'anchors']), { style: 's_default', anchors: 'a_default' });

    f.openChat();

    assert.deepEqual(pick(f.active(), ['style', 'styleCommon', 'anchors']), FANG_SET);
});

test('在一张卡上点「绑定到当前角色卡」记下当时的四项；点「解除绑定」删掉', t => {
    const f = fixture(t);
    f.ctx.characterId = 1;                       /* 李某某 */
    f.choose('#sdg-style', 's_li');
    f.choose('#sdg-style-common', 'c_general');
    f.choose('#sdg-anch-p', 'a_fang');
    f.choose('#sdg-rules-p', 'r_fang');
    assert.equal(f.q('#sdg-cardbind-rules').value, 'r_fang');
    assert.equal(f.q('#sdg-cardbind-clear').disabled, true);

    f.q('#sdg-cardbind-save').click();

    assert.deepEqual(plain(f.settings.cardBinds), { 'li.png': { name: '李某某', style: 's_li', common: 'c_general', anchors: 'a_fang', rules: 'r_fang' } });
    assert.match(f.info(), /^「李某某」已绑定：画风「李某某画风」· 公共块「通用公共块」· 锚点「方某某锚点」· 提取规则「方某某提取」$/);
    assert.equal(f.q('#sdg-cardbind-clear').disabled, false);
    /* 绑定之后手动换掉，再切聊天：回到绑定的那一套 */
    f.choose('#sdg-style', 's_default');
    f.choose('#sdg-anch-p', 'a_default');
    f.choose('#sdg-rules-p', 'r_default');
    f.openChat();
    assert.deepEqual(pick(f.active(), ['style', 'styleCommon', 'commonId', 'anchors']), { style: 's_li', styleCommon: 'c_general', commonId: 'c_general', anchors: 'a_fang' });
    assert.equal(f.q('#sdg-rules-p').value, 'r_fang');
    assert.equal(f.q('#sdg-rules').value, 'fang rule');
    assert.equal(f.settings.extRules, 'fang rule');

    f.q('#sdg-cardbind-clear').click();

    assert.deepEqual(plain(f.settings.cardBinds), {});
    f.choose('#sdg-rules-p', 'r_default');
    f.openChat();
    assert.equal(f.settings.rulesId, 'r_default');
    assert.deepEqual(pick(f.active(), ['style', 'anchors']), { style: 's_li', anchors: 'a_fang' }, '解除绑定后现在的选择保持不动');
    assert.match(f.info(), /^「李某某」还没绑定/);
});

test('绑定的画风被删掉：画风和它上面的公共块都不动，锚点照切', t => {
    const f = fixture(t, { cardBinds: { 'fang.png': { name: '方某某', style: 's_gone', common: 'c_fang', anchors: 'a_fang' } } });
    f.openChat();
    assert.deepEqual(pick(f.active(), ['style', 'styleCommon', 'commonId', 'anchors']), { style: 's_default', styleCommon: '', commonId: 'c_general', anchors: 'a_fang' });
    assert.equal(f.status(), '已按「方某某」的绑定切换：锚点「方某某锚点」');
    assert.match(f.info(), /画风「已删除」/);
});

test('绑定的公共块被删掉：画风照切，公共块保持画风自己挂的那份', t => {
    const f = fixture(t, { cardBinds: { 'fang.png': { name: '方某某', style: 's_fang', common: 'c_gone', anchors: 'a_fang' } } });
    f.openChat();
    assert.deepEqual(pick(f.active(), ['style', 'styleCommon', 'commonId', 'anchors']), { style: 's_fang', styleCommon: '', commonId: 'c_general', anchors: 'a_fang' });
    assert.match(f.info(), /公共块「已删除」/);
});

test('绑定时不挂公共块的卡：切过去后挂公共块是「不挂」', t => {
    const f = fixture(t, { cardBinds: { 'fang.png': { name: '方某某', style: 's_fang', common: '', anchors: 'a_fang' } } });
    /* 这张画风被别的卡挂了公共块 */
    f.settings.stylesJson = JSON.stringify(JSON.parse(f.settings.stylesJson).map(p => p.id === 's_fang' ? Object.assign(p, { common: 'c_general' }) : p));
    f.openChat();
    assert.deepEqual(pick(f.active(), ['style', 'styleCommon', 'commonId']), { style: 's_fang', styleCommon: '', commonId: 'c_general' });
    assert.equal(f.q('#sdg-style-common').value, '');
    assert.match(f.info(), /公共块「不挂」/);
});

test('群聊没有单张卡：不自动切，按钮是灰的，也绑不了', t => {
    const f = fixture(t, { cardBinds: { 'fang.png': FANG_BIND } });
    f.ctx.characterId = undefined; f.ctx.groupId = 'group1';
    const before = f.active(), saves = f.saveCount();
    f.openChat();
    assert.deepEqual(f.active(), before);
    assert.equal(f.saveCount(), saves);
    assert.match(f.info(), /^现在不是单个角色的聊天/);
    assert.equal(f.q('#sdg-cardbind-save').disabled, true);
    assert.equal(f.q('#sdg-cardbind-rules').disabled, true);
    assert.equal(f.q('#sdg-cardbind-clear').disabled, true);

    f.debug.bindCard();                          /* 就算按钮的事件硬来一下，也不该存 */

    assert.deepEqual(plain(f.settings.cardBinds), { 'fang.png': FANG_BIND });
    assert.match(f.status(), /没有可以绑定的角色卡/);
});

test('设置里的绑定数据坏了：当空的用，不报错', t => {
    const f = fixture(t, { cardBinds: 'not-an-object' });
    assert.deepEqual(plain(f.settings.cardBinds), {});
    f.openChat();
    assert.equal(f.active().style, 's_default');
});

test('刚加载插件时聊天已经开着：启动后那一遍就按绑定切好，不用等切聊天', t => {
    const f = fixture(t, { cardBinds: { 'fang.png': FANG_BIND } });
    assert.equal(f.active().style, 's_default');

    f.runTimers(800);                            /* init() 排的那一遍 */

    assert.deepEqual(pick(f.active(), ['style', 'styleCommon', 'anchors']), FANG_SET);
});

test('酒馆发 APP_READY 时也按绑定切好', t => {
    const f = fixture(t, { cardBinds: { 'fang.png': FANG_BIND } });
    f.appReady();

    f.runTimers(500);                            /* APP_READY 之后排的那一遍 */

    assert.deepEqual(pick(f.active(), ['style', 'styleCommon', 'anchors']), FANG_SET);
});

test('打开面板时会刷新绑定信息（角色改了名也跟着显示新名字）', t => {
    const f = fixture(t, { cardBinds: { 'fang.png': FANG_BIND } });
    f.ctx.characters[0].name = '方某某·改';
    assert.match(f.info(), /「方某某」已绑定/, '面板没重开之前还是旧名字');

    f.q('#sdg-ball').dispatchEvent(new f.w.Event('pointerdown'));   /* 点一下悬浮球：按下 */
    f.q('#sdg-ball').dispatchEvent(new f.w.Event('pointerup'));     /* 抬起 */
    f.runTimers(450);                                             /* 等这次点按收尾 */

    assert.ok(f.q('#sdg-panel').classList.contains('show'), '面板打开了');
    assert.match(f.info(), /^「方某某·改」已绑定/);
});

test('角色绑定里的提取规则点绑定后生效，未保存的选择不串到另一张卡', t => {
    const f = fixture(t, { cardBinds: { 'fang.png': FANG_BIND } });
    f.openChat();
    const before = f.saveCount();
    f.choose('#sdg-cardbind-rules', 'r_fang');
    assert.equal(f.settings.extRules, 'general rule');
    assert.equal(f.settings.cardBinds['fang.png'].rules, undefined);
    assert.equal(f.saveCount(), before);
    f.ctx.characterId = 1;
    f.openChat();
    assert.equal(f.q('#sdg-cardbind-rules').value, 'r_default');
    f.ctx.characterId = 0;
    f.openChat();
    f.choose('#sdg-cardbind-rules', 'r_fang');
    f.q('#sdg-cardbind-save').click();
    assert.deepEqual(plain(f.settings.cardBinds['fang.png']), { ...FANG_BIND, rules: 'r_fang' });
    assert.equal(f.settings.extRules, 'fang rule');
    assert.equal(f.q('#sdg-rules-p').value, 'r_fang');
    assert.match(f.info(), /提取规则「方某某提取」/);
    f.choose('#sdg-rules-p', 'r_default');
    const reloaded = fixture(t, plain(f.settings));
    reloaded.runTimers(800);
    assert.equal(reloaded.settings.extRules, 'fang rule');
    assert.equal(reloaded.q('#sdg-cardbind-rules').value, 'r_fang');
    const saves = reloaded.saveCount();
    reloaded.openChat();
    assert.equal(reloaded.saveCount(), saves);
});

test('角色按编号绑定提取规则，改名仍生效，删除后跳过，空规则清掉上张卡的正文', t => {
    const f = fixture(t, { cardBinds: {
        'fang.png': { ...FANG_BIND, rules: 'r_fang' },
        'li.png': { name: '李某某', style: 's_li', anchors: 'a_default', common: '', rules: 'r_empty' },
    } });
    f.openChat();
    f.w.prompt = () => '改名后的规则';
    f.q('.sdg-p-ren[data-k=rules]').click();
    assert.match(f.info(), /提取规则「改名后的规则」/);
    f.ctx.characterId = 1;
    f.openChat();
    assert.equal(f.settings.extRules, '');
    assert.equal(f.q('#sdg-rules').value, '');
    f.ctx.characterId = 0;
    f.openChat();
    assert.equal(f.settings.extRules, 'fang rule');
    f.w.confirm = () => true;
    f.q('.sdg-p-del[data-k=rules]').click();
    assert.match(f.info(), /提取规则「已删除」/);
    f.choose('#sdg-rules-p', 'r_empty');
    f.choose('#sdg-anch-p', 'a_default');
    f.openChat();
    assert.equal(f.settings.rulesId, 'r_empty');
    assert.equal(f.settings.extRules, '');
    assert.equal(f.settings.anchorsId, 'a_fang');
});
