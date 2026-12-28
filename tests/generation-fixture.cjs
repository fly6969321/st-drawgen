const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const source = fs.readFileSync(process.env.SDG_TEST_SOURCE || path.join(__dirname, '..', 'index.js'), 'utf8')
    .replace('window.__sdgDebug = {', 'window.__sdgDebug = { testBusy: () => processing || Object.keys(genBusy).length > 0,');
const DATA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jNioAAAAASUVORK5CYII=';
const message = (text = 'A woman enters the office.') => ({
    is_user: false, mes: text, extra: {}, swipe_id: 0, swipes: [text], swipe_info: [{ extra: {} }],
});

function fixture(t, overrides = {}, beforeLoad) {
    const dom = new JSDOM('<!doctype html><body><div id="extensions_settings"></div><div id="chat"><div class="mes" mesid="0"><div class="mes_text"></div><div class="mes_buttons"></div></div></div><textarea id="send_textarea"></textarea></body>', {
        url: 'https://tavern.test/', runScripts: 'outside-only',
        virtualConsole: new VirtualConsole().on('jsdomError', error => { throw error; }),
    });
    t.after(() => dom.window.close());
    const w = dom.window, timers = new Map(), handlers = new Map(), calls = [];
    let nextId = 0;
    w.setTimeout = (fn, ms = 0) => { timers.set(++nextId, { fn, ms }); return nextId; };
    w.clearTimeout = id => timers.delete(id);
    w.requestAnimationFrame = fn => { queueMicrotask(() => fn(0)); return 0; };
    const settings = Object.assign({
        sdgBuiltinSeeded17: true, enabled: true, imageKeepCount: 0,
        extEndpoint: 'https://extract.test/v1', extModel: 'extractor', extProxy: false,
        genEndpoint: 'https://images.test/v1', genModel: 'generator', genProxy: false,
        genRetryOnce: false, genTimeout: 300, genFixedPrompt: '', genPostfixPrompt: '',
        autoExtract: true, autoInject: true, autoGenerate: true, autoDelay: 100, retryOnce: true,
    }, overrides);
    let savedChat = [];
    const ctx = {
        chat: [message()], extensionSettings: { 'st-drawgen': settings }, saveSettingsDebounced() {},
        chatId: 'scene', characterId: 0, characters: [{ name: 'AI', avatar: 'ai.png' }],
        saveChat() { savedChat = JSON.parse(JSON.stringify(this.chat)); },
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
        event_types: { MESSAGE_RECEIVED: 'received', CHAT_CHANGED: 'changed' },
        eventSource: { on(name, handler) { if (!handlers.has(name)) handlers.set(name, []); handlers.get(name).push(handler); } },
    };
    w.SillyTavern = { getContext: () => ctx };
    const response = (data, status = 200) => ({
        ok: status >= 200 && status < 300, status, headers: { get: () => 'application/json' },
        text: async () => typeof data === 'string' ? data : JSON.stringify(data), json: async () => data,
    });
    const chatResponse = content => response({ choices: [{ message: { content } }] });
    let answer = call => call.kind === 'extract' ? chatResponse('A woman in an office.') : chatResponse('![](' + DATA + ')');
    w.fetch = async (url, options = {}) => {
        const address = String(url);
        if (address === '/api/chats/get' || address === '/api/chats/group/get') {
            const body = JSON.parse(options.body);
            if (ctx.groupId) {
                assert.equal(address, '/api/chats/group/get');
                assert.deepEqual(body, { id: ctx.chatId });
            } else {
                assert.equal(address, '/api/chats/get');
                assert.equal(body.file_name, ctx.chatId);
                assert.equal(body.avatar_url, 'ai.png');
            }
            return response([{ chat_metadata: {} }, ...savedChat]);
        }
        if (address === '/api/images/upload') {
            calls.push({ kind: 'upload', url: address });
            return response({ path: 'user/images/test/sdg_123_generated.png' });
        }
        const kind = address.startsWith('https://extract.test/') ? 'extract' : address.startsWith('https://images.test/') ? 'generation' : '';
        assert.ok(kind, 'unexpected fetch: ' + address);
        const call = { kind, url: address, body: JSON.parse(options.body) };
        calls.push(call);
        return answer(call);
    };
    beforeLoad?.(ctx, w);
    w.eval(source);
    const [initId, init] = timers.entries().next().value;
    timers.delete(initId); init.fn();
    const pump = async (limit = 100) => {
        for (let n = 0; n < 12; n++) await Promise.resolve();
        for (const [id, timer] of Array.from(timers)) if (timer.ms <= limit && timers.delete(id)) timer.fn();
        await new Promise(resolve => setImmediate(resolve));
        for (let n = 0; n < 12; n++) await Promise.resolve();
    };
    const settle = async () => {
        for (let n = 0; n < 100; n++) {
            await pump();
            if (!w.__sdgDebug.testBusy() && !Array.from(timers.values()).some(task => task.ms <= 100)) return;
        }
        assert.fail('automatic generation did not settle');
    };
    const emit = (name = 'received', idx = 0, ...args) => { for (const handler of handlers.get(name) || []) handler(idx, ...args); };
    return {
        w, ctx, settings, calls, response, chatResponse, debug: w.__sdgDebug, pump, settle, emit,
        respond(fn) { answer = fn; },
        generation: () => calls.filter(call => call.kind === 'generation'),
        extraction: () => calls.filter(call => call.kind === 'extract'),
        runDelay(ms) { for (const [id, timer] of Array.from(timers)) if (timer.ms === ms && timers.delete(id)) timer.fn(); },
    };
}

module.exports = { fixture, message, DATA };
