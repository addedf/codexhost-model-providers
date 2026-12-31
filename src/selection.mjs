import {blankTitle} from './titles.mjs';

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

// The desktop indexes thread/started before the server saves any history.
// Only an owned, freshly created empty chat can be rolled back. Do not touch
// the source chat, a late user edit, a running turn, or an unverified ID.
const untouched = thread => !thread.forkedFromId && !thread.attachedToThreadId &&
  !thread.parentThreadId && !thread.preview && !thread.turns?.length &&
  (thread.status?.type ?? thread.status ?? 'idle') === 'idle';

async function archiveUnused(ask, fresh) {
  if (!fresh.path || !fresh.createdAt || fresh.ephemeral !== false ||
      fresh.preview !== '' || fresh.name != null || !untouched(fresh)) return;
  const {thread} = await ask('thread/read', {threadId:fresh.id, includeTurns:true});
  if (!thread || !['id','path','createdAt','cwd','modelProvider','projectId','model'].every(k=>thread[k]===fresh[k]) ||
      thread.ephemeral !== false || thread.preview !== '' || !Array.isArray(thread.turns) ||
      (thread.status?.type ?? thread.status) !== 'idle' || !untouched(thread) ||
      (thread.name != null && thread.name !== blankTitle)) return;
  await ask('thread/archive', {threadId:fresh.id});
}

// Only called after the thread/start response and workspace have been verified.
// Persist before checking for navigation or new input that occurred during start.
// The rollback window ends before opening the chat or injecting a summary.
export async function prepareNewChat(ask, fresh, prepare) {
  if (fresh.name || !untouched(fresh)) throw Error('unexpected nonempty chat');
  try {
    await ask('thread/name/set', {threadId:fresh.id, name:blankTitle});
    return await prepare();
  } catch (error) {
    // A cleanup failure must not cause a second start or replace the original error.
    await archiveUnused(ask,fresh).catch(()=>{});
    throw error;
  }
}

export async function applySelection(ask, thread, target, current) {
  const {id:threadId} = thread;
  if (thread.modelProvider !== target.provider || (thread.status?.type ?? thread.status) === 'active' ||
      !current()) throw Error('thread changed or busy');
  if (matchesSelection(thread,target,threadId)) return thread;
  await ask('thread/settings/update', {threadId, model:target.model, effort:target.effort});
  const updated = await readThread(ask, threadId);
  if (!matchesSelection(updated, target, threadId)) throw Error('settings mismatch');
  return updated;
}

export async function openSelection({ask, target, threadId, cwd, workspace, projectId, recordProject, current, bind, stageDraft, open}) {
  const {provider, model, effort} = target;
  if (!current()) throw Error('context changed');
  if (threadId) {
    const thread = await readThread(ask, threadId);
    return applySelection(ask, thread, target, current);
  }
  const standalone = cwd === '~';
  if (standalone !== !!workspace || (standalone && (projectId || recordProject)))
    throw Error('missing or unexpected projectless workspace');
  const path = standalone ? workspace.cwd : cwd;
  if (typeof path !== 'string' || !/^\/[^/]/.test(path) || path.includes('\0')) throw Error('invalid project path');
  const sameWorkspace = t => t?.cwd === path &&
    (standalone ? t.projectId == null : !projectId || t.projectId === projectId);
  const config = {model_provider:provider, model, review_model:model};
  if (effort) config.model_reasoning_effort = effort;
  const created = await ask('thread/start', {
    modelProvider:provider, model, config, cwd:path,
    ...(projectId ? {projectId} : {}),
    ...(standalone ? {runtimeWorkspaceRoots:[workspace.workspaceRoot]} : {}),
    allowProviderModelFallback:false, ephemeral:false,
  });
  const id = created?.thread?.id;
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_:-]*$/i.test(id) ||
      created.modelProvider !== provider || created.thread.modelProvider !== provider ||
      created.model !== model || (created.thread.model != null && created.thread.model !== model) ||
      !sameWorkspace(created.thread) || (standalone && (created.runtimeWorkspaceRoots?.length !== 1 ||
        created.runtimeWorkspaceRoots[0] !== workspace.workspaceRoot)))
    throw Error('created thread mismatch');
  const thread = await prepareNewChat(ask, created.thread, async () => {
    if (!current()) throw Error('context changed');
    // A newly created empty thread can otherwise revert on cold resume.
    await ask('thread/settings/update', {threadId:id, model, effort});
    const saved = await readThread(ask,id);
    if (!matchesSelection(saved,target,id) || !sameWorkspace(saved) || !current()) throw Error('thread mismatch');
    if (bind) {
      await bind(id);
      if (!current()) throw Error('context changed');
    }
    const record = standalone ? workspace.record : recordProject;
    if (record) {
      await record(id);
      if (!current()) throw Error('context changed');
    }
    // A failed draft handoff must leave the original composer open and
    // follow the same empty-thread rollback as other interrupted starts.
    stageDraft?.(id);
    return saved;
  });
  await open(id);
  return thread;
}
