'use strict';

const editor = document.getElementById('draft');
const applyButton = document.getElementById('apply');
const copyButton = document.getElementById('copy');
const status = document.getElementById('status');
const conversation = document.getElementById('conversation');
const target = /^#(\d+):([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i.exec(location.hash);
const tabId = target ? Number(target[1]) : null;
const token = target?.[2];
const draftKey = 'draft:' + token;
const unavailable = '无法连接原对话。可以复制文字，回到 AI Studio 粘贴。';
let composing = false;
let ready = false;
let transferring = false;
let applied = false;

function updateButtons() {
  const canUseText = ready && !composing && !transferring && editor.textLength > 0;
  copyButton.disabled = !canUseText;
  applyButton.disabled = !canUseText || !target;
}

function send(type, data = {}) {
  return chrome.tabs.sendMessage(tabId, { type, token, ...data }, { frameId: 0 });
}

async function openDraft() {
  const saved = sessionStorage.getItem(draftKey);
  if (saved !== null) editor.value = saved;
  try {
    const reply = target && await send('aiss-draft-read');
    if (reply?.ok && typeof reply.text === 'string') {
      if (saved === null) editor.value = reply.text;
      if (reply.title) {
        conversation.textContent = reply.title;
        conversation.title = reply.title;
        conversation.hidden = false;
      }
      status.textContent = '填回后，在原对话中发送。';
    } else {
      status.textContent = reply?.error || unavailable;
    }
  } catch {
    status.textContent = unavailable;
  } finally {
    ready = true;
    editor.readOnly = false;
    updateButtons();
    editor.focus();
    editor.setSelectionRange(editor.value.length, editor.value.length);
  }
}

editor.addEventListener('input', updateButtons);
editor.addEventListener('compositionstart', () => { composing = true; updateButtons(); });
editor.addEventListener('compositionend', () => { composing = false; updateButtons(); });

// Keep text within this draft window across reloads without writing per keystroke.
window.addEventListener('pagehide', () => {
  if (ready && token && !applied) sessionStorage.setItem(draftKey, editor.value);
});

copyButton.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(editor.value);
    status.textContent = '文字已复制。';
  } catch {
    editor.focus();
    editor.select();
    status.textContent = '已选中文字，可用系统复制快捷键复制。';
  }
});

applyButton.addEventListener('click', async () => {
  if (applyButton.disabled) return;
  transferring = true;
  editor.readOnly = true;
  updateButtons();
  try {
    const reply = await send('aiss-draft-apply', { text: editor.value });
    if (!reply?.ok) {
      status.textContent = reply?.error || unavailable;
      return;
    }
    applied = true;
    sessionStorage.removeItem(draftKey);
    try {
      const original = await chrome.tabs.update(tabId, { active: true });
      await chrome.windows.update(original.windowId, { focused: true });
    } catch {
      // Text has already reached the original composer even if focus cannot move.
    }
    window.close();
  } catch {
    status.textContent = unavailable;
  } finally {
    if (!applied) {
      transferring = false;
      editor.readOnly = false;
      updateButtons();
    }
  }
});

openDraft();
