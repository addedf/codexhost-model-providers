import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRelay} from '../src/relay.mjs';
import {inPlace,routerId} from '../src/inplace.mjs';

test('same thread switches credentials, keeps inputs and streams, rejects unrelated requests and changed bindings',async t=>{
  const root=await mkdtemp(join(tmpdir(),'routing-'));
  const calls=[];
  let base='https://example.invalid/v1';
  const options={root,resolveGateway:async provider=>({base,key:'test-'+provider}),
    fetch:async (url,init)=>{
      calls.push([url,init.headers.authorization,JSON.parse(init.body.toString())]);
      assert.equal(init.redirect,'error');
      return new Response('data: hello\n\n',{headers:{'content-type':'text/event-stream'}});
    }};
  let relay=createRelay(options);
  t.after(async()=>{relay.close();await rm(root,{force:true,recursive:true});});
  const selection={threadId:'one',provider:'alpha',model:'same',base};
  const address=await relay.dispatch({action:'prepare',...selection});
  const auth='Bearer '+(await readFile(address.path,'utf8')).trim();
  const input={model:'same',input:[{role:'user',content:'earlier message'}]};
  const post=(body=input,id='one',authorization=auth)=>fetch(address.base+'/responses',{
    method:'POST',headers:{'thread-id':id,authorization,'content-type':'application/json'},body:JSON.stringify(body)});
  await relay.dispatch({action:'select',...selection});
  assert.equal((await post(input,'one','bad')).status,403);
  assert.equal((await post(input,'two')).status,400);
  assert.equal((await post({...input,model:'wrong'})).status,400);
  assert.equal((await post({...input,previous_response_id:'previous'})).status,400);
  assert.equal(await (await post()).text(),'data: hello\n\n');
  await relay.dispatch({action:'select',...selection,provider:'beta'});
  relay.close();
  relay=createRelay(options);
  await relay.restore();
  assert.equal(await (await post()).text(),'data: hello\n\n');
  assert.deepEqual(calls,['alpha','beta'].map(name=>[base+'/responses','Bearer test-'+name,input]));
  base='https://elsewhere.invalid';
  assert.equal((await post()).status,400);
  assert.equal(calls.length,2);
});

test('opening an existing chat and recovering an uncertain route write send only JSON read parameters',async()=>{
  const thread={id:'active',modelProvider:routerId,model:'same',status:'idle'};
  const target={provider:'second',base:'https://gateway.invalid/v1',model:'same'};
  const calls=[];
  let provider='first';
  const r=inPlace({backend:{invoke:async(method,params)=>{
    assert.equal(method,'routing');
    assert.deepEqual(params,JSON.parse(JSON.stringify(params)));
    calls.push(params);
    if(params.action==='select'){
      provider=params.provider;
      throw Error('reply lost');
    }
    return {provider,model:thread.model};
  }}});
  assert.equal((await r.view(thread)).modelProvider,'first');
  const result=await r.switchModel({thread,target,current:()=>true,ask:async()=>({thread})});
  assert.equal(result.modelProvider,'second');
  const read={action:'read',threadId:thread.id};
  assert.deepEqual(calls,[read,{action:'select',threadId:thread.id,...target},read]);
});

test('in-place changes use the same thread, including two providers with identical model names',async()=>{
  let route;
  const r=inPlace({backend:{invoke:async (_,params)=>{
    if(params.action==='select')route={provider:params.provider,model:params.model};
    return route;
  }}});
  const thread={id:'a',modelProvider:routerId,model:'m',reasoningEffort:'high',status:'idle'};
  const calls=[];
  async function ask(method,p) {
    calls.push(method);
    assert.equal(p.threadId,'a');
    if(method==='thread/settings/update')Object.assign(thread,{model:p.model,reasoningEffort:p.effort});
    else assert.equal(method,'thread/read');
    return {thread:{...thread}};
  }
  for (const [provider,model] of [['A','m'],['B','m'],['C','next']]) {
    const target={provider,model,effort:'high'};
    const result=await r.switchModel({ask,thread:{...thread},target,current:()=>true});
    assert.equal(result.id,'a');
    assert.equal((await r.view(thread)).modelProvider,provider);
  }
  assert.equal(calls.filter(x=>x==='thread/settings/update').length,1);
  thread.status='active';
  await assert.rejects(r.switchModel({ask,thread,target:{provider:'A',model:'x'},current:()=>true}));
  assert.equal(route.provider,'C');
});

test('catalog honors declared caps and uses the smaller window for a shared slug',async()=>{
  const {modelMetadata}=await import('../src/model-metadata.mjs');
  const base='https://test.invalid/v1';
  const data=['first','second'].map(id=>({id,baseUrl:base,name:id,settings:{type:'customGateway'}}));
  const id='glm-5.3-flash';
  const rules=data.map((p,i)=>({id:p.id,base,visible:true,selected:[id,'unknown','gpt-6.2-sol'],
    capabilities:i?[{id,contextWindow:65536,supportsSearchTool:false}]:[]}));
  for(const order of [data,[...data].reverse()]){
    const {models}=modelMetadata(order,rules);
    assert.equal(models.length,2);
    assert.equal(models[0].context_window,65536);
    assert.equal(models[0].supports_search_tool,false);
    assert.equal(models[0].default_reasoning_level,'max');
    assert.equal(models[1].context_window,undefined);
  }
});
