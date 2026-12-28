const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8')
    .replace('window.__sdgDebug = {', 'window.__sdgDebug = { testGenConnection,');
const BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jNioAAAAASUVORK5CYII=';
const DATA = 'data:image/png;base64,' + BASE64;
const SIGNED = 'https://cdn.test/image.png?token=a%2Bb&expires=123&sig=x%2Fy%3D';
const LOCAL = 'images/user/sdg_123_abc.png';
const XIADENG_BASE = 'https://ai01.teleapi.top/draw-api/v1';
const XIADENG_URL = XIADENG_BASE + '/images/generations';
const PNG_BYTES = Uint8Array.from(atob(BASE64), c => c.charCodeAt(0));
const clone = value => JSON.parse(JSON.stringify(value));

function fixture(t, overrides = {}) {
    const dom = new JSDOM('<!doctype html><body><div id="extensions_settings"></div><div id="chat"><div class="mes" mesid="0"><div class="mes_text">image###a cat###</div><div class="mes_buttons"></div></div></div><textarea id="send_textarea"></textarea></body>', {
        url: 'https://tavern.test/', runScripts: 'outside-only',
        virtualConsole: new VirtualConsole().on('jsdomError', error => { throw error; }),
    });
    t.after(() => dom.window.close());
    const w = dom.window, timers = new Map(), calls = [], saves = [];
    let timerId = 0, downloads = 0, uploads = 0, proxied = 0, downloadOk = true, uploadOk = true, proxyOk = false;
    w.setTimeout = (fn, ms = 0) => { timers.set(++timerId, { fn, ms }); return timerId; };
    w.clearTimeout = id => timers.delete(id);
    const msg = { mes: 'image###a cat###', is_user: false, extra: {}, swipe_id: 0, swipes: ['image###a cat###'], swipe_info: [{ extra: {} }] };
    const settings = Object.assign({
        sdgBuiltinSeeded17: true, genEndpoint: 'https://images.test/v1', genModel: 'test-image', genKey: 'test-only',
        genProxy: false, genTimeout: 300, genFixedPrompt: '', genPostfixPrompt: '',
        autoExtract: false, autoGenerate: false, imageKeepCount: 0,
    }, overrides);
    const ctx = { chat: [msg], extensionSettings: { 'st-drawgen': settings }, saveSettingsDebounced() {},
        saveChat() { saves.push(JSON.stringify(this.chat)); }, getRequestHeaders: () => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'test-only' }) };
    w.SillyTavern = { getContext: () => ctx };
    const response = (data, status = 200) => ({
        ok: status >= 200 && status < 300, status,
        headers: { get: key => key.toLowerCase() === 'content-type' ? 'application/json' : null },
        text: async () => typeof data === 'string' ? data : JSON.stringify(data), json: async () => data,
    });
    let respond = () => response({ choices: [{ message: { content: '![](' + SIGNED + ')' } }] });
    w.fetch = async (url, options = {}) => {
        const u = String(url);
        const apiUrl = u.startsWith('/proxy/') ? decodeURIComponent(u.slice('/proxy/'.length)) : u;
        const generation = /^https:\/\/(?:images\.test|demo\.yeelo\.fun|mengmaai\.pro)\/v1\/(?:chat\/completions|images\/generations)$/.test(apiUrl) || u === '/api/backends/chat-completions/generate';
        const xiadengGeneration = /^https:\/\/ai01\.teleapi\.top\/(?:draw-api\/)?v1\/(?:chat\/completions|images\/generations)$/.test(apiUrl);
        const taskQuery = /^https:\/\/demo\.yeelo\.fun\/v1\/images\/tasks\/.+$/.test(apiUrl);
        const modelsQuery = apiUrl === 'https://demo.yeelo.fun/v1/models' || apiUrl === XIADENG_BASE + '/models'
            || apiUrl === 'https://mengmaai.pro/v1/models' || u === '/api/backends/chat-completions/status';
        if (generation || xiadengGeneration || taskQuery || modelsQuery) {
            const call = { url: u, apiUrl, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : undefined, headers: options.headers || {}, signal: options.signal, credentials: options.credentials };
            calls.push(call);
            return respond(call);
        }
        if (u === SIGNED) {
            downloads++;
            if (!downloadOk) throw new TypeError('Failed to fetch');   // 跨域被拦就是这个样子
            return { ok: true, status: 200, blob: async () => new w.Blob([PNG_BYTES], { type: 'image/png' }) };
        }
        if (u.indexOf('/proxy/') === 0) {
            proxied++;
            const inner = decodeURIComponent(u.slice('/proxy/'.length));
            assert.equal(options.credentials, 'same-origin', '走酒馆代理要带同源凭据（CSRF）');
            assert.equal(Object.keys(options.headers || {}).some(k => /authorization/i.test(k)), false, '绝不把 API 密钥转发给图片站');
            if (!proxyOk || inner !== SIGNED) return { ok: false, status: 404, text: async () => 'not found' };
            return { ok: true, status: 200, blob: async () => new w.Blob([PNG_BYTES], { type: 'image/png' }) };
        }
        if (u === '/api/images/upload') {
            uploads++;
            if (!uploadOk) return { ok: false, status: 500, text: async () => 'upload failed' };
            return { ok: true, status: 200, json: async () => ({ path: '/' + LOCAL }) };
        }
        throw new Error('unexpected fetch（不得下载其它外链、调用 CORS 代理或上传酒馆）: ' + u);
    };
    w.eval(source);
    const [id, timer] = timers.entries().next().value; timers.delete(id); timer.fn();
    const debug = w.__sdgDebug;
    debug.setImage(msg, 0, 'images/user/old.png'); debug.syncSwipeExtra(msg); debug.renderFloorImage(0);
    const finish = async promise => {
        let done = false, result, error;
        promise.then(value => { result = value; done = true; }, reason => { error = reason; done = true; });
        for (let n = 0; n < 200 && !done; n++) {
            for (let i = 0; i < 10; i++) await Promise.resolve();
            await new Promise(resolve => setImmediate(resolve));
            for (const [id, task] of Array.from(timers)) if ((task.ms <= 60 || task.ms === 2000) && timers.delete(id)) task.fn();
        }
        assert.equal(done, true, '异步生图和必要的聊天保存应完成');
        if (error) throw error;
        return result;
    };
    const runAllTimers = async () => {
        /* 固定轮数空转（不因当前没有定时器就提前退出）：jsdom 的 FileReader 等
           在好几层微任务/宏任务之后才落地，循环要一直泵到它完成 */
        for (let n = 0; n < 300; n++) {
            for (const [id, task] of Array.from(timers.entries())) { timers.delete(id); task.fn(); }
            for (let i = 0; i < 20; i++) await Promise.resolve();
            await new Promise(resolve => setImmediate(resolve));
        }
    };
    return { w, msg, settings, ctx, calls, saves, debug, finish, runAllTimers, response, respond(fn) { respond = fn; },
        setDownload(v) { downloadOk = v; }, setUpload(v) { uploadOk = v; }, setProxy(v) { proxyOk = v; },
        downloads: () => downloads, uploads: () => uploads, proxied: () => proxied };
}

test('接口回外链：先下载、再上传酒馆，聊天里落成本地路径', async t => {
    const f = fixture(t);
    assert.equal(await f.finish(f.debug.generateForFloor(0, '', 0)), LOCAL);
    assert.equal(f.calls.length, 1, '只发一次生图请求');
    assert.equal(f.downloads(), 1, '外链被下载一次');
    assert.equal(f.uploads(), 1, '上传酒馆一次');
    assert.equal(f.debug.getImage(f.msg, 0), LOCAL, '图库存本地路径，不存会过期的外链');
    assert.ok(f.saves.length > 0);
    const saved = JSON.parse(f.saves.at(-1))[0];
    assert.equal(saved.extra.sdg_gal['0']['0'].list.at(-1), LOCAL);
});

test('接口回图片数据（base64）：上传酒馆、写进聊天，不再只弹预览', async t => {
    const f = fixture(t);
    f.respond(() => f.response({ choices: [{ message: { content: '![](' + DATA + ')' } }] }));
    assert.equal(await f.finish(f.debug.generateForFloor(0, '', 0)), LOCAL);
    assert.equal(f.calls.length, 1, '200 图片数据响应不会触发重复付费请求');
    assert.equal(f.downloads(), 0, 'base64 无需下载');
    assert.equal(f.uploads(), 1);
    assert.equal(f.debug.getImage(f.msg, 0), LOCAL, 'base64 也落进聊天');
    assert.equal(f.w.document.querySelector('#sdg-image-preview'), null, '不再只弹临时预览');
    assert.equal(f.w.document.querySelector('.sdg-img').getAttribute('src'), LOCAL);
    assert.ok(f.saves.length > 0);
});

test('上传失败：退回内嵌数据，仍写进聊天', async t => {
    const f = fixture(t);
    f.respond(() => f.response({ choices: [{ message: { content: '![](' + DATA + ')' } }] }));
    f.setUpload(false);
    assert.equal(await f.finish(f.debug.generateForFloor(0, '', 0)), DATA);
    assert.equal(f.uploads(), 1);
    assert.equal(f.debug.getImage(f.msg, 0), DATA, '上传失败保留内嵌数据当兜底');
    assert.ok(f.saves.length > 0);
});

test('直连和酒馆代理都下不动：退回原始外链，不假装上传', async t => {
    const f = fixture(t);
    f.setDownload(false);
    assert.equal(await f.finish(f.debug.generateForFloor(0, '', 0)), SIGNED);
    assert.equal(f.downloads(), 1, '先试直连');
    assert.equal(f.proxied(), 1, '直连被拦后试过酒馆代理');
    assert.equal(f.uploads(), 0, '没拿到图片数据就不上传');
    assert.equal(f.debug.getImage(f.msg, 0), SIGNED);
});

test('直连被跨域拦住时改走酒馆 /proxy/ 代下载，仍存成本地文件', async t => {
    const f = fixture(t);
    f.setDownload(false); f.setProxy(true);
    assert.equal(await f.finish(f.debug.generateForFloor(0, '', 0)), LOCAL);
    assert.equal(f.downloads(), 1, '先试直连');
    assert.equal(f.proxied(), 1, '直连被拦后走酒馆代理');
    assert.equal(f.uploads(), 1, '代理拿到图片数据后照常上传');
    assert.equal(f.debug.getImage(f.msg, 0), LOCAL, '最终存的是本地路径，不是会过期的外链');
});

test('images 接口返回 url：同样下载 + 上传，落本地路径', async t => {
    const f = fixture(t, { genEndpoint: 'https://images.test/v1/images/generations' });
    f.respond(() => f.response({ data: [{ url: SIGNED }] }));
    assert.equal(await f.finish(f.debug.generateForFloor(0, '', 0)), LOCAL);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].body.response_format, 'b64_json', '先要图片数据');
    assert.equal(f.downloads(), 1, '站点仍回外链时才需要下载');
    assert.equal(f.uploads(), 1);
    assert.equal(f.debug.getImage(f.msg, 0), LOCAL);
});

test('images 接口回 b64_json：不下载、直接上传存本地', async t => {
    const f = fixture(t, { genEndpoint: 'https://images.test/v1/images/generations' });
    f.respond(() => f.response({ data: [{ b64_json: BASE64 }] }));
    assert.equal(await f.finish(f.debug.generateForFloor(0, '', 0)), LOCAL);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].body.response_format, 'b64_json');
    assert.equal(f.downloads(), 0, '拿到图片数据就不用下载，不受跨域影响');
    assert.equal(f.uploads(), 1);
    assert.equal(f.debug.getImage(f.msg, 0), LOCAL);
});

test('站点返回格式配置为 url：images 首发请求直接发送 url', async t => {
    const f = fixture(t, { genEndpoint: 'https://images.test/v1/images/generations', genResponseFormat: 'url' });
    f.respond(() => f.response({ data: [{ url: SIGNED }] }));
    assert.equal(await f.finish(f.debug.generateForFloor(0, '', 0)), LOCAL);
    assert.equal(f.calls.length, 1, '只支持 url 的站点不必先撞一次 b64_json 400');
    assert.equal(f.calls[0].body.response_format, 'url');
    assert.equal(f.downloads(), 1);
    assert.equal(f.uploads(), 1);
});

test('并发：全局已有生成时其它楼层不再付费，首个完成后解锁', async t => {
    const f = fixture(t);
    const second = { mes: 'image###second floor###', is_user: false, extra: {} };
    f.ctx.chat.push(second);
    const before = clone(second);
    let release;
    f.respond(() => new Promise(resolve => { release = resolve; }));
    const first = f.debug.generateForFloor(0, '', 0);
    assert.equal(f.calls.length, 1);
    assert.equal(await f.debug.generateForFloor(1, '', 0), '');
    assert.equal(f.calls.length, 1, '全局已有生成时其他楼层不再付费');
    assert.deepEqual(clone(second), before);
    release(f.response({ choices: [{ message: { content: '![](' + SIGNED + ')' } }] }));
    assert.equal(await f.finish(first), LOCAL);
    f.respond(() => f.response({ choices: [{ message: { content: '![](' + SIGNED + ')' } }] }));
    assert.equal(await f.finish(f.debug.generateForFloor(1, '', 0)), LOCAL, '首个请求完成后正常解锁');
    assert.equal(f.calls.length, 2);
});

test('失败重试开着：b64_json 被拒就改要 url 重试一次，其余请求不变', async t => {
    const f = fixture(t, { genEndpoint: 'https://images.test/v1/images/generations', genRetryOnce: true });
    f.respond(() => f.calls.length === 1
        ? f.response({ error: { message: 'Unsupported parameter: response_format' } }, 400)
        : f.response({ data: [{ url: SIGNED }] }));
    const result = await f.finish(f.debug.genImageUnified('a cat'));
    assert.equal(result.image, DATA, '外链被下载成图片数据');
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[0].body.response_format, 'b64_json', '先要图片数据');
    assert.equal(f.calls[1].body.response_format, 'url', '被拒后改要外链');
    const first = { ...f.calls[1].body }; first.response_format = 'b64_json';
    assert.deepEqual(first, f.calls[0].body, '只有 response_format 变了，其余请求不变');
});

test('配置 url 被拒且失败重试开着：对称地改要 b64_json，只重试一次', async t => {
    const f = fixture(t, {
        genEndpoint: 'https://images.test/v1/images/generations',
        genResponseFormat: 'url', genRetryOnce: true,
    });
    f.respond(() => f.calls.length === 1
        ? f.response({ error: { message: 'only response_format=b64_json supported' } }, 400)
        : f.response({ data: [{ b64_json: BASE64 }] }));
    const result = await f.finish(f.debug.genImageUnified('a cat'));
    assert.equal(result.image, DATA);
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[0].body.response_format, 'url');
    assert.equal(f.calls[1].body.response_format, 'b64_json');
});

test('xiadeng-image-1：按配置代理同步生图，只发 prompt 和尺寸，优先保存 Base64', async t => {
    for (const [genEndpoint, genProxy] of [
        [XIADENG_BASE, true],
        [XIADENG_URL + '/', true],
        [XIADENG_BASE, false],
    ]) {
        const f = fixture(t, {
            genEndpoint, genProxy, genModel: 'xiadeng-image-1', genChannel: 'auto',
            grokSize: '1*1', genQuality: 'high', genResponseFormat: 'url',
        });
        f.ctx.getRequestHeaders = () => ({
            'Content-Type': 'application/json', 'X-CSRF-Token': 'local-csrf',
            Authorization: 'Bearer local-tavern-secret', Cookie: 'local-tavern-cookie',
        });
        f.respond(() => f.response({ task_id: '', data: [{ url: SIGNED, b64_json: BASE64 }] }));

        assert.equal(await f.finish(f.debug.generateForFloor(0, 'a cat', 0)), LOCAL);
        const expectedUrl = genProxy ? '/proxy/' + encodeURIComponent(XIADENG_URL) : XIADENG_URL;
        assert.deepEqual(f.calls.map(call => [call.method, call.url]), [['POST', expectedUrl]]);
        const post = f.calls[0];
        assert.deepEqual(post.body, { prompt: 'a cat', size: '1*1' });
        const headers = Object.fromEntries(Object.entries(post.headers).map(([key, value]) => [key.toLowerCase(), value]));
        assert.equal(headers['content-type'], 'application/json');
        assert.equal(headers.authorization, 'Bearer test-only');
        assert.equal(headers.cookie, undefined);
        assert.equal(headers['x-csrf-token'], genProxy ? 'local-csrf' : undefined);
        if (genProxy) assert.equal(post.credentials, 'same-origin');
        assert.equal(f.downloads(), 0);
        assert.equal(f.uploads(), 1);
        const saved = JSON.parse(f.saves.at(-1))[0];
        assert.equal(saved.extra.sdg_gal['0']['0'].list.at(-1), LOCAL);
    }
});

test('agnes-image-2.5-flash：虾蹬按所填型号同步生图并保存到楼层', async t => {
    for (const [genEndpoint, genProxy] of [
        [XIADENG_BASE, true],
        [XIADENG_URL + '/', false],
    ]) {
        const f = fixture(t, {
            genEndpoint, genProxy, genModel: ' agnes-image-2.5-flash ', genChannel: 'auto',
            grokSize: '1024x1024', genQuality: 'high', genResponseFormat: 'url',
        });
        const status = f.w.document.querySelector('#sdg-status');
        await f.debug.testGenConnection();
        assert.match(status.textContent, genProxy ? /配置已填写/ : /请勾选/);
        await f.debug.fetchModels('gen');
        assert.match(status.textContent, /xiadeng-image-1 或 agnes-image-2\.5-flash/);
        assert.equal(f.calls.length, 0);

        f.respond(() => f.response({ task_id: '', data: [{ url: SIGNED, b64_json: BASE64 }] }));
        assert.equal(await f.finish(f.debug.generateForFloor(0, 'a cat', 0)), LOCAL);
        const expectedUrl = genProxy ? '/proxy/' + encodeURIComponent(XIADENG_URL) : XIADENG_URL;
        assert.deepEqual(f.calls.map(call => [call.method, call.url]), [['POST', expectedUrl]]);
        assert.deepEqual(f.calls[0].body, { prompt: 'a cat', size: '1*1', model: 'agnes-image-2.5-flash' });
        assert.equal(f.downloads(), 0);
        assert.equal(f.uploads(), 1);
        const saved = JSON.parse(f.saves.at(-1))[0];
        assert.equal(saved.extra.sdg_gal['0']['0'].list.at(-1), LOCAL);
    }
});

test('虾蹬型号在其他域名或接口路径仍使用通用请求体和默认尺寸', async t => {
    for (const [genEndpoint, genModel] of [
        ['https://images.test/v1/images/generations', 'xiadeng-image-1'],
        ['https://ai01.teleapi.top/v1/images/generations', 'xiadeng-image-1'],
        ['https://images.test/v1/images/generations', 'agnes-image-2.5-flash'],
        ['https://ai01.teleapi.top/v1/images/generations', 'agnes-image-2.5-flash'],
    ]) {
        const f = fixture(t, { genEndpoint, genModel, genProxy: true, grokSize: '' });
        f.respond(() => f.response({ data: [{ b64_json: BASE64 }] }));

        assert.equal((await f.finish(f.debug.genImageUnified('a cat'))).image, DATA);
        assert.deepEqual(f.calls.map(call => [call.method, call.url]), [['POST', genEndpoint]]);
        assert.deepEqual(f.calls[0].body, {
            model: genModel, prompt: 'a cat', n: 1, size: '1024x1024', response_format: 'b64_json',
        });
    }
});

test('虾蹬模型为空或有误时，连接检查和楼层生图同样报错且不发请求', async t => {
    for (const [genEndpoint, genModel] of [
        [XIADENG_BASE, ''],
        [XIADENG_URL, 'xiadeng-image-l'],
        [XIADENG_BASE, 'agnes-2.5-flash'],
    ]) {
        const f = fixture(t, { genEndpoint, genModel, genProxy: true });
        const expected = /虾蹬画站请手填模型 xiadeng-image-1 或 agnes-image-2\.5-flash/;

        await f.debug.testGenConnection();
        assert.match(f.w.document.querySelector('#sdg-status').textContent, expected);
        await assert.rejects(f.finish(f.debug.generateForFloor(0, 'a cat', 0)), expected);
        await assert.rejects(f.finish(f.debug.genImageUnified('a cat')), expected);
        assert.equal(f.calls.length, 0);
    }
});

test('xiadeng-image-1：空白和通用默认尺寸按 1*1 提交，其他数字尺寸沿用原数值', async t => {
    for (const [grokSize, size] of [
        ['', '1*1'],
        ['1024x1024', '1*1'],
        ['1024 × 1024', '1*1'],
        ['1x1', '1*1'],
        ['2048 X 1080', '2048*1080'],
        ['3840×2160', '3840*2160'],
        ['9*16', '9*16'],
        ['2K', '2K'],
        ['1024*1024', '1024*1024'],
    ]) {
        const f = fixture(t, { genEndpoint: XIADENG_BASE, genModel: 'xiadeng-image-1', genProxy: true, grokSize });
        f.respond(() => f.response({ data: [{ b64_json: BASE64 }] }));

        assert.equal((await f.finish(f.debug.genImageUnified('a cat'))).image, DATA);
        assert.equal(f.calls.length, 1);
        assert.deepEqual(f.calls[0].body, { prompt: 'a cat', size });
    }
});

test('xiadeng-image-1：代理网络中断、请求被拒或网关报错时只提交一次生图', async t => {
    for (const status of [null, 400, 502, 524]) {
        const f = fixture(t, {
            genEndpoint: XIADENG_BASE, genModel: 'xiadeng-image-1', genProxy: true, genRetryOnce: true, grokSize: '1*1',
        });
        f.respond(() => {
            if (status === null) throw new TypeError('Failed to fetch');
            if (status === 400) return f.response({ error: { message: 'Unsupported response_format' } }, status);
            return f.response('<!DOCTYPE html><html><title>Gateway error</title></html>', status);
        });

        const expected = status === null ? /Failed to fetch/ : new RegExp('HTTP ' + status);
        await assert.rejects(f.finish(f.debug.genImageUnified('a cat')), expected);
        assert.deepEqual(f.calls.map(call => [call.method, call.url]), [['POST', '/proxy/' + encodeURIComponent(XIADENG_URL)]]);
        assert.deepEqual(f.calls[0].body, { prompt: 'a cat', size: '1*1' });
    }
});

test('agnes-image-2.5-flash：虾蹬返回 502 或 524 时只提交一次生图', async t => {
    for (const [genEndpoint, genProxy, status] of [
        [XIADENG_BASE, true, 502],
        [XIADENG_URL, false, 524],
    ]) {
        const f = fixture(t, { genEndpoint, genProxy, genModel: 'agnes-image-2.5-flash', genRetryOnce: true });
        f.respond(() => f.response('<!DOCTYPE html><html><title>Gateway error</title></html>', status));

        await assert.rejects(f.finish(f.debug.generateForFloor(0, 'a cat', 0)), new RegExp('HTTP ' + status));
        const expectedUrl = genProxy ? '/proxy/' + encodeURIComponent(XIADENG_URL) : XIADENG_URL;
        assert.deepEqual(f.calls.map(call => [call.method, call.url]), [['POST', expectedUrl]]);
        assert.deepEqual(f.calls[0].body, { prompt: 'a cat', size: '1*1', model: 'agnes-image-2.5-flash' });
        assert.equal(f.uploads(), 0);
    }
});

function rejectNonGifFrameParameters(f, call) {
    if (call.method !== 'POST' || call.body.output_format === 'gif') return null;
    const field = ['frame_count', 'frame_duration_ms'].find(key => Object.hasOwn(call.body, key));
    return field ? f.response({ error: { message: field + ' 仅适用于 GIF 输出', type: 'invalid_request_error' } }, 400) : null;
}

test('YeeMagine：PNG 异步任务不带 GIF 参数，轮询 URL 后沿用本地下载与酒馆存图', async t => {
    const f = fixture(t, { genEndpoint: 'https://demo.yeelo.fun/v1', genModel: 'gpt-image-2.6' });
    let queries = 0;
    f.respond(call => {
        const invalidFrames = rejectNonGifFrameParameters(f, call);
        if (invalidFrames) return invalidFrames;
        if (call.method === 'POST') return f.response({ task_id: 'job_1', status: 'pending' });
        queries++;
        return f.response(queries === 1
            ? { data: { task_id: 'job_1', status: 'processing' } }
            : { data: { task_id: 'job_1', status: 'succeeded', result: { images: [{ url: SIGNED }] } } });
    });
    assert.equal(await f.finish(f.debug.generateForFloor(0, '', 0)), LOCAL);
    assert.equal(f.calls.length, 3, '一次 POST + 两次 GET，没有重复提交生图');
    const post = f.calls[0];
    assert.equal(post.url, 'https://demo.yeelo.fun/v1/images/generations');
    assert.equal(post.body.response_format, 'url');
    assert.equal(post.body.quality, 'auto');
    assert.equal(post.body.output_format, 'png');
    assert.equal(Object.hasOwn(post.body, 'frame_count'), false);
    assert.equal(Object.hasOwn(post.body, 'frame_duration_ms'), false);
    assert.equal(post.body.async, true);
    assert.equal(f.calls[1].url, 'https://demo.yeelo.fun/v1/images/tasks/job_1');
    assert.equal(f.calls[1].method, 'GET');
    assert.equal(f.calls[1].headers.Authorization, 'Bearer test-only');
    assert.equal(f.downloads(), 1);
    assert.equal(f.uploads(), 1);
    assert.equal(f.debug.getImage(f.msg, 0), LOCAL);
});

test('YeeMagine：兼容 data.taskId 和嵌套 result.data 的 base64 结果', async t => {
    const f = fixture(t, { genEndpoint: 'https://demo.yeelo.fun/v1/images/generations', genModel: 'gpt-image-2.6' });
    f.respond(call => call.method === 'POST'
        ? f.response({ data: { taskId: 'nested/job', status: 'queued' } })
        : f.response({ status: 'SUCCESS', result: { data: [{ b64_json: BASE64 }] } }));
    const result = await f.finish(f.debug.genImageUnified('nested'));
    assert.equal(result.image, DATA);
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].url, 'https://demo.yeelo.fun/v1/images/tasks/nested%2Fjob', '任务 ID 必须安全编码');
    assert.equal(f.downloads(), 0, 'base64 不再下载');
});

test('YeeMagine：任务失败只终止当前任务，绝不再次 POST', async t => {
    const f = fixture(t, { genEndpoint: 'https://demo.yeelo.fun/v1', genModel: 'gpt-image-2.6', genRetryOnce: true });
    f.respond(call => call.method === 'POST'
        ? f.response({ id: 'failed-job', status: 'pending' })
        : f.response({ id: 'failed-job', status: 'failed', error: { message: 'worker exploded' } }));
    await assert.rejects(f.finish(f.debug.genImageUnified('a cat')), /worker exploded/);
    assert.equal(f.calls.filter(call => call.method === 'POST').length, 1);
    assert.equal(f.calls.length, 2);
    assert.equal(f.uploads(), 0);
});

test('YeeMagine：站点若直接同步返图，仍走原路径，不多发任务查询', async t => {
    const f = fixture(t, { genEndpoint: 'https://demo.yeelo.fun/v1', genModel: 'gpt-image-2.6' });
    f.respond(() => f.response({ data: [{ b64_json: BASE64 }] }));
    const result = await f.finish(f.debug.genImageUnified('a cat'));
    assert.equal(result.image, DATA);
    assert.equal(f.calls.length, 1);
});

test('YeeMagine：代理同时覆盖任务提交和轮询，根地址与完整接口地址只拼一次路径', async t => {
    for (const genEndpoint of [
        'https://demo.yeelo.fun/',
        'https://demo.yeelo.fun/v1',
        'https://demo.yeelo.fun/v1/images/generations/',
    ]) {
        const f = fixture(t, { genEndpoint, genModel: 'gpt-image-2.6', genProxy: true });
        f.ctx.getRequestHeaders = () => ({
            'Content-Type': 'application/json', 'x-csrf-token': 'local-csrf',
            Authorization: 'Bearer local-tavern-secret', Cookie: 'local-tavern-cookie',
        });
        let queries = 0;
        f.respond(call => {
            const invalidFrames = rejectNonGifFrameParameters(f, call);
            if (invalidFrames) return invalidFrames;
            if (call.method === 'POST') return f.response({ task_id: 'proxy/job', status: 'pending' });
            return f.response(++queries === 1
                ? { task_id: 'proxy/job', status: 'processing' }
                : { status: 'succeeded', data: [{ b64_json: BASE64 }] });
        });
        assert.equal(await f.finish(f.debug.generateForFloor(0, '', 0)), LOCAL);
        assert.deepEqual(f.calls.map(call => [call.method, call.url]), [
            ['POST', '/proxy/' + encodeURIComponent('https://demo.yeelo.fun/v1/images/generations')],
            ['GET', '/proxy/' + encodeURIComponent('https://demo.yeelo.fun/v1/images/tasks/proxy%2Fjob')],
            ['GET', '/proxy/' + encodeURIComponent('https://demo.yeelo.fun/v1/images/tasks/proxy%2Fjob')],
        ], genEndpoint + '：只提交一次，查询相同任务，不直连或改走 chat');
        for (const call of f.calls) {
            const headers = Object.fromEntries(Object.entries(call.headers).map(([key, value]) => [key.toLowerCase(), value]));
            assert.equal(headers.authorization, 'Bearer test-only', 'API Key 必须保留，不使用酒馆本地 Authorization');
            assert.equal(headers['x-csrf-token'], 'local-csrf', '同源代理需要酒馆 CSRF');
            assert.equal(headers.cookie, undefined, '不把本地 Cookie 放进转发头');
            assert.equal(call.credentials, 'same-origin');
            assert.ok(call.signal, '提交和查询都携带停止信号');
            assert.equal(call.signal, f.calls[0].signal, '整个任务共用同一个停止信号');
        }
        assert.equal(f.calls[0].headers['Content-Type'], 'application/json');
        assert.equal(f.calls[0].body.output_format, 'png');
        assert.equal(Object.hasOwn(f.calls[0].body, 'frame_count'), false);
        assert.equal(Object.hasOwn(f.calls[0].body, 'frame_duration_ms'), false);
        assert.equal(f.calls[0].body.async, true);
        assert.equal(f.downloads(), 0);
        assert.equal(f.uploads(), 1);
        assert.equal(f.debug.getImage(f.msg, 0), LOCAL);
    }
});

test('YeeMagine：提交后切到直连站点，原任务仍用原站点的代理和 Key 查询', async t => {
    const yee = { id: 'yee', name: 'YeeMagine', endpoint: 'https://demo.yeelo.fun/v1', key: 'yee-test-key', model: 'gpt-image-2.6', proxy: true };
    const direct = { id: 'direct', name: '直连站点', endpoint: 'https://images.test/v1', key: 'direct-test-key', model: 'test-image', proxy: false };
    const f = fixture(t, {
        genEndpoint: yee.endpoint, genKey: yee.key, genModel: yee.model, genProxy: yee.proxy,
        genProfileId: yee.id, genProfilesJson: JSON.stringify([yee, direct]),
    });
    let returnTask;
    f.respond(call => call.method === 'POST'
        ? new Promise(resolve => { returnTask = resolve; })
        : f.response({ status: 'succeeded', data: [{ b64_json: BASE64 }] }));

    const pending = f.debug.generateForFloor(0, '', 0);
    assert.equal(f.calls.length, 1, '切站前已提交生成请求');
    const sites = f.w.document.querySelector('#sdg-gen-site');
    sites.value = direct.id;
    sites.dispatchEvent(new f.w.Event('change', { bubbles: true }));
    returnTask(f.response({ task_id: 'site-switch-job', status: 'pending' }));

    assert.equal(await f.finish(pending), LOCAL);
    assert.equal(f.settings.genProxy, false);
    assert.equal(f.settings.genKey, direct.key);
    assert.deepEqual(f.calls.map(call => [call.method, call.url]), [
        ['POST', '/proxy/' + encodeURIComponent(yee.endpoint + '/images/generations')],
        ['GET', '/proxy/' + encodeURIComponent(yee.endpoint + '/images/tasks/site-switch-job')],
    ]);
    for (const call of f.calls) {
        assert.equal(call.headers.Authorization, 'Bearer ' + yee.key);
        assert.equal(call.credentials, 'same-origin');
    }
});

test('YeeMagine：返回格式被拒后重试仍提交 PNG 异步任务，不附加 GIF 参数', async t => {
    for (const genProxy of [false, true]) {
        const f = fixture(t, {
            genEndpoint: 'https://demo.yeelo.fun/v1', genModel: 'gpt-image-2.6',
            genProxy, genRetryOnce: true,
        });
        let posts = 0;
        f.respond(call => {
            const invalidFrames = rejectNonGifFrameParameters(f, call);
            if (invalidFrames) return invalidFrames;
            if (call.method === 'POST') return ++posts === 1
                ? f.response({ error: { message: 'only response_format=b64_json supported' } }, 400)
                : f.response({ task_id: 'format-job', status: 'pending' });
            return f.response({ status: 'succeeded', data: [{ b64_json: BASE64 }] });
        });
        assert.equal((await f.finish(f.debug.genImageUnified('a cat'))).image, DATA);
        assert.deepEqual(f.calls.map(call => call.method), ['POST', 'POST', 'GET']);
        assert.equal(f.calls[0].body.response_format, 'url');
        assert.equal(f.calls[1].body.response_format, 'b64_json');
        for (const call of f.calls.filter(call => call.method === 'POST')) {
            assert.equal(call.body.output_format, 'png');
            assert.equal(call.body.async, true);
            assert.equal(Object.hasOwn(call.body, 'frame_count'), false);
            assert.equal(Object.hasOwn(call.body, 'frame_duration_ms'), false);
            assert.equal(call.url.startsWith('/proxy/'), genProxy);
        }
        assert.equal(f.calls[2].apiUrl, 'https://demo.yeelo.fun/v1/images/tasks/format-job');
    }
});

test('YeeMagine：代理查询期间点停止会取消同一个任务，不再轮询或重复提交', async t => {
    const f = fixture(t, { genEndpoint: 'https://demo.yeelo.fun/v1', genModel: 'gpt-image-2.6', genProxy: true });
    f.respond(call => {
        if (call.method === 'POST') return f.response({ task_id: 'stop-job', status: 'pending' });
        f.debug.onStop();
        return f.response({ task_id: 'stop-job', status: 'processing' });
    });
    await assert.rejects(f.finish(f.debug.genImageUnified('a cat')), /已取消/);
    assert.deepEqual(f.calls.map(call => call.method), ['POST', 'GET']);
    assert.ok(f.calls.every(call => call.url.startsWith('/proxy/')));
    assert.equal(f.calls[0].signal, f.calls[1].signal);
    assert.equal(f.calls[0].signal.aborted, true);
});

test('YeeMagine：代理 POST 网络中断即使开启失败重试也不补发，以免重复扣费', async t => {
    const f = fixture(t, {
        genEndpoint: 'https://demo.yeelo.fun/v1', genModel: 'gpt-image-2.6',
        genProxy: true, genRetryOnce: true,
    });
    f.respond(() => { throw new TypeError('Failed to fetch'); });
    await assert.rejects(f.finish(f.debug.genImageUnified('a cat')), /Failed to fetch/);
    assert.equal(f.calls.length, 1, '只发一次 POST，不改走直连或 chat');
    assert.equal(f.calls[0].url, '/proxy/' + encodeURIComponent('https://demo.yeelo.fun/v1/images/generations'));
    assert.equal(f.calls[0].method, 'POST');
    assert.equal(f.uploads(), 0);
});

const MENGMA = 'https://mengmaai.pro/v1';
const CORS_OFF = 'CORS proxy is disabled. Enable it in config.yaml or use the --corsProxy flag.';

test('猛犸：拉模型、测试与 Images 随站点代理开关，测试不需要预选模型', async t => {
    for (const [genEndpoint, genProxy] of [[MENGMA, true], [MENGMA, false], [MENGMA + '/images/generations/', true], ['https://mengmaai.pro', true]]) {
        const f = fixture(t, { genEndpoint, genProxy, genModel: '', genChannel: 'images', genResponseFormat: 'url' });
        f.ctx.getRequestHeaders = () => ({ 'X-CSRF-Token': 'csrf', Authorization: 'Bearer tavern-only' });
        f.respond(call => call.method === 'GET' ? f.response({ data: [{ id: 'image-A' }, { id: 'image-B' }] }) : f.response({ data: [{ url: SIGNED }] }));
        await f.debug.testGenConnection();
        assert.match(f.w.document.querySelector('#sdg-status').textContent, /模型列表.*成功|连接成功/);
        assert.equal(f.settings.genModel, '');
        await f.debug.fetchModels('gen');
        assert.deepEqual(clone(f.debug.activeProfile('gen').models), ['image-A', 'image-B']);
        assert.equal(f.settings.genModel, 'image-A');
        const result = await f.finish(f.debug.genImageUnified('sunset'));
        assert.equal(result.image, DATA);
        assert.deepEqual(f.calls.map(c => c.method), ['GET', 'GET', 'POST']);
        for (const call of f.calls) {
            const url = MENGMA + (call.method === 'GET' ? '/models' : '/images/generations');
            assert.equal(call.url, genProxy ? '/proxy/' + encodeURIComponent(url) : url);
            assert.equal(call.headers.Authorization, 'Bearer test-only');
            assert.equal(call.headers['X-CSRF-Token'], genProxy ? 'csrf' : undefined);
            assert.equal(call.credentials, genProxy ? 'same-origin' : undefined);
        }
        assert.equal(f.calls[2].body.response_format, 'url');
        assert.equal(f.calls[2].body.model, 'image-A');
        assert.equal(f.calls[2].body.async, undefined);
    }
});

test('猛犸：酒馆关闭跨域代理时仅模型查询可走内置 status，图片不改通道重发', async t => {
    const f = fixture(t, { genEndpoint: MENGMA, genProxy: true, genModel: '', genChannel: 'images', genRetryOnce: true });
    f.respond(call => call.url === '/api/backends/chat-completions/status'
        ? f.response({ data: [{ id: 'image-X' }] }) : f.response(CORS_OFF, 404));
    await f.debug.fetchModels('gen');
    assert.equal(f.settings.genModel, 'image-X');
    assert.match(f.w.document.querySelector('#sdg-status').textContent, /enableCorsProxy/);
    assert.equal(f.calls.length, 2);
    assert.deepEqual(f.calls[1].body, {
        chat_completion_source: 'custom', custom_url: MENGMA, custom_include_headers: 'Authorization: "Bearer test-only"',
    });
    await assert.rejects(f.debug.genImageUnified('sunset'), /enableCorsProxy/);
    assert.equal(f.calls.length, 3);
    assert.equal(f.calls[2].url, '/proxy/' + encodeURIComponent(MENGMA + '/images/generations'));
});

test('猛犸：网络异常、鉴权失败、站点返回网页或空列表均不误报成功', async t => {
    for (const [genProxy, body, status, expected] of [
        [false, null, 0, /直连.*代理/],
        [true, { error: { message: 'Unauthorized test-only' } }, 401, /401/],
        [true, '<html>Log in</html>', 200, /JSON|网页/],
        [true, { data: [] }, 200, /模型列表|可用模型/],
    ]) {
        const f = fixture(t, { genEndpoint: MENGMA, genProxy, genModel: '' });
        f.respond(() => {
            if (!status) throw new TypeError('Failed to fetch');
            return f.response(body, status);
        });
        await f.debug.testGenConnection();
        await f.debug.fetchModels('gen');
        const msg = f.w.document.querySelector('#sdg-status').textContent;
        assert.match(msg, expected);
        assert.doesNotMatch(msg, /成功|test-only|<html>/);
        assert.equal(f.settings.genModel, '');
        assert.deepEqual(f.calls.map(c => c.method), ['GET', 'GET']);
    }
});

test('猛犸：不借用酒馆密钥，指定 chat 模式继续用原通道', async t => {
    const empty = fixture(t, { genEndpoint: MENGMA, genProxy: true, genKey: '' });
    await empty.debug.fetchModels('gen');
    assert.match(empty.w.document.querySelector('#sdg-status').textContent, /Key/);
    assert.equal(empty.calls.length, 0);
    const chat = fixture(t, { genEndpoint: MENGMA, genProxy: true, genChannel: 'chat' });
    await chat.finish(chat.debug.genImageUnified('sunset'));
    assert.deepEqual(chat.calls.map(c => c.url), ['/api/backends/chat-completions/generate']);
});

test('YeeMagine：拉取模型和连接检查也走选定代理，未选模型时能先拉列表', async t => {
    for (const genEndpoint of ['https://demo.yeelo.fun', 'https://demo.yeelo.fun/v1/images/generations']) {
        const f = fixture(t, { genEndpoint, genModel: '', genProxy: true });
        f.ctx.getRequestHeaders = () => ({ 'X-CSRF-Token': 'model-csrf', Authorization: 'Bearer local-tavern-secret' });
        f.respond(() => f.response({ data: [{ id: 'gpt-image-2.6' }] }));
        await f.debug.fetchModels('gen');
        assert.equal(f.settings.genModel, 'gpt-image-2.6', '没有预先选模型也能代理拉取并选中');
        assert.deepEqual(clone(f.debug.activeProfile('gen').models), ['gpt-image-2.6']);
        await f.debug.testGenConnection();
        assert.equal(f.calls.length, 2, '拉取与连接检查各查询一次，不真生图');
        for (const call of f.calls) {
            assert.equal(call.method, 'GET');
            assert.equal(call.url, '/proxy/' + encodeURIComponent('https://demo.yeelo.fun/v1/models'));
            assert.equal(call.headers.Authorization, 'Bearer test-only');
            assert.equal(call.headers['X-CSRF-Token'], 'model-csrf');
            assert.equal(call.credentials, 'same-origin');
        }
    }
});

test('YeeMagine：连接检查区分模型列表不存在、代理未启用与鉴权失败，均不提交生图', async t => {
    const cases = [
        {
            name: '上游没有 models 接口', status: 404, body: { error: { message: 'Not Found' } },
            expected: /站点可达.*未提供模型列表.*手填模型/,
        },
        {
            name: '酒馆跨域代理未启用', status: 404,
            body: 'CORS proxy is disabled. Use --corsProxy or enableCorsProxy in config.yaml.',
            expected: /生图连接失败.*404.*enableCorsProxy/,
        },
        {
            name: '上游 API Key 无效', status: 401, body: { error: { message: 'Invalid API key' } },
            expected: /生图连接失败.*401.*Invalid API key/,
        },
    ];
    for (const item of cases) {
        const f = fixture(t, { genEndpoint: 'https://demo.yeelo.fun/v1', genModel: 'gpt-image-2.6', genProxy: true });
        f.respond(() => f.response(item.body, item.status));
        await f.debug.testGenConnection();
        const status = f.w.document.querySelector('#sdg-status').textContent;
        assert.match(status, item.expected, item.name);
        if (item.status === 404 && item.name === '上游没有 models 接口') {
            assert.match(status, /未生成图片/, '模型列表 404 不能判定生图接口不可用');
        } else {
            assert.doesNotMatch(status, /站点可达/, '代理或鉴权失败不能按缺少模型列表放行');
        }
        assert.equal(f.calls.length, 1, item.name + '：仅发一个模型 GET');
        assert.equal(f.calls[0].url, '/proxy/' + encodeURIComponent('https://demo.yeelo.fun/v1/models'));
        assert.equal(f.calls[0].method, 'GET');
        assert.equal(f.calls[0].body, undefined, '连接检查不发送生成请求体');
        assert.equal(f.uploads(), 0);
    }
});

test('普通生图站：请求体和 task_id 响应处理完全不变，不进入公益站轮询', async t => {
    const f = fixture(t, { genEndpoint: 'https://images.test/v1/images/generations', genModel: 'test-image' });
    f.respond(() => f.response({ task_id: 'must-not-poll', status: 'pending' }));
    await assert.rejects(f.finish(f.debug.genImageUnified('a cat')), /响应未包含图片/);
    assert.equal(f.calls.length, 1);
    for (const key of ['async', 'output_format', 'frame_count', 'frame_duration_ms']) {
        assert.equal(Object.hasOwn(f.calls[0].body, key), false, '普通站不增加 ' + key);
    }
});

test('失败重试开着：参数错误反复 400 只重试一次；无关 400 不重试', async t => {
    const f = fixture(t, { genEndpoint: 'https://images.test/v1/images/generations', genRetryOnce: true });
    f.respond(() => f.response({ error: { message: 'Unsupported response_format' } }, 400));
    await assert.rejects(f.finish(f.debug.genImageUnified('a cat')), /400/);
    assert.equal(f.calls.length, 2, '不循环尝试生图');
    const g = fixture(t, { genEndpoint: 'https://images.test/v1/images/generations', genRetryOnce: true });
    g.respond(() => g.response({ error: { message: 'Invalid size' } }, 400));
    await assert.rejects(g.finish(g.debug.genImageUnified('a cat')), /400/);
    assert.equal(g.calls.length, 1);
});

test('网络层失败（Failed to fetch）：不自动补发第二发，报错写明未重试', async t => {
    const f = fixture(t);
    const calls = [];
    f.w.fetch = async url => { calls.push(String(url)); throw new TypeError('Failed to fetch'); };
    globalThis.fetch = f.w.fetch;
    await assert.rejects(f.debug.genImageUnified('a cat'), /未自动重试/);
    assert.equal(calls.length, 1, '连接中断不代表站点没生成，再打一发就是重复扣费');
    assert.match(calls[0], /\/chat\/completions$/);
});

test('失败重试开着：站点明确回 404 换 images 兜底，共两发', async t => {
    const f = fixture(t, { genRetryOnce: true });
    f.respond(call => /chat\/completions/.test(call.url)
        ? f.response('not found', 404)
        : f.response({ data: [{ url: SIGNED }] }));
    const result = await f.finish(f.debug.genImageUnified('a cat'));
    assert.equal(f.calls.length, 2, 'chat 一发 + images 一发，共两发');
    assert.match(f.calls[0].url, /chat\/completions$/);
    assert.match(f.calls[1].url, /images\/generations$/);
    assert.equal(result.image, DATA, '兜底拿到外链后下载成图片数据');
});

test('旧的 DrawGenRecovered 引用（少了 user/ 前缀）会被纠正，楼层图裂可恢复', async t => {
    const f = fixture(t);
    const BROKEN = 'images/DrawGenRecovered/sdg_1_abc.png';
    const FIXED = 'user/images/DrawGenRecovered/sdg_1_abc.png';
    f.debug.setImage(f.msg, 0, BROKEN);
    f.msg.swipe_info[0].extra = JSON.parse(JSON.stringify(f.msg.extra));
    assert.equal(f.debug.getImage(f.msg, 0), FIXED, '显示层先纠正（数据还没动）');
    assert.equal(f.msg.extra.sdg_gal['0']['0'].list.at(-1), BROKEN);
    f.debug.healChatRecoveredRefs();
    assert.equal(f.msg.extra.sdg_gal['0']['0'].list.at(-1), FIXED, '数据纠正');
    assert.equal(f.msg.swipe_info[0].extra.sdg_gal['0']['0'].list.at(-1), FIXED, 'swipe 快照同步纠正');
    assert.equal(f.debug.healRecoveredUrl('images/other/x.png'), 'images/other/x.png', '只改这一个前缀，别的路径不碰');
    assert.equal(f.debug.healRecoveredUrl('user/images/DrawGenRecovered/x.png'), 'user/images/DrawGenRecovered/x.png', '已正确的引用不重复处理');
    assert.equal(f.debug.healRecoveredUrl('/images/DrawGenRecovered/y.png'), 'user/images/DrawGenRecovered/y.png', '带斜杠的也纠正');
    assert.equal(f.debug.healRecoveredUrl('http://127.0.0.1:8000/images/DrawGenRecovered/z.png'), 'user/images/DrawGenRecovered/z.png', '带域名的也纠正');
});

test('只存了外链会后台重试补存：下载恢复后把聊天里的外链换成本地路径', async t => {
    const f = fixture(t);
    f.setDownload(false);              // 生成时两条下载路都不通
    assert.equal(await f.finish(f.debug.generateForFloor(0, '', 0)), SIGNED);
    assert.equal(f.debug.getImage(f.msg, 0), SIGNED, '先只存了外链');
    f.setDownload(true);               // 网络恢复
    await f.runAllTimers();            // 跑到 90 秒那次补存
    assert.equal(f.debug.getImage(f.msg, 0), LOCAL, '外链被原地换成本地路径');
    const saved = JSON.parse(f.saves.at(-1))[0];
    assert.equal(saved.extra.sdg_gal['0']['0'].list.at(-1), LOCAL, '补存后落盘');
    assert.equal(f.calls.length, 1, '后台下载和上传补存不能再发付费生成请求');
});

test('打开聊天时扫尾：还能打开的旧外链被补存成本地路径', async t => {
    const f = fixture(t);
    f.debug.setImage(f.msg, 0, SIGNED);      // 模拟 1.8.11 时期留下的外链
    f.debug.syncSwipeExtra(f.msg);
    const saved = await f.finish(f.debug.sweepExternalLinks());
    assert.equal(saved, 1, '补存了一张');
    assert.equal(f.debug.getImage(f.msg, 0), LOCAL, '原地换成本地路径');
    assert.equal(f.uploads(), 1);
    assert.ok(f.saves.length > 0, '补存后落盘');
    assert.equal(f.calls.length, 0, '旧外链扫尾只下载和上传，不重新生成图片');
});

test('扫尾失败的外链：引用不动，且不再立刻重试', async t => {
    const f = fixture(t);
    f.debug.setImage(f.msg, 0, SIGNED);
    f.debug.syncSwipeExtra(f.msg);
    f.setDownload(false);
    assert.equal(await f.finish(f.debug.sweepExternalLinks()), 0, '下不动就跳过');
    assert.equal(f.debug.getImage(f.msg, 0), SIGNED, '失败不动引用');
    const downloadsBefore = f.downloads();
    f.setDownload(true);                      // 网络恢复，但这一轮记住了失败
    assert.equal(await f.finish(f.debug.sweepExternalLinks()), 0, '失败过的先不碰');
    assert.equal(f.downloads(), downloadsBefore, '没有再次请求');
    assert.equal(f.debug.getImage(f.msg, 0), SIGNED);
});

test('扫尾上限：一次打开最多试 3 条外链', async t => {
    const f = fixture(t);
    for (let s = 0; s < 5; s++) f.debug.setImage(f.msg, s, SIGNED + '&n=' + s);
    f.debug.syncSwipeExtra(f.msg);
    f.setDownload(false);
    await f.finish(f.debug.sweepExternalLinks());
    assert.equal(f.proxied(), 3, '最多试 3 条（失败也算次数，死链多也不会拖太久）');
});

test('生成通道=images：直接只打 images 接口，不先白打 chat', async t => {
    const f = fixture(t, { genChannel: 'images' });
    f.respond(() => f.response({ data: [{ b64_json: BASE64 }] }));
    assert.equal(await f.finish(f.debug.generateForFloor(0, '', 0)), LOCAL);
    assert.equal(f.calls.length, 1, '只发一发');
    assert.match(f.calls[0].url, /images\/generations$/);
});

test('生成通道=images：站点报错时只显示站点原话，后面不跟别的', async t => {
    const f = fixture(t, { genChannel: 'images' });
    f.respond(() => f.response({ error: { message: 'No available compatible accounts', type: 'api_error' } }, 503));
    let err;
    await f.finish(f.debug.genImageUnified('a cat')).catch(e => { err = e; });
    assert.equal(f.calls.length, 1, '只发一次请求');
    assert.equal(f.debug.formatGenError(err), '生图失败 503（images）：No available compatible accounts (api_error)');
});

test('生成通道=chat：只打 chat，站点 400 也不退 images', async t => {
    const f = fixture(t, { genChannel: 'chat' });
    f.respond(() => f.response({ error: { message: 'This model is not supported on the Chat Completions endpoint' } }, 400));
    await assert.rejects(f.finish(f.debug.genImageUnified('a cat')), /只用 chat/);
    assert.equal(f.calls.length, 1, '不退 images，只发 chat 一发');
    assert.match(f.calls[0].url, /chat\/completions$/);
});

test('生成通道=默认 + 失败重试开着：chat 400 时退 images', async t => {
    const f = fixture(t, { genRetryOnce: true });
    f.respond(call => /chat\/completions/.test(call.url)
        ? f.response({ error: { message: 'This model is not supported on the Chat Completions endpoint' } }, 400)
        : f.response({ data: [{ b64_json: BASE64 }] }));
    assert.equal(await f.finish(f.debug.generateForFloor(0, '', 0)), LOCAL);
    assert.equal(f.calls.length, 2, 'chat 一发 + images 一发');
});

test('失败重试默认关：chat 404 只发一发，报错提示可打开开关', async t => {
    const f = fixture(t);
    f.respond(() => f.response('not found', 404));
    await assert.rejects(f.finish(f.debug.genImageUnified('a cat')), /默认只打一次请求/);
    assert.equal(f.calls.length, 1, '每次只发一次生图请求');
    assert.match(f.calls[0].url, /chat\/completions$/);
});

test('失败重试默认关：images 直连站 b64 被拒也只发一发，报错带说明', async t => {
    const f = fixture(t, { genEndpoint: 'https://images.test/v1/images/generations' });
    f.respond(() => f.response({ error: { message: 'Unsupported parameter: response_format' } }, 400));
    await assert.rejects(f.finish(f.debug.genImageUnified('a cat')), /未自动改发重试/);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].body.response_format, 'b64_json');
});

test('失败重试开着也只多一发：chat 404 → images 再拒 b64 → 不发第三发', async t => {
    const f = fixture(t, { genRetryOnce: true });
    f.respond(call => /chat\/completions/.test(call.url)
        ? f.response('not found', 404)
        : f.response({ error: { message: 'Unsupported parameter: response_format' } }, 400));
    await assert.rejects(f.finish(f.debug.genImageUnified('a cat')), /400/);
    assert.equal(f.calls.length, 2, '换通道那一发已用掉重试预算');
});

test('失败重试开着：网络层失败仍不自动补发（可能已扣费）', async t => {
    const f = fixture(t, { genRetryOnce: true });
    const called = [];
    f.w.fetch = async url => { called.push(String(url)); throw new TypeError('Failed to fetch'); };
    globalThis.fetch = f.w.fetch;
    await assert.rejects(f.debug.genImageUnified('a cat'), /未自动重试/);
    assert.equal(called.length, 1, '连接中断不代表站点没生成，再打一发就是重复扣费');
});

test('生图超时在重试开关关闭或开启时都只发一次付费请求', async t => {
    for (const genRetryOnce of [false, true]) {
        const f = fixture(t, { genRetryOnce });
        f.respond(call => new Promise((resolve, reject) => {
            call.signal.addEventListener('abort', () => reject(new f.w.DOMException('aborted', 'AbortError')), { once: true });
        }));
        const rejected = assert.rejects(f.debug.genImageUnified('a cat'), /超时/);
        await f.runAllTimers();
        await rejected;
        assert.equal(f.calls.length, 1, '超时不能自动补发');
        assert.equal(f.uploads(), 0);
    }
});

test('关闭失败重试：酒馆代理通道成功或报错都只有一次生成调用', async t => {
    const success = fixture(t, { genProxy: true, genRetryOnce: false });
    success.respond(() => success.response({ choices: [{ message: { content: '![](' + DATA + ')' } }] }));
    assert.equal((await success.debug.genImageUnified('a cat')).image, DATA);
    assert.equal(success.calls.length, 1);
    assert.equal(success.calls[0].url, '/api/backends/chat-completions/generate');

    const failure = fixture(t, { genProxy: true, genRetryOnce: false });
    failure.respond(() => failure.response('not found', 404));
    await assert.rejects(failure.debug.genImageUnified('a cat'), /404/);
    assert.equal(failure.calls.length, 1, '代理报错也不转直连生成');
});

test('测试连接按钮只检查 models；代理配置检查不发生成请求', async t => {
    const direct = fixture(t), checked = [];
    direct.w.fetch = async (url, options = {}) => {
        checked.push({ url: String(url), method: options.method || 'GET', body: options.body });
        return direct.response({ data: [] });
    };
    await direct.debug.testGenConnection();
    assert.deepEqual(checked, [{ url: 'https://images.test/v1/models', method: 'GET', body: undefined }]);
    const proxy = fixture(t, { genProxy: true });
    await proxy.debug.testGenConnection();
    assert.equal(proxy.calls.length, 0);
    assert.equal(proxy.uploads(), 0);
});

test('延迟补存跟随原消息移动，不能把同楼号、同 URL 的其他消息当成原图', async t => {
    const f = fixture(t);
    await f.runAllTimers();  // 先完成插件初始化时独立的 800ms 扫尾。
    f.setDownload(false);
    await f.finish(f.debug.generateForFloor(0, '', 0));
    const other = clone(f.msg);
    f.ctx.chat.unshift(other);
    f.setDownload(true);
    await f.runAllTimers();
    assert.equal(f.debug.getImage(f.msg, 0), LOCAL);
    assert.equal(f.debug.getImage(other, 0), SIGNED);
});

for (const late of [false, true]) test((late ? '延迟补存' : '旧图扫尾') + '上传时切聊天不会提交新聊天或改写旧引用', async t => {
    const f = fixture(t);
    await f.runAllTimers();
    if (late) {
        f.setDownload(false);
        await f.finish(f.debug.generateForFloor(0, '', 0));
        f.setDownload(true);
    } else {
        f.debug.setImage(f.msg, 0, SIGNED);
        f.debug.syncSwipeExtra(f.msg);
    }
    const prior = f.saves.length, original = f.w.fetch;
    f.w.fetch = async (url, options) => {
        const response = await original(url, options);
        if (url === '/api/images/upload') {
            f.ctx.chatId = 'new chat';
            f.ctx.chat.splice(0, 1, clone(f.msg));
        }
        return response;
    };
    if (late) await f.runAllTimers();
    else { await f.finish(f.debug.sweepExternalLinks()); await f.runAllTimers(); }
    assert.equal(f.uploads(), 1);
    assert.equal(f.saves.length, prior);
    assert.equal(f.debug.getImage(f.msg, 0), SIGNED);
    assert.equal(f.debug.getImage(f.ctx.chat[0], 0), SIGNED);
});
