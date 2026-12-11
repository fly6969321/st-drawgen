/*
 * 酒馆 API 回归（v1.8.40）
 *  · 提取站点接口选「酒馆 API」后，「酒馆连接」下拉列出酒馆 API 连接页「连接档案」里的全部档案
 *  · 选哪个档案就拉哪个的模型、按哪个发提取请求；地址和 Key 用档案里存的那套，插件碰不到密钥
 *  · 只收 chat/completions 类的档案；三种接口各有各的模型；插件里那把 Key 不出现在任何酒馆 API 请求里
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));

/* 酒馆「连接档案」的形状照 public/scripts/extensions/connection-manager/index.js 的 ConnectionProfile */
const PROFILES = [
    { id: 'p_keung', mode: 'cc', name: 'keung', api: 'custom', 'api-url': 'https://keung.test/v1', model: 'k-default', 'secret-id': 'sec-keung' },
    { id: 'p_gg', mode: 'cc', name: 'gg', api: 'openai', 'api-url': '', model: 'gpt-4o', 'secret-id': 'sec-gg' },
    { id: 'p_google', mode: 'cc', name: '谷歌', api: 'makersuite', 'api-url': '', model: 'gemini-2.5-flash', 'secret-id': 'sec-google' },
    { id: 'p_claude', mode: 'cc', name: 'claude', api: 'claude', 'api-url': '', model: 'claude-sonnet-4-5', 'secret-id': 'sec-claude' },
    { id: 'p_local', mode: 'tc', name: '本地Kobold', api: 'koboldcpp', 'api-url': 'http://127.0.0.1:5001', model: 'local', 'secret-id': 'sec-local' },
    { id: 'p_broken', mode: 'cc', name: '没接口' },
];
/* 酒馆的接口表（照 slash-commands.js 的 CONNECT_API_MAP）：档案的 api → 属于哪一类、哪个接口 */
const API_MAP = {
    custom: { selected: 'openai', source: 'custom' }, openai: { selected: 'openai', source: 'openai' },
    makersuite: { selected: 'openai', source: 'makersuite' }, claude: { selected: 'openai', source: 'claude' },
    koboldcpp: { selected: 'textgenerationwebui', type: 'koboldcpp' },
};
/* 酒馆连接页上写死的模型下拉（上次连接成功时填好的那份） */
const TAVERN_DOM =
    '<select id="model_claude_select"><option value="claude-sonnet-4-5">claude-sonnet-4-5</option><option value="claude-opus-4-1">claude-opus-4-1</option></select>' +
    '<select id="model_google_select"><option value="gemini-2.5-flash">gemini-2.5-flash</option><option value="gemini-3.7-flash">gemini-3.7-flash</option></select>';

/* 酒馆后端查模型接口的应答形状：{ data: [{ id }] }；提取接口回 OpenAI 形状 */
const statusReply = ids => {
    const body = JSON.stringify({ data: ids.map(id => ({ id })) });
    return { ok: true, status: 200, text: async () => body, json: async () => JSON.parse(body) };
};
const chatReply = (text = 'a person in a room') => {
    const body = JSON.stringify({ choices: [{ message: { content: text } }] });
    return { ok: true, status: 200, text: async () => body, json: async () => JSON.parse(body) };
};
const serviceError = message => { const e = new Error('API request failed'); e.cause = new Error(message); return e; };

function fixture(t, overrides = {}, opts = {}) {
    const dom = new JSDOM('<!doctype html><body><div id="extensions_settings"></div><div id="chat"></div><textarea id="send_textarea"></textarea>' + TAVERN_DOM + '</body>', {
        url: 'https://tavern.test/', runScripts: 'outside-only',
        virtualConsole: new VirtualConsole().on('jsdomError', error => { throw error; }),
    });
    t.after(() => dom.window.close());
    const w = dom.window, timers = [], calls = [], svcCalls = [], handlers = {};
    w.setTimeout = (fn, ms) => (timers.push({ fn, ms }), timers.length);
    w.clearTimeout = () => {};
    w.confirm = () => true;
    w.prompt = (_msg, def) => opts.promptAnswer || def;
    const settings = Object.assign({
        sdgBuiltinSeeded17: true, extEndpoint: 'https://extract.test/v1', extModel: 'relay-model',
        extKey: 'PRIVATE_EXTRACT_KEY', autoExtract: false, autoGenerate: false, requestTimeout: 0,
    }, overrides);
    const extensionSettings = { 'st-drawgen': settings };
    if (!opts.noProfiles) extensionSettings.connectionManager = { profiles: clone(opts.profiles || PROFILES), selectedProfile: opts.selected === undefined ? 'p_keung' : opts.selected };
    const context = {
        chat: [], extensionSettings, saveSettings() {}, saveSettingsDebounced() {},
        getRequestHeaders: () => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'csrf-test' }),
        event_types: { CONNECTION_PROFILE_CREATED: 'CONNECTION_PROFILE_CREATED', CONNECTION_PROFILE_UPDATED: 'CONNECTION_PROFILE_UPDATED', CONNECTION_PROFILE_DELETED: 'CONNECTION_PROFILE_DELETED' },
        eventSource: { on(name, handler) { (handlers[name] = handlers[name] || []).push(handler); } },
    };
    if (!opts.noMap) context.CONNECT_API_MAP = API_MAP;
    /* 酒馆给扩展留的接口（ConnectionManagerRequestService.sendRequest）的替身：记下调用，按 opts.service 回 */
    if (!opts.noService) {
        context.ConnectionManagerRequestService = {
            async sendRequest(profileId, prompt, maxTokens, custom, overridePayload) {
                const call = { profileId, prompt, maxTokens, custom, overridePayload };
                svcCalls.push(call);
                return opts.service ? opts.service(call) : { choices: [{ message: { content: 'a person in a room' } }] };
            },
        };
    }
    w.SillyTavern = { getContext: () => context };
    let reply = opts.reply || (url => (url.endsWith('/status') ? statusReply(['k-default', 'k-vision', 'k-pro']) : chatReply()));
    w.fetch = async (url, options) => {
        calls.push({ url: String(url), method: options.method, headers: options.headers, body: options.body ? JSON.parse(options.body) : null });
        return reply(String(url));
    };
    w.eval(source);
    timers.shift().fn();
    const $ = sel => w.document.querySelector(sel);
    const fire = (sel, value, type = 'change') => {
        const el = $(sel);
        assert.ok(el, sel + ' 存在');
        el.value = value;
        el.dispatchEvent(new w.Event(type, { bubbles: true }));
    };
    const tavernList = () => context.extensionSettings.connectionManager.profiles;
    return {
        w, settings, context, debug: w.__sdgDebug, calls, svcCalls, timers, $, fire,
        setReply(fn) { reply = fn; },
        status: () => ($('#sdg-status') || {}).textContent || '',
        profile: () => w.__sdgDebug.activeProfile('ext'),
        extract: () => w.__sdgDebug.callSubAI('角色走进房间', '', null),
        fetchModels: () => w.__sdgDebug.fetchModels('ext'),
        useTavern() { fire('#sdg-ext-api', 'tavern'); },
        profileOptions: () => Array.from($('#sdg-ext-tavern-profile').options).map(o => [o.value, o.textContent]),
        emit: name => { for (const handler of handlers[name] || []) handler(); },
        tavernProfile: id => tavernList().find(p => p.id === id),
        removeTavernProfile: id => { const list = tavernList(); list.splice(list.findIndex(p => p.id === id), 1); },
    };
}

test('默认仍是 OpenAI 兼容：接口下拉有「酒馆 API」但不选，酒馆那组框不显示，老配置照常直连', async t => {
    const f = fixture(t);
    const options = Array.from(f.$('#sdg-ext-api').options).map(o => [o.value, o.textContent]);
    assert.deepEqual(options, [['openai', 'OpenAI 兼容'], ['vertex', 'Vertex 直连'], ['tavern', '酒馆 API（选酒馆里的连接档案）']]);
    assert.equal(f.$('#sdg-ext-api').value, 'openai');
    assert.equal(f.$('#sdg-ext-box-tavern').style.display, 'none');
    assert.equal(f.$('#sdg-ext-box-openai').style.display, '');
    assert.equal(await f.extract(), 'a person in a room');
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].url, 'https://extract.test/v1/chat/completions');
    assert.equal(f.calls[0].body.model, 'relay-model');
    assert.equal(f.calls[0].headers.Authorization, 'Bearer PRIVATE_EXTRACT_KEY');
    assert.equal(f.svcCalls.length, 0, '不碰酒馆的接口');
    assert.equal(f.profile().tvProfile, '');
    assert.equal(f.profile().tvModel, '');
});

test('切到酒馆 API：地址 / Key 框收起，「酒馆连接」下拉列出酒馆全部连接档案，默认用酒馆里当前选中的那个', t => {
    const f = fixture(t);
    f.useTavern();
    assert.equal(f.settings.extApi, 'tavern');
    assert.equal(f.$('#sdg-ext-box-openai').style.display, 'none');
    assert.equal(f.$('#sdg-ext-box-vertex').style.display, 'none');
    assert.equal(f.$('#sdg-ext-box-tavern').style.display, '');
    /* 文本补全类（本地Kobold）和没记接口的档案不列 */
    assert.deepEqual(f.profileOptions(), [['p_keung', 'keung'], ['p_gg', 'gg'], ['p_google', '谷歌'], ['p_claude', 'claude']]);
    assert.equal(f.$('#sdg-ext-tavern-profile').value, 'p_keung', '默认 = 酒馆「连接档案」里当前选中的');
    assert.equal(f.settings.tvProfile, 'p_keung');
    assert.equal(f.profile().tvProfile, 'p_keung');
    assert.equal(f.$('#sdg-ext-model').value, 'k-default', '模型默认用档案里记的');
    assert.equal(f.$('#sdg-ext-tavern-info').style.display, 'none', '平时不出说明文字');
    assert.equal(f.$('#sdg-ext-tavern-info').textContent, '');
    assert.ok(!f.w.document.querySelector('#sdg-panel').textContent.includes('列表就是酒馆 API 连接页'), '面板里没有那段说明文案');
    assert.equal(f.settings.extModel, 'relay-model', 'OpenAI 兼容那份模型不动');
    assert.equal(f.settings.extKey, 'PRIVATE_EXTRACT_KEY', 'OpenAI 兼容那份 Key 原地保留');
    assert.ok(/接口：酒馆 API/.test(f.status()), f.status());
    assert.equal(f.calls.length + f.svcCalls.length, 0, '切接口不发任何请求');

    const pickGg = fixture(t, {}, { selected: 'p_gg' });
    pickGg.fire('#sdg-ext-api', 'tavern');
    assert.equal(pickGg.settings.tvProfile, 'p_gg');
    /* 酒馆里当前选中的是文本补全类档案：用列表里第一个 */
    const pickLocal = fixture(t, {}, { selected: 'p_local' });
    pickLocal.fire('#sdg-ext-api', 'tavern');
    assert.equal(pickLocal.settings.tvProfile, 'p_keung');
});

test('换一个档案：存进站点，模型跟着换成那个档案的，说明行跟着变', t => {
    const f = fixture(t);
    f.useTavern();
    f.fire('#sdg-ext-tavern-profile', 'p_gg');
    assert.equal(f.settings.tvProfile, 'p_gg');
    assert.equal(f.profile().tvProfile, 'p_gg');
    assert.equal(f.settings.tvModel, 'gpt-4o');
    assert.equal(f.$('#sdg-ext-model').value, 'gpt-4o');
    assert.equal(f.$('#sdg-ext-tavern-info').style.display, 'none', '正常情况下不出说明文字');
    assert.ok(/酒馆连接：gg/.test(f.status()), f.status());
});

test('拉取模型：让酒馆后端按这个档案去查，带上档案的接口类型、密钥编号和地址；下拉里选，已选的不换', async t => {
    const f = fixture(t);
    f.useTavern();
    f.fire('#sdg-ext-model-sel', 'k-default');          /* 先拉之前下拉里只有档案那个模型 */
    await f.fetchModels();
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].url, '/api/backends/chat-completions/status');
    assert.equal(f.calls[0].method, 'POST');
    assert.equal(f.calls[0].headers['X-CSRF-Token'], 'csrf-test', '请求头是酒馆的');
    assert.deepEqual(f.calls[0].body, { chat_completion_source: 'custom', secret_id: 'sec-keung', custom_url: 'https://keung.test/v1' });
    assert.ok(!JSON.stringify(f.calls).includes('PRIVATE_EXTRACT_KEY'), '插件里那把 Key 不出现在请求里');
    assert.deepEqual(clone(f.profile().tvModels), ['k-default', 'k-vision', 'k-pro']);
    assert.deepEqual(Array.from(f.$('#sdg-ext-model-sel').options).map(o => o.value), ['k-default', 'k-vision', 'k-pro', '__manual__']);
    assert.equal(f.$('#sdg-ext-model-sel').value, 'k-default', '已选的模型不被换掉');
    assert.ok(/已拉到「keung」的 3 个模型/.test(f.status()), f.status());
    assert.deepEqual(clone(f.profile().models || []), [], 'OpenAI 兼容那份模型列表不动');

    /* OpenAI 档案：没有地址可带 */
    f.fire('#sdg-ext-tavern-profile', 'p_gg');
    await f.fetchModels();
    assert.deepEqual(f.calls.at(-1).body, { chat_completion_source: 'openai', secret_id: 'sec-gg' });
    assert.equal(f.$('#sdg-ext-model-sel').value, 'gpt-4o');
});

test('查不到模型列表时：退回读酒馆连接页上那份下拉；档案里记的模型一定在列表里', async t => {
    /* Claude 酒馆自己不查模型：直接读下拉 */
    const f = fixture(t);
    f.tavernProfile('p_claude').model = 'claude-custom';
    f.useTavern();
    f.fire('#sdg-ext-tavern-profile', 'p_claude');
    await f.fetchModels();
    assert.equal(f.calls.length, 0, '不去打酒馆后端');
    assert.deepEqual(clone(f.profile().tvModels), ['claude-custom', 'claude-sonnet-4-5', 'claude-opus-4-1']);

    /* 谷歌档案后端查失败（比如没存 Key）：也退回读下拉（AI Studio 那个下拉的 id 是 model_google_select） */
    const g = fixture(t, {}, { reply: () => ({ ok: false, status: 500, text: async () => '{"error":true}' }) });
    g.fire('#sdg-ext-api', 'tavern');
    g.fire('#sdg-ext-tavern-profile', 'p_google');
    await g.fetchModels();
    assert.equal(g.calls.length, 1);
    assert.deepEqual(g.calls[0].body, { chat_completion_source: 'makersuite', secret_id: 'sec-google' });
    assert.deepEqual(clone(g.profile().tvModels), ['gemini-2.5-flash', 'gemini-3.7-flash']);
    assert.ok(/已拉到「谷歌」的 2 个模型/.test(g.status()), g.status());
});

test('提取：按所选档案走酒馆给扩展留的接口发，只发一次；模型、温度自己定，不限输出，不套档案的预设', async t => {
    const f = fixture(t);
    f.useTavern();
    assert.equal(await f.extract(), 'a person in a room');
    assert.equal(f.svcCalls.length, 1);
    assert.equal(f.calls.length, 0, '不自己拼请求直发');
    const call = f.svcCalls[0];
    assert.equal(call.profileId, 'p_keung', '按这个档案发');
    /* prompt 是插件那一侧的对象，比较前过一遍 JSON */
    assert.deepEqual(clone(call.prompt).map(m => m.role), ['system', 'user']);
    assert.ok(call.prompt[1].content.includes('角色走进房间'));
    assert.equal(call.maxTokens, undefined, '不限输出');
    assert.equal(call.custom.stream, false);
    assert.equal(call.custom.extractData, false, '要原始应答，插件自己解析');
    assert.equal(call.custom.includePreset, false, '不套档案的预设');
    assert.ok(call.custom.signal instanceof f.w.AbortSignal, '把打断信号交给它');
    assert.deepEqual(clone(call.overridePayload), { model: 'k-default', temperature: 0.4, stream: false });
    assert.equal(call.overridePayload.max_tokens, undefined, '明确不限输出');
    assert.ok(!JSON.stringify(call).includes('PRIVATE_EXTRACT_KEY'), '插件里那把 Key 不出现在请求里');

    /* 下拉里选了别的模型：用选中的 */
    await f.fetchModels();
    f.fire('#sdg-ext-model-sel', 'k-vision');
    await f.extract();
    assert.equal(f.svcCalls.at(-1).overridePayload.model, 'k-vision');
    assert.equal(f.profile().tvModel, 'k-vision');

    /* 手填也行 */
    f.fire('#sdg-ext-model', 'k-manual');
    await f.extract();
    assert.equal(f.svcCalls.at(-1).overridePayload.model, 'k-manual');
});

test('Claude / 谷歌系档案：带上酒馆后端要的默认思考档位；Claude 另带输出上限（官方接口必填）', async t => {
    const f = fixture(t);
    f.useTavern();
    /* custom 档案两样都不带 */
    await f.extract();
    assert.equal('reasoning_effort' in f.svcCalls.at(-1).overridePayload, false);
    assert.equal(f.svcCalls.at(-1).overridePayload.max_tokens, undefined);

    /* 不带思考档位：酒馆后端给 Claude 强行开思考、给 Gemini 3 Pro 报错 */
    f.fire('#sdg-ext-tavern-profile', 'p_claude');
    await f.extract();
    assert.equal(f.svcCalls.at(-1).profileId, 'p_claude');
    assert.equal(f.svcCalls.at(-1).overridePayload.reasoning_effort, 'auto');
    assert.equal(f.svcCalls.at(-1).overridePayload.max_tokens, 32000, '32000 是酒馆 Claude 下拉里每个模型都收得下的数');
    await f.fetchModels();
    assert.equal(f.calls.length, 0);

    f.fire('#sdg-ext-tavern-profile', 'p_google');
    await f.extract();
    assert.equal(f.svcCalls.at(-1).profileId, 'p_google');
    assert.equal(f.svcCalls.at(-1).overridePayload.reasoning_effort, 'auto');
    assert.equal(f.svcCalls.at(-1).overridePayload.max_tokens, undefined, '谷歌不强制输出上限，不限');
});

test('站点报错：酒馆的接口把后端的报错包了一层，拆出来给用户，并说清站点的原话拿不到', async t => {
    const f = fixture(t, {}, { service: () => { throw serviceError('Bad Request'); } });
    f.useTavern();
    await assert.rejects(f.extract(), /^Error: 酒馆 API 报错：Bad Request（经酒馆后端转发，站点的原话拿不到）$/);
    assert.equal(f.svcCalls.length, 1, '只发一次，不重试');

    /* 没包原因的（比如酒馆的连接档案功能被关了） */
    const off = fixture(t, {}, { service: () => { throw new Error('Connection Manager is not available'); } });
    off.useTavern();
    await assert.rejects(off.extract(), /^Error: 酒馆 API 请求没发出去：Connection Manager is not available$/);
});

test('没档案可用（酒馆里没建 / 选的那个被删了）：发请求前就拦住，说清去哪弄', async t => {
    const none = fixture(t, {}, { noProfiles: true });
    none.useTavern();
    assert.deepEqual(none.profileOptions(), [['', '（酒馆里还没有连接档案）']]);
    assert.match(none.$('#sdg-ext-tavern-info').textContent, /酒馆里还没有连接档案/);
    assert.equal(none.$('#sdg-ext-tavern-info').style.display, '', '出问题时才出提示行');
    await assert.rejects(none.extract(), /请先在酒馆 API 连接页的「连接档案」里新建一个连接档案/);
    await none.fetchModels();
    assert.ok(/新建一个连接档案/.test(none.status()), none.status());
    await none.debug.testExtConnection();
    assert.ok(/新建一个连接档案/.test(none.status()), none.status());
    assert.equal(none.calls.length + none.svcCalls.length, 0);

    const gone = fixture(t);
    gone.useTavern();
    gone.removeTavernProfile('p_keung');
    gone.emit('CONNECTION_PROFILE_DELETED');
    assert.equal(gone.$('#sdg-ext-tavern-profile').value, '', '下拉里不再选中那个');
    assert.equal(gone.$('#sdg-ext-tavern-info').textContent, '原来选的酒馆档案已经被删了，重新选一个。');
    assert.equal(gone.$('#sdg-ext-tavern-info').style.display, '');
    await assert.rejects(gone.extract(), /请先选择酒馆连接：原来选的档案已经在酒馆里删掉了/);
    await gone.fetchModels();
    assert.ok(/原来选的档案已经在酒馆里删掉了/.test(gone.status()), gone.status());
    assert.equal(gone.calls.length + gone.svcCalls.length, 0);

    /* 没选模型、档案里也没记模型 */
    const f = fixture(t, {}, { profiles: [{ id: 'p_x', mode: 'cc', name: '没记模型', api: 'custom', 'api-url': 'https://x.test/v1', 'secret-id': 's' }], selected: 'p_x' });
    f.useTavern();
    await assert.rejects(f.extract(), /请先选择酒馆 API 的模型/);
    assert.equal(f.svcCalls.length, 0);
});

test('酒馆版本没有「连接档案」功能：提示用不了，别的接口不受影响', async t => {
    const f = fixture(t, {}, { noProfiles: true, noService: true });
    assert.equal(await f.extract(), 'a person in a room', 'OpenAI 兼容照常直连');
    f.useTavern();
    await assert.rejects(f.extract(), /这个酒馆版本用不了酒馆 API：没有「连接档案」功能/);
    f.fire('#sdg-ext-api', 'openai');
    assert.equal(await f.extract(), 'a person in a room');

    /* 老版本没暴露接口表：按档案自己的 mode 认，列表一样 */
    const old = fixture(t, {}, { noMap: true });
    old.fire('#sdg-ext-api', 'tavern');
    assert.deepEqual(old.profileOptions(), [['p_keung', 'keung'], ['p_gg', 'gg'], ['p_google', '谷歌'], ['p_claude', 'claude']]);
    await old.extract();
    assert.equal(old.svcCalls.length, 1);
});

test('酒馆里新建 / 删了连接档案：面板上的下拉跟着更新', t => {
    const f = fixture(t);
    f.context.extensionSettings.connectionManager.profiles.push({ id: 'p_new', mode: 'cc', name: '新站', api: 'custom', 'api-url': 'https://new.test/v1', model: 'n1', 'secret-id': 's' });
    f.emit('CONNECTION_PROFILE_CREATED');
    assert.equal(f.$('#sdg-ext-tavern-profile').options.length, 0, '没用酒馆 API 的时候不动面板');

    f.useTavern();
    assert.equal(f.$('#sdg-ext-tavern-profile').options.length, 5);
    f.removeTavernProfile('p_gg');
    f.emit('CONNECTION_PROFILE_DELETED');
    assert.equal(f.$('#sdg-ext-tavern-profile').options.length, 4);
    assert.equal(f.$('#sdg-ext-tavern-profile').value, 'p_keung', '选中的那个还在，不被换掉');
});

test('接口来回切、多个站点：三种接口各有各的模型，每个站点各用各的档案；重载后保留', async t => {
    const f = fixture(t, {}, { promptAnswer: '酒馆站B' });
    f.useTavern();
    f.fire('#sdg-ext-tavern-profile', 'p_gg');
    f.fire('#sdg-ext-api', 'openai');
    assert.equal(f.$('#sdg-ext-model').value, 'relay-model');
    await f.extract();
    assert.equal(f.calls.at(-1).url, 'https://extract.test/v1/chat/completions');
    f.fire('#sdg-ext-api', 'tavern');
    assert.equal(f.$('#sdg-ext-tavern-profile').value, 'p_gg', '第二次切回来还是自己选的那个档案');
    assert.equal(f.$('#sdg-ext-model').value, 'gpt-4o');
    await f.extract();
    assert.equal(f.svcCalls.at(-1).profileId, 'p_gg');
    assert.equal(f.svcCalls.at(-1).overridePayload.model, 'gpt-4o');

    /* 第二个站点：新站点是空白的，自己选接口，选了酒馆 API 默认用酒馆里当前选中的档案 */
    const siteA = f.profile().id;
    f.$('#sdg-ext-site-add').click();
    assert.equal(f.$('#sdg-ext-api').value, 'openai', '新建站点默认 OpenAI 兼容');
    f.fire('#sdg-ext-api', 'tavern');
    assert.equal(f.profile().tvProfile, 'p_keung');
    assert.equal(f.profile().tvModel, 'k-default');
    f.fire('#sdg-ext-site', siteA);
    assert.equal(f.profile().tvProfile, 'p_gg', '第一个站点不受影响');
    assert.equal(f.profile().tvModel, 'gpt-4o');
    assert.equal(f.$('#sdg-ext-api').value, 'tavern');
    assert.equal(f.$('#sdg-ext-tavern-profile').value, 'p_gg');

    const reloaded = fixture(t, clone(f.settings));
    assert.equal(reloaded.$('#sdg-ext-api').value, 'tavern');
    assert.equal(reloaded.$('#sdg-ext-tavern-profile').value, 'p_gg');
    assert.equal(reloaded.$('#sdg-ext-model').value, 'gpt-4o');
    await reloaded.extract();
    assert.equal(reloaded.svcCalls.at(-1).profileId, 'p_gg');
    assert.equal(reloaded.svcCalls.at(-1).overridePayload.model, 'gpt-4o');
});

test('测试连接：按所选档案发一条 Hi，成功 / 失败都带出结果', async t => {
    const f = fixture(t);
    f.useTavern();
    await f.debug.testExtConnection();
    assert.equal(f.svcCalls.length, 1);
    assert.equal(f.svcCalls[0].profileId, 'p_keung');
    assert.deepEqual(clone(f.svcCalls[0].prompt), [{ role: 'user', content: 'Hi' }]);
    assert.equal(f.svcCalls[0].overridePayload.model, 'k-default');
    assert.ok(/连接成功/.test(f.status()), f.status());

    const bad = fixture(t, {}, { service: () => { throw serviceError('Unauthorized'); } });
    bad.useTavern();
    await bad.debug.testExtConnection();
    assert.ok(/连接失败：酒馆 API 报错：Unauthorized/.test(bad.status()), bad.status());
});

test('超时和打断：打断信号交给酒馆的接口；到点没回就报超时', async t => {
    /* 挂着不回，直到信号被打断 */
    const hang = () => call => new Promise((_resolve, reject) => {
        call.custom.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); });
    });

    const slow = fixture(t, { requestTimeout: 5 }, { service: hang() });
    slow.useTavern();
    const pending = slow.extract();
    await new Promise(resolve => setImmediate(resolve));
    /* 跑掉插件排在 5000 毫秒后的那些任务（虚拟时钟，不真等）= 超时定时器到点 */
    for (const task of slow.timers.filter(x => x.ms === 5000)) task.fn();
    await assert.rejects(pending, /^Error: 酒馆 API 请求超时（5 秒内没有返回）$/);

    /* 用户点停止：照旧按打断处理 */
    const stopped = fixture(t, { requestTimeout: 0 }, { service: hang() });
    stopped.useTavern();
    const pending2 = stopped.extract();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(stopped.svcCalls.length, 1);
    stopped.debug.onStop();
    await assert.rejects(pending2, e => e.name === 'AbortError' && e.sdgUserAbort === true);
});

test('酒馆连接档案提取：放大编辑器里保存的多行规则随正文一起发送', async t => {
    const f = fixture(t);
    f.useTavern();
    const rule = '按三格安排阅读顺序。\n第二格写手部特写。';
    f.$('.sdg-grip[data-target="sdg-rules"]').click();
    f.$('#sdg-editor .sdg-editor-ta').value = rule;
    f.$('#sdg-editor .sdg-editor-save').click();
    for (const layers of [null, { prev: {}, locks: {} }]) {
        await f.debug.callSubAI('列车进站', '', layers);
        const user = f.svcCalls.at(-1).prompt[1];
        assert.equal(user.role, 'user');
        assert.ok(user.content.includes('【提取规则】\n' + rule + '\n\n【正文内容】\n列车进站'));
    }
});
