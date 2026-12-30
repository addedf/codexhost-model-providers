// Unmodified CodexHost extension loader + Chromium. Only the app's composer DOM,
// local manager binding, settings transport and navigation are supplied by this fixture.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, existsSync} from 'node:fs';
import {dirname, resolve, join} from 'node:path';
import {chromium} from 'playwright-core';
import {unzipSync} from 'fflate';
import {withStockHost} from './stock-host.mjs';

const app=process.env.CODEXHOST_APP || resolve(dirname(process.execPath),'../lib/node_modules/@codexhost/cli-darwin-arm64/app');
const stock=join(app,'renderer-extension.js');
assert.ok(existsSync(stock)&&createHash('sha256').update(readFileSync(stock)).digest('hex')===
  '9a22fe18a0f6cc14f5b0647623f7a28aa8df35f175f9b8cb2f5372f89fc5530b',
  'Supply the unmodified 0.66.0 renderer in CODEXHOST_APP');
const bundle=unzipSync(readFileSync(new URL('../dist/model-providers.zip',import.meta.url)));
const manifest=JSON.parse(new TextDecoder().decode(bundle['manifest.json']));
const script=new TextDecoder().decode(bundle[manifest.desktop.script]);
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_HEADLESS});
const errors=[];

async function load({values,cwd,ask}) {
  const page=await browser.newPage({viewport:{width:560,height:560},colorScheme:'dark'});
  page.setDefaultTimeout(5500);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>r.request().isNavigationRequest()?r.fulfill({body:'<!doctype html>',contentType:'text/html'}):r.abort());
  await page.goto('https://fixture.invalid/');
  await page.setContent('<!doctype html><html class="dark"><head><style>body{background:#171717;color:#eee;font:14px system-ui;color-scheme:dark;padding:22px} [data-model-picker-list]{background:#2c2c2c;border-radius:14px;padding:8px;width:276px;margin:auto} [data-stock]{padding:7px;} [data-codex-composer-root]{text-align:center;margin-top:30px}</style></head><body></body></html>');
  await page.addScriptTag({content:readFileSync(stock,'utf8')});
  await page.exposeFunction('sendTestRequest',async(method,params)=>ask(method,params));
  await page.evaluate(async ({manifest,script,values,cwd})=>{
    document.body.innerHTML='<div role="menu" data-model-picker-view="advanced"><div data-model-picker-list><div data-stock role="menuitemradio">Default model</div></div></div>'+
      '<div data-codex-composer-root><div data-above-composer-portal></div><div data-codex-composer contenteditable="true"></div>'+
      '<button data-composer-navigation-target="reasoning" data-state="open">Choose model</button></div>';
    const host=window.__codexhostDesktopExtensionsV1;
    window.nav=[];
    // A stale global workspace and an old React branch must both be ignored.
    window.__codexhostDraftWorkspacesV1={local:'/another-project'};
    const modes=window.modes={composerMode:'local',currentLocalExecutionHostId:'local',currentLocalExecutionCwd:cwd};
    const current={};
    const active={return:current,memoizedProps:{commands:{modes}}};
    current.child=active;
    const parent={stateNode:{current}};
    const old={return:parent,alternate:active,memoizedProps:{commands:{modes:{...modes,currentLocalExecutionCwd:'/old'}}}};
    const button=document.querySelector('[data-composer-navigation-target]');
    button.__reactFiber$fixture={return:old,alternate:active.child={return:active}};
    const closing=document.querySelector('[role=menu]').cloneNode(true);
    closing.inert=true;
    closing.setAttribute('aria-hidden','true');
    closing.querySelector('[data-stock]').removeAttribute('data-stock');
    document.body.append(closing);
    const route={hostId:'local',manager:{sendRequest:window.sendTestRequest}};
    window.__codexhostHostRoutingV1={forComposer:()=>route,forHost:()=>route,hostIdForComposer:()=>'local',knownHostIds:()=>['local']};
    window.values=values;
    host.bind({ready:()=>true,getSettings:async()=>structuredClone(window.values),
      openThread:async id=>{window.nav.push(id);}, setSettings:()=>{throw Error('unexpected preference write');}});
    await host.reconcile([{id:manifest.id,manifest,hash:'fixture',slots:[],defineScript:new Function('define','"use strict";\n'+script)}]);
    window.refresh=()=>window.dispatchEvent(new CustomEvent('codexhost:model-directory-changed'));
    window.refresh();
  },{manifest,script,values,cwd});
  return page;
}

try {
  const entry='[data-provider-picker] [role=menuitemradio]';
  await withStockHost(async fixture=>{
    const calls=[];
    const page=await load({...fixture,ask:async(method,params)=>{
      calls.push(method);
      return fixture.ask(method,params);
    }});
    try {
      const button=page.locator(entry).filter({hasText:fixture.name});
      await button.click();
      await page.waitForFunction(()=>window.nav.length===1);
      const id=await page.evaluate(()=>window.nav[0]);
      const resumed=await fixture.ask('thread/resume',{threadId:id,excludeTurns:true});
      assert.equal(resumed.thread.modelProvider,fixture.providerId);
      assert.equal(resumed.thread.model,fixture.model);
      assert.equal(resumed.thread.reasoningEffort,'high');
      assert.equal(resumed.thread.cwd,fixture.cwd);
      assert.equal(calls.filter(m=>m==='thread/start').length,1);
      assert.ok(!calls.includes('turn/start')&&!calls.includes('config/batchWrite'));
      console.log('PASS ZIP → stock Desktop loader → click model → stock Host and CLI read/resume, no model turn');
    } catch(e) {
      console.error('methods',calls,'menu',await page.locator('[data-model-picker-list]').innerText(),
        'notice',await page.locator('[data-provider-notice]').allTextContents(),errors);
      throw e;
    } finally {await page.close();}
  });
  const model='example-chat';
  const providers=['Studio','Personal'].map((name,i)=>({id:'provider'+i,name,baseUrl:'https://gateway.invalid/v1',settings:{type:'customGateway'}}));
  const rules=providers.map(p=>({id:p.id,base:p.baseUrl,visible:true,selected:[model],capabilities:[{id:model,levels:['medium','high']}]}));
  const values={pickerV1:JSON.stringify({version:1,rules})};
  const calls=[];
  const source={id:'old',modelProvider:'provider0',model,reasoningEffort:'medium',
    cwd:'/example',projectId:'example-project',updatedAt:1234};
  const chats=new Map([['old',source]]);
  const turns=[
    {id:'first',status:'completed',items:[
      {type:'userMessage',content:[{type:'text',text:'Initial task'},{type:'image',url:'private-image'}]},
    ]},
    {id:'last',status:'completed',items:[
      {type:'userMessage',content:[{type:'text',text:'Last question'}]},
      {type:'commandExecution',aggregatedOutput:'private-tool-output'},
      {type:'reasoning',text:['private-reasoning']},
      {type:'agentMessage',text:'Last answer',phase:'final_answer'},
    ]},
  ];
  const injected=[];
  const starts=[];
  let busy=false, invalidTarget=false;
  const page=await load({values,cwd:'/example',ask:async(method,p)=>{
    calls.push(method);
    if(method==='modelProvider/list')return {data:providers,defaultProviderId:'openai',canChangeDefault:true};
    if(method==='thread/read'){
      assert.equal(p.includeTurns,false);
      return {thread:{...chats.get(p.threadId),status:{type:busy?'active':'idle'}}};
    }
    if(method==='thread/turns/list'){
      assert.equal(p.threadId,source.id);
      assert.equal(p.itemsView,'summary');
      assert.equal(p.deferImages,true);
      assert.ok(p.limit>0&&['asc','desc'].includes(p.sortDirection));
      const ordered=p.sortDirection==='asc'?turns:[...turns].reverse();
      return {data:ordered.slice(0,p.limit),nextCursor:null};
    }
    if(method==='thread/sample'){
      assert.equal(p.threadId,source.id);
      assert.equal(p.expectedTurnId,turns.at(-1).id);
      assert.equal(p.disableMcp,true);
      return {responseId:'sample',sourceTurnId:p.expectedTurnId,text:'Summary from Studio'};
    }
    if(method==='thread/settings/update'){
      chats.get(p.threadId).reasoningEffort=p.effort;
      return {};
    }
    if(method==='thread/start'){
      starts.push(p);
      const thread={id:'new'+starts.length,model:p.model,modelProvider:p.modelProvider,ephemeral:false,
        cwd:p.cwd,projectId:p.projectId,reasoningEffort:p.config.model_reasoning_effort,
        forkedFromId:null,parentThreadId:invalidTarget?source.id:null};
      chats.set(thread.id,thread);
      return {thread,model:p.model,modelProvider:p.modelProvider};
    }
    if(method==='thread/name/set'){
      chats.get(p.threadId).name=p.name;
      return {};
    }
    if(method==='thread/inject_items'){
      injected.push(p);
      return {};
    }
    throw Error('Unexpected method '+method);
  }});
  const first=page.locator(entry).first();
  const second=page.locator(entry).nth(1);
  await first.waitFor();
  assert.deepEqual(await page.locator(entry).allTextContents(),['example-chat · Studio','example-chat · Personal']);
  assert.equal(await page.locator('[data-stock]').count(),1);
  const menu=page.locator('[role=menu]').first();
  await menu.evaluate(el=>el.dataset.modelPickerView='simple');
  await first.waitFor({state:'detached'});
  await menu.evaluate(el=>el.dataset.modelPickerView='advanced');
  await first.waitFor();
  await page.evaluate(()=>window.modes.currentLocalExecutionCwd='/changed');
  await first.click();
  await page.locator('[data-provider-notice]').filter({hasText:'项目已变化'}).waitFor();
  await page.evaluate(()=>{
    const el = document.createElement('div');
    el.setAttribute('data-composer-attachments','');
    el.setAttribute('data-visible-attachments','');
    document.querySelector('[data-codex-composer-root]').append(el);
  });
  await first.click();
  await page.locator('[data-provider-notice]').filter({hasText:'草稿'}).waitFor();
  await page.locator('[data-composer-attachments]').evaluate(el=>el.remove());
  assert.ok(!calls.includes('thread/start'));
  await page.locator('[data-codex-composer]').fill('draft');
  await first.click();
  await page.locator('[data-provider-notice]').filter({hasText:'草稿'}).waitFor();
  await page.locator('[data-codex-composer]').fill('');
  await page.evaluate(()=>{document.querySelector('[data-above-composer-portal]').setAttribute('data-above-composer-conversation-id','old');window.refresh();});
  await page.locator('.mp-level').first().click();
  await page.locator('.mp-levels').first().getByText('高',{exact:true}).click();
  await page.locator('[data-provider-notice]').filter({hasText:'当前聊天使用'}).waitFor();
  assert.equal(chats.get('old').reasoningEffort,'high');
  const original=structuredClone(source);
  const dialog=page.locator('[data-chdm-transfer]');
  const summary=dialog.locator('textarea[data-chdm-summary]');
  const confirm=dialog.locator('[data-chdm-confirm]');
  async function preview() {
    await second.click();
    await page.waitForFunction(()=>document.querySelector('textarea[data-chdm-summary]')?.value.includes('Last answer'));
    const text=await summary.inputValue();
    assert.match(text,/Initial task/);
    assert.match(text,/Last question/);
    assert.doesNotMatch(text,/private-/);
  }
  await preview();
  for(const label of ['Studio','Personal','gateway.invalid',model]) assert.ok((await dialog.innerText()).includes(label));
  const beforeChange=await summary.inputValue();
  providers[0].baseUrl+='/changed';
  await dialog.locator('[data-chdm-summarize]').click();
  await dialog.locator('[role=alert]').filter({hasText:'原供应商配置已变化'}).waitFor();
  assert.equal(await summary.inputValue(),beforeChange);
  providers[0].baseUrl=rules[0].base;
  await page.locator('[data-chdm-cancel]').click();
  assert.ok(!calls.includes('thread/sample'));
  assert.equal(starts.length,0);
  busy=true;
  await second.click();
  await page.locator('[data-provider-notice]').filter({hasText:'结束运行'}).waitFor();
  assert.equal(await dialog.count(),0);
  busy=false;
  await preview();
  busy=true;
  await confirm.click();
  await dialog.waitFor({state:'detached'});
  assert.equal(starts.length,0);
  busy=false;
  await preview();
  turns.at(-1).id='changed';
  await confirm.click();
  await dialog.waitFor({state:'detached'});
  assert.equal(starts.length,0);
  await preview();
  providers[1].baseUrl='https://changed.invalid/v1';
  await confirm.click();
  await dialog.waitFor({state:'detached'});
  providers[1].baseUrl=rules[1].base;
  await page.evaluate(()=>window.refresh());
  assert.equal(starts.length,0);
  assert.ok(!calls.includes('thread/sample'));
  await preview();
  invalidTarget=true;
  await confirm.click();
  await dialog.waitFor({state:'detached'});
  assert.equal(starts.length,1);
  assert.deepEqual(injected,[]);
  assert.deepEqual(await page.evaluate(()=>window.nav),[]);
  invalidTarget=false;
  await preview();
  await dialog.locator('[data-chdm-summarize]').click();
  await page.waitForFunction(()=>document.querySelector('textarea[data-chdm-summary]')?.value.includes('Summary from Studio'));
  assert.equal(starts.length,1);
  const edited='Reviewed handoff only';
  await summary.fill(edited);
  await confirm.click();
  await page.waitForFunction(()=>window.nav[0]==='new2');
  assert.equal(starts.length,2);
  const creation=starts[1];
  assert.equal(creation.cwd,source.cwd);
  assert.equal(creation.projectId,source.projectId);
  assert.equal(creation.historyMode,'paginated');
  assert.equal(creation.modelProvider,'provider1');
  assert.equal(creation.model,model);
  assert.equal(creation.allowProviderModelFallback,false);
  assert.equal(creation.ephemeral,false);
  assert.ok(!('threadId' in creation));
  assert.equal(chats.get('new2').reasoningEffort,'medium');
  assert.ok(chats.get('new2').name);
  assert.deepEqual(source,original);
  assert.equal(injected.length,1);
  const text=injected[0].items[0].content[0].text;
  assert.ok(text.endsWith(edited));
  assert.doesNotMatch(text,/Initial task|Last question|Last answer|private-|Summary from Studio/);
  assert.deepEqual(injected[0],{threadId:'new2',items:[{type:'message',role:'user',content:[{type:'input_text',text}]}]});
  await preview();
  const localSummary=await summary.inputValue();
  await confirm.click();
  await page.waitForFunction(()=>window.nav[1]==='new3');
  assert.equal(injected.length,2);
  assert.equal(injected[1].threadId,'new3');
  assert.ok(injected[1].items[0].content[0].text.endsWith(localSummary));
  await preview();
  await page.evaluate(()=>window.__codexhostDesktopExtensionsV1.reconcile([]));
  assert.equal(await dialog.count(),0);
  assert.equal(starts.length,3);
  assert.equal(calls.filter(m=>m==='thread/sample').length,1);
  for (const method of ['thread/fork','turn/start','config/batchWrite','thread/delete']) assert.ok(!calls.includes(method),method);
  assert.equal(await page.locator(entry).count(),0);
  assert.equal(await page.locator('[data-stock]').count(),1);
  assert.deepEqual(errors,[]);
  await page.close();
  console.log('PASS menu, drafts, effort, cancel, busy, stale preview, changed address, parent rejection, optional summary, independent chat, disable');
} finally { await browser.close(); }
