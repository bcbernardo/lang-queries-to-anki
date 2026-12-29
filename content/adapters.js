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
 *   intro,                // cloze only: hint, e.g. the expression in the other language
 *   word, pos, ipa,       // headword info captured at scan time
 *   anchor: Element,      // element to decorate
 *   inside                // put the button inside the anchor even if it is a link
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

  // private-use characters delimiting highlighted words while cleaning
  const MARK = /\ue000(\d)([^\ue001]*)\ue001/g;

  /**
   * Sentence of an example as shown without hovering over it:
   *  - .shortened_begin and .shortened_end (text only revealed on hover)
   *    become "[...]" (.shortened_begin2 is visible, so it stays)
   *  - the page's own "[...]" placeholders and the source link are dropped
   * `marks` are the highlighted words: { start, end, weight }, with the
   * weight from Linguee's classes b1 (weak match) to b5 (strong match).
   */
  function exampleSentence(el) {
    const copy = el.cloneNode(true);
    copy.querySelectorAll(
      '.placeholder_begin, .placeholder_begin2, .placeholder_end, .placeholder_end2, [class*="source_url"], .lqa-badge, script, style'
    ).forEach((n) => n.remove());
    copy.querySelectorAll('a').forEach((a) => {
      if (DOMAIN_ONLY.test(cleanInline(a.textContent))) a.remove();
    });
    copy.querySelectorAll('.shortened_begin, .shortened_end').forEach((n) => n.replaceWith(' [...] '));
    copy.querySelectorAll('b, strong').forEach((b) => {
      if (b.parentElement && b.parentElement.closest('b, strong')) return;
      const level = b.className.match(/(?:^|\s)b([1-5])(?:\s|$)/);
      b.replaceWith('\ue000' + (level ? level[1] : 5) + b.textContent + '\ue001');
    });
    const marked = cleanInline(copy.textContent
      .replace(/(\ue000\d)\s+/g, ' $1')
      .replace(/\s+\ue001/g, '\ue001 '));

    let text = '';
    let last = 0;
    const marks = [];
    for (const m of marked.matchAll(MARK)) {
      text += marked.slice(last, m.index);
      if (m[2]) marks.push({ start: text.length, end: text.length + m[2].length, weight: Number(m[1]) });
      text += m[2];
      last = m.index + m[0].length;
    }
    return { text: text + marked.slice(last), marks };
  }

  /** The strongest highlighted words, each together with adjacent words that
      are highlighted (almost) as strongly. */
  function strongestRuns({ text, marks }) {
    const top = Math.max(0, ...marks.map((m) => m.weight));
    const runs = [];
    for (const m of marks) {
      if (m.weight < top - 1) continue;
      const run = runs[runs.length - 1];
      if (run && /^[\s-]*$/.test(text.slice(run.end, m.start))) {
        run.end = m.end;
        run.score += m.weight;
        run.top = Math.max(run.top, m.weight);
      } else {
        runs.push({ start: m.start, end: m.end, score: m.weight, top: m.weight });
      }
    }
    return runs.filter((r) => r.top === top);
  }

  /** Most likely cloze. */
  function bestMark(side) {
    return strongestRuns(side).sort((a, b) => b.score - a.score)[0] || null;
  }

  // "somebody / something" slots in dictionary entries ("touch base with sb.")
  const SLOT = /^(sb|sth|smb|smth|somebody|someone|something|one's|algu[eé]m|algo|alg|algn|alguien|qn|qc|qqn|qqch|qch|jmd|jmdn|jmdm|jdn|jdm|etw|qualcuno|qualcosa)$/i;

  /** Words of a text with their positions. */
  function wordsOf(text) {
    return [...text.matchAll(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)]
      .map((m) => ({ text: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length }));
  }

  /** Same word, tolerating inflection (conversar / conversamos). */
  function sameWord(a, b) {
    if (a === b) return true;
    let n = 0;
    while (n < a.length && a[n] === b[n]) n++;
    return n >= 4 && Math.max(a.length, b.length) - n <= 5;
  }

  /** Words to look for from a suggested translation, without its slots. When
      the entry is the query plus a complement ("touch base" + "with sb."),
      the preposition goes too: "conversar com alguém" → "conversar". */
  function suggestionWords(text, entry, query) {
    const words = wordsOf(text).map((w) => w.text);
    const hadSlot = words.length > 1 && SLOT.test(words[words.length - 1]);
    const bare = words.filter((w) => !SLOT.test(w));
    const rest = wordsOf(entry.toLowerCase().replace(query.toLowerCase(), ''));
    if (hadSlot && bare.length > 1 && bare[bare.length - 1].length <= 4 && rest.some((w) => !SLOT.test(w.text))) bare.pop();
    return bare;
  }

  /**
   * Where the queried expression (or its equivalent) is in a sentence.
   * A suggested expression that is at least partly highlighted wins, joined
   * with the strongest highlight if they touch; then the strongest highlight;
   * and without any highlight, a suggestion found in the text.
   */
  function locateExpression(side, suggestions) {
    const words = wordsOf(side.text);
    const found = [];
    for (const wanted of suggestions) {
      if (!wanted.length) continue;
      for (let i = 0; i + wanted.length <= words.length; i++) {
        if (!wanted.every((w, k) => sameWord(w, words[i + k].text))) continue;
        const span = { start: words[i].start, end: words[i + wanted.length - 1].end, size: wanted.length };
        // not across a "[...]" or a sentence end
        if (/[.!?;:[\]]/.test(side.text.slice(span.start, span.end))) continue;
        span.score = side.marks
          .filter((m) => m.start < span.end && span.start < m.end)
          .reduce((sum, m) => sum + m.weight, 0);
        found.push(span);
      }
    }
    const best = found
      .filter((s) => s.score || !side.marks.length)
      .sort((a, b) => b.size - a.size || b.score - a.score)[0];
    const mark = bestMark(side);
    if (!best || !mark) return best || mark;
    if (mark.start >= best.end || best.start >= mark.end) return best;
    return { start: Math.min(best.start, mark.start), end: Math.max(best.end, mark.end) };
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
      const suggested = []; // translations of the query itself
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
        // "See also" entries translate other words, e.g. just "touch"
        if (section || !link.closest('.inexact')) suggested.push({ text, entry: itemWord });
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
      // Each sentence of a pair can become a card, with the other as extra:
      // the query's language comes first, the one translated into second.
      const seenExamples = new Set();
      const queryWords = [wordsOf(headword).map((w) => w.text)];
      const translationWords = suggested.map((s) => suggestionWords(s.text, s.entry, headword));
      const addPair = (els, tags) => {
        const [src, dst] = els.map((el) => ({ el, ...exampleSentence(el) })).filter((c) => c.text);
        if (!src) return;
        const key = src.text.toLowerCase() + '|' + (dst ? dst.text.toLowerCase() : '');
        if (seenExamples.has(key)) return;
        seenExamples.add(key);

        const at = (side, suggestions) => {
          const span = side && locateExpression(side, suggestions);
          return span ? { ...span, text: side.text.slice(span.start, span.end) } : null;
        };
        const inSrc = at(src, queryWords);
        const inDst = at(dst, translationWords);
        const add = (side, other, found, fallback, intro) => {
          const target = found ? found.text : fallback && h.findWordIn(side.text, fallback);
          results.push({
            kind: 'example',
            text: h.buildCloze(side.text, target, fallback, found ? found.start : -1),
            extra: other ? other.text : '',
            intro,
            tags,
            word: headword,
            langs,
            anchor: side.el
          });
        };
        add(src, dst, inSrc, headword, inDst ? inDst.text : (suggested[0] || { text: '' }).text);
        // no fallback: the query is not a word of this sentence's language
        if (dst) add(dst, src, inDst, '', inSrc ? inSrc.text : headword);
      };

      doc.querySelectorAll('.example').forEach((ex) => {
        const texts = [...ex.querySelectorAll('.text')].slice(0, 2);
        if (!texts.length || exampleSentence(texts[0]).text.length < 12) return;
        addPair(texts, ex.closest('#translate') ? ['external'] : []);
      });

      // External ("unverified") sources: one table row per sentence pair
      doc.querySelectorAll('#result_container tr').forEach((row) => {
        const cells = [...row.cells].filter((el) => exampleSentence(el).text);
        if (cells.length >= 2) addPair(cells.slice(0, 2), ['external']);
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

  const POS_LABEL = /^(noun|verb|adjective|adverb|pronoun|preposition|conjunction|interjection|determiner|article|phrase|idiom)s?$/i;
  const LIST_LABEL = /^(synonym|antonym)s:?$/i;

  /** Non-empty text nodes under an element, without our own buttons. */
  function textNodes(root) {
    const doc = root.ownerDocument;
    const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */);
    const out = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.data.trim() && !node.parentElement.closest('.lqa-badge, .lqa-ui-root, script, style, svg')) out.push(node);
    }
    return out;
  }

  const precedes = (a, b) => !!(a.compareDocumentPosition(b) & 4 /* FOLLOWING */);
  const lastBefore = (list, el) => list.filter((x) => precedes(x.node, el)).pop();

  /** 'synonym' or 'antonym', from the label of the block a chip is in. */
  function chipKind(chip, labels) {
    for (let el = chip.parentElement; el; el = el.parentElement) {
      const m = cleanInline(el.getAttribute('aria-label')).match(LIST_LABEL);
      if (m) return m[1].toLowerCase();
      const here = labels.filter((l) => el.contains(l.node));
      const label = lastBefore(here, chip);
      if (label) return label.kind;
    }
    return null;
  }

  /** Results of the current layout: senses with a definition and word chips,
      and example sentences. */
  function thesaurusSenses(doc, h, headword) {
    const results = [];
    const texts = textNodes(doc.body).map((node) => ({ node, text: cleanInline(node.data) }));
    const posLabels = texts.filter((t) => POS_LABEL.test(t.text));
    const listLabels = texts
      .filter((t) => LIST_LABEL.test(t.text))
      .map((t) => ({ node: t.node, kind: t.text.match(LIST_LABEL)[1].toLowerCase() }));

    const senses = [];
    doc.querySelectorAll('div.definition').forEach((el) => {
      const text = cleanInline(textNodes(el)
        .map((n) => n.data)
        .filter((t) => !POS_LABEL.test(t.trim()))
        .join(''));
      if (!text) return;
      const pos = posLabels.find((l) => el.contains(l.node)) || lastBefore(posLabels, el);
      senses.push({ node: el, text });
      results.push({
        kind: 'meaning',
        text,
        // a tag, not `pos`: one card can hold noun and verb meanings
        tags: pos ? [pos.text.toLowerCase()] : [],
        word: headword,
        anchor: el
      });
    });

    doc.querySelectorAll('.synonym-antonym-word-chip').forEach((chip) => {
      const text = cleanInline(textNodes(chip).map((n) => n.data).join(''));
      const kind = text && chipKind(chip, listLabels);
      if (!kind) return;
      const sense = lastBefore(senses, chip);
      results.push({ kind, text, tags: sense ? [sense.text] : [], word: headword, anchor: chip, inside: true });
    });

    const intro = [...new Set(senses.map((s) => s.text))].join(' / ');
    doc.querySelectorAll('.txt-example').forEach((el) => {
      const sentence = exampleSentence(el);
      if (!sentence.text) return;
      const marks = strongestRuns(sentence);
      results.push({
        kind: 'example',
        text: marks.length
          ? h.clozeSpans(sentence.text, marks)
          : h.buildCloze(sentence.text, h.findWordIn(sentence.text, headword), headword),
        extra: '',
        intro,
        tags: [],
        word: headword,
        anchor: el
      });
    });
    return results;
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

      const current = thesaurusSenses(doc, h, headword);
      if (current.length) return { word: headword, langs, results: current };

      // older layouts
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

  /** First match of a selector that comes before `el` in the closest ancestor
      that has one, for as long as `within(ancestor)` holds. */
  function closestBefore(el, selector, skip, within = () => true) {
    for (let up = el.parentElement; up && within(up); up = up.parentElement) {
      const hit = [...up.querySelectorAll(selector)].find((x) => precedes(x, el) && !x.contains(el) && !skip(x));
      if (hit) return hit;
    }
    return null;
  }

  const isEntryLink = (a) => /\/dictionary\/[^/]+\/[^/?#]+/.test(a.getAttribute('href') || '');

  /** The "SMART Vocabulary: related words and phrases" boxes, found by their
      title: the smallest element around it that also has links to entries. */
  function smartBoxes(doc) {
    const boxes = new Set();
    for (const node of textNodes(doc.body)) {
      if (!/^\s*smart\s+vocabulary/i.test(node.data)) continue;
      let el = node.parentElement;
      while (el && ![...el.querySelectorAll('a[href]')].some(isEntryLink)) el = el.parentElement;
      if (el && !el.querySelector('.def, .ddef_d')) boxes.add(el);
    }
    return [...boxes];
  }

  const cambridge = {
    id: 'cambridge',
    label: 'Cambridge Dictionary',
    matches(url) {
      return url.hostname.toLowerCase() === 'dictionary.cambridge.org';
    },

    scan(doc, h) {
      const results = [];
      // e.g. /dictionary/english/word, /us/dictionary/english-spanish/word
      const [, seg, slug] = doc.location.pathname.match(/\/dictionary\/([a-z][a-z-]*)\/([^/]*)/i) || [];
      const langNames = seg ? splitLangNames(seg) : [];
      const langs = langNames.length ? langsInfo(langNames) : langsInfo(['english']);

      // The related words can be marked up as headwords too: never take the
      // entry's word (or its part of speech) from there.
      const boxes = smartBoxes(doc);
      const isRelated = (x) => !!x.closest('a') || boxes.some((b) => b.contains(x));
      const HEAD = '.dhw, .hw';
      const pageHead = [...doc.querySelectorAll(HEAD)].find((x) => !isRelated(x));
      let pageWord = pageHead ? h.cleanText(pageHead) : '';
      if (!pageWord && slug) {
        try { pageWord = decodeURIComponent(slug).replace(/-/g, ' '); } catch { /* malformed URL */ }
      }

      /** Word, part of speech and pronunciation of the entry `el` is in. */
      const entryOf = (el) => {
        const head = closestBefore(el, HEAD, isRelated);
        const word = (head && h.cleanText(head)) || pageWord;
        // a sense can repeat the headword; the rest is in the entry's header
        const sameEntry = (up) => {
          const first = [...up.querySelectorAll(HEAD)].find((x) => precedes(x, el) && !isRelated(x));
          return !first || h.cleanText(first) === word;
        };
        const find = (selector) => {
          const hit = closestBefore(el, selector, isRelated, sameEntry);
          return hit ? h.cleanText(hit) : '';
        };
        return { word, pos: find('.dpos, .pos'), ipa: find('.uk .ipa, .dipa, .pron .ipa').replace(/\//g, '').trim() };
      };

      const seenExamples = new Set();
      doc.querySelectorAll('.def, .ddef_d').forEach((defEl) => {
        if (defEl.querySelector('.def, .ddef_d')) return;
        // the colon introduces the examples
        const text = h.cleanText(defEl).replace(/\s*:$/, '');
        if (text.length < 3) return;
        const entry = entryOf(defEl);
        results.push({ kind: 'meaning', text, tags: [], ...entry, anchor: defEl });

        // examples that belong to this definition
        const scope = defEl.closest('.ddef_block, .def-block') || defEl.parentElement;
        scope.querySelectorAll('.eg, .degb').forEach((eg) => {
          if (seenExamples.has(eg) || eg.querySelector('.eg, .degb')) return;
          seenExamples.add(eg);
          const sentence = h.cleanText(eg);
          if (sentence.length < 12) return;
          results.push({
            kind: 'example',
            text: h.buildCloze(sentence, h.findWordIn(sentence, entry.word), entry.word),
            extra: '',
            intro: text,
            tags: [],
            word: entry.word,
            pos: entry.pos,
            anchor: eg
          });
        });
      });

      // related words; links to whole topics are not entries
      boxes.forEach((box) => {
        const { word } = entryOf(box);
        [...box.querySelectorAll('a[href]')].filter(isEntryLink).forEach((a) => {
          const copy = a.cloneNode(true);
          copy.querySelectorAll('.pos, .dpos').forEach((x) => x.remove());
          const text = cleanInline(copy.textContent);
          if (!text || text.toLowerCase() === word.toLowerCase()) return;
          results.push({ kind: 'synonym', text, tags: [], word, anchor: a });
        });
      });

      return { word: pageWord, langs, results };
    }
  };

  global.LQA_ADAPTERS = [linguee, thesaurus, cambridge];
})(typeof window !== 'undefined' ? window : globalThis);
