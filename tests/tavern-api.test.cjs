/*
 * 酒馆 API 回归（v1.8.39）
 *  · 提取站点接口多一项「酒馆 API（沿用酒馆当前连接）」：地址和 Key 都用酒馆「API 连接」页当前选中的接口
 *  · 「拉取模型」让酒馆后端去查它当前接口的模型列表；提取请求交给酒馆后端转发
 *  · 三种接口各有各的模型；插件里那把 Key 不出现在酒馆 API 的任何请求里
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));

/* 酒馆连接页上的模型下拉（上次连接成功时填好的那份） */
const TAVERN_CONN_HTML =
    '<select id="model_custom_select"><option value="relay-a">relay-a</option><option value="relay-b">relay-b</option></select>' +
    '<select id="model_claude_select"><option value="claude-sonnet-4-5">claude-sonnet-4-5</option><option value="claude-opus-4-1">claude-opus-4-1</option></select>' +
    '<select id="model_google_select"><option value="gemini-2.5-flash">gemini-2.5-flash</option><option value="gemini-3.7-flash">gemini-3.7-flash</option></select>' +
    '<select id="model_vertexai_select"><option value="gemini-2.5-flash">gemini-2.5-flash</option></select>';

/* 酒馆当前的连接设置（ctx().chatCompletionSettings = oai_settings，自定义 OpenAI 兼容接口） */
const TAVERN_CUSTOM = {
    chat_completion_source: 'custom', custom_url: 'https://chat.relay.test/v1', custom_model: 'relay-a',
    reverse_proxy: 'https://chat.relay.test/v1', proxy_password: 'TAVERN_PROXY_SECRET',
    vertexai_auth_mode: 'express', vertexai_region: 'global', vertexai_express_project_id: '', vertexai_model: 'gemini-2.5-flash',
    /* 酒馆自己的采样参数，不该被带进提取请求 */
    openai_max_tokens: 999, temp_openai: 0.9, top_p_openai: 0.5,
};

/* 应答形状照 src/endpoints/backends/chat-completions.js（release 1.19.1）：/status 回 { data: [{ id }] }，
   /generate 按来源回 OpenAI 形状；出错时回 { error: ... } */
const jsonReply = (status, value) => {
    const body = JSON.stringify(value);
    return { ok: status >= 200 && status < 300, status, headers: { get: () => 'application/json' }, text: async () => body, json: async () => JSON.parse(body) };
};
const okReply = text => jsonReply(200, { choices: [{ message: { content: text } }] });
const statusReply = ids => jsonReply(200, { data: ids.map(id => ({ id })) });

function fixture(t, overrides = {}, opts = {}) {
    const dom = new JSDOM('<!doctype html><body><div id="extensions_settings"></div><div id="chat"></div><textarea id="send_textarea"></textarea>' +
        (opts.noTavernUi ? '' : TAVERN_CONN_HTML) + '</body>', {
        url: 'https://tavern.test/', runScripts: 'outside-only',
        virtualConsole: new VirtualConsole().on('jsdomError', error => { throw error; }),
    });
    t.after(() => dom.window.close());
    const w = dom.window, timers = [], calls = [];
    w.setTimeout = fn => (timers.push(fn), timers.length);
    w.clearTimeout = () => {};
    w.confirm = () => true;
    w.prompt = (_msg, def) => opts.promptAnswer || def;
    const settings = Object.assign({
        sdgBuiltinSeeded17: true, extEndpoint: 'https://extract.test/v1', extModel: 'relay-model',
        extKey: 'PRIVATE_EXTRACT_KEY', autoExtract: false, autoGenerate: false, requestTimeout: 0,
    }, overrides);
    const context = {
        chat: [], extensionSettings: { 'st-drawgen': settings },
        chatCompletionSettings: opts.tavern === undefined ? clone(TAVERN_CUSTOM) : opts.tavern,
        mainApi: opts.mainApi === undefined ? 'openai' : opts.mainApi,
        saveSettings() {}, saveSettingsDebounced() {},
        getRequestHeaders: () => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'csrf-test' }),
    };
    if (opts.substituteParams) context.substituteParams = opts.substituteParams;
    if (opts.noRequestHeaders) delete context.getRequestHeaders;
    w.SillyTavern = { getContext: () => context };
    let reply = opts.reply || (url => (url.endsWith('/status') ? statusReply(['relay-a', 'relay-b', 'relay-c']) : okReply('a person in a room')));
    w.fetch = async (url, options) => {
        calls.push({ url: String(url), method: options.method, headers: options.headers, body: options.body ? JSON.parse(options.body) : null });
        return reply(String(url));
    };
    w.eval(source);
    timers.shift()();
    const $ = sel => w.document.querySelector(sel);
    const fire = (sel, value, type = 'change') => {
        const el = $(sel);
        assert.ok(el, sel + ' 存在');
        el.value = value;
        el.dispatchEvent(new w.Event(type, { bubbles: true }));
    };
    return {
        w, settings, debug: w.__sdgDebug, calls, $, fire,
        setReply(fn) { reply = fn; },
        status: () => ($('#sdg-status') || {}).textContent || '',
        profile: () => w.__sdgDebug.activeProfile('ext'),
        extract: () => w.__sdgDebug.callSubAI('角色走进房间', '', null),
        fetchModels: () => w.__sdgDebug.fetchModels('ext'),
        useTavern() { fire('#sdg-ext-api', 'tavern'); },
    };
}

test('默认仍是 OpenAI 兼容：接口下拉多了「酒馆 API」但不选，酒馆那组框不显示，老配置照常直连', async t => {
    const f = fixture(t);
    const options = Array.from(f.$('#sdg-ext-api').options).map(o => [o.value, o.textContent]);
    assert.deepEqual(options, [
        ['openai', 'OpenAI 兼容'], ['vertex', 'Vertex 直连'], ['tavern', '酒馆 API（沿用酒馆当前连接）'],
    ]);
    assert.equal(f.$('#sdg-ext-api').value, 'openai');
    assert.equal(f.$('#sdg-ext-box-tavern').style.display, 'none');
    assert.equal(f.$('#sdg-ext-box-openai').style.display, '');
    assert.equal(await f.extract(), 'a person in a room');
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].url, 'https://extract.test/v1/chat/completions');
    assert.equal(f.calls[0].body.model, 'relay-model');
    assert.equal(f.calls[0].headers.Authorization, 'Bearer PRIVATE_EXTRACT_KEY');
    assert.equal(f.calls[0].body.chat_completion_source, undefined);
    assert.equal(f.profile().tvModel, '', '新站点带上酒馆 API 的模型字段，默认是空的');
});

test('切到酒馆 API：地址 / Key 框收起，显示酒馆当前连接的信息，默认模型 = 酒馆里的当前模型；不发请求', t => {
    const f = fixture(t);
    f.useTavern();
    assert.equal(f.settings.extApi, 'tavern');
    assert.equal(f.$('#sdg-ext-api').value, 'tavern');
    assert.equal(f.$('#sdg-ext-box-tavern').style.display, '');
    assert.equal(f.$('#sdg-ext-box-openai').style.display, 'none');
    assert.equal(f.$('#sdg-ext-box-vertex').style.display, 'none');
    assert.match(f.$('#sdg-ext-tavern-info').textContent, /^酒馆当前接口：自定义（OpenAI 兼容） · https:\/\/chat\.relay\.test\/v1 · 酒馆里的模型：relay-a$/);
    assert.equal(f.$('#sdg-ext-tavern-warn').style.display, 'none', '酒馆连的是 chat/completions 类接口，不显示那条提醒');
    assert.equal(f.$('#sdg-ext-model').value, 'relay-a');
    assert.equal(f.settings.tvModel, 'relay-a');
    assert.equal(f.profile().tvModel, 'relay-a');
    assert.equal(f.settings.extModel, 'relay-model', 'OpenAI 兼容那份模型不动');
    assert.equal(f.settings.extKey, 'PRIVATE_EXTRACT_KEY', 'OpenAI 兼容那份 Key 原地保留，只是不用');
    assert.ok(/接口：酒馆 API（沿用酒馆当前连接）/.test(f.status()), f.status());
    assert.equal(f.calls.length, 0, '切接口不发任何请求');

    /* 走反代的接口：信息行显示反代地址 */
    const proxied = fixture(t, {}, { tavern: { chat_completion_source: 'openai', reverse_proxy: 'https://rp.test/v1', openai_model: 'gpt-4o' } });
    proxied.useTavern();
    assert.match(proxied.$('#sdg-ext-tavern-info').textContent, /^酒馆当前接口：OpenAI · 反代 https:\/\/rp\.test\/v1 · 酒馆里的模型：gpt-4o$/);
    assert.equal(proxied.settings.tvModel, 'gpt-4o');

    /* 酒馆还没连过接口：说清去哪连，模型留空 */
    const blank = fixture(t, {}, { tavern: {}, noTavernUi: true });
    blank.useTavern();
    assert.match(blank.$('#sdg-ext-tavern-info').textContent, /先在酒馆「API 连接」页选好接口/);
    assert.equal(blank.settings.tvModel, '');
});

test('拉取模型：让酒馆后端去查它当前接口的模型列表，请求头是酒馆的，不带插件里的 Key', async t => {
    const f = fixture(t);
    f.useTavern();
    await f.fetchModels();
    assert.equal(f.calls.length, 1);
    const call = f.calls[0];
    assert.equal(call.url, '/api/backends/chat-completions/status');
    assert.equal(call.method, 'POST');
    assert.equal(call.headers['X-CSRF-Token'], 'csrf-test');
    assert.equal(call.headers.Authorization, undefined);
    assert.deepEqual(call.body, { chat_completion_source: 'custom', custom_url: 'https://chat.relay.test/v1' });
    assert.ok(!JSON.stringify(call).includes('PRIVATE_EXTRACT_KEY'), '插件里那把 Key 不出现在请求里');
    assert.deepEqual(clone(f.profile().tvModels), ['relay-a', 'relay-b', 'relay-c']);
    assert.deepEqual(Array.from(f.$('#sdg-ext-model-sel').options).map(o => o.value), ['relay-a', 'relay-b', 'relay-c', '__manual__']);
    assert.equal(f.$('#sdg-ext-model-sel').value, 'relay-a', '默认选中酒馆里的当前模型');
    assert.deepEqual(clone(f.profile().models || []), [], 'OpenAI 兼容那份模型列表不动');
    assert.ok(/已拉到酒馆当前接口的 3 个模型/.test(f.status()), f.status());
});

test('下拉里选一个 / 点 ✎ 手填：存进这个站点，之后的提取请求就用它', async t => {
    const f = fixture(t);
    f.useTavern();
    await f.fetchModels();
    f.fire('#sdg-ext-model-sel', 'relay-c');
    assert.equal(f.settings.tvModel, 'relay-c');
    assert.equal(f.profile().tvModel, 'relay-c');
    assert.equal(f.$('#sdg-ext-model').value, 'relay-c');
    await f.extract();
    assert.equal(f.calls.at(-1).url, '/api/backends/chat-completions/generate');
    assert.equal(f.calls.at(-1).body.model, 'relay-c');

    f.fire('#sdg-ext-model', 'relay-manual');
    await f.extract();
    assert.equal(f.calls.at(-1).body.model, 'relay-manual', '手填模型可用');
    assert.equal(f.profile().tvModel, 'relay-manual');
});

test('酒馆 API 提取：只发一次，交给酒馆后端转发，带连接信息和所选模型，不带插件里的 Key 和酒馆的采样参数', async t => {
    const f = fixture(t);
    f.useTavern();
    assert.equal(await f.extract(), 'a person in a room');
    assert.equal(f.calls.length, 1);
    const call = f.calls[0];
    assert.equal(call.url, '/api/backends/chat-completions/generate');
    assert.equal(call.headers['X-CSRF-Token'], 'csrf-test');
    assert.equal(call.headers.Authorization, undefined);
    const b = call.body;
    assert.equal(b.chat_completion_source, 'custom');
    assert.equal(b.custom_url, 'https://chat.relay.test/v1');
    assert.equal(b.reverse_proxy, undefined, '自定义接口不走反代：酒馆里别的接口留下的反代地址不带（带了酒馆后端会找错密钥）');
    assert.equal(b.proxy_password, undefined);
    assert.equal(b.model, 'relay-a');
    assert.equal(b.temperature, 0.4);
    assert.equal(b.stream, false);
    assert.equal(b.max_tokens, undefined, '不限制输出上限');
    assert.equal(b.openai_max_tokens, undefined, '酒馆自己的采样参数不带');
    assert.equal(b.temp_openai, undefined);
    assert.equal(b.top_p_openai, undefined);
    assert.equal(b.vertexai_region, undefined, '别的接口的连接信息不带');
    assert.equal(b.custom_include_body, undefined, '空的不带');
    assert.equal(b.use_sysprompt, undefined, 'OpenAI 形状的接口不用带酒馆后端的那两个开关');
    assert.equal(b.reasoning_effort, undefined);
    assert.deepEqual(b.messages.map(m => m.role), ['system', 'user']);
    assert.ok(b.messages[1].content.includes('角色走进房间'));
    assert.ok(!JSON.stringify(call).includes('PRIVATE_EXTRACT_KEY'), '插件里那把 Key 不出现在酒馆 API 的请求里');
});

test('连接信息按接口带（照酒馆自己的分组）：只带当前接口那几项，别的接口留下的不带', async t => {
    /* 酒馆里各种接口都配过一点：每一项只应在它自己的接口上被带出去 */
    const tavern = {
        chat_completion_source: 'openai', reverse_proxy: 'https://rp.test/v1', proxy_password: 'RP_SECRET', openai_model: 'gpt-4o',
        custom_url: 'https://stale.test/v1', custom_include_headers: 'X-Stale: 1', custom_include_body: '{"a":1}', custom_exclude_body: '',
        azure_base_url: 'https://x.openai.azure.com', azure_deployment_name: 'dep', azure_api_version: '2024-02-15-preview',
        vertexai_auth_mode: 'full', vertexai_region: 'us-east4', vertexai_express_project_id: 'stale-proj',
        zai_endpoint: 'coding', minimax_endpoint: 'cn', siliconflow_endpoint: 'cn', pollinations_endpoint: 'anonymous',
        workers_ai_account_id: 'acc', nanogpt_provider: 'inc', nanogpt_payg_override: 'y',
    };
    const f = fixture(t, {}, { tavern });
    const s = f.w.SillyTavern.getContext().chatCompletionSettings;
    /* 插件里的对象生在酒馆页面那一侧，比较前先过一遍 JSON（同 vertex 测试的 clone） */
    const body = source => { s.chat_completion_source = source; return clone(f.debug.tavernConnBody()); };
    const proxy = { reverse_proxy: 'https://rp.test/v1', proxy_password: 'RP_SECRET' };
    assert.deepEqual(body('openai'), Object.assign({ chat_completion_source: 'openai' }, proxy), '走反代的接口带反代地址');
    assert.deepEqual(body('groq'), { chat_completion_source: 'groq' }, '不走反代的接口：酒馆里留着的反代地址不带');
    assert.deepEqual(body('openrouter'), { chat_completion_source: 'openrouter' });
    assert.deepEqual(body('claude'), Object.assign({ chat_completion_source: 'claude' }, proxy));
    assert.deepEqual(body('custom'), { chat_completion_source: 'custom', custom_url: 'https://stale.test/v1', custom_include_body: '{"a":1}', custom_include_headers: 'X-Stale: 1' });
    assert.deepEqual(body('vertexai'), Object.assign({ chat_completion_source: 'vertexai', vertexai_auth_mode: 'full', vertexai_region: 'us-east4', vertexai_express_project_id: 'stale-proj' }, proxy));
    assert.deepEqual(body('azure_openai'), { chat_completion_source: 'azure_openai', azure_base_url: 'https://x.openai.azure.com', azure_deployment_name: 'dep', azure_api_version: '2024-02-15-preview' });
    assert.deepEqual(body('zai'), Object.assign({ chat_completion_source: 'zai', zai_endpoint: 'coding' }, proxy));
    assert.deepEqual(body('minimax'), { chat_completion_source: 'minimax', minimax_endpoint: 'cn' });
    assert.deepEqual(body('siliconflow'), { chat_completion_source: 'siliconflow', siliconflow_endpoint: 'cn' });
    assert.deepEqual(body('pollinations'), { chat_completion_source: 'pollinations', pollinations_endpoint: 'anonymous' });
    assert.deepEqual(body('workers_ai'), { chat_completion_source: 'workers_ai', workers_ai_account_id: 'acc' });
    assert.deepEqual(body('nanogpt'), { chat_completion_source: 'nanogpt', nanogpt_provider: 'inc', nanogpt_payg_override: 'y' });
    assert.deepEqual(body('deepseek'), Object.assign({ chat_completion_source: 'deepseek' }, proxy));

    /* 空值不带（酒馆后端自己有默认值） */
    s.vertexai_region = ''; s.vertexai_express_project_id = ''; s.custom_include_body = '';
    assert.deepEqual(body('vertexai'), Object.assign({ chat_completion_source: 'vertexai', vertexai_auth_mode: 'full' }, proxy));

    /* 反代地址清空了：反代密码也不再单独往外带 */
    s.reverse_proxy = '';
    assert.deepEqual(body('openai'), { chat_completion_source: 'openai' });
    s.reverse_proxy = 'https://rp.test/v1';

    /* 整条链路：酒馆连着反代的 OpenAI 时，查模型和提取都带反代地址 */
    s.chat_completion_source = 'openai';
    f.useTavern();
    await f.fetchModels();
    assert.deepEqual(f.calls.at(-1).body, Object.assign({ chat_completion_source: 'openai' }, proxy));
    await f.extract();
    assert.deepEqual(f.calls.at(-1).body, Object.assign({ chat_completion_source: 'openai', model: 'gpt-4o', temperature: 0.4, stream: false }, proxy, {
        messages: f.calls.at(-1).body.messages,
    }));
    assert.equal(f.calls.at(-1).body.custom_url, undefined);
});

test('自定义接口的附加请求头 / 请求体：照酒馆的做法先替换里面的酒馆宏再发', async t => {
    const tavern = Object.assign(clone(TAVERN_CUSTOM), { custom_include_headers: 'X-User: {{user}}', custom_include_body: '{"top_k": 5}' });
    const f = fixture(t, {}, { tavern, substituteParams: v => String(v).replace(/\{\{user\}\}/g, 'Alice') });
    f.useTavern();
    await f.extract();
    assert.equal(f.calls.at(-1).body.custom_include_headers, 'X-User: Alice');
    assert.equal(f.calls.at(-1).body.custom_include_body, '{"top_k": 5}');

    /* 酒馆没给宏替换函数：原样发 */
    const plain = fixture(t, {}, { tavern });
    plain.useTavern();
    await plain.extract();
    assert.equal(plain.calls.at(-1).body.custom_include_headers, 'X-User: {{user}}');
});

test('接口来回切：三种接口各有各的模型，互不覆盖；酒馆的模型只抄一次', async t => {
    const f = fixture(t);
    f.useTavern();
    f.fire('#sdg-ext-model', 'relay-c');
    f.fire('#sdg-ext-api', 'openai');
    assert.equal(f.$('#sdg-ext-model').value, 'relay-model');
    assert.equal(f.$('#sdg-ext-endpoint').value, 'https://extract.test/v1');
    assert.equal(f.$('#sdg-ext-box-tavern').style.display, 'none');
    assert.equal(f.$('#sdg-ext-box-openai').style.display, '');
    await f.extract();
    assert.equal(f.calls.at(-1).url, 'https://extract.test/v1/chat/completions');
    assert.equal(f.calls.at(-1).body.model, 'relay-model');
    f.fire('#sdg-ext-api', 'vertex');
    assert.equal(f.$('#sdg-ext-box-tavern').style.display, 'none');
    await f.extract();
    assert.equal(f.calls.at(-1).body.chat_completion_source, 'vertexai');
    f.fire('#sdg-ext-api', 'tavern');
    assert.equal(f.$('#sdg-ext-box-openai').style.display, 'none');
    assert.equal(f.$('#sdg-ext-model').value, 'relay-c', '第二次切回来不被酒馆的当前模型盖掉');
    assert.equal(f.profile().model, 'relay-model');
    assert.equal(f.profile().vxModel, 'gemini-2.5-flash');
    await f.extract();
    assert.equal(f.calls.at(-1).body.chat_completion_source, 'custom');
    assert.equal(f.calls.at(-1).body.model, 'relay-c');
});

test('接口跟站点走：每个站点各用各的，重载后保留', async t => {
    const f = fixture(t, {}, { promptAnswer: '酒馆站' });
    const firstId = f.profile().id;
    f.$('#sdg-ext-site-add').click();
    assert.equal(f.$('#sdg-ext-api').value, 'openai', '新建站点默认 OpenAI 兼容');
    f.useTavern();
    f.fire('#sdg-ext-model', 'relay-b');
    const tavernId = f.profile().id;
    assert.notEqual(tavernId, firstId);
    f.fire('#sdg-ext-site', firstId);
    assert.equal(f.settings.extApi, 'openai');
    assert.equal(f.$('#sdg-ext-box-tavern').style.display, 'none');
    await f.extract();
    assert.equal(f.calls.at(-1).url, 'https://extract.test/v1/chat/completions');
    f.fire('#sdg-ext-site', tavernId);
    assert.equal(f.settings.extApi, 'tavern');
    assert.equal(f.$('#sdg-ext-api').value, 'tavern');
    assert.equal(f.$('#sdg-ext-box-tavern').style.display, '');
    assert.equal(f.$('#sdg-ext-model').value, 'relay-b');
    await f.extract();
    assert.equal(f.calls.at(-1).url, '/api/backends/chat-completions/generate');
    assert.equal(f.calls.at(-1).body.model, 'relay-b');

    const reloaded = fixture(t, clone(f.settings));
    assert.equal(reloaded.$('#sdg-ext-api').value, 'tavern');
    assert.equal(reloaded.$('#sdg-ext-model').value, 'relay-b');
    await reloaded.extract();
    assert.equal(reloaded.calls.at(-1).body.chat_completion_source, 'custom');
    assert.equal(reloaded.calls.at(-1).body.model, 'relay-b');
});

test('站点报错：状态码在前 + 酒馆后端给得出的原话，常见的几句配上往哪查；只发一次不重试', async t => {
    const f = fixture(t);
    f.useTavern();
    /* 酒馆后端把站点的错误包成 500 返回 */
    f.setReply(() => jsonReply(500, { error: { message: 'Bad Request' } }));
    await assert.rejects(f.extract(), e => {
        assert.ok(e.message.startsWith('酒馆 API 报错 500：Bad Request——站点拒了这次请求'), e.message);
        assert.ok(e.message.includes('站点的原话拿不到'), e.message);
        return true;
    });
    assert.equal(f.calls.length, 1);

    /* 站点出错时酒馆后端的常见回法：HTTP 200 + 只有一句状态文字（站点的原话被它吞了） */
    f.setReply(() => jsonReply(200, { error: { message: 'Unauthorized', quota_error: false } }));
    await assert.rejects(f.extract(), /^Error: 酒馆 API 报错：Unauthorized——Key 不对，或者这个接口的 Key 没在酒馆「API 连接」页存好（经酒馆后端转发，站点的原话拿不到）$/);

    /* 酒馆标了额度不足 */
    f.setReply(() => jsonReply(200, { error: { message: 'Too Many Requests', quota_error: true } }));
    await assert.rejects(f.extract(), /^Error: 酒馆 API 报错：Too Many Requests——额度用完了（经酒馆后端转发，站点的原话拿不到）$/);

    /* 谷歌系接口：酒馆后端把站点的原话和状态代号带出来了 */
    f.setReply(() => ({ ok: false, status: 500, text: async () => JSON.stringify({ error: { code: 429, message: 'Resource exhausted. Please try again later.', status: 'RESOURCE_EXHAUSTED' } }) }));
    await assert.rejects(f.extract(), /^Error: 酒馆 API 报错 500：Resource exhausted\. Please try again later\.（RESOURCE_EXHAUSTED）（经酒馆后端转发，站点的原话拿不到）$/);

    /* 整个返回就是一句话，不在常见的那几句里：原样带出，不乱猜 */
    f.setReply(() => jsonReply(502, 'Gateway time-out'));
    await assert.rejects(f.extract(), /^Error: 酒馆 API 报错 502：Gateway time-out（经酒馆后端转发，站点的原话拿不到）$/);

    /* 返回的不是 JSON：带上原始返回的开头 */
    f.setReply(() => ({ ok: false, status: 503, text: async () => '<html><body>Service Unavailable</body></html>' }));
    await assert.rejects(f.extract(), e => {
        assert.ok(e.message.startsWith('酒馆 API 报错 503：酒馆后端没给原因；原始返回：<html>'), e.message);
        return true;
    });
});

test('酒馆里没存这个接口的 Key：400 时提示去哪存；200 + error 也当失败，不当成功', async t => {
    const f = fixture(t);
    f.useTavern();
    f.setReply(() => jsonReply(400, { error: true }));
    await assert.rejects(f.extract(), e => {
        assert.ok(e.message.startsWith('酒馆 API 报错 400：酒馆后端没给原因'), e.message);
        assert.ok(e.message.includes('Key 没在酒馆「API 连接」页存好'), e.message);
        return true;
    });

    /* 站点没给正文（被拦 / 空回复）：酒馆后端回 200 + error */
    f.setReply(() => jsonReply(200, { error: { message: 'Provider returned no candidate\nPrompt was blocked' } }));
    await assert.rejects(f.extract(), /^Error: 酒馆 API 报错：Provider returned no candidate[\s\S]*Prompt was blocked（经酒馆后端转发，站点的原话拿不到）$/);
});

test('没选模型 / 拿不到请求头 / 酒馆没连接口 / 文本补全类接口：不发请求，直接说清原因（配置问题不乱报成站点出错）', async t => {
    const empty = fixture(t, {}, { tavern: {}, noTavernUi: true });
    empty.useTavern();
    await assert.rejects(empty.extract(), /请先选择酒馆 API 的模型/);
    assert.equal(empty.calls.length, 0);

    const old = fixture(t, {}, { noRequestHeaders: true });
    old.useTavern();
    await assert.rejects(old.extract(), /用不了酒馆 API/);
    assert.equal(old.calls.length, 0);

    const unlinked = fixture(t, { tvModel: 'some-model' }, { tavern: {}, noTavernUi: true });
    unlinked.fire('#sdg-ext-api', 'tavern');
    await assert.rejects(unlinked.extract(), /^Error: 请先选择酒馆的 API 连接：[\s\S]*去酒馆「API 连接」页选好接口并连接一次$/);
    assert.equal(unlinked.calls.length, 0);

    const text = fixture(t, {}, { mainApi: 'kobold' });
    text.useTavern();
    assert.equal(text.$('#sdg-ext-tavern-warn').style.display, '', '面板上显示那条用不了的提醒');
    await assert.rejects(text.extract(), /^Error: 请先选择 chat\/completions 类的接口：酒馆现在连的是文本补全类接口（kobold）/);
    assert.equal(text.calls.length, 0);
    await text.debug.testExtConnection();
    assert.equal(text.calls.length, 0);
    assert.ok(/文本补全类接口（kobold）/.test(text.status()), text.status());
});

test('酒馆后端查不了模型列表时：退回读连接页的模型下拉', async t => {
    const f = fixture(t, {}, { reply: () => jsonReply(500, { error: { message: 'No api key found for custom' } }) });
    f.useTavern();
    await f.fetchModels();
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].url, '/api/backends/chat-completions/status');
    assert.deepEqual(clone(f.profile().tvModels), ['relay-a', 'relay-b']);
    assert.deepEqual(Array.from(f.$('#sdg-ext-model-sel').options).map(o => o.value), ['relay-a', 'relay-b', '__manual__']);
    assert.equal(f.$('#sdg-ext-model-sel').value, 'relay-a');
    assert.ok(/已拉到酒馆当前接口的 2 个模型/.test(f.status()), f.status());

    /* 两边都读不到：提示手填 */
    const none = fixture(t, {}, { tavern: { chat_completion_source: 'custom', custom_model: '' }, noTavernUi: true, reply: () => jsonReply(500, { error: true }) });
    none.useTavern();
    await none.fetchModels();
    assert.ok(/没拉到酒馆当前接口的模型/.test(none.status()), none.status());
    assert.ok(/点 ✎ 手填/.test(none.status()), none.status());
    assert.deepEqual(clone(none.profile().tvModels || []), []);
});

test('Claude 这类酒馆自己不查模型的接口：只读连接页的下拉，不发网络请求', async t => {
    const f = fixture(t, {}, { tavern: { chat_completion_source: 'claude', claude_model: 'claude-opus-4-1' } });
    f.useTavern();
    assert.equal(f.settings.tvModel, 'claude-opus-4-1', '默认模型取酒馆里的 Claude 当前模型');
    await f.fetchModels();
    assert.equal(f.calls.length, 0, '不去打酒馆后端查模型的接口');
    assert.deepEqual(clone(f.profile().tvModels), ['claude-sonnet-4-5', 'claude-opus-4-1']);
    assert.equal(f.$('#sdg-ext-model-sel').value, 'claude-opus-4-1');
    assert.match(f.$('#sdg-ext-tavern-info').textContent, /^酒馆当前接口：Claude · 官方地址 · 酒馆里的模型：claude-opus-4-1$/);
    await f.extract();
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].body.chat_completion_source, 'claude');
    assert.equal(f.calls[0].body.model, 'claude-opus-4-1');
    assert.equal(f.calls[0].body.custom_url, undefined);
    assert.equal(f.calls[0].body.reverse_proxy, undefined);
    assert.equal(f.calls[0].body.use_sysprompt, true, '不带这个开关，酒馆后端会把系统提示词降成普通消息');
    assert.equal(f.calls[0].body.reasoning_effort, 'auto', '不带这个，酒馆后端会给 Claude 强行开思考');
    assert.equal(f.calls[0].body.max_tokens, 32000, 'Claude 官方接口必须给输出上限；32000 是酒馆 Claude 下拉里每个模型都收得下的数');
});

test('谷歌系接口（AI Studio / Vertex）：带上「用系统提示词」开关和默认思考档位，但不限输出长度', async t => {
    /* 酒馆后端对这两个接口的处理：不带 use_sysprompt = 丢系统提示词；不带 reasoning_effort = 思考预算算成 0（Gemini 3 Pro 不允许关思考） */
    const studio = fixture(t, {}, {
        tavern: { chat_completion_source: 'makersuite', google_model: 'gemini-2.5-flash' },
        reply: url => (url.endsWith('/status') ? statusReply(['gemini-2.5-flash', 'gemini-3.7-flash', 'gemini-3-pro']) : okReply('a person in a room')),
    });
    studio.useTavern();
    assert.equal(studio.settings.tvModel, 'gemini-2.5-flash');
    await studio.fetchModels();
    assert.equal(studio.calls.length, 1, 'AI Studio 跟酒馆一样让后端查模型列表（Vertex 才不查）');
    assert.equal(studio.calls[0].url, '/api/backends/chat-completions/status');
    assert.deepEqual(clone(studio.calls[0].body), { chat_completion_source: 'makersuite' });
    assert.deepEqual(clone(studio.profile().tvModels), ['gemini-2.5-flash', 'gemini-3.7-flash', 'gemini-3-pro'], 'gemini-3-pro 只在后端的返回里：列表来自酒馆后端');
    studio.fire('#sdg-ext-model-sel', 'gemini-3-pro');
    await studio.extract();
    const b = studio.calls.at(-1).body;
    assert.equal(b.chat_completion_source, 'makersuite');
    assert.equal(b.model, 'gemini-3-pro');
    assert.equal(b.use_sysprompt, true);
    assert.equal(b.reasoning_effort, 'auto');
    assert.equal(b.max_tokens, undefined, '谷歌不强制输出上限，不限');
    assert.equal(b.reverse_proxy, undefined);

    /* 后端查不到时退回读连接页的下拉（AI Studio 那个下拉的 id 是 model_google_select，不是 model_makersuite_select） */
    studio.setReply(() => jsonReply(500, { error: true }));
    await studio.fetchModels();
    assert.deepEqual(clone(studio.profile().tvModels), ['gemini-2.5-flash', 'gemini-3.7-flash']);

    /* 酒馆连着 Vertex（也属于 chat/completions）：连接字段 + 同样的两个开关 */
    const vertex = fixture(t, {}, { tavern: Object.assign(clone(TAVERN_CUSTOM), { chat_completion_source: 'vertexai', vertexai_model: 'gemini-2.5-flash', reverse_proxy: '', proxy_password: '' }) });
    vertex.useTavern();
    await vertex.fetchModels();
    assert.equal(vertex.calls.length, 0, 'Vertex 同样不查模型');
    await vertex.extract();
    const v = vertex.calls.at(-1).body;
    assert.deepEqual(clone(v), {
        chat_completion_source: 'vertexai', vertexai_auth_mode: 'express', vertexai_region: 'global',
        model: 'gemini-2.5-flash', temperature: 0.4, stream: false, use_sysprompt: true, reasoning_effort: 'auto', messages: v.messages,
    });
});

test('测试连接：发一条 Hi 给酒馆后端，成功 / 失败都带出结果', async t => {
    const f = fixture(t);
    f.useTavern();
    await f.debug.testExtConnection();
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].url, '/api/backends/chat-completions/generate');
    assert.equal(f.calls[0].body.chat_completion_source, 'custom');
    assert.equal(f.calls[0].body.model, 'relay-a');
    assert.deepEqual(f.calls[0].body.messages, [{ role: 'user', content: 'Hi' }]);
    assert.equal(f.calls[0].body.max_tokens, undefined);
    assert.ok(/连接成功/.test(f.status()), f.status());

    f.setReply(() => jsonReply(500, { error: { message: 'Bad Request' } }));
    await f.debug.testExtConnection();
    assert.ok(/连接失败：酒馆 API 报错 500：Bad Request/.test(f.status()), f.status());

    f.setReply(() => jsonReply(200, { error: { message: 'Provider returned no candidate' } }));
    await f.debug.testExtConnection();
    assert.ok(/连接失败：酒馆 API 报错：Provider returned no candidate/.test(f.status()), f.status());

    const unset = fixture(t, {}, { tavern: { chat_completion_source: 'custom' } });
    unset.useTavern();
    unset.calls.length = 0;
    await unset.debug.testExtConnection();
    assert.equal(unset.calls.length, 0);
    assert.ok(/请先选择酒馆 API 的模型/.test(unset.status()), unset.status());
});

test('酒馆里换了连接：重新打开「提取站点」时，面板上「酒馆当前接口」那一行跟着刷新，不用重启酒馆', t => {
    const f = fixture(t);
    f.useTavern();
    assert.match(f.$('#sdg-ext-tavern-info').textContent, /^酒馆当前接口：自定义（OpenAI 兼容） · https:\/\/chat\.relay\.test\/v1 · 酒馆里的模型：relay-a$/);

    /* 面板没刷新之前还是旧的那行；请求本身是按酒馆当下的连接发的 */
    const ctx = f.w.SillyTavern.getContext();
    ctx.chatCompletionSettings.chat_completion_source = 'deepseek'; ctx.chatCompletionSettings.reverse_proxy = ''; ctx.chatCompletionSettings.deepseek_model = 'deepseek-chat';
    assert.match(f.$('#sdg-ext-tavern-info').textContent, /自定义（OpenAI 兼容）/);
    assert.deepEqual(clone(f.debug.tavernConnBody()), { chat_completion_source: 'deepseek' });

    const fold = f.w.document.querySelector('#sdg-panel details.sdg-fold[data-fold="site"]');
    fold.open = true; fold.dispatchEvent(new f.w.Event('toggle'));
    assert.match(f.$('#sdg-ext-tavern-info').textContent, /^酒馆当前接口：DeepSeek · 官方地址 · 酒馆里的模型：deepseek-chat$/);
    assert.equal(f.$('#sdg-ext-tavern-warn').style.display, 'none');

    /* 酒馆这会儿改成连文本补全类接口了：那条用不了的提醒也要出来 */
    ctx.mainApi = 'kobold';
    fold.open = false; fold.dispatchEvent(new f.w.Event('toggle'));
    fold.open = true; fold.dispatchEvent(new f.w.Event('toggle'));
    assert.equal(f.$('#sdg-ext-tavern-warn').style.display, '');
});
