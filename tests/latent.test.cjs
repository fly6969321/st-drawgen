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

test('Latent 地址、Key、长度和种子本地检查失败时不发网络请求', async t => {
    const f = fixture(t);
    f.respond();
    await assert.rejects(f.debug.genImageUnified('风'.repeat(2001)), /2000/);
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
