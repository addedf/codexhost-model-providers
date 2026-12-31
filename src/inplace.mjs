import {applySelection,readThread} from './selection.mjs';

export const routerId='chdm_local_router';
const check=ok=>{if(!ok)throw Error('route unavailable');};
const transport=(target,provider)=>({...target,provider});
const display=(thread,target)=>({...thread,modelProvider:target.provider});
const idle=t=>!t.ephemeral && !t.forkedFromId && !t.parentThreadId && !t.attachedToThreadId &&
  (t.status?.type??t.status)==='idle';
const same=(a,b)=>['id','path','createdAt','cwd','projectId','modelProvider'].every(k=>a[k]===b[k]);

export function inPlace(api) {
  // Desktop validates the payload before serialization. Reads have no target.
  const readRoute=threadId=>api.backend.invoke('routing',{action:'read',threadId});
  const withTarget=(action,threadId,{provider,base,model})=>
    api.backend.invoke('routing',{action,threadId,provider,base,model});
  async function prepare(target) {
    const connection=await withTarget('prepare',null,target);
    if (connection?.unsupported) return null;
    check(/^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(connection?.base) &&
      /^\/[^\0\n]+\/model-provider-routes\/local\.key$/.test(connection?.path));
    return {name:'Model Providers (Local)',base_url:connection.base,wire_api:'responses',
      requires_openai_auth:false,auth:{command:'/bin/cat',args:[connection.path]}};
  }
  async function select(threadId,target) {
    const result=await withTarget('select',threadId,target);
    check(result?.provider===target.provider && result.model===target.model);
  }
  async function view(thread) {
    if (!thread || !routed(thread))return thread;
    const route=await readRoute(thread.id);
    return route?.provider && route.model===thread.model ? display(thread,route) : thread;
  }
  function routed(thread) {
    return thread?.modelProvider===routerId;
  }

  // Register a separate non-default transport. Never edit a real provider,
  // copy its authorization settings, or change the global default.
  async function register(ask,definition,current) {
    const find=async()=> (await ask('modelProvider/list',{})).data.find(p=>p.id===routerId);
    const matches=p=>p?.baseUrl===definition.base_url && p.name===definition.name;
    const existing=await find();
    if (existing) {check(matches(existing));return;}
    const {version}=await ask('config/batchWrite',{edits:[],reloadUserConfig:false});
    check(version && !(await find()) && current());
    const result=await ask('config/batchWrite',{expectedVersion:version,reloadUserConfig:true,
      edits:[{keyPath:'model_providers.'+routerId,mergeStrategy:'replace',value:definition}]});
    check(result.status==='ok' && matches(await find()));
  }
  // Only use the backend for profiles whose key files it owns. A stock
  // account or externally managed credentials stay on the stock path.
  async function newChat(ask,target,current) {
    if (target.provider==='openai' || !api.backend?.invoke)return;
    const definition=await prepare(target);
    if (!definition)return;
    await register(ask,definition,current);
    return {target:transport(target,routerId),bind:id=>select(id,target)};
  }
  async function switchModel({thread,target,current,ask}) {
    check(routed(thread) && current() && idle(thread));
    const latest=await readThread(ask,thread.id);
    check(current() && idle(latest) && same(thread,latest) && latest.model===thread.model);
    const next=await applySelection(ask,latest,transport(target,routerId),current);
    check(idle(next)&&same(thread,next));
    // The relay rejects a different model until the route commit completes.
    try {
      await select(thread.id,target);
    } catch (error) {
      // An IPC timeout may have happened after the atomic write. Read back
      // the binding instead of retrying or sending through a fallback.
      const saved=await readRoute(thread.id);
      if (saved?.provider!==target.provider || saved.model!==target.model) throw error;
    }
    return display(next,target);
  }
  return {newChat,view,switchModel,routed};
}
