const fs = require('fs');
const { JSDOM } = require('jsdom');
const root = '/home/bcbernardo/Nextcloud/Projetos/pessoais/lang-queries-to-anki';
let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log('ok  -', msg); } else { fail++; console.error('FAIL:', msg); } };

const html = `
<html><body>
<input id="queryinput" value="hello">
<div id="dictionary"><div class="exact"><div class="lemma">
  <div class="lemma_desc"><h2 class="line"><a class="dictLink" href="#">hello!</a></h2></div>
  <div class="lemma_content">
    <div class="translation"><a class="dictLink" href="#">hola</a><span class="tag_c">colloquial</span></div>
    <div class="translation"><a class="dictLink" href="#">buenos días</a></div>
  </div>
</div></div></div>
<div id="translate"><div class="example">
  <div class="text">She said <b>hello</b> and smiled.</div>
  <div class="text">Ella dijo hola y me sonrió.</div>
</div></div>
<p id="para">An unrelated paragraph with interesting words in it for selection testing.</p>
</body></html>`;

const dom = new JSDOM(html, { url: 'https://www.linguee.com/english-spanish/search?query=hello', pretendToBeVisual: true, runScripts: 'dangerously' });
const win = dom.window; const doc = win.document;

// ---- chrome stubs -------------------------------------------------
let sentMessages = [];
const messageListeners = [];
win.chrome = {
  storage: {
    sync: { get: async () => ({}), set: async () => {} },
    onChanged: { addListener: () => {} }
  },
  runtime: {
    sendMessage: (msg, cb) => {
      if (msg.type === 'lqa:findAdded') { setTimeout(() => cb({ ok: true, added: [] }), 0); return; }
      sentMessages.push(msg);
      setTimeout(() => cb({ ok: true, results: (msg.notes || []).map((n) => ({ ok: true, noteId: 1234, label: n.label })) }), 0);
    },
    onMessage: { addListener: (fn) => messageListeners.push(fn) }
  }
};

// ---- load content scripts -----------------------------------------
const read = (p) => fs.readFileSync(root + '/' + p, 'utf8');
win.eval(read('common/defaults.js'));
win.eval(read('content/adapters.js'));
win.eval(read('content/main.js'));

(async () => {
  await new Promise((r) => setTimeout(r, 50)); // let async boot finish

  // 1. badges decorated
  const badges = doc.querySelectorAll('.lqa-badge');
  assert(badges.length === 4, `badges injected (got ${badges.length}: 2 translations + 1 example in both languages)`);
  assert(doc.querySelectorAll('.translation > .lqa-badge, .translation a + .lqa-badge').length >= 1, 'badge placed inside/next to translation');

  // 2. launcher + tray exist and tray opens on staging
  const launcher = doc.querySelector('.lqa-launcher');
  assert(!!launcher, 'launcher rendered');
  assert(doc.querySelector('.lqa-tray').hidden === true, 'tray starts hidden');

  // …and really are hidden, with the stylesheet applied
  const style = doc.createElement('style');
  style.textContent = read('content/content.css');
  doc.head.appendChild(style);
  const tray = doc.querySelector('.lqa-tray');
  const visible = (el) => win.getComputedStyle(el).display !== 'none';
  assert(!visible(tray) && !visible(doc.querySelector('.lqa-toolbar')), 'tray and selection toolbar not displayed at first');
  launcher.click();
  assert(visible(tray), 'launcher shows the tray');
  launcher.click();
  assert(!visible(tray), 'launcher hides the tray');
  launcher.click();
  doc.querySelector('.lqa-tray-close').click();
  assert(!visible(tray), 'X hides the tray');

  // 3. stage a translation by clicking its badge
  badges[0].dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  assert(badges[0].classList.contains('lqa-on'), 'badge marked as staged');
  assert(doc.querySelector('.lqa-tray').hidden === false, 'tray opened on stage');
  assert(doc.querySelector('.lqa-count').textContent === '1', 'count badge = 1');
  assert(doc.querySelector('.lqa-items').textContent.includes('hola'), 'tray lists staged item');

  // 4. stage the example too
  badges[2].dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  assert(doc.querySelector('.lqa-count').textContent === '2', 'count badge = 2');

  // 5. clicking the same badge again unstages
  badges[0].dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  assert(!badges[0].classList.contains('lqa-on') && doc.querySelector('.lqa-count').textContent === '1', 'toggle off works');
  badges[0].dispatchEvent(new win.MouseEvent('click', { bubbles: true })); // re-stage

  // 6. remove one via tray × button
  doc.querySelector('.lqa-item-rm').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  assert(doc.querySelector('.lqa-count').textContent === '1', 'remove via tray works (example removed, translation remains)');
  assert([...doc.querySelectorAll('.lqa-item-kind')].every(k => k.textContent === 'translation'), 'remaining item is the translation');

  // 7. add to anki -> correct message through the bridge
  doc.querySelector('.lqa-add').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 30));
  assert(sentMessages.length === 1, 'one lqa:addNotes message sent');
  const notes = sentMessages[0].notes;
  assert(notes.length === 1, `payload has 1 note after removal (got ${notes.length})`);
  const trNote = notes.find((n) => n.kind === 'translation');
  assert(!!trNote && trNote.front.includes('hello') && trNote.back.includes('hola'), 'translation note fields');

  // 8. tray cleared after successful add
  await new Promise((r) => setTimeout(r, 30));
  assert(doc.querySelector('.lqa-count').hidden === true, 'tray cleared after success');
  assert(doc.querySelector('.lqa-toast-success, .lqa-toast-info'), 'success toast shown');

  // 9. selection flow: select "interesting words" and trigger context-menu message
  const para = doc.getElementById('para');
  const sel = doc.getSelection();
  const range = doc.createRange();
  // select the words "interesting words"
  const textNode = para.firstChild;
  const full = textNode.textContent;
  const startIdx = full.indexOf('interesting');
  range.setStart(textNode, startIdx);
  range.setEnd(textNode, startIdx + 'interesting words'.length);
  sel.removeAllRanges();
  sel.addRange(range);
  assert(sel.toString() === 'interesting words', 'selection made');

  let responded = null;
  for (const listener of messageListeners) listener({ type: 'lqa:selectionMenu', card: 'cloze' }, {}, (r) => (responded = r));
  assert(responded && responded.ok === true, 'selectionMenu message handled');
  assert(doc.querySelector('.lqa-toolbar').hidden === false, 'toolbar shown after context menu');

  // 10. click the Cloze button -> sentence-based cloze staged
  const clozeBtn = [...doc.querySelectorAll('.lqa-tb-btn')].find((b) => b.textContent.includes('Cloze'));
  clozeBtn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  assert(doc.querySelector('.lqa-count').textContent === '1', 'cloze from selection staged');
  sentMessages = [];
  doc.querySelector('.lqa-add').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 30));
  const selNote = sentMessages[0] && sentMessages[0].notes[0];
  assert(!!selNote && selNote.kind === 'cloze' && selNote.text.includes('{{c1::interesting words}}'), 'selection cloze note built: ' + (selNote && selNote.text));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('CRASH:', e); process.exit(1); });
