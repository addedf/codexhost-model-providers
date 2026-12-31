// Use the same cached Desktop services as the home composer. Only look up the
// current window's local entry module after a user selects a model.
export async function desktopModules() {
  const entries = [...document.querySelectorAll('script[type="module"][src]')];
  const entry = entries.findLast(el => /^\/assets\/\d+\.[a-f0-9]{8,32}\.js$/.test(new URL(el.src).pathname));
  if (!entry) return;
  const url = new URL(entry.src);
  if (url.protocol !== location.protocol || url.host !== location.host || url.search || url.hash ||
      url.username || url.password) return;
  const catalog = window.__codexhostLoadedModulesV1;
  if (catalog && !catalog.urls?.includes(url.href)) return;
  const runtime = (await import(url.href)).__webpack_require__;
  return runtime?.c;
}

async function desktopServices() {
  const cache = await desktopModules();
  if (!cache) return;
  // Module IDs may change across desktop builds. Read already initialized
  // exports only, without running factories or loading other chunks.
  const module = cache.J3me ?? Object.values(cache).find(m => m?.exports && Object.hasOwn(m.exports, 'appServices'));
  return module?.exports?.appServices;
}

const absolute = path => typeof path === 'string' && path.startsWith('/') &&
  !path.includes('\0') && path.slice(1).split('/').every(part => part && part !== '.' && part !== '..');

export async function selectedProject(projectId, current) {
  const service = (await desktopServices())?.threadProjectAssignments;
  if (!current()) throw Error('project changed');
  const assignment = {projectKind:'local', projectId};
  const mapped = await service?.getThreadStartProjectId?.(assignment);
  if (mapped != null && (typeof mapped !== 'string' || !mapped.trim())) throw Error('invalid project');
  // Older hosts may keep project membership entirely on the desktop.
  return {
    projectId:mapped,
    recordProject:typeof service?.setAssignment === 'function'
      ? threadId => service.setAssignment({threadId, assignment}) : undefined,
  };
}

function standalone(services, {cwd, workspaceRoot, outputDirectory}) {
  const assignments = services?.threadProjectAssignments;
  if (typeof assignments?.updateProjectlessThread !== 'function' ||
      !absolute(workspaceRoot) || !absolute(cwd) || !cwd.startsWith(workspaceRoot + '/') ||
      (outputDirectory !== cwd && outputDirectory !== cwd + '/outputs')) {
    throw Error('invalid projectless workspace');
  }
  return {
    cwd, workspaceRoot,
    record: threadId => assignments.updateProjectlessThread({
      threadId, projectless:true, workspaceRoot, outputDirectory,
    }),
  };
}

export async function transferWorkspace(manager, threadId) {
  const chat = await manager.getConversation?.(threadId);
  if (chat?.workspaceKind !== 'projectless') return;
  if (chat.id !== threadId) throw Error('conversation changed');
  return standalone(await desktopServices(), {
    cwd:chat.cwd, workspaceRoot:chat.workspaceBrowserRoot,
    outputDirectory:chat.projectlessOutputDirectory ?? chat.cwd,
  });
}

export async function projectlessWorkspace(current) {
  const services = await desktopServices();
  if (!services?.projectlessThreads?.createPaths || !current()) throw Error('projectless workspace unavailable');
  const handle = services.projectlessThreads.createPaths({hostId:'local', prompt:null});
  try {
    return standalone(services, await handle.wait());
  } finally {
    handle[Symbol.dispose]?.();
  }
}
