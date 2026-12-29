const fs = require('fs');
const root = '/home/bcbernardo/Nextcloud/Projetos/pessoais/lang-queries-to-anki';
let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log('ok  -', msg); } else { fail++; console.error('FAIL:', msg); } };

const src = fs.readFileSync(root + '/background/service-worker.js', 'utf8');
// extract the pure parts: FIELD_CACHE, modelFieldNames, mapFields with stubbed ankiInvoke
const fieldCacheCode = src.slice(src.indexOf('const FIELD_CACHE'), src.indexOf('async function addNotes'));
const mapFieldsFn = src.slice(src.indexOf('async function mapFields'), src.indexOf('async function addNotes'));

const fakeFields = {
  'Basic': ['Front', 'Back'],
  'Basic (and reversed card)': ['Front', 'Back'],
  'Cloze': ['Text', 'Extra', 'Back Extra'],
  'Custom Vocab': ['Word', 'Definition', 'Example']
};
const ankiInvoke = async (action, params) => {
  if (action === 'modelFieldNames') {
    if (!(params.modelName in fakeFields)) throw new Error('model was not found');
    return fakeFields[params.modelName];
  }
  throw new Error('unexpected action ' + action);
};
const FIELD_CACHE = new Map();
eval(src.slice(src.indexOf('async function modelFieldNames'), src.indexOf('async function addNotes')));

(async () => {
  let f = await mapFields({ kind: 'meaning', model: 'Basic', front: 'W', back: 'B' });
  assert(f.Front === 'W' && f.Back === 'B', 'Basic: named Front/Back');

  f = await mapFields({ kind: 'translation', model: 'Basic (and reversed card)', front: 'W', back: 'B' });
  assert(f.Front === 'W' && f.Back === 'B', 'reversed model: same named fields');

  f = await mapFields({ kind: 'cloze', model: 'Cloze', text: 'T', extra: 'E' });
  assert(f.Text === 'T' && f.Extra === 'E', 'Cloze: Text/Extra by name');

  // custom model with unknown field names -> positional
  f = await mapFields({ kind: 'meaning', model: 'Custom Vocab', front: 'W', back: 'B' });
  assert(f.Word === 'W' && f.Definition === 'B', 'custom model: positional fallback');

  // custom model that looks cloze-ish
  f = await mapFields({ kind: 'cloze', model: 'Custom Vocab', text: 'T', extra: 'E' });
  assert(f.Word === 'T' && f.Definition === 'E', 'custom model cloze: positional');

  // introduction field, wherever it is
  fakeFields['Cloze intro'] = ['Text', 'Introduction', 'Back Extra'];
  f = await mapFields({ kind: 'cloze', model: 'Cloze intro', text: 'T', extra: 'E', intro: 'I' });
  assert(f.Text === 'T' && f.Introduction === 'I' && f['Back Extra'] === 'E', 'cloze: introduction field');
  fakeFields['Omissão'] = ['Introdução', 'Texto', 'Verso Extra'];
  f = await mapFields({ kind: 'cloze', model: 'Omissão', text: 'T', extra: 'E', intro: 'I' });
  assert(f['Introdução'] === 'I' && f.Texto === 'T' && f['Verso Extra'] === 'E', 'cloze: introduction as first field, in Portuguese');
  f = await mapFields({ kind: 'cloze', model: 'Cloze', text: 'T', extra: 'E', intro: 'I' });
  assert(f.Text === 'T' && f.Extra === 'I<br>E', 'cloze: no introduction field, goes to the extra one');

  // single-field model must not crash
  fakeFields['Tiny'] = ['Only'];
  f = await mapFields({ kind: 'meaning', model: 'Tiny', front: 'W', back: 'B' });
  assert(f.Only === 'W' && Object.keys(f).length === 1, 'single-field model: front only, no crash');

  // unknown model raises
  let threw = false;
  try { await mapFields({ kind: 'meaning', model: 'Nope', front: 'W', back: 'B' }); }
  catch { threw = true; }
  assert(threw, 'unknown model -> error (surfaced per-note)');

  // field cache is actually used (2nd call for Basic does not hit ankiInvoke)
  let calls = 0;
  const orig = fakeFields['Basic'];
  Object.defineProperty(fakeFields, 'Basic', { get() { calls++; return orig; } });
  await mapFields({ kind: 'meaning', model: 'Basic', front: 'a', back: 'b' });
  assert(calls === 0, 'modelFieldNames cached per model');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
