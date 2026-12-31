// End-to-end local RPC test. No model turns, online services or user data.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createServer } from 'node:https';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const app = process.env.CODEXHOST_APP || resolve(dirname(process.execPath), '../lib/node_modules/@codexhost/cli-darwin-arm64/app');
const distribution = join(app, 'codexhost-distribution.json');
const version = existsSync(distribution) && JSON.parse(readFileSync(distribution, 'utf8')).version;
const host = [
  {
    version: '0.66.0', engine: 'host-chunk-PFSM4JPX.mjs', engineExport: 'k',
    digest: 'da39d746b7507c47730789dd71db7caf2711336d56f523071a3ceaa4494af0d2',
    rendererDigest: '9a22fe18a0f6cc14f5b0647623f7a28aa8df35f175f9b8cb2f5372f89fc5530b',
  },
  {
    version: '0.68.0', engine: 'host-chunk-N7OOTEHS.mjs', engineExport: 'm',
    digest: 'c4dba858791468e682cd669b03dce445c2dacd61a9924900a521f31740895e26',
    rendererDigest: 'e7bfe6ed35fa5770a108ec83078eabee5fdce4a62aad3bb167bda5793bb80380',
  },
  {
    version: '0.69.0', engine: 'host-chunk-DZNAWMCF.mjs', engineExport: 'm',
    digest: '38306610d40c780f8a3f6539cce6ea7d3d20b413e7df6dc7d43b53ced60cbcab',
    rendererDigest: 'f1bc38fd65666a0241e7808a7713612814f3ff3efb49f20bad830ca94a619bd0',
  },
  {
    version: '0.70.0', engine: 'host-chunk-QAGM4YZU.mjs', engineExport: 'm',
    digest: 'a1ee370d4d9e4681674655f1b7a052694eb6b91677acb57c4f348ac83182717f',
    rendererDigest: '4fa20df8637f72a72bd481195a21625cfaf4cd90901990448e633a9a5f76a0d5',
  },
].find(entry => entry.version === version);
assert.ok(host, 'Set CODEXHOST_APP to the original CodexHost 0.66.0, 0.68.0, 0.69.0 or 0.70.0 app directory.');
export const rendererDigest = host.rendererDigest;
const sandbox = '/usr/bin/sandbox-exec';
const cli = resolve(process.env.CODEX_CLI || '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex');

function prepare(root) {
  for (const name of readdirSync(app)) {
    if (name === 'codexhost-distribution.json' || /^host-chunk-[A-Z0-9]+\.mjs$/.test(name))
      copyFileSync(join(app, name), join(root, name));
  }
  const engine = join(root, host.engine);
  assert.ok(existsSync(engine) && createHash('sha256').update(readFileSync(engine)).digest('hex') === host.digest,
    'Expected the original CodexHost ' + version + ' engine. Set CODEXHOST_APP to its app directory.');
  copyFileSync(new URL('../dist/model-providers.zip', import.meta.url), join(root, 'provider.zip'));
  writeFileSync(join(root, 'run.mjs'), 'await (' + exercise.toString() + ')(' + JSON.stringify(host) + ');\n');
}

// This function runs in a separate sandboxed process with a fresh HOME.
async function exercise(host) {
  const { default: assert } = await import('node:assert/strict');
  const { readFileSync, statSync, writeFileSync } = await import('node:fs');
  const { join, dirname } = await import('node:path');
  const { createInterface } = await import('node:readline');
  const { PassThrough } = await import('node:stream');
  const { [host.engineExport]: Engine } = await import('./' + host.engine);
  const [stockCodexPath, mode, port] = process.argv.slice(2);
  const report = text => { if (mode !== 'bridge') console.log(text); };
  const input = new PassThrough(), output = new PassThrough(), diagnostics = new PassThrough();
  let log = '';
  diagnostics.setEncoding('utf8').on('data', chunk => { log += chunk; });
  const engine = new Engine({
    stockCodexPath, arguments: ['app-server', '--stdio'], environment: process.env,
    desktopInput: input, desktopOutput: output, diagnosticOutput: diagnostics,
    enableUpdateRecovery: false, externalAdapters: [], pluginRoots: [], sharedPluginRoots: [],
  });
  assert.equal(engine.hostExtensions.dataDir, process.env.CODEXHOST_DATA_DIR);
  const pending = new Map();
  let serial = 0;
  createInterface({ input: output }).on('line', line => {
    const message = JSON.parse(line);
    if (!('method' in message)) pending.get(message.id)?.(message);
  });
  function call(method, params = {}) {
    const id = ++serial;
    return new Promise((done, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for ' + method)), 10000);
      pending.set(id, message => {
        clearTimeout(timer);
        pending.delete(id);
        if (message.error) reject(new Error(method + ' ' + JSON.stringify(message.error)));
        else done(message.result);
      });
      input.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }
  const id = 'model-providers', providerId = 'chdm_0123456789abcdef', baseUrl = port ? 'https://127.0.0.1:' + port + '/v1' : 'https://sample.invalid/v1';
  const model = 'sample-model', apiKey = 'synthetic-fixture-1234';
  const running = engine.run();
  try {
    await call('initialize', { clientInfo: { name: 'stock-host-test', version: '1' },
      capabilities: { experimentalApi: true } });
    input.write('{"method":"initialized","params":{}}\n');
    const providers = () => call('modelProvider/list');
    const current = await providers();
    assert.ok(current.canChangeDefault);
    assert.equal(current.defaultProviderId, 'openai');
    const cwd = join(process.env.HOME, 'project');
    const read = async threadId => (await call('thread/read', { threadId, includeTurns: false })).thread;
    const resume = async threadId => (await call('thread/resume', { threadId, excludeTurns: true })).thread;
    const verifyThread = (thread, threadId, effort) => {
      assert.equal(thread.id, threadId);
      assert.equal(thread.modelProvider, providerId);
      assert.equal(thread.model, model);
      assert.equal(thread.reasoningEffort, effort);
      assert.equal(thread.cwd, cwd);
      assert.equal(thread.ephemeral, false);
      assert.deepEqual(thread.turns, []);
    };
    if (mode === 'reopen') {
      // This is a second Host and app-server process, sharing only the
      // disposable home. A same-process read cannot detect persistence bugs.
      const { control, pinned, changed } = JSON.parse(readFileSync('threads.json', 'utf8'));
      const blank = await read(control);
      assert.equal(blank.name, 'Name only');
      assert.equal(blank.modelProvider, providerId);
      const resumed = await resume(control);
      assert.equal(resumed.modelProvider, providerId);
      if (blank.model === null && blank.reasoningEffort === null) {
        assert.equal(resumed.model, 'fixture-default');
        assert.equal(resumed.reasoningEffort, null);
        report('OBSERVED name alone lost the model and effort on restart, resume used fixture-default');
      } else {
        // Allow future CLI builds to retain the original selection directly.
        verifyThread(blank, control, 'high');
        verifyThread(resumed, control, 'high');
        report('OBSERVED this CLI retained the name-only selection');
      }
      for (const [threadId, name, effort] of [[pinned, 'Pinned chat', 'high'], [changed, 'Changed chat', 'medium']]) {
        const beforeResume = await read(threadId);
        assert.equal(beforeResume.name, name);
        verifyThread(beforeResume, threadId, effort);
        verifyThread(await resume(threadId), threadId, effort);
      }
      report('PASS fresh Host and CLI retained the named thread settings and later changes');
      return;
    }
    assert.ok(!current.data.some(p => p.id === providerId));

    const ext = async (method, params = {}) => {
      const response = await engine.handleConsoleRequest('codexhost/extensions/' + method, params);
      assert.equal(response.error, undefined, 'Extension RPC failed: ' + method);
      return response.result;
    };
    const invoke = async (method, params) => (await ext('backend/invoke', { id, method, params })).result;
    const zip = readFileSync('provider.zip');
    const installed = await ext('install', {
      source: { type: 'zip', base64: zip.toString('base64') }, starRepository: false,
    });
    assert.equal(installed.id, id);
    assert.equal(installed.replaced, false);
    const listing = await ext('list');
    const item = listing.extensions.find(row => row.id === id);
    assert.equal(item?.state, 'valid');
    assert.equal(item.enabled, true);
    assert.equal(item.backendState, 'running');
    assert.equal(item.activationId, installed.activationId);
    const invalid = await invoke('discover', { baseUrl: 'http://sample.invalid/v1' });
    assert.equal(invalid.ok, false);
    assert.match(invalid.error, /HTTPS/);
    report('PASS stock Host ' + host.version + ' ZIP installation and backend activation');

    const binding = { providerId, baseUrl };
    if (port) {
      // The stock Host isolates its backend from the parent's extra CA list.
      // It must refuse this untrusted fixture and never send its credentials.
      const refused = await invoke('discover', {baseUrl, apiKey});
      assert.match(refused.error, /证书/);
      const {createHandlers} = await import('./zip-backend.mjs');
      const found = await createHandlers().discover({baseUrl, apiKey});
      assert.deepEqual(found.models, [model], found.error);
    }
    const staged = await invoke('saveKey', { ...binding, apiKey, newProvider: true });
    assert.ok(staged.path && staged.ticket, staged.error);
    assert.equal(dirname(staged.path), join(process.env.CODEX_HOME, 'model-provider-keys'));
    assert.equal(statSync(staged.path).mode & 0o777, 0o600);
    assert.equal(readFileSync(staged.path, 'utf8').trim(), apiKey);
    assert.ok(!JSON.stringify(staged).includes(apiKey));
    const update = async (suffix, value) => {
      const { version } = await call('config/batchWrite', { edits: [], reloadUserConfig: false });
      assert.ok(version);
      const saved = await call('config/batchWrite', {
        expectedVersion: version, reloadUserConfig: true,
        edits: [{ keyPath: 'model_providers.' + providerId + suffix, mergeStrategy: 'replace', value }],
      });
      assert.equal(saved.status, 'ok');
    };
    await update('', {
      name: 'Sample', base_url: baseUrl, wire_api: 'responses', requires_openai_auth: false,
      auth: { command: '/bin/cat', args: [staged.path] },
    });
    assert.deepEqual(await invoke('finishKey', { ticket: staged.ticket }), { saved: true });
    const added = (await providers()).data.find(p => p.id === providerId);
    assert.equal(added?.settings?.type, 'customGateway');
    assert.equal(added.name, 'Sample');
    assert.equal(added.baseUrl, baseUrl);

    assert.equal(added.settings.auth.mode, 'externallyConfigured');
    const masked = { mode: 'local', masked: '•'.repeat(12) + apiKey.slice(-4) };
    assert.deepEqual(await invoke('keyStatus', binding), masked);
    assert.deepEqual(await invoke('revealKey', binding), { apiKey });
    const other = await invoke('revealKey', { ...binding, baseUrl: 'https://other.invalid/v1' });
    assert.equal(other.ok, false);
    assert.ok(!JSON.stringify(other).includes(apiKey));
    await update('.name', 'Demo');
    const renamed = await providers();
    assert.equal(renamed.defaultProviderId, current.defaultProviderId);
    assert.equal(renamed.data.find(p => p.id === providerId)?.name, 'Demo');
    assert.ok(!JSON.stringify(renamed).includes(apiKey));
    assert.deepEqual(await invoke('keyStatus', binding), masked);
    const prefs = await ext('settings/get', { id });
    const rules = [{
      id: providerId, base: baseUrl, visible: true, available: [model, 'another-model'], selected: [model],
      capabilities: [{ id: model, levels: ['medium', 'high'] }], efforts: [{ id: model, level: 'high' }],
    }];
    const values = { pickerV1: JSON.stringify({ version: 1, rules }) };
    const saved = await ext('settings/set', { id, values, expectedSettingsRevision: prefs.settingsRevision });
    assert.deepEqual(saved.values, values);
    const off = await ext('disable', { id, expectedRevision: listing.configuration.revision });
    assert.equal(off.state, 'saved');
    const on = await ext('enable', { id, expectedRevision: off.configuration.revision });
    assert.equal(on.state, 'saved');
    assert.deepEqual(await ext('settings/get', { id }), saved);
    assert.deepEqual(await invoke('keyStatus', binding), masked);
    assert.ok(!readFileSync(join(process.env.CODEX_HOME, 'config.toml'), 'utf8').includes(apiKey));
    const file = join(process.env.CODEXHOST_DATA_DIR, 'host-extension-data', id, 'settings.json');
    assert.ok(!readFileSync(file, 'utf8').includes(apiKey));
    report('PASS synthetic key, config writes, rename, disable and re-enable with Python denied');

    if (mode === 'clean') {
      const {createHandlers} = await import('./zip-backend.mjs');
      const found = await createHandlers().discover({...binding, useSaved:true});
      assert.deepEqual(found.models, [model], found.error);
      report('PASS no pre-existing config, catalog, account or plugin state');
      return;
    }
    if (mode === 'bridge') {
      const {project} = await call('project/create', {
        name:'Menu test', roots:[{path:cwd}], idempotencyKey:'menu-test',
      });
      assert.ok(project.id && project.roots[0].path===cwd);
      const workspaceRoot = join(process.env.HOME, 'My Chats');
      const standaloneCwd = join(workspaceRoot, '2026-12-30', 'new-chat');
      const {mkdirSync} = await import('node:fs');
      for (const dir of ['work', 'outputs']) mkdirSync(join(standaloneCwd,dir),{recursive:true});
      // Accept only the local menu operations used by the UI test. No generic
      // config, credential, history or turn transport is exposed to the page.
      let activeId;
      const keys = (obj, allowed) => assert.ok(obj && typeof obj === 'object' && !Array.isArray(obj) &&
        Object.keys(obj).every(k => allowed.includes(k)), 'Unexpected request fields');
      const effort = value => assert.ok(['medium', 'high'].includes(value), 'Unexpected effort');
      async function ask(method, params) {
        if (method === 'modelProvider/list') {
          keys(params, []);
          const result = await providers();
          return { ...result, data: result.data.map(({ id, name, baseUrl, settings }) =>
            ({ id, name, baseUrl, settings: { type: settings?.type } })) };
        }
        if (method === 'model/list') {
          keys(params, ['modelProvider', 'includeHidden', 'limit', 'cursor']);
          assert.ok(!params.modelProvider || params.modelProvider === 'openai');
          assert.ok(!params.includeHidden && (!params.limit || params.limit <= 100));
          return call(method, params);
        }
        if (method === 'thread/start') {
          assert.ok(!activeId, 'Only one test thread is allowed');
          keys(params, ['modelProvider', 'model', 'config', 'cwd', 'projectId', 'runtimeWorkspaceRoots', 'ephemeral', 'historyMode', 'allowProviderModelFallback']);
          if ('allowProviderModelFallback' in params) assert.equal(params.allowProviderModelFallback, false);
          if ('historyMode' in params) assert.equal(params.historyMode, 'paginated');
          if (params.cwd === standaloneCwd) {
            assert.deepEqual(params.runtimeWorkspaceRoots,[workspaceRoot]);
            assert.ok(!('projectId' in params));
          } else {
            assert.equal(params.cwd, cwd);
            assert.equal(params.projectId, project.id);
            assert.ok(!('runtimeWorkspaceRoots' in params));
          }
          assert.equal(params.ephemeral, false);
          assert.equal(params.modelProvider, providerId);
          assert.equal(params.model, model);
          const config = params.config;
          keys(config, ['model_provider', 'model', 'review_model', 'model_reasoning_effort']);
          assert.equal(config.model_provider, providerId);
          assert.equal(config.model, model);
          assert.equal(config.review_model, model);
          effort(config.model_reasoning_effort);
          const result = await call(method, params);
          activeId = result.thread.id;
          return result;
        }
        assert.ok(activeId && params?.threadId === activeId, 'Only the current test thread is allowed');
        switch (method) {
          case 'thread/read':
            keys(params, ['threadId', 'includeTurns']);
            assert.equal(typeof params.includeTurns, 'boolean');
            break;
          case 'thread/archive':
            keys(params, ['threadId']);
            break;
          case 'thread/name/set':
            keys(params, ['threadId', 'name']);
            assert.ok(typeof params.name === 'string' && params.name.length <= 128);
            break;
          case 'thread/settings/update':
            keys(params, ['threadId', 'model', 'effort']);
            if (params.model != null) assert.equal(params.model, model);
            effort(params.effort);
            break;
          case 'thread/resume':
            keys(params, ['threadId', 'excludeTurns']);
            assert.equal(params.excludeTurns, true);
            break;
          default: throw Error('RPC method not allowed');
        }
        return call(method, params);
      }
      const write = obj => process.stdout.write(JSON.stringify(obj) + '\n');
      write({ providerId, model, cwd, projectId:project.id, base: baseUrl, name: 'Demo', values,
        paths:{cwd:standaloneCwd,workspaceRoot,outputDirectory:join(standaloneCwd,'outputs')} });
      for await (const line of createInterface({ input: process.stdin })) {
        try {
          const { method, params } = JSON.parse(line);
          const result = await ask(method, params);
          assert.ok(!JSON.stringify(result).includes(apiKey));
          write({ result });
        } catch (e) {
          write({ error: String(e.message).replaceAll(apiKey, '[redacted]') });
        }
      }
      return;
    }
    const config = { model_provider: providerId, model, review_model: model, model_reasoning_effort: 'high' };
    const start = async (name, persist) => {
      const started = await call('thread/start', {
        modelProvider: providerId, model, config, cwd, allowProviderModelFallback: false, ephemeral: false,
      });
      const threadId = started.thread.id;
      assert.ok(threadId);
      verifyThread(started.thread, threadId, 'high');
      verifyThread(await read(threadId), threadId, 'high');
      // A name creates the empty rollout. Apply the selection *after* naming
      // so the CLI can persist it, even when the initial values are identical.
      await call('thread/name/set', { threadId, name });
      if (persist) await call('thread/settings/update', { threadId, model, effort: 'high' });
      const current = await read(threadId);
      verifyThread(current, threadId, 'high');
      assert.equal(current.name, name);
      return threadId;
    };
    const control = await start('Name only', false);
    const pinned = await start('Pinned chat', true);
    const changed = await start('Changed chat', true);
    verifyThread(await resume(changed), changed, 'high');
    await call('thread/settings/update', { threadId: changed, model, effort: 'medium' });
    verifyThread(await read(changed), changed, 'medium');
    assert.equal((await providers()).defaultProviderId, current.defaultProviderId);
    writeFileSync('threads.json', JSON.stringify({ control, pinned, changed }), { mode: 0o600 });
    report('PASS stock host thread/start, read, name/set, resume and settings/update without a turn');
  } finally {
    input.end();
    assert.equal(await running, 0);
    assert.ok(!log.includes(apiKey));
  }
}

function context(root, empty, port) {
  const home = join(root, 'home');
  const env = {
    HOME: home, CODEX_HOME: join(home, '.codex'), CODEXHOST_DATA_DIR: join(home, 'host'),
    TMPDIR: join(home, 'tmp'), PATH: '/usr/bin:/bin',
  };
  for (const path of [home, env.CODEX_HOME, env.CODEXHOST_DATA_DIR, env.TMPDIR, join(home, 'project')])
    mkdirSync(path, { mode: 0o700 });
  if (port) env.NODE_EXTRA_CA_CERTS = join(root,'server.pem');
  const profile = '(version 1)(allow default)(deny network*)' +
    (port ? '(allow network-outbound (remote tcp "localhost:' + port + '"))' : '') +
    '(deny file-read* file-write* (subpath "/Users"))' +
    '(deny process-exec (literal "/usr/bin/security") (regex #"/python[0-9.]*$"))' +
    '(allow file-read* (literal ' + JSON.stringify(realpathSync(process.execPath)) + ') (literal ' + JSON.stringify(realpathSync(cli)) + '))';
  const invoke = (exe, args) => execFileSync(sandbox, ['-p', profile, exe, ...args], {
    env, cwd: root, timeout: 40000, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  });
  if (empty) return { invoke, env, profile };
  const catalog = join(env.CODEX_HOME, 'catalog.json');
  writeFileSync(catalog, invoke(cli, ['debug', 'models', '--bundled']));
  writeFileSync(join(env.CODEX_HOME, 'config.toml'), [
    'model = "fixture-default"', 'model_reasoning_effort = "low"',
    'model_provider = "openai"', 'model_catalog_json = "' + catalog + '"', '',
  ].join('\n'));
  return { invoke, args: ['-p', profile, process.execPath, 'run.mjs', cli], env };
}

function fixture() {
  assert.ok(process.platform === 'darwin' && existsSync(sandbox) && existsSync(cli),
    'Requires macOS sandbox-exec and the bundled Codex CLI. Set CODEX_CLI if necessary.');
  const root = mkdtempSync('/private/tmp/model-providers-test-');
  try {
    prepare(root);
    return { ...context(root), root };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

// A separate process owns the Host and all of its state. Requests are
// serialized so parallel renderer lookups cannot consume each other's replies.
export async function withStockHost(fn) {
  const { root, args, env } = fixture();
  try {
    const child = spawn(sandbox, [...args, 'bridge'], { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'], timeout: 90000 });
    child.stderr.pipe(process.stderr,{end:false});
    const closed = new Promise(resolve => {
      child.once('error', () => resolve(-1));
      child.once('close', resolve);
    });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const receive = async () => {
      const line = await lines.next();
      assert.ok(!line.done, 'Host closed before responding');
      return JSON.parse(line.value);
    };
    let queue = Promise.resolve();
    const ask = (method, params = {}) => {
      const request = queue.then(async () => {
        child.stdin.write(JSON.stringify({ method, params }) + '\n');
        const reply = await receive();
        if (reply.error) throw new Error(reply.error);
        return reply.result;
      });
      queue = request.catch(() => {});
      return request;
    };
    try {
      const fixture = await receive();
      return await fn({ ...fixture, ask });
    } finally {
      await queue;
      child.stdin.end();
      assert.equal(await closed, 0, 'Isolated Host exited with an error');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await cleanInstall();
  const { root, invoke } = fixture();
  try {
    const result = invoke(process.execPath, ['run.mjs', cli]);
    assert.ok(result.includes('PASS stock host'), 'Engine exited before completing requests');
    process.stdout.write(result);
    const reopened = invoke(process.execPath, ['run.mjs', cli, 'reopen']);
    assert.ok(reopened.includes('PASS fresh Host'), 'Restart test did not complete');
    process.stdout.write(reopened);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// A one-use TLS certificate scoped to the test process only. No persistent
// trust changes. The child can reach just this one loopback listener.
async function cleanInstall() {
  const root = mkdtempSync('/private/tmp/providers-clean-');
  let server;
  try {
    prepare(root);
    writeFileSync(join(root,'zip-backend.mjs'),execFileSync('/usr/bin/unzip',
      ['-p',join(root,'provider.zip'),'backend.mjs']));
    writeFileSync(join(root,'server.cnf'), [
      '[req]', 'prompt=no', 'distinguished_name=dn', 'x509_extensions=ext',
      '[dn]', 'CN=127.0.0.1', '[ext]', 'subjectAltName=IP:127.0.0.1', '',
    ].join('\n'));
    execFileSync('/usr/bin/openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
      '-config','server.cnf','-keyout','server.key','-out','server.pem'],
      {cwd:root,env:{HOME:root,PATH:'/bin:/usr/bin'},stdio:'pipe',timeout:15000});
    const calls = [];
    server = createServer({cert:readFileSync(join(root,'server.pem')),key:readFileSync(join(root,'server.key'))},
      (req,res)=>{
        const valid = req.headers.authorization === 'Bearer synthetic-fixture-1234';
        calls.push([req.method,req.url,valid]);
        res.writeHead(valid?200:401,{'content-type':'application/json'});
        res.end(JSON.stringify({data:[{id:'sample-model'}]}));
      });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const {port}=server.address();
    const {env,profile}=context(root,true,port);
    const child=spawn(sandbox,['-p',profile,process.execPath,'run.mjs',cli,'clean',String(port)],
      {cwd:root,env,stdio:['ignore','pipe','pipe'],timeout:50000});
    let output='';
    child.stdout.on('data',data=>{ output+=data; });
    child.stderr.pipe(process.stderr,{end:false});
    const [code]=await once(child,'close');
    assert.equal(code,0,'First install failed');
    assert.ok(output.includes('PASS no pre-existing'));
    process.stdout.write(output);
    assert.deepEqual(calls,Array(2).fill(['GET','/v1/models',true]));
    console.log('PASS stock worker rejected unknown CA; extracted ZIP backend fetched HTTPS catalog with typed and saved key using test CA');
  } finally {
    server?.close();
    rmSync(root, {recursive:true,force:true});
  }
}
