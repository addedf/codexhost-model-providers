// Shared by the settings panel and the desktop model menu.
// Only Responses effort values are emitted. A gateway can describe its own
// translation to native provider APIs by returning an explicit model catalog.
export function reasoning() {
  const values=['none','minimal','low','medium','high','xhigh','max'];
  const titles={none:'关闭',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'超高',max:'最高',ultra:'Ultra'};
  function preset(id) {
    const name=id.toLowerCase().split('/').pop().replace(/-20\d\d-?\d\d-?\d\d$/,'');
    if(['glm-5.3','glm-5.3-flash','glm-5.4'].includes(name))return ['low high max','max'];
    if(name==='glm-5.2')return ['max','max'];
    if(/^(?:deepseek|ds)-(?:flash|v4(?:\.1)?-(?:flash|pro)(?:-\d{4})?)$/.test(name))return ['none low high max','high'];
    if(/^gemini-(?:3-pro(?:-preview)?)$/.test(name))return ['low high','high'];
    if(/^gemini-(?:3\.1-pro(?:-preview)?|3\.8-flash|4-carbon)$/.test(name))return ['low medium high',name.includes('pro')?'high':'medium'];
    if(/^gemini-3(?:\.[156])?-flash(?:-lite)?(?:-preview)?$/.test(name))return ['minimal low medium high',name.includes('lite')?'minimal':name.includes('3.6')?'medium':'high'];
    if(/^gemini-4-(?:neon|hydrogen)$/.test(name))return ['low medium high xhigh','high'];
    if(/^gemini-(?:4-)?helium$/.test(name))return ['minimal low medium high xhigh','high'];
    if(/^gemini-2\.5-flash(?:-lite)?$/.test(name))return ['none low medium high','medium'];
    if(name==='gemini-2.5-pro')return ['low medium high','medium'];
    if(/^gpt-(?:6\.3-astra|6\.2-(?:sol|astra)|6\.1-(?:sol|terra)|6-(?:astra|sol|luna)|5\.6-(?:sol|terra|luna))$/.test(name))return ['low medium high xhigh max','medium'];
    if(/^gpt-5\.(?:2|4(?:-mini|-nano)?)$/.test(name))return ['none low medium high xhigh','medium'];
    if(name==='gpt-5.5')return ['low medium high xhigh','medium'];
    if(/^gpt-5(?:-mini|-nano)?$/.test(name))return ['minimal low medium high','medium'];
    if(/^(?:o3|o4-mini|gpt-5-codex)$/.test(name))return ['low medium high','medium'];
    return null;
  }
  function resolve(id,{personal=false,capability,native,choice}={}) {
    const allowed=personal?[...values,'ultra']:values;
    const clean=list=>Array.isArray(list)?allowed.filter(x=>list.includes(x)):[];
    const explicit=clean(capability?.levels);
    let levels=[],preferred,source='unknown';
    if(personal&&native){
      const options=native.supportedReasoningEfforts;
      levels=clean(Array.isArray(options)?options.map(x=>x?.reasoningEffort):[]);
      preferred=native.defaultReasoningEffort;source='native';
    }else if(Array.isArray(capability?.levels)){
      levels=explicit;preferred=capability.preferred;source=personal?'native':'gateway';
    }else if(!personal){
      const known=preset(id);
      if(known){levels=known[0].split(' ');preferred=known[1];source='preset';}
    }
    const pinned=levels.includes(choice)?choice:null;
    if(!levels.includes(preferred))preferred=levels.includes('medium')?'medium':levels[0]||null;
    return {levels,source,preferred,pinned};
  }
  function fromRule(id,provider,rule,native) {
    const find=arr=>Array.isArray(arr)?arr.find(x=>x?.id===id):null;
    return resolve(id,{personal:provider==='openai',native,capability:find(rule?.capabilities),choice:find(rule?.efforts)?.level});
  }
  function normalize(profile,value){
    if(profile.pinned)return profile.pinned;
    if(!profile.levels.length)return null;
    if(profile.levels.includes(value))return value;
    if(value==='ultra'&&profile.levels.includes('max'))return 'max';
    return profile.preferred;
  }
  return {values,titles,resolve,fromRule,normalize};
}
