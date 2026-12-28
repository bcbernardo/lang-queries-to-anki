/* Options page logic. */
'use strict';

const $ = (sel) => document.querySelector(sel);

const KIND_ORDER = ['translation', 'meaning', 'synonym', 'cloze', 'phrase'];
const KIND_DESC = {
  translation: 'Word → translation(s) — e.g. Linguee results',
  meaning: 'Word → meaning(s) / definition(s) — same language',
  synonym: 'Word → synonym(s) / antonym(s) — Thesaurus.com',
  cloze: 'Example usage → cloze deletion (needs a Cloze note type)',
  phrase: 'Phrase ↔ translated phrase — Linguee expressions (each phrase its own card)'
};

let settings = null;
let decks = [];
let models = [];

/* ------------------------------------------------------------------ */
/* Loading / saving                                                    */
/* ------------------------------------------------------------------ */

async function load() {
  const stored = await chrome.storage.sync.get(null);
  settings = lqaMergeSettings(stored);
  render();
}

async function save() {
  settings.ankiConnectUrl = $('#ankiUrl').value.trim() || LQA_DEFAULT_SETTINGS.ankiConnectUrl;
  settings.tags = $('#tags').value.trim();
  settings.allowDuplicates = $('#allowDuplicates').checked;
  settings.includePronunciation = $('#includePronunciation').checked;
  settings.typeTags = $('#typeTags').checked;
  settings.langTags = $('#langTags').checked;
  settings.siteTags = $('#siteTags').checked;
  settings.nativeLang = $('#nativeLang').value.trim().toLowerCase();
  settings.deck = $('#deck').value.trim() || LQA_DEFAULT_SETTINGS.deck;
  LQA_SITES.forEach((site) => {
    settings.enabledSites[site.id] = $('#site-' + site.id).checked;
  });
  KIND_ORDER.forEach((kind) => {
    settings.noteTypes[kind] = $('#model-' + kind).value.trim() || LQA_DEFAULT_SETTINGS.noteTypes[kind];
  });
  await chrome.storage.sync.set(settings);
  const state = $('#saveState');
  state.textContent = 'Saved ✓';
  setTimeout(() => (state.textContent = ''), 1800);
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

function render() {
  $('#ankiUrl').value = settings.ankiConnectUrl;
  $('#tags').value = settings.tags;
  $('#allowDuplicates').checked = !!settings.allowDuplicates;
  $('#includePronunciation').checked = !!settings.includePronunciation;
  $('#typeTags').checked = !!settings.typeTags;
  $('#langTags').checked = !!settings.langTags;
  $('#siteTags').checked = !!settings.siteTags;
  $('#nativeLang').value = settings.nativeLang;
  $('#deck').value = settings.deck;

  const sites = $('#siteToggles');
  sites.innerHTML = '';
  LQA_SITES.forEach((site) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.id = 'site-' + site.id;
    input.checked = settings.enabledSites[site.id] !== false;
    label.appendChild(input);
    label.appendChild(document.createTextNode(' ' + site.label));
    sites.appendChild(label);
  });

  const ct = $('#cardTypes');
  ct.innerHTML = '';
  KIND_ORDER.forEach((kind) => {
    const block = document.createElement('div');
    block.className = 'card-type';
    block.innerHTML = `
      <h3>${LQA_KINDS[kind].label}</h3>
      <p class="hint">${KIND_DESC[kind]}</p>
      <div class="row">
        <label for="model-${kind}">Note type</label>
        <input type="text" id="model-${kind}" list="modelList" value="${escapeAttr(settings.noteTypes[kind])}" spellcheck="false">
      </div>
    `;
    ct.appendChild(block);
  });
}

function escapeAttr(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

/* ------------------------------------------------------------------ */
/* Anki helpers                                                        */
/* ------------------------------------------------------------------ */

function send(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (res) => {
      if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
      else resolve(res || { ok: false, error: 'No response' });
    });
  });
}

async function testConnection() {
  const out = $('#testResult');
  out.hidden = false;
  out.className = 'test-result busy';
  // save URL first so the worker uses what the user typed
  await chrome.storage.sync.set({ ankiConnectUrl: $('#ankiUrl').value.trim() });
  const res = await send({ type: 'lqa:ping' });
  if (res.ok) {
    out.className = 'test-result ok';
    out.textContent = `Connected — AnkiConnect ${res.version} at ${res.url} ✓`;
  } else {
    out.className = 'test-result err';
    out.textContent = res.error + (res.hint ? ' — ' + res.hint : '');
  }
}

async function loadFromAnki() {
  const out = $('#testResult');
  await chrome.storage.sync.set({ ankiConnectUrl: $('#ankiUrl').value.trim() });
  const [deckRes, modelRes] = await Promise.all([
    send({ type: 'lqa:getDecks' }),
    send({ type: 'lqa:getModels' })
  ]);
  out.hidden = false;
  if (!deckRes.ok || !modelRes.ok) {
    out.className = 'test-result err';
    out.textContent = (deckRes.error || modelRes.error) + (deckRes.hint ? ' — ' + deckRes.hint : '');
    return;
  }
  decks = deckRes.decks || [];
  models = modelRes.models || [];
  const dl = $('#deckList');
  const ml = $('#modelList');
  dl.innerHTML = decks.map((d) => `<option value="${escapeAttr(d)}"></option>`).join('');
  ml.innerHTML = models.map((m) => `<option value="${escapeAttr(m)}"></option>`).join('');
  out.className = 'test-result ok';
  out.textContent = `Loaded ${decks.length} decks and ${models.length} note types from Anki ✓ (autocomplete is now available in the fields above)`;
}

/* ------------------------------------------------------------------ */
/* Wire up                                                             */
/* ------------------------------------------------------------------ */

$('#saveBtn').addEventListener('click', save);
$('#testBtn').addEventListener('click', testConnection);
$('#loadAnkiBtn').addEventListener('click', loadFromAnki);
$('#ankiUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') testConnection(); });

load();
