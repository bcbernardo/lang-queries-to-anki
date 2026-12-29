/*
 * Shared constants and default settings.
 * Loaded as a plain script (no modules) so it can be used from content
 * scripts, the options page, the popup and the service worker alike
 * (the service worker imports it via importScripts).
 */
(function (global) {
  'use strict';

  const LQA_SITES = [
    { id: 'linguee', label: 'Linguee' },
    { id: 'thesaurus', label: 'Thesaurus.com' },
    { id: 'cambridge', label: 'Cambridge Dictionary' }
  ];

  const LQA_DEFAULT_SETTINGS = {
    ankiConnectUrl: 'http://127.0.0.1:8765',
    enabledSites: { linguee: true, thesaurus: true, cambridge: true },
    // all cards go to a single deck; card type & language are tags
    deck: 'Language Learning',
    noteTypes: {
      oneWay: 'Basic', // everything but examples, by direction
      twoWay: 'Basic (and reversed card)',
      cloze: 'Cloze'
    },
    // preselected in the tray: forward (word on the front) | reverse | both
    // (synonym: also antonyms)
    directions: { translation: 'both', meaning: 'forward', synonym: 'forward', phrase: 'both' },
    tags: 'lang-queries',
    allowDuplicates: false,
    includePronunciation: true,
    typeTags: true,   // type:meaning | type:synonym | type:cloze | type:translation | type:word
    langTags: true,   // lang:en, lang:es, … (site-dependent)
    nativeLang: 'pt', // no lang: tag for it, unless it is the only language; '' = none
    siteTags: false   // linguee | thesaurus | cambridge
  };

  /** Map an item kind to the card category it belongs to (model + tag). */
  const LQA_KIND_TO_CATEGORY = {
    meaning: 'meaning',
    word: 'meaning',
    synonym: 'synonym',
    antonym: 'synonym',
    translation: 'translation',
    phrase: 'phrase',
    example: 'cloze',
    cloze: 'cloze'
  };

  const LQA_KIND_LABELS = {
    meaning: 'meaning',
    word: 'word card',
    synonym: 'synonym',
    antonym: 'antonym',
    translation: 'translation',
    phrase: 'phrase',
    example: 'example (cloze)',
    cloze: 'cloze'
  };

  global.LQA_SITES = LQA_SITES;
  global.LQA_DEFAULT_SETTINGS = LQA_DEFAULT_SETTINGS;
  global.LQA_KIND_TO_CATEGORY = LQA_KIND_TO_CATEGORY;
  global.LQA_KIND_LABELS = LQA_KIND_LABELS;

  /** Deep-ish merge of stored settings over the defaults. */
  global.lqaMergeSettings = function (stored) {
    const out = JSON.parse(JSON.stringify(LQA_DEFAULT_SETTINGS));
    if (!stored || typeof stored !== 'object') return out;
    for (const key of Object.keys(out)) {
      if (!(key in stored) || stored[key] === undefined) continue;
      if (out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])) {
        Object.assign(out[key], stored[key]);
      } else {
        out[key] = stored[key];
      }
    }
    // settings saved when these kinds had a note type each
    const types = out.noteTypes;
    const old = stored.noteTypes || {};
    if (!old.oneWay && old.meaning) types.oneWay = old.meaning;
    if (!old.twoWay && old.translation && old.translation !== old.meaning) types.twoWay = old.translation;
    ['meaning', 'synonym', 'translation', 'phrase'].forEach((kind) => delete types[kind]);
    return out;
  };

  /* ---------------------------------------------------------------- */
  /* Result keys: recognise results that already are in Anki           */
  /* ---------------------------------------------------------------- */

  // Anki itself is the record of what was added: it is the only store that
  // all browser profiles share. A key is computed both from a result on the
  // page (lqaItemKey) and from the HTML of an existing note (lqaNoteKeys);
  // equal keys mean "this result already has a card".

  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

  /** HTML → comparable plain text (no DOM: also runs in the service worker). */
  function plain(html) {
    return String(html || '')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]*>/g, '')
      .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
        if (e[0] !== '#') return ENTITIES[e.toLowerCase()] || m;
        const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
        return code <= 0x10ffff ? String.fromCodePoint(code) : m;
      })
      .normalize('NFC')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  /** Short stable hash (cyrb53) of already normalised key parts. */
  function hashKey(...parts) {
    const s = parts.join('\u0001');
    let a = 0xdeadbeef;
    let b = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      a = Math.imul(a ^ c, 2654435761);
      b = Math.imul(b ^ c, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
  }

  // item.text is HTML for cloze items and plain text for all others
  const plainText = (s) => plain(String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;'));

  /** Key of a result found on a page. */
  global.lqaItemKey = function (item) {
    if (item.kind === 'example' || item.kind === 'cloze') return hashKey('cloze', plain(item.text));
    const pair = plainText(item.langs && item.langs.label);
    if (item.kind === 'phrase') return hashKey('front', pair, plainText(item.text));
    if (item.kind === 'word') return hashKey('front', '', plainText(item.text));
    return hashKey('list', item.kind === 'translation' ? pair : '', plainText(item.word), plainText(item.text));
  };

  /** Keys of all results contained in a note, given its field values. */
  global.lqaNoteKeys = function (fields) {
    const keys = new Set();
    const html = fields.join('\n');
    const first = (re) => plain((html.match(re) || [])[1]);

    // explicit keys, stored when the content alone would not match
    for (const m of html.matchAll(/data-lqa-key="([a-z0-9]+)"/g)) keys.add(m[1]);

    for (const f of fields) {
      if (/\{\{c\d+::/.test(f)) keys.add(hashKey('cloze', plain(f)));
    }
    const word = first(/class="lqa-word"[^>]*>([\s\S]*?)<\/div>/);
    if (word) {
      const pair = first(/class="lqa-src"[^>]*>([\s\S]*?)<\/div>/);
      const items = [...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)];
      if (!items.length) keys.add(hashKey('front', pair, word));
      for (const m of items) {
        keys.add(hashKey('list', pair, word, plain(m[1].replace(/<small[\s\S]*?<\/small>/g, ''))));
      }
    }
    return [...keys];
  };
})(typeof self !== 'undefined' ? self : globalThis);
