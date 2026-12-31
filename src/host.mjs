import spec from './catalog.json' with { type: 'json' };
import { directory } from './directory.mjs';
import { providerNames } from './provider-name.mjs';
import { routerId } from './inplace.mjs';

// A hidden gateway can still serve an existing conversation.
export function providerLabel(result, id=result?.defaultProviderId) {
  if (!id || id===routerId) return;
  const matches=result?.data?.filter(p=>p?.id===id);
  if (matches?.length!==1) return;
  const [p]=matches;
  if (id==='openai') return spec.openai.label;
  if (p.settings?.type==='customGateway') return providerNames().displayName(p.name || id);
}

// ask is the local desktop manager's sendRequest, returning the RPC result.
// A custom selection comes entirely from local preferences. Opening the menu
// never discovers models remotely or probes a provider's credentials.
export async function pickerCatalog(ask, rules, primary, dir = directory(spec)) {
  const result = await ask('modelProvider/list', {});
  const source = primary ?? result?.defaultProviderId;
  const enabled = dir.entries(result, rules);
  // Preserve the account endpoint for a later summary request, even though
  // the built-in account does not display its base URL on menu rows.
  const providers = enabled.map(({ id, label, address, base }) => ({
    id, label, address, base: id === 'openai' ? (result.data.find(p => p?.id === id)?.baseUrl ?? '') : base,
  }));
  const custom = enabled.filter(p => p.id !== 'openai').flatMap(p => dir.build(p, [], source));
  // The host can spend seconds rebuilding the account catalog after a
  // provider change. Fetch it separately so the local rows stay interactive.
  async function accountRows() {
    const provider = enabled.find(p => p.id === 'openai');
    if (!provider?.models.length) return [];
    const account = [];
    let cursor;
    const seen = new Set();
    try {
      do {
        const page = await ask('model/list', {
          modelProvider: 'openai', includeHidden: false, limit: 100,
          ...(cursor ? { cursor } : {}),
        });
        if (!Array.isArray(page?.data)) throw Error('模型列表不可用');
        account.push(...page.data);
        cursor = page.nextCursor;
        if (!cursor) break;
        if (typeof cursor !== 'string' || seen.has(cursor) || seen.size >= 7) throw Error('模型分页异常');
        seen.add(cursor);
      } while (cursor);
    } catch {
      // Discard incomplete account data. Explicitly saved gateway IDs are
      // independent of the account catalog, including manually added IDs.
      return [];
    }
    return dir.build(provider, account, source);
  }
  return { source, label:providerLabel(result,source), providers, custom, accountRows };
}

export async function catalog(ask, rules, primary, dir) {
  const { providers, custom, accountRows } = await pickerCatalog(ask, rules, primary, dir);
  // Full snapshots preserve the host's provider order.
  const account = await accountRows();
  const rows = providers.flatMap(p => p.id === 'openai' ? account : custom.filter(r => r.provider === p.id));
  return { providers, rows };
}

// Re-read current providers and freshly loaded rules immediately before use.
// Never send a menu slug or any other untrusted row properties to the server.
export async function validateSelection(ask, rules, primary, target, dir = directory(spec)) {
  // A custom row depends solely on the current provider records and its
  // saved rule. Never wait for an unrelated account catalog on selection.
  const { custom, accountRows } = await pickerCatalog(ask, rules, primary, dir);
  const rows = target?.provider === 'openai' ? await accountRows() : custom;
  const keys = ['slug', 'provider', 'model', 'base', 'address', 'label', 'displayName', 'pinned'];
  const matches = rows.filter(row => keys.every(key => row[key] === target?.[key]));
  const row = matches[0];
  if (matches.length !== 1 || !Array.isArray(target.efforts) ||
      row.efforts.length !== target.efforts.length || row.efforts.some((v, i) => target.efforts[i] !== v) ||
      (row.efforts.length ? !row.efforts.includes(target.effort) : target.effort !== null)) {
    throw Error('供应商、模型或思考档位已变更，请重新选择。');
  }
  return { ...row, effort: target.effort };
}
