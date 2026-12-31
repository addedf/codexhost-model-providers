// Share display names between the menu and composer. Requests keep the exact IDs.
export function menuName(name) {
  const match = /^(gpt|glm|gemini|deepseek)-(v?\d+(?:\.\d+)*)(?:-(astra|sol|luna|terra|flash|pro|mini))?$/.exec(name);
  if (!match) return name;
  const [, family, version, variant] = match;
  const brand = {gpt:'GPT-', glm:'GLM-', gemini:'Gemini ', deepseek:'DeepSeek '}[family];
  return brand + version.toUpperCase() + (variant ? ' ' + variant[0].toUpperCase() + variant.slice(1) : '');
}
