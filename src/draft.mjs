import {committedParents} from './composer.mjs';
import {desktopModules} from './projectless.mjs';

export class DraftUnavailable extends Error {}

// Desktop's own prepareConversation handoff stages both the saved prompt and
// the in-memory attachment view state for the destination composer. Never put
// file data in thread/start, the clipboard, extension storage or a model turn.
export async function newChatDraft(button,current) {
  const cache=await desktopModules();
  const drafts=cache?.XXLg?.exports;
  const token=cache?.acXn?.exports?.P;
  const scopeFor=cache?.Tipu?.exports?.G;
  const clientId=cache?.warl?.exports?.$;
  if (token?.__scopeBrand!=='ComposerScope' || typeof scopeFor!=='function' ||
      typeof clientId!=='function' || typeof drafts?.B6!=='function' ||
      typeof drafts.Id!=='function' || !drafts.Y$) throw new DraftUnavailable();

  function source() {
    if (!current()) throw new DraftUnavailable();
    for (const props of committedParents(button)) {
      if (props?.input?.status?.hasPendingAttachmentContent) return;
      const chain=props?.value;
      if (!(chain instanceof Map)) continue;
      const node=chain.get(token.id);
      if (node?.token!==token) continue;
      const scope=scopeFor(token,chain,node);
      const value=scope.value;
      if ((value.kind==='new' && value.entrypoint==='home') ||
          (value.kind==='local' && !value.conversationId)) return scope;
      break;
    }
    throw new DraftUnavailable();
  }

  // A paste may still be converting when the menu opens.
  let scope=source();
  for (let i=0;!scope && i<100;i++) {
    await new Promise(resolve=>setTimeout(resolve,40));
    scope=source();
  }
  if (!scope || !drafts.Id(scope)) throw new DraftUnavailable();
  return conversationId=>{
    const latest=source();
    if (latest?.node!==scope.node || !drafts.Id(latest) || latest.get(drafts.Y$,conversationId)!=null)
      throw new DraftUnavailable();
    const clientThreadId=clientId(conversationId);
    if (clientThreadId!=='local:'+conversationId) throw new DraftUnavailable();
    drafts.B6(latest,{sourceComposerScope:latest,conversationId,clientThreadId});
    if (latest.get(drafts.Y$,conversationId)?.viewState?.composerMode!=='local') throw new DraftUnavailable();
  };
}
