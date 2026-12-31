// The gateway can restrict a model below its advertised window. Output limits
// (max_tokens, max_output_tokens) are not context window sizes.
export function contextCapabilities(row) {
  const window=[row.context_window,row.contextWindow,row.context_length,row.contextLength,
    row.max_context_length,row.max_model_len].find(v=>Number.isSafeInteger(v)&&v>0&&v<=0x7fffffff);
  const search=row.supports_search_tool??row.supportsSearchTool;
  return {
    ...(window ? {contextWindow:window} : {}),
    ...(typeof search==='boolean' ? {supportsSearchTool:search} : {}),
  };
}

// Only exact, known aliases. Codex applies its effective-window percentage
// itself. Enabling tool search lets Codex defer MCP schemas until needed.
export function contextMetadata(model,capability) {
  const known=/^(?:(?:deepseek\/)?deepseek-v4\.1-flash(?:-\d{4})?|(?:(?:z-ai|zai|zhipu)\/)?glm-(?:5\.3-flash|5\.4))$/.test(model);
  const {contextWindow,supportsSearchTool}=contextCapabilities(capability??{});
  const window=contextWindow??(known?1_000_000:null);
  return {
    ...(window ? {context_window:window} : {}),
    supports_search_tool:supportsSearchTool??known,
  };
}
