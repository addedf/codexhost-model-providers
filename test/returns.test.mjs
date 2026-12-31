import test from 'node:test';
import assert from 'node:assert/strict';
import {returnRoutes} from '../src/returns.mjs';

function fixture() {
  const routes=returnRoutes();
  const endpoint=id=>'https://'+id+'.invalid';
  const thread=(id,modelProvider=id)=>({id,modelProvider,model:'first',reasoningEffort:'high',
    ephemeral:false,status:{type:'idle'},path:'/example/sessions/'+id,cwd:'/example',projectId:'project',
    createdAt:1,updatedAt:2,name:'Original '+id});
  const a=thread('a'), b=thread('b'), c=thread('c'), d=thread('d','a');
  const source=t=>({id:t.modelProvider,base:endpoint(t.modelProvider)});
  const target=t=>({provider:t.modelProvider,base:endpoint(t.modelProvider),model:'first',effort:'high'});
  const link=(from,to)=>routes.link(from,to,source(from),target(to));
  const calls=[];
  const ask=async(method,p)=>{
    calls.push(method);
    const t=[a,b,c,d].find(t=>t.id===p.threadId);
    if (method==='thread/read') return {thread:structuredClone(t)};
    assert.equal(method,'thread/settings/update');
    t.model=p.model;
    t.reasoningEffort=p.effort;
    return {};
  };
  const preview=(from=b,to=a,opts={})=>routes.preview({threadId:from.id,source:source(from),target:target(to),
    ask,current:()=>true,checkTarget:async()=>true,...opts});
  link(a,b);
  return {routes,preview,link,a,b,c,d,calls,target};
}

test('returns to the exact provider chat across three hops with no start, turns, title or summary RPC', async()=>{
  const {a,b,c,d,link,preview,calls}=fixture();
  link(b,c);
  assert.equal(await preview(d,b),undefined);
  const back=await preview(c,a);
  assert.equal(back.title,a.name);
  assert.equal(await back.select(),a.id);
  assert.equal(await (await preview(a,c)).select(),c.id);
  assert.deepEqual([...new Set(calls)],['thread/read']);
});

test('switching model on return updates only that chat, then verifies it',async()=>{
  const {a,b,preview,calls,target}=fixture();
  const back=await preview(b,a,{target:{...target(a),model:'second',effort:'low'}});
  assert.equal(await back.select(),a.id);
  assert.equal(a.model,'second');
  assert.equal(a.reasoningEffort,'low');
  assert.equal(b.model,'first');
  assert.deepEqual(calls.filter(x=>x!=='thread/read'),['thread/settings/update']);
});

test('missing, busy, archived, moved or unrelated destinations are not reused',async()=>{
  for (const change of [{id:'other'},{status:'active'},{status:'notLoaded'},{archived:true},
      {path:'/example/archived_sessions/a'},{cwd:'/other'},{projectId:null},{modelProvider:'other'},
      {parentThreadId:'parent'},{createdAt:9}]) {
    const {a,preview,calls}=fixture();
    const back=await preview();
    Object.assign(a,change);
    await assert.rejects(back.select());
    assert.equal(await preview(),undefined);
    assert(calls.every(method=>method==='thread/read'));
  }
});

test('changed settings, title, source or workspace abort a pending return',async()=>{
  const {a,b,preview,routes,target}=fixture();
  assert.equal(await preview(b,a,{workspace:{workspaceRoot:'/elsewhere'}}),undefined);
  assert.equal(await preview(b,a,{target:{...target(a),base:'https://other.invalid'}}),undefined);
  await assert.rejects((await preview(b,a,{checkTarget:async()=>false})).select());
  const back=await preview();
  a.name='Renamed';
  await assert.rejects(back.select());
  const next=await preview();
  b.status='active';
  await assert.rejects(next.select());
  b.status='idle';
  const pending=await preview();
  routes.clear();
  await assert.rejects(pending.select());
  assert.equal(await preview(),undefined);
});

test('explicit new conversation separates a previous pair',async()=>{
  const {a,b,d,link,preview}=fixture();
  link(b,d);
  assert.equal(await preview(a,b),undefined);
  assert.equal(await (await preview(b,d)).select(),d.id);
});
