const assert = require('node:assert/strict');
const { test } = require('node:test');
const { fixture, message, DATA } = require('./generation-fixture.cjs');

const prose = ['雨打在窗上。','她推开房门。','他把信递给她。','两人相视而笑。','楼下传来钟声。'];
const shot = (paragraph, description = 'Scene ' + paragraph, anchor = prose[paragraph - 1]) => ({ paragraph, anchor, description });
function studio(t, options = {}, paragraphs = prose) {
    const f = fixture(t, { injectMode: 'inline', retryOnce: false, genChannel: 'images', layered: true,
        extRules:'保留服装与人物表情', extAnchors:'楚然的长发', styleId:'s',
        stylesJson: JSON.stringify([{id:'s',name:'preset',value:'ink / {Description}'}]), ...options });
    const msg = f.ctx.chat[0] = message(paragraphs.join('\n\n'));
    const d = f.w.document, root = d.querySelector('.mes_text');
    root.innerHTML = paragraphs.map(p => '<p>' + p + '</p>').join('');
    function reply(rows) {
        f.respond(call => call.kind === 'extract' ? f.chatResponse(typeof rows === 'string' ? rows : JSON.stringify(rows)) :
            f.response({ data: [{ b64_json: DATA.split(',')[1] }] }));
    }
    reply([shot(1),shot(3)]);
    const el = id => d.getElementById('sdg-' + id);
    const change = (id, value, event = 'change') => { el(id).value=value; el(id).dispatchEvent(new f.w.Event(event,{bubbles:true})); };
    const click = async id => { el('btn-' + id).click(); await f.settle(); };
    function layout() {
        const display = root.cloneNode(true);
        const tools = display.querySelector('.sdg-group-tools');
        if (tools) {
            assert.equal(tools, display.lastElementChild);
            tools.remove();
        }
        for (const s of display.querySelectorAll('.sdg-slot')) s.replaceWith('['+s.dataset.i+']');
        return display.textContent.replace(/\s/g,'');
    }
    return Object.assign(f,{root,el,click,change,layout,msg,reply});
}

test('新装默认楼层底部，切换穿插仅暂停分层，已有设置不变', t => {
    const f = studio(t,{injectMode:undefined});
    assert.equal(f.el('inject-mode').value,'bottom');
    f.change('inject-mode','inline');
    assert.equal(f.settings.injectMode,'inline');
    assert.equal(f.el('layered').disabled,true);
    assert.equal(f.settings.layered,true);
    f.change('inject-mode','bottom');
    assert.equal(f.el('layered').checked,true);
    assert.equal(f.el('layered').disabled,false);
});

for(const n of [2,3,4]) test('自动穿插 '+n+' 张，单次提取、按原文排序，刷新前后均显示在段落下方', async t => {
    const f=studio(t);
    const order=[1,2,3,4].slice(0,n);
    const rows=order.map(i=>shot(i));
    f.reply(rows.slice().reverse());
    f.emit(); await f.settle();
    const system=f.extraction()[0].body.messages[0].content;
    const user=f.extraction()[0].body.messages[1].content;
    assert.match(system,/JSON/);
    assert.doesNotMatch(system,/Output only the final English Description/);
    for(const marker of ['[P2] 她推开房门。','2–4','保留服装与人物表情','楚然的长发','anchor']) assert.ok(user.includes(marker), marker);
    assert.doesNotMatch(user,/只输出最终英文 Description|<camera>/);
    const expected=prose.map((p,i)=>p+(i<n?'['+i+']':'')).join('');
    assert.equal(f.layout(),expected);
    assert.equal(f.root.querySelectorAll('img.sdg-img').length,n);
    assert.equal(f.msg.mes,f.msg.swipes[0]);
    assert.equal(f.msg.swipe_info[0].extra.sdg_inline.length,n);
    assert.equal(f.msg.mes,prose.map((p,i)=>p+(i<n?'\n\nimage###Scene '+(i+1)+'###':'')).join('\n\n'));
    assert.deepEqual(f.generation().map(call=>call.body.prompt),order.map(i=>'ink / Scene '+i));
    f.emit();await f.settle();
    assert.equal(f.generation().length,n);
    assert.equal(f.extraction().length,1);
    f.root.innerHTML=f.msg.mes.split('\n\n').map(p=>'<p>'+p+'</p>').join('');
    f.debug.renderFloorImage(0);
    assert.equal(f.layout(),expected);
    assert.equal(f.root.querySelectorAll('img.sdg-img').length,n);
});

for(const n of [2,3,4]) test('同一楼穿插 '+n+' 张只留一条折叠栏，操作整组不改原文或重新请求',async t=>{
    const f=studio(t);
    f.reply(Array.from({length:n},(_,i)=>shot(i+1)));
    f.emit();await f.settle();
    const slots=()=>[...f.root.querySelectorAll('.sdg-slot')];
    const toggle=()=>f.root.querySelector('.sdg-group-toggle');
    const original=f.msg.mes, layout=f.layout(), images=slots().map(s=>s.querySelector('img.sdg-img'));
    assert.equal(f.root.querySelectorAll('.sdg-bar').length,1);
    assert.equal(toggle().closest('.sdg-group-tools'),f.root.lastElementChild);
    assert.equal(f.root.lastElementChild.previousElementSibling.textContent,prose.at(-1));
    assert.equal(f.root.querySelector('.sdg-slot .sdg-bar'),null);
    assert.ok(toggle().textContent.includes(n+' 张'));
    assert.equal(toggle().getAttribute('aria-expanded'),'true');
    assert.ok(f.root.querySelector('.sdg-group-list').hidden);
    toggle().click();
    assert.equal(toggle().getAttribute('aria-expanded'),'false');
    assert.ok(slots().every(s=>s.hidden));
    assert.ok(slots().every(s=>s.querySelector('.sdg-imgbox').style.display==='none'));
    f.debug.renderFloorImage(0);
    assert.equal(f.root.querySelectorAll('.sdg-bar.closed').length,1);
    toggle().click();
    assert.ok(slots().every((s,i)=>!s.hidden&&s.querySelector('.sdg-imgbox').style.display===''&&s.querySelector('img')===images[i]));
    assert.equal(f.layout(),layout);
    assert.equal(f.msg.mes,original);
    toggle().click();
    f.root.innerHTML=original.split('\n\n').map(s=>'<p>'+s+'</p>').join('');
    f.debug.renderFloorImage(0);
    assert.equal(f.root.querySelectorAll('.sdg-bar').length,1);
    assert.equal(toggle().getAttribute('aria-expanded'),'false');
    assert.equal(f.layout(),layout);
    assert.equal(f.extraction().length,1);
    assert.equal(f.generation().length,n);
});

test('单张操作只重画选中的画面，翻页和预览使用它自己的图库',async t=>{
    const f=studio(t);
    f.reply([shot(1),shot(3),shot(5)]);
    f.emit();await f.settle();
    const list=()=>f.root.querySelector('.sdg-group-list');
    const rows=()=>list().querySelectorAll('.sdg-group-row');
    const second=()=>f.root.querySelector('.sdg-slot[data-i="1"] img');
    f.root.querySelector('.sdg-group-menu').click();
    assert.equal(list().hidden,false);
    assert.equal(rows().length,3);
    rows()[1].querySelector('.sdg-slot-regen').click();
    await f.settle();
    assert.deepEqual(f.generation().map(c=>c.body.prompt),['ink / Scene 1','ink / Scene 3','ink / Scene 5','ink / Scene 3']);
    assert.deepEqual([0,1,2].map(i=>f.debug.getImageCount(f.msg,i)),[1,2,1]);
    f.debug.setImage(f.msg,1,'/distinct.jpg');
    f.debug.renderFloorImage(0);
    assert.equal(list().hidden,false);
    assert.equal(second().getAttribute('src'),'/distinct.jpg');
    rows()[1].querySelector('.sdg-pg[data-d="-1"]').click();
    assert.equal(rows()[1].querySelector('.sdg-pgn').textContent,'2/3');
    assert.notEqual(second().getAttribute('src'),'/distinct.jpg');
    second().click();
    assert.equal(f.w.document.querySelector('#sdg-image-preview img').getAttribute('src'),second().getAttribute('src'));
    f.w.document.querySelector('.sdg-preview-close').click();
    f.root.querySelector('.sdg-group-toggle').click();
    assert.equal(list().hidden,true);
    assert.equal(f.generation().length,4);
});

test('未出图时可逐张补图，收起后生成完成不自动展开，删至一张恢复原折叠栏',async t=>{
    const f=studio(t,{autoGenerate:false});
    f.emit();await f.settle();
    const control=()=>f.root.querySelector('.sdg-group-toggle');
    const tasks=()=>f.root.querySelectorAll('.sdg-group-row .sdg-genbtn');
    assert.equal(f.root.querySelectorAll('.sdg-bar').length,1);
    f.root.querySelector('.sdg-group-menu').click();
    assert.equal(tasks().length,2);
    tasks()[1].click();await f.settle();
    assert.deepEqual(f.generation().map(c=>c.body.prompt),['ink / Scene 3']);
    control().click();
    f.root.querySelector('.sdg-group-menu').click();
    tasks()[0].click();await f.settle();
    assert.equal(control().getAttribute('aria-expanded'),'false');
    assert.equal(f.generation().length,2);
    f.msg.mes=f.msg.swipes[0]=f.msg.mes.replace('image###Scene 1###','');
    f.debug.renderFloorImage(0);
    assert.equal(control(),null);
    assert.equal(f.root.querySelectorAll('.sdg-bar').length,1);
    assert.ok(!f.root.querySelector('.sdg-slot').hidden);
    assert.ok(f.root.querySelector('.sdg-slot-regen'));
});

test('从正文删除原第 1 张后重新编号，重画与翻图均跟随剩余画面',async t=>{
    const f=studio(t);
    f.reply([shot(1),shot(3),shot(5)]);
    f.emit();await f.settle();
    f.root.querySelector('.sdg-group-menu').click();
    f.msg.mes=f.msg.swipes[0]=f.msg.mes.replace('image###Scene 1###','');
    f.root.querySelector('.sdg-group-row .sdg-slot-regen').click(); // 编辑刚结束，旧按钮不可发请求
    await f.settle();
    assert.equal(f.generation().length,3);
    assert.equal(f.root.querySelectorAll('.sdg-group-row').length,2);
    f.root.querySelector('.sdg-group-menu').click();
    const first=()=>f.root.querySelector('.sdg-group-row');
    assert.equal(first().dataset.gallerySlot,'1');
    assert.match(first().textContent,/重画第 1 张/);
    first().querySelector('.sdg-slot-regen').click();await f.settle();
    assert.equal(f.generation().at(-1).body.prompt,'ink / Scene 3');
    first().querySelector('.sdg-pg[data-d="-1"]').click();
    assert.equal(f.debug.getImageCur(f.msg,1),0);
    assert.equal(f.debug.getImageCount(f.msg,2),1);
    assert.equal(f.generation().length,4);
});

test('全部重画只处理穿插的编号，保留其他手填标签和折叠状态',async t=>{
    const f=studio(t,{},[...prose,'image###manual###']);
    f.emit();await f.settle();
    assert.equal(f.root.querySelectorAll('.sdg-group-tools').length,1);
    assert.equal(f.root.querySelectorAll('.sdg-slot .sdg-genbtn').length,1);
    f.root.querySelector('.sdg-group-toggle').click();
    f.root.querySelector('.sdg-group-menu').click();
    assert.equal(f.generation().length,2);
    f.root.querySelector('.sdg-group-all').click();await f.settle();
    assert.deepEqual(f.generation().map(c=>c.body.prompt),['ink / Scene 1','ink / Scene 3','ink / Scene 1','ink / Scene 3']);
    assert.equal(f.root.querySelectorAll('.sdg-slot[hidden]').length,2);
    assert.ok(f.root.querySelector('.sdg-group-tools .sdg-bar.closed'));
    const preview=f.root.querySelector('.sdg-group-preview');
    preview.click();
    assert.ok(f.w.document.querySelector('#sdg-image-preview'));
    assert.equal(f.generation().length,4);
});

test('穿插栏按回复隔离，回复切换和切回时没有重复工具栏或串图',async t=>{
    const f=studio(t);
    f.emit();await f.settle();
    const original=f.msg.mes, extras=f.msg.extra;
    const first=()=>f.root.querySelector('.sdg-group-toggle');
    first().click();
    f.msg.swipe_id=1; f.msg.mes=f.msg.swipes[1]=prose.join('\n\n');f.msg.extra={};
    f.root.innerHTML=prose.map(p=>'<p>'+p+'</p>').join('');
    f.debug.renderFloorImage(0);
    assert.equal(f.root.querySelector('.sdg-group-tools'),null);
    f.reply([shot(2),shot(4)]);
    await f.click('extract');await f.click('inject');await f.click('generate');
    assert.equal(first().getAttribute('aria-expanded'),'true');
    f.msg.swipe_id=0;f.msg.mes=original;f.msg.extra=extras;
    f.root.innerHTML=original.split('\n\n').map(s=>'<p>'+s+'</p>').join('');
    f.debug.renderFloorImage(0);
    assert.equal(first().getAttribute('aria-expanded'),'false');
    assert.equal(f.root.querySelectorAll('.sdg-bar').length,1);
    assert.equal(f.generation().length,4);
});

test('删楼后新消息重用楼号仍默认展开，生成中收起不会打断队列',async t=>{
    const f=studio(t);
    f.emit();await f.settle();
    const toggle=()=>f.root.querySelector('.sdg-group-toggle');
    toggle().click();
    const next=f.ctx.chat[0]=message(prose.join('\n\n'));
    f.root.innerHTML=prose.map(p=>'<p>'+p+'</p>').join('');
    let response;
    f.respond(call=>{
        if(call.kind==='extract')return f.chatResponse(JSON.stringify([shot(2),shot(3),shot(4)]));
        if(!response)return new Promise(resolve=>{response=resolve});
        return f.response({data:[{b64_json:DATA.split(',')[1]}]});
    });
    f.emit();
    for(let i=0;i<40&&!response;i++)await f.pump();
    assert.equal(typeof response,'function');
    assert.equal(toggle().getAttribute('aria-expanded'),'true');
    assert.match(f.root.querySelector('.sdg-group-menu').textContent,/生成中/);
    toggle().click();
    response(f.response({data:[{b64_json:DATA.split(',')[1]}]}));
    await f.settle();
    assert.equal(toggle().getAttribute('aria-expanded'),'false');
    assert.equal(f.root.querySelectorAll('.sdg-slot[hidden]').length,3);
    assert.deepEqual([0,1,2].map(i=>f.debug.getImageCount(next,i)),[1,1,1]);
    assert.equal(f.generation().length,5);
});

test('手动提取逐张编辑，整组注入幂等，已有图片不重复计费，重新提取替换旧组',async t=>{
    const f=studio(t,{autoExtract:false});
    const original=f.msg.mes;
    await f.click('extract');
    assert.equal(f.el('inline-picker').options.length,2);
    assert.equal(f.msg.mes,original);
    f.change('inline-picker','1');
    assert.equal(f.el('preview').value,'Scene 3');
    f.change('preview','With the letter.','input');
    f.change('inline-picker','0');
    assert.equal(f.el('preview').value,'Scene 1');
    await f.click('inject');await f.click('inject');
    assert.equal(f.generation().length,0);
    assert.equal(f.debug.findAllTags(f.msg.mes).length,2);
    assert.ok(f.msg.mes.includes('他把信递给她。\n\nimage###With the letter.###'));
    await f.click('generate'); await f.click('generate');
    assert.deepEqual(f.generation().map(call=>call.body.prompt),['ink / Scene 1','ink / With the letter.']);
    f.reply([shot(2),shot(4)]);
    await f.click('extract');
    await f.click('inject');
    assert.equal(f.debug.findAllTags(f.msg.mes).length,2);
    assert.equal(f.layout(),'雨打在窗上。她推开房门。[0]他把信递给她。两人相视而笑。[1]楼下传来钟声。');
    assert.equal(f.msg.mes.replace(/\n\nimage###.*?###/g,''),original);
});

test('穿插只读正文，忽略代码、历史图、隐藏注释、状态栏；节点与原有事件不被重建',async t=>{
    const f=studio(t,{autoGenerate:false,autoExtract:false});
    const original='<think>推理</think><content>**她推开房门。**\r\n<!-- 手机卡 -->\r\nimage###unrelated###\r\n他把信递给她。\r\n```\r\n代码\r\n```\r\n两人相视而笑。</content>\n<details>状态栏</details>';
    f.msg.mes=f.msg.swipes[0]=original;
    f.root.innerHTML='<p><strong>她推开</strong>房门。</p><div id="phone"></div>image###unrelated###<p>他把信递给她。<br>两人相视而笑。</p><details>状态栏</details>';
    const phone=f.root.querySelector('#phone');
    f.reply([{paragraph:99,anchor:'她推开房门',description:'A door.'},{paragraph:'P2',anchor:'他把信递给她',description:'The letter.'}]);
    await f.click('extract');await f.click('inject');
    const prompt=f.extraction()[0].body.messages[1].content;
    assert.doesNotMatch(prompt.split("【正文穿插")[0],/推理|手机卡|unrelated|代码|状态栏/);
    assert.match(prompt,/\[P2\] 他把信递给她。/);
    assert.equal(f.msg.mes.replace(/\r\n\r\nimage###(A door|The letter)\.###\r\n/g,''), original);
    assert.equal(f.layout(),'她推开房门。[0][1]他把信递给她。[2]两人相视而笑。状态栏');
    assert.equal(f.root.querySelector('#phone'),phone);
    assert.equal(f.generation().length,0);
});

test('原文没有换行时按完整句末定位，正文没有被重写',async t=>{
    const f=studio(t,{autoGenerate:false},[prose.join('')]);
    f.emit();await f.settle();
    assert.equal(f.layout(),'雨打在窗上。[0]她推开房门。他把信递给她。[1]两人相视而笑。楼下传来钟声。');
    assert.equal(f.msg.mes.replace(/\n\nimage###.*?###\n\n/g,''),prose.join(''));
});

test('穿插遇到美化拆开的问号、后引号和句号，图片始终在完整段落之后', async t=>{
    const lines=['他问：“是谁先占了谁的地方？”','她碰了碰纽扣。','“是我留的。”'];
    const f=studio(t,{},lines);
    const first='<p>他问：<q><span>“是谁先占了谁的地方</span><span>？</span>”</q></p>';
    const second='<p><em>她碰了碰纽扣</em><span>。</span></p>';
    f.root.innerHTML=first+second+'<p>'+lines[2]+'</p>';
    f.reply([shot(1,'A question.','谁的地方'),shot(2,'A button.','纽扣')]);
    f.emit(); await f.settle();
    const expected=lines[0]+'[0]'+lines[1]+'[1]'+lines[2];
    assert.equal(f.msg.mes,[lines[0],'image###A question.###',lines[1],'image###A button.###',lines[2]].join('\n\n'));
    assert.equal(f.layout(),expected);
    assert.equal(f.root.querySelectorAll('p + .sdg-slot').length,2);
    assert.equal(f.root.querySelector('p').outerHTML,first);
    f.debug.renderFloorImage(0);
    assert.equal(f.layout(),expected);
    f.root.innerHTML=f.msg.mes.split('\n\n').map(s=>'<p>'+s+'</p>').join('');
    f.debug.renderFloorImage(0);
    assert.equal(f.layout(),expected);
    assert.equal(f.generation().length,2);
});

test('穿插跨过行内空白和连续标点，保留下一行开头的引号和省略号', async t=>{
    const f=studio(t,{autoGenerate:false},['**「听见了吗……？」**','轻轻点头。','……“好。”']);
    f.root.innerHTML='<p><strong>「听见了吗\u200b<span>…</span>&nbsp;<i>…？</i>」</strong><br>轻轻点头 \n <span>。</span><br>……“好。”</p>';
    f.reply([shot(1,'A whisper.','听见了吗'),shot(2,'A nod.','轻轻点头')]);
    f.emit(); await f.settle();
    assert.equal(f.layout().replace(/\u200b/g,''),'「听见了吗……？」[0]轻轻点头。[1]……“好。”');
    assert.equal(f.root.querySelectorAll('strong .sdg-slot').length,0);
});

test('无换行的正文在连续收尾标点之后拆句，不拆掉右括号或带走下句开头的引号',async t=>{
    const original='【他问：“真的？！”】“是的。”她笑了。';
    const f=studio(t,{autoGenerate:false},[original]);
    f.reply([shot(1,'He asks.','他问'),shot(2,'She answers.','是的')]);
    f.emit();await f.settle();
    assert.equal(f.msg.mes,'【他问：“真的？！”】\n\nimage###He asks.###\n\n“是的。”\n\nimage###She answers.###\n\n她笑了。');
    assert.equal(f.layout(),'【他问：“真的？！”】[0]“是的。”[1]她笑了。');
});

test('中英文标点替换和引号末尾的空白不把折叠条留在对白样式中',async t=>{
    const f=studio(t,{autoGenerate:false},['"看到了吗?"','她点了点头。','“……走吧。”']);
    f.root.innerHTML='<p><q>“看到了吗<span>？</span>”\u200b<!--end--></q>\n</p><p>她点了点头<span>。</span>\n</p><p>“……走吧。”</p>';
    f.reply([shot(1,'A question.','看到了吗'),shot(2,'A nod.','点了点头')]);
    f.emit();await f.settle();
    assert.equal(f.layout().replace(/\u200b/g,''),'“看到了吗？”[0]她点了点头。[1]“……走吧。”');
    assert.equal(f.root.querySelectorAll('p + .sdg-slot').length,2);
});

test('重复原文以指定段号定位，第二处不会落在第一处',async t=>{
    const f=studio(t,{autoGenerate:false},[prose[0],prose[0],prose[2]]);
    f.reply([shot(2,'Rain.',prose[0]),shot(3)]);
    f.emit();await f.settle();
    assert.equal(f.layout(),'雨打在窗上。雨打在窗上。[0]他把信递给她。[1]');
});
test('无效定位、地点重复、违规嵌套或模型回传正文均不写入也不提交图片',async t=>{
    const f=studio(t);
    for (const rows of [
        [shot(1),shot(3,'Test','原文里没有的句子')],
        [shot(1),shot(1,'Twice')],
        [shot(1),shot(3,'image###one### image###two###')],
        [shot(1),shot(3,'<script>bad</script>')],
        [shot(1),shot(3,'Scene 1')],
        '正文+image###A dog.###+正文+image###A tree.###',
        '[{"paragraph":1,"description":"incomplete"'
    ]) {
        f.reply(rows);
        f.ctx.chat[0]=message(prose.join('\n\n'));
        f.emit();await f.settle();
        assert.equal(f.ctx.chat[0].mes,prose.join('\n\n'));
        assert.match(f.el('status').textContent,/穿插/);
    }
    assert.equal(f.generation().length,0);
});
test('穿插自动提取可以只预览或只注入，切换后保留自动化选项',async t=>{
    const f=studio(t,{autoGenerate:false,autoInject:false});
    f.emit();await f.settle();
    assert.equal(f.el('inline-picker').options.length,2);
    assert.equal(f.msg.mes,prose.join('\n\n'));
    await f.click('inject');
    assert.equal(f.debug.findAllTags(f.msg.mes).length,2);
    assert.equal(f.generation().length,0);
    f.change('inject-mode','bottom');
    assert.equal(f.el('inline-picker').options.length,0);
    assert.equal(f.el('preview').value,'');
    assert.equal(f.settings.autoGenerate,false);
    assert.equal(f.settings.autoInject,false);
});
test('穿插重注入仍在原位置，单独重画取正确描述',async t=>{
    const f=studio(t,{template:'<draw>extra: {Description}</draw>',autoGenerate:false});
    f.emit();await f.settle();
    const orig=f.layout();
    assert.match(f.msg.mes,/<draw>extra: Scene 1<\/draw>/);
    f.settings.template='image###{Description}###';
    f.debug.reinjectDescToMessage(0,{preferRecord:true});
    assert.equal(f.layout(),orig);
    assert.equal(f.debug.findAllTags(f.msg.mes).length,2);
    const p=f.debug.onRegenFloor(0); await f.settle(); await p;
    assert.deepEqual(f.generation().map(c=>c.body.prompt),['ink / Scene 1','ink / Scene 3']);
});
for(const change of ['改正文','换回复','新聊天','换模式'])test('手动提取后'+change+'不会串图', async t=>{
    const f=studio(t);
    await f.click('extract');
    if(change==='改正文') f.msg.mes+='继续。';
    if(change==='换回复') f.msg.swipe_id=1;
    if(change==='新聊天'){ f.ctx.chat=[message('新的正文')];f.emit('changed'); }
    if(change==='换模式') f.change('inject-mode','bottom');
    const expected=f.ctx.chat[0].mes;
    await f.click('inject');
    assert.equal(f.ctx.chat[0].mes,expected);
    assert.equal(f.generation().length,0);
});
for (const change of ['停止','换回复','关自动生图','切聊天','改正文'])test('穿插生成中'+change+'会取消余下的生图请求',async t=>{
    const f=studio(t);
    f.respond(call=>{
        if(call.kind==='extract')return f.chatResponse(JSON.stringify([shot(1),shot(2),shot(4)]));
        if(change==='停止')f.debug.onStop();
        if(change==='换回复'){f.msg.swipe_id=1;f.msg.mes='新的回复';}
        if(change==='关自动生图')f.settings.autoGenerate=false;
        if(change==='切聊天'){f.ctx.chat=[message('新聊天')];f.emit('changed');}
        if(change==='改正文')f.msg.mes+='更新。';
        return f.response({data:[{b64_json:DATA.split(',')[1]}]});
    });
    f.emit();await f.settle();
    assert.equal(f.generation().length,1);
});

test('MOSS 穿插四图逐张拼接绑定画风，每张只提交自己的描述，不带段号、定位原文、旧层或模板', async t=>{
    const f=studio(t,{
        genEndpoint:'https://latent.moe', genModel:'MOSS-Image', genKey:'lat_sk_test_only',genProxy:true,
        template:'<draw>private: {Description}</draw>',
        stylesJson:JSON.stringify([{id:'s', name:'韩系',value:'Korean {Description}'}]),
        rulesJson:JSON.stringify([{id:'r',name:'moss提取',text:'每张保留关键场景'}])
    });
    const mock=f.w.fetch, prompts=[];
    f.w.fetch=async(url,options)=>{
        const address=decodeURIComponent(String(url));
        if(address.endsWith('/api/generate/status'))return f.response({workersOnline:2,queued:0});
        if(address.endsWith('/api/generate')){
            prompts.push(JSON.parse(options.body).prompt);
            return f.response({id:'m', status:'succeeded',artworkId:'art'});
        }
        if(address.includes('/api/media/'))return {ok:true,blob:async()=>new f.w.Blob([Buffer.from(DATA.split(',')[1],'base64')],{type:'image/png'})};
        return mock(url,options);
    };
    f.reply([shot(4),shot(3),shot(2),shot(1),shot(5)]);
    f.emit();await f.settle();
    assert.match(f.extraction()[0].body.messages[1].content,/每张保留关键场景/);
    assert.deepEqual(prompts,['Korean Scene 1','Korean Scene 2','Korean Scene 3','Korean Scene 4']);
    assert.equal(f.root.querySelectorAll('img.sdg-img').length,4);
    assert.equal(f.el('inline-picker').options.length,4);
    assert.ok(f.el('latent-count').textContent.endsWith(prompts[0].length+' 字符'));
});

test('切回楼层底部后，下一条回复走原单图提取与末尾注入，不使用任何穿插指令', async t=>{
    const f=studio(t,{layered:false});
    f.emit();await f.settle();
    const previous=f.msg.mes;
    f.change('inject-mode','bottom');
    f.ctx.chat.push(message(prose.join('\n\n')));
    f.reply('One frame.');
    f.emit('received',1);await f.settle();
    assert.equal(f.ctx.chat[1].mes,prose.join('\n\n')+'\n\nimage###One frame.###');
    assert.equal(f.msg.mes,previous);
    assert.equal(f.extraction().length,2);
    assert.equal(f.generation().length,3);
    const [system,user]=f.extraction()[1].body.messages;
    assert.match(system.content,/Output only the final English Description/);
    assert.doesNotMatch(user.content,/正文穿插|\[P\d+\]|paragraph/);
    assert.match(user.content,/只输出最终英文 Description/);
    assert.equal(f.el('inline-picker').options.length,0);
});

test('等待提取结果期间关闭正文穿插，旧请求不会落地或生图', async t=>{
    const f=studio(t);
    f.respond(()=>{
        f.change('inject-mode','bottom');
        return f.chatResponse(JSON.stringify([shot(1),shot(3)]));
    });
    f.emit();await f.settle();
    assert.equal(f.msg.mes,prose.join('\n\n'));
    assert.equal(f.generation().length,0);
});
test('相同画面重新选择段落会移动显示位置并复用图片',async t=>{
    const f=studio(t);
    f.emit(); await f.settle();
    f.reply([shot(2,'Scene 1'),shot(4,'Scene 3')]);
    await f.click('extract');
    await f.click('generate');
    assert.equal(f.layout(),'雨打在窗上。她推开房门。[0]他把信递给她。两人相视而笑。[1]楼下传来钟声。');
    assert.equal(f.root.querySelectorAll('img.sdg-img').length,2);
    assert.equal(f.generation().length,2);
});
test('意外输出整篇正文时，保留正文已有标记并且不发起生图',async t=>{
    const f=studio(t,{},[...prose,'image###existing###']);
    const text=f.msg.mes;
    f.reply('重写的回复 image###bad###');
    f.emit();await f.settle();
    assert.equal(f.msg.mes,text);
    assert.equal(f.generation().length,0);
});

test('两楼连续自动穿插，上一楼生图期间可提取下一楼，逐张请求不串楼',async t=>{
    const f=studio(t);
    let release;
    f.respond(call=>{
        if(call.kind==='extract') {
            const run=f.extraction().length;
            return f.chatResponse(JSON.stringify([shot(1,'Door '+run),shot(3,'Letter '+run)]));
        }
        if(!release)return new Promise(resolve=>{release=resolve});
        return f.response({data:[{b64_json:DATA.split(',')[1]}]});
    });
    f.emit();
    for(let i=0;i<40&&!release;i++) await f.pump();
    assert.equal(typeof release,'function');
    f.ctx.chat.push(message(prose.join('\n\n')));
    f.emit('received',1);
    for(let i=0;i<15;i++)await f.pump();
    assert.equal(f.extraction().length,2);
    assert.equal(f.generation().length,1);
    release(f.response({data:[{b64_json:DATA.split(',')[1]}]}));
    await f.settle();
    assert.deepEqual(f.generation().map(c=>c.body.prompt),['ink / Door 1','ink / Letter 1','ink / Door 2','ink / Letter 2']);
    for(const [i,m] of f.ctx.chat.entries()){
        assert.ok(m.mes.includes('image###Door '+(i+1)+'###'));
        assert.equal(f.debug.getImageCount(m,0),1);
        assert.equal(f.debug.getImageCount(m,1),1);
    }
});
test('保存失败时不花费生图额度，标签仍在原段落',async t=>{
    const f=studio(t);
    f.ctx.saveChat=()=>false;
    f.emit();await f.settle();
    assert.match(f.msg.mes,/雨打在窗上。\n\nimage###Scene 1###/);
    assert.equal(f.generation().length,0);
    assert.match(f.el('status').textContent,/保存失败/);
});
