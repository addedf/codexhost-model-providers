import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {firstTitle, pendingTitles, blankTitle} from '../src/titles.mjs';

function fixture() {
  let saved, listener;
  const thread = {id:'test-id', name:blankTitle, preview:''};
  const writes = [];
  const storage = {getItem:()=>saved, setItem:(_,v)=>{saved=v;},removeItem:()=>{saved=undefined;}};
  const manager = {
    addNotificationCallback(methods, cb) {
      listener=e=>{if (methods.includes(e.method)) cb(e);};
      return ()=>{listener=null;};
    },
    async sendRequest(method,p) {
      assert.equal(p.threadId,thread.id);
      if (method==='thread/read') return {thread:{...thread}};
      assert.equal(method,'thread/name/set');
      writes.push(p.name);
      thread.name=p.name;
    },
  };
  const emit=(method,params)=>listener?.({method,params:{threadId:thread.id,...params}});
  return {thread,storage,writes,emit,manager};
}

test('title from first prompt, excluding context, handoff and common secrets',()=>{
  assert.equal(firstTitle('测试'),'测试');
  assert.equal(firstTitle('# Files mentioned by the user:\n/path\n## My request:\n测试模型\n<image name="A"></image>'),'测试模型');
  assert.equal(firstTitle('# AGENTS.md instructions\n<INSTRUCTIONS>abc</INSTRUCTIONS>\n<environment_context>ctx</environment_context>\n\n## 修复  标题\n第二行'),'修复 标题');
  assert.equal(firstTitle('以下是上一段聊天的摘要，仅供参考。\n其他内容'),'');
  assert.equal(firstTitle('请检查 token=example-value'),'请检查 [已隐藏]');
  assert.equal(firstTitle('🎈'.repeat(64)),'🎈'.repeat(60));
});

test('only a watched placeholder is named, once, from the first available preview',async()=>{
  const {thread,storage,writes,emit,manager}=fixture();
  const tracker=pendingTitles(storage);
  tracker.watch(thread.id,manager);
  emit('turn/started');
  await tick();
  assert.deepEqual(writes,[]);
  thread.preview='测试模型';
  emit('item/completed',{item:{type:'agentMessage'}});
  emit('turn/completed',{threadId:'another'});
  await tick();
  assert.deepEqual(writes,[]);
  emit('item/completed',{item:{type:'userMessage'}});
  emit('turn/completed');
  await tick();
  assert.equal(storage.getItem(),undefined);
  thread.preview='第二个问题';
  emit('turn/started');
  await tick();
  assert.deepEqual(writes,['测试模型']);
});

test('manual and native titles win even while the first read is in flight',async()=>{
  for(const notification of [true,false]){
    const {thread,storage,writes,emit,manager}=fixture();
    const tracker=pendingTitles(storage);
    tracker.watch(thread.id,manager);
    thread.preview='新内容';
    if(!notification) thread.name='自己写的标题';
    emit('turn/started');
    if(notification) emit('thread/name/updated',{threadName:'桌面端标题'});
    await tick();
    assert.deepEqual(writes,[]);
    assert.equal(tracker.waiting,false);
  }
});

test('reload remembers only IDs, and a disposed renderer cannot overwrite the title',async()=>{
  const {thread,storage,writes,emit,manager}=fixture();
  const tracker=pendingTitles(storage);
  tracker.watch(thread.id,manager);
  thread.preview='首条问题';
  emit('turn/started');
  tracker.dispose();
  await tick();
  assert.deepEqual(writes,[]);
  assert.equal(storage.getItem(),JSON.stringify([thread.id]));
  const restored=pendingTitles(storage);
  restored.bind(manager,thread.id);
  await tick();
  assert.deepEqual(writes,['首条问题']);
  assert.equal(restored.waiting,false);
});
