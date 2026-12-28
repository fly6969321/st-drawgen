/*
 * 面板布局回归（v1.7.3）
 *  · 「延迟 / 图片宽度」同一行的输入框必须底边对齐
 *  · 手机端面板整体比视口矮 60px（上边缘下移 30px、下边缘上移 30px）
 * 用真 CSSOM 解析 style.css，确保声明真的落进规则里（不是正则看字符串）。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
const source = fs.readFileSync(path.join(root, 'index.js'), 'utf8');

function sheet(t) {
    const dom = new JSDOM('<!doctype html><style>' + css + '</style>');
    t.after(() => dom.window.close());
    return { dom, rules: dom.window.document.styleSheets[0].cssRules };
}

/* 面板的规则都收在 @layer sdg 里：找规则时把层 / 媒体查询一并摊开 */
function flat(rules, media) {
    const out = [];
    for (const r of rules) {
        if (r.selectorText) out.push({ rule: r, media: media || '' });
        else if (r.cssRules) out.push(...flat(r.cssRules, r.media ? (r.conditionText || r.media.mediaText) : (media || '')));
    }
    return out;
}
function findRule(rules, selector) {
    for (const x of flat(rules)) if (!x.media && x.rule.selectorText === selector) return x.rule;
    return null;
}

function findInMedia(rules, mediaNeedle, selectorNeedle) {
    for (const x of flat(rules)) if (x.media.includes(mediaNeedle) && x.rule.selectorText.includes(selectorNeedle)) return x.rule;
    return null;
}

test('.sdg-grid2 bottom-aligns its cells so the inputs sit on one line', t => {
    const { rules } = sheet(t);
    const grid = findRule(rules, '.sdg-grid2');
    assert.ok(grid, '.sdg-grid2 规则存在');
    assert.equal(grid.style.display, 'grid');
    assert.equal(grid.style.gridTemplateColumns, '1fr 1fr');
    /* 病根：默认 align-items:stretch 时，左边长标签换行会把输入框顶下去。
       end = 格子底边对齐；输入框是 .sdg-field 的最后一个子元素且 margin:0，
       所以「格子底边对齐」等价于「输入框底边对齐」。 */
    assert.equal(grid.style.alignItems, 'end', '必须底边对齐，否则标签换行就歪');
});

test('.sdg-field puts no gap under the input, so field bottom == input bottom', t => {
    const { rules } = sheet(t);
    const field = findRule(rules, '.sdg-field');
    assert.ok(field, '.sdg-field 规则存在');
    /* 下外边距必须是 0：有下边距的话底边对齐的是边距外沿，输入框仍会错开 */
    assert.equal(field.style.marginBottom, '0px', '.sdg-field 无下外边距');
    assert.equal(field.style.marginTop, '5px');

    /* 这条选择器是多行写的，jsdom 会原样保留换行，所以按特征找而不是全串比对 */
    let inputs = null;
    for (const r of flat(rules).map(x => x.rule)) {
        const sel = r.selectorText || '';
        if (sel.includes('input[type="number"]') && sel.includes('textarea')) { inputs = r; break; }
    }
    assert.ok(inputs, '输入框规则存在');
    assert.equal(inputs.style.margin, '0px', '输入框自身无外边距');
});

test('编辑判断规则和插图位置共用边框、圆角、内边距和右侧箭头，展开后朝上', t => {
    const { rules } = sheet(t);
    const summary = '#sdg-scene-rule-box > summary';
    const shared = flat(rules).map(({ rule }) => rule).filter(rule => {
        const selectors = rule.selectorText.split(',').map(s => s.trim());
        return selectors.includes('#sdg-panel select') && selectors.includes(summary);
    });
    for (const prop of ['background', 'color', 'border', 'border-radius', 'padding', 'font-size',
        'line-height', 'padding-right', 'background-image', 'background-position', 'background-size']) {
        assert.ok(shared.some(rule => rule.style.getPropertyValue(prop)), prop);
    }
    assert.equal(findRule(rules, summary).style.listStyle, 'none');
    const opened = findRule(rules, '#sdg-scene-rule-box[open] > summary');
    assert.ok(opened.style.backgroundImage);
    assert.notEqual(opened.style.backgroundImage, shared.find(r => r.style.backgroundPosition).style.backgroundImage);
});

test('mobile panel is shortened symmetrically from both edges', t => {
    const { rules } = sheet(t);
    const panel = findInMedia(rules, '720px', '#sdg-panel');
    assert.ok(panel, '手机端 #sdg-panel 规则存在');

    /* jsdom 会把 calc(2vh + 60px) 规范化成 calc(60px + 2vh)，所以查成分不查原串 */
    assert.match(panel.style.top, /^calc\(/, 'top 用 calc');
    assert.match(panel.style.maxHeight, /^calc\(/, 'max-height 用 calc');
    assert.ok(panel.style.top.includes('2vh'), '仍以 2vh 为基准');
    assert.ok(panel.style.maxHeight.includes('94vh'), '仍以 94vh 为基准');

    /* 上边缘下移 N、下边缘上移 N，所以 max-height 要减掉 2N —— 这个关系别破坏，
       不然面板会上下不对称或者底部出框 */
    const top = Number((panel.style.top.match(/(\d+)px/) || [])[1]);
    const cut = Number((panel.style.maxHeight.match(/(\d+)px/) || [])[1]);
    assert.ok(top > 0, '上边缘有下移量');
    assert.equal(cut, top * 2, 'max-height 减的是上移量的两倍（上下对称）');
});

test('the delay label is short enough not to wrap next to 图片宽度', t => {
    /* 长标签换行是歪掉的直接原因，也白吃一行纵向高度 */
    assert.ok(source.includes('field("延迟（毫秒）"'), '延迟标签已收短');
    assert.ok(!source.includes('越小提取触发越快'), '机制说明不留在标签里');

    const m = source.match(/<div class="sdg-grid2">([\s\S]*?)<\/div>'/);
    assert.ok(m, '找到 sdg-grid2 那一段');
    const fields = m[1].match(/field\(/g) || [];
    assert.equal(fields.length, 4, '延迟 / 图片宽度 / 生图超时 / 保留张数');
    /* 两列网格，字段数是偶数才刚好填满、不多占一行 —— 面板高度是她在意的 */
    assert.equal(fields.length % 2, 0, '字段数保持偶数，否则最后一行只剩半格、白占高度');
});

test('grid cells really end on the same line once rendered', t => {
    /* jsdom 不算真实布局，量不出像素；这里退一步验证 DOM 形状符合对齐前提：
       每个 .sdg-field 的最后一个子节点都是 input，底边即格子底边。 */
    const dom = new JSDOM(
        '<!doctype html><style>' + css + '</style><div id="sdg-panel"><div class="sdg-grid2">' +
        '<div class="sdg-field"><label>延迟（毫秒）</label><input id="a" type="number" value="800"></div>' +
        '<div class="sdg-field"><label>图片宽度（%）</label><input id="b" type="number" value="100"></div>' +
        '<div class="sdg-field"><label>生图超时（秒）</label><input id="c" type="number" value="120"></div>' +
        '</div></div>');
    t.after(() => dom.window.close());
    const d = dom.window.document;
    const cells = d.querySelectorAll('.sdg-grid2 > .sdg-field');
    assert.equal(cells.length, 3);
    cells.forEach((cell, i) => {
        assert.equal(cell.lastElementChild.tagName, 'INPUT', '第 ' + (i + 1) + ' 格最后一个元素是输入框');
        assert.equal(cell.firstElementChild.tagName, 'LABEL');
    });
    /* 规则在 @layer 里，jsdom 不算层叠层，这里直接看规则本身 */
    assert.equal(findRule(dom.window.document.styleSheets[0].cssRules, '.sdg-grid2').style.alignItems, 'end');
});

test('inline floor images override host sticky positioning and scroll snapping', t => {
    const hostCss = '<style>#chat .mes .mes_text img { position: sticky !important; scroll-snap-align: center !important; }</style>';
    const dom = new JSDOM('<!doctype html>' + hostCss + '<style>' + css + '</style>' +
        '<div id="chat"><div class="mes"><div class="mes_text"><img class="sdg-img"></div></div></div>');
    t.after(() => dom.window.close());
    const image = dom.window.document.querySelector('img.sdg-img');
    const style = dom.window.getComputedStyle(image);
    assert.equal(style.position, 'static', '楼层图跟随正文滚动，不继承宿主的 sticky');
    assert.equal(style.scrollSnapAlign, 'none', '轻微滚动不会被吸附回图片位置');
});

test('slot images share the toolbar width without a portrait height cap', t => {
    const { rules } = sheet(t);
    const rule = findRule(rules, '#chat .mes .mes_text .sdg-slot .sdg-imgbox > img.sdg-img');
    assert.ok(rule, '工具栏下的图片有独立尺寸规则');
    for (const [property, value] of Object.entries({
        width: '100%', 'max-width': '100%', height: 'auto', 'max-height': 'none',
        'box-sizing': 'border-box', margin: '0px', display: 'block',
    })) {
        assert.equal(rule.style.getPropertyValue(property), value, property + ' 保证图片按比例占满槽宽且边框不溢出');
        assert.equal(rule.style.getPropertyPriority(property), 'important', property + ' 覆盖旧 DOM 的内联限高及宿主主题');
    }
});

test('手机端只在图组外层收窄 3px', t => {
    const { rules } = sheet(t);
    const outer = findInMedia(rules, '720px', ':is(.sdg-slot, img.sdg-img.sdg-orphan)');
    const inner = findInMedia(rules, '720px', '.sdg-slot-body, .sdg-bar, .sdg-imgbox');
    assert.match(outer.style.width, /--sdg-image-width/);
    assert.match(outer.style.width, /- 3px/);
    assert.match(outer.style.transform, /--sdg-shift/);
    assert.equal(inner.style.width, '100%');
    assert.equal(inner.style.boxSizing, 'border-box');
    for (const rule of [outer, inner]) {
        assert.equal(rule.style.getPropertyPriority('width'), 'important');
        assert.equal(rule.style.getPropertyPriority('transform'), 'important');
    }
});

test('折叠栏、悬浮标和扩展入口共用奶油白底，只缩小悬浮标图案', t => {
    const { rules } = sheet(t);
    const cream = findRule(rules, '#sdg-ball .sdg-brand-mark, #sdgd-root .sdg-brand-mark, .sdg-bar-ico');
    assert.equal(cream.parentRule.name, 'sdg');
    assert.equal(cream.style.backgroundColor, 'rgb(255, 250, 240)');
    assert.equal(cream.style.getPropertyPriority('background'), 'important');
    for (const [selector, size] of [
        ['.sdg-bar-ico', '29px'],
        ['#sdgd-root .sdg-brand-mark', '42px'],
        ['#sdg-ball .sdg-brand-mark', '38px'],
        ['#sdg-ball', '44px'],
    ]) {
        const style = findRule(rules, selector).style;
        assert.equal(style.width, size, selector);
        assert.equal(style.height, size, selector);
    }
});

test('贴在楼尾的图占满整行、不限高，宽度上限留给「图片宽度」设置', t => {
    const { rules } = sheet(t);
    const rule = findRule(rules, '#chat .mes .mes_text img.sdg-img.sdg-orphan');
    assert.ok(rule, '楼尾的图有独立尺寸规则');
    for (const [property, value] of Object.entries({ width: '100%', height: 'auto', 'max-height': 'none', 'box-sizing': 'border-box' })) {
        assert.equal(rule.style.getPropertyValue(property), value);
        assert.equal(rule.style.getPropertyPriority(property), 'important', property + ' 盖掉旧 DOM 的内联限高及宿主主题');
    }
    assert.equal(rule.style.getPropertyValue('max-width'), '', '宽度上限不写在这里，听「图片宽度」设置');
    assert.equal(rule.style.getPropertyValue('display'), '', '不碰 display：关掉「楼层内显示图片」时要能藏起来');
    const base = findRule(rules, '.sdg-img');
    assert.equal(base.style.width, '100%');
    assert.equal(base.style.maxHeight, '', '基础规则也不再限高');
});

test('槽里的图和楼尾的图都压得过宿主主题的图片规则', t => {
    const hostCss = '<style>#chat .mes .mes_text img { width: auto !important; max-height: 70vh !important; margin: 12px !important; }</style>';
    const dom = new JSDOM('<!doctype html>' + hostCss + '<style>' + css + '</style>' +
        '<div id="chat"><div class="mes"><div class="mes_text">' +
        '<div class="sdg-slot"><div class="sdg-slot-body"><div class="sdg-bar">重画</div>' +
        '<div class="sdg-imgbox"><img class="sdg-img"></div></div></div>' +
        '<img class="sdg-img sdg-orphan"></div></div></div>');
    t.after(() => dom.window.close());
    const w = dom.window;
    const style = w.getComputedStyle(w.document.querySelector('.sdg-slot img'));
    assert.equal(style.width, '100%', '图片与占满槽宽的工具栏对齐');
    assert.equal(style.height, 'auto', '横图、方图、竖图均保持原比例');
    assert.equal(style.maxHeight, 'none', '竖图不再因达到视口限高而比工具栏窄');
    assert.equal(style.boxSizing, 'border-box', '边框计算在总宽度内');
    assert.equal(style.margin, '0px', '主题外边距不会让图片偏移');
    const orphan = w.getComputedStyle(w.document.querySelector('.sdg-orphan'));
    assert.equal(orphan.width, '100%', '楼尾的图占满整行');
    assert.equal(orphan.height, 'auto');
    assert.equal(orphan.maxHeight, 'none', '竖图不再被限高缩窄、右边留空');
    w.document.body.classList.add('sdg-hide-images');
    assert.equal(w.getComputedStyle(w.document.querySelector('.sdg-orphan')).display, 'none', '关掉「楼层内显示图片」仍然藏得住');
});

test('文件选择框保持可渲染，面板隐藏滚动条但保留滚动容器', t => {
    const { rules } = sheet(t);
    const picker = findRule(rules, ':where(#sdg-panel, #sdg-editor) input[type="file"]');
    assert.ok(picker, '文件选择框规则存在');
    assert.equal(picker.style.display, 'block', '不能 display:none，否则部分浏览器打不开选择器');
    assert.equal(picker.style.position, 'fixed');
    assert.equal(picker.style.opacity, '0', '只视觉隐藏，不影响程序化打开');

    const scroll = findRule(rules, ':where(#sdg-panel, #sdg-editor), :where(#sdg-panel, #sdg-editor) *');
    assert.ok(scroll, 'Firefox / IE 滚动条隐藏规则存在');
    assert.equal(scroll.style.getPropertyValue('scrollbar-width'), 'none');
    const webkit = flat(rules).map(x => x.rule).find(r =>
        (r.selectorText || '').includes(':where(#sdg-panel, #sdg-editor)') &&
        (r.selectorText || '').includes('::-webkit-scrollbar') && r.style.display === 'none');
    assert.ok(webkit, 'WebKit 滚动条隐藏规则存在');
    assert.equal(webkit.style.width, '0px');
    assert.equal(webkit.style.height, '0px');
    assert.equal(findRule(rules, '#sdg-panel-body').style.overflowY, 'auto', '隐藏外观不等于禁止滚动');
});

test('version is consistent across manifest, package and source', t => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const m = source.match(/const VERSION = "([^"]+)"/);
    assert.ok(m, 'index.js 里有 VERSION');
    assert.equal(manifest.version, pkg.version, 'manifest 与 package 版本一致');
    assert.equal(manifest.version, m[1], 'manifest 与 index.js 版本一致');
    assert.ok(/^\d+\.\d+\.\d+$/.test(manifest.version));
    const css1 = css.match(/DrawGen v([\d.]+)/);
    assert.ok(css1 && css1[1] === manifest.version, 'style.css 头注释版本一致');
});

test('面板 / 大编辑面板 / 悬浮球的样式锁死：规则都在 @layer sdg 里且全部 !important', t => {
    const { rules } = sheet(t);
    const first = rules[0];
    assert.equal(first.constructor.name, 'CSSLayerStatementRule');
    assert.deepEqual(Array.from(first.nameList), ['sdg', 'sdg-reset'], '先声明的层在 !important 里优先：插件规则压得过清零层');
    let inLayer = 0;
    const walk = (list, layer) => {
        for (const r of list) {
            const name = r.constructor.name === 'CSSLayerBlockRule' ? r.name : layer;
            if (r.selectorText) {
                const panel = /#sdg-(panel|editor|ball)\b/.test(r.selectorText);
                if (panel) assert.ok(layer, r.selectorText + ' 必须写在层里');
                if (layer) {
                    inLayer++;
                    /* jsdom 把简写拆开后，个别被顺带重置的子属性（border-image 之类）不带优先级标记，按写出来的文本数 */
                    const text = r.style.cssText.replace(/url\("[^"]*"\)/g, 'url()');
                    const decls = text.split(';').map(x => x.trim()).filter(Boolean);
                    assert.ok(decls.length > 0);
                    for (const decl of decls) assert.match(decl, /!important$/, r.selectorText + ' 的「' + decl + '」必须带 !important');
                }
            } else if (r.cssRules) walk(r.cssRules, name);
        }
    };
    walk(rules, '');
    assert.ok(inLayer > 100);
    const reset = Array.from(rules).find(r => r.constructor.name === 'CSSLayerBlockRule' && r.name === 'sdg-reset');
    assert.equal(reset.cssRules[0].selectorText, '#sdg-panel, #sdg-editor, #sdg-ball');
    assert.equal(reset.cssRules[0].style.getPropertyValue('all'), 'initial');
    assert.equal(reset.cssRules[1].style.getPropertyValue('all'), 'revert');
    /* 楼层里的图、扩展抽屉入口照旧跟酒馆走，不进层 */
    for (const r of rules) if (r.selectorText) assert.ok(!/#sdg-(panel|editor|ball)\b/.test(r.selectorText));
    assert.ok(Array.from(rules).some(r => r.selectorText === '.sdg-genbtn'));
});
