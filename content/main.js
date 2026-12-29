/*
 * Content script core.
 *
 * Responsibilities:
 *  - find a matching site adapter (Linguee / Thesaurus / Cambridge) and
 *    decorate every extracted result with a small "+ Anki" button
 *  - manage the staging tray (bottom-right) where picked results accumulate
 *    and can be sent to Anki in one go
 *  - floating selection toolbar (cloze / word card) on all other pages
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
  let added = new Set(); // keys of results that already have a card in Anki
  const badgeItems = new Map(); // badge element -> item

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

  /** Only cloze items hold HTML (see buildCloze); the others are plain text. */
  const isHtmlItem = (item) => item.kind === 'example' || item.kind === 'cloze';

  /** Text of an item as people read it, e.g. with " instead of &quot;. */
  function shownText(item) {
    if (!isHtmlItem(item)) return String(item.text || '');
    return String(item.text || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&');
  }

  /** The reverse of shownText, for text edited in the tray. */
  function setShownText(item, text) {
    item.text = isHtmlItem(item) ? escapeHtml(text).replace(/\n/g, '<br>') : text;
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

  /** Index of `word` in `sentence` as a whole word ("art", not in "party"). */
  function indexOfWord(sentence, word) {
    let i = sentence.indexOf(word);
    while (i >= 0 && !isWordAt(sentence, i, word.length)) i = sentence.indexOf(word, i + 1);
    return i;
  }

  /** Find an occurrence of `word` (tolerating simple inflections) in `sentence`. */
  function findWordIn(sentence, word) {
    if (!sentence || !word) return null;
    const w = String(word).trim();
    if (w.length < 2) return null;
    const lc = sentence.toLowerCase();
    const wl = w.toLowerCase();
    const i = indexOfWord(lc, wl);
    if (i >= 0) return sentence.substr(i, w.length);

    const forms = [
      w + 's', w + 'es', w + 'ed', w + 'd', w + 'ing',
      w + w.slice(-1) + 'ing', w + w.slice(-1) + 'ed', // running, stopped
      w.replace(/y$/i, 'ies'), w.replace(/e$/i, 'ing'),
      w.replace(/([^aeiou])\1$/i, '$1' + 'ing'), w + 'ly'
    ];
    for (const f of forms) {
      const fl = f.toLowerCase();
      const j = indexOfWord(lc, fl);
      if (j >= 0) return sentence.substr(j, f.length);
    }
    // stem prefix fallback (min 4 chars) for irregular / unknown inflections
    const stem = wl.slice(0, Math.max(4, wl.length - 2));
    if (stem.length >= 4) {
      const m = sentence.match(new RegExp('\\b(' + escapeRe(stem) + ')\\w*', 'i'));
      if (m) return m[0];
    }
    return null;
  }

  /** Sentence with the given { start, end } spans hidden, all at once. */
  function clozeSpans(sentence, spans) {
    let html = '';
    let last = 0;
    for (const { start, end } of spans) {
      html += escapeHtml(sentence.slice(last, start)) + '{{c1::' + escapeHtml(sentence.slice(start, end)) + '}}';
      last = end;
    }
    return html + escapeHtml(sentence.slice(last));
  }

  /**
   * Build the Text field for a cloze card. If `target` cannot be located in
   * the sentence, fall back to appending the clozed headword below the
   * sentence ("read the sentence, recall the word"). `at` is the position of
   * the target, when known; otherwise its first occurrence is used.
   */
  function buildCloze(sentence, target, fallbackWord, at = -1) {
    sentence = String(sentence || '').trim();
    if (!sentence) return null;
    if (target) {
      const whole = indexOfWord(sentence, target);
      const i = at >= 0 ? at : whole >= 0 ? whole : sentence.indexOf(target);
      if (i >= 0) return clozeSpans(sentence, [{ start: i, end: i + target.length }]);
    }
    if (fallbackWord) {
      return escapeHtml(sentence) + '<br><br>{{c1::' + escapeHtml(fallbackWord) + '}}';
    }
    return escapeHtml(sentence);
  }

  const HELPERS = { cleanText, findWordIn, buildCloze, clozeSpans };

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
    if (badgesChanged) refreshAdded();
    renderTray();
  }

  const BADGE_ICON =
    '<svg viewBox="0 0 24 24" width="10" height="10" aria-hidden="true"><path fill="currentColor" d="M10.2 3h3.6v7.2H21v3.6h-7.2V21h-3.6v-7.2H3v-3.6h7.2z"/></svg>';

  const ADDED_ICON =
    '<svg viewBox="0 0 24 24" width="10" height="10" aria-hidden="true"><path fill="currentColor" d="M9.2 19.6 2.4 12.8l2.7-2.7 4.1 4.1L18.9 4.5l2.7 2.7z"/></svg>';

  let badgesChanged = false;
  let refreshSeq = 0;

  /** Reflect in a badge whether its result already has a card. */
  function paintBadge(btn, item) {
    const isAdded = added.has(item.key);
    if (btn.firstChild && btn.classList.contains('lqa-added') === isAdded) return;
    const kindLabel = (window.LQA_KIND_LABELS || {})[item.kind] || item.kind;
    const label = truncate(shownText(item), 80).replace(/\{\{c1::(.*?)\}\}/g, '[$1]');
    btn.classList.toggle('lqa-added', isAdded);
    btn.title = isAdded
      ? 'Already in Anki (' + kindLabel + '): ' + label + ' — Shift+click to add it again'
      : 'Add to Anki (' + kindLabel + '): ' + label;
    btn.setAttribute('aria-label', btn.title);
    btn.innerHTML = isAdded ? ADDED_ICON : BADGE_ICON;
  }

  function paintBadges() {
    for (const [btn, item] of badgeItems) {
      if (btn.isConnected) paintBadge(btn, item);
      else badgeItems.delete(btn);
    }
  }

  /** Mark keys right after a successful add, without waiting for a refresh. */
  function markAdded(keys) {
    refreshSeq++; // a lookup already under way may predate these cards
    keys.forEach((k) => added.add(k));
    paintBadges();
  }

  /** Ask Anki (through the service worker) which results have a card. */
  function refreshAdded() {
    badgesChanged = false;
    const keys = [...new Set([...badgeItems.values()].map((it) => it.key))];
    if (!keys.length) return;
    const seq = ++refreshSeq;
    try {
      chrome.runtime.sendMessage({ type: 'lqa:findAdded', keys }, (res) => {
        if (chrome.runtime.lastError || !res || !res.ok || seq !== refreshSeq) return;
        added = new Set(res.added || []);
        paintBadges();
      });
    } catch { /* extension was reloaded; this page needs a refresh */ }
  }

  function toastAlreadyAdded(text) {
    showToast('Already in Anki: ' + escapeHtml(truncate(text, 60).replace(/\{\{c1::(.*?)\}\}/g, '[$1]')) +
      '<br><small>Shift+click to add it again</small>');
  }

  function decorate(item) {
    const anchor = item.anchor;
    if (!anchor || !anchor.isConnected) return;
    if (anchor.closest('.lqa-ui-root')) return;

    let host = anchor;
    if (host.tagName === 'TR' || host.tagName === 'TABLE') {
      host = host.querySelector('a, .dictLink') || host;
    }

    const after = !item.inside && (host.tagName === 'A' || host.tagName === 'BUTTON');

    // already decorated? (rescans run repeatedly)
    const already =
      after
        ? host.nextElementSibling && host.nextElementSibling.classList.contains('lqa-badge')
        : !!host.querySelector(':scope > .lqa-badge');
    if (already) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lqa-badge';
    // fixed now: the text may be edited in the tray before it is sent
    item.key = window.lqaItemKey(item);
    paintBadge(btn, item);
    badgeItems.set(btn, item);
    badgesChanged = true;
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      onBadgeClick(btn, item, ev.shiftKey);
    });

    if (after) host.insertAdjacentElement('afterend', btn);
    else host.appendChild(btn);
  }

  function onBadgeClick(btn, item, force) {
    if (added.has(item.key) && !staged.has(btn) && !force) {
      toastAlreadyAdded(shownText(item));
      return;
    }
    // keyed by badge element so tray removal can un-stage it
    if (staged.has(btn)) {
      staged.delete(btn);
      btn.classList.remove('lqa-on');
    } else {
      delete item.error; // from an earlier attempt
      // same as the rest of its card, if some of it is already staged
      const card = cardId(item);
      const mate = card && [...staged.values()].find((it) => cardId(it) === card);
      item.direction = mate ? mate.direction : undefined;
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
    if (!startSiteMode._focusWatch) {
      // cards may have been added from another tab, window or browser profile
      const onReturn = debounce(() => {
        if (siteActive && !document.hidden) refreshAdded();
      }, 150);
      window.addEventListener('focus', onReturn);
      document.addEventListener('visibilitychange', onReturn);
      startSiteMode._focusWatch = true;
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
    badgeItems.clear();
    clearStaged();
  }

  function debounce(fn, ms) {
    let t;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  }

  // Closing, reloading or leaving the page would lose the staged cards.
  // The browser shows its own confirmation dialog (its text is fixed).
  window.addEventListener('beforeunload', (ev) => {
    if (!staged.size) return;
    ev.preventDefault();
    ev.returnValue = true; // Chrome before 119
  });

  /* ================================================================== */
  /* Tray rendering                                                      */
  /* ================================================================== */

  /** Buttons to choose which side of a card the word goes on. */
  function directionPicker(item) {
    const word = truncate(item.kind === 'phrase' ? item.text : item.word || lastScanMeta.word || 'word', 30);
    const other = item.kind === 'phrase' ? 'translation' : item.kind;
    const options = {
      forward: ['→', word + ' → ' + other],
      reverse: ['←', other + ' → ' + word],
      both: ['⇄', word + ' ⇄ ' + other + ' (both)']
    };
    const current = directionOf(item);
    const box = document.createElement('div');
    box.className = 'lqa-item-dir lqa-dim';
    for (const [direction, [icon, title]] of Object.entries(options)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'lqa-dir lqa-dir-' + direction;
      b.textContent = icon;
      b.title = title;
      b.setAttribute('aria-label', title);
      b.setAttribute('aria-pressed', String(direction === current));
      b.addEventListener('click', () => {
        // results that end up on the same card share its direction
        const card = cardId(item);
        for (const it of staged.values()) {
          if (it === item || (card && cardId(it) === card)) it.direction = direction;
        }
        renderTray();
      });
      box.appendChild(b);
    }
    box.appendChild(document.createTextNode(' ' + options[current][1]));
    return box;
  }

  let editing = null; // tray element being edited

  // Keys typed in the tray must not reach the page: Linguee, for one, moves
  // the focus to its search box on "[" and "]". Capturing on window comes
  // before any listener of the page on the document or below.
  for (const type of ['keydown', 'keypress', 'keyup']) {
    window.addEventListener(type, (ev) => {
      if (!editing || !editing.contains(ev.target)) return;
      ev.stopImmediatePropagation();
      if (type === 'keydown' && ev.key === 'Enter') {
        ev.preventDefault();
        editing.blur();
      }
    }, true);
  }

  /** Double-click to edit; leaving the element or Enter saves. */
  function makeEditable(el, save) {
    el.title = 'Double-click to edit';
    el.addEventListener('dblclick', () => {
      el.contentEditable = 'true';
      editing = el;
      el.focus();
      document.execCommand && document.getSelection().selectAllChildren(el);
    });
    el.addEventListener('blur', () => {
      el.contentEditable = 'false';
      editing = null;
      save(el.textContent);
      renderTray();
    });
  }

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
      li.className = 'lqa-item' + (item.error ? ' lqa-item-failed' : '');
      const kindLabel = (window.LQA_KIND_LABELS || {})[item.kind] || item.kind;
      const textSpan = document.createElement('span');
      textSpan.className = 'lqa-item-text';
      textSpan.innerHTML = escapeHtml(shownText(item)).replace(/\{\{c1::(.*?)\}\}/g, '<b class="lqa-cloze">[$1]</b>');
      makeEditable(textSpan, (value) => {
        // [word] marks the cloze, but [...] is an ellipsis
        const edited = value.replace(/\[(?!(?:\.{3}|…)\])(.+?)\]/g, '{{c1::$1}}').trim();
        if (edited) setShownText(item, edited);
      });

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
      if (hasDirection(item)) li.appendChild(directionPicker(item));
      if (item.intro !== undefined) {
        const intro = document.createElement('div');
        intro.className = 'lqa-item-intro lqa-dim';
        intro.textContent = 'intro: ';
        const value = document.createElement('span');
        value.className = 'lqa-intro-text';
        value.textContent = item.intro;
        makeEditable(value, (v) => { item.intro = v.trim(); });
        intro.appendChild(value);
        li.appendChild(intro);
      }
      if (item.error) {
        const error = document.createElement('div');
        error.className = 'lqa-item-error';
        error.setAttribute('role', 'alert');
        error.textContent = 'Not added: ' + truncate(item.error, 300);
        li.appendChild(error);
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
   * Tags for a note: user tags + type:<kind> + lang:<code> per language
   * (the native language only when there is no other) +
   * optional site tag. One tag per card type, one tag per language.
   */
  function noteTags(typeTag, item) {
    const tags = [...settingsTags()];
    if (SETTINGS.typeTags && typeTag) tags.push('type:' + typeTag);
    const langs = (item && item.langs) || lastScanMeta.langs;
    if (SETTINGS.langTags && langs && Array.isArray(langs.codes)) {
      const learning = langs.codes.filter((c) => c !== SETTINGS.nativeLang);
      (learning.length ? learning : langs.codes).forEach((c) => tags.push('lang:' + c));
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

  /** Results with the same id are grouped into one card; null = own card. */
  function cardId(item) {
    // a page can offer translations of several headwords: one card each
    if (item.kind === 'translation') return item.kind + '|' + (item.word || '');
    return ['meaning', 'synonym', 'antonym'].includes(item.kind) ? item.kind : null;
  }

  /** Can the card be asked either way? (Not a phrase without translation.) */
  function hasDirection(item) {
    return categoryOf(item.kind) in SETTINGS.directions && item.kind !== 'word' && (item.kind !== 'phrase' || !!item.extra);
  }

  function directionOf(item) {
    if (!hasDirection(item)) return 'forward';
    return item.direction || SETTINGS.directions[categoryOf(item.kind)];
  }

  /** Note type and sides for a card, given what is on the word's side, on the
      other one, and a footer that always goes on the back. */
  function sidesFor(item, wordSide, otherSide, footer) {
    const direction = directionOf(item);
    const [front, back] = direction === 'reverse' ? [otherSide, wordSide] : [wordSide, otherSide];
    return { model: modelFor(direction === 'both' ? 'twoWay' : 'oneWay'), front, back: back + footer };
  }

  /**
   * Record on the note which results it covers. Normally its content is
   * enough to recognise them later; when it is not (e.g. text edited in the
   * tray), an invisible marker is appended to the back/extra field.
   */
  function withKeys(note, items) {
    const back = note.text !== undefined ? 'extra' : 'back';
    const found = window.lqaNoteKeys([note.text || note.front || '', note[back] || '']);
    note.items = items;
    note.keys = items.map((it) => it.key || window.lqaItemKey(it));
    note[back] += [...new Set(note.keys)]
      .filter((k) => !found.includes(k))
      .map((k) => '<span data-lqa-key="' + k + '"></span>')
      .join('');
    return note;
  }

  /** Build one or more note descriptors from a list of staged items. */
  function buildNotesForItems(items) {
    const notes = [];
    const groups = new Map(); // cardId -> { kind, item, list: [] }
    const deck = deckFor();

    for (const item of items) {
      if (item.kind === 'example' || item.kind === 'cloze') {
        const category = 'cloze';
        const extraBits = [];
        if (item.word) extraBits.push('<b>' + escapeHtml(item.word) + '</b>');
        if (item.pos) extraBits.push('<i>' + escapeHtml(item.pos) + '</i>');
        if (item.extra) extraBits.push(escapeHtml(truncate(item.extra, 300)));
        notes.push(withKeys({
          kind: 'cloze',
          deck,
          model: modelFor(category),
          text: item.text,
          extra: extraBits.join('<br>'),
          intro: escapeHtml(item.intro || ''),
          tags: noteTags(category, item),
          label: (item.word ? item.word + ': ' : '') + truncate(item.text, 50)
        }, [item]));
      } else if (item.kind === 'word') {
        notes.push(withKeys({
          kind: 'word',
          deck,
          model: modelFor('oneWay'),
          front: frontHtml(item.text, item.pos || '', item.ipa || ''),
          back: '',
          tags: noteTags('word', item),
          label: truncate(item.text, 50)
        }, [item]));
      } else if (item.kind === 'phrase') {
        // every phrase is its own card: phrase ↔ translated phrase
        const word = item.word || lastScanMeta.word || '';
        const footer = item.langs && item.langs.label
          ? '<div class="lqa-src">' + escapeHtml(item.langs.label) + '</div>'
          : '';
        notes.push(withKeys({
          kind: 'phrase',
          deck,
          ...sidesFor(item, '<div class="lqa-word">' + boldWordIn(item.text, word) + '</div>', escapeHtml(item.extra || ''), footer),
          tags: noteTags('phrase', item),
          label: truncate(item.text, 50)
        }, [item]));
      } else if (cardId(item)) {
        const id = cardId(item);
        if (!groups.has(id)) groups.set(id, { kind: item.kind, item, list: [] });
        groups.get(id).list.push(item);
      }
    }

    for (const group of groups.values()) {
      const kind = group.kind;
      const category = categoryOf(kind);
      const base = group.item;
      const word = base.word || lastScanMeta.word || '';
      const footer = kind === 'translation' && base.langs
        ? '<div class="lqa-src">' + escapeHtml(base.langs.label) + '</div>'
        : '';
      const sides = sidesFor(base, frontHtml(word, base.pos, base.ipa), listHtml(group.list), footer);
      notes.push(withKeys({
        kind: category,
        deck,
        ...sides,
        tags: noteTags(category, base),
        label: word + ' → ' + group.list.map((i) => truncate(i.text, 20)).join(', ')
      }, group.list));
    }
    return notes;
  }

  /* ================================================================== */
  /* Anki communication                                                  */
  /* ================================================================== */

  function sendNotes(notes) {
    if (!notes.length) return;
    busy = true;
    notes.forEach((n) => n.items.forEach((it) => delete it.error));
    renderTray();
    setStatus('Sending to Anki…');

    const finish = (res, sendError) => {
      busy = false;
      setStatus('');
      const failure = { ok: false, error: (res && res.error) || sendError || 'Unknown error', hint: res && res.hint };
      const results = notes.map((_, i) => (res && res.ok && (res.results || [])[i]) || failure);

      // Failed cards stay staged, marked with their error; the rest is done.
      // (Anything staged while sending was under way is left alone.)
      const done = new Set();
      results.forEach((r, i) => {
        const failed = !r.ok && !r.duplicate;
        notes[i].items.forEach((it) => {
          if (failed) it.error = r.error + (r.hint ? ' — ' + r.hint : '');
          else done.add(it);
        });
      });
      for (const [key, it] of staged) {
        if (!done.has(it)) continue;
        staged.delete(key);
        if (key instanceof Element) key.classList.remove('lqa-on');
      }
      renderTray();

      const ok = results.filter((r) => r.ok).length;
      const dups = results.filter((r) => !r.ok && r.duplicate).length;
      const errs = results.length - ok - dups;
      markAdded(results.flatMap((r, i) => (r.ok ? notes[i].keys : [])));
      refreshAdded();
      if (ok) showToast('Added to Anki ✓ (' + ok + ')', 'success');
      if (dups) showToast('Skipped ' + dups + ' duplicate card' + (dups > 1 ? 's' : ''), 'info');
      if (errs) {
        showToast('<b>' + errs + ' card' + (errs > 1 ? 's' : '') + ' not added.</b> See the errors in the panel.', 'error');
        toggleTray(true);
      }
    };

    try {
      // page elements in `items` cannot be sent
      const payload = notes.map(({ items, ...note }) => note);
      chrome.runtime.sendMessage({ type: 'lqa:addNotes', notes: payload }, (res) => {
        const err = chrome.runtime.lastError;
        finish(res, err && err.message);
      });
    } catch {
      finish(null, 'The extension was updated or reloaded: reload this page and try again.');
    }
  }

  function addStagedToAnki() {
    const notes = buildNotesForItems([...staged.values()]);
    const noCloze = (n) => n.kind === 'cloze' && !/\{\{c\d+::/.test(n.text);
    notes.filter(noCloze).forEach((n) => n.items.forEach((it) => {
      it.error = 'no word to hide. Double-click the sentence and put the word in [brackets].';
    }));
    renderTray();
    sendNotes(notes.filter((n) => !noCloze(n)));
  }

  /* ================================================================== */
  /* Selection toolbar (pages without an adapter, i.e. without buttons)  */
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
    } else {
      item.text = text;
      item.pos = '';
      item.ipa = '';
    }

    stageLooseItem(item);
    toggleTray(true);
    showToast('Staged ' + (window.LQA_KIND_LABELS || {})[kind] + ': ' + escapeHtml(truncate(text, 40)));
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

  function showToolbar() {
    els.toolbar.innerHTML = '';
    const labels = { cloze: '✂ Cloze', word: '＋ Word' };
    Object.keys(labels).forEach((kind) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'lqa-tb-btn';
      b.textContent = labels[kind];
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
    showToolbar();
    if (!positionToolbar()) hideToolbar();
  }

  if (!adapter) {
    document.addEventListener('mouseup', debounce(maybeShowSelectionToolbar, 180));
    document.addEventListener('keyup', (e) => {
      if (e.shiftKey || e.key === 'Shift') maybeShowSelectionToolbar();
    });
    document.addEventListener('mousedown', (e) => {
      if (!els.toolbar.contains(e.target)) hideToolbar();
    }, true);
  }

  /* ================================================================== */
  /* Messages from the service worker                                    */
  /* ================================================================== */

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;
    if (msg.type === 'lqa:selectionMenu') {
      if (adapter) { // the menu entry is hidden here, but may lag behind
        showToast('Use the ✚ buttons on this page.');
        sendResponse({ ok: false });
        return;
      }
      const selInfo = currentSelection();
      if (!selInfo) {
        showToast('Select some text first, then use the context menu.', 'error');
        sendResponse({ ok: false });
        return;
      }
      lastSelection = selInfo;
      mountUI();
      showToolbar();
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
