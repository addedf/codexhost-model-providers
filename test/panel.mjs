// node test/panel.mjs
// Synthetic Host data only. The installed desktop renderer and plugin JS run as-is.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = process.env.CODEXHOST_APP || resolve(dirname(process.execPath), '../lib/node_modules/@codexhost/cli-darwin-arm64/app');
const stock = join(app,'renderer-extension.js');
export function unpacked(dir) {
  const read = file => readFileSync(join(dir, file), 'utf8');
  const manifest = JSON.parse(read('manifest.json'));
  return { manifest, script: read(manifest.desktop.script), style: manifest.desktop.style && read(manifest.desktop.style) };
}

export async function openPlugin(page, plugin, renderer = readFileSync(stock, 'utf8')) {
  await page.route('**/*', r => r.request().isNavigationRequest()
    ? r.fulfill({body:'<!doctype html><html lang="zh-CN" class="dark" data-theme="dark" style="color-scheme:dark"><head><meta charset="utf-8"></head><body style="background:#141414;color:white"></body></html>',contentType:'text/html'})
    : r.abort());
  await page.goto('http://local.invalid/');
  await page.addScriptTag({ content: renderer });
  await page.evaluate(({ manifest, script, style }) => {
    const { id } = manifest;
    const host = window.__codexhostDesktopExtensionsV1;
    const store=window.testState={storage:{},writes:[],events:[],failSettings:false,data:[
      {id:'openai',name:'OpenAI',baseUrl:null,settings:{type:'openai'}},
      {id:'alpha',name:'Alpha',baseUrl:'https://alpha.invalid/v1',settings:{type:'customGateway',auth:{mode:'externallyConfigured'}}},
      {id:'lab',name:'+示例账户',baseUrl:'https://gateway.invalid/v1',settings:{type:'customGateway',auth:{mode:'environmentVariable'}}}
    ]};
    const local={hostId:'local',manager:{sendRequest:async(method,params)=>{
      if(method==='codexhost/extensions/list')return {extensions:[{id,enabled:true,backendState:store.offline?'inactive':'running'}]};
      if(method==='modelProvider/list')return structuredClone({canChangeDefault:true,defaultProviderId:store.defaultId||'openai',data:store.data});
      if(method==='model/list')return {data:['shared-model','model-a'].map(model=>({
        model, supportedReasoningEfforts:['low','medium','high','xhigh','max','ultra'].map(reasoningEffort=>({reasoningEffort})),
        defaultReasoningEffort:'medium',
      }))};
      if(method==='config/batchWrite'){
        if(params.edits.length){
          const [change]=params.edits,[prefix,id,field]=change.keyPath.split('.'),obj=change.value;
          store.events.push(method);
          store.writes.push(structuredClone(params.edits));
          if(prefix!=='model_providers'||params.expectedVersion!=='v'||!params.reloadUserConfig)throw Error('scope');
          if(field==='auth'||field==='name'){
            const provider=store.data.find(p=>p.id===id);
            if(!provider||id==='openai')throw Error('unknown gateway');
            if(field==='auth')provider.settings.auth={mode:'externallyConfigured'};
            const rename=params.edits.find(e=>e.keyPath.endsWith('.name'));
            if(rename)provider.name=rename.value;
          }else{
            if(!/^chdm_[a-f0-9]{16}$/.test(id)||params.edits.length!==1)throw Error('scope');
            if(!obj)store.data=store.data.filter(p=>p.id!==id);
            else store.data.push({id,name:obj.name,baseUrl:obj.base_url,settings:{type:'customGateway',auth:{mode:'externallyConfigured'}}});
          }
        }
        return {status:'ok',version:'v'};
      }
      throw Error('unhandled');
    }}};
    window.__codexhostHostRoutingV1={forComposer:()=>null,knownHostIds:()=>['local'],hostIdForComposer:()=>'local',forHost:id=>id==='local'?local:null};
    host.bind({
      ready: () => true,
      getSettings: async () => structuredClone(store.storage),
      setSettings: async (_, values) => {
        store.events.push('setSettings');
        if(store.failSettings){
          store.failSettings=false;
          throw Error('fixture settings write failed');
        }
        return store.storage=structuredClone(values);
      },
      invokeBackend: (id, method, params) => {
        store.events.push(method);
        if(store.offline)throw Error('Extension backend could not complete the call '+params.apiKey);
        return window.fixtureBackend(id, method, params);
      }
    });
    const item = { id, enabled: false, state: 'valid', activationId: 'fixture', digest: 'test', manifest };
    const entry = { id, hash: item.digest, slots: manifest.slots ?? [], style, defineScript: new Function('define', '"use strict";\n'+script) };
    let revision = 1;
    const list = async () => ({ configuration:{ revision, enabled: item.enabled ? [id] : [] }, extensions:[{ ...item }] });
    const enable = async ({id: key}) => {
      if (key !== id) throw new Error('Unexpected plugin');
      await host.reconcile([entry]);
      item.enabled = true;
      revision++;
      return { state: 'saved', configuration: (await list()).configuration };
    };
    // Stub the Host transport at the React surface boundary. Keep page navigation,
    // details, enable switch, extension activation and mount/dispose in the renderer.
    const surfaces = window.__codexhostDesktopSurfacesV1;
    const mount = surfaces.mountSettingsSurface.bind(surfaces);
    surfaces.mountSettingsSurface = (kind, root, adapter) => {
      if (kind === 'extensions') Object.assign(adapter.extensions.transport, {list, snapshot: list, enable});
      return mount(kind, root, adapter);
    };
    if (!window.__codexhostSettingsShellV1.openSettings(undefined,'desktop-extensions')) throw new Error('No settings shell');
  }, plugin);
  const id = plugin.manifest.id;
  await page.getByRole('tab', {name:/已安装|Installed/}).click();
  const card = page.locator(`[data-web-extension="host:${id}"]`);
  await card.getByRole('switch').click();
  await page.waitForFunction(id => window.__codexhostDesktopExtensionsV1.status()[id]?.state, id);
  const status = await page.evaluate(id => window.__codexhostDesktopExtensionsV1.status()[id], id);
  assert.equal(status.state, 'running', JSON.stringify(status));
  await card.click();
  await page.getByRole('button', {name:/打开插件设置|Open plugin settings/}).click();
  const root = page.locator(`[data-settings-mode=custom][data-extension-id="${id}"]`);
  await root.waitFor({state:'attached'});
  return root;
}

const { chromium }=createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const executablePath=process.env.CHROMIUM_HEADLESS || undefined;
const browser=await chromium.launch({headless:true,executablePath});
try{
  const page=await browser.newPage({viewport:{width:1280,height:980},locale:'zh-CN',colorScheme:'dark'});
  page.setDefaultTimeout(6000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const fast='model-fast', pro='model-pro', shared='shared-model', preview='model-pro-preview';
  const custom='nova-pro', unknown='studio/lumen-preview';
  const models=[fast,pro,shared,preview,custom,unknown];
  const capabilities=[
    {id:fast,levels:['low','high'],preferred:'high'},
    {id:pro,levels:['none','low','high','max'],preferred:'high',contextWindow:131072,supportsSearchTool:true},
    {id:shared,levels:['low','medium','high','xhigh','max'],preferred:'medium'},
    {id:preview,levels:['low','high'],preferred:'high'},
    {id:custom,levels:['minimal','medium'],preferred:'medium'},
  ];
  const key='synthetic-fixture-3842', replacement='fixture-replacement-5167', alphaKey='fixture-alpha-8421';
  const baseUrl='https://design.invalid/v1', alphaUrl='https://alpha.invalid/v1';
  const alpha={providerId:'alpha',baseUrl:alphaUrl};
  const calls=[], pending=new Map(), committed=new Map();
  let response={models:['model-a',shared,'model-c','model-d'],capabilities:capabilities.filter(c=>c.id===shared)};
  await page.exposeFunction('fixtureBackend',(id,method,p)=>{
    assert.equal(id,'model-providers');
    calls.push([method,p]);
    if(method==='keyStatus')return committed.has(p.providerId)?
      {mode:'local',masked:'••••••••••••'+committed.get(p.providerId).apiKey.slice(-4)}:
      {mode:p.providerId==='alpha'?'external':'none'};
    if(method==='revealKey')return {apiKey:committed.get(p.providerId).apiKey};
    if(method==='discover')return response;
    if(method==='saveKey'){
      const path='/private/tmp/.codex/model-provider-keys/'+'a'.repeat(64)+'-'+randomUUID()+'.key';
      const ticket=randomUUID();
      pending.set(ticket,{providerId:p.providerId,path,ticket,apiKey:p.apiKey});
      return {path,ticket};
    }
    if(method==='finishKey'){
      const saved=pending.get(p.ticket);
      assert.ok(saved,'unknown or already confirmed ticket');
      pending.delete(p.ticket);
      committed.set(saved.providerId,saved);
      return {saved:true};
    }
    throw Error('Unexpected call');
  });
  const expectCalls=(...expected)=>assert.deepEqual(calls.splice(0),expected);
  const expectGatewayCalls=(provider,...expected)=>{
    const actual=calls.splice(0);
    for(const [method,p] of actual)if(method==='keyStatus')assert.deepEqual(p,provider);
    assert.deepEqual(actual.filter(([method])=>method!=='keyStatus'),expected);
  };
  const shot=async name=>{
    if(!process.env.PICKER_PANEL)return;
    await page.mouse.move(8,8);
    await page.screenshot({path:join(process.env.PICKER_PANEL,name+'.png'),animations:'disabled',caret:'hide'});
  };
  try{
    const root=await openPlugin(page,unpacked(resolve(dirname(fileURLToPath(import.meta.url)),'../plugin')));
    const noHelp=async()=>assert.equal(await root.locator('main p, #help, .hint').count(),0);
    const action=n=>root.locator('[data-op="'+n+'"]');
    const row=n=>root.locator('.card').filter({hasText:n});
    const state=()=>page.evaluate(()=>window.testState);
    const rule=async id=>JSON.parse((await state()).storage.pickerV1).rules.find(r=>r.id===id);
    const model=id=>root.locator('.modelrow').filter({has:page.locator('label[title="'+id+'"]')});
    const effort=id=>model(id).locator('button.effort');
    const list=root.locator('[role=listbox]');
    const options=async id=>{
      await effort(id).click();
      await list.waitFor();
      const levels=await list.locator('[role=option]').evaluateAll(xs=>xs.map(x=>x.dataset.level));
      await page.keyboard.press('Escape');
      await list.waitFor({state:'detached'});
      return levels;
    };
    const pick=async(id,value)=>{
      await effort(id).click();
      await list.locator('[data-level="'+value+'"]').click();
      await list.waitFor({state:'detached'});
      assert.equal(await effort(id).getAttribute('data-value'),value);
    };
    const check=id=>model(id).locator('input').check();
    const input=root.locator('#key');
    const idle=()=>root.locator('main:not([aria-busy])').waitFor();
    const failSettings=async message=>{
      await page.evaluate(()=>{window.testState.failSettings=true;});
      await action('save').click();
      await idle();
      const status=root.locator('[role=status].error');
      await status.waitFor();
      assert.match(await status.innerText(),message);
      assert.equal((await state()).failSettings,false);
      await assertNoKeys();
    };
    const openGateway=async(name,provider)=>{
      await row(name).locator('.manage').click();
      await input.waitFor({state:'attached'});
      await idle();
      await noHelp();
      assert.equal(await root.locator('#name').inputValue(),name);
      assert.equal(await input.getAttribute('type'),'password');
      assert.equal(await input.inputValue(),'');
      const saved=committed.get(provider.providerId);
      const hint=saved?/留空沿用/:provider.providerId==='alpha'?/首次填写/:/无需认证/;
      assert.equal(await root.locator('#savedKey').isVisible(),!!saved);
      if(saved)assert.equal(await root.locator('#savedKey').inputValue(),'••••••••••••'+saved.apiKey.slice(-4));
      assert.match(await input.getAttribute('placeholder'),hint);
      assert.equal(await root.locator('input[type=password]').count(),1);
      assert.ok(calls.some(([method])=>method==='keyStatus'));
      expectGatewayCalls(provider);
    };
    const expectSavedKey=async(provider,apiKey,newProvider)=>{
      const {providerId}=provider;
      const {ticket,path}=committed.get(providerId);
      expectGatewayCalls(provider,['saveKey',{...provider,apiKey,newProvider}],['finishKey',{ticket}]);
      const {events,writes}=await state();
      assert.deepEqual(events.filter(m=>m!=='keyStatus').slice(-4),['saveKey','config/batchWrite','finishKey','setSettings']);
      const batch=writes.at(-1),prefix='model_providers.'+providerId;
      const auth={command:'/bin/cat',args:[path]};
      if(newProvider){
        assert.equal(batch.length,1);
        assert.equal(batch[0].keyPath,prefix);
        assert.deepEqual(batch[0].value.auth,auth);
      }else{
        const [first,...clear]=batch;
        assert.deepEqual(first,{keyPath:prefix+'.auth',mergeStrategy:'replace',value:auth});
        assert.deepEqual(clear.map(e=>e.keyPath).sort(),[prefix+'.env_key',prefix+'.experimental_bearer_token']);
        for(const edit of clear)assert.equal(edit.value,null);
      }
      return path;
    };
    const assertNoKeys=async()=>{
      const trace=JSON.stringify(await state())+await root.locator('main').innerHTML();
      for(const value of [key,replacement,alphaKey])assert.ok(!trace.includes(value),'key reflected into configuration or text');
      assert.doesNotMatch(trace,/临时密钥|钥匙串/);
    };
    const theme=async scheme=>{
      await page.emulateMedia({colorScheme:scheme});
      await page.evaluate(value=>{
        const html=document.documentElement;
        html.className=html.dataset.theme=html.style.colorScheme=value;
        document.body.style.background=value==='dark'?'#141414':'#f6f6f6';
        document.body.style.color=value==='dark'?'white':'black';
      },scheme);
      await root.locator(scheme==='dark'?'main.dark':'main:not(.dark)').waitFor();
      assert.equal(await root.locator('main').evaluate(node=>getComputedStyle(node).colorScheme),scheme);
    };
    const find=root.locator('#find'), search=root.locator('#findModel');
    await action('add').waitFor();
    await noHelp();
    const accountSwitch=row('ChatGPT').getByRole('switch');
    assert.equal(await accountSwitch.isDisabled(),false);
    await row('ChatGPT').getByText('仅原生').waitFor();
    await find.fill('GATEWAY.invalid');
    assert.equal(await root.locator('.card').count(),1);
    await row('示例账户').waitFor();
    await find.fill('');
    assert.equal(await accountSwitch.getAttribute('aria-checked'),'false');
    for(const provider of ['Alpha','示例账户']){
      assert.equal(await row(provider).getByRole('switch').getAttribute('aria-checked'),'false');
      await row(provider).getByText('已隐藏').waitFor();
    }
    assert.deepEqual((await state()).storage,{});
    assert.deepEqual((await state()).writes,[]);
    expectCalls();
    // A pre-existing default or a leading plus cannot opt a provider in. A
    // cached catalog and stale selector identifiers do not count as selections.
    await page.evaluate(()=>{
      const store=window.testState;
      store.defaultId='lab';
      store.storage.pickerV1=JSON.stringify({version:1,rules:[
        {id:'lab',base:'https://gateway.invalid/v1',visible:true,
          available:['cached-model'],selected:['chdm-lab/invalid-selector']},
        {id:'alpha',base:'https://alpha.invalid/v1',visible:true,available:[],selected:[]}
      ]});
    });
    await action('refresh').click();
    await row('示例账户').getByText('默认').waitFor();
    await row('示例账户').getByText('已隐藏').waitFor();
    assert.equal(await row('Alpha').getByRole('switch').getAttribute('aria-checked'),'false');
    await row('示例账户').getByRole('switch').click();
    await model('cached-model').waitFor();
    assert.equal(await model('cached-model').locator('input').isChecked(),false);
    assert.equal(await action('save').isDisabled(),true);
    assert.equal(await root.locator('#visible').isChecked(),true);
    await action('back').last().click();
    expectGatewayCalls({providerId:'lab',baseUrl:'https://gateway.invalid/v1'});
    assert.equal((await state()).events.includes('setSettings'),false);
    await page.evaluate(()=>{window.testState.defaultId='openai';window.testState.storage={};});
    await action('refresh').click();
    await row('ChatGPT').getByText('默认').waitFor();
    await openGateway('Alpha',alpha);
    assert.equal(await root.locator('.model').count(),0);
    assert.equal(await root.locator('#visible').isChecked(),false);
    await root.locator('#visible').check();
    assert.equal(await action('save').isDisabled(),true);
    await input.fill(alphaKey);
    assert.equal(await action('save').innerText(),'保存密钥和选择');
    await page.evaluate(()=>{window.testState.offline=true;});
    await action('discover').click();
    await idle();
    const issue=root.locator('[role=status].error');
    assert.match(await issue.innerText(),/插件后台未启动.*停用再启用/);
    assert.ok(!(await issue.innerText()).includes(alphaKey));
    assert.equal(await input.inputValue(),alphaKey);
    expectCalls();
    await page.evaluate(()=>{window.testState.offline=false;});
    const ok=response;
    response={ok:false,error:'网关限制了模型列表请求（HTTP 429）。请稍后再试，或手动添加已知的模型 ID。'};
    await action('discover').click();
    await idle();
    assert.equal(await issue.innerText(),response.error);
    assert.equal(await input.inputValue(),alphaKey);
    assert.equal(await root.locator('.model').count(),0);
    expectGatewayCalls(alpha,['discover',{baseUrl:alphaUrl,apiKey:alphaKey}]);
    response=ok;
    console.log('PASS separate inactive backend and HTTP 429 messages, no retry, retained input and model selection');
    await action('discover').click();
    await idle();
    expectGatewayCalls(alpha,['discover',{baseUrl:alphaUrl,apiKey:alphaKey}]);
    assert.equal(await input.inputValue(),alphaKey);
    assert.deepEqual((await state()).writes,[]);
    await assertNoKeys();
    assert.equal(await root.locator('.model').count(),4);
    assert.equal(await root.locator('.model input:checked').count(),0);
    assert.equal(await action('save').isDisabled(),true);
    assert.deepEqual(await options(shared),['auto','low','medium','high','xhigh','max']);
    await root.locator('#checkAll').check();
    await effort(shared).press('ArrowDown');
    await list.waitFor();
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await list.waitFor({state:'detached'});
    assert.equal(await effort(shared).getAttribute('data-value'),'low');
    await pick(shared,'max');
    await root.locator('.model').last().click();
    await action('save').click();
    await action('add').waitFor();
    await expectSavedKey(alpha,alphaKey,false);
    assert.equal((await rule('alpha')).selected.length,3);
    assert.deepEqual((await rule('alpha')).efforts,[{id:shared,level:'max'}]);
    // Only an explicit user click requests the saved value. Never feed it back as a replacement.
    await openGateway('Alpha',alpha);
    await shot('alpha');
    await effort(shared).click();
    await list.waitFor();
    await shot('alpha-menu');
    await page.keyboard.press('Escape');
    const savedKey=root.locator('#savedKey');
    await action('reveal').click();
    await idle();
    assert.equal(await savedKey.inputValue(),alphaKey);
    assert.equal(await input.inputValue(),'');
    await assertNoKeys();
    expectCalls(['revealKey',alpha]);
    await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    assert.match(await savedKey.inputValue(),/^•+8421$/);
    await action('replace').click();
    await input.fill(replacement);
    await action('replace').click();
    assert.equal(await input.inputValue(),'');
    assert.match(await savedKey.inputValue(),/^•+8421$/);
    await action('discover').click();
    await idle();
    expectGatewayCalls(alpha,['discover',{...alpha,useSaved:true}]);
    assert.equal(await input.inputValue(),'');
    await assertNoKeys();
    await pick(shared,'high');
    await failSettings(/^模型选择保存失败/);
    assert.equal(await input.inputValue(),'');
    assert.equal(await effort(shared).getAttribute('data-value'),'high');
    assert.deepEqual((await rule('alpha')).efforts,[{id:shared,level:'max'}]);
    await pick(shared,'max');
    await action('save').click();
    await action('add').waitFor();
    expectGatewayCalls(alpha);
    assert.equal((await state()).writes.length,1);
    await accountSwitch.click();
    await model(shared).getByText('原生目录').waitFor();
    assert.equal(await root.locator('#count').textContent(),'0 / 2');
    assert.equal(await root.locator('#visible').isChecked(),true);
    assert.equal(await action('save').isDisabled(),true);
    await model('model-a').getByRole('checkbox').check();
    await action('save').click();
    await row('ChatGPT').getByText('1 个模型').waitFor();
    assert.deepEqual((await rule('openai')).selected,['model-a']);
    await row('ChatGPT').locator('.manage').click();
    await model('model-a').getByRole('checkbox').uncheck();
    await action('save').click();
    await row('ChatGPT').getByText('仅原生').waitFor();
    assert.equal(await rule('openai'),undefined);
    await row('ChatGPT').locator('.manage').click();
    await model(shared).getByText('原生目录').waitFor();
    await noHelp();
    assert.equal(await input.count(),0);
    assert.equal(await root.locator('#name').count(),0);
    assert.equal(await effort(shared).getAttribute('data-value'),'auto');
    assert.ok((await options(shared)).includes('ultra'));
    await pick(shared,'ultra');
    await action('save').click();
    await action('add').waitFor();
    assert.deepEqual((await rule('openai')).efforts,[{id:shared,level:'ultra'}]);
    assert.deepEqual((await rule('openai')).selected,[shared]);
    const savedAccount=await rule('openai');
    await accountSwitch.click();
    await row('ChatGPT').getByText('仅原生').waitFor();
    assert.deepEqual(await rule('openai'),{...savedAccount,visible:false});
    await accountSwitch.click();
    await row('ChatGPT').getByText('1 个模型').waitFor();
    assert.deepEqual(await rule('openai'),savedAccount);
    assert.ok((await rule('openai')).capabilities.find(c=>c.id===shared).levels.includes('ultra'));
    assert.equal((await state()).writes.length,1);
    expectCalls();
    response={models:[...models,fast,custom],capabilities};
    await action('add').click();
    await root.locator('#name').fill('设计示例');
    await root.locator('#base').fill(baseUrl);
    await input.fill(key);
    await action('discover').click();
    await model(fast).waitFor();
    assert.equal(await root.locator('.model').count(),models.length);
    await root.locator('#base').fill('https://changed.invalid/v1');
    assert.equal(await input.inputValue(),'');
    assert.equal(await root.locator('.model').count(),0);
    await root.locator('#base').fill(baseUrl);
    await input.fill(key);
    await input.press('Enter');
    await model(fast).waitFor();
    expectCalls(['discover',{baseUrl,apiKey:key}],['discover',{baseUrl,apiKey:key}]);
    assert.equal(await input.inputValue(),key);
    assert.deepEqual(await options(fast),['auto','low','high']);
    assert.deepEqual(await options(pro),['auto','none','low','high','max']);
    assert.deepEqual(await options(preview),['auto','low','high']);
    assert.deepEqual(await options(custom),['auto','minimal','medium']);
    await model(custom).getByText('网关返回').waitFor();
    await model(preview).getByText('网关返回').waitFor();
    await model(unknown).getByText('未声明').waitFor();
    assert.equal(await effort(unknown).count(),0);
    const all=root.locator('#checkAll');
    await all.check();
    await all.uncheck();
    assert.equal(await action('save').isDisabled(),true);
    await search.fill('PRO');
    assert.equal(await root.locator('.model').count(),3);
    await all.check();
    await search.fill('');
    assert.equal(await all.evaluate(e=>e.indeterminate),true);
    await check(shared);
    await pick(fast,'high');
    assert.equal(await model(fast).locator('input').isChecked(),true);
    await pick(pro,'none');
    await pick(shared,'xhigh');
    await pick(custom,'minimal');
    await action('chosen').click();
    assert.equal(await root.locator('.model').count(),5);
    assert.equal(await model(unknown).count(),0);
    await action('every').click();
    assert.equal(await root.locator('.model').count(),models.length);
    await assertNoKeys();
    await shot('new');
    await action('custom').click();
    await root.locator('#model').fill(fast);
    await root.locator('#model').press('Enter');
    assert.equal(await root.locator('.model').count(),models.length);
    assert.equal(await effort(fast).getAttribute('data-value'),'high');
    await action('save').click();
    await row('设计示例').waitFor();
    const result=await state();
    assert.equal(result.writes.length,2);
    await assertNoKeys();
    const providerId=result.data.find(p=>p.name==='设计示例').id;
    const design={providerId,baseUrl};
    const firstPath=await expectSavedKey(design,key,true);
    const saved=await rule(providerId);
    assert.deepEqual(saved.selected,models.slice(0,5));
    assert.deepEqual(saved.available,models);
    const pins={[fast]:'high',[pro]:'none',[shared]:'xhigh',[custom]:'minimal'};
    const assertSaved=async()=>{
      const current=await rule(providerId);
      assert.deepEqual(Object.fromEntries(current.efforts.map(x=>[x.id,x.level])),pins);
      for(const c of capabilities)assert.deepEqual(current.capabilities.find(x=>x.id===c.id),c);
      assert.deepEqual((await rule('alpha')).efforts,[{id:shared,level:'max'}]);
      assert.deepEqual((await rule('openai')).efforts,[{id:shared,level:'ultra'}]);
    };
    await assertSaved();
    await action('refresh').click();
    await row('设计示例').waitFor();
    await shot('providers');
    await find.fill('model-fast');
    assert.equal(await root.locator('.card').count(),1);
    await row('设计示例').waitFor();
    await find.fill('');
    await row('设计示例').getByRole('switch').click();
    await row('设计示例').getByText('已隐藏').waitFor();
    await assertSaved();
    await row('设计示例').getByRole('switch').click();
    await row('设计示例').getByText('5 个模型').waitFor();
    await action('refresh').click();
    await openGateway('设计示例',design);
    for(const [id,value] of Object.entries(pins))assert.equal(await effort(id).getAttribute('data-value'),value);
    assert.equal(await effort(preview).getAttribute('data-value'),'auto');
    await shot('select');
    await effort(shared).click();
    await list.waitFor();
    await shot('menu');
    await page.keyboard.press('Escape');
    await theme('light');
    await shot('select-light');
    await effort(shared).click();
    await list.waitFor();
    await shot('menu-light');
    await page.keyboard.press('Escape');
    await theme('dark');
    await action('replace').click();
    await input.fill(replacement);
    await action('discover').click();
    await idle();
    assert.equal(await input.inputValue(),replacement);
    await assertNoKeys();
    expectGatewayCalls(design,['discover',{baseUrl,apiKey:replacement}]);
    assert.equal((await state()).writes.length,2);
    for(const [id,value] of Object.entries(pins))assert.equal(await effort(id).getAttribute('data-value'),value);
    await pick(fast,'auto');
    // Credential rotation succeeded but selection storage failed. Retrying must
    // persist the draft without saving a second key or reverting the new one.
    await failSettings(/^密钥已保存，但模型选择保存失败.*无需重新填写密钥/);
    assert.equal(await input.inputValue(),'');
    assert.equal(await action('save').innerText(),'保存选择');
    assert.match(await savedKey.inputValue(),/^•+5167$/);
    assert.equal(await effort(fast).getAttribute('data-value'),'auto');
    assert.notEqual(await expectSavedKey(design,replacement,false),firstPath);
    await assertSaved();
    await action('save').click();
    await row('设计示例').waitFor();
    expectGatewayCalls(design);
    assert.equal((await state()).writes.length,3);
    assert.equal((await rule(providerId)).efforts.some(x=>x.id===fast),false);
    await openGateway('设计示例',design);
    assert.equal(await effort(fast).getAttribute('data-value'),'auto');
    // A changed catalog invalidates a stale pin while preserving absent selected IDs.
    response={models:models.filter(id=>id!==pro),capabilities:[capabilities[0],{id:custom,levels:['medium']}]};
    await action('discover').click();
    await idle();
    expectGatewayCalls(design,['discover',{...design,useSaved:true}]);
    assert.equal(await input.inputValue(),'');
    assert.equal(await effort(custom).getAttribute('data-value'),'auto');
    assert.deepEqual(await options(custom),['auto','medium']);
    assert.equal(await model(pro).locator('input').isChecked(),true);
    assert.equal(await effort(pro).getAttribute('data-value'),'none');
    await assertNoKeys();
    page.once('dialog',async d=>d.dismiss());
    await action('remove').click();
    assert.equal((await state()).writes.length,3);
    page.once('dialog',async d=>d.accept());
    await action('remove').click();
    await action('add').waitFor();
    assert.deepEqual((await state()).writes[3],[{keyPath:'model_providers.'+providerId,mergeStrategy:'replace',value:null}]);
    await page.locator('button[data-page-id="desktop-extensions"]').click();
    await page.locator('button[data-page-id="plugin-model-providers"]').click();
    await row('Alpha').getByText('3 个模型').waitFor();
    await action('add').click();
    await root.locator('#name').fill('手动示例');
    await root.locator('#base').fill('https://test.invalid/v1');
    await root.locator('#auth').selectOption('env');
    await noHelp();
    assert.equal(await action('discover').isDisabled(),true);
    await root.locator('#env').fill('LAB_API_KEY');
    await action('custom').click();
    await root.locator('#model').fill('vendor/manually-added');
    await root.locator('#model').press('Enter');
    await action('save').click();
    await row('手动示例').waitFor();
    assert.equal((await state()).writes.at(-1)[0].value.env_key,'LAB_API_KEY');
    expectCalls();
    await assertNoKeys();
    // Name is optional. Manual models without capabilities keep automatic effort.
    await page.setViewportSize({width:950,height:690});
    await action('add').click();
    await root.locator('#base').fill('https://small.invalid/v1');
    await root.locator('#auth').selectOption('none');
    await noHelp();
    await action('custom').click();
    await root.locator('#model').fill('model-mini');
    await root.locator('#model').press('Enter');
    assert.equal(await effort('model-mini').count(),0);
    response={models:['model-mini',shared],capabilities};
    await action('discover').click();
    await idle();
    expectCalls(['discover',{baseUrl:'https://small.invalid/v1',apiKey:''}]);
    await effort(shared).click();
    const box=await list.boundingBox();
    assert.ok(box.x>=0&&box.y>=0&&box.x+box.width<=950&&box.y+box.height<=690);
    await page.keyboard.press('Escape');
    await pick(shared,'high');
    assert.ok(await root.locator('main').evaluate(m=>m.scrollWidth<=m.clientWidth+1));
    await action('save').click();
    await row('small.invalid').waitFor();
    assert.equal((await state()).writes.at(-1)[0].value.name,'small.invalid');
    expectCalls();
    // No authentication was configured. A lookup followed by Cancel must
    // leave this gateway untouched and discard the in-progress password.
    const before=await state();
    const small=before.data.find(p=>p.name==='small.invalid');
    const anonymous={providerId:small.id,baseUrl:small.baseUrl};
    await openGateway(small.name,anonymous);
    await input.fill(key);
    await input.press('Enter');
    await idle();
    expectGatewayCalls(anonymous,['discover',{baseUrl:small.baseUrl,apiKey:key}]);
    assert.equal(await input.inputValue(),key);
    await action('back').last().click();
    await openGateway(small.name,anonymous);
    assert.deepEqual((await state()).writes,before.writes);
    assert.deepEqual((await state()).storage,before.storage);
    await action('back').last().click();
    await openGateway('Alpha',alpha);
    const name=root.locator('#name'), prior=await rule('alpha');
    await action('rename').click();
    assert.ok(await name.evaluate(n=>n.matches(':focus')&&n.selectionEnd===n.value.length));
    await name.fill('示例 账户');
    await action('save').click();
    await idle();
    assert.match(await issue.innerText(),/已存在/);
    await name.press('Escape');
    assert.equal(await name.inputValue(),'Alpha');
    assert.deepEqual((await state()).writes,before.writes);
    await name.fill('Beta');
    assert.equal(await action('save').innerText(),'保存更改');
    await failSettings(/^名称已保存/);
    assert.deepEqual((await state()).writes.at(-1),[{keyPath:'model_providers.alpha.name',mergeStrategy:'replace',value:'Beta'}]);
    await action('save').click();
    await row('Beta').waitFor();
    assert.equal((await state()).writes.length,before.writes.length+1);
    expectCalls();
    await openGateway('Beta',alpha);
    assert.deepEqual(await rule('alpha'),prior);
    await name.fill('Alpha');
    await action('replace').click();
    await input.fill(replacement);
    await action('save').click();
    await row('Alpha').waitFor();
    const savedAlpha=committed.get('alpha');
    expectGatewayCalls(alpha,['saveKey',{...alpha,apiKey:replacement,newProvider:false}],['finishKey',{ticket:savedAlpha.ticket}]);
    const changes=(await state()).writes.at(-1);
    assert.deepEqual(changes.map(c=>c.keyPath),['auth','env_key','experimental_bearer_token','name'].map(k=>'model_providers.alpha.'+k));
    assert.equal(changes[3].value,'Alpha');
    assert.deepEqual(await rule('alpha'),prior);
    await openGateway('Alpha',alpha);
    await page.clock.install();
    await action('reveal').click();
    await idle();
    assert.equal(await savedKey.inputValue(),replacement);
    await page.clock.fastForward(60000);
    assert.equal(await savedKey.inputValue(),replacement);
    assert.equal(await action('reveal').getAttribute('aria-pressed'),'true');
    await action('reveal').click();
    await idle();
    assert.match(await savedKey.inputValue(),/^•+5167$/);
    assert.equal(await action('reveal').getAttribute('aria-pressed'),'false');
    expectCalls(['revealKey',alpha]);
    console.log('PASS rename, collision, cancel, name-only retry, combined key rotation, keyboard menu, viewport bounds, no helper text and manual concealment without a timeout');
    await assertNoKeys();
    assert.equal(pending.size,0);
    assert.deepEqual(errors,[]);
    console.log('PASS native plugin center, Alpha key save and reuse, key rotation, failed settings and retry, discovery, duplicate IDs, filters, selection, independent efforts, toggle, refresh, credential isolation, cancel, remove, reopen and manual env reference');
  }catch(e){
    await shot('error');console.log(errors.slice(0,3),await page.locator('main [role=status]').allTextContents());throw e;
  }
}finally{await browser.close();}
