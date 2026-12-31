// An empty thread must have a rollout before Desktop can resume it. Naming
// creates the rollout. Only the plugin's own placeholders can be replaced.
export const blankTitle = '新聊天';

export function firstTitle(preview) {
  if (typeof preview !== 'string') return '';
  const request = preview.split(/^## My request:\s*/m).at(-1)
    .replace(/<image\b[^>]*>[\s\S]*?(?:<\/image>|$)/gi,'')
    .replace(/^# AGENTS\.md instructions[^\n]*\n[\s\S]*?(?:<\/INSTRUCTIONS>|$)/i, '')
    .replace(/<environment_context>[\s\S]*?(?:<\/environment_context>|$)/gi,'')
    .replace(/\b(?:sk-[\w-]{10,}|gh[pousr]_[\w-]+|github_pat_[\w-]+|bearer\s+\S+)/gi, '[已隐藏]')
    .replace(/(?:api[ _-]?key|token|password|secret|authorization|cookie|密钥|密码)["']?\s*[:=：]\s*.+/gi, '[已隐藏]')
    .trim();
  if (!request || /^(?:# Files mentioned by the user:|以下是上一段聊天的摘要|data:|<image\b)/i.test(request)) return '';
  const line = request.split(/\r?\n/)[0].replace(/^#{1,6}\s+/, '').replace(/\s+/g,' ').trim();
  return Array.from(line).slice(0,60).join('');
}

// Only save pending thread IDs across a renderer refresh, never prompts or
// titles. A manual rename or a native title always wins.
export function pendingTitles(storage) {
  const key = 'codexhost.model-providers.pending-titles.v1';
  const pending = new Set();
  const running = new Map();
  let manager, unsubscribe, lastId;
  try {
    const saved = JSON.parse(storage?.getItem(key) || '[]');
    if (Array.isArray(saved)) for (const id of saved.slice(-32)) {
      if (typeof id === 'string' && /^[a-z0-9][a-z0-9_:-]{0,99}$/i.test(id)) pending.add(id);
    }
  } catch {}
  function save() {
    try {
      if (pending.size) storage?.setItem(key, JSON.stringify([...pending]));
      else storage?.removeItem(key);
    } catch {}
  }
  function detach() {
    manager = null;
    lastId = null;
    try { unsubscribe?.(); } catch {}
    unsubscribe = undefined;
  }
  function forget(id) {
    if (!pending.delete(id)) return;
    save();
    if (!pending.size) detach();
  }
  async function resolve(id, source) {
    const {thread} = await source.sendRequest('thread/read', {threadId:id, includeTurns:false});
    if (manager !== source || !pending.has(id) || thread?.id !== id) return;
    if (thread.name !== blankTitle) return forget(id);
    const title = firstTitle(thread.preview);
    if (!title) return;
    if (title !== blankTitle) await source.sendRequest('thread/name/set', {threadId:id, name:title});
    forget(id);
  }
  function handle({method,params}) {
    const id = params?.threadId;
    if (!pending.has(id)) return;
    if (method === 'thread/name/updated') {
      if (params.threadName && params.threadName !== blankTitle) forget(id);
      return;
    }
    if (method === 'item/completed' && params.item?.type !== 'userMessage') return;
    // A start notification can precede the preview. Coalesce overlapping
    // events, then retry only when a later event arrives.
    if (running.has(id)) { running.set(id,true); return; }
    const source = manager;
    running.set(id,false);
    resolve(id, source).catch(()=>{}).finally(()=>{
      const again = running.get(id);
      running.delete(id);
      if (again && manager === source) handle({method:'retry',params:{threadId:id}});
    });
  }
  function bind(next, id) {
    if (!next || !pending.size) return;
    if (next !== manager) {
      detach();
      manager = next;
      try {
        unsubscribe = next.addNotificationCallback?.(
          ['turn/started','item/completed','turn/completed','thread/name/updated'], handle);
      } catch {} // Optional title notifications must not block navigation.
    }
    // Recover a missed notification on a renderer reload or return to a chat.
    if (id !== lastId && pending.has(id)) handle({method:'resume',params:{threadId:id}});
    lastId = id;
  }
  return {
    get waiting() { return pending.size > 0; },
    watch(id, source) {
      pending.add(id);
      if (pending.size > 32) pending.delete(pending.values().next().value);
      save();
      bind(source);
    },
    bind,
    dispose:detach,
  };
}
