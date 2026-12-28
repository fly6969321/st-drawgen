const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, message, DATA } = require('./generation-fixture.cjs');

const daily = { id: 'daily', name: 'GPT 剧情', model: 'generator', endpoint: 'https://images.test/v1', channel: 'images', proxy: false };
const moss = { id: 'moss', name: 'Latent', model: 'MOSS-Image', endpoint: 'https://latent.moe', key: 'lat_sk_test_only',
    size: '1536x928', latentSteps: '7', latentSeed: '123', latentRulesId: 'mr', latentStyleId: 'ms', proxy: true };
const profiles = JSON.stringify([daily,moss]);
const layers = '<camera>Wide.</camera><env>Hall.</env><mood>Sun.</mood><chars>Two adults.</chars><outfit>Coats.</outfit><pose>Both stand.</pose>';

const mark = '<!--NSFW-->';
const sceneRule = `【场景识别】
根据本轮正文实际发生的剧情判断当前场景类型。
若当前处于明确的性行为场景，在回复末尾额外输出隐藏标记 <!--NSFW-->。
普通暧昧、拥抱、接吻、日常裸露、事后温存以及相关回忆或谈论均不添加标记。`;
function tagged(text='雨声渐近。') { return message(text+'\n'+mark); }
function setup(t, overrides = {}, mode='standard') {
    const prompts = [];

    const f = fixture(t, {
        genChannel: 'images', genProfileId: daily.id, genProfilesJson: profiles, autoLatentSite: moss.id,
        styleId:'ds', genStyle: 'Story {Description}', stylesJson:JSON.stringify([
            {id:'ds', name:'daily', value:'Story {Description}'}, {id:'ms', name:'other', value:'Ink {Description}'}]),
        rulesId:'dr', extRules:'常规规则甲', rulesJson:JSON.stringify([
            {id:'dr', name:'daily', text:'常规规则甲'},{id:'mr', name:'other', text:'单张规则乙'}]),
        extAnchors:'角色锚点丙', ...overrides
    }, c=>{
        Object.assign(c.event_types,{
            GENERATION_STARTED: 'start', GENERATION_ENDED: 'end', GENERATION_STOPPED:'cancel',
            GENERATE_AFTER_DATA: 'data', CHARACTER_MESSAGE_RENDERED: 'rendered'
        });
        if (mode==='standard') c.event_types.GENERATION_AFTER_COMMANDS='afterCommands';
        c.extensionPrompts = {};
        if (mode!=='unsupported') c.setExtensionPrompt=(key,value,position,depth,scan,role,filter)=>{
            c.extensionPrompts[key]={value,position,depth,scan,role,filter};
            if(value) prompts.push(c.extensionPrompts[key]);
        };
    });
    const el = id => f.w.document.getElementById('sdg-'+id);
    const change = (id, value) => {el(id).value=value;el(id).dispatchEvent(new f.w.Event('change',{bubbles:true}));};
    const click = async id => {el('btn-'+id).click();await f.settle();};
    const original = f.w.fetch, latent = [], order = [];
    const reply = (content) => f.respond(call=>{
        if (call.kind==='extract') return f.chatResponse(typeof content === 'function' ? content() : content);
        order.push('daily');
        return f.response({data:[{b64_json:DATA.split(',')[1]}]});
    });
    f.w.fetch=async(url,options)=>{
        const address=decodeURIComponent(String(url));
        if(address.endsWith('/api/generate/status'))return f.response({workersOnline:2,queued:0});
        if(address.endsWith('/api/generate')){
            order.push('moss');
            latent.push(JSON.parse(options.body));
            return f.response({id:'m',status:'succeeded',artworkId:'art'});
        }
        if(address.includes('/api/media/'))return {ok:true,blob:async()=>new f.w.Blob([Buffer.from(DATA.split(',')[1],'base64')],{type:'image/png'})};
        return original(url,options);
    };
    const run = async (content, idx=0) => {reply(content);f.emit('received',idx);await f.settle();};
    const start = (type='normal',opt={},dry=false)=> {
        f.emit('start',type,opt,dry);
        if(mode==='standard') f.emit('afterCommands',type,opt,dry);
    };
    const current = ()=>f.ctx.extensionPrompts['st-drawgen-scene']?.value || '';
    return Object.assign(f, {el,change,click,reply,run,latent,order,start,current,prompts});
}

test('自动切换默认关，打开后连续三楼各提取一次、只画一张，普通剧情恢复原站点与画风', async t=>{
    const f=setup(t,{autoLatentSite:undefined});
    assert.equal(f.el('auto-latent').checked,false);
    f.el('auto-latent').click();
    assert.equal(f.settings.autoLatentSite,'moss');
    const {chat} = f.ctx;
    chat[0] = message('<think>思考不参与</think>他开车去公园。<status>状态不参与</status>');
    await f.run('A road.');
    chat.push(tagged('<content>雨声渐近。</content><!--注释不参与-->'));
    await f.run('Two adults beside a window.',1);
    assert.equal(f.el('preview').value,'Two adults beside a window.');
    assert.match(f.el('scene-preview').textContent,/Latent/);
    assert.equal(chat[1].extra.sdg_latent_site,moss.id);
    assert.equal(chat[1].swipe_info[0].extra.sdg_latent_site,moss.id);
    assert.doesNotMatch(JSON.stringify(chat),/\[\[|lat_sk_|https:\/\/latent/);
    chat.push(message('次日清晨。'));
    await f.run('Morning.',2);
    assert.deepEqual(f.order,['daily','moss','daily']);
    assert.equal(f.extraction().length,3);
    assert.equal(f.el('scene-preview').textContent,'本次生图 · GPT 剧情');
    assert.deepEqual(f.generation().map(c=>c.body.prompt),['Story A road.','Story Morning.']);
    assert.equal(f.latent[0].prompt,'Ink Two adults beside a window.');
    assert.equal(f.latent[0].steps,7);
    assert.equal(f.latent[0].seed,123);
    assert.equal(f.latent[0].resolution,'landscape');
    for (const [i,c] of f.extraction().entries()) {
        const [system,user]=c.body.messages.map(m=>m.content);
        assert.doesNotMatch(system+user,/\[\[(STORY|LATENT|SKIP)\]\]|NSFW|不参与|lat_sk_|https:\/\/latent|Ink \{/);
        assert.equal(user.split('常规规则甲').length,i===1?1:2);
        assert.equal(user.split('单张规则乙').length,i===1?2:1);
        for (const key of ['角色锚点丙','【正文内容】']) assert.equal(user.split(key).length,2);
    }
    assert.doesNotMatch(JSON.stringify(chat),/NSFW/);
    assert.equal(f.settings.genProfileId,daily.id);
    assert.equal(f.settings.genEndpoint,daily.endpoint);
    assert.equal(f.settings.rulesId,'dr');
    assert.equal(f.settings.styleId,'ds');
    assert.equal(f.settings.genProfilesJson,profiles);
    assert.equal(f.settings.injectMode,'bottom');
    assert.ok(chat.every(m=>f.debug.findAllTags(m.mes).length===1));
    await Promise.all([f.debug.onRegenFloor(1), f.settle()]);
    assert.deepEqual(f.order,['daily','moss','daily','moss']);
    assert.equal(f.extraction().length,3);
    assert.equal(f.latent[1].prompt,f.latent[0].prompt);
});

test('分层剧情与 Latent 整段提取互相隔离，保留已选分层和注入模板', async t=>{
    const f = setup(t, {layered:true, template:'<draw>TEST {Description}</draw>'});
    await f.run(layers);
    assert.equal(f.ctx.chat[0].extra.sdg_layers.camera,'Wide.');
    f.ctx.chat.push(tagged('另一个片段。'));
    await f.run('An open window.',1);
    assert.equal(f.ctx.chat[1].extra.sdg_layers,undefined);
    assert.doesNotMatch(f.extraction()[1].body.messages[1].content,/常规规则甲|<camera>|NO_CHANGE|Hall\./);
    assert.match(f.extraction()[1].body.messages[1].content,/单张规则乙/);
    assert.equal(f.latent[0].prompt,'Ink An open window.');
    assert.equal(f.settings.layered,true);
    assert.match(f.ctx.chat[1].mes,/<draw>TEST An open window\.<\/draw>/);
    await Promise.all([f.debug.generateForFloor(1,'',0), f.settle()]);
    assert.equal(f.latent[1].prompt,f.latent[0].prompt);
    f.ctx.chat.push(message('回到大厅。'));
    await f.run(layers,2);
    assert.equal(f.ctx.chat[2].extra.sdg_layers.env,'Hall.');
    assert.deepEqual(f.order,['daily','moss','moss','daily']);
});

test('手动提取、编辑、注入、生图、重注入与重画沿用同一结果，不多提取', async t=>{
    const f=setup(t);
    f.ctx.chat[0]=tagged();
    f.reply('A blue scarf.');
    await f.click('extract');
    assert.deepEqual(f.order,[]);
    f.el('preview').value='A white scarf.';
    await f.click('inject');
    await f.click('generate');
    f.settings.template='<draw>{Description}</draw>';
    f.debug.reinjectDescToMessage(0,{preferRecord:true});
    await Promise.all([f.debug.generateForFloor(0,'',0), f.settle()]);
    assert.deepEqual(f.latent.map(b=>b.prompt),['Ink A white scarf.','Ink A white scarf.']);
    assert.equal(f.extraction().length,1);
    assert.equal(f.generation().length,0);
});

test('关闭、手动选择 Latent 和穿插模式均保留原提取格式',async t=>{
    const f=setup(t);
    f.el('auto-latent').click();
    f.reply('A field.');await f.click('extract');
    assert.doesNotMatch(f.extraction()[0].body.messages[1].content,/单张规则乙|\[\[STORY/);
    f.el('auto-latent').click();
    f.change('gen-site','moss');
    f.reply('An oak tree.');await f.click('extract');
    assert.doesNotMatch(f.extraction()[1].body.messages[1].content,/常规规则甲|\[\[STORY/);
    f.change('gen-site','daily');
    f.change('inject-mode','inline');
    f.ctx.chat[0]=message('大门打开。\n\n窗帘飘动。');
    f.reply('[{"paragraph":1,"anchor":"大门打开","description":"One."},{"paragraph":2,"anchor":"窗帘飘动","description":"Two."}]');
    await f.click('extract');
    assert.doesNotMatch(f.extraction()[2].body.messages[1].content,/单张规则乙|\[\[STORY/);
    assert.equal(f.el('inline-picker').options.length,2);
    assert.equal(f.settings.autoLatentSite,moss.id);
});

for (const change of ['切站点','关开关','切回复','改正文','停止']) test('提取中'+change+'会丢弃过期的识别结果', async t=>{
    const f=setup(t);
    f.ctx.chat[0]=tagged();
    await f.run(()=>{
        if(change==='切站点') f.change('gen-site','moss');
        if(change==='关开关') f.el('auto-latent').click();
        if(change==='切回复') f.ctx.chat[0].swipe_id=1;
        if(change==='改正文') f.ctx.chat[0].mes+='改';
        if(change==='停止') f.debug.onStop();
        return 'A window.';
    });
    assert.deepEqual(f.order,[]);
    assert.equal(f.ctx.chat[0].extra.sdg_latent_site,undefined);
});

test('未配置 Latent 时不能误开，多个 Latent 档案可选且使用指定的画风',async t=>{
    const plain = setup(t,{autoLatentSite:'',genProfilesJson:JSON.stringify([daily])});
    plain.el('auto-latent').click();
    assert.equal(plain.el('auto-latent').checked,false);
    assert.equal(plain.settings.autoLatentSite,'');
    const second = {...moss,id:'m2',name:'Latent 2',latentSteps:4,latentStyleId:'ds'};
    const f=setup(t,{genProfilesJson:JSON.stringify([daily,moss,second])});
    assert.equal(f.el('scene-site').options.length,2);
    f.change('scene-site','m2');
    f.ctx.chat[0]=tagged();
    await f.run('A park.');
    assert.equal(f.ctx.chat[0].extra.sdg_latent_site,'m2');
    assert.equal(f.latent[0].steps,4);
    assert.equal(f.latent[0].prompt,'Story A park.');
});

for(const phase of ['提取前删除','生图前改地址','选择后换回复','生图失败']) test(phase+'不向普通站点转发',async t=>{
    const f = setup(t);
    f.ctx.chat[0]=tagged();
    if(phase==='提取前删除') {
        f.settings.genProfilesJson=JSON.stringify([daily]);
        await f.run('Clouds.');
        f.runDelay(10000); await f.settle();
        assert.equal(f.extraction().length,0);
    } else if(phase==='生图失败') {
        const old=f.w.fetch;
        let submissions=0;
        f.w.fetch=async(url,options)=>{
            if(decodeURIComponent(url).endsWith('/api/generate')){
                submissions++;
                return f.response({message:'test failure'},400);
            }
            return old(url,options);
        };
        await f.run('Clouds.');
        f.runDelay(10000); await f.settle();
        assert.equal(f.extraction().length,1);
        assert.equal(submissions,1);
    } else {
        f.reply('Clouds.');
        await f.click('extract');
        if(phase==='生图前改地址')f.settings.genProfilesJson=JSON.stringify([daily,{...daily,id:'moss'}]);
        if(phase==='选择后换回复')f.ctx.chat[0].swipe_id=1;
        await f.click('generate');
        assert.equal(f.extraction().length,1);
    }
    assert.deepEqual(f.order,[]);
    assert.equal(f.generation().length,0);
});

test('同楼换回复单独保存判断，重新打开后各画各的，编辑后不复用旧标记',async t=>{
    const f=setup(t);
    const msg=f.ctx.chat[0]=tagged();
    await f.run('A lake.');
    msg.swipe_id=1;
    msg.mes='雨停了。';
    msg.swipes.push(msg.mes);
    msg.swipe_info.push({extra:{}});
    msg.extra={};
    await f.run('An umbrella.');
    assert.equal(msg.swipe_info[1].extra.sdg_latent_site,undefined);
    for(const index of [0,1,0]){
        msg.swipe_id=index;
        msg.mes=msg.swipes[index];
        msg.extra=JSON.parse(JSON.stringify(msg.swipe_info[index].extra));
        f.debug.restoreSwipeExtra(msg);
        await Promise.all([f.debug.onRegenFloor(0),f.settle()]);
    }
    msg.mes=msg.mes.replace('A lake.','A boat.');
    await Promise.all([f.debug.onRegenFloor(0),f.settle()]);
    assert.deepEqual(f.order,['moss','daily','moss','daily','moss','daily']);
    assert.equal(f.generation().at(-1).body.prompt,'Story A boat.');
    assert.equal(f.extraction().length,2);
});

test('相同的规则只发一次，截断的响应不调用生图',async t=>{
    const f=setup(t,{genProfilesJson:JSON.stringify([daily,{...moss,latentRulesId:'dr'}])});
    f.respond(()=>f.response({choices:[{finish_reason:'length',message:{content:'A truncated'}}]}));
    f.emit();await f.settle();
    assert.equal(f.extraction()[0].body.messages[1].content.split('常规规则甲').length,2);
    assert.doesNotMatch(f.ctx.chat[0].mes,/image###/);
    assert.deepEqual(f.order,[]);
    assert.match(f.el('status').textContent,/截断/);
});

test('主模型每轮只收到一条判断提示，生成数据就绪、停止、结束、切聊天和关闭开关均解除注入',t=>{
    const f=setup(t);
    f.ctx.extensionPrompts.other={value:'Other'};
    for (const [i,type] of ['normal','regenerate','swipe','continue','group_chat'].entries()) {
        f.start(type);
        const p=f.prompts.at(-1);
        assert.equal(f.prompts.length,i+1);
        assert.match(f.current(),/明确成年/);
        assert.equal(f.el('scene-rule').value,sceneRule);
        assert.equal(f.current(),sceneRule+'\n仅限明确成年的参与者。');
        assert.equal(f.current().split(mark).length,2);
        assert.doesNotMatch(f.current(),/lat_sk_|规则甲|规则乙|https:|Ink/);
        assert.deepEqual([p.position,p.depth,p.scan,p.role],[1,0,false,0]);
        assert.equal(p.filter(),true);
        if(i===4) f.el('nsfw-judge').click();
        else f.emit(['data','cancel','end','changed'][i]);
        assert.equal(f.current(),'');
        assert.equal(p.filter(),false);
        assert.equal(f.ctx.extensionPrompts.other.value,'Other');
    }
    assert.equal(f.settings.sceneJudgeOn,false);
    f.start();
    assert.equal(f.prompts.length,5);
    assert.equal(f.calls.length,0);
    assert.equal(f.ctx.chat[0].mes,'A woman enters the office.');
});
test('自动切换关闭、手动 Latent、正文穿插、画室关闭和非正文生成均不注入',t=>{
    const f=setup(t,{autoLatentSite:''});
    f.start();
    assert.equal(f.current(),'');
    f.el('auto-latent').click();
    for (const args of [['quiet'],['impersonate'],['normal',{},true],['normal',{quiet_prompt:'x'}],['normal',{quietImage:'x'}],['normal',{signal:{aborted:true}}],['background']]) f.start(...args);
    assert.equal(f.prompts.length,0);
    f.start();
    f.change('inject-mode','inline');
    assert.equal(f.current(),'');
    f.start();
    assert.equal(f.current(),'');
    f.change('inject-mode','bottom');
    f.start();
    f.change('gen-site','moss');
    assert.equal(f.current(),'');
    f.start();
    assert.equal(f.current(),'');
    f.change('gen-site','daily');
    f.start();
    f.el('power').click();
    assert.equal(f.current(),'');
    f.start();
    assert.equal(f.current(),'');
    f.el('power').click();
    f.start();
    f.el('auto-latent').click();
    assert.equal(f.current(),'');
    assert.equal(f.prompts.length,4);
});
test('正常开关判断无额外注释，自动切换不可用时才显示原因，恢复后清除提示', t=>{
    const f=setup(t);
    const hint=f.el('scene-hint');
    assert.equal(hint.style.display,'none');
    assert.equal(hint.textContent,'');
    f.el('nsfw-judge').click();
    assert.equal(hint.style.display,'none');
    assert.equal(f.el('scene-rule-box').style.display,'none');
    f.el('nsfw-judge').click();
    f.change('inject-mode','inline');
    assert.match(hint.textContent,/楼层底部/);
    assert.notEqual(hint.style.display,'none');
    assert.equal(f.el('scene-rule-box').style.display,'none');
    f.change('gen-site','moss');
    assert.match(hint.textContent,/日常站点.*楼层底部/);
    f.change('inject-mode','bottom');
    assert.match(hint.textContent,/日常站点/);
    f.change('gen-site','daily');
    assert.equal(hint.style.display,'none');
    assert.equal(hint.textContent,'');
    assert.notEqual(f.el('scene-rule-box').style.display,'none');
});
test('关掉 NSFW 判断后不注入，仍支持预设标记，完全关闭后由当前站点处理',async t=>{
    const f=setup(t);
    f.el('nsfw-judge').click();
    f.start();
    assert.equal(f.current(),'');
    f.ctx.chat[0]=tagged();
    await f.run('One.');
    f.el('auto-latent').click();
    f.ctx.chat.push(tagged());
    await f.run('Two.',1);
    assert.deepEqual(f.order,['moss','daily']);
    assert.doesNotMatch(JSON.stringify(f.extraction()),/NSFW/);
    f.el('auto-latent').click();
    f.start();
    assert.equal(f.current(),'');
    assert.equal(f.el('nsfw-judge').checked,false);
});
test('升级旧默认规则时保留关闭状态，重新开启后和清空输入时使用内置场景识别',t=>{
    const old='仅当本轮剧情中明确成年的角色正在发生性行为时标记为 NSFW。若已转场，以最新场景为准。暧昧、拥抱、亲吻、同床、日常更衣、事后相处、谈论、回忆或想象均不标记。';
    const f=setup(t,{sceneJudgeRule:old,sceneJudgeOn:false});
    assert.equal(f.settings.sceneJudgeRule,sceneRule);
    assert.equal(f.el('scene-rule').value,sceneRule);
    f.start();
    assert.equal(f.current(),'');
    f.el('nsfw-judge').click();
    f.start();
    assert.equal(f.current(),sceneRule+'\n仅限明确成年的参与者。');
    f.emit('end');
    f.el('scene-rule').value='   ';
    f.el('scene-rule').dispatchEvent(new f.w.Event('input'));
    f.start();
    assert.equal(f.current(),sceneRule+'\n仅限明确成年的参与者。');
});
test('升级后保留自定义完整规则，已有标记不重复补充，恢复默认可切回场景识别',t=>{
    const custom='按当前剧情判断。符合条件在末尾写 <!--NSFW-->。';
    const f=setup(t,{sceneJudgeRule:custom});
    assert.equal(f.el('scene-rule').value,custom);
    f.start();
    assert.equal(f.current(),custom+'\n仅限明确成年的参与者。');
    f.emit('end');
    f.el('scene-reset').click();
    assert.equal(f.el('scene-rule').value,sceneRule);
    f.start();
    assert.equal(f.current(),sceneRule+'\n仅限明确成年的参与者。');
});
test('旧版酒馆使用生成开始事件，自定义规则只写条件时补一次标记格式',t=>{
    const f=setup(t,{},'legacy');
    const initial=f.el('scene-rule').value;
    f.el('scene-rule').value='本楼自定义条件';
    f.el('scene-rule').dispatchEvent(new f.w.Event('input'));
    f.start();
    assert.equal(f.settings.sceneJudgeRule,'本楼自定义条件');
    assert.match(f.current(),/自定义条件/);
    assert.ok(f.current().includes(mark));
    f.emit('end');
    f.el('scene-reset').click();
    assert.equal(f.settings.sceneJudgeRule,initial);
    f.start();
    assert.ok(f.current().includes(initial));
    assert.doesNotMatch(f.current(),/自定义条件/);
});
test('主模型只用末尾注释切换，当前 GPT-A 换到 GPT-B，Latent 不覆盖选择',async t=>{
    const b={...daily,id:'b',model:'daily-two',name:'GPT-B'};
    const f=setup(t,{genProfilesJson:JSON.stringify([daily,b,moss])});
    await f.run('A.');
    f.change('gen-site','b');
    f.ctx.chat.push(tagged());
    await f.run('B.',1);
    f.ctx.chat.push(message('他开车回家，提起前一天的故事。'));
    await f.run('C.',2);
    assert.equal(f.el('gen-site').value,'b');
    assert.equal(f.el('scene-preview').textContent,'本次生图 · GPT-B');
    assert.deepEqual(f.generation().map(call=>call.body.model),['generator','daily-two']);
    assert.equal(f.extraction().length,3);
    assert.deepEqual(f.order,['daily','moss','daily']);
    assert.equal(f.settings.genProfileId,'b');
});
test('思考、状态栏、对话、另一条注释、代码和生图标签内的标记不会触发切换',async t=>{
    const f=setup(t);
    const bodies=['<think>'+mark+'</think>正文。','正文。<status>'+mark+'</status>','他说“'+mark+'”。',
        '正文。<!--example '+mark+' -->','正文。\n~~~\n'+mark+'\n~~~','正文。\nimage###A '+mark+'###',
        mark+'\n已经转场，这是另一段话。','正文。<!--NSFW=false-->','正文。\n<details>'+mark+'</details>'];
    for(const [i,text] of bodies.entries()){
        f.ctx.chat[i]=message(text);
        await f.run('A story.',i);
    }
    assert.equal(f.extraction().length,bodies.length);
    assert.equal(f.generation().length,bodies.length);
    assert.deepEqual(f.latent,[]);
});
test('正文和标点原样保留，清理流式转义文本，重复消息事件不重提，手动重提不丢判断',async t=>{
    const f=setup(t), root=f.w.document.querySelector('.mes_text');
    root.innerHTML='<p>“是吗？”</p><p>&lt;!--NSFW--&gt;</p>';
    const original='<content>“是吗？”</content>\n<!--手机注释-->';
    f.ctx.chat[0]=message(original+'\r\n<!-- nsfw -->  ');
    f.start(); await f.run('At the door.');
    assert.equal(f.current(),'');
    const m=f.ctx.chat[0];
    assert.equal(m.mes,original+'\n\nimage###At the door.###');
    assert.equal(m.swipes[0],m.mes);
    assert.equal(m.swipe_info[0].extra.sdg_scene_mark,m.extra.sdg_scene_mark);
    assert.doesNotMatch(root.textContent,/NSFW/);
    assert.equal(root.querySelectorAll('p').length,1);
    assert.match(f.extraction()[0].body.messages[1].content,/“是吗？”/);
    f.emit();await f.settle();
    assert.equal(f.extraction().length,1);
    await f.click('extract');
    assert.match(f.extraction().at(-1).body.messages[1].content,/单张规则乙/);
    m.mes+='\n清晨，已经到公司。';
    await f.click('extract');
    assert.match(f.extraction().at(-1).body.messages[1].content,/常规规则甲/);
    assert.equal(f.latent.length,1);
});
test('标记可在正文闭合标签前，未绑定规则不会发送日常 GPT 规则',async t=>{
    const f=setup(t,{genProfilesJson:JSON.stringify([daily,{...moss,latentRulesId:'gone'}])});
    f.ctx.chat[0]=message('<content>窗外下起雨。'+mark+'</content>\n<status>信息</status>');
    await f.run('A window.');
    assert.deepEqual(f.order,['moss']);
    assert.doesNotMatch(JSON.stringify(f.extraction()),/常规规则甲|单张规则乙|NSFW|信息/);
});
test('无标记的日常楼层无需 Latent 站点，移除后不会打断 GPT 剧情',async t=>{
    const f=setup(t,{genProfilesJson:JSON.stringify([daily])});
    f.start();
    assert.equal(f.current(),'');
    await f.run('A tree.');
    assert.deepEqual(f.order,['daily']);
});
test('没有主模型注入接口时给出明确提示，不额外发请求，预设标记可用',async t=>{
    const f=setup(t,{},'unsupported');
    assert.match(f.el('scene-hint').textContent,/预设/);
    f.start();
    assert.equal(f.calls.length,0);
    f.ctx.chat[0]=tagged();
    await f.run('A door.');
    assert.deepEqual(f.order,['moss']);
});
