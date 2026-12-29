import test from 'node:test';
import assert from 'node:assert/strict';
import { openSelection } from '../src/selection.mjs';
import { composerState } from '../src/composer.mjs';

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
