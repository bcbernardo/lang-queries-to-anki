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
    const textField = find(/^text$/i) || fields[0];
    const extraField = find(/^extra$/i) || fields[1];
    const out = { [textField]: note.text || '' };
    if (extraField) out[extraField] = note.extra || '';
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
  });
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
      case 'lqa:injectHere': {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab || !tab.id) return { ok: false, error: 'No active tab' };
        await injectContentScript(tab.id);
        return { ok: true };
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
