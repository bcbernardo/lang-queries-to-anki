/*
 * Content script core.
 *
 * Responsibilities:
 *  - find a matching site adapter (Linguee / Thesaurus / Cambridge) and
 *    decorate every extracted result with a small "+ Anki" button
 *  - manage the staging tray (bottom-right) where picked results accumulate
 *    and can be sent to Anki in one go
 *  - floating selection toolbar (cloze / word card / stage selection)
 *  - toasts and AnkiConnect feedback
 *
 * On pages without an adapter it runs in "generic mode" (selection toolbar
 * only) — it is injected there on demand via the context menu / popup.
 */
(function () {
  'use strict';

  if (window.__lqaLoaded) return;
  window.__lqaLoaded = true;

  const ADAPTERS = window.LQA_ADAPTERS || [];
  const adapter = ADAPTERS.find((a) => {
    try { return a.matches(window.location); } catch { return false; }
  });

  const SETTINGS = window.lqaMergeSettings ? window.lqaMergeSettings(null) : {};
  let staged = new Map(); // badge element -> item
  let lastScanMeta = { word: '', langs: null };
  let siteActive = false;
  let lastSelection = null; // { text, rect }
  let busy = false;

  /* ================================================================== */
  /* Text helpers                                                        */
  /* ================================================================== */

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function cleanText(el) {
    return (el.textContent || '')
      .replace(/[\u200b\u200e\u200f\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function escapeRe(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function isWordAt(s, i, len) {
    const before = i > 0 ? /\w/.test(s[i - 1]) : false;
    const after = i + len < s.length ? /\w/.test(s[i + len]) : false;
    return !before && !after;
  }

  /** Find an occurrence of `word` (tolerating simple inflections) in `sentence`. */
  function findWordIn(sentence, word) {
    if (!sentence || !word) return null;
    const w = String(word).trim();
    if (w.length < 2) return null;
    const lc = sentence.toLowerCase();
    const wl = w.toLowerCase();
    let i = lc.indexOf(wl);
    if (i >= 0 && isWordAt(lc, i, wl.length)) return sentence.substr(i, w.length);

    const forms = [
      w + 's', w + 'es', w + 'ed', w + 'd', w + 'ing',
      w.replace(/y$/i, 'ies'), w.replace(/e$/i, 'ing'),
      w.replace(/([^aeiou])\1$/i, '$1' + 'ing'), w + 'ly'
    ];
    for (const f of forms) {
      const fl = f.toLowerCase();
      let j = lc.indexOf(fl);
      if (j >= 0 && isWordAt(lc, j, fl.length)) return sentence.substr(j, f.length);
    }
    // stem prefix fallback (min 4 chars) for irregular / unknown inflections
    const stem = wl.slice(0, Math.max(4, wl.length - 2));
    if (stem.length >= 4) {
      const m = sentence.match(new RegExp('\\b(' + escapeRe(stem) + ')\\w*', 'i'));
      if (m) return m[0];
    }
    return null;
  }

  /**
   * Build the Text field for a cloze card. If `target` cannot be located in
   * the sentence, fall back to appending the clozed headword below the
   * sentence ("read the sentence, recall the word").
   */
  function buildCloze(sentence, target, fallbackWord) {
    sentence = String(sentence || '').trim();
    if (!sentence) return null;
    if (target) {
      const i = sentence.indexOf(target);
      if (i >= 0) {
        return (
          escapeHtml(sentence.slice(0, i)) +
          '{{c1::' + escapeHtml(target) + '}}' +
          escapeHtml(sentence.slice(i + target.length))
        );
      }
    }
    if (fallbackWord) {
      return escapeHtml(sentence) + '<br><br>{{c1::' + escapeHtml(fallbackWord) + '}}';
    }
    return escapeHtml(sentence);
  }

  const HELPERS = { cleanText, findWordIn, buildCloze };

  /** Text with the (inflection-tolerant) occurrence of `word` bolded. */
  function boldWordIn(text, word) {
    text = String(text || '');
    const target = findWordIn(text, word);
    if (!target) return escapeHtml(text);
    const i = text.indexOf(target);
    return (
      escapeHtml(text.slice(0, i)) +
      '<b>' + escapeHtml(target) + '</b>' +
      escapeHtml(text.slice(i + target.length))
    );
  }

  function truncate(s, n) {
    s = String(s || '');
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }

  /* ================================================================== */
  /* UI scaffolding                                                      */
  /* ================================================================== */

  const uiRoot = document.createElement('div');
  uiRoot.className = 'lqa-ui-root';
  uiRoot.innerHTML = `
    <button class="lqa-launcher" type="button" title="Language Queries → Anki" aria-label="Language Queries → Anki">
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
        <path fill="currentColor" d="M4 4h12a2 2 0 0 1 2 2v7h-2V6H4v9h3v3l3.4-3H14v2h-4.9L5 20.2V17H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/>
        <circle cx="17.5" cy="17.5" r="4.7" fill="#0d5cb0"/>
        <path fill="#fff" d="M16.7 15.2h1.6v1.7h1.7v1.6h-1.7v1.7h-1.6v-1.7H15v-1.6h1.7z"/>
      </svg>
      <span class="lqa-count" hidden>0</span>
    </button>
    <div class="lqa-tray" hidden>
      <div class="lqa-tray-head">
        <span class="lqa-tray-title">Language Queries → Anki</span>
        <button class="lqa-tray-close" type="button" title="Hide panel">×</button>
      </div>
      <div class="lqa-meta"></div>
      <ul class="lqa-items"></ul>
      <div class="lqa-empty">Nothing staged yet.<br><small>Click the ✚ buttons next to results, or select text on the page.</small></div>
      <div class="lqa-status" hidden></div>
      <div class="lqa-tray-foot">
        <button class="lqa-add" type="button">Add to Anki</button>
        <button class="lqa-clear" type="button">Clear</button>
      </div>
    </div>
    <div class="lqa-toolbar" hidden></div>
    <div class="lqa-toast-wrap"></div>
  `;

  const els = {};
  function mountUI() {
    if (uiRoot.isConnected) return;
    document.documentElement.appendChild(uiRoot);
    els.launcher = uiRoot.querySelector('.lqa-launcher');
    els.count = uiRoot.querySelector('.lqa-count');
    els.tray = uiRoot.querySelector('.lqa-tray');
    els.meta = uiRoot.querySelector('.lqa-meta');
    els.items = uiRoot.querySelector('.lqa-items');
    els.empty = uiRoot.querySelector('.lqa-empty');
    els.status = uiRoot.querySelector('.lqa-status');
    els.add = uiRoot.querySelector('.lqa-add');
    els.clear = uiRoot.querySelector('.lqa-clear');
    els.close = uiRoot.querySelector('.lqa-tray-close');
    els.toolbar = uiRoot.querySelector('.lqa-toolbar');
    els.toastWrap = uiRoot.querySelector('.lqa-toast-wrap');

    els.launcher.addEventListener('click', () => toggleTray());
    els.close.addEventListener('click', () => (els.tray.hidden = true));
    els.clear.addEventListener('click', () => clearStaged());
    els.add.addEventListener('click', () => addStagedToAnki());
  }

  function toggleTray(force) {
    els.tray.hidden = force === undefined ? !els.tray.hidden : !force;
    if (!els.tray.hidden) renderTray();
  }

  function showToast(message, kind = 'info', ms) {
    const t = document.createElement('div');
    t.className = 'lqa-toast lqa-toast-' + kind;
    t.innerHTML = message;
    els.toastWrap.appendChild(t);
    setTimeout(() => {
      t.classList.add('lqa-toast-out');
      setTimeout(() => t.remove(), 350);
    }, ms || (kind === 'error' ? 6000 : 2600));
  }

  function setStatus(html) {
    if (!html) {
      els.status.hidden = true;
      els.status.innerHTML = '';
    } else {
      els.status.hidden = false;
      els.status.innerHTML = html;
    }
  }

  /* ================================================================== */
  /* Site mode: scan + decorate                                          */
  /* ================================================================== */

  function rescan() {
    if (!siteActive || !adapter) return;
    let info;
    try {
      info = adapter.scan(document, HELPERS);
    } catch (err) {
      console.warn('[lqa] scan failed', err);
      return;
    }
    lastScanMeta = { word: info.word || '', langs: info.langs || null };
    (info.results || []).forEach((r) => {
      if (!r.langs) r.langs = info.langs || null;
      decorate(r);
    });
    renderTray();
  }

  const BADGE_ICON =
    '<svg viewBox="0 0 24 24" width="10" height="10" aria-hidden="true"><path fill="currentColor" d="M10.2 3h3.6v7.2H21v3.6h-7.2V21h-3.6v-7.2H3v-3.6h7.2z"/></svg>';

  function decorate(item) {
    const anchor = item.anchor;
    if (!anchor || !anchor.isConnected) return;
    if (anchor.closest('.lqa-ui-root')) return;

    let host = anchor;
    if (host.tagName === 'TR' || host.tagName === 'TABLE') {
      host = host.querySelector('a, .dictLink') || host;
    }

    // already decorated? (rescans run repeatedly)
    const already =
      host.tagName === 'A' || host.tagName === 'BUTTON'
        ? host.nextElementSibling && host.nextElementSibling.classList.contains('lqa-badge')
        : !!host.querySelector(':scope > .lqa-badge');
    if (already) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lqa-badge';
    const kindLabel = (window.LQA_KIND_LABELS || {})[item.kind] || item.kind;
    btn.title = 'Add to Anki (' + kindLabel + '): ' + truncate(item.text, 80).replace(/\{\{c1::(.*?)\}\}/g, '[$1]');
    btn.setAttribute('aria-label', btn.title);
    btn.innerHTML = BADGE_ICON;
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      onBadgeClick(btn, item);
    });

    if (host.tagName === 'A' || host.tagName === 'BUTTON') host.insertAdjacentElement('afterend', btn);
    else host.appendChild(btn);
  }

  function onBadgeClick(btn, item) {
    // attach the badge element to the item so tray removal can un-stage it
    if (SETTINGS.immediateAdd) {
      sendNotes(buildNotesForItems([item]), 'Added to Anki ✓');
      return;
    }
    if (staged.has(btn)) {
      staged.delete(btn);
      btn.classList.remove('lqa-on');
    } else {
      staged.set(btn, item);
      btn.classList.add('lqa-on');
      toggleTray(true);
    }
    renderTray();
  }

  function startSiteMode() {
    siteActive = true;
    rescan();

    if (!startSiteMode._obs) {
      const observer = new MutationObserver(debounce(() => {
        if (siteActive) rescan();
      }, 700));
      observer.observe(document.body, { childList: true, subtree: true });
      startSiteMode._obs = true;
    }
    if (!startSiteMode._urlWatch) {
      let href = location.href;
      setInterval(() => {
        if (location.href !== href) {
          href = location.href;
          clearStaged();
          if (siteActive) rescan();
        }
      }, 1200);
      startSiteMode._urlWatch = true;
    }
  }

  function stopSiteMode() {
    siteActive = false;
    document.querySelectorAll('.lqa-badge').forEach((b) => b.remove());
    clearStaged();
  }

  function debounce(fn, ms) {
    let t;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  }

  /* ================================================================== */
  /* Tray rendering                                                      */
  /* ================================================================== */

  function renderTray() {
    if (!els.items) return;
    const items = [...staged.values()];

    els.count.hidden = items.length === 0;
    els.count.textContent = String(items.length);
    els.empty.style.display = items.length ? 'none' : '';
    els.add.disabled = busy || items.length === 0;
    els.add.textContent = items.length
      ? `Add ${items.length === 1 ? '1 card' : items.length + ' cards'} to Anki`
      : 'Add to Anki';

    const siteLabel = adapter ? adapter.label : '';
    const word = lastScanMeta.word;
    const langs = lastScanMeta.langs;
    els.meta.innerHTML =
      (word ? 'word: <b>' + escapeHtml(word) + '</b>' : '') +
      (langs ? ' <small class="lqa-dim">' + escapeHtml(langs.label) + '</small>' : '') +
      (siteLabel ? ' <small class="lqa-dim">· ' + escapeHtml(siteLabel) + '</small>' : '') ||
      '<span class="lqa-dim">generic mode</span>';

    els.items.innerHTML = '';
    items.forEach((item) => {
      const li = document.createElement('li');
      li.className = 'lqa-item';
      const kindLabel = (window.LQA_KIND_LABELS || {})[item.kind] || item.kind;
      const textSpan = document.createElement('span');
      textSpan.className = 'lqa-item-text';
      textSpan.title = 'Double-click to edit';
      textSpan.innerHTML = escapeHtml(truncate(item.text, 140)).replace(/\{\{c1::(.*?)\}\}/g, '<b class="lqa-cloze">[$1]</b>');
      textSpan.addEventListener('dblclick', () => {
        textSpan.contentEditable = 'true';
        textSpan.focus();
        document.execCommand && document.getSelection().selectAllChildren(textSpan);
      });
      textSpan.addEventListener('blur', () => {
        textSpan.contentEditable = 'false';
        const edited = textSpan.textContent.replace(/\[(.+?)\]/g, '{{c1::$1}}').trim();
        if (edited) item.text = edited;
        renderTray();
      });
      textSpan.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); textSpan.blur(); } });

      const kind = document.createElement('span');
      kind.className = 'lqa-item-kind lqa-kind-' + item.kind;
      kind.textContent = kindLabel;

      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'lqa-item-rm';
      rm.title = 'Remove';
      rm.textContent = '×';
      rm.addEventListener('click', () => {
        for (const [key, it] of staged) {
          if (it === item) {
            staged.delete(key);
            if (key instanceof Element) key.classList.remove('lqa-on');
          }
        }
        renderTray();
      });

      li.appendChild(rm);
      li.appendChild(kind);
      li.appendChild(textSpan);
      if (item.tags && item.tags.length) {
        const tags = document.createElement('small');
        tags.className = 'lqa-dim';
        tags.textContent = ' (' + item.tags.filter(Boolean).join(', ') + ')';
        li.appendChild(tags);
      }
      els.items.appendChild(li);
    });
  }

  function clearStaged() {
    for (const key of staged.keys()) {
      if (key instanceof Element) key.classList.remove('lqa-on');
    }
    staged = new Map();
    setStatus('');
    renderTray();
  }

  /* ================================================================== */
  /* Note building                                                       */
  /* ================================================================== */

  function settingsTags() {
    return String(SETTINGS.tags || '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
  }

  /**
   * Tags for a note: user tags + type:<kind> + lang:<code> per language +
   * optional site tag. One tag per card type, one tag per language.
   */
  function noteTags(typeTag, item) {
    const tags = [...settingsTags()];
    if (SETTINGS.typeTags && typeTag) tags.push('type:' + typeTag);
    const langs = (item && item.langs) || lastScanMeta.langs;
    if (SETTINGS.langTags && langs && Array.isArray(langs.codes)) {
      langs.codes.forEach((c) => tags.push('lang:' + c));
    }
    if (SETTINGS.siteTags && adapter) tags.push(adapter.id);
    return [...new Set(tags)];
  }

  function frontHtml(word, pos, ipa) {
    let html = '<div class="lqa-word">' + escapeHtml(word) + '</div>';
    const bits = [];
    if (pos) bits.push('<i>' + escapeHtml(pos) + '</i>');
    if (SETTINGS.includePronunciation && ipa) bits.push('<span class="lqa-ipa">/' + escapeHtml(ipa) + '/</span>');
    if (bits.length) html += '<div class="lqa-sub">' + bits.join(' ') + '</div>';
    return html;
  }

  function listHtml(items) {
    return (
      '<ul class="lqa-list">' +
      items
        .map((it) => {
          const tags = (it.tags || []).filter(Boolean);
          return (
            '<li>' + escapeHtml(it.text) +
            (tags.length ? ' <small class="lqa-dim">(' + escapeHtml(tags.join(', ')) + ')</small>' : '') +
            '</li>'
          );
        })
        .join('') +
      '</ul>'
    );
  }

  function categoryOf(kind) {
    return (window.LQA_KIND_TO_CATEGORY || {})[kind] || 'meaning';
  }

  function deckFor() {
    return (SETTINGS.deck || '').trim() || 'Default';
  }

  function modelFor(category) {
    return (SETTINGS.noteTypes || {})[category] || 'Basic';
  }

  /** Build one or more note descriptors from a list of staged items. */
  function buildNotesForItems(items) {
    const notes = [];
    const groupKinds = ['meaning', 'synonym', 'antonym', 'translation'];
    const groups = new Map(); // kind -> { item, list: [] }
    const deck = deckFor();

    for (const item of items) {
      if (item.kind === 'example' || item.kind === 'cloze') {
        const category = 'cloze';
        const extraBits = [];
        if (item.word) extraBits.push('<b>' + escapeHtml(item.word) + '</b>');
        if (item.pos) extraBits.push('<i>' + escapeHtml(item.pos) + '</i>');
        if (item.extra) extraBits.push(escapeHtml(truncate(item.extra, 300)));
        notes.push({
          kind: 'cloze',
          deck,
          model: modelFor(category),
          text: item.text,
          extra: extraBits.join('<br>'),
          tags: noteTags(category, item),
          label: (item.word ? item.word + ': ' : '') + truncate(item.text, 50)
        });
      } else if (item.kind === 'word') {
        notes.push({
          kind: 'word',
          deck,
          model: modelFor('meaning'),
          front: frontHtml(item.text, item.pos || '', item.ipa || ''),
          back: '',
          tags: noteTags('word', item),
          label: truncate(item.text, 50)
        });
      } else if (item.kind === 'phrase') {
        // every phrase is its own card: phrase ↔ translated phrase
        // (the reversed note type trains both directions)
        const word = item.word || lastScanMeta.word || '';
        let back = escapeHtml(item.extra || '');
        if (item.langs && item.langs.label) {
          back += '<div class="lqa-src">' + escapeHtml(item.langs.label) + '</div>';
        }
        notes.push({
          kind: 'phrase',
          deck,
          model: modelFor('phrase'),
          front: '<div class="lqa-word">' + boldWordIn(item.text, word) + '</div>',
          back,
          tags: noteTags('phrase', item),
          label: truncate(item.text, 50)
        });
      } else if (groupKinds.includes(item.kind)) {
        if (!groups.has(item.kind)) groups.set(item.kind, { item, list: [] });
        groups.get(item.kind).list.push(item);
      }
    }

    for (const [kind, group] of groups) {
      const category = categoryOf(kind);
      const base = group.item;
      const word = base.word || lastScanMeta.word || '';
      let back = listHtml(group.list);
      if (kind === 'translation' && base.langs) {
        back += '<div class="lqa-src">' + escapeHtml(base.langs.label) + '</div>';
      }
      notes.push({
        kind: category,
        deck,
        model: modelFor(category),
        front: frontHtml(word, base.pos, base.ipa),
        back,
        tags: noteTags(category, base),
        label: word + ' → ' + group.list.map((i) => truncate(i.text, 20)).join(', ')
      });
    }
    return notes;
  }

  /* ================================================================== */
  /* Anki communication                                                  */
  /* ================================================================== */

  function sendNotes(notes, successMsg) {
    if (!notes.length) return;
    busy = true;
    renderTray();
    setStatus('Sending to Anki…');
    chrome.runtime.sendMessage({ type: 'lqa:addNotes', notes }, (res) => {
      busy = false;
      renderTray();
      if (chrome.runtime.lastError || !res || !res.ok) {
        const err = (res && res.error) || chrome.runtime.lastError?.message || 'Unknown error';
        setStatus('');
        showToast('<b>Anki error:</b> ' + escapeHtml(truncate(err, 220)) +
          (res && res.hint ? '<br><small>' + escapeHtml(res.hint) + '</small>' : ''), 'error');
        return;
      }
      const results = res.results || [];
      const ok = results.filter((r) => r.ok).length;
      const dups = results.filter((r) => !r.ok && r.duplicate).length;
      const errs = results.filter((r) => !r.ok && !r.duplicate);
      if (ok) showToast((successMsg || 'Added to Anki ✓') + ' (' + ok + ')');
      if (dups) showToast('Skipped ' + dups + ' duplicate card' + (dups > 1 ? 's' : ''), 'info');
      if (errs.length) {
        const first = errs[0];
        showToast('<b>Failed:</b> ' + escapeHtml(truncate(first.error, 200)) +
          (first.hint ? '<br><small>' + escapeHtml(first.hint) + '</small>' : ''), 'error');
      }
      setStatus('');
      if (!errs.length || ok) clearStaged();
    });
  }

  function addStagedToAnki() {
    const notes = buildNotesForItems([...staged.values()]);
    if (!notes.length) return;
    sendNotes(notes, 'Added to Anki ✓');
  }

  /* ================================================================== */
  /* Selection toolbar                                                   */
  /* ================================================================== */

  function stageSelection(kind) {
    const selInfo = currentSelection();
    if (!selInfo) return;
    const text = selInfo.text;
    const item = { kind, tags: [] };

    if (kind === 'cloze') {
      const sentence = sentenceAround(text);
      item.text = buildCloze(sentence || text, text, text);
      if (!item.text) return;
      item.word = text;
      item.extra = '';
    } else if (kind === 'word') {
      item.text = text;
      item.pos = '';
      item.ipa = '';
    } else {
      // meaning / synonym / translation from a manual selection
      item.text = text;
      item.word = lastScanMeta.word || text;
    }
    item.text = item.text || text;

    if (SETTINGS.immediateAdd) {
      sendNotes(buildNotesForItems([item]), 'Added to Anki ✓');
    } else {
      stageLooseItem(item);
      toggleTray(true);
      showToast('Staged ' + (window.LQA_KIND_LABELS || {})[kind] + ': ' + escapeHtml(truncate(text, 40)));
    }
    hideToolbar();
    try { document.getSelection().removeAllRanges(); } catch {}
  }

  /** Stage an item that has no badge element attached (selection-based). */
  let looseSeq = 0;
  function stageLooseItem(item) {
    staged.set({ __loose: ++looseSeq }, item);
    renderTray();
  }

  function currentSelection() {
    const sel = document.getSelection();
    if (sel && sel.rangeCount && !sel.isCollapsed) {
      const text = sel.toString().replace(/\s+/g, ' ').trim();
      if (text.length >= 2 && text.length <= 500) {
        let rect = null;
        try {
          rect = sel.getRangeAt(0).getBoundingClientRect();
        } catch {
          rect = null;
        }
        if (!rect || (rect.top === 0 && rect.left === 0 && rect.width === 0)) {
          const node = sel.anchorNode;
          const el = node && (node.nodeType === 1 ? node : node.parentElement);
          try {
            rect = el ? el.getBoundingClientRect() : rect;
          } catch {
            /* keep whatever we have */
          }
        }
        return { text, rect };
      }
    }
    return lastSelection;
  }

  function sentenceAround(text) {
    const sel = document.getSelection();
    if (!sel || !sel.rangeCount) return null;
    let node = sel.getRangeAt(0).startContainer;
    let block = node.nodeType === 3 ? node.parentElement : node;
    while (
      block &&
      block !== document.body &&
      !/^(P|DIV|LI|BLOCKQUOTE|TD|TH|H[1-6]|DD|DT|FIGCAPTION)$/.test(block.tagName)
    ) {
      block = block.parentElement;
    }
    if (!block) return null;
    const full = cleanText(block);
    const probe = text.toLowerCase();
    const idx = full.toLowerCase().indexOf(probe);
    if (idx < 0) return null;

    const sentenceEnds = ['.', '!', '?', '…', '。', '！', '？'];
    let start = 0;
    for (const ch of sentenceEnds) {
      const p = full.lastIndexOf(ch, idx - 1);
      if (p + 1 > start) start = p + 1;
    }
    let end = full.length;
    for (const ch of sentenceEnds) {
      const p = full.indexOf(ch, idx + probe.length);
      if (p >= 0 && p + 1 < end) end = p + 1;
    }
    return full.slice(start, end).trim() || null;
  }

  function hideToolbar() {
    els.toolbar.hidden = true;
  }

  function showToolbar(kindList) {
    els.toolbar.innerHTML = '';
    kindList.forEach((kind) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'lqa-tb-btn';
      const labels = { cloze: '✂ Cloze', word: '＋ Word', meaning: '📖 Meaning', synonym: '⇄ Synonym', translation: '🌍 Translation' };
      b.textContent = labels[kind] || kind;
      b.addEventListener('mousedown', (e) => e.preventDefault()); // keep selection
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        stageSelection(kind);
      });
      els.toolbar.appendChild(b);
    });
    els.toolbar.hidden = false;
  }

  function positionToolbar() {
    const selInfo = currentSelection();
    if (!selInfo || !selInfo.rect) return false;
    const r = selInfo.rect;
    const x = Math.min(Math.max(8, r.left + r.width / 2 - 80), window.innerWidth - 180);
    const y = r.bottom + 8;
    els.toolbar.style.left = Math.max(8, x) + 'px';
    els.toolbar.style.top = Math.max(8, y) + 'px';
    return true;
  }

  function maybeShowSelectionToolbar() {
    if (uiRoot.contains(document.activeElement)) return;
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const selInfo = currentSelection();
    if (!selInfo) { hideToolbar(); return; }
    if (uiRoot.contains(sel.anchorNode)) return;
    lastSelection = selInfo;
    const kinds = adapter ? ['meaning', 'synonym', 'translation', 'cloze'] : ['cloze', 'word'];
    showToolbar(kinds);
    if (!positionToolbar()) hideToolbar();
  }

  document.addEventListener('mouseup', debounce(maybeShowSelectionToolbar, 180));
  document.addEventListener('keyup', (e) => {
    if (e.shiftKey || e.key === 'Shift') maybeShowSelectionToolbar();
  });
  document.addEventListener('mousedown', (e) => {
    if (!els.toolbar.contains(e.target)) hideToolbar();
  }, true);

  /* ================================================================== */
  /* Messages from the service worker                                    */
  /* ================================================================== */

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;
    if (msg.type === 'lqa:selectionMenu') {
      const selInfo = currentSelection();
      if (!selInfo) {
        showToast('Select some text first, then use the context menu.', 'error');
        sendResponse({ ok: false });
        return;
      }
      lastSelection = selInfo;
      mountUI();
      const kinds = adapter ? ['meaning', 'synonym', 'translation', 'cloze'] : ['cloze', 'word'];
      showToolbar(kinds);
      if (!positionToolbar()) {
        // selection rect may be stale; show the toolbar near the launcher
        const r = els.launcher.getBoundingClientRect();
        els.toolbar.style.left = Math.max(8, r.left - 160) + 'px';
        els.toolbar.style.top = Math.max(8, r.top - 48) + 'px';
      }
      sendResponse({ ok: true });
    }
    return false;
  });

  /* ================================================================== */
  /* Boot                                                                */
  /* ================================================================== */

  function applySettings() {
    if (adapter) {
      const enabled = SETTINGS.enabledSites[adapter.id] !== false;
      if (enabled && !siteActive) startSiteMode();
      if (!enabled && siteActive) stopSiteMode();
    }
    renderTray();
  }

  (async function boot() {
    try {
      const stored = await chrome.storage.sync.get(null);
      Object.assign(SETTINGS, window.lqaMergeSettings(stored));
    } catch { /* defaults */ }

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync') return;
      chrome.storage.sync.get(null).then((all) => {
        Object.assign(SETTINGS, window.lqaMergeSettings(all));
        applySettings();
      });
    });

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => {
        mountUI();
        renderTray();
      });
    } else {
      mountUI();
    }
    applySettings();
  })();
})();
