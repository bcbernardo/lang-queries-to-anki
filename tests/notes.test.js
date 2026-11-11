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
  { kind: 'translation', text: 'hola', tags: ['colloquial'], word: 'hello', langs: { src:'english', dst:'spanish', tag:'en-es', label:'english → spanish' } },
  { kind: 'translation', text: 'buenos días', tags: ['Politeness formula'], word: 'hello', langs: null },
  { kind: 'example', text: 'She said {{c1::hello}} and smiled at me.', extra: 'Ella dijo hola y me sonrió.', word: 'hello' }
];
let notes = buildNotesForItems(items);
assert(notes.length === 2, `grouped into 2 notes (got ${notes.length})`);
const tr = notes.find(n => n.kind === 'translation');
assert(!!tr, 'translation note present');
assert(tr.deck === SETTINGS.decks.translation, 'translation deck mapped');
assert(tr.model === 'Basic (and reversed card)', 'reversed model by default');
assert(tr.front.includes('<b>hello</b>'.replace(/<\/?b>/g,'')) || tr.front.includes('hello'), 'front contains word');
assert(tr.back.includes('hola') && tr.back.includes('buenos días') && tr.back.includes('<ul'), 'back lists both translations');
assert(tr.back.includes('english → spanish'), 'back shows lang pair');
assert(tr.tags.includes('linguee') && tr.tags.includes('lqa:translation') && tr.tags.includes('lqa:en-es') && tr.tags.includes('lang-queries'), 'tags: site+kind+lang+user');

const cl = notes.find(n => n.kind === 'cloze');
assert(!!cl && cl.deck === SETTINGS.decks.cloze && cl.model === 'Cloze', 'cloze note mapped to Cloze model/deck');
assert(cl.text === 'She said {{c1::hello}} and smiled at me.', 'cloze text preserved');
assert(cl.extra.includes('<b>hello</b>') && cl.extra.includes('sonrió'), 'cloze extra has word + parallel sentence');

// ---- Cambridge-style: meanings grouped, pos/ipa on front ----
notes = buildNotesForItems([
  { kind: 'meaning', text: 'feeling pleasure', word: 'happy', pos: 'adjective', ipa: 'ˈhæp.i' },
  { kind: 'meaning', text: 'willing to do something', word: 'happy' }
]);
const me = notes.find(n => n.kind === 'meaning');
assert(notes.length === 1 && !!me, 'meanings grouped into one note');
assert(me.front.includes('happy') && me.front.includes('adjective') && me.front.includes('ˈhæp.i'), 'front has word+pos+ipa');
assert(me.model === 'Basic' && me.deck === SETTINGS.decks.meaning, 'meaning uses Basic model');

// ---- synonyms + antonyms go to synonym deck ----
notes = buildNotesForItems([
  { kind: 'synonym', text: 'cheerful', tags:['glad'], word: 'happy' },
  { kind: 'antonym', text: 'sad', word: 'happy' }
]);
assert(notes.length === 2, 'synonyms and antonyms are separate notes');
assert(notes.every(n => n.deck === SETTINGS.decks.synonym), 'both use the synonym deck');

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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
