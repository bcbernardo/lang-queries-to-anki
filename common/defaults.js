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

  const LQA_KINDS = {
    meaning: { label: 'Word → meaning(s)' },
    synonym: { label: 'Word → synonym(s)' },
    cloze: { label: 'Example → cloze' },
    translation: { label: 'Word → translation(s)' },
    phrase: { label: 'Phrase ↔ translation' }
  };

  const LQA_DEFAULT_SETTINGS = {
    ankiConnectUrl: 'http://127.0.0.1:8765',
    enabledSites: { linguee: true, thesaurus: true, cambridge: true },
    // all cards go to a single deck; card type & language are tags
    deck: 'Language Learning',
    noteTypes: {
      meaning: 'Basic',
      synonym: 'Basic',
      cloze: 'Cloze',
      translation: 'Basic (and reversed card)',
      phrase: 'Basic (and reversed card)'
    },
    tags: 'lang-queries',
    allowDuplicates: false,
    immediateAdd: false,
    includePronunciation: true,
    typeTags: true,   // type:meaning | type:synonym | type:cloze | type:translation | type:word
    langTags: true,   // lang:en, lang:es, … (site-dependent)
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
  global.LQA_KINDS = LQA_KINDS;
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
    return out;
  };
})(typeof self !== 'undefined' ? self : globalThis);
