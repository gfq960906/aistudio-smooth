'use strict';

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 ||
      !sender.url?.startsWith('https://aistudio.google.com/prompts/') ||
      !Number.isInteger(sender.tab?.id) || !/^[\da-f-]{36}$/i.test(message?.token) ||
      !['aiss-focus-draft', 'aiss-open-draft'].includes(message.type)) return;
  const url = chrome.runtime.getURL('draft.html') + '#' + sender.tab.id + ':' + message.token;
  async function openOrFocus() {
    if (message.type === 'aiss-open-draft') {
      const win = await chrome.windows.create({ type: 'popup', url, width: 620, height: 370, focused: true });
      return { ok: true, windowId: win.id };
    }
    if (!Number.isInteger(message.windowId)) return { ok: false };
    const contexts = await chrome.runtime.getContexts({ windowIds: [message.windowId], contextTypes: ['TAB'] });
    if (!contexts.some(context => context.documentUrl === url)) return { ok: false };
    await chrome.windows.update(message.windowId, { focused: true });
    return { ok: true };
  }
  openOrFocus().then(reply, () => reply({ ok: false }));
  return true;
});
