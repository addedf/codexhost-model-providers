// Serialized into the renderer. Keep all dependencies inside this function.
export async function confirmTransfer({ win, signal, route, threadId, source, target, stillCurrent, checkTarget, onError, openThread }) {
  const doc = win.document;
  if (doc.querySelector('[data-chdm-transfer]')) return false;

  const manager = route?.manager;
  const from = source?.id;
  const { provider, model, effort } = target ?? {};
  const validId = id => typeof id === 'string' && /^[a-z0-9][a-z0-9_:-]*$/i.test(id);
  if (!validId(threadId) || !from || !provider || from === provider || !model ||
      typeof manager?.sendRequest !== 'function') {
    onError('无法核对当前聊天或目标模型，未创建分支。');
    return false;
  }

  function isCurrent() {
    try { return stillCurrent() === true; } catch { return false; }
  }
  const changed = '当前聊天已切换，请重新选择模型。';
  async function sourceProblem() {
    if (!isCurrent()) return changed;
    try {
      if (checkTarget && !(await checkTarget())) return '提供商配置已变更，请重新选择模型。';
      const { thread } = await manager.sendRequest('thread/read', { threadId, includeTurns: false });
      if (thread?.id !== threadId || thread.modelProvider !== from) {
        return '无法核对原聊天及其提供商，未创建分支。';
      }
      if (thread.status?.type === 'active' || thread.status === 'active') {
        return '请等当前聊天结束运行并处理待确认的操作后，再创建分支。';
      }
      return null;
    } catch {
      return '无法确认当前聊天状态，请重新选择模型。';
    }
  }
  if (!isCurrent()) {
    onError(changed);
    return false;
  }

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
      width:min(430px, calc(100vw - 32px)); max-height:calc(100vh - 32px);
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
      margin:16px 0; padding:12px 14px; border-radius:12px; background:var(--tint);
      display:grid; grid-template-columns:auto minmax(0,1fr); gap:6px 18px;
    }
    [data-chdm-transfer] dt, [data-chdm-transfer] p { color:var(--muted); margin:0 }
    [data-chdm-transfer] dd { margin:0; font-weight:500; overflow-wrap:anywhere }
    [data-chdm-transfer] footer { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:8px; margin-top:22px }
    [data-chdm-transfer] button {
      font:inherit; font-weight:500; padding:7px 16px; border-radius:999px;
      color:inherit; background:transparent; border:1px solid var(--line); cursor:pointer;
    }
    [data-chdm-transfer] [data-chdm-confirm] { color:#fff; background:#181818 }
    [data-chdm-transfer][data-dark] [data-chdm-confirm] { color:#181818; background:#fff }
    [data-chdm-transfer] button:hover { opacity:.82 }
    [data-chdm-transfer] button:focus-visible { outline:2px solid #448aff; outline-offset:2px }
    [data-chdm-transfer] button:disabled { opacity:.55; cursor:wait }
  `);
  const root = doc.documentElement;
  if (root.matches('.dark,[data-theme="dark"]') ||
      (!root.matches('.light,[data-theme="light"]') && win.matchMedia?.('(prefers-color-scheme: dark)').matches)) {
    dialog.setAttribute('data-dark', '');
  }
  const panel = add(dialog, 'section');
  add(panel, 'h2', '创建新聊天分支？').id = 'chdm-transfer-title';
  const details = add(panel, 'dl');
  for (const [name, value] of [
    ['当前提供商', source.label || from],
    ['目标提供商', target.label || provider],
    ...(target.address ? [['目标网关', target.address]] : []),
    ['目标模型', target.displayName || model],
  ]) {
    add(details, 'dt', name);
    add(details, 'dd', value);
  }
  add(panel, 'p', '原聊天会保留。新分支会继承聊天历史，不会自动发送消息。下次发送时，目标提供商可能会收到历史消息、工具输出和已读入聊天的文件内容。').id = 'chdm-transfer-notice';
  const footer = add(panel, 'footer');
  const cancel = add(footer, 'button', '取消');
  const confirm = add(footer, 'button', '创建分支并打开');
  cancel.type = confirm.type = 'button';
  cancel.setAttribute('data-chdm-cancel', '');
  confirm.setAttribute('data-chdm-confirm', '');
  cancel.autofocus = true;

  return new Promise(resolve => {
    let busy = false;
    let done = false;
    function finish(ok, message) {
      if (done) return;
      done = true;
      win.removeEventListener('pagehide', leave);
      signal?.removeEventListener('abort', leave);
      if (dialog.open) dialog.close?.();
      dialog.remove();
      resolve(ok);
      if (message) onError(message);
    }
    const leave = () => finish(false);
    const dismiss = () => { if (!busy) finish(false); };
    if (signal?.aborted) return leave();
    signal?.addEventListener('abort', leave, { once: true });
    win.addEventListener('pagehide', leave, { once: true });
    dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });
    dialog.addEventListener('close', leave);
    dialog.addEventListener('click', event => { if (event.target === dialog) dismiss(); });
    dialog.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); dismiss(); }
    });
    cancel.addEventListener('click', dismiss);
    confirm.addEventListener('click', async () => {
      if (busy || done) return;
      busy = true;
      cancel.disabled = confirm.disabled = true;
      confirm.textContent = '正在核对…';
      dialog.setAttribute('aria-busy', 'true');
      const problem = await sourceProblem();
      if (done) return;
      if (!isCurrent()) return finish(false, changed);
      if (problem) return finish(false, problem);
      confirm.textContent = '正在创建…';
      let result;
      try {
        result = await manager.sendRequest('thread/fork', {
          threadId, modelProvider: provider, model,
          excludeTurns: true, ephemeral: false, deferGoalContinuation: true,
          config: { model_provider: provider, model, ...(effort?{model_reasoning_effort:effort}:{}), review_model: model },
        });
      } catch {
        return finish(false, '无法确认是否已创建分支。请先检查聊天列表，避免重复创建。');
      }
      if (done) return;
      const fork = result?.thread;
      if (!validId(fork?.id) || fork.id === threadId || fork.forkedFromId !== threadId ||
          fork.modelProvider !== provider || result.model !== model ||
          (result.modelProvider != null && result.modelProvider !== provider)) {
        return finish(false, '返回的分支信息与选择不符，未自动打开。请检查聊天列表。');
      }
      if (!isCurrent()) return finish(false, '分支已创建。当前聊天已切换，请从聊天列表打开新分支。');
      try {
        const read = await manager.sendRequest('thread/read', {threadId: fork.id, includeTurns: false});
        if (!isCurrent() || read?.thread?.id !== fork.id || read.thread.modelProvider !== provider ||
            read.thread.model !== model || (effort && read.thread.reasoningEffort !== effort))
          return finish(false, '分支信息未确认。请检查聊天列表，未自动打开。');
        await openThread(fork.id);
        finish(true);
      } catch {
        finish(false, '分支已创建，请从聊天列表打开。');
      }
    });
    doc.body.appendChild(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    cancel.focus();
  });
}
