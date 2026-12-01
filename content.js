(() => {
  'use strict';

  const SETTINGS_KEY = 'aiss_smooth_settings_v1';
  const SCHEMA_VERSION = 2;
  const VISIBLE_COUNTS = [4, 6, 8, 12, 20, 35, 60];
  const STREAM_MODES = ['throttle', 'segments', 'live', 'end'];
  const DEFAULTS = {
    schemaVersion: SCHEMA_VERSION,
    enabled: true,
    mode: 'fast',
    visible: 8,
    autoBudget: true,
    stream: 'throttle',
    draftOnClick: false,
    inlineInput: true,
    enterToSend: true,
    compactPill: false
  };

  const DOM_NODE_BUDGET = 7500;
  const MIN_BUDGET_VISIBLE = 4;
  const HEAVY_TURN_THRESHOLD = 10;
  const HEAVY_NODE_THRESHOLD = 2800;

  const TURN = 'ms-chat-turn';
  const HIDDEN = 'aiss-smooth-hidden';
  const LIGHT = 'aiss-smooth-light';

  let settings = { ...DEFAULTS };
  let extraVisible = 0;
  let showAll = false;
  let items = [];
  let commonParent = null;
  let scrollContainer = null;
  let previousHidden = 0;
  let previousEnabled;
  let observer = null;
  let scheduled = 0;
  let discover = false;
  let membership = false;
  let lastUrl = location.href;
  let loadedSettings = false;
  let findHintUntil = 0;
  let findHintTimer = 0;
  let lastStats = { totalNodes: 0, activeNodes: 0, hiddenCount: 0, budgetTrimmed: false };

  // Cached element counts for finished historical turns (never invalidated unless last turn).
  const nodeCountCache = new WeakMap();

  let toolbar, root, panel, status, topBar, topBarText;
  let statTurns, statDom, toggleButton, allButton, moreButton;
  let modeSelect, visibleSelect, streamSelect, autoBudgetBox, compactBox;
  let draftOnClick, inlineControl, enterSendControl;
  let quietStream, draftBridge, inlineInput;
  let placeUI = () => {};

  const clampVisible = value => {
    const n = Number(value);
    if (VISIBLE_COUNTS.includes(n)) return n;
    // Map legacy values cleanly to nearest option
    if (Number.isFinite(n) && n > 0) {
      return VISIBLE_COUNTS.reduce((best, cur) =>
        Math.abs(cur - n) < Math.abs(best - n) ? cur : best, DEFAULTS.visible);
    }
    return DEFAULTS.visible;
  };

  const shouldHide = () => settings.enabled && settings.mode === 'fast' && !showAll;

  function countTurnNodes(turn, isLatest) {
    if (!isLatest && nodeCountCache.has(turn)) return nodeCountCache.get(turn);
    const count = turn.getElementsByTagName('*').length + 1;
    if (!isLatest && count > 5) nodeCountCache.set(turn, count);
    return count;
  }

  function findScrollContainer() {
    if (scrollContainer?.isConnected && commonParent && scrollContainer.contains(commonParent)) {
      return scrollContainer;
    }
    let el = commonParent;
    while (el && el !== document.documentElement) {
      const style = getComputedStyle(el);
      if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 40) {
        scrollContainer = el;
        return el;
      }
      el = el.parentElement;
    }
    scrollContainer = document.scrollingElement || document.documentElement;
    return scrollContainer;
  }

  function computeWindow() {
    const total = items.length;
    if (!total) {
      return { hiddenCount: 0, totalNodes: 0, activeNodes: 0, budgetTrimmed: false };
    }
    const lastIdx = total - 1;
    let totalNodes = 0;
    const counts = new Array(total);
    for (let i = 0; i < total; i++) {
      const c = countTurnNodes(items[i], i === lastIdx);
      counts[i] = c;
      totalNodes += c;
    }

    if (!shouldHide()) {
      return { hiddenCount: 0, totalNodes, activeNodes: totalNodes, budgetTrimmed: false };
    }

    const baseKeep = settings.visible + extraVisible;
    let keep = Math.min(total, baseKeep);
    let budgetTrimmed = false;

    // Smart DOM node budget: when autoBudget is on and user hasn't manually expanded,
    // keep visible turns within DOM_NODE_BUDGET (always preserving at least MIN_BUDGET_VISIBLE turns).
    if (settings.autoBudget && extraVisible === 0 && keep > MIN_BUDGET_VISIBLE) {
      let acc = 0;
      let budgetedKeep = 0;
      for (let i = total - 1; i >= total - keep; i--) {
        acc += counts[i];
        budgetedKeep++;
        if (budgetedKeep >= MIN_BUDGET_VISIBLE && acc >= DOM_NODE_BUDGET) break;
      }
      if (budgetedKeep < keep) {
        keep = budgetedKeep;
        budgetTrimmed = true;
      }
    }

    const hiddenCount = Math.max(0, total - keep);
    let activeNodes = 0;
    for (let i = hiddenCount; i < total; i++) activeNodes += counts[i];
    return { hiddenCount, totalNodes, activeNodes, budgetTrimmed };
  }

  function detectDarkTheme() {
    const body = document.body;
    const html = document.documentElement;
    if (html.classList.contains('dark-theme') || body?.classList.contains('dark-theme') ||
        html.dataset.theme === 'dark' || body?.dataset.theme === 'dark') return true;
    if (html.classList.contains('light-theme') || body?.classList.contains('light-theme')) return false;
    const bg = body ? getComputedStyle(body).backgroundColor : '';
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg);
    if (m) {
      const lum = (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])) / 255;
      return lum < 0.45;
    }
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  }

  function syncTheme() {
    if (!root) return;
    const dark = detectDarkTheme();
    root.host.classList.toggle('aiss-dark', dark);
    root.host.classList.toggle('aiss-light', !dark);
  }

  function updateTopBarVisibility() {
    if (!topBar) return;
    const hidden = lastStats.hiddenCount;
    if (!hidden || !shouldHide()) {
      topBar.classList.remove('visible');
      return;
    }
    const sc = findScrollContainer();
    const nearTop = sc ? sc.scrollTop < 140 : false;
    const findHint = performance.now() < findHintUntil;
    topBar.classList.toggle('visible', nearTop || findHint);
    if (topBarText) {
      topBarText.textContent = findHint
        ? `已隐藏 ${hidden} 条较早消息（搜索全文可先展开）`
        : `已隐藏 ${hidden} 条较早消息`;
    }
  }

  function applyOptimization(firstNew = items.length) {
    const stats = computeWindow();
    const { hiddenCount, totalNodes, activeNodes, budgetTrimmed } = stats;
    lastStats = stats;

    // Toggle hidden class only on affected range
    const start = Math.min(previousHidden, hiddenCount);
    const end = Math.min(firstNew, Math.max(previousHidden, hiddenCount));
    for (let i = start; i < end; i++) items[i].classList.toggle(HIDDEN, i < hiddenCount);
    for (let i = firstNew; i < items.length; i++) items[i].classList.toggle(HIDDEN, i < hiddenCount);

    // Toggle light rendering optimization class
    const lightStart = previousEnabled === settings.enabled ? firstNew : 0;
    for (let i = lightStart; i < items.length; i++) items[i].classList.toggle(LIGHT, settings.enabled);

    previousHidden = hiddenCount;
    previousEnabled = settings.enabled;

    const heavy = settings.enabled && (items.length >= HEAVY_TURN_THRESHOLD || totalNodes >= HEAVY_NODE_THRESHOLD);
    if (document.documentElement.classList.contains('aiss-smooth-heavy') !== heavy) {
      document.documentElement.classList.toggle('aiss-smooth-heavy', heavy);
    }

    const appendedToHistory = firstNew > 0 && firstNew < items.length;
    const streamMode = shouldHide() && loadedSettings &&
      (heavy || settings.stream === 'end' || settings.stream === 'throttle')
      ? settings.stream
      : 'live';
    quietStream.update(streamMode, items.at(-1) || null, appendedToHistory);

    if (!status) return;
    syncTheme();

    const savedPct = totalNodes > 0 ? Math.max(0, Math.round((1 - activeNodes / totalNodes) * 100)) : 0;
    if (settings.compactPill) {
      status.textContent = hiddenCount ? `⚡ -${hiddenCount}` : '⚡';
      status.classList.add('compact');
    } else {
      status.classList.remove('compact');
      const stateText = !settings.enabled ? '已暂停' : settings.mode === 'light' ? '轻量' : '加速';
      status.textContent = hiddenCount
        ? `⚡ ${stateText} · 隐藏 ${hiddenCount} 条`
        : `⚡ ${stateText}`;
    }
    status.classList.toggle('paused', !settings.enabled);

    if (items.length) {
      statTurns.textContent = `消息：${items.length} 条（显示 ${items.length - hiddenCount} / 隐藏 ${hiddenCount}${budgetTrimmed ? ' · 智能控量' : ''}）`;
      statDom.textContent = `渲染节点：${activeNodes.toLocaleString()} / ${totalNodes.toLocaleString()}${savedPct > 0 ? `（减轻 ${savedPct}%）` : ''}`;
    } else {
      statTurns.textContent = '等待 AI Studio 加载对话内容…';
      statDom.textContent = '仅优化本地渲染，不修改或删除历史消息';
    }

    toggleButton.textContent = settings.enabled ? '暂停优化' : '开启优化';
    moreButton.disabled = hiddenCount === 0;
    allButton.textContent = showAll ? '恢复加速' : '显示全部';
    allButton.disabled = items.length === 0 || !settings.enabled || settings.mode !== 'fast';
    modeSelect.value = settings.mode;
    visibleSelect.value = String(settings.visible);
    visibleSelect.disabled = !shouldHide();
    autoBudgetBox.checked = settings.autoBudget;
    autoBudgetBox.disabled = !shouldHide();
    streamSelect.value = settings.stream;
    streamSelect.disabled = !shouldHide();
    compactBox.checked = settings.compactPill;
    draftOnClick.checked = settings.draftOnClick;
    inlineControl.checked = settings.inlineInput;
    enterSendControl.checked = settings.enterToSend;
    inlineInput.update(
      loadedSettings && settings.enabled && settings.inlineInput && !settings.draftOnClick,
      loadedSettings && settings.enterToSend
    );
    updateTopBarVisibility();
  }

  function saveSettings() {
    chrome.storage.local.set({ [SETTINGS_KEY]: { ...settings, schemaVersion: SCHEMA_VERSION } });
  }

  function restoreMore(step = 8) {
    if (!shouldHide()) return;
    const currentHidden = lastStats.hiddenCount;
    if (!currentHidden) return;
    const anchor = items[currentHidden];
    const sc = findScrollContainer();
    const prevTop = anchor ? anchor.getBoundingClientRect().top : 0;

    // Ensure extraVisible starts from what is actually visible right now (including autoBudget trim)
    const currentlyVisible = items.length - currentHidden;
    const targetVisible = Math.min(items.length, currentlyVisible + step);
    extraVisible = Math.max(0, targetVisible - settings.visible);
    applyOptimization();

    // Preserve scroll anchor so newly unhidden messages expand cleanly above without jumping.
    if (anchor && sc) {
      requestAnimationFrame(() => {
        const delta = anchor.getBoundingClientRect().top - prevTop;
        if (Math.abs(delta) > 2) sc.scrollTop += delta;
      });
    }
  }

  function enableToolbarMovement() {
    const positionKey = 'aiss_smooth_position_v2';
    const margin = 12;
    const gap = 8;
    const clamp = (n, max) => Math.max(0, Math.min(n, max));
    // Default: clean bottom-right corner above prompt edge, away from top header buttons
    const DEFAULT_POS = { x: 1, y: 0.08 };
    let position = { ...DEFAULT_POS };
    let gesture = null;
    let suppressClick = false;
    let movedLocally = false;

    function availableSpace() {
      return {
        x: Math.max(0, document.documentElement.clientWidth - status.offsetWidth - 2 * margin),
        y: Math.max(0, document.documentElement.clientHeight - status.offsetHeight - 2 * margin)
      };
    }

    function place(space = availableSpace()) {
      const left = margin + Math.round(position.x * space.x);
      const top = margin + Math.round(position.y * space.y);
      toolbar.style.left = left + 'px';
      toolbar.style.top = top + 'px';
      if (!panel.classList.contains('open')) return;

      const width = document.documentElement.clientWidth;
      const height = document.documentElement.clientHeight;
      const above = top - margin - gap;
      const below = height - top - status.offsetHeight - margin - gap;
      panel.style.left = Math.max(margin, Math.min(left, width - panel.offsetWidth - margin)) + 'px';
      panel.style.maxHeight = Math.max(120, Math.max(above, below)) + 'px';
      panel.style.top = below >= above ? (top + status.offsetHeight + gap) + 'px' : 'auto';
      panel.style.bottom = below >= above ? 'auto' : (height - top + gap) + 'px';
    }
    placeUI = place;

    function moveTo(left, top) {
      const space = availableSpace();
      movedLocally = true;
      position = {
        x: space.x ? clamp((left - margin) / space.x, 1) : position.x,
        y: space.y ? clamp((top - margin) / space.y, 1) : position.y
      };
      place(space);
    }

    function savePosition() {
      chrome.storage.local.set({ [positionKey]: position });
    }

    function closePanel() {
      if (!panel.classList.contains('open')) return;
      panel.classList.remove('open');
      status.setAttribute('aria-expanded', 'false');
    }

    function togglePanel() {
      const open = panel.classList.toggle('open');
      status.setAttribute('aria-expanded', String(open));
      if (open) { syncTheme(); place(); }
    }

    status.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0 || gesture) return;
      const rect = status.getBoundingClientRect();
      suppressClick = false;
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false };
      status.setPointerCapture(event.pointerId);
    });
    status.addEventListener('pointermove', event => {
      if (gesture?.id !== event.pointerId) return;
      const dx = event.clientX - gesture.x;
      const dy = event.clientY - gesture.y;
      if (!gesture.moved && Math.hypot(dx, dy) < 5) return;
      gesture.moved = true;
      moveTo(gesture.left + dx, gesture.top + dy);
    });
    function finishGesture(event) {
      if (gesture?.id !== event.pointerId) return;
      const moved = gesture.moved;
      const touchTap = !moved && event.type === 'pointerup' && event.pointerType === 'touch';
      suppressClick = moved || touchTap;
      gesture = null;
      if (moved) savePosition();
      if (touchTap) togglePanel();
    }
    status.addEventListener('pointerup', finishGesture);
    status.addEventListener('lostpointercapture', finishGesture);
    status.addEventListener('pointercancel', finishGesture);

    status.addEventListener('click', event => {
      if (suppressClick && event.detail > 0) return;
      togglePanel();
    });

    // Click outside or Escape closes the settings dialog cleanly
    document.addEventListener('pointerdown', event => {
      if (!panel.classList.contains('open')) return;
      const path = event.composedPath();
      if (!path.includes(panel) && !path.includes(status)) closePanel();
    }, true);
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && panel.classList.contains('open')) {
        closePanel();
        status.focus();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && lastStats.hiddenCount > 0) {
        findHintUntil = performance.now() + 6500;
        clearTimeout(findHintTimer);
        updateTopBarVisibility();
        findHintTimer = setTimeout(updateTopBarVisibility, 6600);
      }
    }, true);

    const steps = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] };
    status.addEventListener('keydown', event => {
      const step = steps[event.key];
      if (!step || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = status.getBoundingClientRect();
      moveTo(rect.left + step[0], rect.top + step[1]);
      savePosition();
    });

    root.getElementById('reset-pos').addEventListener('click', () => {
      position = { ...DEFAULT_POS };
      savePosition();
      place();
    });

    chrome.storage.local.get(positionKey, result => {
      const saved = result[positionKey];
      if (movedLocally || gesture || !Number.isFinite(saved?.x) || !Number.isFinite(saved?.y)) return;
      position = { x: clamp(saved.x, 1), y: clamp(saved.y, 1) };
      place();
    });
    new ResizeObserver(() => place()).observe(status);
    window.addEventListener('resize', () => place());
    place();
  }

  function createUI() {
    if (!document.body || document.getElementById('aiss-smooth-toolbar')) return;
    toolbar = document.createElement('div');
    toolbar.id = 'aiss-smooth-toolbar';
    toolbar.style.cssText = 'position:fixed;width:max-content;z-index:2147483000;font:12.5px system-ui,-apple-system,sans-serif';
    root = toolbar.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>
        :host {
          --bg: rgba(255, 255, 255, 0.92);
          --bg-solid: #ffffff;
          --surface: #f4f6f9;
          --fg: #1f2937;
          --muted: #5f6b7a;
          --border: rgba(15, 23, 42, 0.12);
          --accent: #1a73e8;
          --accent-soft: rgba(26, 115, 232, 0.1);
          --pill-bg: rgba(255, 255, 255, 0.88);
          --pill-fg: #1f2937;
          --shadow: 0 4px 18px rgba(15, 23, 42, 0.12);
        }
        :host(.aiss-dark) {
          --bg: rgba(30, 34, 42, 0.92);
          --bg-solid: #1e222a;
          --surface: #282d38;
          --fg: #e8edf5;
          --muted: #9aa5b5;
          --border: rgba(255, 255, 255, 0.12);
          --accent: #8ab4f8;
          --accent-soft: rgba(138, 180, 248, 0.14);
          --pill-bg: rgba(34, 39, 49, 0.86);
          --pill-fg: #e8edf5;
          --shadow: 0 6px 22px rgba(0, 0, 0, 0.42);
        }
        * { box-sizing: border-box; }
        button, select, input { font: inherit; }
        button, select { cursor: pointer; }
        button {
          padding: 5px 10px;
          border: 1px solid var(--border);
          border-radius: 8px;
          background: var(--surface);
          color: var(--fg);
          transition: background .12s ease, border-color .12s ease;
        }
        button:hover:not(:disabled) {
          background: var(--accent-soft);
          border-color: var(--accent);
        }
        button:disabled { opacity: .42; cursor: default; }
        #pill {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          height: 30px;
          padding: 0 11px;
          max-width: calc(100vw - 24px);
          overflow: hidden;
          white-space: nowrap;
          text-overflow: ellipsis;
          touch-action: none;
          user-select: none;
          cursor: grab;
          background: var(--pill-bg);
          color: var(--pill-fg);
          border: 1px solid var(--border);
          border-radius: 999px;
          backdrop-filter: blur(10px);
          -webkit-backdrop-filter: blur(10px);
          box-shadow: var(--shadow);
          font-size: 12px;
          font-weight: 500;
        }
        #pill.compact { padding: 0 9px; }
        #pill.paused { opacity: .68; }
        #pill:active { cursor: grabbing; }

        #top-bar {
          position: fixed;
          top: 58px;
          left: 50%;
          transform: translate(-50%, -10px);
          opacity: 0;
          pointer-events: none;
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 5px 10px 5px 12px;
          border-radius: 999px;
          background: var(--pill-bg);
          color: var(--pill-fg);
          border: 1px solid var(--border);
          backdrop-filter: blur(10px);
          -webkit-backdrop-filter: blur(10px);
          box-shadow: var(--shadow);
          font-size: 12px;
          transition: opacity .16s ease, transform .16s ease;
          z-index: 2147482999;
        }
        #top-bar.visible {
          opacity: 1;
          pointer-events: auto;
          transform: translate(-50%, 0);
        }
        #top-bar button {
          padding: 2px 8px;
          font-size: 11.5px;
          border-radius: 999px;
        }

        #panel {
          display: none;
          position: fixed;
          width: 304px;
          max-width: calc(100vw - 24px);
          overflow: auto;
          overscroll-behavior: contain;
          background: var(--bg);
          color: var(--fg);
          border-radius: 14px;
          padding: 13px 14px;
          border: 1px solid var(--border);
          backdrop-filter: blur(14px);
          -webkit-backdrop-filter: blur(14px);
          box-shadow: var(--shadow);
          line-height: 1.45;
        }
        #panel.open { display: block; }
        .top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
        .title { font-size: 14px; font-weight: 650; display: flex; align-items: center; gap: 6px; }
        .badge { font-size: 10.5px; padding: 1px 6px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); font-weight: 600; }
        #close { border: none; background: transparent; padding: 2px 6px; font-size: 17px; color: var(--muted); }
        #close:hover { color: var(--fg); background: var(--surface); }
        .stats {
          background: var(--surface);
          border: 1px solid var(--border);
          border-radius: 10px;
          padding: 8px 10px;
          margin-bottom: 10px;
          font-size: 11.5px;
          color: var(--muted);
        }
        .stats strong { color: var(--fg); font-weight: 600; display: block; margin-bottom: 2px; }
        .group { border-top: 1px solid var(--border); padding-top: 8px; margin-top: 8px; }
        .config { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin: 7px 0; font-size: 12.5px; }
        select {
          width: 142px;
          background: var(--bg-solid);
          color: var(--fg);
          border-radius: 8px;
          border: 1px solid var(--border);
          padding: 4px 6px;
          font-size: 12px;
        }
        input[type="checkbox"] { accent-color: var(--accent); width: 15px; height: 15px; cursor: pointer; }
        .actions { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 10px; }
        .actions .full { grid-column: 1 / -1; }
        .sub-actions { display: flex; justify-content: space-between; align-items: center; margin-top: 8px; gap: 6px; }
        .link-btn { border: none; background: transparent; color: var(--muted); font-size: 11.5px; padding: 3px 4px; }
        .link-btn:hover { color: var(--accent); background: transparent; border-color: transparent; }
        #draft-error { font-size: 11.5px; color: #ef4444; margin-top: 4px; }
        .note { font-size: 11px; color: var(--muted); margin-top: 8px; line-height: 1.4; }
      </style>

      <div id="top-bar" role="region" aria-label="展开较早消息">
        <span id="top-bar-text">已隐藏较早消息</span>
        <button type="button" id="top-more">+8 条</button>
        <button type="button" id="top-all">全部显示</button>
      </div>

      <section id="panel" role="dialog" aria-label="AI Studio 长对话加速设置">
        <div class="top">
          <div class="title">⚡ AI Studio Smooth <span class="badge">v1.0.1</span></div>
          <button id="close" title="收起 (Esc)">×</button>
        </div>
        <div class="stats">
          <strong id="stat-turns">等待聊天加载…</strong>
          <div id="stat-dom">仅优化本地渲染，不修改或删除历史消息</div>
        </div>

        <label class="config"><span>优化方式</span><select id="mode">
          <option value="fast">强力：隐藏旧消息</option>
          <option value="light">轻量：原生跳过渲染</option>
        </select></label>
        <label class="config"><span>保留最新消息</span><select id="visible">
          ${VISIBLE_COUNTS.map(count => `<option value="${count}">${count} 条</option>`).join('')}
        </select></label>
        <label class="config" title="单条消息很长或公式很多时，自动限制可见 DOM 总数，防止卡顿">
          <span>智能节点控量（防公式/长文卡顿）</span>
          <input type="checkbox" id="auto-budget">
        </label>
        <label class="config"><span>生成时加速</span><select id="stream">
          <option value="throttle">智能防抖刷新（推荐）</option>
          <option value="segments">分段显示</option>
          <option value="live">原生逐字实时</option>
          <option value="end">生成完再显示正文</option>
        </select></label>

        <div class="group">
          <label class="config" title="预热独立输入层，输入过程中不触发页面重排">
            <span>原位流畅输入（零卡顿）</span>
            <input type="checkbox" id="inline-input">
          </label>
          <label class="config" title="按 Enter 直接触发 Run 发送，按 Shift+Enter 换行（兼容中文输入法）">
            <span>按 Enter 直接 Run（Shift+Enter 换行）</span>
            <input type="checkbox" id="enter-to-send">
          </label>
          <label class="config"><span>点击空白框时改用独立窗口</span><input type="checkbox" id="draft-on-click"></label>
          <label class="config"><span>悬浮按钮迷你模式</span><input type="checkbox" id="compact-pill"></label>
          <div id="draft-error" role="status"></div>
        </div>

        <div class="actions">
          <button type="button" id="more">展开更早 8 条</button>
          <button type="button" id="all">显示全部</button>
          <button type="button" id="toggle" class="full">暂停优化</button>
        </div>
        <div class="sub-actions">
          <button type="button" id="open-draft" class="link-btn">↗ 独立草稿窗口</button>
          <button type="button" id="reset-pos" class="link-btn">重置按钮位置</button>
        </div>
        <div class="note">完全本地运行，不调用 API、不删除对话。拖动悬浮按钮可任意摆放。</div>
      </section>

      <button id="pill" aria-label="打开 AI Studio 加速设置" aria-controls="panel" aria-expanded="false" title="单击打开设置，拖动可移动位置">⚡ 加速</button>
    `;

    document.body.appendChild(toolbar);
    panel = root.getElementById('panel');
    status = root.getElementById('pill');
    topBar = root.getElementById('top-bar');
    topBarText = root.getElementById('top-bar-text');
    statTurns = root.getElementById('stat-turns');
    statDom = root.getElementById('stat-dom');
    toggleButton = root.getElementById('toggle');
    allButton = root.getElementById('all');
    moreButton = root.getElementById('more');
    modeSelect = root.getElementById('mode');
    visibleSelect = root.getElementById('visible');
    streamSelect = root.getElementById('stream');
    autoBudgetBox = root.getElementById('auto-budget');
    compactBox = root.getElementById('compact-pill');
    draftOnClick = root.getElementById('draft-on-click');
    inlineControl = root.getElementById('inline-input');
    enterSendControl = root.getElementById('enter-to-send');

    enableToolbarMovement();

    const draftError = root.getElementById('draft-error');
    async function openDraft() {
      draftError.textContent = '';
      try {
        await inlineInput.finish();
        await draftBridge.open();
        panel.classList.remove('open');
        status.setAttribute('aria-expanded', 'false');
      } catch (error) {
        draftError.textContent = error.message || '无法打开草稿窗口，请刷新页面后重试。';
        if (!panel.classList.contains('open')) status.click();
      }
    }

    root.getElementById('open-draft').addEventListener('click', event => {
      if (event.isTrusted) openDraft();
    });
    draftOnClick.addEventListener('change', () => {
      settings.draftOnClick = draftOnClick.checked;
      if (settings.draftOnClick) settings.inlineInput = false;
      saveSettings();
      applyOptimization();
    });
    inlineControl.addEventListener('change', () => {
      settings.inlineInput = inlineControl.checked;
      if (settings.inlineInput) settings.draftOnClick = false;
      saveSettings();
      applyOptimization();
    });
    enterSendControl.addEventListener('change', () => {
      settings.enterToSend = enterSendControl.checked;
      saveSettings();
      applyOptimization();
    });
    autoBudgetBox.addEventListener('change', () => {
      settings.autoBudget = autoBudgetBox.checked;
      extraVisible = 0;
      saveSettings();
      applyOptimization();
    });
    compactBox.addEventListener('change', () => {
      settings.compactPill = compactBox.checked;
      saveSettings();
      applyOptimization();
      placeUI();
    });
    document.addEventListener('click', event => {
      if (settings.draftOnClick && settings.enabled && event.isTrusted && event.button === 0 &&
          !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
          event.target instanceof HTMLTextAreaElement && !event.target.value.trim() &&
          event.target.matches('ms-prompt-box textarea, textarea[aria-label="Enter a prompt"]')) {
        openDraft();
      }
    });
    root.getElementById('close').addEventListener('click', () => {
      panel.classList.remove('open');
      status.setAttribute('aria-expanded', 'false');
      status.focus();
    });
    moreButton.addEventListener('click', () => restoreMore(8));
    root.getElementById('top-more').addEventListener('click', () => restoreMore(8));
    const toggleShowAll = () => {
      showAll = !showAll;
      extraVisible = 0;
      applyOptimization();
    };
    allButton.addEventListener('click', toggleShowAll);
    root.getElementById('top-all').addEventListener('click', () => {
      showAll = true;
      extraVisible = 0;
      applyOptimization();
    });
    toggleButton.addEventListener('click', () => {
      settings.enabled = !settings.enabled;
      saveSettings();
      applyOptimization();
    });
    modeSelect.addEventListener('change', () => {
      settings.mode = modeSelect.value;
      extraVisible = 0;
      showAll = false;
      saveSettings();
      applyOptimization();
    });
    visibleSelect.addEventListener('change', () => {
      settings.visible = clampVisible(visibleSelect.value);
      extraVisible = 0;
      showAll = false;
      saveSettings();
      applyOptimization();
    });
    streamSelect.addEventListener('change', () => {
      settings.stream = streamSelect.value;
      saveSettings();
      applyOptimization();
    });
  }

  // Ultra-low-overhead observer:
  // Only watches commonParent shallowly once found (zero sibling subtree noise!).
  function watchList() {
    observer.disconnect();
    if (!commonParent) {
      if (document.body) observer.observe(document.body, { childList: true, subtree: true });
      return;
    }
    observer.observe(commonParent, { childList: true });
  }

  function syncList() {
    clearTimeout(scheduled);
    scheduled = 0;
    if (toolbar && !toolbar.isConnected && document.body) document.body.appendChild(toolbar);
    if (discover || membership) {
      const next = discover || !commonParent || !commonParent.isConnected
        ? Array.from(document.querySelectorAll(TURN))
        : Array.from(commonParent.children).filter(node => node.localName === TURN);
      const appended = items.length <= next.length && items.every((item, i) => item === next[i]);
      const firstNew = appended ? items.length : 0;
      items = next;
      let needsRebind = false;
      if (discover || !commonParent || !commonParent.isConnected) {
        const firstParent = items[0]?.parentElement || null;
        const nextParent = firstParent && items.every(item => item.parentElement === firstParent) ? firstParent : null;
        if (nextParent !== commonParent) {
          commonParent = nextParent;
          scrollContainer = null;
          needsRebind = true;
        }
      }
      if (!items.length && commonParent) {
        commonParent = null;
        scrollContainer = null;
        needsRebind = true;
      }
      applyOptimization(firstNew);
      if (needsRebind) watchList();
    }
    discover = membership = false;
  }

  function listChanged(records) {
    if (commonParent) {
      for (const record of records) {
        if (record.target !== commonParent) continue;
        for (const list of [record.addedNodes, record.removedNodes]) {
          for (const node of list) {
            if (node.nodeType === 1 && node.localName === TURN) {
              membership = true;
              break;
            }
          }
          if (membership) break;
        }
        if (membership) break;
      }
    } else {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType !== 1 || node === toolbar) continue;
          if (node.localName === TURN || (node.childElementCount && node.querySelector(TURN))) {
            discover = true;
            break;
          }
        }
        if (discover) break;
      }
    }
    if (!scheduled && (discover || membership)) {
      scheduled = setTimeout(syncList, commonParent ? 24 : 80);
    }
  }

  function routeChanged() {
    if (lastUrl === location.href) return;
    lastUrl = location.href;
    draftBridge.reset();
    inlineInput.finish();
    extraVisible = 0;
    showAll = false;
    commonParent = null;
    scrollContainer = null;
    discover = true;
    syncList();
    watchList();
  }

  function readSettings(value = {}) {
    const isLegacyV1 = !value || !value.schemaVersion || value.schemaVersion < SCHEMA_VERSION;
    const rawVisible = value?.visible;
    const migratedVisible = isLegacyV1 && (rawVisible === undefined || Number(rawVisible) === 35)
      ? DEFAULTS.visible
      : clampVisible(rawVisible);
    const rawStream = value?.stream;
    const migratedStream = isLegacyV1 && (!rawStream || rawStream === 'segments')
      ? DEFAULTS.stream
      : STREAM_MODES.includes(rawStream) ? rawStream : value?.quiet === true ? 'end' : DEFAULTS.stream;

    return {
      schemaVersion: SCHEMA_VERSION,
      enabled: typeof value?.enabled === 'boolean' ? value.enabled : DEFAULTS.enabled,
      mode: value?.mode === 'light' ? 'light' : 'fast',
      visible: migratedVisible,
      autoBudget: typeof value?.autoBudget === 'boolean' ? value.autoBudget : DEFAULTS.autoBudget,
      stream: migratedStream,
      draftOnClick: value?.draftOnClick === true,
      inlineInput: value?.draftOnClick !== true && value?.inlineInput !== false,
      enterToSend: value?.enterToSend !== false,
      compactPill: value?.compactPill === true
    };
  }

  function init() {
    if (document.getElementById('aiss-smooth-toolbar')) return;
    draftBridge = globalThis.aissInstallDraftBridge();
    inlineInput = globalThis.aissInstallInline();
    createUI();
    quietStream = globalThis.aissInstallQuietStream();
    observer = new MutationObserver(listChanged);
    discover = true;
    syncList();
    watchList();

    // Lightweight scroll listener to show/hide the top restore bar cleanly
    let scrollRaf = 0;
    document.addEventListener('scroll', () => {
      if (!lastStats.hiddenCount || scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        updateTopBarVisibility();
      });
    }, { capture: true, passive: true });

    // Periodic lightweight health check for SPA shell replacement & theme switches
    setInterval(() => {
      if (lastUrl !== location.href) { routeChanged(); return; }
      if (commonParent && !commonParent.isConnected) {
        commonParent = null;
        discover = true;
        syncList();
        watchList();
      } else if (!commonParent && document.querySelector(TURN)) {
        discover = true;
        syncList();
      }
      syncTheme();
    }, 1500);

    if (window.navigation) window.navigation.addEventListener('currententrychange', routeChanged);

    chrome.storage.local.get(SETTINGS_KEY, result => {
      const raw = result[SETTINGS_KEY];
      settings = readSettings(raw);
      loadedSettings = true;
      if (!raw || raw.schemaVersion !== SCHEMA_VERSION) saveSettings();
      applyOptimization();
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[SETTINGS_KEY]) return;
      const next = readSettings(changes[SETTINGS_KEY].newValue);
      if (Object.keys(DEFAULTS).every(key => settings[key] === next[key])) return;
      settings = next;
      extraVisible = 0;
      applyOptimization();
    });
  }

  if (document.body) init();
  else document.addEventListener('DOMContentLoaded', init, { once: true });
})();
