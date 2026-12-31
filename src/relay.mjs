import {createServer} from 'node:http';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, lstat, open, rename, unlink} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';

const digest = value=>createHash('sha256').update(value).digest('hex');
const valid = id=>typeof id==='string' && /^[a-z0-9_-]{1,100}$/i.test(id);
const check = value=>{ if (!value) throw Error('Unavailable route'); };
const address='127.0.0.1';
const limit=64*1024*1024;

// Only the local CLI knows the relay key. A route is pinned to one thread,
// one model, and the exact saved gateway URL. Never persist message bodies.
export function createRelay({root,resolveGateway,readCatalog,fetch=globalThis.fetch}) {
  const dir=join(root,'model-provider-routes');
  const tokenPath=join(dir,'local.key');
  const file=id=>join(dir,digest(id)+'.json');
  let server,ready,token,port;
  async function read(path) {
    const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const st=await handle.stat();
      check(st.isFile() && st.uid===process.getuid() && st.nlink===1 && !(st.mode&0o077) && st.size<=4096);
      return await handle.readFile('utf8');
    } finally {await handle.close();}
  }
  async function write(path,value) {
    const tmp=path+'.'+randomUUID();
    const handle=await open(tmp,'wx',0o600);
    try {await handle.writeFile(value); await rename(tmp,path);}
    finally {await handle.close(); await unlink(tmp).catch(()=>{});}
  }
  async function route(id) {
    check(valid(id));
    const data=JSON.parse(await read(file(id)));
    check(valid(data.provider) && data.model && data.endpoint);
    return data;
  }
  function respond(res,status) {
    if (res.headersSent) return res.destroy();
    res.writeHead(status,{'content-type':'application/json'});
    res.end('{"error":{"message":"Model Providers: please reselect the model in this chat."}}');
  }
  async function handle(req,res) {
    if (req.headers.host!==address+':'+port || req.headers.origin ||
        req.headers.authorization!=='Bearer '+token) return respond(res,403);
    if(req.method==='GET' && /^\/v1\/models(?:\?client_version=[\w.+%-]+)?$/.test(req.url)) {
      const body=JSON.stringify(await readCatalog());
      res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
      return res.end(body);
    }
    if (req.method!=='POST'||!['/v1/responses','/v1/responses/compact'].includes(req.url)) return respond(res,404);
    const id=req.headers['thread-id'];
    check(req.headers['content-type']?.startsWith('application/json'));
    const selected=await route(id);
    const chunks=[];
    let length=0;
    for await (const chunk of req) {
      length+=chunk.length;
      if(length>limit)return respond(res,413);
      chunks.push(chunk);
    }
    const body=Buffer.concat(chunks,length);
    const parsed=JSON.parse(body.toString('utf8'));
    check(parsed.model===selected.model && !parsed.previous_response_id && !parsed.conversation);
    const {base,key}=await resolveGateway(selected.provider);
    check(digest(base)===selected.endpoint && JSON.stringify(await route(id))===JSON.stringify(selected));
    const params={authorization:'Bearer '+key,'content-type':'application/json'};
    for(const name of ['accept','openai-beta','originator','user-agent','x-client-request-id','session-id','thread-id',
      'x-codex-turn-metadata','x-codex-window-id','x-codex-exclude-stream-fields','x-codex-exclude','x-codex-beta-features']) {
      if(req.headers[name])params[name]=req.headers[name];
    }
    const stop=new AbortController();
    res.once('close',()=>stop.abort());
    if(res.destroyed)return;
    const upstream=await fetch(base.replace(/\/+$/,'')+req.url.slice(3),{
      method:'POST',body,headers:params,redirect:'error',signal:stop.signal,
    });
    if(!upstream.ok) {
      await upstream.body?.cancel();
      return respond(res,upstream.status);
    }
    res.writeHead(upstream.status,{'content-type':upstream.headers.get('content-type')||'text/event-stream','cache-control':'no-store'});
    await pipeline(Readable.fromWeb(upstream.body),res);
  }
  async function start(create) {
    if(create)await mkdir(dir,{recursive:true,mode:0o700});
    const st=await lstat(dir);
    check(st.isDirectory() && st.uid===process.getuid() && !(st.mode&0o077));
    const info=join(dir,'listener.json');
    try {
      port=JSON.parse(await read(info)).port;
      check(Number.isInteger(port)&&port>=1024&&port<=65535);
    } catch(e) {
      if (!create||e.code!=='ENOENT')throw e;
      port=0;
    }
    if (!port)await write(tokenPath,randomUUID()+randomUUID()+'\n');
    token=(await read(tokenPath)).trim();
    check(/^[a-f0-9-]{72}$/.test(token));
    server=createServer((req,res)=>handle(req,res).catch(()=>respond(res,400)));
    await new Promise((ok,fail)=>{
      server.once('error',fail);
      server.listen(port,address,ok);
    });
    server.unref();
    if (!port) {
      port=server.address().port;
      await write(info,JSON.stringify({port}));
    }
    return {base:'http://'+address+':'+port+'/v1',path:tokenPath};
  }
  function ensure(create) {
    return ready??=start(create).catch(err=>{server?.close();ready=null;throw err;});
  }
  async function dispatch(input) {
    try {
      const {action,threadId,provider,model,base}=input||{};
      if(action==='forget'){
        check(valid(threadId));
        await route(threadId);
        await unlink(file(threadId));
        return {ok:true};
      }
      if(action==='read'){
        const record=await route(threadId);
        return {provider:record.provider,model:record.model};
      }
      check(['prepare','select'].includes(action) && valid(provider) &&
        typeof model==='string' && /^[\w][\w.:/@+-]{0,190}$/.test(model));
      const gateway=await resolveGateway(provider).catch(()=>null);
      if (!gateway && action==='prepare')return {unsupported:true};
      check(gateway.base===base);
      const listener=await ensure(true);
      if(action==='prepare')return listener;
      check(valid(threadId));
      await write(file(threadId),JSON.stringify({provider,model,endpoint:digest(base)}));
      return {provider,model};
    } catch {return {ok:false,error:'无法确认该模型的本机连接，请重新选择。'};}
  }
  return {dispatch,restore:()=>ensure(false).catch(()=>{}),close:()=>server?.close()};
}
