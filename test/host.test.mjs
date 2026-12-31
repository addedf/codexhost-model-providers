import assert from 'node:assert/strict';
import test from 'node:test';
import spec from '../src/catalog.json' with { type: 'json' };
import { catalog, providerLabel, validateSelection } from '../src/host.mjs';
import { base, choices, fixture } from './same-gateway.mjs';

const accountRule = { id:'openai', base:'', visible:true, selected:['shared','second'] };

test('provider labels require a unique supplier and exclude internal routes and URLs',()=>{
  const gateway={id:'gateway',name:'GPT',settings:{type:'customGateway'}};
  const result={defaultProviderId:'openai',data:[{id:'openai'},gateway,{...gateway,id:'chdm_local_router'}]};
  assert.equal(providerLabel(result),'ChatGPT');
  assert.equal(providerLabel(result,'gateway'),'GPT');
  assert.equal(providerLabel(result,'chdm_local_router'),undefined);
  assert.equal(providerLabel(result,'missing'),undefined);
  gateway.name='https://secret.invalid';
  assert.ok(!providerLabel(result,'gateway'));
  result.data.push(gateway);
  assert.equal(providerLabel(result,'gateway'),undefined);
});

test('only an explicit account selection fetches the local catalog across pages', async () => {
  const { ask, calls } = fixture();
  assert.deepEqual(spec, { openai: { label: 'ChatGPT', prefix: 'codex' } });
  const { providers, rows } = await catalog(ask, [accountRule]);
  assert.deepEqual(providers.map(p => p.id), ['openai']);
  assert.deepEqual(rows.map(r => r.slug), ['shared', 'second']);
  assert.deepEqual(calls, [
    { method: 'modelProvider/list', params: {} },
    { method: 'model/list', params: { modelProvider: 'openai', includeHidden: false, limit: 100 } },
    { method: 'model/list', params: { modelProvider: 'openai', includeHidden: false, limit: 100, cursor: 'two' } },
  ]);
});

test('unselected account stays a handoff source without adding models or accepting stale targets', async () => {
  const { ask, rules, calls } = fixture();
  const target = (await catalog(ask, [...rules, accountRule], 'alpha')).rows.find(r=>r.provider==='openai');
  assert.equal(target.model,'shared');
  calls.length = 0;
  for (const extras of [[], [accountRule,accountRule], [{...accountRule,visible:false}],
    [{...accountRule,selected:[]}], [{...accountRule,selected:['codex/shared','auto']}],
    [{...accountRule,base:'https://stale.invalid'}]]) {
    for (const source of [undefined,'openai','alpha','beta']) {
      const { providers, rows } = await catalog(ask, [...rules,...extras], source);
      assert.equal(providers.find(p=>p.id==='openai').label,'ChatGPT');
      assert.deepEqual(rows.map(r=>[r.provider,r.model]),choices.map(c=>[c.provider,c.model]));
    }
    await assert.rejects(validateSelection(ask, [...rules,...extras], 'alpha', target));
  }
  assert.ok(calls.every(c=>c.method==='modelProvider/list'));
});

test('same endpoint and model keep distinct provider identities, including in scoped menus', async () => {
  const { ask, rules, calls, providers } = fixture();
  rules.push(accountRule);
  for (const source of ['openai', 'alpha', 'beta']) {
    const { rows } = await catalog(ask, rules, source);
    assert.equal(rows.length, 5);
    assert.equal(new Set(rows.map(r => r.slug)).size, rows.length);
    for (const { provider, label, model, alias } of choices) {
      const target = rows.find(r => r.slug === (provider === source ? model : alias));
      assert.deepEqual([target.provider, target.label, target.model, target.base, target.address],
        [provider, label, model, base, 'shared.invalid']);
      assert.deepEqual(await validateSelection(ask, rules, source, target), target);
    }
    assert.equal(rows.find(r => r.provider === 'openai').slug, source === 'openai' ? 'shared' : 'codex/shared');
  }
  assert.equal(providers.defaultProviderId, 'openai');
  assert.ok(calls.every(c => c.method === 'modelProvider/list' || c.params.modelProvider === 'openai'));
});

test('an explicit selection is required even for the active gateway and legacy + names', async () => {
  const { ask, providers, rules: [rule] } = fixture();
  providers.data[1].name = '+Alpha';
  for (const rules of [[], [rule, rule], [{ ...rule, visible: false }], [{ ...rule, visible: undefined }],
    [{ ...rule, visible: 'true' }], [{ ...rule, selected: [] }], [{ ...rule, selected: undefined }],
    [{ ...rule, base: base + '/different' }], [{ ...rule, selected: ['codex/shared', 'chdm-beta/shared', 'auto'] }]]) {
    const { rows } = await catalog(ask, rules, 'alpha');
    assert.deepEqual(rows, []);
  }
  providers.canChangeDefault = false;
  assert.deepEqual(await catalog(ask, [rule]), { providers: [], rows: [] });
});

test('no insecure endpoints, duplicate IDs, ambiguous labels, or provider impersonation', async () => {
  for (const url of ['http://shared.invalid', 'https://user@shared.invalid', 'https://@shared.invalid', base + '?x', base + '#x',
    'https://shared.invalid\\other', 'https:///shared.invalid', 'https://shared.invalid/ /']) {
    const { ask, providers, rules } = fixture();
    providers.data[1].baseUrl = rules[0].base = url;
    assert.ok(!(await catalog(ask, rules)).providers.some(p => p.id === 'alpha'));
  }
  for (const name of ['Ｃhat GPT', 'openai', 'A · B', 'A\u202eB', 'Beta ✔', base, 'x'.repeat(27)]) {
    const { ask, providers, rules } = fixture();
    providers.data[1].name = name;
    assert.ok(!(await catalog(ask, rules)).providers.some(p => p.id === 'alpha'));
  }
  const { ask, providers, rules } = fixture();
  providers.data[1].name = 'B E T A';
  assert.deepEqual((await catalog(ask, rules)).providers.map(p => p.id), ['openai']);
  providers.data[1].name = 'Alpha';
  providers.data.push({ ...providers.data[1] });
  assert.deepEqual((await catalog(ask, rules)).providers.map(p => p.id), ['openai', 'beta']);
  providers.data[0].settings.type = 'customGateway';
  assert.deepEqual((await catalog(ask, rules)).providers.map(p => p.id), ['beta']);
});

test('saved native IDs never introduce hidden, removed or duplicate-hidden models', async () => {
  const { ask, pages } = fixture();
  pages[1].data.push({ model: 'shared', hidden: true });
  const account = { id: 'openai', base: '', visible: true, selected: ['hidden', 'removed', 'shared', 'second'] };
  assert.deepEqual((await catalog(ask, [account])).rows.map(r => r.model), ['second']);
  assert.deepEqual((await catalog(ask, [{ ...account, selected: [] }])).rows, []);
});

test('custom models survive empty, malformed and incomplete native catalogs', async () => {
  for (const response of [{ data: [] }, null, { data: [], nextCursor: 'two' }]) {
    const { ask, pages, rules, calls } = fixture();
    rules.push(accountRule);
    pages[0] = pages[1] = response;
    const { rows } = await catalog(ask, rules);
    assert.deepEqual(rows.map(r => r.slug), choices.map(c => c.alias));
    assert.ok(calls.length <= 3);
  }
});

test('revalidation rejects redirection, stale rules, renamed providers and path changes', async () => {
  const { ask, providers, rules } = fixture();
  const target = (await catalog(ask, rules)).rows.find(r => r.provider === 'alpha');
  const check = row => validateSelection(ask, rules, 'openai', row);
  for (const change of [{ provider: 'beta' }, { model: 'unchecked' }, { slug: 'chdm-beta/shared' },
    { label: 'Beta' }, { effort: 'high' }, { base: base + '/moved' }]) {
    await assert.rejects(check({ ...target, ...change }));
  }
  rules[0].visible = false;
  await assert.rejects(check(target));
  rules[0].visible = true;
  providers.data[1].name = 'Renamed';
  await assert.rejects(check(target));
  providers.data[1].name = 'Alpha';
  providers.data[1].baseUrl = rules[0].base = base + '/moved';
  await assert.rejects(check(target));
});
