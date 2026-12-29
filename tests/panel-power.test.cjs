/*
 * 顶栏开关回归
 *  · 顶栏右侧：插件圆形滑块 · 小鸡悬浮球按钮（隐藏时有斜线）· 日夜图标 · ✕ 关闭
 *  · 点击切换、保存状态，生图页不重复放置总开关和悬浮球开关
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

function fixture(t, settings) {
    const dom = new JSDOM('<!doctype html><body><div id="extensions_settings"></div><div id="chat"></div><textarea id="send_textarea"></textarea></body>', {
        url: 'https://tavern.test/', runScripts: 'outside-only', virtualConsole: new VirtualConsole().on('jsdomError', error => { throw error; }),
    });
    t.after(() => dom.window.close());
    const w = dom.window;
    const tasks = [];
    w.setTimeout = fn => (tasks.push(fn), tasks.length);
    w.clearTimeout = () => {};
    const context = { chat: [], extensionSettings: { 'st-drawgen': settings || {} }, saveSettingsDebounced() {}, saveChat() {} };
    w.SillyTavern = { getContext: () => context };
    w.eval(source);
    tasks.shift()();   /* waitAndInit 排的任务 = init，面板在这里创建 */
    return { w, settings: context.extensionSettings['st-drawgen'] };
}

test('页签左提取右生图，首次打开提取，已有选择在重开时恢复', t => {
    const { w, settings } = fixture(t);
    const d = w.document;
    const tabs = Array.from(d.querySelectorAll('.sdg-tab'));
    assert.deepEqual(tabs.map(b => b.dataset.tab), ['ext', 'gen']);
    assert.equal(d.querySelector('.sdg-pane.on').id, 'sdg-pane-ext');
    tabs[1].click();
    assert.equal(settings.tab, 'gen');
    assert.equal(d.querySelector('.sdg-pane.on').id, tabs[1].getAttribute('aria-controls'));

    const saved = fixture(t, { tab: 'gen' }).w.document;
    assert.equal(saved.querySelector('.sdg-tab[aria-pressed="true"]').dataset.tab, 'gen');
    assert.equal(saved.querySelector('.sdg-pane.on').id, 'sdg-pane-gen');
});

test('顶栏插件开关（圆形滑块）：默认在开位，点一下变关并落盘，再点回来', t => {
    const f = fixture(t, { enabled: true });
    const btn = f.w.document.querySelector('#sdg-power');
    assert.ok(btn, '顶栏有插件开关（圆形滑块）');
    assert.equal(btn.classList.contains('sdg-topswitch'), true, '是圆形滑块样式');
    assert.equal(btn.checked, true, '开着时滑块在开位');
    btn.click();
    assert.equal(f.settings.enabled, false, '点击后落盘为关');
    assert.equal(btn.checked, false);
    btn.click();
    assert.equal(f.settings.enabled, true, '再点一下开回来');
    assert.equal(btn.checked, true);
});

test('顶栏悬浮球按钮（小鸡）：点一下隐藏并变暗，再点恢复', t => {
    const f = fixture(t, { showBall: true });
    const d = f.w.document;
    const ball = d.querySelector('#sdg-ball');
    const btn = d.querySelector('#sdg-ball-toggle');
    assert.ok(ball, '悬浮球已创建');
    assert.ok(btn, '顶栏有悬浮球按钮');
    assert.ok(btn.querySelector('.sdg-chick'), '悬浮球开关使用画室小鸡');
    assert.ok(btn.getAttribute('aria-label'), '图标按钮有可访问名称');
    assert.ok(!btn.classList.contains('sdg-ball-off'), '开着时图标正常');
    assert.notEqual(ball.style.display, 'none');

    btn.click();
    assert.equal(f.settings.showBall, false, '落盘');
    assert.equal(ball.style.display, 'none', '悬浮球隐藏');
    assert.ok(btn.classList.contains('sdg-ball-off'), '图标变暗');
    assert.match(btn.title, /已隐藏/);

    btn.click();
    assert.equal(f.settings.showBall, true);
    assert.notEqual(ball.style.display, 'none', '悬浮球恢复显示');
    assert.ok(!btn.classList.contains('sdg-ball-off'), '图标恢复');
});

test('插件列表、面板、抽屉和悬浮球显示同一画室名', t => {
    const { w } = fixture(t);
    const d = w.document;
    const name = require('../manifest.json').display_name;
    assert.equal(name, '咕叽画室');
    assert.ok(d.querySelector('.sdg-wordmark').textContent.startsWith(name));
    assert.equal(d.querySelector('.sdg-wordmark small').textContent, 'v' + require('../manifest.json').version);
    assert.deepEqual(Array.from(d.querySelectorAll('#sdg-panel-head input, #sdg-panel-head button'), el => el.id),
        ['sdg-power', 'sdg-ball-toggle', 'sdg-theme', 'sdg-panel-close']);
    assert.ok(d.querySelector('.sdgd-brand').textContent.startsWith(name));
    assert.equal(d.querySelector('#sdg-ball').title, name);
    assert.equal(d.querySelector('#sdg-enabled, #sdg-show-ball'), null);
});

test('生图连接区四行使用短标签和图标，提取站点保留原标签', t => {
    const d = fixture(t).w.document;
    const labels = d.querySelectorAll('#sdg-pane-gen .sdg-connections .sdg-field > label');
    assert.deepEqual(Array.from(labels, label => [label.textContent, label.querySelector('use')?.getAttribute('href')]), [
        ['站点', '#sdg-g-site'], ['地址', '#sdg-g-link'], ['Key', '#sdg-g-key'], ['模型', '#sdg-g-model'],
    ]);
    assert.equal(d.getElementById('sdg-gen-key').type, 'password');
    assert.equal(d.getElementById('sdg-ext-endpoint').previousElementSibling.textContent, 'API 地址');
    assert.equal(d.getElementById('sdg-ext-key').previousElementSibling.textContent, 'API Key');
});

test('画室图标可解析，日夜主题同时传给楼层工具、抽屉和预览', t => {
    const { w } = fixture(t, { theme: 'night' });
    const d = w.document;
    const iconOf = selector => d.querySelector(selector + ' use').getAttribute('href');
    for (const selector of ['#sdg-ball', '#sdgd-root .sdgd-brand', '#sdg-panel-head .sdg-title']) {
        assert.ok(d.querySelector(selector + ' .sdg-chick'), selector);
    }
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'icon.png')));
    for (const use of d.querySelectorAll('svg.sdg-glyph use')) {
        const symbol = d.getElementById(use.getAttribute('href').slice(1));
        assert.ok(symbol && symbol.querySelector('path'), use.outerHTML);
    }
    d.querySelector('#sdg-theme').click();
    assert.equal(d.documentElement.dataset.sdgTheme, 'day');
    assert.equal(iconOf('#sdg-theme'), '#sdg-g-moon', '日版显示月亮，点击切换夜版');
    d.querySelector('#sdg-theme').click();
    assert.equal(d.documentElement.dataset.sdgTheme, 'night');
    assert.equal(iconOf('#sdg-theme'), '#sdg-g-sun', '夜版显示太阳，点击切换日版');
});

test('生图页先排自动化开关，再排插图位置和判断规则，最后是两列数字输入框', t => {
    const pane = fixture(t).w.document.querySelector('#sdg-pane-gen');
    const switches = Array.from(pane.querySelectorAll('label.sdg-chk input'), input => input.id);
    assert.deepEqual(switches, [
        'sdg-nsfw-judge', 'sdg-auto-extract', 'sdg-auto-inject',
        'sdg-auto-generate', 'sdg-hide-tag', 'sdg-show-img', 'sdg-gen-retry', 'sdg-gen-proxy',
    ]);
    assert.equal(pane.querySelector('#sdg-auto-latent'),null);
    assert.equal(pane.querySelector('#sdg-nsfw-judge').closest('label').textContent.trim(),'NSFW 判断');
    assert.doesNotMatch(pane.textContent,/自动切换 Latent/);
    const position = pane.querySelector('#sdg-inject-mode').closest('.sdg-field');
    const rules = pane.querySelector('#sdg-scene-rule-box');
    assert.ok(pane.querySelector('#sdg-show-img').compareDocumentPosition(position) & 4);
    assert.equal(position.nextElementSibling, rules);
    assert.equal(rules.nextElementSibling, pane.querySelector('#sdg-delay').closest('.sdg-grid2'));
    assert.equal(rules.querySelector('.sdg-hint'), null);
    assert.equal(rules.classList.contains('sdg-anchor-guide'), false);
    assert.equal(rules.querySelector('#sdg-scene-rule').closest('.sdg-bigwrap').nextElementSibling,
        rules.querySelector('#sdg-scene-reset').closest('.sdg-btns'));
    assert.equal(pane.querySelector('#sdg-gen-default-fields .sdg-hint, #sdg-inline-hint'), null);
    assert.deepEqual(Array.from(pane.querySelectorAll('#sdg-gen-default-fields label'), label => label.textContent),
        ['尺寸', '画质', '生成通道', '返回格式']);
    assert.doesNotMatch(pane.textContent, /随站点档案保存|主模型随正文判断|生图超时或点|显示悬浮球|启用咕叽画室/);
});

test('顶栏控制插件和悬浮球，切换页签后仍能独立开关', t => {
    const { w, settings } = fixture(t, { enabled: true, showBall: true });
    const d = w.document;
    const power = d.querySelector('#sdg-power');
    const ball = d.querySelector('#sdg-ball-toggle');
    d.querySelector('[data-tab="gen"]').click();
    ball.click();
    assert.equal(ball.getAttribute('aria-pressed'), 'false');
    assert.equal(settings.enabled, true);
    power.click();
    d.querySelector('[data-tab="ext"]').click();
    assert.equal(power.checked, false);
    ball.click();
    assert.equal(ball.getAttribute('aria-pressed'), 'true');
    assert.equal(settings.enabled, false);
    power.click();
    assert.equal(settings.enabled && settings.showBall, true);
});

test('重新加载后顶栏反映已保存的状态', t => {
    const f = fixture(t, { enabled: false, showBall: false });
    const d = f.w.document;
    assert.equal(d.querySelector('#sdg-power').checked, false, '插件关闭时滑块在关位');
    assert.ok(d.querySelector('#sdg-ball-toggle').classList.contains('sdg-ball-off'), '悬浮球隐藏时图标变暗');
});

test('点悬浮球：抬手时面板还不动，等这次点按的 click 到了才开 / 关', t => {
    const f = fixture(t, { showBall: true });
    const w = f.w, d = w.document, ball = d.querySelector('#sdg-ball'), panel = d.querySelector('#sdg-panel');
    const fire = type => ball.dispatchEvent(new w.Event(type, { bubbles: true, cancelable: true }));
    const shown = () => panel.classList.contains('show');
    fire('pointerdown'); fire('pointerup');
    assert.equal(shown(), false, '抬手这一刻不开面板：之后补发的 mousedown / mouseup / click 落不到面板里');
    fire('click');
    assert.equal(shown(), true, 'click 到了才开');
    fire('pointerdown'); fire('pointerup');
    assert.equal(shown(), true, '关也一样等 click');
    fire('click');
    assert.equal(shown(), false);
    fire('click');
    assert.equal(shown(), false, '没有对应的按下 / 抬起，单独一个 click 不算数');
});

test('点悬浮球：拖动不开面板；收不到 click 的环境里等一小会儿自己开，且只开一次', t => {
    const f = fixture(t, { showBall: true });
    const w = f.w, d = w.document, ball = d.querySelector('#sdg-ball'), panel = d.querySelector('#sdg-panel');
    const timers = [];
    w.setTimeout = fn => (timers.push(fn), timers.length);
    const at = (type, x, y) => { const ev = new w.Event(type, { bubbles: true, cancelable: true }); ev.clientX = x; ev.clientY = y; ball.dispatchEvent(ev); };
    const shown = () => panel.classList.contains('show');
    at('pointerdown', 10, 10); at('pointermove', 60, 80); at('pointerup', 60, 80); at('click', 60, 80);
    assert.equal(shown(), false, '拖动球只挪位置');
    assert.equal(timers.length, 0);
    assert.ok(f.settings.ballLeft && f.settings.ballTop, '拖到的位置存下来');
    at('pointerdown', 60, 80); at('pointerup', 60, 80);
    assert.equal(shown(), false);
    assert.equal(timers.length, 1, '排了一个兜底');
    timers[0]();
    assert.equal(shown(), true, '一直没等到 click 就自己开');
    at('click', 60, 80);
    assert.equal(shown(), true, '迟到的 click 不会再把面板关掉');
    at('pointerdown', 60, 80); at('pointerup', 60, 80); at('click', 60, 80);
    assert.equal(shown(), false);
    timers[1]();
    assert.equal(shown(), false, 'click 已经处理过，兜底不再重复开关');
});

test('「失败后自动重试一次」「走酒馆后端代理」在生图页最底部', t => {
    const f = fixture(t, {});
    const labels = Array.from(f.w.document.querySelectorAll('#sdg-pane-gen > label.sdg-chk')).map(l => l.querySelector('input').id);
    assert.deepEqual(labels.slice(-2), ['sdg-gen-retry', 'sdg-gen-proxy']);
    assert.equal(f.w.document.querySelector('#sdg-pane-gen').lastElementChild.querySelector('input').id, 'sdg-gen-proxy');
});
