import { reasoning } from './reasoning.mjs';
import { providerNames } from './provider-name.mjs';

// The same model ID can belong to multiple providers, each with its own effort settings.
export function directory(spec, profiles = reasoning(), names = providerNames()) {
  const { normalizeName, displayName } = names;
  const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_.-]{1,90}$/.test(id)
    && (id === 'openai' || !/^(?:__proto__|constructor|prototype|codex|openai|codexhost|codex_vscode_copilot)$/i.test(id));
  const validModel = id => typeof id === 'string' && /^[\w][\w.:/@+-]{0,190}$/.test(id)
    && !/^(?:(?:codexhost|codex|chdm-[^/]*)\/|sk-|https?:|auto$)/i.test(id);

  function endpoint(raw) {
    try {
      if (typeof raw !== 'string' || raw.length > 2048 || !/^https:\/\/[^/]/i.test(raw) ||
          /[\s\x00-\x1f\x7f\\?#]/.test(raw) || raw.split('/')[2].includes('@')) return null;
      const url = new URL(raw);
      if (url.protocol !== 'https:' || url.username || url.password ||
          /sk-[\w-]{12,}/i.test(decodeURIComponent(url.href))) return null;
      return url.host;
    } catch { return null; }
  }

  function entries(result, rules = []) {
    if (!Array.isArray(result?.data) || result.canChangeDefault === false || !Array.isArray(rules)) return [];
    const candidates = [];
    const counts = new Map();
    for (const p of result.data) {
      const id = p?.id;
      if (!validId(id) || result.data.filter(row => row?.id === id).length !== 1) continue;
      // An endpoint can serve multiple accounts. Match the exact ID and full
      // URL, and reject ambiguous records even if the first one looks valid.
      const matches = rules.filter(r => r?.id === id);
      const saved = matches.length === 1 ? matches[0] : null;
      const base = p.baseUrl || '';
      const rule = saved?.visible === true && saved.base === base && Array.isArray(saved.selected) ? saved : null;
      const models = [...new Set((rule?.selected || []).filter(validModel))].slice(0, 300);
      if (id === 'openai') {
        if (p.settings?.type && p.settings.type !== 'openai') continue;
        // The account can still be the source of a handoff with no selected targets.
        candidates.push({ id, ...spec.openai, base: '', address: '', rule, models });
        continue;
      }
      const address = endpoint(base);
      const label = displayName(p.name || id);
      if (p.settings?.type !== 'customGateway' || !address || !label || !models.length) continue;
      const key = normalizeName(label);
      counts.set(key, (counts.get(key) || 0) + 1);
      candidates.push({ id, label, address, base, prefix: 'chdm-' + id, rule, models });
    }
    return candidates.filter(p => p.id === 'openai' || counts.get(normalizeName(p.label)) === 1);
  }

  function build(p, rows, primary) {
    const personal = p.id === 'openai';
    // A stale preference must never revive a hidden or removed account model.
    const hidden = new Set(rows.filter(m => m?.hidden).map(m => m.model));
    const available = new Map(rows.filter(m => validModel(m?.model) && !hidden.has(m.model)).map(m => [m.model, m]));
    // A catalog supplies capabilities, never an implicit selection.
    return p.models.flatMap(model => {
      const native = available.get(model);
      if (hidden.has(model) || (personal && !native)) return [];
      const profile = profiles.fromRule(model, p.id, p.rule, native);
      const { pinned, levels, preferred } = profile;
      const title = String(native?.displayName || model).replace(/[·\r\n\t]/g, ' ').trim().slice(0, 120);
      return [{
        slug: p.id === primary ? model : p.prefix + '/' + model,
        displayName: title + ' · ' + p.label,
        provider: p.id, label: p.label, address: p.address, base: p.base, model,
        effort: pinned || preferred, efforts: pinned ? [pinned] : levels, pinned,
      }];
    });
  }
  return { entries, build, validModel };
}
