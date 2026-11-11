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
    meaning: { label: 'Word → meaning(s)', deck: 'Language Learning::Meanings', model: 'Basic' },
    synonym: { label: 'Word → synonym(s)', deck: 'Language Learning::Synonyms', model: 'Basic' },
    cloze:   { label: 'Example → cloze',    deck: 'Language Learning::Examples (Cloze)', model: 'Cloze' },
    translation: { label: 'Word → translation(s)', deck: 'Language Learning::Translations', model: 'Basic (and reversed card)' }
  };

  const LQA_DEFAULT_SETTINGS = {
    ankiConnectUrl: 'http://127.0.0.1:8765',
    enabledSites: { linguee: true, thesaurus: true, cambridge: true },
    decks: {
      meaning: LQA_KINDS.meaning.deck,
      synonym: LQA_KINDS.synonym.deck,
      cloze: LQA_KINDS.cloze.deck,
      translation: LQA_KINDS.translation.deck
    },
    noteTypes: {
      meaning: LQA_KINDS.meaning.model,
      synonym: LQA_KINDS.synonym.model,
      cloze: LQA_KINDS.cloze.model,
      translation: LQA_KINDS.translation.model
    },
    tags: 'lang-queries',
    allowDuplicates: false,
    immediateAdd: false,
    includePronunciation: true,
    siteTags: true
  };

  /** Map an item kind to the card category it belongs to. */
  const LQA_KIND_TO_CATEGORY = {
    meaning: 'meaning',
    word: 'meaning',
    synonym: 'synonym',
    antonym: 'synonym',
    translation: 'translation',
    example: 'cloze',
    cloze: 'cloze'
  };

  const LQA_KIND_LABELS = {
    meaning: 'meaning',
    word: 'word card',
    synonym: 'synonym',
    antonym: 'antonym',
    translation: 'translation',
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
