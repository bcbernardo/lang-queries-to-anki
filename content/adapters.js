/*
 * Site adapters: detect a supported dictionary/thesaurus page and extract
 * "results" (translations, meanings, synonyms, usage examples) with the
 * anchor elements the UI decorates with "+ Anki" buttons.
 *
 * An adapter is:
 *   {
 *     id, label,
 *     matches(url)          -> bool
 *     scan(doc, helpers)    -> { word, langs?, pos?, ipa?, results: Item[] }
 *   }
 *
 * Item = {
 *   kind: 'translation'|'meaning'|'synonym'|'antonym'|'example',
 *   text,                 // main content (already cleaned; for examples this
 *                         // is the *cloze text* built with helpers.cloze)
 *   tags: [],             // small labels (region, register, sense group…)
 *   extra,                // secondary info (definition for examples, etc.)
 *   word, pos, ipa,       // headword info captured at scan time
 *   anchor: Element       // element to decorate
 * }
 *
 * Selectors intentionally come in multiple flavours per site so the
 * extension keeps working (or degrades gracefully) when sites tweak
 * their markup.
 */
(function (global) {
  'use strict';

  /* ---------------------------------------------------------------- */
  /* Linguee                                                           */
  /* ---------------------------------------------------------------- */

  const LANG_CODES = {
    english: 'en', german: 'de', spanish: 'es', french: 'fr', italian: 'it',
    dutch: 'nl', polish: 'pl', portuguese: 'pt', russian: 'ru', japanese: 'ja',
    chinese: 'zh', slovenian: 'sl', swedish: 'sv', danish: 'da', slovak: 'sk',
    czech: 'cs', greek: 'el', hungarian: 'hu', romanian: 'ro', turkish: 'tr',
    bulgarian: 'bg', finnish: 'fi', estonian: 'et', latvian: 'lv', lithuanian: 'lt',
    // Portuguese names, as in linguee.com.br/portugues-ingles/
    portugues: 'pt', ingles: 'en', espanhol: 'es', frances: 'fr', alemao: 'de',
    italiano: 'it', holandes: 'nl', polones: 'pl', russo: 'ru', japones: 'ja',
    chines: 'zh'
  };

  /** Language code for a (possibly hyphenated) language name, or null. */
  function langCode(name) {
    const n = String(name || '').toLowerCase();
    if (!n) return null;
    if (LANG_CODES[n]) return LANG_CODES[n];
    const parts = n.split('-');
    for (let i = parts.length; i >= 1; i--) {
      const cand = parts.slice(0, i).join('-');
      if (LANG_CODES[cand]) return LANG_CODES[cand];
    }
    return null;
  }

  /** Split a hyphenated dictionary path segment into language names,
      e.g. "english-chinese-simplified" → ["english", "chinese-simplified"]. */
  function splitLangNames(str) {
    const out = [];
    let rest = String(str || '').toLowerCase();
    while (rest) {
      const parts = rest.split('-');
      let matched = null;
      for (let i = parts.length; i >= 1; i--) {
        const cand = parts.slice(0, i).join('-');
        if (LANG_CODES[cand]) { matched = cand; break; }
      }
      if (!matched) break;
      out.push(matched);
      rest = rest.slice(matched.length).replace(/^-+/, '');
    }
    return out;
  }

  function langsInfo(names) {
    const clean = [...new Set(names.filter(Boolean))];
    const codes = [...new Set(clean.map(langCode).filter(Boolean))];
    return { codes, names: clean, label: clean.join(' → ') };
  }

  /** Normalise whitespace inside a string extracted from the DOM. */
  function cleanInline(s) {
    return String(s || '')
      .replace(/[\u200b\u200e\u200f\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function lingueeLangs(doc) {
    // e.g. pathname "/english-spanish/search" or "/portuguese-english/search"
    const m = (doc.location.pathname || '').match(/^\/([a-z]+)-([a-z]+)\//i);
    if (!m) return null;
    return langsInfo([m[1], m[2]]);
  }

  /** Headword (e.g. "touch base with sb.") that an entry of the "Examples"
      section belongs to: the closest lemma header preceding the link. */
  function exampleHeadword(section, link) {
    let head = '';
    for (const desc of section.querySelectorAll('.lemma_desc')) {
      if (!(desc.compareDocumentPosition(link) & 4 /* FOLLOWING */)) break;
      head = cleanInline((desc.querySelector('a.dictLink') || desc).textContent);
    }
    return head;
  }

  const DOMAIN_ONLY = /^[\w-]+(\.[\w-]+)+(\/\S*)?$/;

  /** Sentence in a cell of the external sources table, without the link to
      its source and the "[...]" marks around it. */
  function externalSentence(cell) {
    const copy = cell.cloneNode(true);
    copy.querySelectorAll('[class*="source_url"], .lqa-badge, script, style').forEach((el) => el.remove());
    copy.querySelectorAll('a').forEach((a) => {
      if (DOMAIN_ONLY.test(cleanInline(a.textContent))) a.remove();
    });
    return cleanInline(copy.textContent)
      .replace(/^(\[(\.{3}|…)\]\s*)+|(\s*\[(\.{3}|…)\])+$/g, '');
  }

  /** Highlighted query match; adjacent highlighted words count as one. */
  function highlighted(cell, sentence) {
    let target = '';
    for (const b of cell.querySelectorAll('b, strong')) {
      const next = cleanInline(target + ' ' + b.textContent);
      if (!sentence.includes(next)) break;
      target = next;
    }
    return target;
  }

  const linguee = {
    id: 'linguee',
    label: 'Linguee',
    matches(url) {
      return /(^|\.)linguee\.[a-z.]{2,7}$/i.test(url.hostname);
    },

    scan(doc, h) {
      const results = [];
      const langs = lingueeLangs(doc);
      const word =
        (doc.querySelector('#queryinput') && doc.querySelector('#queryinput').value) ||
        (doc.querySelector('#dictionary .exact .lemma_desc .dictLink') || {}).textContent ||
        '';
      const headword = word.trim();

      /* --- translations (exact + inexact sections) ------------------ */
      const seenTranslations = new Set();
      doc.querySelectorAll('a.dictLink').forEach((link) => {
        // ignore the lemma headers (the source-side entries themselves) and
        // the phrase/example lines (handled separately below)
        if (link.closest('.lemma_desc')) return;
        // …except the "Examples" section, whose entries are longer lemmas
        // ("touch base with sb.") followed by their own translations
        const section = link.closest('.example_lines.inexact');
        if (link.closest(section ? '.example' : '.example_lines, span.example, .example_lines_container')) return;
        const text = link.textContent.trim();
        if (!text) return;
        const itemWord = (section && exampleHeadword(section, link)) || headword;
        const anchor = link.closest('.translation') || link.closest('tr') || link;
        const field = anchor.querySelector('.lemma_field');
        const fieldName = field ? field.textContent.trim() : '';
        const key = text.toLowerCase() + '|' + fieldName.toLowerCase() +
          (section ? '|' + itemWord.toLowerCase() : '');
        if (seenTranslations.has(key)) return;
        seenTranslations.add(key);

        const tags = [];
        if (fieldName) tags.push(fieldName);
        anchor.querySelectorAll('.tag_c, .tag_s, .tag_w, .tag_trans').forEach((t) => {
          if (t.contains(link)) return; // wraps the translation itself
          const v = t.textContent.trim();
          if (v && !tags.includes(v)) tags.push(v);
        });

        results.push({
          kind: 'translation',
          text,
          tags,
          word: itemWord,
          langs,
          anchor
        });
      });

      /* --- phrases & fixed expressions with their translations ------ */
      // Inline phrase pairs (e.g. "say hello to sb" → "saludar a alguien")
      // live in span.example elements inside .example_lines blocks, each
      // with a dictLink phrase and one or more .tag_line .line translations.
      const seenPhrases = new Set();
      doc.querySelectorAll('.example_lines .example, span.example').forEach((el) => {
        // skip the big external-source example blocks (div.example)
        if (el.tagName === 'DIV' || el.closest('div.example')) return;
        const link = el.querySelector('a.dictLink');
        if (!link) return;
        const phrase = cleanInline(link.textContent);
        if (!phrase || phrase.length < 2 || phrase.length > 200) return;
        const key = 'ph|' + phrase.toLowerCase();
        if (seenPhrases.has(key)) return;
        seenPhrases.add(key);

        let lines = [...el.querySelectorAll('.tag_line .line')]
          .map((l) => cleanInline(l.textContent))
          .filter(Boolean);
        if (!lines.length) {
          lines = [...el.querySelectorAll('.line')]
            .map((l) => cleanInline(l.textContent))
            .filter(Boolean);
        }

        results.push({
          kind: 'phrase',
          text: phrase,
          extra: lines.join(' / '),
          tags: [],
          word: headword,
          langs,
          anchor: el
        });
      });

      /* --- usage examples (dictionary + external sources) ----------- */
      const seenExamples = new Set();
      doc.querySelectorAll('.example').forEach((ex) => {
        const texts = ex.querySelectorAll('.text');
        if (!texts.length) return;
        const src = texts[0];
        const sentence = h.cleanText(src);
        if (!sentence || sentence.length < 12) return;
        const key = sentence.toLowerCase();
        if (seenExamples.has(key)) return;
        seenExamples.add(key);

        const target =
          (src.querySelector('b, strong') || {}).textContent ||
          h.findWordIn(sentence, headword);
        const clozeText = h.buildCloze(sentence, target, headword);
        if (!clozeText) return;

        results.push({
          kind: 'example',
          text: clozeText,
          extra: texts[1] ? h.cleanText(texts[1]) : '',
          tags: ex.closest('#translate') ? ['external'] : [],
          word: headword,
          langs,
          anchor: ex
        });
      });

      // External ("unverified") sources: one table row per sentence pair,
      // with the query's language in the first cell
      doc.querySelectorAll('#result_container tr').forEach((row) => {
        const cells = [...row.cells]
          .map((el) => ({ el, text: externalSentence(el) }))
          .filter((c) => c.text);
        if (cells.length < 2) return;
        const [src, dst] = cells;
        const key = src.text.toLowerCase() + '|' + dst.text.toLowerCase();
        if (seenExamples.has(key)) return;
        seenExamples.add(key);

        const target = highlighted(src.el, src.text) || h.findWordIn(src.text, headword);
        results.push({
          kind: 'example',
          text: h.buildCloze(src.text, target, headword),
          extra: dst.text,
          tags: ['external'],
          word: headword,
          langs,
          anchor: src.el
        });
      });

      return { word: headword, langs, results };
    }
  };

  /* ---------------------------------------------------------------- */
  /* Thesaurus.com                                                     */
  /* ---------------------------------------------------------------- */

  const JUNK_HEADINGS = /^(synonyms|antonyms|thesaurus|examples|definitions|related)/i;

  /** Best-effort headword extraction from the page h1. */
  function thesaurusHeadword(h1) {
    const candidates = [];
    // first non-empty direct text node / small inline element
    for (const node of h1.childNodes) {
      if (node.nodeType === 3) {
        const t = node.textContent.trim();
        if (t) candidates.push(t);
      } else if (node.nodeType === 1 && /^(STRONG|EM|B|I|SPAN)$/.test(node.tagName)) {
        const t = node.textContent.trim();
        if (t && t.length <= 48) candidates.push(t);
      }
    }
    // fallback: whole h1, split on typical separators
    const full = (h1.textContent || '').split(/[\n·|]/).map((s) => s.trim()).filter(Boolean);
    candidates.push(...full);
    for (const c of candidates) {
      if (c.length > 48 || JUNK_HEADINGS.test(c)) continue;
      return c;
    }
    return '';
  }

  const thesaurus = {
    id: 'thesaurus',
    label: 'Thesaurus.com',
    matches(url) {
      return /(^|\.)thesaurus\.com$/i.test(url.hostname);
    },

    scan(doc, h) {
      const results = [];
      const langs = langsInfo(['english']); // Thesaurus.com is English-only
      const h1 = doc.querySelector('h1');
      const headword = h1 ? thesaurusHeadword(h1) : '';
      const seen = new Set();

      const collect = (listSelector, kind) => {
        doc.querySelectorAll(listSelector).forEach((li) => {
          const a = li.querySelector('a[href*="/browse/"]') || li.querySelector('a, button');
          if (!a) return;
          const text = a.textContent.trim().replace(/\s+/g, ' ');
          if (!text || text.length > 60) return;
          const key = kind + '|' + text.toLowerCase();
          if (seen.has(key)) return;
          if (headword && text.toLowerCase() === headword.toLowerCase()) return;
          seen.add(key);

          // sense group label, when the site groups synonyms per meaning
          const group = li.closest('[id^="synonyms-"], [id^="antonyms-"], section');
          const label = group && group.querySelector('h2, h3, h4');
          const tags = [];
          if (label) {
            const t = label.textContent.trim();
            if (t && t.length < 80) tags.push(t);
          }

          results.push({
            kind,
            text,
            tags,
            word: headword,
            anchor: li
          });
        });
      };

      collect('[id^="synonyms"] li, section[data-type="synonym-and-antonym-list"] li', 'synonym');
      collect('[id^="antonyms"] li', 'antonym');

      // Example sentences section ("Examples of X in a sentence"), when present
      doc.querySelectorAll('#examples li, [id*="examples"] li, section[data-type="example-sentences"] li').forEach((li) => {
        const sentence = h.cleanText(li);
        if (!sentence || sentence.length < 15) return;
        const key = 'ex|' + sentence.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        const target = (li.querySelector('b, strong') || {}).textContent || h.findWordIn(sentence, headword);
        const clozeText = h.buildCloze(sentence, target, headword);
        if (!clozeText) return;
        results.push({ kind: 'example', text: clozeText, extra: '', tags: [], word: headword, anchor: li });
      });

      return { word: headword, langs, results };
    }
  };

  /* ---------------------------------------------------------------- */
  /* Cambridge Dictionary                                              */
  /* ---------------------------------------------------------------- */

  const cambridge = {
    id: 'cambridge',
    label: 'Cambridge Dictionary',
    matches(url) {
      return /(^|\.)cambridge\.org$/i.test(url.hostname);
    },

    scan(doc, h) {
      const results = [];
      // e.g. /dictionary/english/word, /us/dictionary/english-spanish/word
      const seg = (doc.location.pathname.match(/\/dictionary\/([a-z][a-z-]*)\//i) || [])[1];
      const langNames = seg ? splitLangNames(seg) : [];
      const langs = langNames.length ? langsInfo(langNames) : langsInfo(['english']);
      const pageWord =
        ((doc.querySelector('.dhw, .hw') || {}).textContent || '').trim() ||
        ((doc.querySelector('h2 .hw, h1 .hw') || {}).textContent || '').trim();

      // Definition blocks: current markup (.ddef_block / .def-block) with
      // fallback to bare .def elements on older pages.
      const defBlocks = doc.querySelectorAll('.ddef_block, .def-block');
      const blocks = defBlocks.length
        ? Array.from(defBlocks)
        : Array.from(doc.querySelectorAll('.def, .ddef_d')).map((d) => ({
            el: d,
            defEl: d
          }));

      const seenDefs = new Set();
      const seenExamples = new Set();

      const handleDef = (defEl, blockEl) => {
        const text = h.cleanText(defEl);
        if (!text || text.length < 3) return;
        const key = 'def|' + text.toLowerCase();
        if (seenDefs.has(key)) return;
        seenDefs.add(key);

        const context = defEl.closest('.entry, .pr, .pv-block, .phrasal-verb-block, .idiom-block, .cl') || doc;
        const head = ((context.querySelector('.dhw, .hw') || {}).textContent || '').trim() || pageWord;
        const pos =
          ((defEl.closest('.dsense, .entry, .pv-block') || context).querySelector('.dpos, .pos') || {})
            .textContent || '';
        const ipaEl = context.querySelector('.uk .ipa, .dipa, .pron .ipa');
        const ipa = ipaEl ? ipaEl.textContent.replace(/[\/]/g, '').trim() : '';

        const anchor = blockEl || defEl;
        results.push({
          kind: 'meaning',
          text,
          tags: [],
          word: head,
          pos: pos.trim(),
          ipa,
          anchor
        });

        // examples that belong to this definition
        const scope = blockEl || defEl.parentElement || defEl;
        scope.querySelectorAll('.eg, .degb').forEach((eg) => {
          const sentence = h.cleanText(eg);
          if (!sentence || sentence.length < 12) return;
          const exKey = 'ex|' + sentence.toLowerCase();
          if (seenExamples.has(exKey)) return;
          seenExamples.add(exKey);
          const target =
            (eg.querySelector('b, strong') || {}).textContent || h.findWordIn(sentence, head);
          const clozeText = h.buildCloze(sentence, target, head);
          if (!clozeText) return;
          results.push({
            kind: 'example',
            text: clozeText,
            extra: text,
            tags: [],
            word: head,
            pos: pos.trim(),
            anchor: eg
          });
        });
      };

      if (defBlocks.length) {
        defBlocks.forEach((blockEl) => {
          const defEl = blockEl.querySelector('.def, .ddef_d') || blockEl;
          handleDef(defEl, blockEl);
        });
      } else {
        blocks.forEach((b) => handleDef(b.defEl, null));
      }

      return { word: pageWord, langs, results };
    }
  };

  global.LQA_ADAPTERS = [linguee, thesaurus, cambridge];
})(typeof window !== 'undefined' ? window : globalThis);
