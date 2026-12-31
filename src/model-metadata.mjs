import {directory} from './directory.mjs';
import {menuName} from './model-name.mjs';
import {contextMetadata} from './context.mjs';

const dir=directory({});
// The CLI merges this response with its own bundled catalog by slug.
// Don't replace the native GPT instructions, context windows or tool policy.
const bundled=/^gpt-(?:6\.3-astra|6\.2-(?:astra|sol)|6\.1-(?:sol|terra)|6-(?:astra|sol|luna)|5\.6-(?:sol|terra|luna))$/;
function imageInput(id,rule) {
  const explicit=Array.isArray(rule.capabilities) && rule.capabilities.find(c=>c?.id===id);
  if(typeof explicit?.imageInput==='boolean')return explicit.imageInput;
  return /^(?:deepseek\/)?deepseek-(?:flash|v4\.1-flash(?:-\d{4})?|v4-flash-vision-exp)$/.test(id)
    || /^(?:(?:z-ai|zai|zhipu)\/)?glm-(?:5\.4|5\.3-flash|5v-turbo|4\.6v(?:-flashx?)?)$/.test(id)
    || /^(?:google\/|models\/)?gemini-(?:2\.5-(?:pro|flash(?:-lite)?)|3(?:\.1)?-pro|3(?:\.[1568])?-flash(?:-lite)?|4-(?:neon|carbon|hydrogen)|helium)(?:-preview)?$/.test(id);
}

// Only return local, typed data. The catalog has no access to gateway keys,
// message history or remote model instructions. Routing remains per thread.
export function modelMetadata(data,rules) {
  const entries=new Map();
  for(const p of dir.entries({data},rules)) {
    for(const {model,effort,efforts} of dir.build(p,[])) {
      if(bundled.test(model))continue;
      const image=imageInput(model,p.rule);
      const caps=p.rule.capabilities;
      const context=contextMetadata(model,Array.isArray(caps)?caps.find(c=>c?.id===model):null);
      const prior=entries.get(model);
      if(prior) {
        // A catalog has one entry per slug even for different providers.
        if(!image)prior.input_modalities=['text'];
        prior.supports_search_tool &&= context.supports_search_tool;
        if(context.context_window)
          prior.context_window=Math.min(prior.context_window??Infinity,context.context_window);
        prior.supported_reasoning_levels=prior.supported_reasoning_levels.filter(x=>efforts.includes(x.effort));
        if(!prior.supported_reasoning_levels.some(x=>x.effort===prior.default_reasoning_level))
          prior.default_reasoning_level=prior.supported_reasoning_levels[0]?.effort??null;
        continue;
      }
      entries.set(model,{
        ...context,
        slug:model,display_name:menuName(model),description:'',priority:entries.size+1,
        visibility:'list',supported_in_api:true,default_reasoning_level:effort,
        supported_reasoning_levels:efforts.map(effort=>({effort,description:effort})),
        input_modalities:image?['text','image']:['text'],shell_type:'unified_exec',
        truncation_policy:{mode:'tokens',limit:10000},support_verbosity:false,
        experimental_supported_tools:[],base_instructions:'',use_responses_lite:false,
      });
    }
  }
  return {models:[...entries.values()]};
}
