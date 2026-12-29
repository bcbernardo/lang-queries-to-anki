/* Popup: connection status, quick site toggles, inject-on-demand. */
'use strict';

const $ = (sel) => document.querySelector(sel);

function send(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (res) => {
      if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
      else resolve(res || { ok: false, error: 'No response' });
    });
  });
}

async function ping() {
  const res = await send({ type: 'lqa:ping' });
  const dot = $('#dot');
  const text = $('#statusText');
  if (res.ok) {
    dot.classList.add('on');
    text.textContent = `AnkiConnect ${res.version} connected`;
  } else {
    dot.classList.add('off');
    text.textContent = 'Anki not reachable';
    text.title = res.error || '';
  }
}

async function renderSites() {
  const stored = await chrome.storage.sync.get(null);
  const settings = lqaMergeSettings(stored);
  const box = $('#siteToggles');
  box.innerHTML = '';
  LQA_SITES.forEach((site) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = settings.enabledSites[site.id] !== false;
    input.addEventListener('change', async () => {
      settings.enabledSites[site.id] = input.checked;
      await chrome.storage.sync.set({ enabledSites: settings.enabledSites });
    });
    label.appendChild(input);
    label.appendChild(document.createTextNode(site.label));
    box.appendChild(label);
  });
}

$('#enableHere').addEventListener('click', async () => {
  const res = await send({ type: 'lqa:injectHere' });
  const text = $('#statusText');
  if (res.ok) {
    text.textContent = res.hasButtons ? 'Use the ✚ buttons on this page ✓' : 'Toolbar enabled — select some text ✓';
  } else {
    text.textContent = 'Could not inject here: ' + (res.error || '');
  }
});

$('#optionsBtn').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('#reloadBtn').addEventListener('click', () => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs[0]) chrome.tabs.reload(tabs[0].id);
    window.close();
  });
});

ping();
renderSites();
