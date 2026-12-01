'use strict';

// AI Studio Smooth v1.0.1 - Pre-warmable isolated inline editor
// Zero mid-typing Angular syncs: only crosses the empty<->non-empty boundary once
// so the native Run button enables, then commits full text on send / blur / handoff.
const site = 'https://aistudio.google.com';
const token = location.hash.slice(1);
const editor = document.getElementById('editor');
const measure = document.getElementById('measure');
const styles = [
  'color', 'backgroundColor', 'caretColor', 'colorScheme', 'fontFamily', 'fontSize', 'fontStyle',
  'fontWeight', 'lineHeight', 'letterSpacing', 'textAlign', 'textIndent', 'direction', 'tabSize',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderRadius', 'borderStyle', 'borderColor',
  ...['Top', 'Right', 'Bottom', 'Left'].flatMap(side => ['Width', 'Style', 'Color'].map(part => 'border' + side + part))
];

let port = null;
let sessionId = 0;
let activeSession = false;
let measureFrame = 0;
let lastHeight = 0;
let committed = '';
let composing = false;
let compositionEndAt = 0;
let commitOnEnd = false;
let notifyOnEnd = false;
let enterToSend = true;
let revision = 0;

function measureHeight() {
  if (measureFrame || !activeSession) return;
  measureFrame = requestAnimationFrame(() => {
    measureFrame = 0;
    if (!port || !activeSession) return;
    measure.value = editor.value;
    const border = measure.offsetHeight - measure.clientHeight;
    const height = Math.ceil(measure.scrollHeight + border);
    if (height > 0 && height !== lastHeight) {
      lastHeight = height;
      port.postMessage({ type: 'resize', sessionId, height });
    }
  });
}

function applyOptions(options) {
  if (options.style && typeof options.style === 'object') {
    for (const name of styles) {
      const cssName = name.replace(/[A-Z]/g, match => '-' + match.toLowerCase());
      const value = options.style[name] ?? options.style[cssName];
      if (typeof value !== 'string') continue;
      editor.style[name] = value;
      measure.style[name] = value;
    }
    if (typeof options.style.placeholderColor === 'string') {
      editor.style.setProperty('--placeholder-color', options.style.placeholderColor);
    }
  }
  if (typeof options.placeholder === 'string') editor.placeholder = options.placeholder;
  if (typeof options.spellcheck === 'boolean') editor.spellcheck = options.spellcheck;
  if (Number.isSafeInteger(options.maxLength) && options.maxLength >= 0) editor.maxLength = options.maxLength;
  else editor.removeAttribute('maxlength');
  if (typeof options.enterToSend === 'boolean') enterToSend = options.enterToSend;
  if (typeof options.label === 'string' && options.label) editor.setAttribute('aria-label', options.label);
  lastHeight = 0;
  measureHeight();
}

function commit(reason, details = {}) {
  const text = editor.value;
  if (!port || !activeSession) return;
  if ((reason === 'blur' || reason === 'boundary') && text === committed) return;
  committed = text;
  port.postMessage({ type: 'commit', sessionId, reason, text, revision, ...details });
}

function checkBoundaryCommit() {
  if (!port || !activeSession || composing || editor.value === committed) return;
  // Sync ONLY when crossing empty <-> non-empty so native Run button enables/disables.
  // Never spam Angular with periodic 550ms idle commits while the user is actively typing!
  if (Boolean(editor.value.trim()) !== Boolean(committed.trim())) {
    commit('boundary');
  }
}

function focusEditor(options) {
  editor.focus({ preventScroll: true });
  if (Number.isInteger(options.selectionStart) && Number.isInteger(options.selectionEnd)) {
    const len = editor.value.length;
    const s = Math.max(0, Math.min(options.selectionStart, len));
    const e = Math.max(s, Math.min(options.selectionEnd, len));
    editor.setSelectionRange(s, e);
  }
}

function fromHost({ data }) {
  if (!data || typeof data !== 'object') return;
  switch (data.type) {
    case 'activate': {
      sessionId = data.sessionId || 0;
      activeSession = true;
      composing = false;
      commitOnEnd = false;
      notifyOnEnd = false;
      revision++;
      editor.value = committed = typeof data.text === 'string' ? data.text : '';
      editor.readOnly = false;
      applyOptions(data);
      port.postMessage({ type: 'activated', sessionId });
      break;
    }
    case 'deactivate': {
      if (data.sessionId && data.sessionId !== sessionId) return;
      activeSession = false;
      composing = false;
      commitOnEnd = false;
      notifyOnEnd = false;
      editor.readOnly = true;
      editor.value = committed = '';
      lastHeight = 0;
      break;
    }
    case 'focus':
      if (!activeSession || (data.sessionId && data.sessionId !== sessionId)) return;
      requestAnimationFrame(() => {
        if (!activeSession || (data.sessionId && data.sessionId !== sessionId)) return;
        focusEditor(data);
        port?.postMessage({ type: 'focused', sessionId, ok: document.activeElement === editor });
      });
      break;
    case 'style':
      if (!activeSession) return;
      applyOptions(data);
      break;
    case 'sync':
      if (!activeSession || typeof data.text !== 'string' || composing || editor.value !== committed) return;
      if (editor.value !== data.text) {
        editor.value = committed = data.text;
        revision++;
        measureHeight();
      }
      break;
    case 'read':
      if (composing) notifyOnEnd = true;
      if (data.lock && !composing) editor.readOnly = true;
      port.postMessage({
        type: 'value', sessionId, id: data.id, text: editor.value, revision, composing,
        selectionStart: editor.selectionStart, selectionEnd: editor.selectionEnd
      });
      break;
    case 'unlock':
      if (activeSession) editor.readOnly = false;
      break;
    case 'stop':
      activeSession = false;
      editor.readOnly = true;
      port?.close();
      port = null;
      break;
  }
}

function connect(event) {
  const options = event.data;
  if (event.source !== parent || event.origin !== site || options?.type !== 'aiss-inline-connect' ||
      options.token !== token || !event.ports[0] || port) return;
  window.removeEventListener('message', connect);
  port = event.ports[0];
  port.onmessage = fromHost;
  port.postMessage({ type: 'warm-ready' });
}

editor.addEventListener('compositionstart', () => {
  composing = true;
});
editor.addEventListener('compositionend', () => {
  composing = false;
  compositionEndAt = performance.now();
  if (commitOnEnd) commit('blur');
  else checkBoundaryCommit();
  commitOnEnd = false;
  measureHeight();
  if (notifyOnEnd) {
    notifyOnEnd = false;
    port?.postMessage({ type: 'composition-ended', sessionId });
  }
});
editor.addEventListener('input', event => {
  if (!activeSession) return;
  revision++;
  measureHeight();
  if (!event.isComposing) checkBoundaryCommit();
});
editor.addEventListener('blur', () => {
  if (!activeSession) return;
  if (composing) commitOnEnd = true;
  else commit('blur');
});

function leaveForNative(action, details = {}) {
  commit('native', {
    action, selectionStart: editor.selectionStart, selectionEnd: editor.selectionEnd, ...details
  });
}

editor.addEventListener('keydown', event => {
  if (!port || !activeSession || composing || event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Enter' && performance.now() - compositionEndAt < 80) return;
  if (event.key === 'Escape' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
    event.preventDefault();
    leaveForNative('escape');
    return;
  }
  if (event.key !== 'Enter' || event.shiftKey || event.altKey ||
      !(event.ctrlKey || event.metaKey || enterToSend)) return;
  event.preventDefault();
  if (!event.repeat) commit('send', { shortcut: event.metaKey ? 'meta' : event.ctrlKey ? 'ctrl' : 'enter' });
});

function hasFiles(transfer) {
  return !!transfer && (transfer.files.length > 0 || Array.from(transfer.types).includes('Files'));
}

function forwardFiles(event, transfer) {
  if (!port || !activeSession || !hasFiles(transfer)) return;
  event.preventDefault();
  const files = Array.from(transfer.files);
  leaveForNative(event.type, { files, plainText: transfer.getData('text/plain') });
}

editor.addEventListener('paste', event => forwardFiles(event, event.clipboardData));
editor.addEventListener('dragover', event => {
  if (hasFiles(event.dataTransfer)) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }
});
editor.addEventListener('drop', event => forwardFiles(event, event.dataTransfer));
window.addEventListener('resize', measureHeight);
window.addEventListener('pagehide', () => { if (activeSession && !composing) commit('blur'); });

if (parent !== window && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(token)) {
  window.addEventListener('message', connect);
  parent.postMessage({ type: 'aiss-inline-ready', token }, site);
}
