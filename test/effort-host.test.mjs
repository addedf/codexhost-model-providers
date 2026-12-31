import assert from 'node:assert/strict';
import test from 'node:test';
import { catalog, validateSelection } from '../src/host.mjs';
import { reasoning } from '../src/reasoning.mjs';
import { fixture } from './same-gateway.mjs';

test('same endpoint and model have independent pins that can be removed', async () => {
  const { ask, rules } = fixture();
  rules.push({ id:'openai', base:'', visible:true, selected:['shared'] });
  for (const [i, level] of ['low', 'max'].entries()) {
    rules[i].capabilities = [{ id: 'shared', levels: [level, 'high'], preferred: 'high' }];
    rules[i].efforts = [{ id: 'shared', level }];
  }
  const { rows } = await catalog(ask, rules);
  assert.deepEqual(rows.filter(r => r.model === 'shared').map(r => [r.provider, r.effort, r.efforts, r.pinned]), [
    ['openai', 'ultra', ['medium', 'ultra'], null], ['alpha', 'low', ['low'], 'low'], ['beta', 'max', ['max'], 'max'],
  ]);
  const locked = rows.find(r => r.provider === 'alpha');
  const validate = row => validateSelection(ask, rules, 'openai', row);
  await assert.rejects(validate({ ...locked, effort: 'high' }));
  rules[0].efforts = [];
  await assert.rejects(validate(locked));
  const unlocked = (await catalog(ask, rules)).rows.find(r => r.provider === 'alpha');
  assert.equal(unlocked.effort, 'high');
  assert.equal((await validate({ ...unlocked, effort: 'low' })).effort, 'low');
});

test('native efforts use live capabilities over stale preferences', async () => {
  const { ask, pages } = fixture();
  const rule = { id: 'openai', base: '', visible: true, selected: ['shared'],
    capabilities: [{ id: 'shared', levels: ['low'] }], efforts: [{ id: 'shared', level: 'medium' }] };
  const native = async () => (await catalog(ask, [rule])).rows[0];
  assert.equal((await native()).pinned, 'medium');
  rule.efforts[0].level = 'low';
  assert.equal((await native()).pinned, null);
  assert.equal((await native()).effort, 'ultra');
  pages[0].data[0].supportedReasoningEfforts = [];
  assert.deepEqual((await native()).efforts, []);
});

test('unknown models carry no inherited effort and explicit none remains selectable', async () => {
  const { ask, rules } = fixture();
  const manual = async () => (await catalog(ask, rules)).rows.find(r => r.model === 'vendor/manual');
  const before = await manual();
  assert.deepEqual([before.efforts, before.effort, before.pinned], [[], null, null]);
  rules[0].capabilities = [{ id: before.model, levels: ['none', 'minimal', 'ultra'], preferred: 'minimal' }];
  rules[0].efforts = [{ id: before.model, level: 'none' }];
  assert.equal((await manual()).pinned, 'none');
  rules[0].efforts = [];
  assert.deepEqual((await manual()).efforts, ['none', 'minimal']);
});

test('only known gateway families use effort presets, explicit levels always win', () => {
  const profiles = reasoning();
  for (const [id, levels] of [['gpt-5-mini', ['minimal', 'low', 'medium', 'high']],
    ['vendor/gemini-3-pro-preview', ['low', 'high']], ['glm-5.3', ['low', 'high', 'max']],
    ['glm-5.3-flash', ['low', 'high', 'max']]]) {
    assert.deepEqual(profiles.resolve(id).levels, levels);
    assert.deepEqual(profiles.resolve(id, { personal: true }).levels, []);
    assert.deepEqual(profiles.resolve(id, { capability: { levels: [] } }).levels, []);
    assert.deepEqual(profiles.resolve(id + '-unknown').levels, []);
  }
});
