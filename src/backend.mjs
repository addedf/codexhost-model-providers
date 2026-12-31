import {createRelay} from './relay.mjs';
import {modelMetadata} from './model-metadata.mjs';
import {contextCapabilities} from './context.mjs';
import { parse } from 'smol-toml';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, mkdir, lstat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
const TIMEOUT_MS = 6500;
// Host 0.66 terminates the entire worker after 10 s. Leave time for IPC
// even if a saved key requires a slow config lookup before the network call.
const DISCOVERY_BUDGET_MS = 8500;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_MODELS = 300;
const EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const EFFORT_LISTS = [
  'supported_reasoning_efforts', 'supportedReasoningEfforts', 'supported_reasoning_levels', 'supportedReasoningLevels',
  'reasoning_efforts', 'reasoningEfforts', 'reasoning_levels', 'reasoningLevels',
];
const failure = error => ({ ok: false, error });
const badUrl = () => failure('请填写完整的 HTTPS 基础地址，去掉账号、密码、查询参数和片段。');
const badKey = () => failure('请填写有效的 API Key，限 1900 个可见 ASCII 字符，不能包含空格或换行。');

function modelsEndpoint(value, key) {
  if (typeof value !== 'string' || value.length > 2048 || !/^https:\/\/[^/]/i.test(value)
      || /[\s\x00-\x1f\x7f\\?#]/.test(value) || value.split('/')[2].includes('@')) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null;
    const decoded = decodeURIComponent(url.href);
    if (/sk-[\w-]{12,}/i.test(decoded) || (typeof key === 'string' && key.length >= 8 && decoded.includes(key))) return null;
    url.pathname = url.pathname.replace(/\/+$/, '') + '/models';
    return url.href;
  } catch {
    return null;
  }
}

const validKey = key => typeof key === 'string' && /^[!-~]{1,1900}$/.test(key);

// The parser is bundled. Read only this process's local Codex configuration,
// never execute any command from the file and never return its raw contents.
async function readConfig(root) {
  const file = join(root, 'config.toml');
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let document;
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.size > 4 * 1024 * 1024 || st.uid !== process.getuid()) throw Error('config');
    document = parse(new TextDecoder('utf-8', {fatal:true}).decode(await handle.readFile()));
  } finally { await handle.close(); }
  return document;
}
async function providerRecord(root, id, ...references) {
  const document=await readConfig(root);
  const encoded = JSON.stringify(document, (_, x) => typeof x === 'bigint' ? String(x) : x);
  const count = path => path ? encoded.split(JSON.stringify(path).slice(1,-1)).length - 1 : 0;
  const refs = references.length ? {
    stagedInUse: count(references[0]) > 0, previousInUse: count(references[1]) > 0,
  } : null;
  const providers = document.model_providers ?? {};
  if (!Object.hasOwn(providers, id)) return refs;
  const target = providers[id], auth = target.auth ?? {};
  const args = auth.args;
  const path = auth.command === '/bin/cat' && Array.isArray(args) && args.length === 1 &&
    typeof args[0] === 'string' ? args[0] : null;
  const fixed = target.http_headers ?? {}, dynamic = target.env_http_headers ?? {};
  const metadata = new Set(['user-agent','accept','content-type','openai-beta']);
  return {
    ...refs, base:target.base_url, path, shared:!!path && count(path) !== 1,
    mixed:Object.keys(auth).some(k => !['command','args'].includes(k)) ||
      Object.keys(dynamic).length > 0 ||
      Object.keys(fixed).some(k => !metadata.has(k.toLowerCase())) ||
      Object.hasOwn(target,'env_key') || Object.hasOwn(target,'experimental_bearer_token'),
    blocked:!!target.requires_openai_auth ||
      [...Object.keys(fixed), ...Object.keys(dynamic)].some(k => k.toLowerCase() === 'authorization'),
    external:!!(Object.keys(auth).length || target.env_key || target.experimental_bearer_token),
  };
}
const localId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,90}$/.test(id) &&
  !/^(?:openai|codex|codexhost|codex_vscode_copilot|__proto__|prototype|constructor)$/i.test(id) &&
  (!/^chdm_/i.test(id) || /^chdm_[0-9a-f]{16}$/.test(id));
const ownedId = id => /^chdm_[a-f0-9]{16}$/.test(id);
const inaccessible = () => failure('无法核对本机配置。请确认 ~/.codex/config.toml 可读且 TOML 格式正确。');
const moved = () => failure('供应商或地址发生变化，请返回列表刷新后再试。');
const badStorage = () => failure('本地密钥文件不可用。请检查文件权限，或重新填写密钥并保存。');
const cannotView = () => failure('只能查看由此插件保存、且当前供应商独享的本地密钥。');
const uuidFile = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.key$/;
function localFiles(root) {
  const parent = join(root, 'model-provider-keys');
  function prefix(id, endpoint) {
    const tag = createHash('sha256').update(JSON.stringify([id, endpoint])).digest('hex');
    return join(parent, tag + '-');
  }
  function owns(file, id, endpoint) {
    const start = prefix(id, endpoint);
    return typeof file === 'string' && file.startsWith(start) && uuidFile.test(file.slice(start.length));
  }
  async function checkDirectory(create) {
    if (create) {
      try { await mkdir(parent, { mode: 0o700 }); }
      catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    const dir = await lstat(parent);
    if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o077)) throw Error('directory');
  }
  async function inspect(file, read) {
    await checkDirectory(false);
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = await handle.stat();
      if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid() || (st.mode & 0o077) ||
          st.size > 1901 || st.size === 0) throw Error('file');
      if (!read) return;
      const key = (await handle.readFile('utf8')).replace(/\n$/, '');
      if (!validKey(key)) throw Error('key');
      return key;
    } finally { await handle.close(); }
  }
  async function stage(id, endpoint, key) {
    await checkDirectory(true);
    // Codex caches command output. A fresh path also distinguishes rotations.
    const file = prefix(id, endpoint) + randomUUID() + '.key';
    const handle = await open(file, 'wx', 0o600);
    try {
      await handle.writeFile(key + '\n', 'utf8');
      await handle.sync();
    } catch (e) {
      await unlink(file).catch(()=>{});
      throw e;
    } finally { await handle.close(); }
    return file;
  }
  return { owns, stage, inspect, parent };
}

function readEffort(value) {
  const level = typeof value === 'string' ? value : value?.reasoningEffort ?? value?.reasoning_effort ?? value?.effort;
  return EFFORTS.has(level) ? level : undefined;
}

// A model name, a default or a generic reasoning flag does not establish a list.
// Never forward arbitrary gateway metadata, descriptions or instructions.
function readCapability(row, id, key) {
  let declared = false;
  for (const name of EFFORT_LISTS) {
    if (!Array.isArray(row[name])) continue;
    declared = true;
    const levels = new Set();
    for (const entry of row[name]) {
      const level = readEffort(entry);
      if (level && level !== key) levels.add(level);
    }
    if (!levels.size) continue;
    const preferred = readEffort(row.default_reasoning_effort ?? row.defaultReasoningEffort
      ?? row.default_reasoning_level ?? row.defaultReasoningLevel);
    return { id, levels: [...levels], ...(levels.has(preferred) ? { preferred } : {}) };
  }
  // Empty and unrecognized declarations forbid guessing based on the slug.
  if (declared) return { id, levels: [] };
}

function extractCatalog(payload, key) {
  const rows = Array.isArray(payload?.data) ? payload.data : payload?.models;
  if (!Array.isArray(rows)) return { models: [] };
  const catalog = new Map();
  for (const row of rows) {
    const id = typeof row === 'string' ? row : row?.id ?? row?.slug;
    if (typeof id !== 'string' || !/^[\w][\w.:/@+-]{0,190}$/.test(id)
        || /^(?:codexhost\/|codex\/|chdm-[^/]+\/|sk-|https?:|auto$)/i.test(id)
        || (key && id.includes(key))) continue;
    // A later duplicate can fill missing metadata, never widen an explicit list.
    const previous=catalog.get(id);
    if (typeof row === 'string') {
      if(!catalog.has(id))catalog.set(id,undefined);
    } else {
      const extra=contextCapabilities(row);
      if(String(extra.contextWindow)===key)delete extra.contextWindow;
      const profile={...extra,...readCapability(row,id,key),...previous};
      catalog.set(id,Object.keys(profile).length?{id,...profile}:undefined);
    }
    if (catalog.size === MAX_MODELS) break;
  }
  const models = [...catalog.keys()];
  const capabilities = [...catalog.values()].filter(Boolean);
  return capabilities.length ? { models, capabilities } : { models };
}

// Only the backend can resolve a configured reference. Never accept a path,
// command, environment variable name or alternate key directory from the UI.
export function createHandlers({
  fetch = globalThis.fetch, root = resolve(process.env.CODEX_HOME || join(homedir(), '.codex')),
  provider = providerRecord, readSettings,
} = {}) {
  const files = localFiles(root);
  const pending = new Map();
  async function binding(input) {
    const {providerId, baseUrl} = input ?? {};
    if (!localId(providerId)) return failure('提供商标识无效，不能在此管理密钥。');
    const endpoint = modelsEndpoint(baseUrl);
    if (!endpoint) return badUrl();
    let cfg;
    try { cfg = await provider(root, providerId); }
    catch (error) {
      // A new CLI profile can have no config until its first provider write.
      // Never infer the absence of a binding during reads or key cleanup.
      if (error?.code !== 'ENOENT' || input.newProvider !== true || !ownedId(providerId))
        return inaccessible();
    }
    if (input.newProvider === true) {
      if (cfg || !ownedId(providerId)) return moved();
      return { mode: 'new', endpoint };
    }
    if (!cfg || modelsEndpoint(cfg.base) !== endpoint) return moved();
    if (cfg.blocked) return failure('此供应商使用账号或自定义认证头，不能直接替换为本地密钥。');
    if (files.owns(cfg.path, providerId, endpoint))
      return { mode: 'local', endpoint, path: cfg.path, shared: cfg.shared, mixed: cfg.mixed };
    if (typeof cfg.path === 'string' && dirname(cfg.path) === files.parent)
      return { mode: 'mismatch', endpoint };
    return { mode: cfg.external ? 'external' : 'none', endpoint };
  }
  // Recheck the binding and contents on each call. Only the revealKey handler
  // can request plaintext. Never accept that decision as an RPC parameter.
  async function viewKey(input, reveal) {
    if (input?.newProvider) return moved();
    const b = await binding(input);
    if (!b.mode) return b;
    if (b.mode !== 'local') return reveal ? cannotView() : { mode: b.mode };
    if (b.shared || b.mixed) return cannotView();
    let apiKey;
    try { apiKey = await files.inspect(b.path, true); } catch { return badStorage(); }
    if (reveal) return { apiKey };
    const suffix = apiKey.length >= 12 && /[a-zA-Z0-9]{4}$/.test(apiKey) ? apiKey.slice(-4) : '';
    return { mode: 'local', masked: '••••••••••••' + suffix };
  }
  async function keyStatus(input) {
    return viewKey(input, false);
  }
  async function revealKey(input) {
    if (Object.keys(input ?? {}).some(name => name !== 'providerId' && name !== 'baseUrl')) return cannotView();
    return viewKey(input, true);
  }
  async function saveKey(input) {
    const { providerId,baseUrl,apiKey } = input ?? {};
    if (!localId(providerId)) return failure('提供商标识无效，不能在此管理密钥。');
    if (!modelsEndpoint(baseUrl,apiKey)) return badUrl();
    if (!validKey(apiKey)) return badKey();
    const b = await binding(input);
    if (!b.mode) return b;
    if (pending.size >= 16) return failure('待确认的密钥过多，请重新打开增强模式后核对。');
    try {
      const path = await files.stage(providerId,b.endpoint,apiKey);
      const ticket = randomUUID();
      pending.set(ticket,{providerId,baseUrl,path,previous:!b.shared && b.path});
      return {path,ticket};
    } catch { return failure('写入本地密钥失败，请检查 ~/.codex/model-provider-keys 的权限和磁盘空间。'); }
  }
  async function finishKey(input) {
    const record = pending.get(input?.ticket);
    if (!record) return failure('无法确认密钥保存状态，请返回列表重新打开供应商。');
    // Check what the CLI actually committed, including a lost RPC response.
    const {providerId,path,previous} = record;
    let cfg;
    try { cfg = await provider(root,providerId,path,previous||''); }
    catch { return inaccessible(); }
    pending.delete(input.ticket);
    const saved = cfg?.path === path && modelsEndpoint(cfg.base) === modelsEndpoint(record.baseUrl);
    if (cfg?.path === path && !saved) return moved();
    const obsolete = saved ? previous : path;
    if (obsolete && !(saved ? cfg?.previousInUse : cfg?.stagedInUse)) {
      try {
        await files.inspect(obsolete,false);
        await unlink(obsolete);
      } catch { return {saved,cleanup:false}; }
    }
    return {saved};
  }
  async function discover(input) {
    const started = performance.now();
    let { baseUrl, apiKey = '' } = input ?? {};
    if (input?.useSaved === true) {
      const b = await binding({...input,newProvider:false});
      if (!b.mode) return b;
      if (b.mode === 'local') {
        try { apiKey = await files.inspect(b.path,true); }
        catch { return badStorage(); }
      } else if (b.mode === 'none') apiKey = '';
      else return failure('请先输入一次 API 密钥。保存后，获取模型与聊天会共用本地密钥。');
    }
    const url = modelsEndpoint(baseUrl, apiKey);
    if (!url) return badUrl();
    if (apiKey !== '' && !validKey(apiKey)) return badKey();
    const remaining = Math.floor(DISCOVERY_BUDGET_MS - (performance.now() - started));
    if (remaining <= 0) return failure('读取本地配置超时，尚未查询网关。请稍后重试。');
    const signal = AbortSignal.timeout(Math.min(TIMEOUT_MS, remaining));
    const tooLarge = () => failure('模型目录超过 2 MiB，请手动填写模型 ID。');
    try {
      const response = await fetch(url, {
        method: 'GET', redirect: 'manual', credentials: 'omit', cache: 'no-store', signal,
        headers: { Accept: 'application/json', ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}) },
      });
      if (!response.ok || response.redirected || Number(response.headers.get('content-length')) > MAX_BYTES) {
        // Never relay error pages, credentials or upstream diagnostics to the UI.
        void response.body?.cancel().catch(() => {});
        if (response.redirected || (response.status >= 300 && response.status < 400))
          return failure('网关要求跳转，已停止请求。请填写最终 HTTPS 基础地址。');
        if (response.status === 401 || response.status === 403)
          return failure('网关拒绝访问（HTTP ' + response.status + '），请检查 API 密钥和模型目录权限。');
        if (response.status === 429) {
          const wait = response.headers.get('retry-after');
          const retry = /^[1-9]\d{0,4}$/.test(wait) ? wait + ' 秒后' : '稍后';
          return failure('网关限制了模型列表请求（HTTP 429）。请' + retry + '再试，或手动添加已知的模型 ID。');
        }
        if (response.status === 404)
          return failure('网关没有找到模型目录（HTTP 404）。请检查基础地址，或手动添加模型 ID。');
        if (!response.ok) return failure('网关未能返回模型目录（HTTP ' + response.status + '），请稍后重试或手动填写模型 ID。');
        return tooLarge();
      }
      const parts = [];
      let bytes = 0;
      for await (const part of response.body) {
        bytes += part.byteLength;
        if (bytes > MAX_BYTES) return tooLarge();
        parts.push(part);
      }
      const catalog = extractCatalog(JSON.parse(Buffer.concat(parts, bytes).toString('utf8')), apiKey);
      return catalog.models.length ? catalog : failure('目录中没有有效的模型 ID，请手动填写。');
    } catch (error) {
      if (/^(?:CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|ERR_TLS_CERT_)/.test(error?.cause?.code))
        return failure('HTTPS 证书校验失败，请核对网关域名和证书链。');
      return failure(signal.aborted ? '查询模型目录超时，请稍后再试。' : '查询失败，请检查 HTTPS 地址、网络和模型目录格式。');
    }
  }
  async function resolveGateway(id) {
    if (!localId(id)) throw Error('provider');
    const cfg=await provider(root,id);
    const endpoint=modelsEndpoint(cfg?.base);
    if (!endpoint || cfg.shared || cfg.mixed || cfg.blocked || !files.owns(cfg.path,id,endpoint))
      throw Error('binding');
    return {base:cfg.base,key:await files.inspect(cfg.path,true)};
  }
  async function readCatalog() {
    const [settings,config]=await Promise.all([readSettings(),readConfig(root)]);
    const saved=JSON.parse(settings.pickerV1);
    if(saved?.version!==1||!Array.isArray(saved.rules))throw Error('settings');
    const data=[];
    for(const [id,value] of Object.entries(config.model_providers??{})) {
      if(!localId(id))continue;
      const baseUrl=value.base_url, endpoint=modelsEndpoint(baseUrl);
      if(!endpoint || value.auth?.command!=='/bin/cat' || value.auth.args?.length!==1 ||
          !files.owns(value.auth.args[0],id,endpoint))continue;
      data.push({id,name:value.name,baseUrl,settings:{type:'customGateway'}});
    }
    return modelMetadata(data,saved.rules);
  }
  const relay=createRelay({root,resolveGateway,readCatalog,fetch});
  return { keyStatus, revealKey, saveKey, finishKey, discover, routing:relay.dispatch, restore:relay.restore };
}

export function activate(ctx) {
  const {restore,...handlers}=createHandlers({readSettings:()=>ctx.readSettings()});
  void restore();
  for (const [name,handler] of Object.entries(handlers)) ctx.handle(name, handler);
}
