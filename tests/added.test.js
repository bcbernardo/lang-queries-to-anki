// "Already in Anki" marks: real service worker + real content script, with
// several browser profiles (separate storage) sharing one fake Anki.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log('ok  -', msg); } else { fail++; console.error('FAIL:', msg); } };
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));

const anki = { online: true, nextId: 1000, notes: new Map(), edited: new Set(), fetched: 0 };
async function fakeFetch(_url, { body }) {
  if (!anki.online) throw new Error('ECONNREFUSED');
  const { action, params } = JSON.parse(body);
  const run = {
    createDeck: () => 1,
    modelFieldNames: () => (params.modelName === 'Cloze' ? ['Text', 'Extra'] : ['Front', 'Back']),
    addNote: () => { if (anki.reject && anki.reject.test(JSON.stringify(params.note.fields))) throw new Error('cannot <b>create</b> note'); anki.notes.set(++anki.nextId, params.note.fields); return anki.nextId; },
    findNotes: () => {
      if (!params.query.startsWith('"deck:Language Learning"')) throw new Error('bad query ' + params.query);
      return [...anki.notes.keys()].filter((id) => !/edited:\d+$/.test(params.query) || anki.edited.has(id));
    },
    notesInfo: () => params.notes.map((id) => {
      anki.fetched++;
      const f = anki.notes.get(id);
      return f ? { noteId: id, fields: Object.fromEntries(Object.entries(f).map(([k, value], order) => [k, { value, order }])) } : {};
    })
  }[action];
  let result = null, error = null;
  try { result = run(); } catch (e) { error = e.message; }
  return { ok: true, json: async () => ({ result, error }) };
}

function newProfile(sync = {}) {
  const local = {};
  let handler;
  const noop = { addListener() {} };
  const menu = { onSite: false, visible: true };
  const ctx = vm.createContext({
    console, URL, setTimeout, fetch: fakeFetch,
    chrome: {
      storage: {
        sync: { get: async () => sync },
        local: { get: async (k) => (k in local ? { [k]: JSON.parse(local[k]) } : {}), set: async (o) => { for (const k in o) local[k] = JSON.stringify(o[k]); } }
      },
      runtime: { getManifest: () => JSON.parse(read('manifest.json')), onInstalled: noop, onMessage: { addListener: (f) => (handler = f) } },
      contextMenus: { onClicked: noop, update: (id, props, cb) => { if (id === 'lqa-root') Object.assign(menu, props); cb(); } },
      tabs: {
        query: async (q) => { if (!q.url.includes('*://*.thesaurus.com/*')) throw new Error('bad query'); return menu.onSite ? [{ id: 1 }] : []; },
        onActivated: { addListener: (f) => (menu.tabChanged = f) },
        onUpdated: noop
      },
      windows: { onFocusChanged: noop }
    }
  });
  ctx.self = ctx;
  ctx.importScripts = () => vm.runInContext(read('common/defaults.js'), ctx);
  vm.runInContext(read('background/service-worker.js'), ctx);
  return { menu, sync, send: (msg, cb) => handler(JSON.parse(JSON.stringify(msg)), {}, cb) };
}

const HTML = `<html><body><input id="queryinput" value="hello">
<div class="translation" id="t1"><a class="dictLink">hola</a><span class="tag_c">colloquial</span></div>
<div class="translation" id="t2"><a class="dictLink">buenos días &amp; «co»</a></div>
<div class="example_lines"><span class="example" id="p1"><a class="dictLink">say hello to sb</a><span class="tag_line"><span class="line">saludar a algn</span></span></span></div>
<div class="example"><div class="text" id="e1">She said "<b>hello</b>" &amp; didn't smile.</div><div class="text">Ella dijo hola.</div></div>
</body></html>`;

async function openPage(profile, url = 'https://www.linguee.com/english-spanish/search?query=hello', html = HTML) {
  const win = new JSDOM(html, { url, pretendToBeVisual: true, runScripts: 'dangerously' }).window;
  win.chrome = {
    storage: { sync: { get: async () => profile.sync }, onChanged: { addListener() {} } },
    runtime: { sendMessage: profile.send, onMessage: { addListener() {} } }
  };
  ['common/defaults.js', 'content/adapters.js', 'content/main.js'].forEach((f) => win.eval(read(f)));
  await wait();
  const badge = (id) => win.document.querySelector('#' + id + ' .lqa-badge');
  return {
    win, badge,
    marks: () => [...win.document.querySelectorAll('.lqa-badge.lqa-added')].map((b) => b.parentElement.id).join(),
    click: (id, shiftKey = false) => badge(id).dispatchEvent(new win.MouseEvent('click', { bubbles: true, shiftKey })),
    count: () => Number(win.document.querySelector('.lqa-count').textContent),
    add: async () => { win.document.querySelector('.lqa-add').click(); await wait(); }
  };
}

(async () => {
  const A = newProfile();
  const B = newProfile();
  A.menu.onSite = true;
  await A.menu.tabChanged();
  assert(A.menu.visible === false, 'context menu entry hidden on a supported site');
  A.menu.onSite = false;
  await A.menu.tabChanged();
  assert(A.menu.visible === true, 'and shown elsewhere');
  const idle = await openPage(B); // open in profile B before anything is added
  let page = await openPage(A);
  assert(page.marks() === '', 'nothing marked at first');

  page.click('t1'); page.click('p1'); page.click('e1');
  await page.add();
  assert(anki.notes.size === 3, '3 cards added');
  assert(page.marks() === 't1,p1,e1', 'marked right after adding: ' + page.marks());
  assert(![...anki.notes.values()].some((f) => JSON.stringify(f).includes('data-lqa-key')), 'unedited cards carry no extra marker');

  page.click('t1');
  assert(page.count() === 0, 'click on an added result does not stage it');
  page.click('t1', true);
  assert(page.count() === 1, 'Shift+click stages it anyway');

  assert((await openPage(A)).marks() === 't1,p1,e1', 'marks survive a new session');
  assert((await openPage(B)).marks() === 't1,p1,e1', 'marks appear in another profile');
  idle.win.dispatchEvent(new idle.win.Event('focus'));
  await wait(250);
  assert(idle.marks() === 't1,p1,e1', 'page already open in another profile updates on focus');
  assert((await openPage(newProfile())).marks() === 't1,p1,e1', 'marks appear in a brand-new profile');

  const fetchedBefore = anki.fetched;
  await openPage(A);
  assert(anki.fetched === fetchedBefore, 'known notes are not fetched again');

  assert((await openPage(A, 'https://www.linguee.com/english-portuguese/search?query=hello')).marks() === 'e1',
    'same words in another language pair are not marked');

  anki.online = false;
  assert((await openPage(B)).marks() === 't1,p1,e1', 'cached marks while Anki is closed');
  anki.online = true;

  // text edited in the tray before sending is still recognised
  page = await openPage(A);
  page.click('t2');
  const span = page.win.document.querySelector('.lqa-item-text');
  span.textContent = 'something else';
  span.dispatchEvent(new page.win.FocusEvent('blur'));
  await page.add();
  assert([...anki.notes.values()].pop().Back.includes('something else'), 'edited text was sent');
  assert((await openPage(B)).marks() === 't1,t2,p1,e1', 'edited card still marks its source result');

  // the page's own keyboard shortcuts do not see what is typed in the tray
  page = await openPage(A);
  page.click('t1', true);
  let seen = 0;
  for (const type of ['keydown', 'keypress', 'keyup']) {
    page.win.document.addEventListener(type, () => seen++, true);
    page.win.document.addEventListener(type, () => seen++);
  }
  const field = page.win.document.querySelector('.lqa-item-text');
  field.tabIndex = 0; // jsdom cannot focus contenteditable elements
  const press = (el, key) => ['keydown', 'keypress', 'keyup']
    .map((type) => el.dispatchEvent(new page.win.KeyboardEvent(type, { key, bubbles: true, cancelable: true }))).every(Boolean);
  field.dispatchEvent(new page.win.MouseEvent('dblclick', { bubbles: true }));
  assert(press(field, '[') && press(field, ']') && seen === 0, 'keys typed in the tray are hidden from the page, but still typed');
  field.textContent = 'edited';
  press(field, 'Enter');
  assert(!field.isConnected && page.win.document.querySelector('.lqa-item-text').textContent === 'edited', 'Enter still saves the edit');
  seen = 0;
  press(page.win.document.body, '[');
  assert(seen === 6, 'keys outside the tray reach the page as usual');

  // special characters: readable in the tray, escaped exactly once in Anki
  page = await openPage(newProfile());
  page.click('e1', true);
  const sentence = () => page.win.document.querySelector('.lqa-item-text');
  assert(sentence().textContent === `She said "[hello]" & didn't smile.`, 'tray shows quotes as such: ' + sentence().textContent);
  assert(!/&(quot|amp|#39);/.test(page.badge('e1').title), 'and so does the button title');
  const sent = [];
  const send = page.win.chrome.runtime.sendMessage;
  page.win.chrome.runtime.sendMessage = (msg, cb) => (msg.notes ? (sent.push(...msg.notes), cb({ ok: false, error: 'x' })) : send(msg, cb));
  await page.add();
  sentence().dispatchEvent(new page.win.FocusEvent('blur')); // saved unchanged
  await page.add();
  assert(sent[0].text === 'She said &quot;{{c1::hello}}&quot; &amp; didn&#39;t smile.' && sent[1].text === sent[0].text, 'saving without changes keeps the card as is');
  sentence().textContent = '"A" <b> & [c]';
  sentence().dispatchEvent(new page.win.FocusEvent('blur'));
  await page.add();
  assert(sent[2].text === '&quot;A&quot; &lt;b&gt; &amp; {{c1::c}}', 'edited text is escaped too');

  // deletion / edit in Anki
  anki.notes.delete([...anki.notes].find(([, f]) => f.Text)[0]);
  const [phraseId, phrase] = [...anki.notes].find(([, f]) => /say/.test(f.Front || ''));
  phrase.Front = '<div class="lqa-word">other</div>';
  anki.edited.add(phraseId);
  const after = (await openPage(B)).marks();
  assert(after === 't1,t2', 'deleted and changed cards lose their marks: ' + after);

  // Always staged first, even with the removed "quick mode" still stored;
  // Anki failure must not mark; double click on Add adds once
  const Q = newProfile({ immediateAdd: true });
  anki.notes.clear();
  page = await openPage(Q);
  const asksOnClose = () => !page.win.dispatchEvent(new page.win.Event('beforeunload', { cancelable: true }));
  assert(!asksOnClose(), 'closing without staged cards does not ask');
  page.click('t1');
  await wait();
  assert(anki.notes.size === 0 && page.count() === 1, 'click only stages, nothing is sent');
  assert(asksOnClose(), 'closing with staged cards asks for confirmation');
  anki.online = false;
  await page.add();
  assert(page.marks() === '' && page.count() === 1 && asksOnClose(), 'failed add is not marked and stays staged');
  anki.online = true;
  page.win.document.querySelector('.lqa-add').click();
  await page.add();
  assert(anki.notes.size === 1 && page.marks() === 't1', 'double click on Add adds one card');
  assert(!asksOnClose(), 'closing after adding does not ask');

  // Partial failure: only the failed cards stay staged, with their error
  anki.notes.clear();
  page = await openPage(A);
  const failed = () => [...page.win.document.querySelectorAll('.lqa-item-failed')];
  page.click('t1'); page.click('t2'); page.click('p1'); page.click('e1');
  anki.reject = /hola/; // the card grouping t1 and t2, and the example
  await page.add();
  assert(anki.notes.size === 1 && page.marks() === 'p1', 'partial failure: the good card is added');
  assert(page.count() === 3 && failed().length === 3, 'failed cards stay staged, in red');
  assert(failed().every((li) => li.querySelector('.lqa-item-error').textContent === 'Not added: cannot <b>create</b> note'), 'each with its error message, escaped');
  assert(!page.win.document.querySelector('.lqa-tray').hidden, 'tray is open to show it');
  anki.reject = null;
  page.click('t1'); page.click('t1');
  assert(failed().length === 2, 'staging again clears the old error');
  await page.add();
  assert(anki.notes.size === 3 && page.count() === 0 && page.marks() === 't1,t2,p1,e1', 'retry adds them and empties the tray');

  // the extension was reloaded under an open page
  anki.notes.clear();
  page = await openPage(A);
  page.click('t1');
  page.win.chrome.runtime.sendMessage = () => { throw new Error('Extension context invalidated.'); };
  await page.add();
  assert(failed().length === 1 && /reload this page/.test(failed()[0].textContent) && !page.win.document.querySelector('.lqa-add').disabled, 'stale page: error shown, not stuck sending');

  // direction chosen in the tray, shared by the results of one card
  anki.notes.clear();
  page = await openPage(newProfile());
  const pick = (i, d) => page.win.document.querySelectorAll('.lqa-item')[i].querySelector('.lqa-dir-' + d).click();
  const picked = () => [...page.win.document.querySelectorAll('.lqa-dir[aria-pressed="true"]')].map((b) => b.className.split('lqa-dir-')[1]).join();
  page.click('t1'); page.click('p1'); page.click('e1');
  assert(picked() === 'both,both', 'direction offered for translation and phrase, not for examples');
  pick(0, 'reverse');
  assert(picked() === 'reverse,both', 'direction changed for one card only');
  page.click('t2');
  assert(picked() === 'reverse,both,reverse', 'a result joining a card takes its direction');
  pick(3, 'forward');
  assert(picked() === 'forward,both,forward', 'and changing it changes the whole card');
  pick(0, 'reverse');
  await page.add();
  const reversed = [...anki.notes.values()].find((f) => (f.Front || '').includes('hola'));
  assert(anki.notes.size === 3 && reversed.Front.includes('buenos días') && reversed.Back.includes('hello'), 'reverse card sent');
  assert(page.marks() === 't1,t2,p1,e1', 'and its results are marked');

  // Cambridge meanings under different headwords, grouped into one card
  anki.notes.clear();
  const camUrl = 'https://dictionary.cambridge.org/dictionary/english/happy';
  const cam = `<html><body><div class="entry"><span class="hw">happy</span><div class="def-block"><div class="def" id="m1">feeling pleasure</div></div></div>
    <div class="entry"><span class="hw">happy hour</span><div class="def-block"><div class="def" id="m2">a time of cheap drinks</div></div></div></body></html>`;
  page = await openPage(A, camUrl, cam);
  page.click('m1'); page.click('m2');
  await page.add();
  assert((await openPage(B, camUrl, cam)).marks() === 'm1,m2', 'every meaning in a grouped card is marked');

  // Thesaurus.com: buttons inside the word chips, which are links
  anki.notes.clear();
  const thUrl = 'https://www.thesaurus.com/browse/happy';
  const th = `<html><body><h1>happy</h1><div class="definition" id="h1">in high spirits</div><div><b>Synonyms</b>
    <a class="synonym-antonym-word-chip" id="h2" href="/browse/glad">glad</a></div><p class="txt-example" id="h3">A <strong>happy</strong> dream.</p></body></html>`;
  page = await openPage(A, thUrl, th);
  let followed = 0;
  page.win.document.addEventListener('click', () => followed++);
  page.click('h1'); page.click('h2'); page.click('h3');
  assert(/^→←⇄ happy → synonym$/.test(page.win.document.querySelectorAll('.lqa-item-dir')[1].textContent), 'direction offered for synonyms');
  assert(page.badge('h2').parentElement.lastChild === page.badge('h2') && page.count() === 3 && followed === 0, 'chip button comes after the word and does not follow the link');
  await page.add();
  assert(anki.notes.size === 3 && [...anki.notes.values()].some((f) => (f.Extra || '').startsWith('in high spirits<br>')), 'definition, synonym and example become 3 cards');
  await wait(900); // rescan: our buttons must not change the texts read
  assert(page.win.document.querySelectorAll('.lqa-badge').length === 3, 'thesaurus: rescan adds no second badge');
  assert((await openPage(B, thUrl, th)).marks() === 'h1,h2,h3', 'and all are marked');

  // Linguee "Examples" section and external sources
  anki.notes.clear();
  const tbUrl = 'https://www.linguee.com.br/portugues-ingles/search?source=auto&query=touch+base';
  const tb = `<html><body><input id="queryinput" value="touch base">
    <div class="translation" id="x0"><a class="dictLink">contatar</a></div>
    <div class="example_lines inexact"><h2 class="lemma_desc"><a class="dictLink">touch base with sb.</a></h2>
      <span id="x1"><a class="dictLink">falar com alguém</a></span></div>
    <div id="result_container"><table><tr><td id="x2">We will <b>touch base</b> with you.</td><td id="x3">[...] Entraremos em breve.</td></tr></table></div></body></html>`;
  page = await openPage(A, tbUrl, tb);
  page.click('x0'); page.click('x1'); page.click('x2');
  await page.add();
  assert(anki.notes.size === 3, 'translation, Examples entry and external sentence become 3 cards');
  page.click('x3');
  await page.add();
  const redItem = () => page.win.document.querySelector('.lqa-item-failed');
  assert(anki.notes.size === 3 && /no word to hide/.test(redItem().textContent), 'sentence without a cloze is not sent, and says why');
  const edit = page.win.document.querySelector('.lqa-item-text');
  edit.textContent = '[...] Entraremos em [breve].';
  edit.dispatchEvent(new page.win.FocusEvent('blur'));
  const intro = page.win.document.querySelector('.lqa-intro-text');
  assert(intro.textContent === 'touch base', 'introduction shown in the tray');
  intro.textContent = 'soon';
  intro.dispatchEvent(new page.win.FocusEvent('blur'));
  await page.add();
  assert([...anki.notes.values()].pop().Extra.startsWith('soon<br>'), 'and can be edited there');
  assert([...anki.notes.values()].pop().Text === '[...] Entraremos em {{c1::breve}}.', 'brackets set the cloze, the ellipsis stays');
  page = await openPage(B, tbUrl, tb);
  assert(page.marks() === 'x0,x1,x2,x3', 'and all are marked: ' + page.marks());
  await wait(900); // our own badges trigger a rescan
  assert(page.win.document.querySelectorAll('.lqa-badge').length === 4, 'rescan adds no second badge');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('CRASH:', e); process.exit(1); });
