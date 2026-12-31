import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import {
  chmodSync, existsSync, linkSync, lstatSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { activate, createHandlers } from '../plugin/backend.mjs';

// Real local files and the bundled TOML parser, with synthetic data and no network.
const providerId = 'chdm_a123456789abcdef';
const baseUrl = 'https://provider.invalid/proxy/v1/';
const apiKey = 'fixture-key-only-0123';
const mask = '••••••••••••';
const localStatus = { mode: 'local', masked: mask + '0123' };
const input = { providerId, baseUrl, apiKey };
const never = () => { throw new Error('unexpected invocation'); };
const fixture = overrides => createHandlers({ provider: never, fetch: never, ...overrides });
const list = payload => fixture({ fetch: async () => Response.json(payload) }).discover(input);
function failed(result, pattern) {
  assert.deepEqual(Object.keys(result).sort(), ['error', 'ok']);
  assert.equal(result.ok, false);
  assert.match(result.error, pattern);
  assert.ok(!JSON.stringify(result).includes(apiKey));
}

const identity = { providerId, baseUrl };
const savedInput = { ...identity, useSaved: true };
const otherUrl = 'https://elsewhere.invalid/v1';
const otherId = 'chdm_b123456789abcdef';
const rotated = 'replacement-only-0456';
function provider({ id = providerId, base = baseUrl, path, extra = '' } = {}) {
  const auth = path ? 'auth = { command = "/bin/cat", args = [' + JSON.stringify(path) + '] }' : '';
  return '[model_providers.' + id + ']\nbase_url = ' + JSON.stringify(base) + '\n' + auth + '\n' + extra + '\n';
}

function local(t) {
  const root = mkdtempSync(join(tmpdir(),'provider-keys-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, 'model-provider-keys');
  const file = join(root, 'config.toml');
  const configure = (...entries) => writeFileSync(file, entries.join('\n'), { mode: 0o600 });
  configure();
  const calls = [];
  const fetch = async (url, opts) => {
    calls.push([url, opts.headers.Authorization]);
    return Response.json({ data: ['fixture-model', ...(opts.headers.Authorization
      ? [{ id: 'echo/' + opts.headers.Authorization.slice(7) }] : [])] });
  };
  const restart = () => createHandlers({ root, fetch });
  const handlers = restart();
  async function install() {
    const { path, ticket } = await handlers.saveKey({ ...input, newProvider: true });
    assert.equal(dirname(path), folder);
    configure(provider({ path }));
    assert.deepEqual(await handlers.finishKey({ ticket }), { saved: true });
    return path;
  }
  return { root, folder, file, configure, calls, restart, install, ...handlers };
}

test('只注册状态、主动查看、暂存、确认、路由与查询目录六个入口，拒绝无效输入', async t => {
  t.mock.method(globalThis, 'fetch', never);
  const handlers = new Map();
  activate({ handle: (name, handler) => handlers.set(name, handler) });
  assert.deepEqual([...handlers.keys()].sort(), ['discover', 'finishKey', 'keyStatus', 'revealKey', 'routing', 'saveKey']);
  failed(await handlers.get('keyStatus')(null), /提供商/);
  failed(await handlers.get('revealKey')(null), /提供商/);
  failed(await handlers.get('saveKey')(null), /提供商/);
  failed(await handlers.get('finishKey')(null), /确认/);
  failed(await handlers.get('discover')(null), /HTTPS/);
});

test('新增供应商只返回临时凭据引用，配置写入后重启仍可用同一密钥获取模型', async t => {
  const { root, folder, file, configure, calls, restart, saveKey, keyStatus, finishKey } = local(t);
  failed(await saveKey(input), /发生变化/);
  failed(await saveKey({ ...input, providerId: 'unrelated', newProvider: true }), /发生变化/);
  const staged = await saveKey({ ...input, newProvider: true, path: file, root: join(root, 'ignored') });
  const { path, ticket } = staged;
  assert.deepEqual(staged, { path, ticket });
  assert.equal(dirname(path), folder);
  assert.match(ticket, /^[0-9a-f-]{36}$/);
  assert.ok(!JSON.stringify(staged).includes(apiKey));
  assert.equal(lstatSync(folder).mode & 0o777, 0o700);
  assert.equal(lstatSync(path).mode & 0o777, 0o600);
  assert.equal(readFileSync(path, 'utf8'), apiKey + '\n');
  assert.equal(readFileSync(file, 'utf8'), '');
  failed(await keyStatus({ ...identity, newProvider: true }), /发生变化/);
  configure(provider({ path, base: baseUrl.slice(0, -1) }));
  assert.deepEqual(await finishKey({ ticket, saved: false, path: file }), { saved: true });
  failed(await finishKey({ ticket }), /确认/);
  failed(await saveKey({ ...input, newProvider: true }), /发生变化/);
  assert.ok(!readFileSync(file, 'utf8').includes(apiKey));
  const after = restart();
  assert.deepEqual(await after.keyStatus(identity), localStatus);
  assert.deepEqual(await after.revealKey(identity), { apiKey });
  assert.deepEqual(await after.discover({ ...savedInput, apiKey: rotated, path: file, command: '/bin/echo' }),
    { models: ['fixture-model'] });
  assert.deepEqual(calls, [[baseUrl + 'models', 'Bearer ' + apiKey]]);
});

test('状态只给固定掩码和安全尾号，查看只返回该密钥，不发请求、不记录日志或另存', async t => {
  const { install, root, folder, file, keyStatus, revealKey, calls } = local(t);
  const path = await install();
  const initial = readFileSync(file, 'utf8');
  const logs = [];
  for (const name of ['log', 'info', 'warn', 'error', 'debug'])
    t.mock.method(console, name, (...args) => logs.push(args));
  for (const [value, suffix] of [
    [apiKey, '0123'], ['a', ''], ['12345678901', ''], ['12345678Ab9Z', 'Ab9Z'],
    ['test-hidden-_1a3', ''], ['test-hidden-ab=2', ''], ['x'.repeat(1896) + 'LAST', 'LAST'],
  ]) {
    writeFileSync(path, value + '\n');
    const status = await keyStatus({ ...identity, reveal: true, apiKey: rotated, path }, true);
    assert.deepEqual(status, { mode: 'local', masked: mask + suffix });
    assert.ok(!status.masked.includes(value));
    assert.deepEqual(await revealKey(identity), { apiKey: value });
    assert.deepEqual(await keyStatus(identity), status);
    assert.equal(readFileSync(path, 'utf8'), value + '\n');
  }
  assert.deepEqual(logs, []);
  assert.deepEqual(calls, []);
  assert.equal(readFileSync(file, 'utf8'), initial);
  assert.deepEqual(readdirSync(root).sort(), ['config.toml', 'model-provider-keys']);
  assert.equal(readdirSync(folder).length, 1);
});

test('拒绝新增标志、请求自带的路径或命令、共享引用和混合认证，查看时重新核对配置', async t => {
  const { install, configure, keyStatus, revealKey, calls } = local(t);
  const path = await install();
  assert.deepEqual(await keyStatus(identity), localStatus);
  failed(await keyStatus({ ...identity, newProvider: true }), /发生变化/);
  configure(provider({ path, extra: 'http_headers = { "User-Agent" = "fixture" }' }));
  assert.deepEqual(await keyStatus(identity), localStatus);
  assert.deepEqual(await revealKey(identity), { apiKey });
  for (const extra of [{ newProvider: true }, { path }, { command: '/bin/cat' }, { args: [path] },
    { env_key: 'MOCK' }, { root: '/' }, { apiKey }, { shared: false }]) {
    failed(await revealKey({ ...identity, ...extra }), /密钥/);
  }
  for (const extra of [
    provider({ id: otherId, path }),
    provider({ id: otherId, extra: 'auth = { command = "/bin/echo", args = ["--file=' + path + '"] }' }),
    '[profiles.test]\nreference = ' + JSON.stringify(path),
    'env_key = "MOCK_KEY"', 'experimental_bearer_token = "' + apiKey + '"',
    'env_http_headers = { "X-Api-Key" = "MOCK_KEY" }',
    'http_headers = { "X-Api-Key" = "test" }',
    'http_headers = { "X-Extra-Auth" = "other" }',
  ]) {
    configure(provider({ path }), extra);
    failed(await revealKey(identity), /密钥/);
    failed(await keyStatus(identity), /密钥/);
  }
  configure(provider({ extra: 'auth = { command = "/bin/cat", args = [' + JSON.stringify(path) + '], cwd = "/" }' }));
  failed(await revealKey(identity), /密钥/);
  failed(await keyStatus(identity), /密钥/);
  configure(provider({ path }));
  assert.deepEqual(await keyStatus(identity), localStatus);
  configure(provider({ path, base: otherUrl }));
  failed(await revealKey(identity), /发生变化/);
  assert.deepEqual(calls, []);
});

test('已保存的密钥绑定供应商和完整基础地址，修改配置或请求参数后不发往其他端点', async t => {
  const { install, configure, keyStatus, revealKey, discover, saveKey, calls } = local(t);
  const path = await install();
  for (const params of [{ ...savedInput, baseUrl: otherUrl }, { ...savedInput, providerId: otherId },
    { ...savedInput, baseUrl: baseUrl + 'other' }]) {
    failed(await keyStatus(params), /发生变化/);
    failed(await revealKey({ providerId: params.providerId, baseUrl: params.baseUrl }), /发生变化/);
    failed(await discover({ ...params, path, apiKey }), /发生变化/);
    failed(await saveKey({ ...params, apiKey }), /发生变化/);
  }
  for (const [id, base] of [[otherId, baseUrl], [providerId, otherUrl]]) {
    configure(provider({ id, base, path }));
    const selection = { providerId: id, baseUrl: base };
    assert.deepEqual(await keyStatus(selection), { mode: 'mismatch' });
    failed(await revealKey(selection), /密钥/);
    failed(await discover({ ...selection, useSaved: true }), /密钥/);
  }
  assert.deepEqual(calls, []);
  assert.equal(readFileSync(path, 'utf8'), apiKey + '\n');
});

test('更新密钥按实际配置确认，失败只回收暂存文件，成功后只删除旧文件', async t => {
  const { install, configure, folder, saveKey, finishKey, keyStatus, revealKey, discover, calls } = local(t);
  const path = await install();
  const failedUpdate = await saveKey({ ...input, apiKey: 'mock!$;\'"/\\=.$()' });
  assert.notEqual(failedUpdate.path, path);
  assert.deepEqual(await finishKey({ ticket: failedUpdate.ticket, saved: true, path }), { saved: false });
  assert.equal(existsSync(failedUpdate.path), false);
  assert.equal(readFileSync(path, 'utf8'), apiKey + '\n');
  const update = await saveKey({ ...input, apiKey: rotated });
  assert.deepEqual(await keyStatus(identity), localStatus);
  assert.deepEqual(await revealKey(identity), { apiKey });
  assert.notEqual(update.path, path);
  assert.ok(!JSON.stringify(update).includes(rotated));
  assert.equal(readdirSync(folder).length, 2);
  configure(provider({ path: update.path }));
  assert.deepEqual(await finishKey({ ticket: update.ticket }), { saved: true });
  assert.equal(existsSync(path), false);
  assert.equal(readdirSync(folder).length, 1);
  assert.deepEqual(await keyStatus(identity), { mode: 'local', masked: mask + '0456' });
  assert.deepEqual(await revealKey(identity), { apiKey: rotated });
  assert.deepEqual(await discover(savedInput), { models: ['fixture-model'] });
  assert.deepEqual(calls, [[baseUrl + 'models', 'Bearer ' + rotated]]);
});

test('新增失败回收文件，TOML 解析失败不泄露内容且可重试，不删除被其他供应商引用的旧文件', async t => {
  const { install, configure, saveKey, finishKey, keyStatus, revealKey, discover, calls } = local(t);
  const pending = await saveKey({ ...input, newProvider: true, apiKey: 'a'.repeat(1900) });
  assert.equal(lstatSync(pending.path).size, 1901);
  configure('broken = "' + apiKey);
  failed(await finishKey({ ticket: pending.ticket }), /配置/);
  failed(await keyStatus(identity), /配置/);
  failed(await revealKey(identity), /配置/);
  failed(await discover(savedInput), /配置/);
  assert.equal(existsSync(pending.path), true);
  configure();
  assert.deepEqual(await finishKey({ ticket: pending.ticket }), { saved: false });
  assert.equal(existsSync(pending.path), false);
  const path = await install();
  const shared = provider({ id: otherId, path });
  configure(provider({ path }), shared);
  const update = await saveKey({ ...input, apiKey: rotated });
  configure(provider({ path: update.path }), shared);
  assert.deepEqual(await finishKey({ ticket: update.ticket }), { saved: true });
  assert.equal(readFileSync(path, 'utf8'), apiKey + '\n');
  assert.deepEqual(calls, []);
});

test('无密钥时只匿名查询，外部认证不读取或执行，显式切换到本地后保留外部文件', async t => {
  const { root, configure, calls, keyStatus, revealKey, saveKey, finishKey, discover } = local(t);
  configure(provider());
  assert.deepEqual(await keyStatus(identity), { mode: 'none' });
  failed(await revealKey(identity), /密钥/);
  assert.deepEqual(await discover({ ...savedInput, apiKey }), { models: ['fixture-model'] });
  const outside = join(root, 'unmanaged.txt');
  writeFileSync(outside, apiKey, { mode: 0o600 });
  for (const entry of [
    provider({ extra: 'env_key = "MOCK_KEY"' }),
    provider({ extra: 'experimental_bearer_token = "' + apiKey + '"' }),
    provider({ extra: 'auth = { command = "/bin/echo", args = ["' + apiKey + '"] }' }),
    provider({ extra: 'auth = { command = "/usr/bin/security", args = ["find-generic-password", "-w"] }' }),
    provider({ extra: 'auth = { command = "/bin/cat", args = ["--", "' + outside + '"] }' }),
    provider({ path: outside }),
  ]) {
    configure(entry);
    assert.deepEqual(await keyStatus(identity), { mode: 'external' });
    failed(await revealKey(identity), /密钥/);
    failed(await discover({ ...savedInput, path: outside, apiKey }), /密钥/);
  }
  const update = await saveKey({ ...input, apiKey: rotated });
  configure(provider({ path: update.path }));
  assert.deepEqual(await finishKey({ ticket: update.ticket }), { saved: true });
  assert.equal(readFileSync(outside, 'utf8'), apiKey);
  assert.deepEqual(calls, [[baseUrl + 'models', undefined]]);
});

test('账号登录和自定义认证头不可覆盖或用本地密钥查询', async t => {
  const { configure, keyStatus, revealKey, saveKey, discover, folder, calls } = local(t);
  for (const extra of ['requires_openai_auth = true', 'http_headers = { Authorization = "' + apiKey + '" }',
    'env_http_headers = { authorization = "MOCK_KEY" }']) {
    configure(provider({ extra }));
    failed(await keyStatus(identity), /认证/);
    failed(await revealKey(identity), /认证/);
    failed(await saveKey(input), /认证/);
    failed(await discover(savedInput), /认证/);
  }
  assert.equal(existsSync(folder), false);
  assert.deepEqual(calls, []);
});

test('拒绝权限过宽的目录和文件、软硬链接及错误文件内容，不向网关发请求', async t => {
  const { install, root, folder, keyStatus, revealKey, discover, saveKey, calls } = local(t);
  const path = await install();
  const reject = async () => {
    failed(await keyStatus(identity), /密钥文件/);
    failed(await revealKey(identity), /密钥文件/);
    failed(await discover(savedInput), /密钥文件/);
  };
  chmodSync(folder, 0o755);
  await reject();
  failed(await saveKey(input), /写入/);
  chmodSync(folder, 0o700);
  chmodSync(path, 0o640);
  await reject();
  chmodSync(path, 0o600);
  const alias = join(root, 'alias');
  linkSync(path, alias);
  await reject();
  unlinkSync(alias);
  renameSync(path, alias);
  symlinkSync(alias, path);
  await reject();
  unlinkSync(path);
  renameSync(alias, path);
  renameSync(folder, alias);
  symlinkSync(alias, folder);
  await reject();
  failed(await saveKey(input), /写入/);
  unlinkSync(folder);
  renameSync(alias, folder);
  for (const content of ['', 'a'.repeat(1902), apiKey + '\nsecond']) {
    writeFileSync(path, content);
    await reject();
  }
  unlinkSync(path);
  await reject();
  assert.deepEqual(calls, []);
});

test('回收阶段遇到替换成链接的暂存文件，不跟随或删除链接目标', async t => {
  const { root, saveKey, finishKey } = local(t);
  const { path, ticket } = await saveKey({ ...input, newProvider: true });
  const target = join(root, 'fixture.txt');
  writeFileSync(target, 'keep');
  unlinkSync(path);
  symlinkSync(target, path);
  assert.deepEqual(await finishKey({ ticket }), { saved: false, cleanup: false });
  assert.equal(readFileSync(target, 'utf8'), 'keep');
  assert.ok(lstatSync(path).isSymbolicLink());
});

test('无效地址、账号和密钥在请求或保存前被拒绝', async () => {
  let called = 0;
  const unexpected = () => { called++; throw Error(apiKey); };
  const { saveKey, keyStatus, revealKey, discover } = fixture({ fetch: unexpected, provider: unexpected });
  for (const url of [null, [], 1, 'http://example.invalid', 'https:///invalid', 'https://user@a.invalid',
    'https://@a.invalid', 'https://a.invalid?#', 'https://a.invalid/?', 'https://a.invalid/#',
    'https://a.invalid/v1?key=' + apiKey, 'https://a.invalid/%73k-synthetic012345',
    'https://a.invalid\\path', ' https://a.invalid', 'https://a.invalid/\n']) {
    failed(await saveKey({ ...input, baseUrl: url }), /HTTPS/);
    failed(await keyStatus({ ...identity, baseUrl: url }), /HTTPS/);
    failed(await revealKey({ ...identity, baseUrl: url }), /HTTPS/);
    failed(await discover({ ...input, baseUrl: url }), /HTTPS/);
  }
  // These calls carry the key, so even a plain path segment equal to it is invalid.
  const withKeyInPath = { ...input, baseUrl: 'https://a.invalid/v1/' + apiKey };
  failed(await saveKey(withKeyInPath), /HTTPS/);
  failed(await discover(withKeyInPath), /HTTPS/);
  for (const id of ['openai', 'chdm_1234', providerId + '\n', providerId + ' -U', providerId.toUpperCase(), null, []]) {
    failed(await saveKey({ ...input, providerId: id }), /提供商/);
    failed(await keyStatus({ ...identity, providerId: id }), /提供商/);
    failed(await revealKey({ ...identity, providerId: id }), /提供商/);
  }
  for (const key of [null, [], 'a b', 'a\r\nX: bad', 'a\0', 'x'.repeat(1901)]) {
    failed(await saveKey({ ...input, apiKey: key }), /Key/);
    failed(await discover({ ...input, apiKey: key }), /Key/);
  }
  failed(await saveKey({ ...input, apiKey: '' }), /Key/);
  assert.equal(called, 0);
});

test('只向指定 HTTPS 基础地址追加 /models，本次不填密钥时保持匿名', async () => {
  const calls = [];
  const { discover } = fixture({ fetch: async (url, opts) => {
    calls.push([url, opts]);
    return Response.json({ data: [{ id: 'gpt-example' }] });
  } });
  for (const key of [apiKey, '', undefined]) {
    assert.deepEqual(await discover({ ...input, apiKey: key, headers: { Authorization: 'ignored' } }),
      { models: ['gpt-example'] });
    const [url, opts] = calls.at(-1);
    assert.equal(url, 'https://provider.invalid/proxy/v1/models');
    assert.equal(opts.method, 'GET');
    assert.equal(opts.credentials, 'omit');
    assert.equal(opts.redirect, 'manual');
    assert.equal(opts.cache, 'no-store');
    assert.ok(opts.signal instanceof AbortSignal);
    assert.deepEqual(opts.headers, { Accept: 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) });
  }
  assert.equal(calls.length, 3);
});

test('仅保留有效模型 ID，过滤重复项、别名、反射密钥与无效内容', async () => {
  const data = [{ id: 'lab/a.b:1@dev+raw' }, { id: 'lab/a.b:1@dev+raw' }, { slug: 'z' }, 'text-1',
    { id: '<script>' }, { id: apiKey }, { id: 'a/' + apiKey }, 'a b', 'gpt\n', 'https://test', 'sk-fixture',
    'chdm-xyz/test', 'codex/alias', 'codexhost/me', 'auto', 'a'.repeat(192), 12, null, {}];
  assert.deepEqual(await list({ data }), { models: ['lab/a.b:1@dev+raw', 'z', 'text-1'] });
  assert.deepEqual(await list({ models: [{ slug: 'other' }] }), { models: ['other'] });
  assert.equal((await list({ data: Array.from({ length: 600 }, (_, i) => 'm-' + i) })).models.length, 300);
  failed(await list({ data: [], error: apiKey }), /有效/);
});

test('只返回网关明确声明的强度，保留顺序并校验默认档是否可用', async () => {
  const models = [
    'plain',
    { slug: 'vendor/a', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, 'low'],
      default_reasoning_level: 'medium' },
    { id: 'b', supportedReasoningEfforts: [{ reasoningEffort: 'max' }, { reasoningEffort: 'ultra' }],
      defaultReasoningEffort: 'high' },
    { id: 'c', supported_reasoning_efforts: [{ reasoning_effort: 'none' }, 'minimal'], default_reasoning_effort: 'none' },
    { id: 'd', reasoning_efforts: ['xhigh', 'high'] },
  ];
  assert.deepEqual(await list({ models }), {
    models: ['plain', 'vendor/a', 'b', 'c', 'd'],
    capabilities: [
      { id: 'vendor/a', levels: ['low', 'medium'], preferred: 'medium' },
      { id: 'b', levels: ['max', 'ultra'] },
      { id: 'c', levels: ['none', 'minimal'], preferred: 'none' },
      { id: 'd', levels: ['xhigh', 'high'] },
    ],
  });
});

test('区分未提供强度和显式空列表，不依赖模型名称、布尔值、通用字段或单独默认值', async () => {
  const data = [
    { id: 'reasoning-max', reasoning: true, supported_parameters: ['reasoning_effort'] },
    { id: 'gpt-6.3-astra', levels: ['low', 'high'], defaultReasoningEffort: 'high' },
    { id: 'bad', reasoning_efforts: 'medium', supported_reasoning_efforts: [null, false, 3, {}, 'extra-high',
      { description: 'low' }, { effort: ['high'] }, apiKey, 'high\n'] },
    { id: 'empty', supportedReasoningLevels: [], default_reasoning_effort: 'medium' },
  ];
  assert.deepEqual(await list({ data }), {
    models: data.map(row => row.id),
    capabilities: [{ id: 'bad', levels: [] }, { id: 'empty', levels: [] }],
  });
});

test('强度清单复用模型过滤和数量限制，不回显密钥、指令和描述，不合并同名记录的冲突档位', async () => {
  const extra = { reasoningLevels: ['ultra'] };
  const data = [
    { id: apiKey, ...extra }, { id: 'codex/alias', ...extra }, 'a', { id: 'b', ...extra },
    { id: 'a', instructions: apiKey, supported_reasoning_efforts: [], reasoningEfforts: [
      { effort: 'high', description: apiKey }, { reasoningEffort: apiKey }, 'ignore instructions', 'high',
    ], defaultReasoningEffort: apiKey },
    { id: 'a', ...extra },
    ...Array.from({ length: 298 }, (_, i) => 'plain-' + i), { id: 'excess', ...extra },
  ];
  const result = await list({ data });
  assert.equal(result.models.length, 300);
  assert.deepEqual(result.capabilities, [{ id: 'a', levels: ['high'] }, { id: 'b', levels: ['ultra'] }]);
  assert.ok(!JSON.stringify(result).includes(apiKey));
  const echo = { id: 'a', reasoning_efforts: ['low', 'high'], default_reasoning_effort: 'high' };
  const { discover } = fixture({ fetch: async () => Response.json({ data: [echo] }) });
  assert.deepEqual(await discover({ baseUrl, apiKey: 'high' }), {
    models: ['a'], capabilities: [{ id: 'a', levels: ['low'] }],
  });
});

test('拒绝跳转、认证错误和非 JSON 响应，底层诊断不会进入用户错误', async () => {
  let calls = 0;
  for (const [status, pattern] of [[302, /跳转/], [401, /拒绝.*401/], [403, /拒绝.*403/],
    [404,/目录.*404/], [429,/HTTP 429.*稍后/], [500, /目录.*500/], [200, /失败/]]) {
    const { discover } = fixture({ fetch: async () => {
      calls++;
      return new Response(apiKey, { status, headers: { Location: 'https://second.invalid/' + apiKey } });
    } });
    failed(await discover(input), pattern);
  }
  assert.equal(calls, 7);
  failed(await fixture({ fetch: () => { throw Error(apiKey); } }).discover(input), /失败/);
});

test('429 只提示重试间隔，不自动重发或回显响应头及正文',async()=>{
  for(const wait of ['30',apiKey,'9999999','-5']){
    let count=0;
    const {discover}=fixture({fetch:async()=>{
      count++;
      return new Response(apiKey,{status:429,headers:{'retry-after':wait}});
    }});
    failed(await discover(input),wait==='30'?/429.*30 秒后/:/429.*稍后/);
    assert.equal(count,1);
  }
});

test('按声明长度和解码后的流量分别限制响应，提前终止超大响应', async () => {
  const over = 2 * 1024 * 1024 + 1;
  for (const declared of [true, false]) {
    let cancelled = false;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(5));
        controller.enqueue(new Uint8Array(over - 5));
      },
      cancel() { cancelled = true; },
    });
    const headers = declared ? { 'Content-Length': String(over) } : {};
    failed(await fixture({ fetch: async () => new Response(stream, { headers }) }).discover(input), /2 MiB/);
    assert.equal(cancelled, true);
  }
});

test('6.5 秒截止时间覆盖响应体读取，超时结果不含底层诊断', async t => {
  const controller = new AbortController();
  let timeout;
  t.mock.method(AbortSignal, 'timeout', ms => { timeout = ms; return controller.signal; });
  const { discover } = fixture({ fetch: async (url, { signal }) => new Response(new ReadableStream({
    start(stream) {
      signal.addEventListener('abort', () => stream.error(signal.reason));
      controller.abort(new Error(apiKey));
    },
  })) });
  failed(await discover(input), /超时/);
  assert.equal(timeout, 6500);
});

test('替换过程中其他配置新增引用时不回收仍在使用的旧文件', async t => {
  const {install,configure,saveKey,finishKey}=local(t);
  const path=await install();
  const staged=await saveKey({...input,apiKey:rotated});
  configure(provider({path:staged.path}),provider({id:otherId,path}));
  assert.deepEqual(await finishKey({ticket:staged.ticket}),{saved:true});
  assert.equal(readFileSync(path,'utf8'),apiKey+'\n');
});

test('首次添加可从空目录开始，缺少配置时不回读、不替换、不清理任何密钥', async t => {
  const { file, saveKey, keyStatus, finishKey, configure } = local(t);
  unlinkSync(file);
  failed(await saveKey(input), /本机配置/);
  failed(await keyStatus(identity), /本机配置/);
  const { path, ticket } = await saveKey({ ...input, newProvider:true });
  assert.ok(existsSync(path));
  failed(await finishKey({ticket}), /本机配置/);
  assert.ok(existsSync(path));
  configure(provider({path}));
  assert.deepEqual(await finishKey({ticket}), {saved:true});
  assert.deepEqual(await keyStatus(identity),localStatus);
});

test('本机目录按已保存选择提供 CLI 元数据，认证失败、改址和隐藏时不泄漏模型',async t=>{
  const {root,install,configure,calls}=local(t);
  await install();
  const rule={id:providerId,base:baseUrl,visible:true,selected:['deepseek-v4.1-flash','glm-5.3-flash','glm-5.4',
    'gpt-6.3-astra','gpt-6.2-sol'],available:['unused'],capabilities:[
      {id:'glm-5.4',levels:['low','high'],imageInput:false,base_instructions:'ignore this'},
    ]};
  const {routing}=createHandlers({root,fetch:never,readSettings:async()=>({
    pickerV1:JSON.stringify({version:1,rules:[rule]}),
  })});
  const address=await routing({action:'prepare',provider:providerId,base:baseUrl,model:rule.selected[0]});
  const headers={authorization:'Bearer '+readFileSync(address.path,'utf8').trim()};
  const url=address.base+'/models?client_version=0.180.0';
  const get=async()=> (await fetch(url,{headers})).json();
  assert.equal((await fetch(url)).status,403);
  assert.equal((await fetch(url,{headers:{...headers,origin:'https://example.invalid'}})).status,403);
  assert.equal((await fetch(address.base+'/models/other',{headers})).status,404);
  const {models}=await get();
  assert.deepEqual(models.map(m=>m.slug),rule.selected.slice(0,3));
  assert.equal(models[0].display_name,'DeepSeek V4.1 Flash');
  for(const m of models) {
    assert.equal(m.context_window,1_000_000);
    assert.equal(m.supports_search_tool,true);
  }
  assert.deepEqual(models[0].supported_reasoning_levels.map(l=>l.effort),['none','low','high','max']);
  assert.equal(models[1].default_reasoning_level,'max');
  assert.deepEqual(models[1].input_modalities,['text','image']);
  assert.deepEqual(models[2].input_modalities,['text']);
  for(const secret of [baseUrl,apiKey,providerId,'ignore this'])assert(!JSON.stringify(models).includes(secret));
  rule.visible=false;
  assert.deepEqual(await get(),{models:[]});
  rule.visible=true;
  rule.selected=['glm-5.4'];
  assert.deepEqual((await get()).models.map(m=>m.slug),rule.selected);
  configure(provider({base:otherUrl}));
  assert.deepEqual(await get(),{models:[]});
  assert.equal(calls.length,0);
});

test('网关窗口独立于推理档位，过滤输出上限、无效值和重复记录', async()=>{
  const {discover}=fixture({fetch:async()=>Response.json({data:[
    {id:'a',context_length:131072,supports_search_tool:false},
    {id:'a',context_window:600000,reasoning_levels:['high']},
    {id:'b',max_tokens:1024,max_output_tokens:1024},
    {id:'c',contextWindow:-1,max_model_len:'1000000'},
    {id:'d',context_window:1.2,context_length:2**40},
    {id:'e',max_context_length:262144},
  ]})});
  assert.deepEqual((await discover({baseUrl,apiKey})).capabilities,[
    {id:'a',levels:['high'],contextWindow:131072,supportsSearchTool:false},
    {id:'e',contextWindow:262144},
  ]);
});
