/*
 * Background service worker:
 *  - sole owner of the AnkiConnect HTTP connection (avoids per-page CORS pain)
 *  - routes content-script / popup / options requests
 *  - installs the selection context menu and injects the content script
 *    on demand for arbitrary ("generic") pages.
 */
importScripts('../common/defaults.js');

const FIELD_CACHE = new Map(); // modelName -> field names

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

async function getSettings() {
  const stored = await chrome.storage.sync.get(null);
  return self.lqaMergeSettings(stored);
}

/* ------------------------------------------------------------------ */
/* AnkiConnect client                                                  */
/* ------------------------------------------------------------------ */

async function ankiInvoke(action, params = {}) {
  const settings = await getSettings();
  let url;
  try {
    url = new URL(settings.ankiConnectUrl);
  } catch {
    throw new Error(`Invalid AnkiConnect URL: ${settings.ankiConnectUrl}`);
  }
  let res;
  try {
    res = await fetch(url.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, version: 6, params })
    });
  } catch (err) {
    const e = new Error(
      `Could not reach AnkiConnect at ${url.toString()}. ` +
      'Make sure Anki is running, the AnkiConnect add-on is installed, and its ' +
      'webBindAddress/port match this URL.'
    );
    e.cause = err;
    throw e;
  }
  if (!res.ok) throw new Error(`AnkiConnect HTTP ${res.status}`);
  const data = await res.json();
  if (data.error) {
    const e = new Error(String(data.error));
    if (/origin|cors/i.test(data.error)) {
      e.hint = 'Add this extension to AnkiConnect’s "webCorsOriginList" (see options page).';
    }
    throw e;
  }
  return data.result;
}

async function modelFieldNames(model) {
  if (!FIELD_CACHE.has(model)) {
    const fields = await ankiInvoke('modelFieldNames', { modelName: model });
    FIELD_CACHE.set(model, fields);
  }
  return FIELD_CACHE.get(model);
}

/**
 * Map the generic note payload ({front,back} or {text,extra}) onto the
 * actual field names of the chosen note type, by name when possible,
 * positionally otherwise.
 */
async function mapFields(note) {
  const fields = await modelFieldNames(note.model);
  if (!fields.length) throw new Error(`Note type "${note.model}" has no fields`);

  const find = (res) => fields.find((f) => res.test(f));
  const looksCloze =
    note.kind === 'cloze' ||
    (note.text !== undefined && note.front === undefined) ||
    !!find(/^text$/i);
  if (looksCloze) {
    // e.g. "Introduction" or "Introdução"
    const introField = fields.length > 1 ? find(/intro/i) : undefined;
    const others = fields.filter((f) => f !== introField);
    const textField = find(/^text$/i) || others[0];
    const extraField = find(/^extra$/i) || others.find((f) => f !== textField);
    const out = { [textField]: note.text || '' };
    let extra = note.extra || '';
    if (note.intro) {
      if (introField) out[introField] = note.intro;
      else extra = note.intro + (extra ? '<br>' + extra : ''); // no such field
    }
    if (extraField) out[extraField] = extra;
    return out;
  }
  const frontField = find(/^front$/i) || fields[0];
  const backField = find(/^back$/i) || fields[1];
  const out = { [frontField]: note.front || '' };
  if (backField) out[backField] = note.back || '';
  return out;
}

async function addNotes(notes) {
  const settings = await getSettings();
  const results = [];
  for (const note of notes) {
    try {
      if (!note.model) throw new Error('No note type configured for this card kind');
      await ankiInvoke('createDeck', { deck: note.deck }); // idempotent
      const fields = await mapFields(note);
      const ankiNote = {
        deckName: note.deck,
        modelName: note.model,
        fields,
        tags: Array.isArray(note.tags) ? note.tags : [],
        options: {
          allowDuplicate: !!settings.allowDuplicates,
          duplicateScope: 'deck'
        }
      };
      const noteId = await ankiInvoke('addNote', { note: ankiNote });
      results.push({ ok: true, noteId, label: note.label });
    } catch (err) {
      const message = String((err && err.message) || err);
      results.push({
        ok: false,
        duplicate: /duplicate/i.test(message),
        error: message,
        hint: err && err.hint,
        label: note.label
      });
    }
  }
  return results;
}

/* ------------------------------------------------------------------ */
/* Index of results that already have a card                           */
/* ------------------------------------------------------------------ */

// Anki is the source of truth, so the marks are shared by every browser
// profile and follow deletions/edits made in Anki. storage.local only caches
// the keys per note, so that a refresh fetches just the new and edited notes
// (and so that marks still show while Anki is closed).
const INDEX_KEY = 'addedIndex'; // { syncedAt, notes: { noteId: [key] } }
const DAY_MS = 24 * 60 * 60 * 1000;
let indexQueue = Promise.resolve();

async function loadIndex() {
  const stored = (await chrome.storage.local.get(INDEX_KEY))[INDEX_KEY];
  return stored && stored.notes ? stored : { syncedAt: 0, notes: {} };
}

async function syncIndex() {
  const settings = await getSettings();
  const deck = (settings.deck || '').trim() || 'Default';
  const query = `"deck:${deck.replace(/[\\"*_]/g, '\\$&')}"`;
  const old = await loadIndex();
  const now = Date.now();

  const ids = await ankiInvoke('findNotes', { query });
  let edited = [];
  if (old.syncedAt) {
    const days = Math.max(1, Math.ceil((now - old.syncedAt) / DAY_MS) + 1);
    edited = await ankiInvoke('findNotes', { query: `${query} edited:${days}` });
  }
  const stale = new Set(edited);
  const notes = {};
  const missing = [];
  for (const id of ids) {
    if (old.notes[id] && !stale.has(id)) notes[id] = old.notes[id];
    else missing.push(id);
  }
  for (let i = 0; i < missing.length; i += 500) {
    const infos = await ankiInvoke('notesInfo', { notes: missing.slice(i, i + 500) });
    for (const info of infos) {
      if (!info || !info.fields) continue; // deleted in the meantime
      const fields = Object.values(info.fields)
        .sort((a, b) => a.order - b.order)
        .map((f) => f.value);
      notes[info.noteId] = self.lqaNoteKeys(fields);
    }
  }
  const index = { syncedAt: now, notes };
  await chrome.storage.local.set({ [INDEX_KEY]: index });
  return index;
}

/** Which of `keys` already have a card? Uses the cache if Anki is closed. */
async function findAdded(keys) {
  const run = indexQueue.then(() => syncIndex().catch(() => loadIndex()));
  indexQueue = run.catch(() => {});
  const known = new Set(Object.values((await run).notes).flat());
  return keys.filter((k) => known.has(k));
}

/* ------------------------------------------------------------------ */
/* Content script injection (for pages outside the supported sites)    */
/* ------------------------------------------------------------------ */

async function injectContentScript(tabId) {
  await chrome.scripting.insertCSS({ target: { tabId }, files: ['content/content.css'] });
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['common/defaults.js', 'content/adapters.js', 'content/main.js']
  });
}

async function sendToTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    await injectContentScript(tabId);
    // give the script a beat to initialise its listener
    await new Promise((r) => setTimeout(r, 150));
    return chrome.tabs.sendMessage(tabId, message);
  }
}

/* ------------------------------------------------------------------ */
/* Context menu                                                        */
/* ------------------------------------------------------------------ */

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'lqa-root',
      title: 'Add “%s” to Anki…',
      contexts: ['selection']
    });
    chrome.contextMenus.create({
      id: 'lqa-cloze',
      parentId: 'lqa-root',
      title: 'Cloze card (sentence with selection hidden)',
      contexts: ['selection']
    });
    chrome.contextMenus.create({
      id: 'lqa-word',
      parentId: 'lqa-root',
      title: 'Word card (selection as front, back left empty)',
      contexts: ['selection']
    });
    updateMenuVisibility();
  });
});

// The supported sites have ✚ buttons instead. Menus can only be limited to
// matching pages, not excluded from them, so follow the active tab.
const activeSiteTabs = () => chrome.tabs.query({
  active: true,
  lastFocusedWindow: true,
  url: chrome.runtime.getManifest().content_scripts[0].matches
});

async function updateMenuVisibility() {
  const visible = !(await activeSiteTabs()).length;
  chrome.contextMenus.update('lqa-root', { visible }, () => void chrome.runtime.lastError);
}

chrome.tabs.onActivated.addListener(updateMenuVisibility);
chrome.windows.onFocusChanged.addListener(updateMenuVisibility);
chrome.tabs.onUpdated.addListener((_id, change, tab) => {
  if (tab.active && (change.status || change.url)) updateMenuVisibility();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab || !tab.id) return;
  const card = info.menuItemId === 'lqa-cloze' ? 'cloze' : 'word';
  try {
    await sendToTab(tab.id, { type: 'lqa:selectionMenu', card });
  } catch (err) {
    console.warn('[lqa] could not reach tab:', err);
  }
});

/* ------------------------------------------------------------------ */
/* Message router                                                      */
/* ------------------------------------------------------------------ */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg && msg.type) {
      case 'lqa:ping': {
        const version = await ankiInvoke('version');
        const settings = await getSettings();
        return { ok: true, version, url: settings.ankiConnectUrl };
      }
      case 'lqa:getDecks':
        return { ok: true, decks: await ankiInvoke('deckNames') };
      case 'lqa:getModels':
        return { ok: true, models: await ankiInvoke('modelNames') };
      case 'lqa:addNotes':
        return { ok: true, results: await addNotes(msg.notes || []) };
      case 'lqa:findAdded':
        return { ok: true, added: await findAdded(msg.keys || []) };
      case 'lqa:injectHere': {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab || !tab.id) return { ok: false, error: 'No active tab' };
        await injectContentScript(tab.id);
        return { ok: true, hasButtons: (await activeSiteTabs()).length > 0 };
      }
      default:
        return { ok: false, error: `Unknown message type: ${msg && msg.type}` };
    }
  })()
    .then((result) => sendResponse(result))
    .catch((err) =>
      sendResponse({ ok: false, error: String((err && err.message) || err), hint: err && err.hint })
    );
  return true; // async response
});
