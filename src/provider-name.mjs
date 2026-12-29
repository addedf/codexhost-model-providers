// Settings and the desktop menu compare names with the same normalization.
export function providerNames() {
  const normalizeName = value => String(value ?? '').normalize('NFKC').replace(/[\s\u200b]+/gu, '').toLowerCase();
  const unsafeText = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
  function validProviderName(value) {
    if (typeof value !== 'string' || value.length > 52 || [...value].length > 26 || unsafeText.test(value)) return false;
    const key = normalizeName(value);
    if (!key || key.startsWith('+') || key.includes('·') || /[✓✔]$/u.test(key) || key === 'openai' || key === 'chatgpt') return false;
    // Plain hostnames are valid default names. Never echo a URL or a token.
    if (/https?:|:\/\/|^\/\/|^(?:sk[-_]|rk[-_]|ghp_|github_pat_)|(?:api[-_]?key|token|secret)[:=]/u.test(key)) return false;
    return !/(?:^|[^a-z0-9])(?:sk[-_]|rk[-_]|bearer\s+)/iu.test(value.normalize('NFKC'));
  }
  function displayName(value) {
    if (typeof value !== 'string' || unsafeText.test(value)) return '';
    const title = value.trim().replace(/^\+/u, '').trim();
    return validProviderName(title) ? title : '';
  }
  return { normalizeName, validProviderName, displayName };
}
