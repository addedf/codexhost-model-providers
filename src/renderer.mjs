import {composerState} from './composer.mjs';
import {catalog, validateSelection} from './host.mjs';
import {confirmTransfer} from './transfer.mjs';
import {readThread, openSelection} from './selection.mjs';
import {reasoning} from './reasoning.mjs';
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
  return {root, portal, id, draftId, route, cwd, location:window.location.href};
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

// Add rows in the existing list. No changes to the host installation,
// RPC transport, native model cache, or stock keyboard selection handlers.
export function installMenu(api) {
  const lifetime = new AbortController();
  const css = document.createElement('style');
  css.textContent = styles;
  document.head.append(css);
  let live = true, last, record, raf, notice, timer, busy = false;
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
        fresh.location === ctx.location && fresh.route.manager === ctx.route.manager && fresh.cwd === ctx.cwd;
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
  async function choose(item, selected) {
    if (busy || item !== record) return;
    if (!current(item.ctx)) {invalidate();return say('聊天或项目已变化，请重新选择。');}
    const {ctx, ask, list} = item;
    if (!activeList(list)) return;
    const leaving = !ctx.id || item.source?.id !== selected.provider;
    if (leaving && hasDraft(ctx.root))
      return say('请先保留输入内容并清空草稿，再切换到新聊天。');
    if (!ctx.id && !ctx.cwd) return say('请先在本机聊天中选择项目，再切换模型。');
    busy = true;
    const still = () => current(ctx) && (!leaving || !hasDraft(ctx.root));
    const verify = async () => validateSelection(ask, await preferences(api), item.source?.id, selected);
    try {
      const target = await verify();
      if (!still()) return say('聊天已变化，请重新选择。');
      hide(list);
      const open = id => api.navigate.openThread(id);
      if (ctx.id && target.provider !== item.source.id) {
        await confirmTransfer({
          win:window, signal:lifetime.signal, route:ctx.route, threadId:ctx.id, source:item.source, target,
          checkTarget:()=>verify().then(()=>true,()=>false), stillCurrent:still, openThread:open, onError:say,
        });
      } else {
        await openSelection({ask, target, threadId:ctx.id, cwd:ctx.cwd, current:still, open});
        if (ctx.id) say('当前聊天使用 '+target.displayName);
      }
    } catch {
      say('未能确认模型切换。请核对供应商和聊天列表后再发送消息。');
    } finally { busy = false; invalidate(); }
  }
  function render(item, rows, thread) {
    const group = document.createElement('div');
    group.dataset.providerPicker = '';
    group.setAttribute('role','group');
    group.setAttribute('aria-label','模型供应商');
    function button(parent, text, onClick) {
      const el = document.createElement('button');
      el.type='button'; el.textContent=text; el.title=text;
      el.addEventListener('pointerdown',e=>e.stopPropagation());
      el.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();onClick();});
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
    for (const target of rows) {
      const line = document.createElement('div');
      line.className='mp-line'; group.append(line);
      const checked = thread?.modelProvider === target.provider && thread?.model === target.model;
      if (checked && target.efforts.includes(thread.reasoningEffort)) target.effort = thread.reasoningEffort;
      const model = button(line,target.displayName,()=>choose(item,target));
      const title = document.createElement('span'), label = document.createElement('span');
      title.textContent = target.displayName.slice(0, -target.label.length - 3);
      label.textContent = ' · ' + target.label;
      model.replaceChildren(title,label);
      model.setAttribute('role','menuitemradio');
      model.setAttribute('aria-checked',String(checked));
      if (!target.effort) continue;
      const levels = document.createElement('div');
      levels.className='mp-levels'; levels.hidden=true;
      const level = button(line,(titles[target.effort]||target.effort)+(target.efforts.length>1?' ›':''),()=>{
        const opening = levels.hidden;
        group.querySelectorAll('.mp-levels').forEach(el=>{el.hidden=true;});
        group.querySelectorAll('[aria-expanded]').forEach(el=>el.setAttribute('aria-expanded','false'));
        levels.hidden=!opening;
        level.setAttribute('aria-expanded',String(opening));
      });
      level.className='mp-level';
      level.title = target.displayName+' · 思考强度';
      if (target.efforts.length<2) {level.disabled=true; continue;}
      level.setAttribute('aria-expanded','false');
      for (const effort of target.efforts) {
        const choice=button(levels,titles[effort]||effort,()=>choose(item,{...target,effort}));
        choice.setAttribute('aria-pressed',String(effort===target.effort));
      }
      group.append(levels);
    }
    if (!group.childElementCount) return;
    item.group=group;
    item.list.prepend(group);
    item.list.scrollTop=0;
  }
  async function populate(item) {
    const {ctx, ask} = item;
    const rules = await preferences(api);
    if (!rules.some(r=>r?.visible && r.selected?.length)) return;
    const thread = ctx.id ? await readThread(ask,ctx.id) : null;
    const sourceId = thread?.modelProvider;
    if (ctx.id && !sourceId) return;
    const {providers, rows} = await catalog(ask,rules,sourceId);
    if (record !== item || !activeList(item.list) || !current(ctx)) return;
    item.source = providers.find(p=>p.id===sourceId) || {id:sourceId,label:sourceId};
    // Keep stock account rows untouched on a fresh draft. When switching back
    // from a gateway, the account choices need the same explicit confirmation.
    const accountRule=rules.some(r=>r.id==='openai' && r.visible && r.selected?.length);
    render(item,rows.filter(row=>row.provider !== 'openai' || accountRule ||
      (sourceId && sourceId!=='openai')),thread);
  }
  function refresh() {
    raf=0;
    if (!live) return;
    const lists = [...document.querySelectorAll(picker)].filter(activeList);
    const list = lists.length===1 ? lists[0] : null;
    if (list && list===record?.list && current(record.ctx) && (!record.group || record.group.isConnected)) return;
    record?.group?.remove(); record=null;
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
  function invalidate() { record?.group?.remove(); record=null; schedule(); }
  function remember(e) { const el=e.target?.closest?.(trigger); if(el) {last=el;schedule();} }
  const observer=new MutationObserver(changes=>{
    if (record && !record.list.isConnected) return schedule();
    if (changes.some(c=>c.type==='attributes' ?
      c.target.matches(trigger+','+picker+',[data-model-picker-view],[data-above-composer-portal],[role=menu]') || c.target.querySelector(picker) :
      [...c.addedNodes].some(n=>n.nodeType===1 && (n.matches(picker+','+trigger)||n.querySelector(picker+','+trigger))))) schedule();
  });
  observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true,
    attributeFilter:['data-state','data-model-picker-view','data-above-composer-conversation-id','aria-expanded','aria-hidden','inert','data-app-shell-active-page']});
  document.addEventListener('pointerdown',remember,true);
  document.addEventListener('focusin',remember,true);
  window.addEventListener('codexhost:model-directory-changed',invalidate);
  const unsubscribe=api.storage.subscribe?.(invalidate);
  return ()=>{
    live=false; lifetime.abort(); observer.disconnect(); cancelAnimationFrame(raf); clearTimeout(timer);
    document.removeEventListener('pointerdown',remember,true);
    document.removeEventListener('focusin',remember,true);
    window.removeEventListener('codexhost:model-directory-changed',invalidate);
    unsubscribe?.(); record?.group?.remove(); notice?.remove(); css.remove();
  };
}
