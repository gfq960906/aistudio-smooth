'use strict';

const SETTINGS_KEY = 'aiss_smooth_settings_v1';
const DEFAULTS = {
  schemaVersion: 2,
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

const els = {
  enabled: document.getElementById('enabled'),
  visible: document.getElementById('visible'),
  autoBudget: document.getElementById('autoBudget'),
  stream: document.getElementById('stream'),
  inlineInput: document.getElementById('inlineInput'),
  enterToSend: document.getElementById('enterToSend')
};

let current = { ...DEFAULTS };

function render() {
  els.enabled.checked = current.enabled;
  els.visible.value = String(current.visible);
  els.autoBudget.checked = current.autoBudget;
  els.stream.value = current.stream;
  els.inlineInput.checked = current.inlineInput;
  els.enterToSend.checked = current.enterToSend;
}

function save() {
  chrome.storage.local.set({ [SETTINGS_KEY]: { ...current, schemaVersion: 2 } });
}

chrome.storage.local.get(SETTINGS_KEY, res => {
  const saved = res[SETTINGS_KEY];
  if (saved && typeof saved === 'object') {
    current = { ...DEFAULTS, ...saved };
    if (!saved.schemaVersion || saved.schemaVersion < 2) {
      if (saved.visible === 35) current.visible = 8;
      if (saved.stream === 'segments') current.stream = 'throttle';
    }
  }
  render();
});

els.enabled.addEventListener('change', () => { current.enabled = els.enabled.checked; save(); });
els.visible.addEventListener('change', () => { current.visible = Number(els.visible.value); save(); });
els.autoBudget.addEventListener('change', () => { current.autoBudget = els.autoBudget.checked; save(); });
els.stream.addEventListener('change', () => { current.stream = els.stream.value; save(); });
els.inlineInput.addEventListener('change', () => {
  current.inlineInput = els.inlineInput.checked;
  if (current.inlineInput) current.draftOnClick = false;
  save();
});
els.enterToSend.addEventListener('change', () => {
  current.enterToSend = els.enterToSend.checked;
  save();
});

document.getElementById('open').addEventListener('click', () => {
  chrome.tabs.create({ url: 'https://aistudio.google.com/' });
});
