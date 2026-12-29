// Embedded by build-panel.mjs. Render one menu in the top layer so it can
// extend beyond the table's scroll area without escaping the settings theme.
export function effortPicker({pane,icon,clean,titles,profile,modelAt,select}) {
  const doc=pane.ownerDocument,win=doc.defaultView;
  let current=null;
  function button(index,id,level){
    const text=titles[level]||'自动';
    return '<button type="button" class="effort" data-index-effort="'+index+'" data-value="'+level+
      '" aria-haspopup="listbox" aria-expanded="false" aria-label="'+clean(id)+' 思考强度 '+text+'">'+
      '<span>'+text+'</span>'+icon('chevron',14)+'</button>';
  }
  function close(restore=false){
    if(!current)return;
    const {trigger,menu,events}=current;
    current=null;
    events.abort();
    trigger.setAttribute('aria-expanded','false');
    trigger.removeAttribute('aria-controls');
    menu.remove();
    if(restore&&trigger.isConnected)trigger.focus({preventScroll:true});
  }
  function open(trigger){
    if(current?.trigger===trigger){close(true);return;}
    close();
    const index=Number(trigger.dataset.indexEffort),id=modelAt(index);
    const levels=['auto',...profile(id).levels];
    if(levels.length===1)return;
    const menu=doc.createElement('div');
    menu.className='effort-menu';
    menu.id='level-options';
    menu.setAttribute('popover','manual');
    menu.setAttribute('role','listbox');
    menu.setAttribute('aria-label',id+' 思考强度');
    const active=trigger.dataset.value;
    menu.innerHTML=levels.map(level=>{
      const checked=active===level;
      return '<button type="button" role="option" tabindex="-1" data-level="'+level+
        '" aria-selected="'+checked+'"><span>'+(titles[level]||'自动')+'</span>'+
        '<span class="code">'+(level==='auto'||level==='ultra'?'':level)+'</span>'+
        (checked?icon('tick',15):'')+'</button>';
    }).join('');
    pane.append(menu);
    const events=new win.AbortController(),signal=events.signal;
    current={trigger,menu,events};
    trigger.setAttribute('aria-controls',menu.id);
    trigger.setAttribute('aria-expanded','true');
    menu.showPopover();
    const rect=trigger.getBoundingClientRect(),gap=5,margin=10;
    const below=win.innerHeight-rect.bottom-margin-gap,above=rect.top-margin-gap;
    const flip=menu.offsetHeight>below&&above>below;
    menu.style.maxHeight=Math.max(40,flip?above:below)+'px';
    const left=Math.min(rect.right-menu.offsetWidth,win.innerWidth-menu.offsetWidth-margin);
    menu.style.left=Math.max(margin,left)+'px';
    menu.style.top=(flip?rect.top-gap-menu.offsetHeight:rect.bottom+gap)+'px';
    const choices=Array.from(menu.children);
    const focus=i=>{
      const item=choices[(i+levels.length)%levels.length];
      item.focus({preventScroll:true});
      item.scrollIntoView({block:'nearest'});
    };
    menu.addEventListener('click',e=>{
      const choice=e.target.closest('[data-level]');
      if(!choice)return;
      const level=choice.dataset.level;
      close(true);
      if(id!==modelAt(index)||!levels.includes(level))return;
      select(index,id,level);
      trigger.dataset.value=level;
      trigger.firstElementChild.textContent=titles[level]||'自动';
      trigger.setAttribute('aria-label',id+' 思考强度 '+trigger.firstElementChild.textContent);
    });
    menu.addEventListener('keydown',e=>{
      const i=choices.indexOf(e.target);
      if(e.key==='Tab'){close(true);return;}
      const next={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:levels.length-1}[e.key];
      if(e.key==='Escape'||Number.isInteger(next)){
        e.preventDefault();
        e.stopPropagation();
        if(e.key==='Escape')close(true);else focus(next);
      }
    });
    const outside=e=>{
      const path=e.composedPath();
      if(!path.includes(menu)&&!path.includes(trigger))close();
    };
    doc.addEventListener('pointerdown',outside,{capture:true,signal});
    doc.addEventListener('focusin',outside,{capture:true,signal});
    const onScroll=e=>{if(e.target!==menu)close();};
    win.addEventListener('scroll',onScroll,{capture:true,signal});
    pane.addEventListener('scroll',onScroll,{capture:true,signal});
    win.addEventListener('resize',()=>close(),{signal});
    focus(Math.max(0,levels.indexOf(active)));
  }
  return {button,open,close,isOpen:()=>!!current};
}
