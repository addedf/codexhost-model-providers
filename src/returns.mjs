import {applySelection, readThread} from './selection.mjs';

// Only remember explicit handoffs in this window. Never search by directory,
// title or provider alone, and never keep message content or create DB edges.
export function returnRoutes() {
  const groups = new Set();
  const find = id => {
    for (const group of groups) {
      for (const entry of group.values()) if (entry.id === id) return group;
    }
  };
  const eligible = t => t?.ephemeral === false && t.path?.includes('/sessions/') &&
    !t.archived && !t.forkedFromId && !t.parentThreadId && !t.attachedToThreadId &&
    (t.status?.type ?? t.status) === 'idle';
  const samePlace = (a,b) => a.cwd === b.cwd && (a.projectId ?? null) === (b.projectId ?? null);
  const matches = (t,entry) => eligible(t) && entry && t.id === entry.id &&
    t.modelProvider === entry.provider && t.path === entry.path && t.createdAt === entry.createdAt &&
    samePlace(t,entry);
  const entry = ({id,modelProvider:provider,path,createdAt,cwd,projectId},base) =>
    ({id,provider,path,createdAt,cwd,projectId,base});

  function link(from,to,source,target,workspace) {
    if (!eligible(from) || !eligible(to) || !samePlace(from,to) ||
        from.modelProvider !== source.id || to.modelProvider !== target.provider ||
        !source.base || !target.base || from.id === to.id) return;
    let group = find(from.id);
    const root = workspace?.workspaceRoot;
    if (group) {
      const old = group.get(source.id);
      // Explicitly creating another chat for an existing destination starts
      // a separate pair. The displaced chat cannot jump into the new pair.
      if (!matches(from,old) || old.base !== source.base || old.root !== root || group.has(target.provider)) {
        group.delete(source.id);
        if (group.size < 2) groups.delete(group);
        group = null;
      }
    }
    group ??= new Map();
    group.set(source.id,{...entry(from,source.base),root});
    group.set(target.provider,{...entry(to,target.base),root});
    groups.delete(group);
    groups.add(group);
    if (groups.size > 32) groups.delete(groups.values().next().value);
  }

  async function preview({threadId,source,target,workspace,ask,current,checkTarget}) {
    const group = find(threadId);
    const from = group?.get(source.id), to = group?.get(target.provider);
    if (!from || !to || from.id !== threadId || from.id === to.id ||
        from.base !== source.base || to.base !== target.base || from.root !== workspace?.workspaceRoot) return;
    const verify = async () => {
      const [a,b] = await Promise.all([readThread(ask,from.id),readThread(ask,to.id)]);
      if (!current() || find(threadId) !== group || group.get(to.provider) !== to ||
          !matches(a,from) || !matches(b,to)) throw Error('return route changed');
      return b;
    };
    const shown = await verify().catch(()=>null);
    if (!shown) return;
    const unchanged = t => matches(t,to) && t.name === shown.name && t.updatedAt === shown.updatedAt &&
      t.model === shown.model && t.reasoningEffort === shown.reasoningEffort;
    return {
      title:shown.name || '新聊天',
      async select() {
        if (!current() || !(await checkTarget())) throw Error('destination changed');
        const thread = await verify();
        if (!unchanged(thread)) throw Error('chat changed');
        const updated = await applySelection(ask,thread,target,current);
        if (!current() || !matches(updated,to)) throw Error('return failed');
        return to.id;
      },
    };
  }
  return {link,preview,clear:()=>groups.clear()};
}
