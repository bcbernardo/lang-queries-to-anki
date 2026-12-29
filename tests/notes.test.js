const fs = require('fs');
const root = '/home/bcbernardo/Nextcloud/Projetos/pessoais/lang-queries-to-anki';
let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log('ok  -', msg); } else { fail++; console.error('FAIL:', msg); } };

globalThis.window = globalThis;
// defaults.js (registers on globalThis)
eval(fs.readFileSync(root + '/common/defaults.js', 'utf8'));

// helpers from main.js
const src = fs.readFileSync(root + '/content/main.js', 'utf8');
eval(src.slice(src.indexOf("function escapeHtml"), src.indexOf("const HELPERS")));
function truncate(s, n) { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; }
// boldWordIn lives outside the helpers slice in main.js; eval it separately
{
  const start = src.indexOf('function boldWordIn');
  const end = src.indexOf('function truncate');
  eval(src.slice(start, end));
}

// stubs for the note-builder slice
const SETTINGS = lqaMergeSettings(null);
const adapter = { id: 'linguee', label: 'Linguee' };
const lastScanMeta = { word: 'hello', langs: null };

// note-builder slice from main.js
const nbStart = src.indexOf('function settingsTags');
const nbEnd = src.indexOf('/* ================================================================== */\n  /* Anki communication');
eval(src.slice(nbStart, nbEnd));

// ---- Linguee-style items: 2 translations + 1 example ----
const items = [
  { kind: 'translation', text: 'hola', tags: ['colloquial'], word: 'hello', langs: { codes:['en','es'], names:['english','spanish'], label:'english → spanish' } },
  { kind: 'translation', text: 'buenos días', tags: ['Politeness formula'], word: 'hello', langs: null },
  { kind: 'example', text: 'She said {{c1::hello}} and smiled at me.', extra: 'Ella dijo hola y me sonrió.', word: 'hello' }
];
let notes = buildNotesForItems(items);
assert(notes.length === 2, `grouped into 2 notes (got ${notes.length})`);
const tr = notes.find(n => n.kind === 'translation');
assert(!!tr, 'translation note present');
assert(tr.deck === SETTINGS.deck, 'translation uses the single deck');
assert(tr.model === 'Basic (and reversed card)', 'reversed model by default');
assert(tr.front.includes('<b>hello</b>'.replace(/<\/?b>/g,'')) || tr.front.includes('hello'), 'front contains word');
assert(tr.back.includes('hola') && tr.back.includes('buenos días') && tr.back.includes('<ul'), 'back lists both translations');
assert(tr.back.includes('english → spanish'), 'back shows lang pair');
assert(tr.tags.includes('type:translation') && tr.tags.includes('lang:en') && tr.tags.includes('lang:es') && tr.tags.includes('lang-queries'), 'tags: type+langs+user');
assert(!tr.tags.includes('linguee'), 'site tag off by default');
SETTINGS.siteTags = true;
const trSite = buildNotesForItems(items).find(n => n.kind === 'translation');
assert(trSite.tags.includes('linguee'), 'site tag added when enabled');
SETTINGS.siteTags = false;

const cl = notes.find(n => n.kind === 'cloze');
assert(!!cl && cl.deck === SETTINGS.deck && cl.model === 'Cloze', 'cloze note mapped to Cloze model + single deck');
assert(cl.text === 'She said {{c1::hello}} and smiled at me.', 'cloze text preserved');
assert(cl.extra.includes('<b>hello</b>') && cl.extra.includes('sonrió'), 'cloze extra has word + parallel sentence');

assert(cl.intro === '' && buildNotesForItems([{ kind: 'example', text: '{{c1::a}}', intro: 'b & c' }])[0].intro === 'b &amp; c', 'cloze introduction, escaped');

// ---- directions ----
{
  const pair = { codes: ['pt', 'en'], label: 'portugues → ingles' };
  const make = (kind, direction, rest) => buildNotesForItems([{ kind, text: 'entry', word: 'verbete', langs: pair, direction, ...rest }])[0];
  let n = make('translation', 'forward');
  assert(n.model === 'Basic' && n.front.includes('verbete') && n.back.includes('entry'), 'forward: word on the front, one-way note type');
  n = make('translation', 'reverse');
  assert(n.model === 'Basic' && n.front.includes('entry') && !n.front.includes('ingles') && n.back.includes('verbete') && n.back.includes('ingles'), 'reverse: translation on the front, languages on the back');
  n = make('translation', 'both');
  assert(n.model === 'Basic (and reversed card)' && n.front.includes('verbete'), 'both: two-way note type');
  assert(make('meaning').model === 'Basic' && make('meaning', 'both').model === 'Basic (and reversed card)', 'meanings: one-way unless chosen');
  assert(make('meaning', 'reverse').front.includes('entry'), 'meanings: reverse');
  n = make('phrase', 'reverse', { text: 'um verbete', extra: 'an entry' });
  assert(n.front === 'an entry' && n.back.includes('um <b>verbete</b>'), 'phrases: reverse');
  assert(make('phrase', 'reverse', { extra: '' }).front.includes('entry'), 'phrase without translation: never an empty front');
  for (const kind of ['synonym', 'antonym']) {
    assert(make(kind).model === 'Basic' && make(kind).front.includes('verbete') && make(kind, 'both').model === 'Basic (and reversed card)', kind + 's: one-way unless chosen');
    n = make(kind, 'reverse');
    assert(n.front.includes('entry') && n.back.includes('verbete') && n.tags.includes('type:synonym'), kind + 's: reverse');
  }
  assert(!hasDirection({ kind: 'word' }) && !hasDirection({ kind: 'example' }), 'no direction for word cards and examples');
  for (const kind of ['translation', 'meaning', 'synonym', 'antonym', 'phrase']) {
    const keys = ['forward', 'reverse', 'both'].map((d) => {
      const m = make(kind, d, { extra: 'x' });
      return !/data-lqa-key/.test(m.back) && m.keys.every((k) => lqaNoteKeys([m.front, m.back]).includes(k));
    });
    assert(keys.every(Boolean), kind + ': recognised as added in any direction');
  }
  const merged = lqaMergeSettings({ noteTypes: { meaning: 'Básico', translation: 'Básico (invertido)', phrase: 'P', cloze: 'Omissão', synonym: 'S' } }).noteTypes;
  assert(JSON.stringify(merged) === JSON.stringify({ oneWay: 'Básico', twoWay: 'Básico (invertido)', cloze: 'Omissão' }), 'old note type settings carried over');
  assert(lqaMergeSettings({ noteTypes: { oneWay: 'A', twoWay: 'B', meaning: 'old' } }).noteTypes.oneWay === 'A', 'new settings win');
}

// ---- native language is not tagged, unless it is the only one ----
const langTagsOf = (...codes) => noteTags('translation', { langs: { codes } }).filter(t => t.startsWith('lang:')).join();
assert(langTagsOf('pt', 'en') === 'lang:en' && langTagsOf('en', 'pt') === 'lang:en', 'no tag for the native language');
assert(langTagsOf('pt') === 'lang:pt', 'native language tagged when it is the only one');
SETTINGS.nativeLang = '';
assert(langTagsOf('pt', 'en') === 'lang:pt,lang:en', 'no native language set: all tagged');
SETTINGS.nativeLang = 'pt';

// ---- translations of different headwords: one card each ----
notes = buildNotesForItems([
  { kind: 'translation', text: 'contatar', word: 'touch base' },
  { kind: 'translation', text: 'falar com alguém', word: 'touch base with sb.' },
  { kind: 'translation', text: 'conversar com alguém', word: 'touch base with sb.' }
]);
assert(notes.length === 2 && notes[1].front.includes('with sb.') && notes[1].back.includes('falar') && notes[1].back.includes('conversar') && !notes[0].back.includes('falar'),
  'translations grouped per headword');

// ---- Cambridge-style: meanings grouped, pos/ipa on front ----
notes = buildNotesForItems([
  { kind: 'meaning', text: 'feeling pleasure', word: 'happy', pos: 'adjective', ipa: 'ˈhæp.i' },
  { kind: 'meaning', text: 'willing to do something', word: 'happy' }
]);
const me = notes.find(n => n.kind === 'meaning');
assert(notes.length === 1 && !!me, 'meanings grouped into one note');
assert(me.front.includes('happy') && me.front.includes('adjective') && me.front.includes('ˈhæp.i'), 'front has word+pos+ipa');
assert(me.model === 'Basic' && me.deck === SETTINGS.deck, 'meaning uses Basic model + single deck');

// ---- synonyms + antonyms go to synonym deck ----
notes = buildNotesForItems([
  { kind: 'synonym', text: 'cheerful', tags:['glad'], word: 'happy' },
  { kind: 'antonym', text: 'sad', word: 'happy' }
]);
assert(notes.length === 2, 'synonyms and antonyms are separate notes');
assert(notes.every(n => n.deck === SETTINGS.deck), 'both use the single deck');

// ---- phrases: one reversible card per phrase ----
notes = buildNotesForItems([
  { kind: 'phrase', text: 'hello there', extra: '¡hola!', word: 'hello', langs: { codes:['en','es'], names:['english','spanish'], label:'english → spanish' } },
  { kind: 'phrase', text: 'to say hello to sb', extra: 'saludar a algn / dar los buenos días a algn', word: 'hello', langs: null }
]);
assert(notes.length === 2, 'each phrase is its own note (no grouping)');
const ph = notes[0];
assert(ph.kind === 'phrase' && ph.model === 'Basic (and reversed card)' && ph.deck === SETTINGS.deck, 'phrase: reversed model, single deck');
assert(ph.front.includes('<b>hello</b> there') && !ph.front.includes('<b>hello there</b>'), 'phrase: headword bolded, not the whole phrase');
assert(ph.back.includes('¡hola!') && ph.back.includes('english → spanish'), 'phrase: back has translation + lang footer');
assert(ph.tags.includes('type:phrase') && ph.tags.includes('lang:en') && ph.tags.includes('lang:es'), 'phrase: type+lang tags');
const ph2 = notes[1];
assert(ph2.front.includes('say <b>hello</b> to sb'), 'phrase: bold inside inflected phrase');
// phrase without translation -> empty back
notes = buildNotesForItems([{ kind: 'phrase', text: 'hello there', extra: '', word: 'hello' }]);
assert(notes[0].back === '', 'phrase: empty back when no translation line');

// ---- generic word card ----
notes = buildNotesForItems([{ kind: 'word', text: 'serendipity' }]);
assert(notes.length === 1 && notes[0].front.includes('serendipity') && notes[0].back === '', 'word card: front=word, empty back');

// ---- XSS safety ----
notes = buildNotesForItems([{ kind: 'meaning', text: '<img src=x onerror=alert(1)>', word: '<script>x</script>' }]);
assert(!notes[0].back.includes('<img') && !notes[0].front.includes('<script'), 'site content is HTML-escaped');

// ---- pronunciation toggle ----
SETTINGS.includePronunciation = false;
notes = buildNotesForItems([{ kind: 'meaning', text: 'x', word: 'w', ipa: 'ipa' }]);
assert(!notes[0].front.includes('ipa'), 'ipa omitted when disabled');
SETTINGS.typeTags = false; SETTINGS.langTags = false;
notes = buildNotesForItems([{ kind: 'meaning', text: 'x', word: 'w' }]);
assert(notes[0].tags.length === 1 && notes[0].tags[0] === 'lang-queries', 'type/lang tags omit cleanly when disabled');
SETTINGS.typeTags = true; SETTINGS.langTags = true;

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
