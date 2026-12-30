import test from 'node:test';
import assert from 'node:assert/strict';
import { openSelection } from '../src/selection.mjs';
import { composerState } from '../src/composer.mjs';
import { createHandoff } from '../src/transfer.mjs';

const target = { provider:'alpha', model:'sample', displayName:'sample · Alpha', effort:'high' };
const cwd = '/example';
const ok = { id:'thread', modelProvider:'alpha', model:'sample', cwd, reasoningEffort:'high' };

function run(ask, options = {}) {
  const calls = [], opened = [];
  const done = openSelection({target, cwd, current:()=>true, ...options, open:id=>opened.push(id),
    ask:async(method, params)=>{
      calls.push(method);
      if(method==='thread/start') {
        assert.equal(params.allowProviderModelFallback,false);
        assert.equal(params.modelProvider,target.provider);
        assert.equal(params.config.model_provider,target.provider);
        assert.equal(params.cwd,cwd);
      }
      return ask(method,params);
    },
  });
  return {done, calls, opened};
}

test('missing project, wrong provider or substituted model cannot open a new chat', async () => {
  for (const bad of [{cwd:'/another'}, {modelProvider:'openai'}, {model:'default'}]) {
    const {done, calls, opened} = run(()=>({...ok, thread:{...ok,...bad}}));
    await assert.rejects(done,/mismatch/);
    assert.deepEqual(calls,['thread/start']);
    assert.deepEqual(opened,[]);
  }
  for (const value of [null, undefined, '/', '~']) {
    const {done, calls}=run(()=>null,{cwd:value});
    await assert.rejects(done,/project/);
    assert.deepEqual(calls,[]);
  }
});

test('open only after saving and reading back a matching effort', async () => {
  for (const reasoningEffort of ['high', 'medium']) {
    const {done, calls, opened} = run(method=>{
      if(method==='thread/start') return {...ok, thread:ok};
      if(method==='thread/read') return {thread:{...ok,reasoningEffort}};
    });
    if(reasoningEffort==='high') await done;
    else await assert.rejects(done,/mismatch/);
    assert.deepEqual(calls,['thread/start','thread/name/set','thread/settings/update','thread/read']);
    assert.deepEqual(opened,reasoningEffort==='high'?['thread']:[]);
  }
});

test('a changed, busy or foreign chat cannot be overwritten', async () => {
  for (const bad of [{id:'other'}, {status:{type:'active'}}, {modelProvider:'other'}]) {
    const {done,calls}=run(()=>({thread:{...ok,...bad}}),{threadId:ok.id});
    await assert.rejects(done,/changed/);
    assert.deepEqual(calls,['thread/read']);
  }
});

function handoff(ask) {
  const thread = {id:'source', modelProvider:'beta', model:'initial', cwd, status:{type:'idle'}, updatedAt:1};
  return createHandoff({threadId:thread.id, source:{id:thread.modelProvider,base:'https://source.invalid/v1'}, target, current:()=>true,
    ask:(method,params)=>method==='thread/read' && params.threadId===thread.id
      ? {thread} : ask(method,params)});
}

test('local preview fetches the first turn of long chats, skips tools and masks sensitive text', async () => {
  const question = text => ({type:'userMessage',content:[{type:'text',text}]});
  const transfer = handoff((method,p)=>{
    assert.equal(method,'thread/turns/list');
    assert.equal(p.itemsView,'summary');
    assert.equal(p.deferImages,true);
    if(p.sortDirection==='asc') return {data:[{id:'first',items:[question('Original goal')]}]};
    return {nextCursor:'earlier',data:[{id:'latest',items:[
      question('Latest request\npassword = hidden-value\nSERVICE_API_KEY=hidden-a\nDB_PASSWORD=hidden-b\nAPI Key: hidden-c\n密码：hidden-d'),
      {type:'commandExecution',aggregatedOutput:'hidden-command'},
      {type:'agentMessage',phase:'commentary',text:'hidden-progress'},
      {type:'agentMessage',phase:'final_answer',text:'Final reply\n<oai-mem-citation>hidden-note</oai-mem-citation>'},
    ]}]};
  });
  const {summary,canSample} = await transfer.prepare();
  assert.equal(canSample,true);
  for(const marker of ['Original goal','Latest request','Final reply']) assert.ok(summary.includes(marker));
  assert.doesNotMatch(summary,/hidden-/);
});

test('source model summaries must match the previewed turn', async () => {
  const transfer = handoff((method,p)=>{
    if(method==='thread/turns/list') return {data:[{id:'latest',items:[]}]};
    if(method==='modelProvider/list') return {data:[{id:'beta',baseUrl:'https://source.invalid/v1',settings:{type:'customGateway'}}]};
    assert.equal(method,'thread/sample');
    assert.equal(p.expectedTurnId,'latest');
    assert.equal(p.threadId,'source');
    return {sourceTurnId:'stale',text:'Other conversation'};
  });
  await transfer.prepare();
  await assert.rejects(transfer.summarize(),/摘要/);
});

test('a missing, ambiguous, or moved source prevents sampling the original history', async () => {
  const provider={id:'beta',baseUrl:'https://source.invalid/v1',settings:{type:'customGateway'}};
  for (const data of [[],[provider,provider],[{...provider,baseUrl:provider.baseUrl+'/moved'}],
    [{...provider,settings:{type:'other'}}]]) {
    const transfer=handoff(method=>{
      if(method==='thread/turns/list') return {data:[{id:'latest',items:[]}]};
      assert.equal(method,'modelProvider/list');
      return {data};
    });
    await transfer.prepare();
    await assert.rejects(transfer.summarize(),/原供应商配置已变化/);
  }
});

test('never inject into linked or mismatched chats, and clearing the summary starts a blank chat', async () => {
  for(const bad of [{forkedFromId:'source'}, {parentThreadId:'source'}, {attachedToThreadId:'source'},
      {modelProvider:'beta'}, {model:'other'}, {cwd:'/another'}, {reasoningEffort:'low'}, null]) {
    const calls = [];
    const transfer = handoff((method,p)=>{
      calls.push(method);
      if(method==='thread/turns/list') return {data:[]};
      if(method==='thread/start') return {...ok, thread:ok};
      assert.equal(p.threadId,ok.id);
      if(method==='thread/read') return {thread:{...ok,...bad}};
      return {};
    });
    assert.deepEqual(await transfer.prepare(),{summary:'',canSample:false});
    if(bad) await assert.rejects(transfer.start('Approved summary'),/不符/);
    else assert.equal(await transfer.start('  '),ok.id);
    assert.deepEqual(calls,['thread/turns/list','thread/turns/list','thread/start',
      'thread/name/set','thread/settings/update','thread/read']);
  }
});

test('composer metadata excludes remote and worktree drafts, stale fibers and unattached editors', () => {
  const modes={composerMode:'local',currentLocalExecutionCwd:cwd,currentLocalExecutionHostId:'local'};
  const current={};
  const container=current.child={memoizedProps:{commands:{modes}},return:current};
  const leaf=container.child={memoizedProps:{input:{status:{hasPendingAttachmentContent:true}}},return:container};
  current.stateNode={current};
  const element={__reactFiber$fixture:leaf};
  assert.deepEqual(composerState(element),{id:null,local:true,draft:true,cwd});
  modes.composerMode='worktree';
  assert.equal(composerState(element).cwd,null);
  modes.composerMode='local';
  modes.currentLocalExecutionHostId='remote';
  assert.equal(composerState(element).local,false);
  current.child=null;
  assert.equal(composerState(element).cwd,undefined);
  assert.equal(composerState({}).cwd,undefined);
});
