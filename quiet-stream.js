// AI Studio Smooth v1.0.1 - Streaming paint accelerator
// Observes only the active streaming turn during confirmed model generation.
// Supports: 'throttle' (batched paint flush), 'segments', 'end', and 'live'.
globalThis.aissInstallQuietStream = function () {
  'use strict';

  const controls = document.getElementsByTagName('ms-run-button');
  const quietClass = 'aiss-smooth-waiting';
  const activeClass = 'aiss-smooth-active';
  const throttleClass = 'aiss-smooth-throttle';
  const segmentsClass = 'aiss-smooth-segments';
  const frozenClass = 'aiss-stream-frozen';
  const tailClass = 'aiss-stream-tail';
  const chunkClass = 'aiss-segment-chunk';
  const waitingHostClass = 'aiss-waiting-host';
  const protectedContent = 'a[href],button,input,select,textarea,details,img,picture,video,audio,iframe,canvas,[contenteditable="true"],[role="button"]';

  const THROTTLE_WINDOW_MS = 340;
  const SEGMENT_DEADLINE_MS = 1800;

  let mode = 'live';
  let url = location.href;
  let latest = null;
  let control = null;
  let busy = false;
  let recentUntil = 0;
  let watched = null;
  let confirmed = false;
  let quietTurn = null;
  let waitingHost = null;
  let modelBody = null;
  let chunk = null;
  let leaf = null;
  let frozenNode = null;
  let position = '';
  let visibleAfter = 0;
  let revealTimer = 0;
  let flushTimer = 0;
  let reconnect = 0;
  let dirtyDuringFreeze = false;

  const runObserver = new MutationObserver(refreshRun);
  const tailObserver = new MutationObserver(changed);

  function clearFreeze() {
    clearTimeout(flushTimer);
    flushTimer = 0;
    dirtyDuringFreeze = false;
    if (frozenNode) {
      frozenNode.classList.remove(frozenClass);
      frozenNode.style.removeProperty('--aiss-tail-h');
      frozenNode = null;
    }
  }

  function revealLeaf() {
    clearTimeout(revealTimer);
    revealTimer = 0;
    leaf?.classList.remove(tailClass);
    chunk?.classList.remove(chunkClass);
  }

  function clearWaitingHost() {
    waitingHost?.classList.remove(waitingHostClass);
    waitingHost = null;
  }

  function detach() {
    tailObserver.disconnect();
    clearInterval(reconnect);
    reconnect = 0;
    clearFreeze();
    revealLeaf();
    clearWaitingHost();
    if (watched) {
      watched.classList.remove(activeClass, throttleClass, segmentsClass, quietClass);
      // Clean up any classes cloned by Angular during final render replacement.
      const leftover = watched.querySelectorAll(
        `.${tailClass}, .${chunkClass}, .${frozenClass}, .${waitingHostClass}`
      );
      for (const node of leftover) {
        node.classList.remove(tailClass, chunkClass, frozenClass, waitingHostClass);
        node.style.removeProperty('--aiss-tail-h');
      }
    }
    quietTurn?.classList.remove(quietClass);
    watched = quietTurn = modelBody = chunk = leaf = null;
    position = '';
    confirmed = false;
  }

  function currentBody() {
    if (!watched) return null;
    if (!modelBody || !watched.contains(modelBody)) {
      modelBody = watched.querySelector('.chat-turn-container.model .turn-content');
    }
    return modelBody;
  }

  function findLastTextChunk(body) {
    const chunks = body.getElementsByTagName('ms-text-chunk');
    for (let i = chunks.length - 1; i >= 0; i--) {
      const p = chunks[i].parentElement;
      if (p?.matches('ms-prompt-chunk.text-chunk') && p.parentElement === body) {
        return { textChunk: chunks[i], host: p, count: chunks.length };
      }
    }
    return null;
  }

  // Locate the active tail block inside the latest text chunk.
  // For throttle mode we can freeze wider block types (including code/tables/math)
  // because we flush them every ~340ms with locked intrinsic height.
  function edge(body, allowRichBlocks) {
    const found = findLastTextChunk(body);
    if (!found) return null;
    let root = found.textChunk.lastElementChild;
    if (root?.localName === 'div') root = root.lastElementChild;
    if (!root?.matches('ms-cmark-node.cmark-node')) {
      return allowRichBlocks && root ? { node: root, chunk: found.textChunk, key: found.count + '/root' } : null;
    }
    let node = root.lastElementChild;
    let key = found.count + '/' + root.childElementCount;
    while (node) {
      const tag = node.localName;
      if (tag === 'p' || (allowRichBlocks && (tag === 'pre' || tag === 'table' || tag === 'blockquote' || tag === 'ms-code-block'))) {
        return { node, chunk: found.textChunk, key };
      }
      if (tag === 'li') {
        const last = node.lastElementChild;
        if (!last || !last.matches('p,ol,ul,ms-cmark-node') ||
            (last.localName === 'ms-cmark-node' && !last.lastElementChild?.matches('p,ol,ul'))) {
          return node.querySelector('p,ol,ul') ? null : { node, chunk: found.textChunk, key };
        }
      } else if (!node.matches('ol,ul,ms-cmark-node')) {
        return allowRichBlocks ? { node, chunk: found.textChunk, key } : null;
      }
      key += '/' + tag + node.childElementCount;
      node = node.lastElementChild;
    }
    return null;
  }

  function renderEnd(body) {
    quietTurn = watched;
    watched.classList.add(quietClass);
    const found = findLastTextChunk(body);
    if (found && found.host !== waitingHost) {
      clearWaitingHost();
      waitingHost = found.host;
      waitingHost.classList.add(waitingHostClass);
    }
  }

  function renderThrottle(body) {
    if (!watched.classList.contains(throttleClass)) watched.classList.add(throttleClass);
    const next = edge(body, true);
    if (!next || next.node.isContentEditable) {
      clearFreeze();
      return;
    }
    // If already frozen on this exact node, just mark dirty so we re-measure on flush.
    if (frozenNode === next.node && flushTimer) {
      dirtyDuringFreeze = true;
      return;
    }
    // Switching to a newly appended block: immediately reveal the previous finished block.
    clearFreeze();
    const target = next.node;
    // Do not freeze interactive controls or media that the user may click mid-stream.
    if (target.querySelector(protectedContent)) return;
    const h = target.offsetHeight;
    if (h >= 20) {
      target.style.setProperty('--aiss-tail-h', Math.min(h, 600) + 'px');
    }
    target.classList.add(frozenClass);
    frozenNode = target;
    flushTimer = setTimeout(() => {
      const hadMore = dirtyDuringFreeze;
      clearFreeze();
      // Let Blink paint one clean frame; if streaming is still pouring tokens,
      // the next mutation will start the next throttle window automatically.
      if (hadMore && busy && watched?.isConnected && mode === 'throttle') {
        // Yield 2 animation frames so the flushed text is clearly visible before next batch.
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (!busy || !watched?.isConnected || mode !== 'throttle') return;
            // Nothing to force; next incoming token triggers freeze naturally.
          });
        });
      }
    }, THROTTLE_WINDOW_MS);
  }

  function renderSegments(body) {
    if (!watched.classList.contains(segmentsClass)) watched.classList.add(segmentsClass);
    const next = edge(body, false);
    if (!next || next.node.querySelector(protectedContent + ',ms-code-block') || next.node.isContentEditable) {
      revealLeaf();
      leaf = chunk = null;
      position = '';
      return;
    }
    if (leaf === next.node && position === next.key) return;
    revealLeaf();
    if (position !== next.key) visibleAfter = performance.now() + SEGMENT_DEADLINE_MS;
    position = next.key;
    leaf = next.node;
    chunk = next.chunk;
    const remaining = visibleAfter - performance.now();
    if (remaining <= 0) {
      revealLeaf();
      return;
    }
    leaf.classList.add(tailClass);
    chunk.classList.add(chunkClass);
    revealTimer = setTimeout(revealLeaf, remaining);
  }

  function render() {
    const body = currentBody();
    if (!body) {
      clearFreeze();
      revealLeaf();
      return;
    }
    if (mode === 'live') return;
    if (mode === 'end') {
      renderEnd(body);
      return;
    }
    if (mode === 'throttle') {
      renderThrottle(body);
      return;
    }
    renderSegments(body);
  }

  function changed(records) {
    if (!watched || !busy) return;
    if (url !== location.href || !watched.isConnected || !control?.isConnected) {
      refreshRun();
      return;
    }
    if (!confirmed) {
      const body = currentBody();
      if (!body || !records.some(record => {
        const node = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        const text = node?.closest('ms-text-chunk');
        return (text && text.parentElement?.matches('ms-prompt-chunk.text-chunk') &&
          text.parentElement.parentElement === body) ||
          (node === body && Array.from(record.addedNodes).some(el => el.matches?.('ms-prompt-chunk.text-chunk'))) ||
          (node?.matches('ms-prompt-chunk.text-chunk') && node.parentElement === body &&
            Array.from(record.addedNodes).some(el => el.localName === 'ms-text-chunk'));
      })) return;
      confirmed = true;
    }
    if (mode === 'live') return;
    if (mode === 'end' && quietTurn && waitingHost?.isConnected) return;
    // Fast path: if all mutations happened inside the already-frozen/hidden leaf, skip DOM walk.
    if (mode === 'throttle' && frozenNode?.isConnected && flushTimer &&
        records.every(r => frozenNode.contains(r.target))) {
      dirtyDuringFreeze = true;
      return;
    }
    if (mode === 'segments' && leaf?.isConnected && leaf.localName === 'p' &&
        records.every(r => leaf.contains(r.target))) {
      // Only bail out if no newly added element is a protected interactive/media node.
      let addedProtected = false;
      for (const r of records) {
        for (const n of r.addedNodes) {
          if (n.nodeType === 1 && (n.matches(protectedContent + ',ms-code-block') || n.querySelector(protectedContent + ',ms-code-block'))) {
            addedProtected = true;
            break;
          }
        }
        if (addedProtected) break;
      }
      if (!addedProtected) return;
    }
    render();
  }

  function pickRunControl() {
    if (controls.length === 1) return controls[0];
    if (controls.length === 0) return null;
    for (let i = 0; i < controls.length; i++) {
      if (controls[i].getClientRects().length > 0) return controls[i];
    }
    return null;
  }

  function refreshRun() {
    const sameRoute = url === location.href && location.pathname.startsWith('/prompts/');
    const next = sameRoute ? pickRunControl() : null;
    if (next !== control) {
      if (control) { detach(); recentUntil = 0; }
      runObserver.disconnect();
      control = next;
      if (control) {
        runObserver.observe(control, {
          subtree: true, childList: true, characterData: true,
          attributes: true, attributeFilter: ['aria-label', 'title']
        });
        if (control.parentElement) runObserver.observe(control.parentElement, { childList: true });
      }
    }
    const button = control?.querySelector('button');
    const label = (button?.querySelector('.run-button-label')?.textContent ||
      button?.getAttribute('aria-label') || button?.textContent || '').trim();
    const stopping = /^(?:stop(?:\s+(?:generating|generation|response))?|停止(?:生成|回答)?)(?:$|\s)/i.test(label);
    if (!stopping || !latest?.isConnected) {
      if (busy || watched) { detach(); recentUntil = 0; }
      busy = false;
      return;
    }
    busy = true;
    if (watched !== latest) {
      detach();
      watched = latest;
      watched.classList.add(activeClass);
      confirmed = performance.now() < recentUntil;
      if (mode !== 'live') {
        tailObserver.observe(watched, { childList: true, subtree: true, characterData: true });
        if (confirmed) render();
      }
      reconnect = setInterval(() => {
        if (url !== location.href || !watched?.isConnected || !control?.isConnected) refreshRun();
      }, 650);
    }
  }

  return {
    update(nextMode, turn, appended) {
      if (nextMode === mode && latest === turn && url === location.href && control?.isConnected) return;
      const sameRoute = url === location.href;
      const newTurn = sameRoute && turn && turn !== latest && appended;
      if (mode !== nextMode || !sameRoute || latest !== turn) {
        detach();
        recentUntil = newTurn ? performance.now() + 1200 : 0;
      }
      mode = nextMode;
      latest = turn;
      url = location.href;
      refreshRun();
    },
    isBusy() {
      return busy;
    }
  };
};
