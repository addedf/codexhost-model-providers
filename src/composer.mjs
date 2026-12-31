// The host's last prewarmed directory is shared across drafts. Only use the
// active composer's committed execution settings. Never write to React state.
export function* committedParents(element) {
  const key = Object.keys(element).find(k => k.startsWith('__reactFiber$'));
  if (!key) return;
  const path = [];
  for (let node = element[key]; node; node = node.return) {
    if (path.length === 512) return;
    path.push(node);
  }
  const current = path.at(-1)?.stateNode?.current;
  if (!current) return;
  // An element can retain its old Fiber through a rerender. Resolve the
  // committed branch from the root, including partially reused children.
  const committed = [current];
  let budget = 8192;
  for (let i = path.length - 2; i >= 0; --i) {
    let child = committed.at(-1).child;
    while (child && child !== path[i] && child !== path[i].alternate) {
      if (--budget === 0) return;
      child = child.sibling;
    }
    if (!child) return;
    committed.push(child);
  }
  for (const node of committed.reverse()) yield node.memoizedProps;
}

export function composerState(element) {
  let draft = false;
  for (const props of committedParents(element)) {
    const input = props?.input;
    if (input?.view?.hasVisibleAttachments || input?.status?.hasPendingAttachmentContent ||
        input?.status?.hasText) draft = true;
    const modes = props?.commands?.modes;
    if (!modes) continue;
    const cwd = modes.currentLocalExecutionCwd;
    const local = modes.composerMode === 'local' && modes.currentLocalExecutionHostId === 'local';
    // Desktop uses "~" for a local chat outside a project. It is a marker,
    // never a path to expand. "/" and missing metadata are not that mode.
    const standalone = cwd === '~' && modes.isOnThisComputer !== false &&
      (modes.resolvedCwd == null || modes.resolvedCwd === cwd);
    // This is the project selected by this composer. A path alone does not
    // identify a project, and the desktop ID need not be the server ID.
    const project = props.chrome?.banners?.props?.executorInstructionsContext?.project;
    const path = typeof cwd === 'string' && /^\/[^/]/.test(cwd) && !cwd.includes('\0');
    const projectId = local && path && modes.isOnThisComputer !== false &&
      project?.type === 'local' && typeof project.projectId === 'string' && project.projectId;
    return {
      local, draft, id:props.conversationId ?? null,
      ...(projectId ? {projectId} : {}),
      cwd:local && (standalone || path) ? cwd : null,
    };
  }
  return {draft};
}
