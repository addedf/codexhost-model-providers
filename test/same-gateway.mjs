// Two independent provider identities deliberately share both endpoint and model.
export const base = 'https://shared.invalid/v1';
export const gateways = [
  { id: 'alpha', name: 'Alpha', selected: ['shared', 'vendor/manual'] },
  { id: 'beta', name: 'Beta', selected: ['shared'] },
];
export const rules = gateways.map(({ id, selected }) => ({
  id, base, visible: true, available: [...selected, 'unchecked'], selected,
}));
export const choices = gateways.flatMap(({ id, name, selected }) => selected.map(model => ({
  provider: id, model, label: name, alias: 'chdm-' + id + '/' + model,
})));

export function fixture() {
  const providers = {
    defaultProviderId: 'openai', canChangeDefault: true,
    data: [
      { id: 'openai', name: 'Native account', settings: { type: 'openai' } },
      ...gateways.map(({ id, name }) => ({ id, name, baseUrl: base, settings: { type: 'customGateway' } })),
    ],
  };
  const pages = [
    { data: [{ model: 'shared', displayName: 'Shared', defaultReasoningEffort: 'ultra',
      supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'ultra' }] }], nextCursor: 'two' },
    { data: [{ model: 'second' }, { model: 'hidden', hidden: true }], nextCursor: null },
  ];
  const calls = [];
  async function ask(method, params) {
    calls.push({ method, params });
    if (method === 'modelProvider/list') return structuredClone(providers);
    if (method === 'model/list') return structuredClone(pages[params.cursor ? 1 : 0]);
    throw Error('Unexpected request');
  }
  return { ask, providers, pages, calls, rules: structuredClone(rules) };
}
