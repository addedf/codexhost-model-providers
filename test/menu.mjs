// Unmodified CodexHost extension loader + Chromium. Only the app's composer DOM,
// local manager binding, settings transport and navigation are supplied by this fixture.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, existsSync} from 'node:fs';
import {dirname, resolve, join} from 'node:path';
import {chromium} from 'playwright-core';
import {unzipSync} from 'fflate';
import {rendererDigest, withStockHost} from './stock-host.mjs';

const app=process.env.CODEXHOST_APP || resolve(dirname(process.execPath),'../lib/node_modules/@codexhost/cli-darwin-arm64/app');
const stock=join(app,'renderer-extension.js');
assert.ok(existsSync(stock)&&createHash('sha256').update(readFileSync(stock)).digest('hex')===rendererDigest,
  'Supply the unmodified renderer matching CODEXHOST_APP');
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
  await page.setContent(`<!doctype html><html class="dark"><head><style>
    body{background:#171717;color:#eee;font:430 16px/1.5 system-ui;color-scheme:dark;padding:22px}
    [data-model-picker-list]{
      --text-sm:13px;--text-sm--line-height:calc(1.25 / .875);--padding-row-y:5px;--padding-row-x:8px;
      background:#2c2c2c;border-radius:14px;padding:4px 11px 4px 4px;width:254px;box-sizing:border-box;margin:auto
    }
    [data-stock]{
      box-sizing:border-box;font-size:var(--app-menu-item-font-size,var(--text-sm));
      line-height:var(--app-menu-item-line-height,var(--text-sm--line-height));
      padding:var(--app-menu-item-padding,var(--padding-row-y) var(--padding-row-x));
      min-height:var(--app-menu-item-height,0px)
    }
    [data-codex-composer-root]{text-align:center;margin-top:30px}
  </style></head><body></body></html>`);
  await page.addScriptTag({content:readFileSync(stock,'utf8')});
  await page.exposeFunction('sendTestRequest',async(method,params)=>ask(method,params));
  await page.evaluate(async ({manifest,script,values,cwd})=>{
    document.body.innerHTML='<div role="menu" data-model-picker-view="advanced"><div data-model-picker-list><div data-menu-section-label>Select model</div><div data-stock role="menuitemradio">Default model</div></div></div>'+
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
    host.bind({ready:()=>true,invokeBackend:async(_,method,p)=>{
      // Desktop validates the original object before transport can drop undefined fields.
      if(method==='routing' && Object.values(p).includes(undefined))throw Error('Invalid JSON value');
      return window.testRouting && method==='routing' ? window.sendTestRequest('backend/routing',p) : {unsupported:true};
    },getSettings:async()=>structuredClone(window.values),
      openThread:async id=>{window.nav.push(id);}, setSettings:()=>{throw Error('unexpected preference write');}});
    await host.reconcile([{id:manifest.id,manifest,hash:'fixture',slots:[],defineScript:new Function('define','"use strict";\n'+script)}]);
    window.refresh=()=>window.dispatchEvent(new CustomEvent('codexhost:model-directory-changed'));
    window.refresh();
  },{manifest,script,values,cwd});
  return page;
}

// Desktop exposes these two services via the already-loaded entry module.
// Only the services are simulated. The loader, ZIP and local RPCs are real.
async function installWorkspaceService(page, paths) {
  const src = 'https://fixture.invalid/assets/348410.0123456789.js';
  let loads = 0;
  await page.route(src, route => {
    loads++;
    return route.fulfill({contentType:'text/javascript',body:`
      const appServices = {
        projectlessThreads:{createPaths(params) {
          window.allocations.push(params);
          return {wait:async()=>{
            window.beforeAllocationReturns?.();
            return window.paths;
          }, [Symbol.dispose](){window.released++}};
        }},
        threadProjectAssignments:{
          async getThreadStartProjectId(assignment) {
            if (assignment.projectKind!=='local' || assignment.projectId!=='desktop-project') throw Error('unexpected assignment');
            return window.paths.projectId;
          },
          async setAssignment(params) {
            window.assignments.push({...params,beforeOpen:!window.nav.length});
          },
          async updateProjectlessThread(params) {
          window.assignments.push({...params,beforeOpen:!window.nav.length});
        }},
      };
      export const __webpack_require__={c:{service:{exports:{appServices}},...window.draftModules}};
    `});
  });
  await page.evaluate(({paths,src})=>{
    Object.assign(window,{paths,allocations:[],released:0,assignments:[],
      __codexhostLoadedModulesV1:{complete:true,documentUrl:location.href,urls:[src]}});
  },{paths,src});
  await page.evaluate(src=>new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.type='module'; script.src=src; script.onload=()=>resolve(); script.onerror=()=>reject(Error('fixture module'));
    document.body.append(script);
  }),src);
  return ()=>loads;
}

try {
  const entry='[data-provider-picker] [role=menuitemradio]';
  {
    const base='https://gateway.invalid/v1';
    const selected=['glm-5.4','glm-5.3-flash','deepseek-v4.1-flash','gpt-6.3-astra'];
    const gateway={id:'sample',name:'Sample',baseUrl:base,settings:{type:'customGateway'}};
    const rule={id:gateway.id,base,visible:true,selected};
    const page=await load({cwd:'/project',values:{pickerV1:JSON.stringify({version:1,rules:[rule]})},
      ask:async method=>method==='modelProvider/list'?{data:[gateway]}:{}});
    const trigger=page.locator('[data-composer-navigation-target="reasoning"]');
    await trigger.evaluate(button=>{
      document.querySelector('[role=menu]').remove();
      button.dataset.state='closed';
      button.innerHTML='<span data-model-selection-label="glm-5.4"><span class="flex"><i></i><span class="truncate">自定义</span></span></span>&nbsp;<span data-reasoning-effort="max">Max</span>';
      window.labelNode=button.querySelector('.truncate').firstChild;
    });
    const name=trigger.locator('.truncate');
    await trigger.getByText('GLM-5.4',{exact:true}).waitFor();
    const change=id=>trigger.locator('[data-model-selection-label]').evaluate((el,id)=>el.dataset.modelSelectionLabel=id,id);
    await change(selected[2]);
    await trigger.getByText('DeepSeek V4.1 Flash',{exact:true}).waitFor();
    await page.evaluate(()=>{
      const line=document.createElement('div');
      line.id='switch-note';
      line.innerHTML='<div>模型已从 <span>自定义</span> 更改为 <span>自定义</span>。</div>'+
        '<span role="img" class="inline-flex items-center" aria-label="模型变更警告"></span>';
      const root={};
      root.stateNode={current:root};
      const event=root.child={return:root,memoizedProps:{fromModel:'glm-5.4',toModel:'glm-5.3-flash'}};
      const message=event.child={return:event,memoizedProps:{message:{props:{id:'localConversation.modelChanged'}}}};
      line.lastChild.__reactFiber$fixture=message.child={return:message};
      const copy=line.cloneNode(true);
      copy.id='user-text';
      document.body.append(line,copy);
    });
    await page.locator('#switch-note').getByText('GLM-5.3 Flash',{exact:true}).waitFor();
    assert.equal(await page.locator('#switch-note').textContent(),'模型已从 GLM-5.4 更改为 GLM-5.3 Flash。');
    assert.equal(await page.locator('#user-text').textContent(),'模型已从 自定义 更改为 自定义。');
    await change('unmanaged');
    await trigger.getByText('自定义',{exact:true}).waitFor();
    await name.evaluate(el=>el.firstChild.data='GPT-6.3 Astra');
    await change(selected[3]);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await name.textContent(),'GPT-6.3 Astra');
    await name.evaluate(el=>el.firstChild.data='Custom');
    await change(selected[1]);
    await trigger.getByText('GLM-5.3 Flash',{exact:true}).waitFor();
    assert.equal(await trigger.locator('[data-reasoning-effort]').textContent(),'Max');
    await page.evaluate(()=>{
      window.values.pickerV1=JSON.stringify({version:1,rules:[]});
      window.refresh();
    });
    await trigger.getByText('Custom',{exact:true}).waitFor();
    await page.evaluate(rule=>{
      window.values.pickerV1=JSON.stringify({version:1,rules:[rule]});
      window.refresh();
    },rule);
    await trigger.getByText('GLM-5.3 Flash',{exact:true}).waitFor();
    assert(await name.evaluate(el=>el.firstChild===window.labelNode));
    await page.evaluate(()=>window.__codexhostDesktopExtensionsV1.reconcile([]));
    assert.equal(await name.textContent(),'Custom');
    assert.equal(await page.locator('#switch-note').textContent(),'模型已从 自定义 更改为 自定义。');
    await page.close();
    console.log('PASS native composer fallback, reused label, preserved effort, original model and cleanup');
  }
  {
    const model='gpt-6.2-sol', base='https://gateway.invalid/v1';
    const data=['GPT','Backup'].map(id=>({id,name:id,baseUrl:base,settings:{type:'customGateway'}}));
    const rules=data.map(({id})=>({id,base,visible:true,selected:[model]}));
    data.push({id:'openai',settings:{type:'openai'}});
    let provider='GPT';
    const page=await load({cwd:'~',values:{pickerV1:JSON.stringify({version:1,rules})},
      ask:async(method,p)=>{
        if (method==='modelProvider/list') return {data,defaultProviderId:'openai'};
        if (method==='thread/read') return {thread:{id:p.threadId,model,status:'idle',reasoningEffort:'medium',
          modelProvider:p.threadId==='official'?'openai':'chdm_local_router'}};
        if (method==='backend/routing') {
          if (p.threadId==='unresolved') return {};
          if (p.action==='select') provider=p.provider;
          return {provider,model};
        }
        throw Error(method);
      }});
    const label=page.locator('[data-model-selection-label]');
    const stock=page.locator('[data-stock]');
    const checked=page.locator('[role=menu]:not([inert]) [data-model-picker-list] [role=menuitemradio][aria-checked=true]');
    await page.evaluate(model=>{
      window.testRouting=true;
      const row=document.querySelector('[data-stock]');
      row.setAttribute('aria-checked','true');
      row.dataset.modelSelected='true';
      row.innerHTML='<div data-menu-row-content><span data-leading-icon-slot><svg width="12" height="12"></svg></span>'+
        '<span>GPT-6.2 Sol</span><svg width="12" height="12"></svg></div>';
      document.querySelector('[data-composer-navigation-target]').innerHTML=
        '<span data-model-selection-label="'+model+'"><span class="ModelPickerTriggerModelText-test">GPT-6.2 Sol</span></span> <span data-reasoning-effort>中</span>';
      window.refresh();
    },model);
    const chat=id=>page.locator('[data-above-composer-portal]').evaluate((el,id)=>{
      el.setAttribute('data-above-composer-conversation-id',id);
    },id);
    async function verify(name,account=false) {
      await label.getByText('· '+name,{exact:true}).waitFor();
      const expected=account ? stock : page.locator(entry).filter({hasText:'· '+name});
      await expected.and(checked).waitFor();
      assert.equal(await checked.count(),1);
      assert.equal(await stock.locator('[data-menu-row-content] > svg').isVisible(),account);
      assert.ok(await stock.locator('[data-leading-icon-slot] svg').isVisible());
      assert.equal(await label.textContent(),'GPT-6.2 Sol · '+name);
      assert.equal(await page.locator('[data-reasoning-effort]').textContent(),'中');
    }
    await verify('ChatGPT',true);
    await chat('relay');
    await verify('GPT');
    await page.locator(entry).last().click();
    await verify('Backup');
    await stock.evaluate(el=>{el.setAttribute('aria-checked','true');el.replaceWith(el.cloneNode(true));});
    await verify('Backup');
    await chat('official');
    await verify('ChatGPT',true);
    await chat('unresolved');
    await stock.locator('[data-menu-row-content] > svg').waitFor({state:'hidden'});
    assert.equal(await checked.count(),0);
    assert.equal(await label.textContent(),'GPT-6.2 Sol');
    await chat('relay');
    await verify('Backup');
    await page.locator('[role=menu][data-model-picker-view]:not([inert])').evaluate(el=>el.dataset.state='closed');
    await page.locator(entry).first().waitFor({state:'detached'});
    assert.equal(await stock.getAttribute('aria-checked'),'true');
    assert.equal(await label.textContent(),'GPT-6.2 Sol · Backup');
    await chat('official');
    await label.getByText('· ChatGPT',{exact:true}).waitFor();
    await chat('relay');
    await label.getByText('· Backup',{exact:true}).waitFor();
    await page.evaluate(()=>window.__codexhostDesktopExtensionsV1.reconcile([]));
    assert.equal(await label.textContent(),'GPT-6.2 Sol');
    await page.close();
    console.log('PASS one checked provider, same-slug switches, native redraw, new chat, account and cleanup');
  }
  {
    const base='https://gateway.invalid/v1';
    const providers=['first','second'].map(id=>({id,name:id,baseUrl:base,settings:{type:'customGateway'}}));
    const models=['glm-5.3-flash','gpt-6.2-sol'];
    const rules=providers.map(({id},i)=>({id,base,visible:true,selected:[models[i]]}));
    const thread={id:'active',status:'idle',modelProvider:'chdm_local_router',model:models[0],reasoningEffort:'high'};
    let route={provider:'first',model:thread.model};
    const page=await load({cwd:'/project',values:{pickerV1:JSON.stringify({version:1,rules})},
      ask:async(method,p)=>{
        if(method==='modelProvider/list')return {data:providers};
        if(method==='thread/read')return {thread};
        if(method==='backend/routing'){
          if(p.action==='select')route={provider:p.provider,model:p.model};
          return route;
        }
        if(method==='thread/settings/update'){
          Object.assign(thread,{model:p.model,reasoningEffort:p.effort});
          return {};
        }
        throw Error(method);
      }});
    await page.evaluate(()=>{
      window.testRouting=true;
      document.querySelector('[data-above-composer-portal]').setAttribute('data-above-composer-conversation-id','active');
      window.refresh();
    });
    await page.locator(entry+'[aria-checked=true]').waitFor();
    await page.locator(entry).nth(1).click();
    await page.locator('.mp-line').nth(1).locator('[aria-checked=true]').waitFor();
    await page.locator('.mp-level').nth(1).click();
    await page.getByRole('slider').press('End');
    await page.getByRole('slider').waitFor({state:'detached'});
    assert.equal(route.provider,'second');
    assert.equal(thread.model,models[1]);
    assert.notEqual(thread.reasoningEffort,'medium');
    await page.locator(entry).first().click();
    await page.locator('.mp-line').first().locator('[aria-checked=true]').waitFor();
    assert.equal(route.provider,'first');
    await page.evaluate(()=>window.refresh());
    await page.locator('.mp-line').first().locator('[aria-checked=true]').waitFor();
    assert.equal(await page.locator('[data-provider-notice]').count(),0);
    assert.deepEqual(await page.evaluate(()=>window.nav),[]);
    assert.equal(await page.locator('dialog').count(),0);
    await page.close();
  }
  {
    const base='https://gateway.invalid/v1';
    const gateway={id:'gateway',name:'GPT',baseUrl:base,settings:{type:'customGateway'}};
    const selected=['gpt-6.2-sol','gpt-6.3-astra'];
    const rule={id:gateway.id,base,visible:true,selected,available:[...selected,'gpt-6-luna']};
    const account={id:'openai',base:'',visible:true,selected:[selected[0]]};
    const calls=[];
    const page=await load({cwd:'/project',values:{pickerV1:JSON.stringify({version:1,rules:[rule]})},
      ask:async method=>{
        calls.push(method);
        if(method==='modelProvider/list')return {defaultProviderId:'openai',data:[{id:'openai'},gateway]};
        if(method==='model/list')return {data:rule.available.map(model=>({model}))};
        if(method==='thread/read')return {thread:{id:'active',modelProvider:gateway.id,model:selected[1]}};
        throw Error(method);
      }});
    const rows=page.locator(entry);
    const expected=['GPT-6.2 Sol · GPT','GPT-6.3 Astra · GPT'];
    await rows.nth(1).waitFor();
    assert.deepEqual(await rows.allTextContents(),expected);
    await page.evaluate(()=>{
      document.querySelector('[data-above-composer-portal]').setAttribute('data-above-composer-conversation-id','active');
      window.refresh();
    });
    await page.locator(entry+'[aria-checked=true]').waitFor();
    assert.deepEqual(await rows.allTextContents(),expected);
    assert.ok(!calls.includes('model/list'));
    const update=rules=>page.evaluate(rules=>{
      window.values.pickerV1=JSON.stringify({version:1,rules});
      window.refresh();
    },rules);
    await update([rule,account]);
    await rows.nth(2).waitFor();
    assert.deepEqual(await rows.allTextContents(),[...expected,'GPT-6.2 Sol · ChatGPT']);
    await update([rule,{...account,visible:false}]);
    await rows.nth(1).waitFor();
    assert.deepEqual(await rows.allTextContents(),expected);
    assert.equal(calls.filter(m=>m==='model/list').length,1);
    assert.equal(await page.locator('[data-stock]').innerText(),'Default model');
    await page.close();
    console.log('PASS gateway chat only adds checked models, explicit ChatGPT choice toggles independently');
  }
  {
    const base='https://gateway.invalid/v1';
    const provider={id:'sample',name:'GLM',baseUrl:base,settings:{type:'customGateway'}};
    const rules=[
      {id:provider.id,base,visible:true,selected:['glm-5.3-flash']},
      {id:'openai',base:'',visible:true,selected:['account-test']},
    ];
    const gate=Promise.withResolvers();
    const page=await load({cwd:'/project',values:{pickerV1:JSON.stringify({version:1,rules})},
      ask:async method=>{
        if(method==='modelProvider/list')return {data:[{id:'openai',name:'ChatGPT'},provider]};
        if(method==='model/list')return gate.promise;
        throw Error(method);
      }});
    const rows=page.locator(entry);
    await page.locator('.mp-level').click();
    const slider=page.getByRole('slider');
    await slider.focus();
    const original=await slider.elementHandle();
    assert.equal(await rows.count(),1);
    gate.resolve({data:[{model:'account-test',displayName:'Account model'}]});
    await rows.nth(1).waitFor();
    assert.match(await rows.first().innerText(),/GLM-5.3 Flash/);
    assert.match(await rows.nth(1).innerText(),/Account model/);
    assert.equal(await original.evaluate(el=>el.isConnected&&el===document.activeElement),true);
    await slider.press('Escape');
    await page.close();
    console.log('PASS gateway controls usable before the account list, focus preserved on append');
  }
  for (const failed of [false,true]) {
    const base='https://gateway.invalid/v1', model='glm-5.3-flash';
    const provider={id:'sample',name:'GLM',baseUrl:base,settings:{type:'customGateway'}};
    const rule={id:provider.id,base,visible:true,selected:[model]};
    const thread={id:'new-chat',cwd:'/project',model,modelProvider:'sample',preview:''};
    const calls=[], names=[];
    const gate=Promise.withResolvers();
    const page=await load({cwd:thread.cwd,values:{pickerV1:JSON.stringify({version:1,rules:[rule]})},
      ask:async (method,p)=>{
        calls.push(method);
        if(method==='modelProvider/list')return {data:[provider,{id:'openai',name:'ChatGPT'}]};
        if(method==='thread/start'){
          await gate.promise;
          if(failed)throw Error('start failed');
          return {thread,model,modelProvider:thread.modelProvider};
        }
        if(method==='thread/name/set'){thread.name=p.name;names.push(p.name);return {};}
        if(method==='thread/settings/update'){thread.reasoningEffort=p.effort;return {};}
        if(method==='thread/read')return {thread};
        throw Error(method);
      }});
    await page.evaluate(()=>{
      const manager=window.__codexhostHostRoutingV1.forComposer().manager;
      manager.addNotificationCallback=(methods,fn)=>{
        window.deliver=e=>{if(methods.includes(e.method))fn(e);};
        return ()=>{delete window.deliver;};
      };
      const menu=document.querySelector('[role=menu]');
      menu.addEventListener('keydown',e=>{if(e.key==='Escape')menu.remove();});
    });
    await page.locator(entry).click();
    assert.equal(await page.locator('[data-stock]').count(),0);
    const busy=page.locator('[data-mp-switching]');
    await busy.waitFor();
    assert.equal(await busy.getAttribute('data-mp-switching'),'GLM-5.3 Flash');
    assert.deepEqual(await page.evaluate(()=>window.nav),[]);
    gate.resolve();
    await busy.waitFor({state:'detached'});
    assert.equal(await page.locator('[data-composer-navigation-target]').innerText(),'Choose model');
    assert.equal(calls.includes('model/list'),false);
    if(failed) {
      assert.deepEqual(await page.evaluate(()=>window.nav),[]);
      assert.equal(await page.locator('[data-provider-notice]').count(),1);
      assert.deepEqual(names,[]);
    } else {
      assert.deepEqual(await page.evaluate(()=>window.nav),[thread.id]);
      assert.deepEqual(names,['新聊天']);
      thread.preview='测试模型';
      await page.evaluate(id=>window.deliver({method:'item/completed',params:{threadId:id,item:{type:'userMessage'}}}),thread.id);
      await page.waitForFunction(()=>!window.deliver);
      assert.deepEqual(names,['新聊天','测试模型']);
      assert.equal(await page.locator('[data-provider-notice]').count(),0);
    }
    await page.close();
    console.log('PASS immediate menu dismissal and slow start',failed?'rollback':'first-message title');
  }
  {
    const base='https://gateway.invalid/v1';
    const provider={id:'sample',name:'DS',baseUrl:base,settings:{type:'customGateway'}};
    const rule={id:provider.id,base,visible:true,selected:['deepseek-v4.1-flash']};
    const page=await load({cwd:'/project',values:{pickerV1:JSON.stringify({version:1,rules:[rule]})},
      ask:async method=>{if(method==='modelProvider/list')return {data:[provider]};}});
    const row=page.locator(entry);
    await row.waitFor();
    assert.equal(await row.textContent(),'DeepSeek V4.1 Flash · DS');
    assert.equal(await row.getAttribute('title'),'deepseek-v4.1-flash · DS');
    assert.equal(await page.locator('[data-menu-section-label] + [data-provider-picker]').count(),1);
    assert.ok(await row.locator('span').evaluateAll(parts=>parts.every(el=>
      el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().top===parts[0].getBoundingClientRect().top)));
    await page.locator('.mp-level').click();
    const slider=page.getByRole('slider');
    assert.equal(await slider.getAttribute('max'),'3');
    assert.equal(await slider.getAttribute('aria-valuetext'),'高');
    await slider.press('Escape');
    assert.equal(await slider.count(),0);
    assert.equal(await page.locator('.mp-level').getAttribute('aria-expanded'),'false');
    const metrics=el=>{
      const s=getComputedStyle(el);
      return [s.fontFamily,s.fontSize,s.fontWeight,s.lineHeight,el.getBoundingClientRect().height];
    };
    for(const custom of [false,true]){
      if(custom)await row.evaluate(el=>el.closest('[data-model-picker-list]').style.cssText=
        '--app-menu-item-font-size:14px;--app-menu-item-line-height:20px;--app-menu-item-height:34px;--app-menu-item-padding:6px 10px');
      const stock=await page.locator('[data-stock]').evaluate(metrics);
      assert.deepEqual(await row.evaluate(metrics),stock);
      assert.deepEqual(await page.locator('.mp-level').evaluate(metrics),stock);
      assert.equal(await row.evaluate(el=>getComputedStyle(el).paddingInlineStart),
        await page.locator('[data-stock]').evaluate(el=>getComputedStyle(el).paddingInlineStart));
    }
    await page.close();
    console.log('PASS menu typography, spacing, full model name and host overrides');
  }
  for (const scenario of ['interrupted','project','standalone','slider','image','mixed']) await withStockHost(async fixture=>{
    const calls=[];
    let createdId;
    const draft=scenario==='image'||scenario==='mixed';
    const standalone=scenario!=='project'&&scenario!=='mixed';
    const values={...fixture.values};
    if(scenario==='slider'){
      const saved=JSON.parse(values.pickerV1);
      saved.rules[0].efforts=[];
      values.pickerV1=JSON.stringify(saved);
    }
    const page=await load({values,cwd:standalone?'~':fixture.cwd,ask:async(method,params)=>{
      calls.push(method);
      if (draft) assert.doesNotMatch(JSON.stringify(params),/data:image|unsent caption/);
      const result=await fixture.ask(method,params);
      if (scenario==='interrupted' && method==='thread/start') {
        createdId=result.thread.id;
        await page.evaluate(()=>{document.querySelector('[data-codex-composer]').textContent='unsent draft';});
      }
      return result;
    }});
    try {
      if (draft) await page.evaluate(mixed=>{
        const button=document.querySelector('[data-composer-navigation-target]');
        const active=button.__reactFiber$fixture.alternate.return;
        const input=active.memoizedProps.input={view:{hasVisibleAttachments:true},status:{hasText:mixed}};
        const mime='image/png', canvas=document.createElement('canvas');
        canvas.width=canvas.height=2;
        const image={id:'paste',src:canvas.toDataURL(mime)};
        const editor=document.querySelector('[data-codex-composer]');
        const thumb=document.createElement('img');
        thumb.dataset.composerAttachment='';
        thumb.src=image.src;
        editor.before(thumb);
        const prompt=mixed?'unsent caption':'';
        editor.textContent=prompt;
        const token={id:Symbol(),__scopeBrand:'ComposerScope'};
        const node={token,value:{kind:'new',entrypoint:'home'}};
        active.return.memoizedProps={value:new Map([[token.id,node]])};
        const staged=window.staged=new Map();
        const drafts={Id:()=>true,Y$:Symbol(),B6(scope,{clientThreadId,conversationId,sourceComposerScope}){
          if (scope!==sourceComposerScope || clientThreadId!=='local:'+conversationId || window.nav.length)
            throw Error('wrong target');
          staged.set(conversationId,{draft:{prompt},viewState:{composerMode:'local',imageAttachments:[image]}});
        }};
        window.draftModules={
          acXn:{exports:{P:token}},XXLg:{exports:drafts},warl:{exports:{$:id=>'local:'+id}},
          Tipu:{exports:{G:(token,chain,node)=>({node,value:node.value,get:(_,id)=>staged.get(id)})}},
        };
        if (mixed) {
          input.status.hasPendingAttachmentContent=true;
          window.finishPaste=()=>input.status.hasPendingAttachmentContent=false;
        }
      },scenario==='mixed');
      const loads=await installWorkspaceService(page,{...fixture.paths,projectId:fixture.projectId});
      if(!standalone)await page.evaluate(()=>{
        const button=document.querySelector('[data-composer-navigation-target]');
        const props=button.__reactFiber$fixture.alternate.return.memoizedProps;
        const project={type:'local',projectId:'desktop-project'};
        props.chrome={banners:{props:{executorInstructionsContext:{project}}}};
        window.refresh();
      });
      const button=page.locator(entry).filter({hasText:fixture.name});
      await button.waitFor();
      if (standalone) assert.equal(await page.evaluate(()=>window.allocations.length),0);
      let effort='high';
      if(scenario==='slider'){
        await page.locator('.mp-level').click();
        const slider=page.getByRole('slider');
        effort=await slider.inputValue()==='0'?'high':'medium';
        await slider.press(effort==='high'?'End':'Home');
      } else {
        assert.ok(await page.locator('.mp-level').isDisabled(), 'pinned effort cannot be adjusted');
        await button.click();
        if (scenario==='mixed') await page.evaluate(()=>window.finishPaste());
      }
      if (scenario==='interrupted') {
        await page.locator('[data-provider-notice]').waitFor();
        assert.equal(calls.filter(m=>m==='thread/archive').length,1);
        assert.equal(calls.filter(m=>m==='thread/start').length,1);
        assert.ok(!calls.some(m=>['thread/delete','turn/start','thread/inject_items'].includes(m)));
        assert.deepEqual(await page.evaluate(()=>[window.nav,window.assignments]),[[],[]]);
        assert.equal(await page.locator('[data-codex-composer]').innerText(),'unsent draft');
        const {thread}=await fixture.ask('thread/read',{threadId:createdId,includeTurns:true});
        assert.equal(thread.name,'新聊天');
        assert.equal(thread.turns.length,0);
        assert.ok(thread.path?.includes('/archived_sessions/'));
        console.log('PASS interrupted start preserves the draft and archives only the verified empty thread');
        return;
      }
      await page.waitForFunction(()=>window.nav.length===1);
      const id=await page.evaluate(()=>window.nav[0]);
      if (draft) {
        assert.deepEqual(await page.evaluate(id=>{
          const value=window.staged.get(id);
          return [window.staged.size,value.draft.prompt,value.viewState.imageAttachments[0].src===
            document.querySelector('[data-composer-attachment]').src];
        },id),[1,scenario==='mixed'?'unsent caption':'',true]);
        assert.ok(!calls.includes('thread/inject_items'));
        assert.deepEqual((await fixture.ask('thread/read',{threadId:id,includeTurns:true})).thread.turns,[]);
      }
      const resumed=await fixture.ask('thread/resume',{threadId:id,excludeTurns:true});
      assert.equal(resumed.thread.name,'新聊天');
      assert.equal(resumed.thread.modelProvider,fixture.providerId);
      assert.equal(resumed.thread.model,fixture.model);
      assert.equal(resumed.thread.reasoningEffort,effort);
      assert.equal(resumed.thread.cwd,standalone?fixture.paths.cwd:fixture.cwd);
      assert.equal(loads(),1,'entry module was loaded twice');
      if (standalone) {
        const {workspaceRoot,outputDirectory}=fixture.paths;
        assert.equal(resumed.thread.projectId,null);
        assert.deepEqual(resumed.runtimeWorkspaceRoots,[workspaceRoot]);
        assert.deepEqual(await page.evaluate(()=>[window.allocations,window.released,window.assignments]),
          [[{hostId:'local',prompt:null}],1,[{threadId:id,projectless:true,workspaceRoot,outputDirectory,beforeOpen:true}]]);
      } else {
        assert.equal(resumed.thread.projectId,fixture.projectId);
        assert.deepEqual(await page.evaluate(()=>[window.allocations,window.assignments]),
          [[],[{threadId:id,assignment:{projectKind:'local',projectId:'desktop-project'},beforeOpen:true}]]);
      }
      assert.equal(calls.filter(m=>m==='thread/start').length,1);
      assert.ok(!calls.includes('turn/start')&&!calls.includes('config/batchWrite'));
      console.log('PASS ZIP → stock Desktop loader → '+scenario+' selection → stock Host and CLI read/resume, no model turn');
    } catch(e) {
      console.error('methods',calls,'menu',await page.locator('[data-model-picker-list]').first().innerText(),
        'notice',await page.locator('[data-provider-notice]').allTextContents(),errors);
      throw e;
    } finally {await page.close();}
  });
  const model='example-chat';
  const providers=['Studio','Personal'].map((name,i)=>({id:'provider'+i,name,baseUrl:'https://gateway.invalid/v1',settings:{type:'customGateway'}}));
  const rules=providers.map((p,i)=>({id:p.id,base:p.baseUrl,visible:true,selected:[model],
    capabilities:[{id:model,levels:i===0?['low','high','max']:['medium','high']}]}));
  const values={pickerV1:JSON.stringify({version:1,rules})};
  {
    const calls=[];
    const page=await load({values,cwd:'~',ask:async method=>{
      calls.push(method);
      assert.equal(method,'modelProvider/list');
      return {data:providers,defaultProviderId:'openai',canChangeDefault:true};
    }});
    try {
      const pick=page.locator(entry).first();
      await pick.click();
      const notice=page.locator('[data-provider-notice]');
      await notice.filter({hasText:'聊天目录'}).waitFor();
      await notice.evaluate(el=>el.remove());
      const paths={workspaceRoot:'/chats',cwd:'/previous-project',outputDirectory:'/previous-project/outputs'};
      await installWorkspaceService(page,paths);
      await pick.click();
      await notice.filter({hasText:'聊天目录'}).waitFor();
      await page.evaluate(()=>{
        window.paths={workspaceRoot:'/chats',cwd:'/chats/new-chat',outputDirectory:'/chats/new-chat/outputs'};
        window.beforeAllocationReturns=()=>{window.modes.currentLocalExecutionCwd='/new-project';};
      });
      await pick.click();
      await page.waitForFunction(()=>window.released===2);
      assert.ok(!calls.includes('thread/start'));
      assert.deepEqual(await page.evaluate(()=>[window.nav,window.assignments]),[[],[]]);
      console.log('PASS no fallback on missing desktop service, wrong directory or project change');
    } finally {await page.close();}
  }
  const calls=[];
  const source={id:'old',modelProvider:'provider0',model,reasoningEffort:'low',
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
        path:'/example/sessions/new'+starts.length,createdAt:starts.length,
        cwd:p.cwd,projectId:p.projectId,reasoningEffort:p.config.model_reasoning_effort,
        forkedFromId:null,parentThreadId:invalidTarget?source.id:null};
      chats.set(thread.id,thread);
      return {thread,model:p.model,modelProvider:p.modelProvider,runtimeWorkspaceRoots:p.runtimeWorkspaceRoots};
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
  const toggle=page.locator('.mp-level').first();
  const slider=page.getByRole('slider');
  await toggle.click();
  assert.equal(await slider.getAttribute('max'),'2');
  assert.equal(await slider.getAttribute('aria-valuetext'),'低');
  const box=await slider.boundingBox(), y=box.y+box.height/2;
  await page.mouse.move(box.x+14,y);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width-14,y,{steps:6});
  assert.equal(await toggle.textContent(),'最高');
  await page.mouse.move(box.x+box.width/2,y,{steps:4});
  assert.equal(await slider.getAttribute('aria-valuetext'),'高');
  assert.ok(!calls.includes('thread/settings/update'));
  const menuGroup=await page.locator('[data-provider-picker]').elementHandle();
  const beforeApply=calls.filter(m=>m==='model/list').length;
  await page.mouse.up();
  await slider.waitFor({state:'detached'});
  assert.equal(await menuGroup.evaluate(el=>el.isConnected),true);
  assert.equal(calls.filter(m=>m==='model/list').length,beforeApply);
  assert.equal(chats.get('old').reasoningEffort,'high');
  assert.equal(calls.filter(method=>method==='thread/settings/update').length,1);
  const original=structuredClone(source);
  const dialog=page.locator('[data-chdm-transfer]');
  await toggle.click();
  assert.equal(await slider.inputValue(),'1');
  await page.locator('.mp-level').last().click();
  assert.equal(await slider.count(),1);
  assert.equal(await slider.getAttribute('max'),'1');
  await slider.press('ArrowRight');
  await page.locator('[data-provider-notice]').filter({hasText:'连接已固定'}).waitFor();
  assert.equal(await dialog.count(),0);
  assert.equal(starts.length,0);
  assert.deepEqual(source,original);
  console.log('PASS per-model slider, drag previews, single commit, keyboard and no automatic legacy dialog');
  const summary=dialog.locator('textarea[data-chdm-summary]');
  const confirm=dialog.locator('[data-chdm-confirm]');
  async function preview() {
    await second.click({modifiers:['Alt']});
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
  await second.click({modifiers:['Alt']});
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
  assert.equal(chats.get('new2').name,'新聊天');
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
  source.projectId=null;
  source.cwd='/Chats/today/demo';
  Object.assign(source,{path:'/example/sessions/old',createdAt:1,ephemeral:false,name:'My original chat'});
  const paths={workspaceRoot:'/Chats',cwd:source.cwd,outputDirectory:source.cwd+'/outputs'};
  await installWorkspaceService(page,paths);
  await page.evaluate(paths=>{
    window.nav=[];
    window.__codexhostHostRoutingV1.forComposer().manager.getConversation=async id=>({
      id,cwd:paths.cwd,workspaceKind:'projectless',workspaceBrowserRoot:paths.workspaceRoot,
      projectlessOutputDirectory:paths.outputDirectory,
    });
  },paths);
  await preview();
  await summary.fill('');
  await confirm.click();
  await page.waitForFunction(()=>window.nav[0]==='new4');
  assert.deepEqual(starts[3].runtimeWorkspaceRoots,[paths.workspaceRoot]);
  assert.equal(starts[3].cwd,paths.cwd);
  assert.ok(!('projectId' in starts[3]));
  assert.equal(injected.length,2);
  assert.deepEqual(await page.evaluate(()=>[window.allocations,window.assignments]),[[],[
    {threadId:'new4',projectless:true,workspaceRoot:paths.workspaceRoot,outputDirectory:paths.outputDirectory,beforeOpen:true},
  ]]);
  console.log('PASS standalone transfer reuses and registers the original workspace before navigation');
  const showChat=async id=>{
    await page.evaluate(id=>{
      document.querySelector('[data-above-composer-portal]').setAttribute('data-above-composer-conversation-id',id);
      window.refresh();
    },id);
    await page.locator(entry+'[aria-checked=true]').waitFor();
  };
  await showChat('new4');
  const beforeReturn=calls.length;
  await first.click({modifiers:['Alt']});
  await dialog.getByText('My original chat').waitFor();
  assert.equal(await summary.isVisible(),false);
  await dialog.locator('[data-chdm-cancel]').click();
  assert.deepEqual(await page.evaluate(()=>window.nav),['new4']);
  await first.click({modifiers:['Alt']});
  await confirm.filter({hasText:'返回原聊天'}).click();
  await page.waitForFunction(()=>window.nav[1]==='old');
  assert.equal(source.name,'My original chat');
  assert.equal(injected.length,2);
  assert.equal(starts.length,4);
  assert(!calls.slice(beforeReturn).includes('thread/turns/list'));
  await showChat('old');
  await second.click({modifiers:['Alt']});
  await dialog.getByText('带摘要新建').click();
  await page.waitForFunction(()=>document.querySelector('[data-chdm-summary]')?.value.includes('Last answer'));
  console.log('PASS return, cancel, keep existing title and history, opt in to a fresh summary');
  await page.evaluate(()=>window.__codexhostDesktopExtensionsV1.reconcile([]));
  assert.equal(await dialog.count(),0);
  assert.equal(starts.length,4);
  assert.equal(calls.filter(m=>m==='thread/sample').length,1);
  for (const method of ['thread/fork','turn/start','config/batchWrite','thread/delete']) assert.ok(!calls.includes(method),method);
  assert.equal(await page.locator(entry).count(),0);
  assert.equal(await page.locator('[data-stock]').count(),1);
  assert.deepEqual(errors,[]);
  await page.close();
  console.log('PASS menu, drafts, effort, cancel, busy, stale preview, changed address, parent rejection, optional summary, independent chat, disable');
} finally { await browser.close(); }
