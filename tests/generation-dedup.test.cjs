const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const source = fs.readFileSync(process.env.SDG_TEST_SOURCE || path.join(__dirname, '..', 'index.js'), 'utf8')
    .replace('window.__sdgDebug = {', 'window.__sdgDebug = { testBusy: () => processing || Object.keys(genBusy).length > 0,');
const DATA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jNioAAAAASUVORK5CYII=';
const message = (text = 'A woman enters the office.') => ({
    is_user: false, mes: text, extra: {}, swipe_id: 0, swipes: [text], swipe_info: [{ extra: {} }],
});

function fixture(t, overrides = {}) {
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
    const emit = (name = 'received', idx = 0) => { for (const handler of handlers.get(name) || []) handler(idx); };
    return {
        w, ctx, settings, calls, response, chatResponse, debug: w.__sdgDebug, pump, settle, emit,
        respond(fn) { answer = fn; },
        generation: () => calls.filter(call => call.kind === 'generation'),
        extraction: () => calls.filter(call => call.kind === 'extract'),
        runDelay(ms) { for (const [id, timer] of Array.from(timers)) if (timer.ms === ms && timers.delete(id)) timer.fn(); },
    };
}

for (const channel of ['images', 'chat']) {
    test(channel + ' 通道挂公共块不插入额外说明，收到上游文字错误不多发', async t => {
        const f = fixture(t, {
            genChannel: channel,
            styleId: 's', stylesJson: JSON.stringify([{ id: 's', name: 'main', value: '{Description}', common: 'b' }]),
            commonsJson: JSON.stringify([{ id: 'b', name: 'flash', value: 'Preserve character colors.' }]),
        });
        const msg = f.ctx.chat[0];
        msg.mes = 'image###first### image###second###';
        f.respond(() => f.response({ error: { code: 'upstream_text_reply', message: '请上传需要参考或编辑的原图' } }, 400));
        await assert.rejects(f.debug.generateForFloor(0, '', 0), /upstream_text_reply/);
        const call = f.generation()[0];
        const sent = channel === 'images' ? call.body.prompt : call.body.messages[0].content[0].text;
        assert.equal(sent, 'first\n\nPreserve character colors.');
        assert.equal(f.generation().length, 1);
        assert.equal(f.extraction().length, 0);
    });
}

test('挂分层公共块时首画和重画发送一致，手改楼层标记后只用新描述', async t => {
    const block = '<draw>\nShot: {Camera}\nScene: {Env}\nLight: {Mood}\nWho: {Chars}\nAction: {Pose}\nfinish\n</draw>';
    const f = fixture(t, {
        layered: true, genChannel: 'images',
        styleId: 's', stylesJson: JSON.stringify([{ id: 's', name: 'test', value: '{Description}', common: 'c' }]),
        commonsJson: JSON.stringify([{ id: 'c', name: 'shared', value: block }]),
    });
    f.respond(call => call.kind === 'extract'
        ? f.chatResponse('<camera>wide</camera><env>studio</env><mood>dim</mood><chars>dancer</chars><outfit>blue coat</outfit><pose>turning</pose>')
        : f.response({ data: [{ b64_json: DATA.split(',')[1] }] }));
    f.emit();
    await f.settle();
    const expected = 'Shot: wide\nScene: studio\nLight: dim\nWho: dancer blue coat\nAction: turning\nfinish';
    const redraw = async () => {
        const pending = f.debug.onRegenFloor(0);
        await f.settle();
        await pending;
    };
    await redraw();
    f.ctx.chat[0].mes = 'image###edited scene###';
    await redraw();
    assert.equal(f.extraction().length, 1);
    assert.deepEqual(f.generation().map(call => call.body.prompt), [expected, expected, 'edited scene\n\nfinish']);
});

test('自动生图完成后同一楼重复通知不会剥掉自有标记再付费生图', async t => {
    const f = fixture(t);
    f.emit(); await f.settle();
    const savedBody = f.ctx.chat[0].mes;
    assert.equal(f.generation().length, 1);
    assert.match(savedBody, /image###/);
    f.emit(); await f.settle();
    assert.equal(f.generation().length, 1, '重复通知不是用户要求重画，不能再发生成 POST');
    assert.equal(f.extraction().length, 1, '同一份正文也不应重复提取');
    assert.equal(f.ctx.chat[0].mes, savedBody, '不要把自己刚注入的标记当成主模型新标记剥掉');
});

test('生图仍在等待响应时的重复通知不会排队在解锁后再生成', async t => {
    const f = fixture(t);
    let release;
    f.respond(call => call.kind === 'extract' ? f.chatResponse('A woman in an office.') : new Promise(resolve => { release = resolve; }));
    f.emit();
    for (let n = 0; n < 100 && !release; n++) await f.pump();
    assert.equal(typeof release, 'function');
    f.emit();
    release(f.chatResponse('![](' + DATA + ')'));
    f.respond(call => f.chatResponse(call.kind === 'extract' ? 'A woman in an office.' : '![](' + DATA + ')'));
    await f.settle();
    assert.equal(f.generation().length, 1);
    assert.equal(f.extraction().length, 1);
});

test('提取仍在等待响应时的重复通知只提取一次并只生成一次', async t => {
    const f = fixture(t);
    let release;
    f.respond(call => call.kind === 'extract' ? new Promise(resolve => { release = resolve; }) : f.chatResponse('![](' + DATA + ')'));
    f.emit();
    for (let n = 0; n < 100 && !release; n++) await f.pump();
    assert.equal(typeof release, 'function');
    f.emit();
    release(f.chatResponse('A woman in an office.'));
    f.respond(call => f.chatResponse(call.kind === 'extract' ? 'A woman in an office.' : '![](' + DATA + ')'));
    await f.settle();
    assert.equal(f.extraction().length, 1);
    assert.equal(f.generation().length, 1);
});

test('关闭生图重试：失败后重复消息通知也不能隐式再生成', async t => {
    const f = fixture(t);
    f.respond(call => call.kind === 'extract' ? f.chatResponse('A woman in an office.') : f.response('not found', 404));
    f.emit(); await f.settle();
    f.emit(); await f.settle();
    assert.equal(f.generation().length, 1);
    assert.equal(f.extraction().length, 1);
});

test('真正改正文、新 swipe、新消息及新聊天仍分别生成', async t => {
    const f = fixture(t);
    f.emit(); await f.settle();
    const msg = f.ctx.chat[0];
    msg.mes = msg.swipes[0] = 'The woman leaves the office.';
    f.emit(); await f.settle();
    msg.swipe_id = 1; msg.mes = 'The woman leaves the office.'; msg.swipes.push(msg.mes); msg.swipe_info.push({ extra: {} }); msg.extra = {};
    f.emit(); await f.settle();
    f.ctx.chat.push(message()); f.emit('received', 1); await f.settle();
    // Reuse the same message deliberately: the chat identity must still separate the work.
    f.ctx.chat = [msg]; f.emit('changed'); f.emit(); await f.settle();
    assert.equal(f.generation().length, 5);
});

test('去重不影响用户手动重画', async t => {
    const f = fixture(t);
    f.emit(); await f.settle();
    const manual = f.debug.generateForFloor(0, '', 0);
    await f.settle(); await manual;
    assert.equal(f.generation().length, 2);
});

test('自动提取显式失败重试仍可完成一次生图', async t => {
    const f = fixture(t);
    f.respond(call => {
        if (call.kind === 'extract' && f.extraction().length === 1) return f.response('temporary extraction failure', 503);
        return f.chatResponse(call.kind === 'extract' ? 'A woman in an office.' : '![](' + DATA + ')');
    });
    f.emit(); await f.settle();
    assert.equal(f.generation().length, 0);
    f.emit(); f.runDelay(10000); await f.settle();
    assert.equal(f.extraction().length, 2, '显式提取重试照常执行');
    assert.equal(f.generation().length, 1);
});

test('关闭自动提取时，一楼不同标记仍各生成一张，重复通知不重试失败槽', async t => {
    const f = fixture(t, { autoExtract: false });
    f.ctx.chat[0].mes = 'image###first scene###\nimage###second scene###';
    f.respond(() => f.response('not found', 404));
    f.emit(); await f.settle();
    assert.equal(f.generation().length, 2, '两条独立标记对应两次独立生成');
    f.emit(); await f.settle();
    assert.equal(f.generation().length, 2, '重复通知不能把失败槽再自动生成一轮');
    f.ctx.chat[0].mes = 'image###a changed scene###';
    f.emit(); await f.settle();
    assert.equal(f.generation().length, 3, '改标记属于新生图输入，不能被去标记正文误拦');
});

for (const automatic of [true, false]) {
    test('停止后不再提交同楼下一张图：' + (automatic ? '自动生图' : '手动重画'), async t => {
        const f = fixture(t, { autoExtract: false });
        f.ctx.chat[0].mes = 'image###first### image###second###';
        let requests = 0;
        f.w.fetch = async (url, options) => {
            requests++;
            if (requests > 1) return f.response('unexpected request', 400);
            return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted'))));
        };
        const batch = automatic ? f.emit() : f.debug.onRegenFloor(0);
        assert.equal(requests, 1);
        f.w.document.querySelector('#sdg-btn-stop').click();
        await batch;
        await f.settle();
        assert.equal(requests, 1);
    });
}

test('关闭总开关取消尚在等待的提取', async t => {
    const f = fixture(t);
    const original = f.ctx.chat[0].mes;
    f.emit();
    f.w.document.querySelector('#sdg-power').click();
    await f.settle();
    assert.equal(f.extraction().length, 0);
    assert.equal(f.ctx.chat[0].mes, original);
});

test('关闭再开启也不能让旧提取结果写回', async t => {
    const f = fixture(t);
    const original = f.ctx.chat[0].mes;
    let release;
    f.respond(() => new Promise(resolve => { release = resolve; }));
    f.emit();
    await f.pump();
    const power = f.w.document.querySelector('#sdg-enabled');
    power.click();
    power.click();
    release(f.chatResponse('obsolete'));
    await f.settle();
    assert.equal(f.generation().length, 0);
    assert.equal(f.ctx.chat[0].mes, original);
});

test('切聊天清空旧预览，手动生图不会发送上一聊天的提示词', async t => {
    const f = fixture(t, { autoExtract: false, autoGenerate: false });
    f.ctx.chat[0].mes = 'image###chat A prompt###';
    f.emit();
    assert.equal(f.w.document.querySelector('#sdg-preview').value, 'chat A prompt');
    f.ctx.chat.splice(0, 1, message('chat B'));
    f.emit('changed');
    f.w.document.querySelector('#sdg-btn-generate').click();
    await f.settle();
    assert.equal(f.w.document.querySelector('#sdg-preview').value, '');
    assert.equal(f.generation().length, 0);
});

test('分层结果放大编辑：取消保留分层，保存后注入和生图使用手改的总描述', async t => {
    const f = fixture(t, {
        layered: true, autoInject: false, autoGenerate: false, template: 'image###{Camera} {Pose}###',
        sdgStyleOneBox1825: true, genStyle: 'ink, {Camera} {Pose}',
    });
    const $ = sel => f.w.document.querySelector(sel);
    const preview = $('#sdg-preview');
    const expand = $('.sdg-grip[data-target="sdg-preview"]');
    const original = '<camera>Wide shot.</camera><pose>Standing.</pose>';
    f.respond(call => call.kind === 'extract' ? f.chatResponse(original) : f.chatResponse('![](' + DATA + ')'));
    $('#sdg-btn-extract').click();
    await f.settle();
    expand.click();
    const editor = $('.sdg-editor-ta');
    assert.equal(editor.value, 'Wide shot. Standing.');
    assert.equal($('.sdg-extract-original div').textContent, original);
    editor.value = 'discard';
    $('.sdg-editor-cancel').click();
    assert.equal(preview.value, 'Wide shot. Standing.');
    expand.click();
    const edited = 'Panel 1: In the park.\nPanel 2: On the train.';
    editor.value = edited;
    $('.sdg-editor-save').click();
    assert.equal(preview.value, edited);
    assert.equal($('#sdg-layer-camera').value, 'Wide shot.');
    $('#sdg-btn-inject').click();
    assert.ok(f.ctx.chat[0].mes.endsWith('image###' + edited + '###'));
    $('#sdg-btn-generate').click();
    await f.settle();
    assert.equal(f.generation().length, 1);
    assert.equal(f.generation()[0].body.messages[0].content[0].text, 'ink, ' + edited);
    assert.equal(f.extraction().length, 1);
});

test('放大编辑期间切换聊天，旧草稿不能写回新聊天', async t => {
    const f = fixture(t, { autoGenerate: false, autoInject: false });
    const $ = sel => f.w.document.querySelector(sel);
    $('#sdg-btn-extract').click();
    await f.settle();
    $('.sdg-grip[data-target="sdg-preview"]').click();
    $('.sdg-editor-ta').value = 'draft in chat A';
    f.ctx.chat.splice(0, 1, message('chat B'));
    f.emit('changed');
    $('.sdg-editor-save').click();
    assert.equal($('#sdg-preview').value, '');
    $('.sdg-editor-cancel').click();
    $('.sdg-grip[data-target="sdg-preview"]').click();
    assert.equal($('.sdg-extract-info').hidden, true);
});

for (const group of [false, true]) {
    test('自动付费生图前确认提示词已保存：' + (group ? '群聊' : '角色聊天'), async t => {
        const f = fixture(t);
        if (group) f.ctx.groupId = 'example-group';
        const save = f.ctx.saveChat;
        // SillyTavern 1.19.1 also resolves on HTTP errors; the old on-disk message remains.
        save.call(f.ctx);
        f.ctx.saveChat = async () => {};
        f.emit();
        await f.settle();
        assert.equal(f.extraction().length, 1);
        assert.equal(f.generation().length, 0);
        f.ctx.saveChat = save;
        f.ctx.chat[0].mes = 'A different scene';
        f.emit();
        await f.settle();
        assert.equal(f.generation().length, 1);
    });
}

test('拉模型期间切站只更新发起请求的站点', async t => {
    const profiles = ['A', 'B'].map(id => ({ id, name: id, endpoint: 'https://' + id + '.test/v1', model: '', models: [] }));
    const f = fixture(t, { genProfilesJson: JSON.stringify(profiles), genProfileId: 'A', genEndpoint: profiles[0].endpoint, genModel: '' });
    let release;
    f.w.fetch = () => new Promise(resolve => { release = resolve; });
    const pending = f.debug.fetchModels('gen');
    const select = f.w.document.querySelector('#sdg-gen-site');
    select.value = 'B';
    select.dispatchEvent(new f.w.Event('change'));
    release(f.response({ data: [{ id: 'A-only' }] }));
    await pending;
    const [a, b] = JSON.parse(f.settings.genProfilesJson);
    assert.deepEqual(a.models, ['A-only']);
    assert.equal(a.model, 'A-only');
    assert.deepEqual(b.models, []);
    assert.equal(f.settings.genModel, '');
});

test('提取测试和实际提取都走选定的后端代理', async t => {
    const f = fixture(t, { extProxy: true });
    const calls = [];
    f.w.fetch = async (url, options) => {
        calls.push({ url, body: JSON.parse(options.body) });
        return f.chatResponse('OK');
    };
    await f.debug.testExtConnection();
    await f.debug.callSubAI('scene');
    assert.equal(calls.length, 2);
    for (const { url, body } of calls) {
        assert.equal(url, '/api/backends/chat-completions/generate');
        assert.equal(body.custom_url, f.settings.extEndpoint);
        assert.equal(body.chat_completion_source, 'custom');
    }
    assert.equal(calls[0].body.max_tokens, 5);
    assert.equal(calls[1].body.max_tokens, undefined);
});

for (const [reason, change] of [
    ['同文切分支', f => { f.ctx.chat[0].swipe_id = 1; }],
    ['同一楼号换了消息', f => { f.ctx.chat[0] = message(); }],
    ['删除楼层', f => { f.ctx.chat.length = 0; }],
    ['已隐藏', f => { f.ctx.chat[0].is_system = true; }],
    ['切聊天但宿主复用数组', f => { f.ctx.chatId = 'another'; }],
    ['关闭自动提取', f => { f.settings.autoExtract = false; }],
]) {
    test('自动提取等待期间不改动新目标：' + reason, async t => {
        const f = fixture(t);
        f.emit(); change(f); await f.settle();
        assert.equal(f.extraction().length, 0);
        assert.equal(f.generation().length, 0);
    });
    test('10 秒重试前仍须确认原消息和开关：' + reason, async t => {
        const f = fixture(t);
        f.respond(() => f.response('timeout', 503));
        f.emit(); await f.settle();
        assert.equal(f.extraction().length, 1);
        change(f); f.runDelay(10000); await f.settle();
        assert.equal(f.extraction().length, 1);
    });
}
test('只含生图标签时保留原楼，不把唯一内容剥成空白再发给提取模型', async t => {
    const f = fixture(t, {autoGenerate:false});
    const text = 'image###only content###';
    f.ctx.chat[0].mes = f.ctx.chat[0].swipes[0] = text;
    f.emit(); await f.settle();
    assert.equal(f.ctx.chat[0].mes, text);
    assert.equal(f.extraction().length, 0);
});
test('不存在的消息通知不应触发上一楼提取', async t => {
    const f = fixture(t);
    f.emit('received', 1); await f.settle();
    assert.equal(f.extraction().length, 0);
});
test('同楼多图中途关自动生图，保留第一张，不再发下一张', async t => {
    const f = fixture(t,{autoExtract:false});
    f.ctx.chat[0].mes = 'image###first### image###second###';
    f.respond(()=>{ f.settings.autoGenerate = false; return f.chatResponse('![](' + DATA + ')'); });
    f.emit(); await f.settle();
    assert.equal(f.generation().length,1);
    assert.ok(f.debug.getImage(f.ctx.chat[0],0));
});
