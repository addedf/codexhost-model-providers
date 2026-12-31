import {routerId} from './inplace.mjs';
import {contextCapabilities} from './context.mjs';
import { reasoning } from './reasoning.mjs';
import { providerNames } from './provider-name.mjs';
import { effortPicker } from './effort-picker.mjs';
import { installMenu } from './renderer.mjs';
import panelStyles from './panel.css';

(() => {
  'use strict';
  const title={en:'Model Providers','zh-CN':'模型供应商'};
  const owned=id=>/^chdm_[0-9a-f]{16}$/.test(id);
  const valid=x=>typeof x==='string'&&/^[\w][\w.:/@+-]{0,190}$/.test(x)&&!/^(?:(?:codexhost|codex|chdm-[^/]+)\/|sk-|https?:|auto$)/i.test(x);
  const distinct=xs=>Array.from(new Set(xs.filter(valid))).slice(0,300);
  const {normalizeName,validProviderName,displayName}=providerNames();
  const makePicker=effortPicker;
  const label=p=>{
    if(p.id==='openai')return 'ChatGPT';
    return displayName(p.name,p.id)||p.id;
  };
  const address=raw=>{
    try{
      if(typeof raw!=='string'||raw.length>2048||!/^https:\/\/[^/]/i.test(raw)||/[\s\x00-\x1f\x7f\\?#]/.test(raw))return '';
      const url=new URL(raw);
      if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||/sk-[\w-]{12,}/i.test(decodeURIComponent(url.href)))return '';
      return url.href.replace(/\/+$/,'');
    }catch{return '';}
  };
  const clean=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const display=id=>id.replace(/^gpt-(\d+(?:\.\d+)?)-([a-z])/i,(_,n,c)=>'GPT-'+n+' '+c.toUpperCase());
  const isLocal=p=>p.id!==routerId && (p.id==='openai'||p.settings?.type==='customGateway');
  const profiles=reasoning();
  const symbols={
    pencil:'<path d="m15 5 4 4M4 20l4.4-1 12-12a2.8 2.8 0 0 0-4-4l-12 12L4 20Z"/>',
    eye:'<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    conceal:'<path d="m3 3 18 18M10 5q7-1 12 7a18 18 0 0 1-3 4m-3 2Q8 22 2 12a18 18 0 0 1 4-5m4 3a3 3 0 0 0 4 4"/>',
    tick:'<path d="m5 12 4 4L19 6"/>',
    search:'<circle cx="10.5" cy="10.5" r="6.8"/><path d="m16 16 5 5"/>',
    refresh:'<path d="M20 9a8.5 8.5 0 0 0-15-3L3 9m0-5v5h5M4 15a8.5 8.5 0 0 0 15 3l2-3m0 5v-5h-5"/>',
    plus:'<path d="M12 4v16M4 12h16"/>',
    left:'<path d="m14 5-7 7 7 7"/>',
    right:'<path d="m10 6 6 6-6 6"/>',
    globe:'<circle cx="12" cy="12" r="9.4"/><ellipse cx="12" cy="12" rx="4.2" ry="9.4"/><path d="M3 12h18"/>',
    user:'<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a6 6 0 0 1 6-5h4a6 6 0 0 1 6 5v2"/>',
    chevron:'<path d="m6 9 6 6 6-6"/>',
  };
  const icon=(key,size=16)=>'<svg aria-hidden="true" width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'+symbols[key]+'</svg>';
  const mark=p=>icon(p.id==='openai'?'user':'globe',19);
  const search=(id,what)=>'<label class="search">'+icon('search',17)+'<input type="search" id="'+id+'" placeholder="'+what+'" aria-label="'+what+'"></label>';
  const field=(name,html)=>'<div class="field"><span>'+name+'</span>'+html+'</div>';
  const options=(values,selected)=>values.map(([value,text])=>'<option value="'+clean(value)+'"'+(value===selected?' selected':'')+'>'+clean(text)+'</option>').join('');
  const dropdown=(id,values,selected,title)=>'<div class="dropdown"><select id="'+id+'" aria-label="'+clean(title)+'">'+options(values,selected)+'</select>'+icon('chevron',14)+'</div>';
  const empty=text=>'<div class="empty">'+clean(text)+'</div>';
  const problem=message=>Object.assign(new Error('Provider manager operation failed'),{userMessage:message});
  function mount(root,ctx) {
    const shell=root.ownerDocument.createElement('div');
    root.append(shell);
    const dom=shell.attachShadow({mode:'open'});
    const doc=shell.ownerDocument;
    const css=doc.createElement('style');css.textContent=styles;
    const pane=doc.createElement('main');
    dom.append(css,pane);
    const $=selector=>pane.querySelector(selector);
    let gone=false,working=false,sequence=0,providers=[],primary=null,rules=[],edit=null;
    let storageRevision='';
    function setTheme(){
      // Settings can use a different appearance from the main application.
      let background;
      for(let node=root;node;node=node.parentElement||node.getRootNode().host){
        const rgb=doc.defaultView.getComputedStyle(node).backgroundColor.match(/[\d.]+/g)?.map(Number);
        if(rgb?.length>=3&&(rgb[3]??1)>.85){background=rgb;break;}
      }
      const color=doc.defaultView.getComputedStyle(root).color.match(/\d+/g);
      pane.classList.toggle('dark',background?background[0]*.3+background[1]*.59+background[2]*.11<125:Number(color?.[0])>150);
    }
    setTheme();
    const observer=new MutationObserver(setTheme);
    for(let node=root;node;node=node.parentElement||node.getRootNode().host){
      observer.observe(node,{attributes:true,attributeFilter:['class','style','data-theme']});
    }
    function status(text,error=false){
      if(gone)return;
      const area=$('[role=status]');
      if(area){area.textContent=text;area.classList.toggle('error',error);area.hidden=!text;}
    }
    async function job(task){
      if(working||gone)return;
      working=true;
      pane.setAttribute('aria-busy','true');
      pane.inert=true;
      try{await task();}catch(e){
        if(!gone)status(e?.userMessage||'页面处理失败。请重新打开模型供应商设置。',true);
      }finally{
        working=false;
        pane.inert=false;
        pane.removeAttribute('aria-busy');
      }
    }
    async function rpc(method,params={}){
      const route=window.__codexhostHostRoutingV1?.forHost?.('local');
      if(!route||route.hostId!=='local'||typeof route.manager?.sendRequest!=='function')
        throw problem('请从本机 codexhost 增强模式打开设置，等待本地 Codex 连接后刷新。');
      try{return await route.manager.sendRequest(method,params);}
      catch(e){
        if(e?.data?.config_write_error_code==='configVersionConflict'||e?.code===-32009)
          throw problem('配置已被其他窗口修改，请刷新后再保存。');
        if(method==='config/batchWrite')throw problem('Codex 配置写入失败，请检查文件权限并刷新后重试。');
        throw problem('本机 Codex 无法读取供应商目录，请刷新后重试。');
      }
    }
    function ruleFor(p){return rules.find(r=>r.id===p.id&&r.base===(p.baseUrl||''));}
    function canEdit(p){
      if(p.id==='openai')return true;
      return !!address(p.baseUrl)&&/^[a-zA-Z0-9_.-]{1,90}$/.test(p.id)&&
        !!displayName(p.name||p.id,p.id);
    }
    function selection(rule){
      return Array.isArray(rule?.selected)?distinct(rule.selected):[];
    }
    function shown(p){
      const rule=ruleFor(p);
      return canEdit(p)&&rule?.visible===true&&selection(rule).length>0;
    }
    function renderList(message=''){
      hideSavedKey();
      picker.close();
      edit=null;
      pane.innerHTML='<header><h2>模型供应商</h2></header>'+
        '<div class="toolbar"><b>供应商 <span id="total">'+providers.length+'</span></b>'+search('find','搜索名称、地址或模型')+
        '<button data-op="refresh" class="icon" title="刷新" aria-label="刷新">'+icon('refresh',17)+'</button>'+
        '<button data-op="add">'+icon('plus')+'添加供应商</button></div>'+
        '<div role="status" hidden></div><div class="table"><div class="columns grid"><span>供应商</span><span>模型</span><span class="center">显示</span><span></span></div><div class="cards"></div></div>';
      filterProviders();
      status(message);
    }
    function filterProviders(){
      const q=$('#find').value.trim().toLowerCase();
      let total=0;
      $('.cards').innerHTML=providers.map((p,i)=>{
        const rule=ruleFor(p),active=shown(p),usable=canEdit(p);
        const ids=selection(rule);
        const summary=active?ids.length+' 个模型':p.id==='openai'?'仅原生':'已隐藏';
        const path=p.id==='openai'?'内置账号':address(p.baseUrl)||'请在原生设置中管理此地址';
        if(q&&![label(p),path,...ids].some(s=>String(s).toLowerCase().includes(q)))return '';
        total++;
        const note=p.id===primary?'<small>默认</small>':'';
        return '<section class="card grid" data-row="'+i+'"><div class="identity">'+mark(p)+
          '<div><div class="title"><strong>'+clean(label(p))+'</strong>'+note+
          '</div><div class="meta" title="'+clean(path)+'">'+clean(path)+'</div></div></div>'+
          '<span class="count" title="'+clean(ids.join('、'))+'">'+summary+'</span>'+
          '<button role="switch" aria-label="显示 '+clean(label(p))+'" aria-checked="'+active+'" data-op="toggle" '+
          (!usable?'disabled':'')+' title="'+(p.id==='openai'?'显示带 ChatGPT 标识的模型':'在原生列表中显示')+'"><i></i></button>'+
          '<button class="manage" data-op="edit" aria-label="管理 '+clean(label(p))+' 的模型" '+(!usable?'disabled':'')+'>管理模型'+icon('right',14)+'</button></section>';
      }).join('')||empty('未找到匹配的供应商');
      $('#total').textContent=total;
    }
    async function load(message=''){
      const num=++sequence;
      pane.innerHTML='<header><h2 class="grow">模型供应商</h2><button data-op="refresh">刷新</button></header><div role="status">正在读取本地供应商…</div>';
      const [data,settings]=await Promise.all([rpc('modelProvider/list'),ctx.storage.get().catch(()=>{throw problem('无法读取插件设置，请刷新或重新打开增强模式。');})]);
      if(gone||num!==sequence)return;
      primary=data.defaultProviderId;
      storageRevision=settings?.pickerV1||'';
      const parsed=JSON.parse(storageRevision||'{"version":1,"rules":[]}');
      if(parsed.version!==1||!Array.isArray(parsed.rules))throw problem('插件设置版本不兼容，已保留原设置。');
      rules=parsed.rules;
      if(data.canChangeDefault===false)throw problem('当前管理策略限制修改供应商。');
      providers=data.data.filter(isLocal).sort((a,b)=>Number(b.id===primary)-Number(a.id===primary)||Number(b.id==='openai')-Number(a.id==='openai'));
      renderList(message);
    }
    async function settingsSnapshot(){
      let current;
      try{current=await ctx.storage.get();}catch{throw problem('读取模型选择失败。请刷新插件设置或重新打开增强模式。');}
      if((current?.pickerV1||'')!==storageRevision)throw problem('另一窗口已更新模型，请刷新后再编辑。');
      return current;
    }
    async function persist(id,rule,changedKey=false,warning=''){
      if(gone)return;
      const current=await settingsSnapshot();
      const remaining=rules.filter(r=>r.id!==id);
      if(rule)remaining.push(rule);
      const pickerV1=JSON.stringify({version:1,rules:remaining});
      if(gone)return;
      if(new Blob([pickerV1]).size>900000)throw problem('模型清单过大，请减少候选数量。');
      // A failed response can mean a successful write. Verify the revision
      // before asking the user to retry and never replay a credential update.
      try{await ctx.storage.set({...current,pickerV1});}
      catch{
        const saved=await ctx.storage.get().catch(()=>null);
        if(saved?.pickerV1!==pickerV1)throw problem('模型选择保存失败，请重试。若其他窗口也在编辑，请先刷新。');
      }
      rules=remaining;storageRevision=pickerV1;
      let note=changedKey?'密钥和模型已保存。请新建聊天使用新密钥，已有聊天可能仍沿用旧密钥。':'已保存。重新打开模型列表查看。';
      try{window.dispatchEvent(new CustomEvent('codexhost:model-directory-changed'));}
      catch{note+=' 模型菜单未刷新，请在任务完成后重启增强模式。';}
      await load(note+warning);
    }
    function identity(p){
      return {providerId:p.id,baseUrl:address(p.baseUrl)};
    }
    let viewRequest=0;
    function hideSavedKey(){
      viewRequest++;
      const saved=$('#savedKey'),eye=$('[data-op=reveal]');
      if(!saved||!eye)return;
      saved.value=edit?.masked||'';
      eye.setAttribute('aria-pressed','false');
      eye.title='查看密钥';
      eye.setAttribute('aria-label',eye.title);
      eye.innerHTML=icon('eye',16);
    }
    async function reveal(){
      const saved=$('#savedKey'),eye=$('[data-op=reveal]');
      if(!saved||!edit?.p||edit.keyMode!=='local'||edit.replacing)return;
      if(eye.getAttribute('aria-pressed')==='true')return hideSavedKey();
      const request=++viewRequest;
      const result=await invoke('revealKey',identity(edit.p));
      if(request!==viewRequest||gone||doc.hidden||!saved.isConnected)return;
      if(typeof result.apiKey!=='string'||!result.apiKey)throw problem('无法读取已保存的密钥。');
      // Do not copy plaintext into draft data, settings, attributes or the replacement input.
      saved.value=result.apiKey;
      eye.setAttribute('aria-pressed','true');
      eye.title='隐藏密钥';
      eye.setAttribute('aria-label',eye.title);
      eye.innerHTML=icon('conceal',16);
    }
    function onBlur(){hideSavedKey();picker.close();}
    function onVisibility(){if(doc.hidden)onBlur();}
    // The settings shell handles Escape in document capture, before our
    // shadow root. Only consume it when cancelling a local interaction.
    function onEscape(e){
      if(e.key!=='Escape'||e.isComposing||!e.composedPath().includes(pane))return;
      const target=e.composedPath()[0];
      if(picker.isOpen())picker.close(true);
      else if($('[data-op=reveal]')?.getAttribute('aria-pressed')==='true')hideSavedKey();
      else if(target.id==='name'&&!edit.fresh){target.value=label(edit.p);updateKeyControls();target.blur();}
      else if(target.id==='key'&&edit.replacing)replaceMode(false);
      else return;
      e.preventDefault();
      e.stopPropagation();
    }
    doc.defaultView.addEventListener('keydown',onEscape,true);
    doc.defaultView.addEventListener('blur',onBlur);
    doc.addEventListener('visibilitychange',onVisibility);
    function replaceMode(active){
      hideSavedKey();
      edit.replacing=active;
      $('#key').value='';
      updateKeyControls();
      if(active)requestAnimationFrame(()=>$('#key')?.focus());
    }
    function enteredKey(){
      return edit?.keyMode==='local'&&!edit.replacing?'':$('#key')?.value.trim()||'';
    }
    function updateKeyControls(){
      if(!edit||edit.fresh||edit.personal)return;
      const key=$('#key'),using=edit.keyMode==='local',typed=!!enteredKey();
      key.hidden=using&&!edit.replacing;
      $('.saved').hidden=!key.hidden;
      $('[data-op=replace]').hidden=!using;
      $('[data-op=replace]').textContent=edit.replacing?'撤销':'更换';
      if(key.hidden)hideSavedKey();
      key.placeholder=using?'填写新密钥，留空沿用原密钥':edit.keyMode==='none'?'无需认证，也可填写密钥':'首次填写后保存，以后无需重复输入';
      const renamed=$('#name')&&$('#name').value.trim()!==label(edit.p);
      $('[data-op=save]').textContent=renamed?'保存更改':typed?'保存密钥和选择':'保存选择';
    }
    async function editProvider(p){
      const fresh=!p,existing=p&&ruleFor(p);
      const personal=p?.id==='openai';
      const selected=selection(existing);
      let ids=distinct([...(existing?.available||[]),...selected]);
      const capabilities=new Map((existing?.capabilities||[]).map(c=>[c.id,c]));
      let failed=false;
      if(personal){
        try{
          let cursor;
          for(let page=0;page<3;page++){
            const result=await rpc('model/list',{modelProvider:p.id,includeHidden:false,limit:100,
              ...cursor?{cursor}:{}});
            for(const m of result.data||[]){
              if(!valid(m.model)||m.hidden)continue;
              ids.push(m.model);
              const levels=m.supportedReasoningEfforts?.map(x=>x.reasoningEffort);
              if(levels)capabilities.set(m.model,{id:m.model,levels,preferred:m.defaultReasoningEffort});
            }
            cursor=result.nextCursor;
            if(!cursor||gone)break;
          }
        }catch{failed=true;}
      }
      if(gone)return;
      ids=distinct([...selected,...ids]);
      edit={p,fresh,personal,available:ids,capabilities,onlySelected:false,
        selected:new Set(selected),
        choices:new Map((existing?.efforts||[]).map(v=>[v.id,v.level]))};
      let keyWarning='';
      if(p&&!personal){
        try{
          const state=await invoke('keyStatus',identity(p));
          edit.keyMode=state.mode;
          if(state.mode==='local')edit.masked=state.masked||'••••••••••••';
        }
        catch(e){keyWarning=e.userMessage||'无法读取密钥状态，请检查本机插件服务。';}
        if(gone)return;
      }
      const canRemove=p&&owned(p.id)&&p.id!==primary;
      const showOnSave=p&&(shown(p)||(personal&&!selected.length));
      const show=p?'<label class="check"><input type="checkbox" id="visible" '+(showOnSave?'checked':'')+'>'+
        (personal?'显示带 ChatGPT 标识的模型':'在模型列表中显示')+'</label>':'';
      const keyField=(id,placeholder)=>'<input id="'+id+'" aria-label="API 密钥" type="password" autocomplete="new-password" spellcheck="false" placeholder="'+placeholder+'">';
      const query='<button data-op="discover">'+icon('refresh',15)+'获取模型</button>';
      const editable=p&&!personal&&/^[A-Za-z0-9_-]{1,90}$/.test(p.id);
      const heading=editable?'<div class="edit-name"><input id="name" aria-label="供应商名称" placeholder="供应商名称" autocomplete="off" spellcheck="false" value="'+clean(label(p))+'">'+
        '<button class="icon" data-op="rename" aria-label="编辑供应商名称" title="编辑供应商名称">'+icon('pencil',16)+'</button></div>':
        '<h2>'+(fresh?'添加供应商':clean(label(p))+' 的模型')+'</h2>';
      const form=fresh?
        field('供应商名称','<input id="name" aria-label="供应商名称" maxlength="26" placeholder="选填，默认使用域名" autocomplete="off">')+
        field('基础 URL','<input id="base" aria-label="基础 URL" autocomplete="off" placeholder="https://api.example.invalid/v1" spellcheck="false">')+
        field('身份验证','<div class="auth">'+dropdown('auth',[['key','API 密钥'],['env','环境变量'],['none','无需认证']],'key','身份验证')+
        '<span id="secret">'+keyField('key','输入 API 密钥')+'</span>'+
        '<span id="variable" hidden><input id="env" aria-label="环境变量名" autocomplete="off" spellcheck="false" placeholder="例如 LAB_API_KEY"></span>'+query+'</div>'):
        personal?'':field('基础 URL','<span class="url">'+clean(address(p.baseUrl))+'</span>')+
        field('API 密钥','<div class="auth"><span class="saved" hidden><input id="savedKey" type="text" readonly aria-label="已保存的 API 密钥" autocomplete="off" spellcheck="false">'+
          '<button data-op="reveal" class="icon" aria-label="查看密钥" title="查看密钥" aria-pressed="false">'+icon('eye',16)+'</button></span>'+
          keyField('key','')+'<button class="replace" data-op="replace" hidden>更换</button>'+query+'</div>');
      pane.innerHTML='<button class="back" data-op="back">'+icon('left',15)+'模型供应商</button>'+
        '<div class="heading">'+heading+show+'</div>'+
        (form?'<section class="table form">'+form+'</section>':'')+
        '<div class="toolbar models-bar"><b>模型 <span id="count"></span></b>'+search('findModel','搜索模型')+
        '<div class="seg"><button data-op="every" aria-pressed="true">全部</button><button data-op="chosen" aria-pressed="false">已选</button></div>'+
        '<button data-op="custom" aria-expanded="false">'+icon('plus',15)+'手动添加</button></div>'+
        '<div class="entry" hidden><input id="model" aria-label="模型 ID" placeholder="输入完整模型 ID，按回车添加" autocomplete="off" spellcheck="false"><button data-op="manual">添加</button></div>'+
        '<div role="status" hidden></div><div class="table"><div class="columns modelgrid"><label class="check"><input type="checkbox" id="checkAll" aria-label="全选当前结果">模型名称</label><span>档位来源</span><span>思考强度</span></div>'+
        '<div class="models"></div></div>'+
        '<footer>'+(canRemove?'<button class="danger" data-op="remove">移除供应商</button>':'')+'<div class="grow"></div><button data-op="back">取消</button><button data-op="save" class="primary">'+(fresh?'添加并保存':'保存选择')+'</button></footer>';
      renderModels();
      updateKeyControls();
      if(keyWarning)status(keyWarning,true);
      if(failed)status('暂时无法读取完整的原生模型目录，已保留现有选择。',true);
    }
    function profile(id){
      return profiles.resolve(id,{personal:edit.personal,capability:edit.capabilities.get(id),choice:edit.choices.get(id)});
    }
    const picker=makePicker({pane,clean,icon,profile,titles:profiles.titles,modelAt:i=>edit?.available[i],
      select(i,id,level){
        if(level==='auto')edit.choices.delete(id);
        else if(profile(id).levels.includes(level)){
          edit.choices.set(id,level);
          edit.selected.add(id);
          $('[data-index="'+i+'"]').checked=true;
        }
        updateCount();
      }});
    function filtered(){
      const q=$('#findModel').value.trim().toLowerCase();
      return edit.available.filter(id=>(!edit.onlySelected||edit.selected.has(id))&&
        (!q||id.toLowerCase().includes(q)||display(id).toLowerCase().includes(q)));
    }
    function updateCount(){
      $('#count').textContent=edit.selected.size+' / '+edit.available.length;
      const matches=filtered(),num=matches.filter(id=>edit.selected.has(id)).length;
      const all=$('#checkAll');
      all.disabled=!matches.length;
      all.checked=num>0&&num===matches.length;
      all.indeterminate=num>0&&num<matches.length;
      const clearingAccount=edit.personal&&selection(ruleFor(edit.p)).length>0;
      $('[data-op=save]').disabled=!clearingAccount&&edit.selected.size===0&&!$('#model').value.trim();
    }
    function renderModels(){
      picker.close();
      const scroll=$('.models').scrollTop;
      $('.models').innerHTML=filtered().map(id=>{
        const i=edit.available.indexOf(id),item=profile(id),checked=edit.selected.has(id);
        const desc=item.source==='gateway'&&!item.levels.length?'无可用档位':{native:'原生目录',gateway:'网关返回',preset:'型号预设',unknown:'未声明'}[item.source];
        const select=item.levels.length?picker.button(i,id,item.pinned||'auto'):'<span class="muted" title="未确认该型号支持的档位，不强行指定参数">自动</span>';
        return '<div class="modelgrid modelrow"><label class="model" title="'+clean(id)+'"><input type="checkbox" data-index="'+i+'" '+(checked?'checked':'')+'><span>'+
          clean(display(id))+'</span></label><span class="muted">'+desc+'</span>'+select+'</div>';
      }).join('')||empty(edit.available.length?'没有匹配的模型':'获取网关模型列表，或手动添加模型 ID');
      $('.models').scrollTop=scroll;
      updateCount();
    }
    function addManual(){
      const field=$('#model'),id=field.value.trim();
      if(!valid(id))throw problem('请填写有效的模型 ID，不能包含空格、网址或密钥。');
      if(!edit.available.includes(id)){
        if(edit.available.length>=300)throw problem('每家供应商最多管理 300 个模型。');
        edit.available.unshift(id);
      }
      edit.selected.add(id);field.value='';$('#findModel').value='';
      renderModels();$('.models').scrollTop=0;status('');
    }
    function baseUrl(){
      const base=address($('#base').value.trim());
      if(base&&/\/(?:models|responses|chat\/completions)$/i.test(base))throw problem('请使用基础 URL，去掉末尾的 /models、/responses 或 /chat/completions。');
      if(!base)throw problem('请输入 HTTPS 基础 URL，不要包含凭据、查询参数或片段。');
      return base;
    }
    async function invoke(method,params){
      let out;
      try{out=await ctx.backend.invoke(method,params);}
      catch(e){
        // Transport errors can contain request details. Show only known states.
        // Do not retry key writes or any other call with an uncertain outcome.
        const action={discover:'获取模型',saveKey:'写入密钥',finishKey:'核对保存结果',keyStatus:'读取密钥状态',revealKey:'查看密钥'}[method];
        const listing=await rpc('codexhost/extensions/list',{includeOperations:false}).catch(()=>null);
        const plugin=listing?.extensions?.find(item=>item.id==='model-providers');
        const prefix=action+'失败。';
        if(plugin?.enabled===false)throw problem(prefix+'请在插件中心启用「模型供应商」。');
        if(['inactive','failed','stopped'].includes(plugin?.backendState))
          throw problem(prefix+'插件后台未启动。请在插件中心停用再启用「模型供应商」，然后重新打开本页。');
        if(method==='finishKey'||method==='saveKey')throw problem(prefix+'请先刷新并检查密钥保存状态，再决定是否重试。');
        const timeout=e?.name==='TimeoutError'||/timed? ?out|超时/i.test(String(e?.message||'').slice(0,160));
        throw problem(prefix+(timeout?'本机插件调用超时。':'本机插件调用失败。')+'请在插件中心停用再启用「模型供应商」。');
      }
      if(!out||out.ok===false)throw problem(out?.error||'本机插件服务暂不可用。');
      return out;
    }
    function chooseView(selected){
      edit.onlySelected=selected;
      $('[data-op=every]').setAttribute('aria-pressed',String(!selected));
      $('[data-op=chosen]').setAttribute('aria-pressed',String(selected));
      renderModels();
      $('.models').scrollTop=0;
    }
    async function discover(){
      const base=edit.fresh?baseUrl():address(edit.p.baseUrl);
      const mode=edit.fresh?$('#auth').value:'existing';
      if(mode==='env')throw problem('插件不会读取环境变量，请手动添加模型 ID。');
      const apiKey=mode==='none'?'':enteredKey();
      if(mode==='key'&&!apiKey)throw problem('请输入密钥，或选择无需认证。');
      const params=!apiKey&&!edit.fresh?{...identity(edit.p),useSaved:true}:{baseUrl:base,apiKey};
      status('正在向 '+new URL(base).host+' 查询模型…');
      const {models,capabilities=[]}=await invoke('discover',params);
      if(gone)return;
      const received=distinct(models);
      if(!received.length)throw problem('未获取到可用模型，请检查网关地址或手动添加。');
      edit.fetched=base;
      edit.available=distinct([...edit.selected,...received]);
      for(const id of received)edit.capabilities.delete(id);
      for(const row of capabilities){
        if(!received.includes(row.id))continue;
        const capability=contextCapabilities(row);
        if(Array.isArray(row.levels)){
          capability.levels=[...profiles.values,'ultra'].filter(x=>row.levels.includes(x));
          if(capability.levels.includes(row.preferred))capability.preferred=row.preferred;
        }
        if(Object.keys(capability).length)edit.capabilities.set(row.id,{id:row.id,...capability});
      }
      let reset=0;
      for(const id of edit.choices.keys()){
        if(!profile(id).pinned){edit.choices.delete(id);reset++;}
      }
      $('#findModel').value='';
      chooseView(false);
      const missing=[...edit.selected].filter(id=>!received.includes(id)).length;
      status('已获取 '+received.length+' 个模型'+(missing?'，保留 '+missing+' 个未返回的已选模型':'')+
        (reset?'，'+reset+' 个不再支持的档位已改为自动':'')+(missing+received.length>300?'，仅显示前 300 个':'')+'。');
    }
    async function versionAndList(){
      const rev=await rpc('config/batchWrite',{edits:[],reloadUserConfig:false});
      if(!rev?.version)throw problem('无法核对配置版本，已停止写入。');
      const latest=await rpc('modelProvider/list');
      if(!latest.canChangeDefault)throw problem('当前策略限制更新供应商。');
      return {version:rev.version,latest};
    }
    async function writeProvider(id,value,expectedVersion){
      if(gone||!owned(id))throw problem('供应商标识无效，已取消保存。');
      const result=await rpc('config/batchWrite',{expectedVersion,reloadUserConfig:true,
        edits:[{keyPath:'model_providers.'+id,mergeStrategy:'replace',value}]});
      if(result?.status!=='ok')throw problem('配置写入未确认，请刷新后检查供应商列表。');
      return (await rpc('modelProvider/list')).data.find(p=>p.id===id);
    }
    async function applyKey(id,base,apiKey,version,newValue,rename=[]){
      if([base,...edit.available].some(v=>v.includes(apiKey)))
        throw problem('请勿将密钥填写到地址或模型 ID 中。');
      const item=await invoke('saveKey',{providerId:id,baseUrl:base,apiKey,newProvider:!!newValue});
      if(typeof item.path!=='string'||!/^\/[^\x00-\x1f]*\/model-provider-keys\/[0-9a-f]{64}-[0-9a-f-]{36}\.key$/.test(item.path)||
        !/^[0-9a-f-]{36}$/.test(item.ticket))throw problem('无法确认本地密钥文件，请检查插件版本。');
      const auth={command:'/bin/cat',args:[item.path]};
      const change=(prop,value)=>({keyPath:'model_providers.'+id+prop,mergeStrategy:'replace',value});
      const edits=newValue?[change('',{...newValue,auth})]:[
        change('.auth',auth),change('.env_key',null),change('.experimental_bearer_token',null),...rename
      ];
      let failure;
      try{
        if(gone)throw problem('页面已关闭，未更新密钥。');
        const result=await rpc('config/batchWrite',{expectedVersion:version,reloadUserConfig:true,edits});
        if(result?.status!=='ok')failure=problem('供应商配置写入未确认，请刷新核对。');
      }catch(e){failure=e;}
      const checked=await invoke('finishKey',{ticket:item.ticket});
      if(!checked.saved)throw failure||problem('本地密钥未绑定到该供应商。请刷新配置后重试。');
      if(gone)return;
      $('#key').value='';
      edit.keyMode='local';
      edit.replacing=false;
      edit.masked='••••••••••••'+(apiKey.length>=12&&/[A-Za-z0-9]{4}$/.test(apiKey)?apiKey.slice(-4):'');
      edit.keyChanged=true;
      if(checked.cleanup===false)edit.warning=' 旧密钥文件未清理，请检查本地密钥目录。';
      updateKeyControls();
    }
    async function updateProvider(p,key,name){
      // Only write changed fields. A combined rename and rotation uses one
      // version-checked config write, retaining the provider ID and endpoint.
      if(!p||p.id==='openai'||!canEdit(p)||!/^[A-Za-z0-9_-]{1,90}$/.test(p.id))
        throw problem('无法直接修改这家供应商，请检查供应商标识。');
      const changed=name!==label(p);
      if(changed&&!validProviderName(name,p.id))throw problem('请填写 1 至 26 字的供应商名称，不要使用保留名称、密钥或分隔符。');
      if(key&&name.includes(key))throw problem('请勿将密钥填写到名称中。');
      const {version,latest}=await versionAndList();
      if(!latest.data.some(q=>q.id===p.id&&q.name===p.name&&q.baseUrl===p.baseUrl&&canEdit(q)))
        throw problem('供应商或地址已变化，请刷新后再保存。');
      if(changed&&latest.data.some(q=>q.id!==p.id&&normalizeName(label(q))===normalizeName(name)))
        throw problem('此名称已存在，请使用其他供应商名称。');
      if(gone)return;
      const value=(p.name?.trimStart().startsWith('+')?'+':'')+name;
      const edits=changed?[{keyPath:'model_providers.'+p.id+'.name',mergeStrategy:'replace',value}]:[];
      if(key)await applyKey(p.id,address(p.baseUrl),key,version,null,edits);
      else if((await rpc('config/batchWrite',{expectedVersion:version,reloadUserConfig:true,edits}))?.status!=='ok')
        throw problem('名称写入未确认，请刷新供应商列表后检查。');
      if(gone||!changed)return;
      const saved=(await rpc('modelProvider/list')).data.find(q=>q.id===p.id);
      if(saved?.name!==value||saved.baseUrl!==p.baseUrl)
        throw problem('无法核对新名称，请先刷新供应商列表。');
      p.name=value;
      edit.renamed=true;
      updateKeyControls();
    }
    async function create(){
      const base=baseUrl(),mode=$('#auth').value;
      const name=$('#name').value.trim()||new URL(base).hostname.slice(0,26);
      if(!validProviderName(name))throw problem('请填写 1 至 26 字的供应商名称，不要使用保留名称或分隔符。');
      const apiKey=mode==='key'?$('#key').value.trim():'',env=mode==='env'?$('#env').value.trim():'';
      if(mode==='key'&&!apiKey)throw problem('请填写 API 密钥。');
      if(mode==='env'&&(!/^[A-Za-z_][A-Za-z0-9_]{1,119}$/.test(env)||/^(?:PATH|HOME|OPENAI_API_KEY|OPENAI_ACCESS_TOKEN)$/i.test(env)))
        throw problem('请填写这个网关专用的环境变量名称，例如 LAB_API_KEY。');
      if(apiKey&&[name,base,...edit.available].some(v=>v.includes(apiKey)))throw problem('请勿将密钥填写到名称、地址或模型中。');
      const {version,latest}=await versionAndList();
      const id='chdm_'+Array.from(crypto.getRandomValues(new Uint8Array(8)),b=>b.toString(16).padStart(2,'0')).join('');
      if(latest.data.some(p=>p.id===id||normalizeName(label(p))===normalizeName(name)))throw problem('此名称已存在，请使用其他供应商名称。');
      const value={name,base_url:base,wire_api:'responses',requires_openai_auth:false};
      let provider;
      if(mode==='key'){
        await applyKey(id,base,apiKey,version,value);
        if(gone)return;
        provider=(await rpc('modelProvider/list')).data.find(p=>p.id===id);
      }else{
        if(mode==='env')value.env_key=env;
        else if(mode!=='none')throw problem('无效的认证方式。');
        provider=await writeProvider(id,value,version);
      }
      if(!provider||address(provider.baseUrl)!==base)throw problem('未确认新供应商地址，请刷新检查。');
      return provider;
    }
    async function save(){
      if(!$('.entry').hidden&&$('#model').value.trim())addManual();
      if(edit.personal&&!edit.selected.size)return persist(edit.p.id,null);
      if(!edit.selected.size)throw problem('请至少选择一个模型。');
      const wasNew=!edit.p;
      const key=enteredKey();
      const name=!wasNew?($('#name')?.value.trim()??label(edit.p)):'';
      const change=!wasNew&&(key||name!==label(edit.p));
      if(wasNew||change)await settingsSnapshot();
      if(gone)return;
      if(change)await updateProvider(edit.p,key,name);
      if(gone)return;
      const current=edit.p||await create();
      if(wasNew&&edit)edit.p=current;
      if(gone)return;
      const rule={id:current.id,base:current.baseUrl||'',visible:$('#visible')?.checked??true,
        available:distinct(edit.available),selected:edit.available.filter(id=>edit.selected.has(id)),
        capabilities:edit.available.map(id=>edit.capabilities.get(id)).filter(Boolean),
        efforts:edit.available.flatMap(id=>{
          const level=profile(id).pinned;
          return level&&edit.selected.has(id)?[{id,level}]:[];
        })};
      const changedKey=!!edit.keyChanged;
      try{await persist(current.id,rule,changedKey,edit.warning);}catch(e){
        if(wasNew){
          await load('已添加供应商，模型选择尚未确认。请打开「管理模型」检查后保存。');
          return;
        }
        if(edit?.renamed)throw problem((changedKey?'名称和密钥':'名称')+'已保存。请重试保存模型选择。');
        if(changedKey&&$('#key'))throw problem('密钥已保存，但模型选择保存失败。请重试保存选择，无需重新填写密钥。');
        throw e;
      }
    }
    async function toggle(p){
      if(!canEdit(p))return;
      const last=ruleFor(p);
      if(!selection(last).length){
        await editProvider(p);if(!gone)$('#visible').checked=true;return;
      }
      await persist(p.id,{...last,id:p.id,base:p.baseUrl||'',available:last?.available||[],selected:selection(last),visible:!shown(p)});
    }
    async function remove(){
      const p=edit?.p;
      if(!p||!owned(p.id)||p.id===primary)return;
      if(!doc.defaultView.confirm('从 Codex 移除「'+label(p)+'」？相关旧聊天可能无法继续。不会删除聊天，已保存在本机的密钥文件将保留。'))return;
      const {version,latest}=await versionAndList();
      if(latest.defaultProviderId===p.id||!latest.data.some(q=>q.id===p.id&&q.name===p.name&&q.baseUrl===p.baseUrl))
        throw problem('供应商已变更，请刷新检查。');
      if(await writeProvider(p.id,null,version))throw problem('供应商仍在使用，请刷新后检查。');
      await persist(p.id,null);
    }
    pane.addEventListener('click',e=>{
      const trigger=e.target.closest('.effort');
      if(trigger){hideSavedKey();picker.open(trigger);return;}
      const el=e.target.closest('[data-op]');
      if(!el||el.disabled)return;
      const op=el.dataset.op,p=providers[Number(el.closest('[data-row]')?.dataset.row)];
      if(op==='reveal'){
        if(e.isTrusted)job(reveal);
        return;
      }
      hideSavedKey();
      if(op==='rename'){$('#name').focus();$('#name').select();return;}
      if(op==='replace'){replaceMode(!edit.replacing);return;}
      job(async()=>{
        if(op==='refresh')return load();
        if(op==='back')return renderList();
        if(op==='add'||op==='edit')return editProvider(p);
        if(op==='toggle')return toggle(p);
        if(op==='save')return save();
        if(op==='remove')return remove();
        if(op==='manual')return addManual();
        if(op==='discover')return discover();
        if(op==='every'||op==='chosen')return chooseView(op==='chosen');
        if(op==='custom'){
          const entry=$('.entry');entry.hidden=!entry.hidden;
          el.setAttribute('aria-expanded',String(!entry.hidden));
          if(entry.hidden){$('#model').value='';updateCount();}
          else requestAnimationFrame(()=>$('#model')?.focus());
        }
      });
    });
    pane.addEventListener('keydown',e=>{
      e.stopPropagation();
      if(e.target.matches('.effort')&&['ArrowDown','ArrowUp'].includes(e.key)){
        e.preventDefault();picker.open(e.target);return;
      }
      if(e.key==='Enter'&&!e.isComposing){
        if(e.target.id==='model'){e.preventDefault();job(addManual);}
        if(e.target.id==='key'){e.preventDefault();job(discover);}
      }
    });
    pane.addEventListener('change',e=>{
      const el=e.target;
      if(el.id==='auth'){
        $('#secret').hidden=el.value!=='key';$('#variable').hidden=el.value!=='env';
        $('#key').value='';$('#env').value='';
        $('[data-op=discover]').disabled=el.value==='env';
      }else if(el.id==='checkAll'){
        for(const id of filtered())el.checked?edit.selected.add(id):edit.selected.delete(id);
        renderModels();
      }else if(el.hasAttribute('data-index')){
        const id=edit.available[Number(el.dataset.index)];
        el.checked?edit.selected.add(id):edit.selected.delete(id);
        if(edit.onlySelected)renderModels();else updateCount();
      }
    });
    pane.addEventListener('input',e=>{
      if(e.target.id==='key'||e.target.id==='name')updateKeyControls();
      if(e.target.id==='find')filterProviders();
      if(e.target.id==='findModel'){renderModels();$('.models').scrollTop=0;}
      if(e.target.id==='model')updateCount();
      if(e.target.id==='base'){
        if($('#key').value){
          $('#key').value='';
          status('地址有变动，请重新输入密钥。');
        }
        if(edit.fetched&&address(e.target.value.trim())!==edit.fetched){
          edit.fetched=null;
          edit.available=[];edit.choices.clear();edit.selected.clear();edit.capabilities.clear();
          $('#findModel').value='';
          chooseView(false);
          status('地址有变动，已清空上个网关的目录和待提交的密钥。');
        }
      }
    });
    job(()=>load());
    return ()=>{
      gone=true;sequence++;hideSavedKey();picker.close();observer.disconnect();
      doc.defaultView.removeEventListener('blur',onBlur);
      doc.defaultView.removeEventListener('keydown',onEscape,true);
      doc.removeEventListener('visibilitychange',onVisibility);
      shell.remove();
    };
  }
  const styles=panelStyles;
  define({activate(api){
    const remove = api.settings.registerPage({title,mount});
    const stop = installMenu(api);
    return () => {stop(); remove?.();};
  }});
})();
