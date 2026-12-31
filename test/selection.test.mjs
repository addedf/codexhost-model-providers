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
        assert.equal(params.cwd,options.workspace?.cwd ?? cwd);
      }
      return ask(method,params);
    },
  });
  return {done, calls, opened};
}

test('unresolved workspace, wrong provider or substituted model cannot open a new chat', async () => {
  for (const bad of [{cwd:'/another'}, {modelProvider:'openai'}, {model:'default'}]) {
    const {done, calls, opened} = run(()=>({...ok, thread:{...ok,...bad}}));
    await assert.rejects(done,/mismatch/);
    assert.deepEqual(calls,['thread/start']);
    assert.deepEqual(opened,[]);
  }
  for (const value of [null, undefined, '/', '~', '//', '/a\0b']) {
    const {done, calls}=run(()=>null,{cwd:value});
    await assert.rejects(done,/project/);
    assert.deepEqual(calls,[]);
  }
});

test('new chats keep the mapped server project on creation and readback', async () => {
  const projectId='server-id', thread={...ok,projectId};
  for (const fault of [null,'created','readback','save']) {
    const recorded=[];
    const recordProject=async id=>{
      if (fault==='save') throw Error('save failed');
      recorded.push(id);
    };
    const {done,calls,opened}=run((method,params)=>{
      if (method==='thread/start') {
        assert.equal(params.projectId,projectId);
        assert.ok(!('runtimeWorkspaceRoots' in params));
        return {...ok,thread:fault==='created'?{...thread,projectId:'another'}:thread};
      }
      if (method==='thread/read') return {thread:fault==='readback'?{...thread,projectId:null}:thread};
    },{projectId,recordProject});
    if (fault) await assert.rejects(done,fault==='save'?/save failed/:/mismatch/);
    else await done;
    assert.deepEqual(calls,fault==='created'?['thread/start']:
      ['thread/start','thread/name/set','thread/settings/update','thread/read']);
    assert.deepEqual(recorded,fault?[]:[thread.id]);
    assert.deepEqual(opened,fault?[]:[thread.id]);
  }
});

test('a project id and a projectless workspace cannot be combined', async () => {
  const workspace={cwd:'/chats/new',workspaceRoot:'/chats',record:async()=>assert.fail('unexpected assignment')};
  const {done,calls,opened}=run(()=>null,{cwd:'~',projectId:'server-id',workspace});
  await assert.rejects(done,/project|workspace/);
  assert.deepEqual(calls,[]);
  assert.deepEqual(opened,[]);
});

test('projectless chat verifies its allocated directory, root, and assignment before navigating', async () => {
  const workspaceRoot='/My Chats', path=workspaceRoot+'/date/new-chat';
  const thread={...ok,cwd:path,projectId:null};
  for (const fault of ['root','path','assigned','readback','save','changed',null]) {
    const recorded=[];
    let active=true;
    const workspace={cwd:path,workspaceRoot,async record(id){
      if (fault==='save') throw Error('save failed');
      recorded.push(id);
      if (fault==='changed') active=false;
    }};
    const {done,opened}=run((method,params)=>{
      if (method==='thread/start') {
        assert.deepEqual(params.runtimeWorkspaceRoots,[workspaceRoot]);
        assert.ok(!('projectId' in params));
        return {...ok,runtimeWorkspaceRoots:[fault==='root'?'/other':workspaceRoot],thread:{
          ...thread,cwd:fault==='path'?'/other':path,projectId:fault==='assigned'?'project':null,
        }};
      }
      if(method==='thread/read') return {thread:fault==='readback'?{...thread,projectId:'project'}:thread};
    },{cwd:'~',workspace,current:()=>active});
    if (fault) await assert.rejects(done,/mismatch|save failed|changed/);
    else await done;
    assert.deepEqual(recorded,!fault || fault==='changed'?['thread']:[]);
    assert.deepEqual(opened,fault?[]:['thread']);
  }
});

test('reselecting the same model and effort performs no write or navigation', async () => {
  const {done, calls, opened} = run(()=>({thread:ok}), {threadId:ok.id});
  assert.equal(await done,ok);
  assert.deepEqual(calls,['thread/read']);
  assert.deepEqual(opened,[]);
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

const empty = {...ok,preview:'',name:null,turns:[],ephemeral:false,status:{type:'idle'},
  path:'/sessions/fresh.jsonl',createdAt:123,projectId:null};

test('failed draft staging leaves the editor open and rolls back only the verified empty destination',async()=>{
  const {calls,done,opened}=run(method=>{
    if(method==='thread/start') return {...ok,thread:empty};
    if(method==='thread/read') return {thread:{...empty,name:'新聊天'}};
    return {};
  },{stageDraft:id=>{assert.equal(id,empty.id);throw Error('draft changed');}});
  await assert.rejects(done,/draft changed/);
  assert.deepEqual(opened,[]);
  assert.deepEqual(calls,['thread/start','thread/name/set','thread/settings/update','thread/read',
    'thread/read','thread/archive']);
});

test('an interrupted start only archives a verified empty chat owned by that start', async () => {
  for (const change of [null, {name:'我的聊天'}, {preview:'message'}, {turns:[{id:'a'}]},
    {status:{type:'active'}}, {status:null}, {turns:undefined}, {ephemeral:true}, {id:'other'},
    {model:'other'}, {modelProvider:'other'}, {cwd:'/other'}, {createdAt:456}, {path:'other'},
    {projectId:'other'}, {parentThreadId:'other'}, {forkedFromId:'other'}]) {
    let current=true;
    const {calls,done,opened}=run((method,p)=>{
      if (method==='thread/start') {
        current=false;
        return {...ok,thread:empty};
      }
      assert.equal(p.threadId,empty.id);
      if (method==='thread/read') return {thread:{...empty,name:'新聊天',...change}};
      return {};
    },{current:()=>current});
    await assert.rejects(done,/context changed/);
    assert.deepEqual(calls,['thread/start','thread/name/set','thread/read',...(!change?['thread/archive']:[])]);
    assert.deepEqual(opened,[]);
  }
});

test('a failed name write or cleanup never causes a retry or permanent deletion',async()=>{
  const {calls,done,opened}=run(method=>{
    if (method==='thread/start') return {...ok,thread:empty};
    if (method==='thread/read') return {thread:empty};
    throw Error(method);
  });
  await assert.rejects(done,/thread\/name\/set/);
  assert.deepEqual(calls,['thread/start','thread/name/set','thread/read','thread/archive']);
  assert.deepEqual(opened,[]);
});

test('a cancelled handoff does not inject the summary, reopen or archive the source',async()=>{
  let current=true;
  const calls=[];
  const transfer=handoff((method,p)=>{
    if(method==='thread/turns/list')return {data:[]};
    calls.push([method,p.threadId]);
    if(method==='thread/start'){
      current=false;
      return {...ok,thread:empty};
    }
    if(method==='thread/read')return {thread:{...empty,name:'新聊天'}};
    return {};
  },{current:()=>current});
  await transfer.prepare();
  await assert.rejects(transfer.start('summary'),/变化/);
  assert.deepEqual(calls,[['thread/start',undefined],['thread/name/set',empty.id],
    ['thread/read',empty.id],['thread/archive',empty.id]]);
});

function handoff(ask, {workspace,original,current=()=>true} = {}) {
  const thread = {id:'source', modelProvider:'beta', model:'initial', cwd, status:{type:'idle'}, updatedAt:1, ...original};
  return createHandoff({threadId:thread.id, source:{id:thread.modelProvider,base:'https://source.invalid/v1'}, target, current, workspace,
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

test('projectless handoff rejects a source in another directory or assigned to a project', async () => {
  const workspace={cwd:'/chats/new',workspaceRoot:'/chats',record:async()=>assert.fail('unexpected assignment')};
  for (const original of [{cwd:'/chats/other',projectId:null},{cwd:workspace.cwd,projectId:'server-id'}]) {
    const transfer=handoff(method=>{
      assert.equal(method,'thread/turns/list');
      return {data:[]};
    },{original,workspace});
    await transfer.prepare();
    await assert.rejects(transfer.start('Approved summary'),/变化/);
  }
});

test('projectless handoff verifies the runtime root and awaits assignment of the new chat', async () => {
  const workspaceRoot='/My Chats', original={cwd:workspaceRoot+'/date/new-chat',projectId:null};
  const thread={...ok,...original}, expected=[workspaceRoot];
  for (const roots of [expected,['/other'],[workspaceRoot,'/other'],undefined]) {
    const calls=[], recorded=[];
    let saved=false;
    const workspace={cwd:original.cwd,workspaceRoot,async record(id){
      recorded.push(id);
      await new Promise(resolve=>setImmediate(resolve));
      saved=true;
    }};
    const transfer=handoff((method,params)=>{
      calls.push(method);
      if (method==='thread/turns/list') return {data:[]};
      if (method==='thread/start') {
        assert.equal(params.cwd,original.cwd);
        assert.deepEqual(params.runtimeWorkspaceRoots,expected);
        assert.ok(!('projectId' in params));
        return {...thread,thread,runtimeWorkspaceRoots:roots};
      }
      assert.equal(params.threadId,thread.id);
      if (method==='thread/read') return {thread};
      return {};
    },{original,workspace});
    await transfer.prepare();
    if (roots===expected) {
      assert.equal(await transfer.start('Approved summary'),thread.id);
      assert.deepEqual(recorded,[thread.id]);
      assert.equal(saved,true);
      assert.deepEqual(calls,['thread/turns/list','thread/turns/list','thread/start',
        'thread/name/set','thread/settings/update','thread/read','thread/inject_items']);
    } else {
      await assert.rejects(transfer.start('Approved summary'),/不符/);
      assert.deepEqual(recorded,[]);
      assert.deepEqual(calls,['thread/turns/list','thread/turns/list','thread/start']);
    }
  }
});

test('composer uses only the local project from the committed execution modes props', () => {
  const modes={composerMode:'local',currentLocalExecutionCwd:cwd,currentLocalExecutionHostId:'local'};
  const project={type:'local',projectId:'desktop-id'};
  const chrome={banners:{props:{executorInstructionsContext:{project}}}};
  const current={};
  current.stateNode={current};
  const container=current.child={memoizedProps:{commands:{modes},chrome},return:current};
  const leaf=container.child={memoizedProps:{},return:container};
  const element={__reactFiber$fixture:leaf};
  assert.deepEqual(composerState(element),{id:null,local:true,draft:false,cwd,projectId:project.projectId});
  modes.currentLocalExecutionCwd='~';
  assert.equal(composerState(element).projectId,undefined);
  modes.currentLocalExecutionCwd=cwd;
  modes.isOnThisComputer=false;
  assert.equal(composerState(element).projectId,undefined);
  modes.isOnThisComputer=true;
  modes.currentLocalExecutionHostId='remote';
  assert.equal(composerState(element).projectId,undefined);
  modes.currentLocalExecutionHostId='local';
  project.type='remote';
  assert.equal(composerState(element).projectId,undefined);
  project.type='local';
  delete container.memoizedProps.chrome;
  leaf.memoizedProps.chrome=chrome;
  assert.equal(composerState(element).projectId,undefined);
});

test('composer metadata excludes remote and worktree drafts, stale fibers and unattached editors', () => {
  const modes={composerMode:'local',currentLocalExecutionCwd:cwd,currentLocalExecutionHostId:'local'};
  const current={};
  const container=current.child={memoizedProps:{commands:{modes}},return:current};
  const leaf=container.child={memoizedProps:{input:{status:{hasPendingAttachmentContent:true}}},return:container};
  current.stateNode={current};
  const element={__reactFiber$fixture:leaf};
  assert.deepEqual(composerState(element),{id:null,local:true,draft:true,cwd});
  modes.currentLocalExecutionCwd='~';
  assert.equal(composerState(element).cwd,'~');
  modes.resolvedCwd='/elsewhere';
  assert.equal(composerState(element).cwd,null);
  modes.resolvedCwd='~';
  modes.isOnThisComputer=false;
  assert.equal(composerState(element).cwd,null);
  modes.isOnThisComputer=true;
  modes.composerMode='worktree';
  assert.equal(composerState(element).cwd,null);
  modes.composerMode='local';
  modes.currentLocalExecutionHostId='remote';
  assert.equal(composerState(element).local,false);
  current.child=null;
  assert.equal(composerState(element).cwd,undefined);
  assert.equal(composerState({}).cwd,undefined);
});
