// All calls use the existing local desktop connection. Never post a turn,
// edit global defaults, or fall back to the account on a gateway failure.
export function matchesSelection(thread, target, id) {
  return thread?.id === id && thread.modelProvider === target.provider &&
    thread.model === target.model && (!target.effort || thread.reasoningEffort === target.effort);
}

export async function readThread(ask, threadId) {
  const result = await ask('thread/read', {threadId, includeTurns:false});
  if (result?.thread?.id !== threadId) throw Error('thread changed');
  return result.thread;
}

export async function openSelection({ask, target, threadId, cwd, current, open}) {
  const {provider, model, effort} = target;
  if (!current()) throw Error('context changed');
  if (threadId) {
    const thread = await readThread(ask, threadId);
    if (thread.modelProvider !== provider || thread.status?.type === 'active' ||
        thread.status === 'active' || !current()) throw Error('thread changed or busy');
    await ask('thread/settings/update', {threadId, model, effort});
    const updated = await readThread(ask, threadId);
    if (!matchesSelection(updated, target, threadId)) throw Error('settings mismatch');
    return updated;
  }
  if (!cwd || !cwd.startsWith('/') || cwd === '/') throw Error('no active project');
  const config = {model_provider:provider, model, review_model:model};
  if (effort) config.model_reasoning_effort = effort;
  const created = await ask('thread/start', {
    modelProvider:provider, model, config, cwd,
    allowProviderModelFallback:false, ephemeral:false,
  });
  const id = created?.thread?.id;
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_:-]*$/i.test(id) ||
      created.modelProvider !== provider || created.thread.modelProvider !== provider ||
      created.model !== model || (created.thread.model != null && created.thread.model !== model) ||
      created.thread.cwd !== cwd || !current())
    throw Error('created thread mismatch');
  // Empty threads have no rollout yet. Naming persists the selected provider
  // before Desktop opens the thread. No fake user message or automatic retry.
  await ask('thread/name/set', {threadId:id, name:target.displayName.slice(0,120)});
  // A newly created empty thread can otherwise revert on cold resume.
  await ask('thread/settings/update', {threadId:id, model, effort});
  const thread = await readThread(ask,id);
  if (!matchesSelection(thread,target,id) || !current()) throw Error('thread mismatch');
  await open(id);
  return thread;
}
