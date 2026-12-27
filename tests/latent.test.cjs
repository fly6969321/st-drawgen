const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

const base = 'https://latent.moe/api/';
const key = 'lat_sk_test_only';
const online = { workersOnline: 2, queued: 3 };
const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jNioAAAAASUVORK5CYII=';
// 同一张 1×1 PNG 的单文件 ZIP，分别用 STORE 和 DEFLATE 编码。
const stored = 'UEsDBBQAAAAAAAAAIQAcLQEuRAAAAEQAAAALAAAAaW1hZ2VfMC5wbmeJUE5HDQoaCgAAAA1JSERSAAAAAQAAAAEIBAAAALUcDAIAAAALSURBVHjaY/z/HwADAwIA76M2KgAAAABJRU5ErkJgglBLAQIUAxQAAAAAAAAAIQAcLQEuRAAAAEQAAAALAAAAAAAAAAAAAACAAQAAAABpbWFnZV8wLnBuZ1BLBQYAAAAAAQABADkAAABtAAAAAAA=';
const deflated = 'UEsDBBQAAAAIAAAAIQAcLQEuPwAAAEQAAAALAAAAaW1hZ2VfMC5wbmfrDPBz5+WS4mJgYOD19HAJAtKMIMzBAiS3yvAwASluTxfHkIpbyX/+yzMwMzMxvF9spgUUZvB09XNZ55TQBABQSwECFAMUAAAACAAAACEAHC0BLj8AAABEAAAACwAAAAAAAAAAAAAAgAEAAAAAaW1hZ2VfMC5wbmdQSwUGAAAAAAEAAQA5AAAAaAAAAAAA';
const zip = data => new Response(Buffer.from(data, 'base64'), { headers: { 'Content-Type': 'application/zip' } });
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, overrides = {}) {
    const dom = new JSDOM('<body><div id="extensions_settings"></div><div id="chat"></div></body>', {
        url: 'https://tavern.test/', runScripts: 'outside-only',
        virtualConsole: new VirtualConsole().on('jsdomError', err => { throw err; }),
    });
    t.after(() => dom.window.close());
    const w = dom.window, calls = [], timers = new Map();
    const settings = { sdgBuiltinSeeded17: true, genEndpoint: base + 'generate/', genKey: key,
        genRetryOnce: true, grokSize: '928×1536', ...overrides };
    const ctx = { chat: [], extensionSettings: { 'st-drawgen': settings }, saveSettingsDebounced() {},
        getRequestHeaders: () => ({ 'X-CSRF-Token': 'local', Authorization: 'local-secret' }) };
    w.SillyTavern = { getContext: () => ctx };
    w.DecompressionStream = DecompressionStream;
    let serial = 0;
    w.setTimeout = (fn, ms) => { timers.set(++serial, { fn, ms }); return serial; };
    w.clearTimeout = id => timers.delete(id);
    const fire = ms => {
        const timer = [...timers].find(([, val]) => val.ms === ms);
        assert.ok(timer, '缺少计时器 ' + ms);
        timers.delete(timer[0]);
        timer[1].fn();
    };
    w.eval(source);
    fire(500);
    const el = id => w.document.getElementById('sdg-' + id);
    const change = (id, value) => {
        el(id).value = value;
        el(id).dispatchEvent(new w.Event('change', { bubbles: true }));
    };
    const respond = (...replies) => {
        w.fetch = async (url, options) => {
            calls.push({ url, ...options, body: options.body && JSON.parse(options.body) });
            assert.ok(replies.length, '意外的请求 ' + url);
            const next = replies.shift();
            if (next instanceof Error) throw next;
            return next instanceof Response || next?.blob ? next : Response.json(next);
        };
    };
    return { w, debug: w.__sdgDebug, settings, el, change, fire, respond, calls };
}

test('Latent 从旧站点列表添加，保存独立画幅、步数和种子，切回原站恢复原配置', async t => {
    const old = { id: 'old', endpoint: 'https://old.test/v1', name: '正文', key: 'old-key', model: 'm', quality: 'high', proxy: true };
    const f = fixture(t, { genProfilesJson: JSON.stringify([old]), genProfileId: old.id, genKey: old.key, genEndpoint: old.endpoint, genModel: old.model });
    const { el, change, w, settings, debug } = f;
    assert.equal(debug.getProfiles('gen').length, 1);
    assert.equal(el('latent-fields').style.display, 'none');
    change('gen-site', '__add_latent__');
    const id = settings.genProfileId;
    assert.equal(el('gen-endpoint').value, 'https://latent.moe');
    assert.equal(el('gen-key').value, '');
    assert.equal(el('gen-proxy').checked, false);
    assert.equal(el('gen-model-sel').value, 'MOSS-Image');
    assert.ok(el('gen-model-sel').disabled);
    assert.equal(el('gen-default-fields').style.display, 'none');
    assert.equal(el('latent-size').value, 'portrait');
    assert.equal(el('latent-steps').value, '4');
    assert.equal(el('gen-site').options.length, 2);
    let opened;
    w.open = url => { opened = url; };
    el('gen-fetch-models').click();
    assert.equal(opened, 'https://latent.moe/dashboard/keys');
    change('gen-key', key);
    change('latent-size', 'landscape');
    change('latent-steps', '8');
    change('latent-seed', '0');
    change('gen-site', old.id);
    assert.equal(el('gen-key').value, old.key);
    assert.equal(el('gen-quality').value, 'high');
    assert.ok(!el('gen-model-sel').disabled);
    assert.equal(el('gen-default-fields').style.display, '');
    assert.deepEqual(JSON.parse(settings.genProfilesJson)[0], old);
    assert.doesNotMatch(JSON.stringify(w.jijiDrawgen.listSites()), /lat_sk_|old-key/);
    f.respond(online, zip(deflated), { path: '/user/images/latent.png' });
    const result = await w.jijiDrawgen.draw('花田', id);
    assert.equal(result.image, 'user/images/latent.png');
    assert.equal(settings.genProfileId, old.id);
    assert.equal(settings.genKey, old.key);
    assert.equal(f.calls[1].body.input, '花田');
    assert.deepEqual(f.calls[1].body.parameters, { width: 1536, height: 928, steps: 8, seed: 0, n_samples: 1 });
    assert.equal(f.calls[2].url, '/api/images/upload');
    assert.equal(f.calls[2].body.image, image);
    assert.doesNotMatch(JSON.stringify(f.calls[2]), /lat_sk_/);
    change('gen-site', id);
    assert.equal(el('latent-seed').value, '0');
    assert.equal(el('latent-steps').value, '8');
    assert.equal(el('latent-size').value, 'landscape');
    const refreshed = fixture(t, JSON.parse(JSON.stringify(settings)));
    assert.equal(refreshed.el('latent-size').value, 'landscape');
    assert.equal(refreshed.el('gen-key').value, key);
    assert.equal(refreshed.el('gen-site').options.length, 2);
});

test('Latent 测试连接只查队列，不拉模型，不生成', async t => {
    const f = fixture(t);
    f.respond(online, Response.json({ error: 'unauthorized' }, { status: 401 }));
    await f.debug.fetchModels('gen');
    f.el('gen-test').click();
    await tick();
    assert.match(f.el('status').textContent, /在线节点 2，排队 3/);
    f.el('gen-test').click();
    await tick();
    assert.match(f.el('status').textContent, /401.*Key/);
    assert.deepEqual(f.calls.map(r => [r.url, r.method]), Array(2).fill([base + 'generate/status', 'GET']));
});

test('直连用兼容接口，保留提示词和方图，不发随机种子、画质或酒馆登录信息', async t => {
    const f = fixture(t, { grokSize: '1024×1024', genQuality: 'max', genChannel: 'chat' });
    f.respond(online, zip(stored));
    const out = await f.debug.genImageUnified('水彩，海岸');
    assert.equal(out.image, 'data:image/png;base64,' + image);
    assert.equal(f.calls[1].url, base + 'novelai/ai/generate-image');
    assert.equal(f.calls[1].body.input, '水彩，海岸');
    assert.deepEqual(f.calls[1].body.parameters, { width: 1024, height: 1024, steps: 4, n_samples: 1 });
    for (const r of f.calls) {
        assert.equal(r.headers.Authorization, 'Bearer ' + key);
        assert.equal(r.credentials, 'omit');
        assert.ok(!r.url.includes(key));
        assert.ok(!r.headers['X-CSRF-Token']);
    }
});

test('代理用原生队列，暂时失败只重查同一任务，取回私有原图并沿用提交时的站点', async t => {
    const f = fixture(t, { genProxy: true, latentSteps: '6', latentSeed: '9007199254740991' });
    f.respond(online, { id: 'job', status: 'queued', queuePosition: 3 },
        Response.json({}, { status: 503 }), { status: 'leased' }, { status: 'running', progress: 50 },
        { status: 'succeeded', artworkId: 'art' },
        { ok: true, blob: async () => new f.w.Blob([Buffer.from(image, 'base64')], { type: 'image/png' }) });
    const task = f.debug.genImageUnified('雨中');
    await tick();
    assert.match(f.el('status').textContent, /前方 3/);
    f.settings.genKey = 'other';
    f.settings.genProxy = false;
    for (let n = 0; n < 3; n++) { f.fire(2000); await tick(); }
    assert.match(f.el('status').textContent, /50%/);
    f.fire(2000);
    assert.equal((await task).image, 'data:image/png;base64,' + image);
    assert.equal(f.calls.filter(r => r.method === 'POST').length, 1);
    assert.ok(f.calls[1].headers['Idempotency-Key']);
    assert.deepEqual(f.calls[1].body, { prompt: '雨中', resolution: 'portrait', steps: 6, seed: Number.MAX_SAFE_INTEGER });
    const paths = ['generate/status', 'generate', ...Array(4).fill('generate/job'), 'media/art?size=original'];
    assert.deepEqual(f.calls.map(r => r.url), paths.map(p => '/proxy/' + encodeURIComponent(base + p)));
    for (const r of f.calls) {
        assert.equal(r.headers.Authorization, 'Bearer ' + key);
        assert.equal(r.headers['X-CSRF-Token'], 'local');
    }
});

test('Latent 地址、Key、空提示词和种子本地检查失败时不发网络请求', async t => {
    const f = fixture(t);
    f.respond();
    await assert.rejects(f.debug.genImageUnified('  \n\t '), /提示词不能为空/);
    f.settings.latentSeed = '9007199254740992';
    await assert.rejects(f.debug.genImageUnified('风'), /种子/);
    f.settings.latentSeed = '';
    f.settings.genKey = '';
    await assert.rejects(f.debug.genImageUnified('风'), /Key/);
    f.settings.genKey = key;
    f.settings.genEndpoint = 'https://latent.moe.example.org/';
    await assert.rejects(f.debug.genImageUnified('风'), /仅可用于/);
    await f.debug.fetchModels('gen');
    f.el('gen-test').click();
    await tick();
    assert.equal(f.calls.length, 0);
});

test('无节点、额度用尽、空包、网络失败都不切换渠道或重发生图', async t => {
    const f = fixture(t);
    f.respond({ workersOnline: 0, queued: 1 }, online, Response.json({ error: 'quota_exhausted' }, { status: 429 }),
        online, zip(''), online, new TypeError('Failed to fetch'));
    await assert.rejects(f.debug.genImageUnified('风'), /暂无在线/);
    assert.equal(f.calls.length, 1);
    await assert.rejects(f.debug.genImageUnified('风'), /额度/);
    await assert.rejects(f.debug.genImageUnified('风'), /压缩包/);
    await assert.rejects(f.debug.genImageUnified('风'), /Failed to fetch/);
    assert.equal(f.calls.length, 7);
    assert.equal(f.calls.filter(r => r.method === 'POST').length, 3);
});

test('直连停止只中断等待，提醒到站点查看，不声称远端取消成功', async t => {
    const f = fixture(t);
    const urls = [];
    f.w.fetch = async (url, opts) => {
        urls.push(url);
        if (opts.method === 'GET') return Response.json(online);
        return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason)));
    };
    const draw = f.debug.genImageUnified('山间');
    await tick();
    f.debug.onStop();
    await assert.rejects(draw, err => /停止等待.*可能继续生图/.test(f.debug.formatGenError(err)));
    assert.deepEqual(urls, [base + 'generate/status', base + 'novelai/ai/generate-image']);
});

test('代理生图成功后取图失败提示去站内查看，不重投也不把私有链接交给小手机', async t => {
    const f = fixture(t, { genProxy: true });
    f.respond(online, { id: 'job', status: 'succeeded', artworkId: 'art' },
        new Response('error', { status: 403 }));
    await assert.rejects(f.w.jijiDrawgen.draw('海边'), /已出图，下载失败/);
    assert.equal(f.calls.length, 3);
    assert.equal(f.calls.filter(r => r.method === 'POST').length, 1);
});

test('同一 Key 串行生图，前一个成功或失败后都能继续', async t => {
    const f = fixture(t);
    f.respond(online, zip(stored), online, Response.json({}, { status: 504 }), online, zip(deflated));
    const tasks = ['一', '二', '三'].map(prompt => f.debug.genImageUnified(prompt));
    const results = await Promise.allSettled(tasks);
    assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected', 'fulfilled']);
    assert.match(results[1].reason.message, /504/);
    assert.deepEqual(f.calls.map(r => r.body?.input || '检查'), ['检查', '一', '检查', '二', '检查', '三']);
});

for (const stop of [true, false]) {
    test('代理' + (stop ? '手动停止也清掉排队中的任务' : '生图超时') + '时使用独立信号请求取消，不重复生成', async t => {
        const f = fixture(t, { genProxy: true, genTimeout: 60 });
        f.respond(online, { id: 'job-a', status: 'running' }, { ok: true });
        const tasks = [f.debug.genImageUnified('风')];
        if (stop) tasks.push(f.debug.genImageUnified('雨'));
        const done = Promise.allSettled(tasks);
        await tick();
        assert.equal(f.calls.length, 2);
        if (stop) f.debug.onStop();
        else f.fire(60000);
        const results = await done;
        for (const result of results) assert.match(result.reason.message, stop ? /取消/ : /超时/);
        assert.equal(f.calls.length, 3);
        assert.equal(f.calls[2].method, 'POST');
        assert.ok(decodeURIComponent(f.calls[2].url).endsWith('/generate/job-a/cancel'));
        assert.ok(!f.calls[2].signal.aborted);
    });
}

function styleFixture(t, options = {}) {
    const normal = { id: 'daily', name: '常用', endpoint: 'https://daily.test/v1', model: 'standard', key: 'daily-test', channel: 'images', proxy: false };
    const moss = { id: 'moss', name: '另起的站名', endpoint: 'https://latent.moe', model: 'MOSS-Image', key, proxy: false };
    const other = { id: 'plain', name: '日常', value: 'watercolor, {Description}', common: 'common' };
    const korean = { id: 'kr', name: '韩系', value: '<draw>soft light\n{Common}\nCamera: {Camera}\n{Description}\n{Description}</draw>', common: 'common' };
    const third = { id: 'ink', name: '韩系长版', value: 'ink, {Description}', common: '' };
    return fixture(t, {
        genProfilesJson: JSON.stringify([normal, moss]), genEndpoint: normal.endpoint, genProfileId: normal.id,
        genModel: normal.model, genKey: normal.key, genStyle: other.value, styleId: other.id,
        stylesJson: JSON.stringify([other, third, korean]), layered: true, layerLocks: { camera: true },
        commonsJson: JSON.stringify([{ id: 'common', name: '通用', value: 'COMMON_PRIVATE' }]), commonId: 'common',
        extEndpoint: 'https://extract.test', extModel: 'description', extAnchors: 'ANCHOR_PRIVATE',
        extRules: 'RULES_PRIVATE', anchorUsageGuide: 'GUIDE_PRIVATE', ...options,
    });
}

test('切到 Latent 自动使用韩系，刷新或切回普通站都保留原画风、挂载和分层偏好', t => {
    const f = styleFixture(t);
    const { el, change, settings, debug } = f;
    const original = settings.stylesJson;
    assert.equal(debug.buildFinalPrompt('rain'), 'watercolor, rain\n\nCOMMON_PRIVATE');
    change('gen-site', 'moss');
    assert.equal(el('style').value, 'kr');
    assert.equal(settings.latentStyleId, 'kr');
    assert.equal(el('style-common').value, '');
    assert.equal(el('style-common').disabled, true);
    assert.ok(!el('layered').checked && el('layered').disabled);
    assert.equal(el('layers-wrap').style.display, 'none');
    assert.equal(settings.layered, true);
    assert.equal(settings.styleId, 'plain');
    assert.equal(settings.stylesJson, original);
    assert.equal(debug.buildFinalPrompt('rain', { camera: 'OLD CAMERA' }), 'soft light\nrain');
    const reloaded = fixture(t, JSON.parse(JSON.stringify(settings)));
    assert.equal(reloaded.el('style').value, 'kr');
    assert.ok(!reloaded.el('layered').checked && reloaded.el('layered').disabled);
    reloaded.change('gen-site', 'daily');
    assert.equal(reloaded.el('style').value, 'plain');
    assert.equal(reloaded.el('style-common').value, 'common');
    assert.ok(reloaded.el('layered').checked && !reloaded.el('layered').disabled);
    assert.equal(reloaded.el('layers-wrap').style.display, '');
    assert.equal(reloaded.settings.layerLocks.camera, true);
    assert.equal(reloaded.settings.stylesJson, original);
    assert.equal(reloaded.debug.buildFinalPrompt('rain'), 'watercolor, rain\n\nCOMMON_PRIVATE');
});

test('角色卡锚点与规则只到提取模型，直连请求只有绑定画风和一次整段描述', async t => {
    const f = styleFixture(t, {
        anchorsJson: JSON.stringify([{ id: 'a', name: '默认', text: 'ANCHOR_PRIVATE' }, { id: 'b', name: '新卡', text: 'NEW_ANCHOR_PRIVATE' }]),
        anchorsId: 'a', cardBinds: { 'b.png': { style: 'ink', anchors: 'b', common: 'common' } },
    });
    f.change('gen-site', 'moss');
    const ctx = f.w.SillyTavern.getContext();
    ctx.characterId = 0;
    ctx.characters = [{ name: '新卡', avatar: 'b.png' }];
    ctx.chat.push({ mes: 'A rainy day.', extra: { sdg_layers: { env: 'OLD_ENV' } } });
    f.debug.cardBindOnOpen();
    assert.equal(f.el('style').value, 'kr');
    assert.equal(f.el('anch-p').value, 'b');
    assert.match(f.el('status').textContent, /MOSS.*韩系.*新卡/);
    const scene = 'A woman pauses at the gate.';
    f.respond({ choices: [{ message: { content: scene }, finish_reason: 'stop' }] }, online, zip(stored), { path: '/user/images/moss.png' });
    await f.debug.runExtract(ctx.chat[0].mes, '', { targetIdx: 0 });
    const request = f.calls[0].body.messages[1].content;
    assert.match(request, /NEW_ANCHOR_PRIVATE/);
    assert.match(request, /GUIDE_PRIVATE/);
    assert.match(request, /RULES_PRIVATE/);
    assert.doesNotMatch(request, /<camera>|<chars>|OLD_ENV|soft light|COMMON_PRIVATE/);
    assert.equal(f.el('preview').value, scene);
    await f.debug.generateImage(f.el('preview').value, { camera: 'OLD CAMERA' });
    const expected = 'soft light\n' + scene;
    assert.equal(f.calls[2].body.input, expected);
    assert.doesNotMatch(JSON.stringify(f.calls[2].body), /PRIVATE|OLD|<draw>|\{Description\}/);
    assert.ok(f.el('latent-count').textContent.endsWith(expected.length + ' 字符'));
    f.change('gen-site', 'daily');
    assert.equal(f.el('style').value, 'ink');
    assert.equal(f.debug.buildFinalPrompt('rain'), 'ink, rain\n\nCOMMON_PRIVATE');
});

test('小手机独立指定目标站，MOSS 和普通站分别使用对应画风，不改正文选择', async t => {
    const f = styleFixture(t);
    f.respond(online, zip(stored), { path: '/user/images/phone.png' },
        { data: [{ b64_json: image }] }, { path: '/user/images/day.png' });
    await f.w.jijiDrawgen.draw('phone', 'moss');
    assert.equal(f.calls[1].body.input, 'soft light\nphone');
    assert.equal(f.el('gen-site').value, 'daily');
    assert.equal(f.el('style').value, 'plain');
    assert.equal(f.el('layered').checked, true);
    f.change('gen-site', 'moss');
    await f.w.jijiDrawgen.draw('daily', 'daily');
    assert.equal(f.calls[3].body.prompt, 'watercolor, daily\n\nCOMMON_PRIVATE');
    assert.equal(f.el('gen-site').value, 'moss');
    assert.equal(f.el('style').value, 'kr');
    assert.equal(f.el('layered').checked, false);
});

test('MOSS 画风可改名和单独换绑，编辑、删除、导入都不拿常规画风兜底', t => {
    const f = styleFixture(t);
    const { change, w, el, debug, settings } = f;
    w.confirm = () => true;
    w.prompt = () => '韩系新版';
    change('gen-site', 'moss');
    w.document.querySelector('.sdg-p-ren[data-k=style]').click();
    change('gen-style', 'soft glow');
    assert.equal(debug.buildFinalPrompt('rain'), 'soft glow, rain');
    assert.equal(settings.genStyle, 'watercolor, {Description}');
    assert.equal(JSON.parse(settings.stylesJson).find(p => p.id === 'kr').common, 'common');
    change('gen-site', 'daily');
    assert.equal(el('style').value, 'plain');
    change('gen-site', 'moss');
    assert.equal(el('style').value, 'kr');
    change('style', 'ink');
    change('gen-site', 'daily');
    change('gen-site', 'moss');
    assert.equal(el('style').value, 'ink');
    const reloaded = fixture(t, { ...JSON.parse(JSON.stringify(settings)), latentStyleId: '' });
    assert.equal(reloaded.el('style').value, 'ink');
    w.document.querySelector('.sdg-p-del[data-k=style]').click();
    assert.equal(debug.buildFinalPrompt('rain'), 'rain');
    assert.equal(el('style').value, '');
    assert.match(el('latent-count').textContent, /未找到.*韩系/);
    assert.equal(el('gen-style').disabled, true);
    debug.packImportText(JSON.stringify([{ name: '韩系', value: 'warm, {Description}' }]));
    assert.equal(debug.buildFinalPrompt('rain'), 'warm, rain');
    assert.equal(el('gen-style').disabled, false);
    assert.equal(settings.styleId, 'plain');
    assert.doesNotMatch(JSON.stringify(debug.stylePackBuild()), /latentStyleId|daily-test|lat_sk_|latent\.moe/);
});

test('重画旧楼走原描述，代理请求不带注入模板、锚点、公共块或旧分层', async t => {
    const f = styleFixture(t);
    f.change('gen-site', 'moss');
    f.settings.genProxy = true;
    const tag = '<draw>Extra: CACHED\nScene: rain</draw>';
    f.w.SillyTavern.getContext().chat.push({ mes: tag, extra: { sdg_desc: 'rain', sdg_tag: tag, sdg_layers: { camera: 'CACHED' } } });
    f.respond(online, { id: 'job', status: 'failed', errorCode: 'test' });
    await assert.rejects(f.debug.generateForFloor(0, '', 0), /test/);
    assert.equal(f.calls[1].body.prompt, 'soft light\nrain');
});

test('手改画风或描述只显示合计字数，直连完整提交长提示词', async t => {
    const f = styleFixture(t);
    f.change('gen-site', 'moss');
    f.change('gen-style', 'A{Description}');
    const preview = f.el('preview');
    preview.value = 'x'.repeat(1999);
    preview.dispatchEvent(new f.w.Event('input'));
    const count = f.el('latent-count');
    assert.match(count.textContent, /2000 字符$/);
    f.change('gen-style', 'AB{Description}');
    assert.match(count.textContent, /2001 字符$/);
    for (const length of [2000, 2001, 4000, 4001, 10001]) {
        preview.value = '风'.repeat(length - 3) + '末';
        preview.dispatchEvent(new f.w.Event('input'));
        assert.ok(count.textContent.endsWith(length + ' 字符'));
        assert.doesNotMatch(count.textContent, /\//);
        assert.equal(count.style.color, '');
        f.respond(online, zip(stored), { path: '/user/images/long.png' });
        const expected = 'AB' + preview.value;
        await f.debug.generateImage(preview.value);
        assert.equal(f.calls.at(-2).body.input, expected);
    }
});

for (const genProxy of [false, true]) {
    test('Latent ' + (genProxy ? '代理' : '直连') + '完整提交，超长时显示站点原因且不重发', async t => {
        const f = styleFixture(t);
        f.change('gen-site', 'moss');
        f.settings.genProxy = genProxy;
        const desc = '海面'.repeat(3000) + '，远处有船';
        const message = 'Prompt exceeds the site limit.';
        const status = genProxy ? 422 : 400;
        const body = genProxy ? { error: 'invalid_prompt', message } : { statusCode: status, message };
        f.respond(online, Response.json(body, { status }));
        await assert.rejects(f.debug.generateForFloor(-1, desc), err => err.status === status && err.message.includes(message));
        const posts = f.calls.filter(r => r.method === 'POST');
        assert.equal(posts.length, 1);
        assert.equal(posts[0].body[genProxy ? 'prompt' : 'input'], 'soft light\n' + desc);
        assert.ok(f.el('status').textContent.includes(message));
    });
}

test('Latent 能显示纯文本和排队后的错误，站点没说明时仍提示参数超出范围', async t => {
    const f = fixture(t, { genProxy: true });
    f.respond(online, new Response('Prompt too long', { status: 413 }),
        online, Response.json({}, { status: 422 }),
        online, { id: 'job', status: 'failed', errorCode: 'validation', errorMessage: 'Prompt rejected by worker' });
    await assert.rejects(f.debug.genImageUnified('风'), /413.*Prompt too long/);
    await assert.rejects(f.debug.genImageUnified('风'), /422.*生图参数超出范围/);
    await assert.rejects(f.debug.genImageUnified('风'), /Prompt rejected by worker/);
});

test('Latent 同时套用韩系和 moss提取，只将规则发给提取模型，切回原站恢复原规则', async t => {
    const rules = [
        { id: 'normal', name: '日常', text: 'NORMAL_RULES' },
        { id: 'long', name: 'MOSS提取长版', text: 'UNRELATED_RULES' },
        { id: 'short', name: ' MOSS 提取 ', text: 'MOSS_RULES' },
    ];
    const f = styleFixture(t, { rulesJson: JSON.stringify(rules), rulesId: 'normal' });
    f.change('gen-site', 'moss');
    assert.equal(f.el('rules-p').value, 'short');
    assert.equal(f.el('rules').value, 'MOSS_RULES');
    assert.equal(f.el('style').value, 'kr');
    assert.equal(f.settings.rulesId, 'normal');
    assert.equal(f.settings.extRules, 'NORMAL_RULES');
    f.respond({ choices: [{ message: { content: 'rain' } }] }, online, zip(stored), { path: '/user/images/scene.png' });
    await f.debug.runExtract('雨天', '', {});
    assert.equal(f.calls[0].url, 'https://extract.test/v1/chat/completions');
    const content = f.calls[0].body.messages[1].content;
    assert.match(content, /MOSS_RULES/);
    assert.match(content, /ANCHOR_PRIVATE/);
    assert.doesNotMatch(content, /NORMAL_RULES|UNRELATED_RULES|<camera>/);
    await f.debug.generateImage(f.el('preview').value);
    assert.equal(f.calls[2].body.input, 'soft light\nrain');
    f.change('rules', 'EDITED_MOSS');
    assert.equal(JSON.parse(f.settings.rulesJson)[2].text, 'EDITED_MOSS');
    const reload = fixture(t, JSON.parse(JSON.stringify(f.settings)));
    assert.equal(reload.el('rules').value, 'EDITED_MOSS');
    reload.change('gen-site', 'daily');
    assert.equal(reload.el('rules-p').value, 'normal');
    assert.equal(reload.el('rules').value, 'NORMAL_RULES');
    reload.respond({ choices: [{ message: { content: 'rain' } }] });
    await reload.debug.callSubAI('雨天', '', null);
    assert.match(reload.calls[0].body.messages[1].content, /NORMAL_RULES/);
    assert.doesNotMatch(reload.calls[0].body.messages[1].content, /MOSS_RULES|EDITED_MOSS/);
});

test('MOSS 可换绑、改名、删除和重选提取规则，空规则不带上原来的长规则', async t => {
    const presets = [
        { id: 'daily', name: '日常', text: 'LONG_RULE' },
        { id: 'empty', name: '空规则', text: '' },
        { id: 'named', name: 'moss', text: 'ONE_SCENE' },
    ];
    const f = styleFixture(t, { rulesJson: JSON.stringify(presets), rulesId: 'daily' });
    f.change('gen-site', 'moss');
    assert.equal(f.el('rules-p').value, 'named');
    assert.equal(f.settings.latentRulesId, 'named');
    f.change('rules-p', 'empty');
    f.w.prompt = () => '极简';
    f.w.document.querySelector('.sdg-p-ren[data-k=rules]').click();
    f.change('gen-site', 'daily');
    assert.equal(f.el('rules').value, 'LONG_RULE');
    f.change('gen-site', 'moss');
    assert.equal(f.el('rules-p').value, 'empty');
    assert.match(f.el('latent-style-hint').textContent, /韩系.*极简/);
    f.respond({ choices: [{ message: { content: 'day' } }] });
    await f.debug.callSubAI('白天', '', null);
    assert.doesNotMatch(f.calls[0].body.messages[1].content, /【提取规则】|LONG_RULE|ONE_SCENE/);
    f.w.confirm = () => true;
    const del = f.w.document.querySelector('.sdg-p-del[data-k=rules]');
    del.click();
    assert.equal(f.el('rules-p').value, 'named');
    del.click();
    assert.equal(f.el('rules-p').value, 'daily');
    assert.equal(f.settings.latentRulesId, '');
    assert.match(f.el('latent-style-hint').textContent, /沿用常规提取规则/);
    assert.equal(f.settings.extRules, 'LONG_RULE');
});

function boundCards(t, { siteRules = true } = {}) {
    const rules = [
        { id: 'wide', name: '远景', text: 'WIDE_RULE' },
        { id: 'close', name: '近景', text: 'CLOSE_RULE' },
    ];
    if (siteRules) rules.push({ id: 'm', name: 'moss提取', text: 'MOSS_RULE' });
    const f = styleFixture(t, {
        rulesJson: JSON.stringify(rules), rulesId: 'wide', anchorsId: 'a',
        anchorsJson: JSON.stringify([{ id: 'a', name: '甲锚点', text: 'A_ANCHOR' }, { id: 'b', name: '乙锚点', text: 'B_ANCHOR' }]),
        cardBinds: {
            'a.png': { name: '甲', style: 'plain', common: '', anchors: 'a', rules: 'wide' },
            'b.png': { name: '乙', style: 'ink', common: 'common', anchors: 'b', rules: 'close' },
        },
    });
    const ctx = f.w.SillyTavern.getContext();
    ctx.characterId = 0;
    ctx.characters = [{ name: '甲', avatar: 'a.png' }, { name: '乙', avatar: 'b.png' }];
    f.debug.cardBindOnOpen();
    return { ...f, ctx };
}

test('Latent 上从甲换到乙，站点画风和规则优先，退出时自动恢复乙的四项及原分层开关', async t => {
    const f = boundCards(t);
    const { ctx, settings, change, debug, el } = f;
    const original = JSON.stringify(settings.cardBinds);
    change('gen-site', 'moss');
    ctx.characterId = 1;
    debug.cardBindOnOpen();
    assert.equal(el('style').value, 'kr');
    assert.equal(el('rules-p').value, 'm');
    assert.equal(el('rules').value, 'MOSS_RULE');
    assert.equal(el('cardbind-rules').value, 'close');
    assert.equal(el('anch-p').value, 'b');
    assert.equal(el('style-common').value, '');
    assert.equal(debug.buildFinalPrompt('gate'), 'soft light\ngate');
    f.respond({ choices: [{ message: { content: 'gate' } }] }, { choices: [{ message: { content: 'gate' } }] });
    await debug.callSubAI('门口', '', null);
    const atSite = f.calls[0].body.messages[1].content;
    assert.match(atSite, /MOSS_RULE/);
    assert.match(atSite, /B_ANCHOR/);
    assert.doesNotMatch(atSite, /A_ANCHOR|WIDE_RULE|CLOSE_RULE|COMMON_PRIVATE/);
    change('anch-p', 'a');
    change('cardbind-rules', 'wide'); // 尚未点绑定
    change('gen-site', 'daily');
    assert.equal(el('gen-site').value, 'daily');
    assert.equal(el('style').value, 'ink');
    assert.equal(el('style-common').value, 'common');
    assert.equal(el('anch-p').value, 'b');
    assert.equal(el('rules-p').value, 'close');
    assert.equal(el('cardbind-rules').value, 'close');
    assert.equal(el('layered').checked, true);
    assert.equal(debug.buildFinalPrompt('gate'), 'ink, gate\n\nCOMMON_PRIVATE');
    assert.match(el('status').textContent, /已恢复「乙」/);
    await debug.callSubAI('门口', '', null);
    const normal = f.calls[1].body.messages[1].content;
    assert.match(normal, /CLOSE_RULE/);
    assert.match(normal, /B_ANCHOR/);
    assert.doesNotMatch(normal, /MOSS_RULE|A_ANCHOR|WIDE_RULE/);
    assert.equal(JSON.stringify(settings.cardBinds), original);
    change('gen-site', 'moss');
    assert.equal(el('rules-p').value, 'm');
    assert.equal(el('style').value, 'kr');
});

test('离开 Latent 按角色绑定重新套用四项，忽略进入前的临时改动及普通站点间的切换', t => {
    const { change, el, debug, w } = boundCards(t);
    change('style', 'ink');
    change('style-common', 'common');
    change('anch-p', 'b');
    change('rules-p', 'close');
    change('gen-site', 'moss');
    change('gen-site', 'daily');
    assert.equal(el('style').value, 'plain');
    assert.equal(el('style-common').value, '');
    assert.equal(el('anch-p').value, 'a');
    assert.equal(el('rules-p').value, 'wide');
    assert.equal(debug.buildFinalPrompt('day'), 'watercolor, day');
    change('rules-p', 'close');
    w.prompt = () => '第二个普通站';
    el('gen-site-add').click();
    change('gen-site', 'daily');
    assert.equal(el('rules-p').value, 'close');
});

test('Latent 上给角色换绑规则不会把站点预设写入角色卡，也不会覆盖站点绑定', t => {
    const { settings, change, el } = boundCards(t);
    change('gen-site', 'moss');
    change('cardbind-rules', 'close');
    assert.equal(settings.cardBinds['a.png'].rules, 'wide');
    el('cardbind-save').click();
    assert.equal(settings.cardBinds['a.png'].rules, 'close');
    assert.equal(settings.cardBinds['a.png'].style, 'plain');
    assert.equal(settings.cardBinds['a.png'].common, '');
    assert.equal(el('rules-p').value, 'm');
    assert.equal(el('style').value, 'kr');
    assert.equal(el('rules').value, 'MOSS_RULE');
    change('gen-site', 'daily');
    assert.equal(el('rules-p').value, 'close');
    assert.equal(settings.extRules, 'CLOSE_RULE');
    const profile = JSON.parse(settings.genProfilesJson).find(p => p.id === 'moss');
    assert.equal(profile.latentStyleId, 'kr');
    assert.equal(profile.latentRulesId, 'm');
});

test('没有站点专用提取规则时沿用当前角色规则，退出 Latent 时跳过不存在的绑定', async t => {
    const f = boundCards(t, { siteRules: false });
    f.change('gen-site', 'moss');
    f.ctx.characterId = 1;
    f.debug.cardBindOnOpen();
    assert.equal(f.el('style').value, 'kr');
    assert.equal(f.el('rules-p').value, 'close');
    assert.equal(f.settings.latentRulesId, '');
    f.respond({ choices: [{ message: { content: 'gate' } }] });
    await f.debug.callSubAI('门口', '', null);
    assert.match(f.calls[0].body.messages[1].content, /CLOSE_RULE/);
    f.settings.cardBinds['b.png'].rules = 'gone';
    f.change('gen-site', 'daily');
    assert.equal(f.el('rules-p').value, 'close');
    assert.match(f.el('cardbind-info').textContent, /提取规则「已删除」/);
    assert.equal(f.el('style').value, 'ink');
});

test('删除 Latent、切到新站点或改成普通地址也会恢复角色绑定，小手机独立选站不触发恢复', async t => {
    const f = boundCards(t);
    const { w, el, change } = f;
    change('gen-site', 'moss');
    change('anch-p', 'b');
    f.respond({ data: [{ b64_json: image }] }, { path: '/user/images/day.png' });
    await w.jijiDrawgen.draw('phone', 'daily');
    assert.equal(el('anch-p').value, 'b');
    assert.equal(el('gen-site').value, 'moss');
    w.prompt = () => '新站';
    el('gen-site-add').click();
    assert.equal(el('anch-p').value, 'a');
    change('gen-site', 'moss');
    change('anch-p', 'b');
    change('gen-endpoint', 'https://ordinary.test/v1');
    assert.equal(el('anch-p').value, 'a');
    change('gen-endpoint', 'https://latent.moe');
    change('anch-p', 'b');
    w.confirm = () => true;
    el('gen-site-del').click();
    assert.equal(el('anch-p').value, 'a');
    assert.equal(el('gen-site').value, 'daily');
});
