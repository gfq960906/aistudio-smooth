// The original tab holds its own snapshot. Only this extension's draft window
// can ask to replace it, once, in the same conversation and native textarea.
globalThis.aissInstallDraftBridge = function () {
  'use strict';
  const draftUrl = chrome.runtime.getURL('draft.html');
  let session;
  let opening = false;

  function findPrompt() {
    if (!location.pathname.startsWith('/prompts/')) return null;
    const usable = el => !el.disabled && !el.readOnly && el.getClientRects().length > 0;
    const inBox = Array.from(document.querySelectorAll('ms-prompt-box textarea')).filter(usable);
    if (inBox.length) return inBox.length === 1 ? inBox[0] : null;
    const labelled = Array.from(document.querySelectorAll('textarea[aria-label="Enter a prompt"]'))
      .filter(el => usable(el) && !el.closest('ms-chat-turn,[role="dialog"]'));
    return labelled.length === 1 ? labelled[0] : null;
  }

  async function open() {
    if (opening) return;
    opening = true;
    try {
      if (session?.route === location.href && session.windowId != null) {
        const result = await chrome.runtime.sendMessage({ type: 'aiss-focus-draft', windowId: session.windowId, token: session.token });
        if (result?.ok) return;
      }
      const editor = findPrompt();
      if (!editor) throw new Error('没有找到唯一可用的提问框。请先打开对话，或退出消息编辑后重试。');
      const next = { token: crypto.randomUUID(), route: location.href, editor, baseline: editor.value, windowId: null };
      session = next;
      const result = await chrome.runtime.sendMessage({ type: 'aiss-open-draft', token: next.token });
      if (!result?.ok) throw new Error('草稿窗口未能打开，请重新加载插件并刷新这个页面。');
      next.windowId = result.windowId;
    } finally {
      opening = false;
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.url?.split('#')[0] !== draftUrl ||
        !['aiss-draft-read', 'aiss-draft-apply'].includes(message?.type)) return;
    const source = session;
    const fail = error => reply({ ok: false, error });
    if (!source || source.token !== message.token || source.route !== location.href) {
      fail('原对话已切换或刷新。可以复制这份草稿，再粘贴到需要的对话。');
      return;
    }
    if (message.type === 'aiss-draft-read') {
      reply({ ok: true, text: source.baseline, title: document.title });
      return;
    }
    const editor = findPrompt();
    if (editor !== source.editor || editor.value !== source.baseline) {
      fail('原提问框已发生变化。为保留两边的文字，请复制草稿后手动合并。');
      return;
    }
    if (typeof message.text !== 'string' || !message.text.trim()) {
      fail('请先写下要填入的问题。');
      return;
    }
    const text = message.text.replace(/\r\n?/g, '\n');
    if (editor.maxLength >= 0 && text.length > editor.maxLength) {
      fail('草稿超过原提问框的字数限制，请缩短后再填入。');
      return;
    }
    if (editor.value !== text) {
      editor.value = text;
      editor.setSelectionRange(text.length, text.length);
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertReplacementText', data: text }));
    }
    // Let page input handlers update or replace the textarea before confirming.
    setTimeout(() => {
      const current = findPrompt();
      if (source !== session || source.route !== location.href || !current || current.value !== text) {
        fail('页面没有确认填入。请在原提问框核对文字，草稿仍可复制。');
        return;
      }
      current.focus({ preventScroll: true });
      session = null;
      reply({ ok: true });
    }, 0);
    return true;
  });
  return { open, reset: () => { session = null; } };
};
