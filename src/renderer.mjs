import {menuName} from './model-name.mjs';
import {composerState, committedParents} from './composer.mjs';
import {newChatDraft, DraftUnavailable} from './draft.mjs';
import {pickerCatalog, providerLabel, validateSelection} from './host.mjs';
import {confirmTransfer} from './transfer.mjs';
import {inPlace} from './inplace.mjs';
import {returnRoutes} from './returns.mjs';
import {readThread, openSelection} from './selection.mjs';
import {projectlessWorkspace, selectedProject, transferWorkspace} from './projectless.mjs';
import {reasoning} from './reasoning.mjs';
import {pendingTitles} from './titles.mjs';
import styles from './menu.css';

const trigger = '[data-composer-navigation-target="reasoning"]';
const composer = '[data-codex-composer-root]';
const picker = '[data-model-picker-list]';
const hidden = '[hidden],[data-app-shell-active-page="false"],[data-shell-active-page="false"]';
const mounted = el => el?.isConnected && !el.closest(hidden) && el.getClientRects().length > 0;
const visible = el => mounted(el) && !el.closest('[inert],[aria-hidden="true"],[role=menu][data-state="closed"]');
const activeList = el => visible(el) && el.closest('[data-model-picker-view]')?.dataset.modelPickerView === 'advanced';
const validId = id => typeof id === 'string' && /^[a-z0-9][a-z0-9_:-]*$/i.test(id);
const {titles} = reasoning();

const noticeIcon='span[role="img"][aria-label].inline-flex.items-center';
const customName=/^(?:自定义|自訂|自定義|Custom)$/i;

// Read both IDs from this particular event. The current composer selection
// is not evidence of either model in an earlier turn.
function labelNotice(icon,enabled,changed,next) {
  let message=false, ids;
  for(const p of committedParents(icon)) {
    if(p?.message?.props?.id==='localConversation.modelChanged')message=true;
    if(message && typeof p?.fromModel==='string' && typeof p.toModel==='string') {
      ids=[p.fromModel,p.toModel];
      break;
    }
  }
  if(!ids)return;
  let box=icon;
  for(let depth=0;depth<6 && box.parentElement;depth++) {
    box=box.parentElement;
    if(box.childElementCount>8 || box.querySelectorAll('*').length>32)return;
    const content=box.textContent.trim();
    if(!/^(?:模型已从.+更改为.+。|模型已從.+變更為.+。|Model changed from .+ to .+\.)$/.test(content))continue;
    const walker=document.createTreeWalker(box,NodeFilter.SHOW_TEXT);
    let before=true;
    for(let text=walker.nextNode();text;text=walker.nextNode()) {
      if(/更改为|變更為|\bto\b/.test(text.data))before=false;
      const id=ids[before?0:1],old=changed.get(text);
      const original=old?.name===text.data?old.original:text.data;
      if(!enabled.has(id)||!customName.test(original.trim()))continue;
      const name=menuName(id);
      if(text.data!==name)text.data=name;
      next.set(text,{name,original});
    }
    return;
  }
}

// Desktop retains the selected ID even when its catalog has no display name.
// Follow that ID, including when React reuses a "Custom" text node across models.
function composerLabels(api,direct) {
  let changed = new Map(), enabled = new Set(), revision = 0;
  let bindings = new WeakMap(), badges = new Set();
  let buttons = [];
  const observer = new MutationObserver(paint);
  // Cache per composer, not per model. A route can change without a new slug.
  function binding(ctx,model) {
    const {root,id,draftId,route:{manager}}=ctx;
    const saved=bindings.get(root);
    if (saved && saved.id===id && saved.draftId===draftId && saved.manager===manager && saved.model===model)
      return saved.label;
    const pending={id,draftId,manager,model};
    bindings.set(root,pending);
    const ask=(method,params)=>manager.sendRequest(method,params);
    (async()=>{
      const active=id ? await direct.view(await readThread(ask,id)) : null;
      if (id && (!active.modelProvider || active.model!==model)) return;
      const result=await ask('modelProvider/list',{});
      if (bindings.get(root)!==pending) return;
      pending.label=providerLabel(result,active?.modelProvider);
      paint();
    })().catch(()=>{}); // Never infer the provider from a matching model ID.
  }
  function set(ctx,model,label) {
    const {root,id,draftId,route:{manager}}=ctx;
    bindings.set(root,{id,draftId,manager,model,label});
    paint();
  }
  function paint() {
    observer.disconnect();
    const next = new Map();
    const kept = new Set();
    for (const button of buttons) {
      if (!button.isConnected) continue;
      observer.observe(button,{childList:true,subtree:true,characterData:true,
        attributes:true,attributeFilter:['data-model-selection-label']});
      let ctx;
      try { ctx=context(button.closest(composer)); } catch {}
      const labels=button.querySelectorAll('[data-model-selection-label]');
      // During transitions the trigger can contain the old and new names.
      const model=labels[0]?.dataset.modelSelectionLabel;
      const provider=ctx && model && binding(ctx,model);
      for (const label of labels) {
        const id = label.dataset.modelSelectionLabel;
        if (provider && id===model) {
          const badge=label.querySelector(':scope > [data-mp-provider]') || document.createElement('span');
          if (!badge.parentNode) {
            badge.dataset.mpProvider='';
            label.append(badge);
          }
          if (badge.textContent!==' · '+provider) badge.textContent=' · '+provider;
          kept.add(badge);
        }
        if (!enabled.has(id)) continue;
        const text = (label.querySelector('[class*="ModelPickerTriggerModelText"],.truncate') || label).firstChild;
        if (text?.nodeType !== Node.TEXT_NODE) continue;
        const old = changed.get(text);
        const original = old?.name === text.data ? old.original : text.data;
        if (!customName.test(original.trim())) continue;
        const name = menuName(id);
        if (text.data !== name) text.data = name;
        next.set(text,{name,original});
      }
    }
    if(buttons.length && enabled.size) {
      for(const icon of document.querySelectorAll(noticeIcon))labelNotice(icon,enabled,changed,next);
    }
    for (const [text,old] of changed) {
      if (!next.has(text) && text.data === old.name) text.data = old.original;
    }
    for (const badge of badges) if (!kept.has(badge)) badge.remove();
    badges=kept;
    changed = next;
  }
  function sync() {
    buttons = [...document.querySelectorAll(trigger)].filter(button=>{
      const root = button.closest(composer);
      try { return root && window.__codexhostHostRoutingV1?.forComposer?.(root)?.hostId === 'local'; }
      catch { return false; }
    });
    paint();
  }
  async function reload() {
    const request = ++revision;
    const saved = await preferences(api).catch(()=>[]);
    if (revision !== request) return;
    bindings=new WeakMap();
    enabled = new Set(saved.flatMap(r=>r?.visible && r.id!=='openai' && Array.isArray(r.selected) ? r.selected : []));
    sync();
  }
  return {sync,reload,set,dispose(){revision++;bindings=new WeakMap();buttons=[];paint();}};
}

// The stock radio reflects only the model slug. Keep the row usable and
// restore its latest native state when the provider menu goes away.
function stockChecks(list) {
  const muted=new Set();
  let suppress=false;
  const observer=new MutationObserver(sync);
  function sync(changes=observer.takeRecords()) {
    observer.disconnect();
    for (const {type,target} of changes) {
      if (type==='attributes' && muted.delete(target)) target.removeAttribute('data-mp-muted');
    }
    for (const row of muted) {
      if (suppress && list.contains(row)) continue;
      row.removeAttribute('data-mp-muted');
      row.setAttribute('aria-checked','true');
      muted.delete(row);
    }
    if (!suppress) return;
    for (const row of list.querySelectorAll('[role=menuitemradio][aria-checked=true]')) {
      if (row.closest('[data-provider-picker]')) continue;
      muted.add(row);
      row.dataset.mpMuted='';
      row.setAttribute('aria-checked','false');
    }
    observer.observe(list,{subtree:true,childList:true,attributes:true,attributeFilter:['aria-checked']});
  }
  return value=>{suppress=value;sync();};
}

function context(root) {
  if (!mounted(root)) return;
  const routing = window.__codexhostHostRoutingV1;
  const route = routing?.forComposer?.(root);
  if (route?.hostId !== 'local' || typeof route.manager?.sendRequest !== 'function') return;
  const portals = root.querySelectorAll(':scope > [data-above-composer-portal]');
  if (portals.length > 1) return;
  const portal = portals[0];
  const button = root.querySelector(trigger);
  if (!button) return;
  const state = composerState(button);
  if (state.local === false) return;
  if (!portal && state.local !== true) return;
  const existingId = value => value?.startsWith?.('client-new-thread:') ? null : value;
  const portalId = existingId(portal?.getAttribute('data-above-composer-conversation-id'));
  const activeId = existingId(state.id);
  if (portalId && activeId && portalId !== activeId) return;
  const id = portalId || activeId || null;
  if (id !== null && !validId(id)) return;
  const cwd = !id ? state.cwd : null;
  const draftId = id ? null : (state.id || portal?.getAttribute('data-above-composer-conversation-id'));
  return {root, portal, id, draftId, route, cwd, projectId:id ? null : state.projectId, location:window.location.href};
}

function hasDraft(root) {
  const editor = root.querySelector('[data-codex-composer],[contenteditable="true"][role="textbox"]');
  const button = root.querySelector(trigger);
  return !!(editor?.textContent?.trim() || editor?.value?.trim() ||
    (button && composerState(button).draft) ||
    root.querySelector('[data-composer-attachments][data-visible-attachments],[data-composer-attachment-pill],[data-composer-attachment],[data-file-attachment]'));
}

async function preferences(api) {
  const data = await api.storage.get();
  const saved = JSON.parse(data?.pickerV1 || '{}');
  return saved.version === 1 && Array.isArray(saved.rules) ? saved.rules : [];
}

// The slider steps are indexes into this model's supported efforts, not a global scale.
function openSlider(level, target, select) {
  const {efforts, effort} = target;
  const last = efforts.length - 1;
  const initial = efforts.indexOf(effort);
  const rail = document.createElement('div');
  rail.className = 'mp-slider';
  const input = document.createElement('input');
  input.type = 'range';
  input.min = '0';
  input.max = String(last);
  input.step = '1';
  input.setAttribute('aria-label', level.title);
  const ticks = efforts.map((_, i) => {
    const tick = document.createElement('span');
    tick.style.setProperty('--mp-index', i / last);
    rail.append(tick);
    return tick;
  });
  function preview(i) {
    const label = titles[efforts[i]] || efforts[i];
    level.textContent = label;
    input.setAttribute('aria-valuetext', label);
    rail.style.setProperty('--mp-index', i / last);
    ticks.forEach((tick, j) => tick.classList.toggle('mp-filled', j <= i));
  }
  function reset() {
    input.valueAsNumber = initial;
    preview(initial);
  }
  function close() {
    rail.remove();
    level.setAttribute('aria-expanded','false');
    level.textContent = titles[effort] || effort;
  }
  input.addEventListener('pointerdown', e => e.stopPropagation());
  input.addEventListener('click', e => e.stopPropagation());
  input.addEventListener('pointercancel', reset);
  input.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      level.focus({preventScroll:true});
    }
  });
  // Preview locally on input. Only the final change may open a chat or a transfer.
  input.addEventListener('input', () => preview(input.valueAsNumber));
  input.addEventListener('change', async () => {
    const i = input.valueAsNumber;
    if (!rail.isConnected || i === initial) return;
    await select({...target, effort:efforts[i]});
    if (rail.isConnected) reset();
  });
  reset();
  rail.append(input);
  level.setAttribute('aria-expanded','true');
  level.parentElement.after(rail);
  input.focus({preventScroll:true});
  rail.scrollIntoView({block:'nearest'});
  return close;
}

// Add rows in the existing list. No changes to the host installation,
// RPC transport, native model cache, or stock keyboard selection handlers.
export function installMenu(api) {
  const lifetime = new AbortController();
  let session;
  try { session = window.sessionStorage; } catch {}
  const naming = pendingTitles(session);
  const routes = returnRoutes();
  const direct = inPlace(api);
  const labels = composerLabels(api,direct);
  labels.reload();
  let manager,detach;
  const css = document.createElement('style');
  css.textContent = styles;
  document.head.append(css);
  let live = true, last, record, raf, notice, timer, switching, busy = false;
  function say(message) {
    if (!live) return;
    clearTimeout(timer);
    notice?.remove();
    notice = document.createElement('div');
    notice.dataset.providerNotice = '';
    notice.setAttribute('role','status');
    notice.textContent = message;
    document.body.append(notice);
    timer = setTimeout(() => notice?.remove(),5000);
  }
  function current(ctx) {
    if (!live) return false;
    try {
      const fresh = context(ctx.root);
      return fresh && fresh.id === ctx.id && fresh.draftId === ctx.draftId && fresh.portal === ctx.portal &&
        fresh.location === ctx.location && fresh.route.manager === ctx.route.manager &&
        fresh.cwd === ctx.cwd && fresh.projectId === ctx.projectId;
    } catch { return false; }
  }
  function rootNow() {
    const all = [...document.querySelectorAll(trigger)].filter(mounted);
    const opened = all.filter(el => el.dataset.state === 'open' || el.getAttribute('aria-expanded') === 'true');
    const item = opened.length === 1 ? opened[0] : all.includes(last) ? last : all.length === 1 ? all[0] : null;
    return item?.closest(composer);
  }
  function hide(list) {
    const target = list.closest('[role=menu]') || list;
    target.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true}));
  }
  async function choose(item, selected, manual=false) {
    if (busy || item !== record) return;
    if (!current(item.ctx)) {invalidate();return say('聊天或项目已变化，请重新选择。');}
    const {ctx, ask, list} = item;
    if (!activeList(list)) return;
    const inline = direct.routed(item.native) && selected.provider!=='openai';
    // A loaded legacy chat can acknowledge a provider override while still
    // using the previous key. Never detach or silently migrate it.
    const leaving = !ctx.id || (!inline && item.source?.id !== selected.provider);
    if (ctx.id && leaving && !manual)
      return say('这条聊天的连接已固定。按住 ⌥ 点选模型可预览摘要，在新聊天中继续。');
    const carryDraft=!ctx.id && hasDraft(ctx.root);
    if (ctx.id && leaving && hasDraft(ctx.root))
      return say('请先保留输入内容并清空草稿，再切换到新聊天。');
    if (!ctx.id && !ctx.cwd) return say('暂时无法识别当前聊天，请重新打开模型菜单。');
    busy = true;
    // Dismiss synchronously. A cold provider can take seconds to create a
    // thread. Keep the native button in place while the Host does that work.
    hide(list);
    switching = ctx.root.querySelector(trigger);
    const pending = setTimeout(()=>{
      if (switching && current(ctx))
        switching.dataset.mpSwitching = menuName(selected.model);
    }, 90);
    const still = () => current(ctx) && (carryDraft || !leaving || !hasDraft(ctx.root));
    // Row slugs belong to the directory snapshot that built this menu. The
    // active provider may already have changed when the user moves the slider.
    const verify = async () => validateSelection(ask, await preferences(api), item.catalogPrimary, selected);
    try {
      const target = await verify();
      if (!still()) return say('聊天已变化，请重新选择。');
      const open = id => {
        naming.watch(id,ctx.route.manager);
        return api.navigate.openThread(id);
      };
      if (inline) {
        const updated=await direct.switchModel({thread:item.native,target,current:still,ask});
        if (!still()) return;
        labels.set(ctx,updated.model,target.label);
        if (record===item) {
          item.native={...updated,modelProvider:item.native.modelProvider};
          item.source={id:target.provider,label:target.label,base:target.base};
          item.apply?.(updated);
        } else if (record?.ctx.id===ctx.id) invalidate();
        return;
      }
      if (ctx.id && target.provider !== item.source.id) {
        clearTimeout(pending);
        switching?.removeAttribute('data-mp-switching');
        const workspace = await transferWorkspace(ctx.route.manager, ctx.id);
        if (!still()) return;
        await confirmTransfer({
          win:window, signal:lifetime.signal, route:ctx.route, threadId:ctx.id, target, workspace,
          source:direct.routed(item.native)?{id:item.native.modelProvider,label:item.source.label}:item.source,
          prepareRoute:()=>direct.newChat(ask,target,still),
          routes, returnThread:id=>api.navigate.openThread(id),
          checkTarget:()=>verify().then(()=>true,()=>false), stillCurrent:()=>still()&&!hasDraft(ctx.root), openThread:open, onError:say,
        });
      } else {
        const stageDraft=carryDraft ? await newChatDraft(switching,still) : undefined;
        let workspace;
        if (!ctx.id && ctx.cwd === '~') {
          try { workspace = await projectlessWorkspace(still); }
          catch { return say('未能创建独立聊天目录，请检查 Codex 的聊天文件夹设置。'); }
        }
        const project = ctx.projectId && await selectedProject(ctx.projectId, still);
        const route=!ctx.id && await direct.newChat(ask,target,still);
        const updated = await openSelection({ask, target:route?.target||target, threadId:ctx.id, cwd:ctx.cwd,
          workspace, ...project, current:still, bind:route?.bind, stageDraft, open});
        if (ctx.id && current(ctx)) {
          labels.set(ctx,updated.model,target.label);
          if (record === item) item.apply?.(updated);
        }
      }
    } catch (error) {
      if (error instanceof DraftUnavailable)
        return say('暂时无法带入草稿，内容已留在当前输入框。请稍后重试。');
      say('未能确认模型切换。请核对供应商和聊天列表后再发送消息。');
    } finally {
      clearTimeout(pending);
      switching?.removeAttribute('data-mp-switching');
      switching = null;
      busy = false;
    }
  }
  function createGroup(item, thread) {
    const group = document.createElement('div');
    group.dataset.providerPicker = '';
    group.setAttribute('role','group');
    group.setAttribute('aria-label','模型供应商');
    function button(parent, text, onClick) {
      const el = document.createElement('button');
      el.type='button'; el.textContent=text; el.title=text;
      el.addEventListener('pointerdown',e=>e.stopPropagation());
      el.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();onClick(e);});
      el.addEventListener('keydown',e=>{
        if (['Enter',' '].includes(e.key)) e.stopPropagation();
        if (!['ArrowUp','ArrowDown'].includes(e.key)) return;
        const options = [...group.querySelectorAll('button')].filter(visible);
        const next = options[options.indexOf(el)+(e.key==='ArrowUp'?-1:1)];
        if (next) {e.preventDefault();e.stopPropagation();next.focus();}
      });
      parent.append(el);
      return el;
    }
    let closeSlider;
    const controls = [];
    item.stock=stockChecks(item.list);
    const syncStock=()=>item.stock(!!thread && (thread.modelProvider!=='openai' ||
      !!group.querySelector('[role=menuitemradio][aria-checked=true]')));
    item.apply = updated => {
      thread=updated;
      closeSlider?.();
      closeSlider = undefined;
      for (const {target, model, level} of controls) {
        const checked = updated.modelProvider === target.provider && updated.model === target.model;
        model.setAttribute('aria-checked',String(checked));
        if (checked && level && target.efforts.includes(updated.reasoningEffort)) {
          target.effort = updated.reasoningEffort;
          level.textContent = titles[target.effort] || target.effort;
        }
      }
      syncStock();
    };
    function addRow(target) {
      const line = document.createElement('div');
      line.className='mp-line'; group.append(line);
      const checked = thread?.modelProvider === target.provider && thread?.model === target.model;
      if (checked && target.efforts.includes(thread.reasoningEffort)) target.effort = thread.reasoningEffort;
      const model = button(line,target.displayName,event=>choose(item,target,event.altKey));
      const title = document.createElement('span'), label = document.createElement('span');
      title.textContent = menuName(target.displayName.slice(0, -target.label.length - 3));
      label.textContent = ' · ' + target.label;
      model.replaceChildren(title,label);
      model.setAttribute('role','menuitemradio');
      model.setAttribute('aria-checked',String(checked));
      const control = {target, model};
      controls.push(control);
      if (!target.effort) return;
      const level = button(line,titles[target.effort]||target.effort,()=>{
        const opening = level.getAttribute('aria-expanded') === 'false';
        closeSlider?.();
        closeSlider = opening ? openSlider(level,target,selected=>choose(item,selected)) : null;
      });
      level.className='mp-level';
      control.level = level;
      level.title = target.displayName+' · 思考强度';
      if (target.efforts.length<2) {level.disabled=true; return;}
      level.setAttribute('aria-expanded','false');
    }
    return rows => {
      if (record !== item || !activeList(item.list) || !current(item.ctx)) return;
      rows.forEach(addRow);
      syncStock();
      if (item.group || !group.childElementCount) return;
      item.group=group;
      const heading = item.list.querySelector(':scope > [data-menu-section-label]');
      if (heading) heading.after(group);
      else item.list.prepend(group);
      item.list.scrollTop=0;
    };
  }
  async function populate(item) {
    const {ctx, ask} = item;
    const [rules,thread] = await Promise.all([preferences(api),ctx.id ? readThread(ask,ctx.id) : null]);
    if (!rules.some(r=>r?.visible && r.selected?.length)) return;
    if (manager!==ctx.route.manager) {
      detach?.();
      manager=ctx.route.manager;
      detach=manager.addNotificationCallback?.(['thread/deleted'],e=>{
        const id=e.params?.threadId;
        if (!validId(id))return;
        if(e.method==='thread/deleted')api.backend?.invoke('routing',{action:'forget',threadId:id}).catch(()=>{});
      });
    }
    item.native=thread;
    const active=await direct.view(thread);
    const sourceId = active?.modelProvider;
    if (ctx.id && !sourceId) return;
    item.catalogPrimary=sourceId;
    const {source, label, providers, custom, accountRows} = await pickerCatalog(ask,rules,sourceId);
    if (record !== item || !activeList(item.list) || !current(ctx)) return;
    item.source = providers.find(p=>p.id===sourceId) || {id:sourceId,label:sourceId};
    // The current provider affects routing, not which options the user selected.
    const model=active?.model ?? ctx.root.querySelector(trigger+' [data-model-selection-label]')?.dataset.modelSelectionLabel;
    if (model) labels.set(ctx,model,label);
    const append = createGroup(item,active || (source && model ? {modelProvider:source,model} : null));
    append(custom);
    append(await accountRows());
  }
  function refresh() {
    raf=0;
    if (!live) return;
    labels.sync();
    if (naming.waiting) {
      try {
        const ctx = context(rootNow());
        if (ctx) naming.bind(ctx.route.manager,ctx.id);
      } catch {}
    }
    const lists = [...document.querySelectorAll(picker)].filter(activeList);
    const list = lists.length===1 ? lists[0] : null;
    if (list && list===record?.list && current(record.ctx) && (!record.group || record.group.isConnected)) return;
    release();
    if (!list) return;
    try {
      const ctx=context(rootNow());
      if (!ctx) return;
      const ask=(method,params)=>ctx.route.manager.sendRequest(method,params);
      const saved=record={list,ctx,ask};
      populate(saved).catch(()=>{if(record===saved)say('模型供应商目录读取失败，请重新打开列表。');});
    } catch { say('无法识别本机聊天，请检查 CodexHost 版本。'); }
  }
  function schedule() { if(live && !raf) raf=requestAnimationFrame(refresh); }
  function release() { record?.stock?.(false); record?.group?.remove(); record=null; }
  function invalidate() { release(); schedule(); }
  function remember(e) { const el=e.target?.closest?.(trigger); if(el) {last=el;schedule();} }
  const observer=new MutationObserver(changes=>{
    if (record && !record.list.isConnected) return schedule();
    if (changes.some(c=>c.type==='attributes' ?
      c.target.matches(trigger+','+picker+',[data-model-picker-view],[data-above-composer-portal],[role=menu]') || c.target.querySelector(picker) :
      [...c.addedNodes].some(n=>n.nodeType===1 && (n.matches(watched)||n.querySelector(watched))))) schedule();
  });
  const watched=[picker,trigger,noticeIcon].join(',');
  observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true,
    attributeFilter:['data-state','data-model-picker-view','data-above-composer-conversation-id','aria-expanded','aria-hidden','inert','data-app-shell-active-page']});
  document.addEventListener('pointerdown',remember,true);
  document.addEventListener('focusin',remember,true);
  function directoryChanged() { labels.reload(); invalidate(); }
  window.addEventListener('codexhost:model-directory-changed',directoryChanged);
  const unsubscribe=api.storage.subscribe?.(()=>{routes.clear();directoryChanged();});
  if (naming.waiting) schedule();
  return ()=>{
    live=false; lifetime.abort(); observer.disconnect(); cancelAnimationFrame(raf); clearTimeout(timer);
    document.removeEventListener('pointerdown',remember,true);
    document.removeEventListener('focusin',remember,true);
    window.removeEventListener('codexhost:model-directory-changed',directoryChanged);
    labels.dispose();
    switching?.removeAttribute('data-mp-switching');
    naming.dispose(); detach?.();
    unsubscribe?.(); release(); notice?.remove(); css.remove();
  };
}
