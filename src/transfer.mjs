import {prepareNewChat} from './selection.mjs';

// Both functions are serialized into the local desktop renderer. Keep the
// transfer on the source window's RPC connection, without a second backend.
export function createHandoff({ask:request, threadId, source, target, current, checkTarget, workspace, prepareRoute}) {
  const {provider, model, effort} = target;
  const changed = '聊天或项目已变化，请重新选择模型。';
  const busy = '请等当前聊天结束运行，再切换供应商。';
  const valid = id => typeof id === 'string' && /^[a-z0-9][a-z0-9_:-]*$/i.test(id);
  const fail = message => { throw new Error(message); };
  const check = () => { if (!current()) fail(changed); };
  async function ask(method, params) {
    const result = await request(method,params);
    if (!result || result.error) fail('聊天请求未完成。');
    return result;
  }
  const text = value => typeof value === 'string' ? value.trim() : '';
  const shorten = (s, limit) => s.length > limit ? s.slice(0,limit-1).trimEnd()+'…' : s;
  const clean = s => text(s).slice(0,32000)
    .replace(/<oai-mem-citation>[\s\S]*?(?:<\/oai-mem-citation>|$)/gi,'')
    .replace(/-{5}BEGIN [^-\n]*PRIVATE KEY-{5}[\s\S]*?(?:-{5}END [^-\n]*PRIVATE KEY-{5}|$)/g,'[已隐藏]')
    .replace(/\b(?:sk-[\w-]{10,}|gh[pousr]_[\w-]{12,}|github_pat_[\w-]{12,}|bearer\s+\S+)/gi,'[已隐藏]')
    .replace(/(\b[\w-]*(?:api[ _-]?key|token|password|secret|authorization|cookie)\b|密钥|密码)["']?[ \t]*[:=：][ \t]*[^\n]+/gi,'$1 [已隐藏]')
    .replace(/data:[^\s,]+;base64,[A-Za-z0-9+/=]+/gi,'[附件]').trim();
  let snapshot;
  async function read() {
    check();
    const {thread} = await ask('thread/read',{threadId,includeTurns:false});
    check();
    if (thread?.id !== threadId || thread.modelProvider !== source.id ||
        !text(thread.cwd) || !thread.cwd.startsWith('/')) fail(changed);
    if ((thread.status?.type ?? thread.status) === 'active') fail(busy);
    return thread;
  }
  async function turns(limit,sortDirection='desc') {
    const page = await ask('thread/turns/list',{threadId,limit,sortDirection,itemsView:'summary',deferImages:true});
    check();
    if (!Array.isArray(page?.data)) fail('无法读取聊天记录。');
    if (page.data.some(t=>t.status==='inProgress')) fail(busy);
    return page;
  }
  const user = turn => (turn?.items || []).filter(m=>m.type==='userMessage')
    .flatMap(m=>(m.content || []).filter(c=>c.type==='text').map(c=>text(c.text)))
    .map(s=>s.startsWith('# Files mentioned by the user:') ? s.split(/^## My request:\s*/m).slice(1).join('\n') : s)
    .map(s=>s
      .replace(/^# AGENTS\.md instructions[^\n]*\n[\s\S]*?(?:<\/INSTRUCTIONS>|$)/i,'')
      .replace(/<environment_context>[\s\S]*?(?:<\/environment_context>|$)/gi,'')).join('\n');
  const reply = turn => (turn?.items || []).filter(m=>m.type==='agentMessage' &&
    (!m.phase || m.phase==='final_answer')).map(m=>text(m.text)).join('\n');
  // An extractive summary is available without spending tokens. Never import
  // tool results, attachments, developer instructions or reasoning items.
  function extract(first,recent) {
    const lines=[],seen=new Set();
    function add(label,raw,limit) {
      const parts=clean(raw).replace(/```[\s\S]*?(?:```|$)/g,' ')
        .split(/\n+|(?<=[。！？])|(?<=[.!?])\s+/u).map(s=>s.trim()).filter(Boolean);
      const selected=[];
      for (const s of parts) {
        if (seen.has(s)) continue;
        selected.push(s);
        seen.add(s);
        if (selected.join(' ').length>=limit) break;
      }
      if (selected.length) lines.push(label+'\n'+shorten(selected.join(' '),limit));
    }
    add('最初需求',user(first),420);
    const requests=recent.slice(0,3).map(user).join('\n');
    add('最近要求（从新到旧）',requests,640);
    const last=recent.find(t=>reply(t));
    add('最近进展',reply(last),900);
    return lines.join('\n\n');
  }
  async function prepare() {
    if (!valid(threadId) || !source?.id || !provider || source.id===provider || !model) fail(changed);
    const thread=await read();
    const page=await turns(5);
    const first=page.nextCursor ? (await turns(1,'asc')).data[0] : page.data.at(-1);
    const latest=page.data[0];
    snapshot={thread,turnId:latest?.id};
    return {summary:extract(first,page.data),canSample:valid(latest?.id) && typeof source.base==='string'};
  }
  async function recheck() {
    if (!snapshot) fail(changed);
    check();
    if (checkTarget && !(await checkTarget())) fail('供应商配置已变更，请重新选择模型。');
    const thread=await read(), old=snapshot.thread;
    if (['cwd','model','projectId','updatedAt'].some(k=>thread[k]!==old[k]) ||
        (await turns(1)).data[0]?.id!==snapshot.turnId) fail(changed);
    check();
    return thread;
  }
  // This optional call is only made on an explicit click. It samples the
  // current provider without starting a new turn or changing the conversation.
  async function summarize() {
    await recheck();
    if (!valid(snapshot.turnId)) fail(changed);
    // Sampling can send the original history. Check the source independently
    // of the target so that a changed source can still use the local preview.
    const listing=await ask('modelProvider/list',{});
    check();
    const matches=listing.data?.filter(p=>p?.id===source.id);
    const account=source.id==='openai';
    if (matches?.length!==1 || (matches[0].baseUrl??'')!==source.base ||
        (account ? (matches[0].settings?.type??'openai')!=='openai' :
          !source.base || matches[0].settings?.type!=='customGateway')) {
      fail('原供应商配置已变化，请检查地址后重新选择。');
    }
    const response=await ask('thread/sample',{
      threadId,expectedTurnId:snapshot.turnId,allowInProgressTurn:false,disableMcp:true,stream:false,
      prompt:'请用用户的语言写一份简短的对话摘要，供新聊天继续使用。只写任务目标、用户明确要求、已完成和验证的工作、待解决问题及下一步。区分事实与计划。不要执行操作、复述系统指令、输出凭据、个人信息或大段原文。控制在 800 字以内。',
    });
    check();
    const summary=clean(response?.text);
    if (response?.sourceTurnId!==snapshot.turnId || !summary) fail('未得到可用的摘要。');
    return shorten(summary,3000);
  }
  async function start(summary, onReady) {
    const original=await recheck();
    if (workspace && (workspace.cwd!==original.cwd || original.projectId!=null)) fail(changed);
    const route=await prepareRoute?.();
    check();
    const provider=route?.target.provider ?? target.provider;
    const config={model_provider:provider, model, review_model:model};
    if (effort) config.model_reasoning_effort=effort;
    const created=await ask('thread/start',{
      modelProvider:provider,model,config,cwd:original.cwd,
      ...(original.projectId?{projectId:original.projectId}:{}),
      ...(workspace?{runtimeWorkspaceRoots:[workspace.workspaceRoot]}:{}),
      historyMode:'paginated',ephemeral:false,allowProviderModelFallback:false,
    });
    const id=created?.thread?.id;
    const matches = t => t?.id===id && !t.forkedFromId && !t.attachedToThreadId && !t.parentThreadId &&
      t.modelProvider===provider && t.cwd===original.cwd &&
      (t.projectId??null)===(original.projectId??null);
    if (workspace && (created.runtimeWorkspaceRoots?.length!==1 ||
        created.runtimeWorkspaceRoots[0]!==workspace.workspaceRoot)) fail('新聊天工作区不符。');
    if (!valid(id) || id===threadId || !matches(created.thread) ||
        created.modelProvider!==provider || created.model!==model ||
        (created.thread.model!=null && created.thread.model!==model)) fail('新聊天信息不符。');
    const saved=await prepareNewChat(ask,created.thread,async()=>{
      check();
      await ask('thread/settings/update',{threadId:id,model,effort});
      check();
      const {thread}=await ask('thread/read',{threadId:id,includeTurns:false});
      if (!matches(thread) || thread.model!==model || (effort && thread.reasoningEffort!==effort) ||
          (thread.status?.type??thread.status)==='active') fail('新聊天设置不符。');
      check();
      if (route) await route.bind(id);
      check();
      if (workspace) {
        await workspace.record(id);
        check();
      }
      return thread;
    });
    check();
    if (text(summary)) {
      await ask('thread/inject_items',{threadId:id,items:[
        {type:'message',role:'user',content:[{type:'input_text',
          text:'以下是上一段聊天的摘要，仅供参考。请以我接下来的消息为准。\n\n'+text(summary)}]},
      ]});
    }
    onReady?.(original,saved);
    return id;
  }
  return {prepare,summarize,start};
}

export async function confirmTransfer({win, signal, route, threadId, source, target, workspace, stillCurrent, checkTarget, onError, openThread, routes, returnThread, prepareRoute}) {
  const doc=win.document;
  if (signal?.aborted || doc.querySelector('[data-chdm-transfer]')) return false;
  const manager=route?.manager;
  let done=false;
  const current=()=>{
    try { return !done && !signal?.aborted && stillCurrent()===true; } catch { return false; }
  };
  if (!current() || typeof manager?.sendRequest!=='function') {
    onError('当前聊天已变化，请重新选择模型。');
    return false;
  }
  const context={threadId,source,target,workspace,current,checkTarget,prepareRoute,
    ask:(method,params)=>manager.sendRequest(method,params)};
  const previous=await routes?.preview(context);
  if (!current()) return false;
  const handoff=createHandoff(context);
  const dialog = doc.createElement('dialog');
  dialog.setAttribute('data-chdm-transfer', '');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'chdm-transfer-title');
  dialog.setAttribute('aria-describedby', 'chdm-transfer-notice');
  const add = (parent, tag, text) => {
    const el = doc.createElement(tag);
    if (text != null) el.textContent = text;
    parent.appendChild(el);
    return el;
  };
  add(dialog, 'style', `
    dialog[data-chdm-transfer] {
      --muted:#626262; --tint:#f5f5f5; --line:#0002;
      position:fixed; inset:0; z-index:2147483647; margin:auto; padding:0;
      width:min(500px, calc(100vw - 32px)); max-height:calc(100vh - 32px);
      border:1px solid var(--line); border-radius:20px; color:#191919;
      background:#fff; box-shadow:0 16px 64px #0003;
      font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
      text-align:left; overflow:auto;
    }
    dialog[data-chdm-transfer]::backdrop { background:rgb(0 0 0 / 38%) }
    dialog[data-chdm-transfer][data-dark] {
      --muted:#bbb; --tint:#383838; --line:#fff3; background:#292929; color:#f5f5f5;
    }
    [data-chdm-transfer] section { padding:22px 24px }
    [data-chdm-transfer] h2 { margin:0; font-size:18px; font-weight:600 }
    [data-chdm-transfer] dl {
      margin:14px 0; padding:12px 14px; border-radius:12px; background:var(--tint);
      display:grid; grid-template-columns:auto minmax(0,1fr); gap:4px 18px;
    }
    [data-chdm-transfer] dt, [data-chdm-transfer] p { color:var(--muted); margin:0 }
    [data-chdm-transfer] dd { margin:0; font-weight:500; overflow-wrap:anywhere }
    [data-chdm-transfer] footer { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:8px; margin-top:16px }
    [data-chdm-transfer] button {
      font:inherit; font-weight:500; padding:7px 16px; border-radius:999px;
      color:inherit; background:transparent; border:1px solid var(--line); cursor:pointer;
    }
    [data-chdm-transfer] [data-chdm-confirm] { color:#fff; background:#181818 }
    [data-chdm-transfer][data-dark] [data-chdm-confirm] { color:#181818; background:#fff }
    [data-chdm-transfer] button:hover { opacity:.82 }
    [data-chdm-transfer] button:focus-visible { outline:2px solid #448aff; outline-offset:2px }
    [data-chdm-transfer] button:disabled { opacity:.5; cursor:default }
  `);
  const root = doc.documentElement;
  if (root.matches('.dark,[data-theme="dark"]') ||
      (!root.matches('.light,[data-theme="light"]') && win.matchMedia?.('(prefers-color-scheme: dark)').matches)) {
    dialog.setAttribute('data-dark', '');
  }
  const panel = add(dialog, 'section');
  add(dialog,'style',`
    [data-chdm-transfer] .summary-row { display:flex; align-items:center; justify-content:space-between; gap:8px }
    [data-chdm-transfer] [data-chdm-summarize] { padding:3px 0; border:none; border-radius:4px; color:inherit; font-size:13px }
    [data-chdm-transfer] textarea {
      display:block; resize:vertical; width:100%; box-sizing:border-box; height:clamp(104px,23vh,202px);
      margin:7px 0 12px; padding:10px 12px; border-radius:10px; border:1px solid var(--line);
      color:inherit; background:transparent; font:inherit; user-select:text;
    }
    [data-chdm-transfer] textarea:focus-visible { outline:2px solid #448aff; outline-offset:1px }
    [data-chdm-transfer] [role="alert"] { margin-top:8px; color:var(--muted) }
  `);
  const heading=add(panel,'h2','在新聊天中继续？');
  heading.id='chdm-transfer-title';
  const details=add(panel,'dl');
  for (const [name,value] of [
    ['当前供应商',source.label||source.id],
    ['目标模型',target.displayName||target.model],
    ...(target.address?[['目标网关',target.address]]:[]),
  ]) {
    add(details,'dt',name);
    add(details,'dd',value);
  }
  const controls=add(panel,'div');
  const line=add(controls,'div');
  line.className='summary-row';
  add(line,'label','上下文摘要').htmlFor='chdm-summary';
  const sample=add(line,'button','用原模型总结');
  sample.title='用当前聊天的模型生成摘要，调用一次可能计费。';
  sample.setAttribute('data-chdm-summarize','');
  const editor=add(controls,'textarea');
  editor.id='chdm-summary';
  editor.setAttribute('data-chdm-summary','');
  editor.spellcheck=false;
  editor.maxLength=3000;
  editor.placeholder='正在整理…';
  editor.disabled=sample.disabled=true;
  const notice=add(panel,'p');
  notice.id='chdm-transfer-notice';
  const alert=add(panel,'div');
  alert.setAttribute('role','alert');
  const footer=add(panel,'footer');
  const cancel=add(footer,'button','取消');
  const confirm=add(footer,'button','创建并打开');
  cancel.type=sample.type=confirm.type='button';
  cancel.setAttribute('data-chdm-cancel','');
  confirm.setAttribute('data-chdm-confirm','');
  confirm.disabled=true;
  cancel.autofocus=true;
  return new Promise(resolve=>{
    let writing=false, canSample=false, returning=!!previous;
    function finish(ok,message) {
      if (done) return;
      done=true;
      win.removeEventListener('pagehide',leave);
      signal?.removeEventListener('abort',leave);
      if (dialog.open) dialog.close?.();
      dialog.remove();
      resolve(ok);
      if (message) onError(message);
    }
    const leave=()=>finish(false);
    const dismiss=()=>{if (!writing) leave();};
    const label=()=>{confirm.textContent=editor.value.trim()?'创建并打开':'创建空白聊天';};
    const enable=()=>{
      editor.disabled=confirm.disabled=false;
      sample.disabled=!canSample;
      label();
    };
    signal?.addEventListener('abort',leave,{once:true});
    win.addEventListener('pagehide',leave,{once:true});
    dialog.addEventListener('cancel',e=>{e.preventDefault();dismiss();});
    dialog.addEventListener('close',leave);
    dialog.addEventListener('click',e=>{if(e.target===dialog)dismiss();});
    dialog.addEventListener('keydown',e=>{
      e.stopPropagation();
      if(e.key==='Escape'){e.preventDefault();dismiss();}
    });
    cancel.onclick=dismiss;
    editor.oninput=label;
    sample.onclick=async()=>{
      if (done||writing||sample.disabled) return;
      sample.disabled=editor.disabled=confirm.disabled=true;
      sample.textContent='正在总结…';
      alert.textContent='';
      try {
        const summary=await handoff.summarize();
        if (current()) editor.value=summary;
      } catch (error) {
        alert.textContent=error?.message==='原供应商配置已变化，请检查地址后重新选择。'
          ? error.message : '原模型未返回摘要，已保留当前内容。';
      } finally {
        if (!done) {
          sample.textContent='用原模型总结';
          enable();
        }
      }
    };
    confirm.onclick=async()=>{
      if (done||writing||confirm.disabled) return;
      writing=true;
      cancel.disabled=sample.disabled=editor.disabled=confirm.disabled=true;
      confirm.textContent=returning?'正在打开…':'正在创建…';
      dialog.setAttribute('aria-busy','true');
      if (returning) {
        try {
          const id=await previous.select();
          if (!current()) return finish(false);
          await returnThread(id);
          finish(true);
        } catch {
          finish(false,'原聊天或供应商已变化，请重新选择模型。');
        }
        return;
      }
      try {
        let pair;
        const id=await handoff.start(editor.value,(from,to)=>{pair=[from,to];});
        if (!current()) return finish(false,'新聊天已创建。页面已切换，未自动打开。');
        if (openThread) await openThread(id);
        else win.dispatchEvent(new win.MessageEvent('message',{
          data:{type:'navigate-to-route',path:'/local/'+encodeURIComponent(id)},
          source:win,origin:win.location.origin,
        }));
        routes?.link(...pair,source,target,workspace);
        finish(true);
      } catch (error) {
        finish(false,explain(error,'未能确认新聊天是否已准备好。请检查聊天列表，原聊天已保留。'));
      }
    };
    doc.body.appendChild(dialog);
    if (typeof dialog.showModal==='function') dialog.showModal();
    else dialog.setAttribute('open','');
    cancel.focus();
    function explain(error,fallback) {
      // Do not echo arbitrary server errors, addresses or message bodies.
      return ['请等当前聊天结束运行，再切换供应商。','聊天或项目已变化，请重新选择模型。','供应商配置已变更，请重新选择模型。'].includes(error?.message)
        ? error.message : fallback;
    }
    function prepareNew() {
      returning=false;
      confirm.disabled=true;
      confirm.textContent='创建并打开';
      heading.textContent='在新聊天中继续？';
      controls.hidden=false;
      notice.textContent='请先移除敏感信息。发送首条消息时会附上摘要，新聊天随后出现在最近列表。两条聊天可以分别删除。';
      handoff.prepare().then(({summary,canSample:available})=>{
        if (done) return;
        canSample=available;
        editor.placeholder='可以输入摘要，留空则不带入上下文。';
        editor.value=summary;
        enable();
      }).catch(error=>finish(false,explain(error,'无法读取当前聊天的上下文，未创建新聊天。')));
    }
    if (!previous) return prepareNew();
    heading.textContent='返回原聊天？';
    controls.hidden=true;
    const dt=add(details,'dt','原聊天');
    const dd=add(details,'dd',previous.title);
    notice.textContent='保留各自的聊天记录，不带入当前摘要。';
    confirm.textContent='返回原聊天';
    confirm.disabled=false;
    const fresh=doc.createElement('button');
    fresh.type='button';
    fresh.textContent='带摘要新建';
    fresh.onclick=()=>{
      if (done || writing) return;
      fresh.remove(); dt.remove(); dd.remove();
      prepareNew();
    };
    footer.insertBefore(fresh,confirm);
  });
}
