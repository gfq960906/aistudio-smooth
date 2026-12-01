// AI Studio Smooth v1.0.1 - Pre-warmed inline smooth-input host
// Keeps one lightweight extension iframe warm on /prompts/ routes so focusing
// the prompt box activates smooth typing instantaneously with zero lag.
// Also enforces Enter = Run / Shift+Enter = newline on the native prompt box.
globalThis.aissInstallInline = function () {
  'use strict';
  const frameUrl = chrome.runtime.getURL('inline.html');
  const extensionOrigin = new URL(frameUrl).origin;
  const promptSelector = 'ms-prompt-box textarea, textarea[aria-label="Enter a prompt"]';
  const isPrompt = el => el instanceof HTMLTextAreaElement && el.matches(promptSelector) &&
    !el.closest('ms-chat-turn, [role="dialog"]') && !el.readOnly && !el.disabled;

  let enabled = false;
  let enterToSendPref = true;
  let nativeCompEndAt = 0;
  let warm = null; // { frame, token, port, ready, bootTimer, onHandshake }
  let active = null;
  let originalOnly = null;
  let serial = 0;
  let sessionCounter = 0;
  let pressedRun = null;
  let suppressClick = null;

  function runButton(editor) {
    const local = editor.closest('ms-prompt-box')?.querySelectorAll('ms-run-button button');
    const buttons = local?.length ? local : document.querySelectorAll('ms-run-button button');
    if (buttons.length === 0) return null;
    for (const button of buttons) {
      if (buttons.length > 1 && button.getClientRects().length === 0) continue;
      const label = (button.querySelector('.run-button-label')?.textContent ||
        button.getAttribute('aria-label') || button.textContent).trim();
      if (/^(?:Run|Submit|Send|运行|发送|提交)(?:$|[\s(（])/i.test(label)) return button;
    }
    return null;
  }

  function hint(text, recovered) {
    let box = document.getElementById('aiss-inline-recovery');
    if (!box) {
      box = document.createElement('aside');
      box.id = 'aiss-inline-recovery';
      box.setAttribute('aria-label', '流畅输入提示');
      document.body.append(box);
    }
    const notice = document.createElement('div');
    const label = document.createElement('span');
    label.setAttribute('role', 'status');
    label.textContent = text;
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '关闭';
    close.onclick = () => { notice.remove(); if (!box.childElementCount) box.remove(); };
    notice.append(label, close);
    if (recovered != null) {
      const field = document.createElement('textarea');
      field.readOnly = true;
      field.setAttribute('aria-label', '保留的草稿');
      field.value = recovered;
      field.addEventListener('focus', () => field.select());
      notice.append(field);
    } else {
      setTimeout(() => close.click(), 7000);
    }
    box.append(notice);
  }

  const styleKeys = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing',
    'color', 'caretColor', 'direction', 'textAlign', 'backgroundColor', 'colorScheme', 'paddingTop', 'paddingBottom',
    'paddingLeft', 'paddingRight', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
    'borderStyle', 'borderColor', 'borderRadius'];

  function appearance(editor) {
    const css = getComputedStyle(editor);
    const style = Object.fromEntries(styleKeys.map(key => [key, css[key]]));
    style.placeholderColor = getComputedStyle(editor, '::placeholder').color;
    return style;
  }

  const valid = s => active === s && location.href === s.url &&
    s.editor.isConnected && warm?.frame?.isConnected && isPrompt(s.editor);

  function place(s) {
    if (!valid(s)) return;
    const rect = s.editor.getBoundingClientRect();
    Object.assign(warm.frame.style, {
      top: rect.top + 'px',
      left: rect.left + 'px',
      width: rect.width + 'px',
      height: rect.height + 'px'
    });
  }

  function destroyWarm() {
    if (!warm) return;
    const w = warm;
    warm = null;
    clearTimeout(w.bootTimer);
    window.removeEventListener('message', w.onHandshake);
    try { w.port?.postMessage({ type: 'stop' }); } catch {}
    w.port?.close();
    w.frame.remove();
  }

  function ensureWarm() {
    if (!enabled || !document.body || !location.pathname.startsWith('/prompts/')) return null;
    if (warm && warm.frame.isConnected) return warm;
    destroyWarm();

    const frame = document.createElement('iframe');
    frame.className = 'aiss-inline-frame';
    frame.title = '提问框 · 流畅输入';
    frame.tabIndex = -1;
    const token = crypto.randomUUID();
    frame.src = frameUrl + '#' + token;

    const w = { frame, token, port: null, ready: false, bootTimer: 0, onHandshake: null };
    w.onHandshake = event => {
      if (warm !== w || event.source !== frame.contentWindow || event.origin !== extensionOrigin ||
          event.data?.type !== 'aiss-inline-ready' || event.data.token !== token || w.port) return;
      const channel = new MessageChannel();
      w.port = channel.port1;
      w.port.onmessage = ({ data: msg }) => handlePortMessage(w, msg);
      frame.contentWindow.postMessage(
        { type: 'aiss-inline-connect', token },
        extensionOrigin,
        [channel.port2]
      );
    };
    window.addEventListener('message', w.onHandshake);
    w.bootTimer = setTimeout(() => {
      if (warm === w && !w.ready) destroyWarm();
    }, 3000);
    warm = w;
    document.body.append(frame);
    return w;
  }

  function release(s, focus = false) {
    if (active !== s) return;
    active = null;
    s.events.abort();
    s.resize?.disconnect();
    s.tree?.disconnect();
    cancelAnimationFrame(s.raf);
    s.editor.classList.remove('aiss-editing-inline');
    s.editor.style.removeProperty('--aiss-editor-min');
    for (const pending of s.reads.values()) pending(null);
    s.reads.clear();
    if (warm?.frame) {
      warm.frame.classList.remove('aiss-inline-visible');
      try { warm.port?.postMessage({ type: 'deactivate', sessionId: s.id }); } catch {}
    }
    if (focus && s.url === location.href && s.editor.isConnected) {
      originalOnly = s.editor;
      s.editor.focus({ preventScroll: true });
    }
  }

  function write(s, text) {
    if (!valid(s) || s.editor.value !== s.baseline || typeof text !== 'string' ||
        (s.editor.maxLength >= 0 && text.length > s.editor.maxLength)) return false;
    if (text === s.baseline) return true;
    s.editor.value = text;
    s.baseline = text;
    s.editor.dispatchEvent(new InputEvent('input', {
      bubbles: true, composed: true, inputType: 'insertReplacementText', data: text
    }));
    return valid(s) && s.editor.value === text;
  }

  function read(s, lock = false) {
    if (!s.connected || !warm?.port) return Promise.resolve(null);
    const id = ++serial;
    return new Promise(resolve => {
      const timer = setTimeout(() => done(null), 700);
      function done(value) { clearTimeout(timer); s.reads.delete(id); resolve(value); }
      s.reads.set(id, done);
      warm.port.postMessage({ type: 'read', sessionId: s.id, id, lock });
    });
  }

  function recover(s, text) {
    if (active !== s) return;
    if (typeof text === 'string' && text.length && (!s.editor.isConnected || text !== s.editor.value)) {
      hint('原提问框已变化，这里保留了刚才的文字，可直接复制。', text);
    }
    release(s);
  }

  async function finish() {
    const s = active;
    if (!s || s.sending) return;
    if (!s.connected) { release(s); return; }
    if (!s.finishing) s.finishing = (async () => {
      const result = await read(s);
      if (active !== s) return;
      if (!result) { recover(s, s.lastText); return; }
      if (result.composing && valid(s)) { s.leaveAfterComposition = true; return; }
      if (!write(s, result.text)) { recover(s, result.text); return; }
      try { s.editor.setSelectionRange(result.selectionStart, result.selectionEnd); } catch {}
      release(s);
    })().finally(() => { s.finishing = null; });
    return s.finishing;
  }

  async function send(s, fromFrame) {
    if (active !== s || s.sending || s.finishing) return;
    s.sending = true;
    try {
      const value = fromFrame || await read(s);
      if (active !== s || !value || value.composing) return;
      if (!write(s, value.text)) { recover(s, value.text); return; }
      const button = runButton(s.editor);
      if (!button) return;
      const until = performance.now() + 300;
      while ((button.disabled || button.getAttribute('aria-disabled') === 'true') && valid(s) &&
             s.editor.value === value.text && performance.now() < until) {
        await new Promise(resolve => setTimeout(resolve, 18));
      }
      if (!valid(s) || s.editor.value !== value.text) { recover(s, value.text); return; }
      if (runButton(s.editor) !== button) return;
      if (button.disabled || button.getAttribute('aria-disabled') === 'true') {
        if (value.text.trim()) {
          release(s, true);
          hint('文字已保留在原提问框，等 Run 按钮可用后再发送。');
        }
        return;
      }
      const latest = await read(s, true);
      if (active !== s || !latest || latest.composing) return;
      if (!write(s, latest.text)) { recover(s, latest.text); return; }
      if (button !== runButton(s.editor) || button.disabled || button.getAttribute('aria-disabled') === 'true') return;
      release(s);
      button.click();
    } finally {
      s.sending = false;
      if (active === s) {
        warm?.port?.postMessage({ type: 'unlock', sessionId: s.id });
        if (!enabled || !valid(s)) finish();
      }
    }
  }

  function handBack(s, msg) {
    if (!write(s, msg.text)) { recover(s, msg.text); return; }
    release(s, true);
    const editor = s.editor;
    try {
      editor.setSelectionRange(msg.selectionStart ?? msg.text.length, msg.selectionEnd ?? msg.text.length);
    } catch {}
    if (msg.action !== 'paste' && msg.action !== 'drop') return;
    try {
      const data = new DataTransfer();
      for (const file of msg.files || []) if (file instanceof File) data.items.add(file);
      if (msg.plainText) data.setData('text/plain', msg.plainText);
      const event = msg.action === 'paste'
        ? new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true, composed: true })
        : new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true, composed: true });
      if (data.files.length && !editor.dispatchEvent(event)) return;
    } catch { /* Native editor is focused for retry. */ }
    hint(msg.action === 'paste'
      ? '已切回原提问框，如果未出现附件，请再粘贴一次。'
      : '已切回原提问框，如果未出现附件，请再拖入一次。');
  }

  function retryAfterPause(editor, url, composing) {
    originalOnly = editor;
    const group = new AbortController();
    const options = { signal: group.signal };
    let timer = 0;
    function stop() { clearTimeout(timer); group.abort(); }
    function later() {
      clearTimeout(timer);
      if (composing) return;
      timer = setTimeout(() => {
        stop();
        if (enabled && originalOnly === editor && location.href === url && document.activeElement === editor) {
          originalOnly = null;
          activate(editor);
        }
      }, 450);
    }
    editor.addEventListener('input', later, options);
    editor.addEventListener('compositionstart', () => { composing = true; clearTimeout(timer); }, options);
    editor.addEventListener('compositionend', () => { composing = false; later(); }, options);
    editor.addEventListener('blur', stop, options);
    later();
  }

  function sendActivateToWarm(s) {
    if (!warm?.ready || !warm.port || active !== s || !valid(s)) return;
    if (document.activeElement !== s.editor) { release(s); return; }
    s.baseline = s.lastText = s.editor.value;
    warm.port.postMessage({
      type: 'activate',
      sessionId: s.id,
      text: s.editor.value,
      placeholder: s.editor.placeholder,
      style: appearance(s.editor),
      maxLength: s.editor.maxLength,
      spellcheck: s.editor.spellcheck,
      label: s.editor.getAttribute('aria-label'),
      enterToSend: enterToSendPref
    });
  }

  function handlePortMessage(w, msg) {
    if (warm !== w || !msg) return;
    if (msg.type === 'warm-ready') {
      clearTimeout(w.bootTimer);
      w.ready = true;
      if (active && !active.connected) sendActivateToWarm(active);
      return;
    }
    const s = active;
    if (!s || (msg.sessionId && msg.sessionId !== s.id)) return;
    if (msg.type === 'value') { s.reads.get(msg.id)?.(msg); return; }
    if (msg.type === 'composition-ended' && s.leaveAfterComposition) {
      s.leaveAfterComposition = false;
      finish();
      return;
    }
    if (msg.type === 'activated') {
      if (!valid(s) || document.activeElement !== s.editor) { release(s); return; }
      s.connected = true;
      if (s.baseline !== s.editor.value) {
        s.baseline = s.lastText = s.editor.value;
        w.port.postMessage({ type: 'sync', sessionId: s.id, text: s.editor.value });
      }
      place(s);
      s.editor.classList.add('aiss-editing-inline');
      w.frame.classList.add('aiss-inline-visible');
      w.port.postMessage({
        type: 'focus',
        sessionId: s.id,
        selectionStart: s.editor.selectionStart,
        selectionEnd: s.editor.selectionEnd
      });
      return;
    }
    if (msg.type === 'focused') {
      s.focused = msg.ok;
      if (!msg.ok) release(s, document.activeElement === w.frame || document.activeElement === s.editor);
      return;
    }
    if (msg.type === 'resize' && Number.isFinite(msg.height) && valid(s)) {
      const cssMax = parseFloat(getComputedStyle(s.editor).maxHeight);
      const limit = Math.min(Number.isFinite(cssMax) ? cssMax : Infinity, Math.max(100, innerHeight * 0.38));
      const height = Math.max(s.initialHeight, Math.min(limit, Math.ceil(msg.height)));
      if (height !== s.height) {
        s.height = height;
        s.editor.style.setProperty('--aiss-editor-min', height + 'px');
        s.resizeSoon();
      }
      return;
    }
    if (msg.type !== 'commit' || typeof msg.text !== 'string') return;
    s.lastText = msg.text;
    if (s.finishing) return;
    if (msg.reason === 'native') { handBack(s, msg); return; }
    if (msg.reason === 'send') { send(s, msg); return; }
    if (!write(s, msg.text)) recover(s, msg.text);
  }

  function activate(editor) {
    if (!enabled || active || originalOnly === editor || !isPrompt(editor) ||
        !location.pathname.startsWith('/prompts/') || !runButton(editor)) return;
    const w = ensureWarm();
    if (!w) return;
    const events = new AbortController();
    const s = {
      id: ++sessionCounter,
      editor,
      events,
      url: location.href,
      reads: new Map(),
      baseline: editor.value,
      lastText: editor.value,
      initialHeight: editor.offsetHeight,
      connected: false,
      focused: false,
      raf: 0,
      resizeSoon: () => {
        if (!s.raf) s.raf = requestAnimationFrame(() => { s.raf = 0; place(s); });
      }
    };
    active = s;

    editor.addEventListener('compositionstart', () => {
      if (!s.focused && active === s) { release(s); retryAfterPause(editor, s.url, true); }
    }, { signal: events.signal });
    editor.addEventListener('input', event => {
      if (event.isTrusted && !s.focused && active === s) { release(s); retryAfterPause(editor, s.url, event.isComposing); }
    }, { signal: events.signal });

    s.resize = new ResizeObserver(s.resizeSoon);
    s.resize.observe(editor);
    const box = editor.closest('ms-prompt-box');
    if (box) s.resize.observe(box);
    window.addEventListener('resize', s.resizeSoon, { signal: events.signal });
    window.addEventListener('scroll', e => {
      if (e.target === document || e.target.contains?.(editor)) s.resizeSoon();
    }, { capture: true, passive: true, signal: events.signal });

    // Only observe direct container instead of walking all ancestors up to <html>.
    s.tree = new MutationObserver(() => {
      if (!valid(s)) { finish(); return; }
      s.resizeSoon();
    });
    if (editor.parentElement) s.tree.observe(editor.parentElement, { childList: true });
    if (box && box !== editor.parentElement) s.tree.observe(box, { childList: true });

    place(s);
    if (w.ready) sendActivateToWarm(s);
  }

  document.addEventListener('focusin', event => {
    if (!enabled) return;
    if (originalOnly && event.target !== originalOnly) originalOnly = null;
    if (!active) { activate(event.target); return; }
    if (event.target !== active.editor && event.target !== warm?.frame &&
        event.target.closest?.('ms-run-button') == null) finish();
  }, true);

  function hitsRun(event, button) {
    if (!button || event.target.closest?.('ms-run-button') !== button.closest('ms-run-button')) return false;
    const r = button.getBoundingClientRect();
    return event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom;
  }

  document.addEventListener('pointerdown', event => {
    pressedRun = suppressClick = null;
    const s = active;
    if (s?.connected && event.isTrusted && event.isPrimary && event.button === 0) {
      const button = runButton(s.editor);
      if (button?.disabled && hitsRun(event, button)) {
        pressedRun = { button, s, id: event.pointerId };
        return;
      }
    }
    if (!s || event.target === s.editor || event.target === warm?.frame || event.target.closest?.('ms-run-button')) return;
    finish();
  }, true);

  document.addEventListener('pointercancel', () => { pressedRun = null; }, true);
  document.addEventListener('pointerup', event => {
    const press = pressedRun;
    pressedRun = null;
    if (!press || press.s !== active || press.id !== event.pointerId || !event.isTrusted ||
        runButton(active.editor) !== press.button || !hitsRun(event, press.button)) return;
    suppressClick = press.button;
    send(press.s);
  }, true);

  document.addEventListener('click', event => {
    if (!enabled || !event.isTrusted || event.button !== 0) return;
    if (suppressClick && event.detail > 0 && hitsRun(event, suppressClick)) {
      suppressClick = null;
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const s = active;
    if (!s) { if (document.activeElement === event.target) activate(event.target); return; }
    const button = event.target.closest?.('button');
    if (!s.connected || !button || button !== runButton(s.editor)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    send(s);
  }, true);

  document.addEventListener('compositionend', event => {
    if (isPrompt(event.target)) nativeCompEndAt = performance.now();
  }, true);

  // Also enforce Enter = Run / Shift+Enter = newline directly on the native prompt box
  // (works even if inline smooth input is off or before iframe handoff completes).
  document.addEventListener('keydown', event => {
    if (!enterToSendPref || !event.isTrusted || event.key !== 'Enter') return;
    if (event.isComposing || event.keyCode === 229 || performance.now() - nativeCompEndAt < 80) return;
    const editor = event.target;
    if (!isPrompt(editor) || !location.pathname.startsWith('/prompts/')) return;
    if (event.altKey) return;
    if (event.shiftKey && !event.ctrlKey && !event.metaKey) {
      // Let native textarea insert newline without letting page handlers trigger Run on Shift+Enter.
      event.stopPropagation();
      return;
    }
    if (!event.shiftKey) {
      const btn = runButton(editor);
      if (!btn) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
        btn.click();
      }
    }
  }, true);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && active?.connected) finish();
  });

  return {
    update(on, enterSend = true) {
      const nextEnter = enterSend !== false;
      if (nextEnter !== enterToSendPref) {
        enterToSendPref = nextEnter;
        if (active?.connected && warm?.port) {
          try { warm.port.postMessage({ type: 'style', enterToSend: enterToSendPref }); } catch {}
        }
      }
      if (on === enabled) {
        if (enabled) ensureWarm();
        return;
      }
      enabled = on;
      if (!on) {
        finish().finally(() => destroyWarm());
        return;
      }
      ensureWarm();
      activate(document.activeElement);
    },
    finish
  };
};
