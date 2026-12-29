const fs = require('fs');
const { JSDOM } = require('jsdom');
const root = '/home/bcbernardo/Nextcloud/Projetos/pessoais/lang-queries-to-anki';
let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log('ok  -', msg); } else { fail++; console.error('FAIL:', msg); } };

// live helper code from main.js
const src = fs.readFileSync(root + '/content/main.js', 'utf8');
eval(src.slice(src.indexOf('function escapeHtml'), src.indexOf('const HELPERS')));
const HELPERS = { cleanText, findWordIn, buildCloze, clozeSpans };

// adapters (they register on globalThis)
eval(fs.readFileSync(root + '/content/adapters.js', 'utf8'));
const ADAPTERS = globalThis.LQA_ADAPTERS;
assert(ADAPTERS.length === 3, 'three adapters registered');

function run(id, html, url) {
  const dom = new JSDOM(html, { url });
  const adapter = ADAPTERS.find(a => a.matches(dom.window.location));
  assert(!!adapter, `${id}: adapter matched ${dom.window.location.hostname}`);
  return { info: adapter.scan(dom.window.document, HELPERS), doc: dom.window.document };
}

/* ------------------------------- Linguee ------------------------------- */
const lingueeHtml = `
<html><body>
<input id="queryinput" value="hello">
<div id="dictionary">
  <div class="exact">
    <div class="lemma">
      <div class="lemma_desc"><h2 class="line"><a class="dictLink" href="#">hello!</a></h2></div>
      <div class="lemma_content">
        <div class="translation"><a class="dictLink" href="#">hola</a>
          <span class="tag_c">colloquial</span><span class="tag_w">usu. plural</span></div>
        <div class="translation"><a class="dictLink" href="#">buenos días</a>
          <span class="lemma_field">Politeness formula</span></div>
        <div class="translation"><a class="dictLink" href="#">hola</a></div> <!-- duplicate -->
        <div class="example_lines">
          <span class="example">
            <a class="dictLink" href="/english-spanish/translation/hello+there.html"><b>hello</b> there</a>
            <span class="tag_lines"><span class="tag_line"><span class="line">¡hola!</span></span></span>
          </span>
          <span class="example">
            <a class="dictLink" href="/english-spanish/translation/to+say+hello+to+sb.html">to say <b>hello</b> to sb</a>
            <span class="tag_lines">
              <span class="tag_line"><span class="line">saludar a algn</span></span>
              <span class="tag_line"><span class="line">dar los buenos días a algn</span></span>
            </span>
          </span>
          <span class="example">
            <a class="dictLink" href="/english-spanish/translation/hello+there.html"><b>hello</b> there</a>
            <span class="tag_lines"><span class="tag_line"><span class="line">¡hola!</span></span></span>
          </span> <!-- duplicate phrase -->
        </div>
      </div>
    </div>
  </div>
  <div class="inexact"><div class="translation"><a class="dictLink" href="#">saludo</a></div></div>
</div>
<div id="translate">
  <div class="example">
    <div class="text">She said <b>hello</b> and smiled at me.</div>
    <div class="text">Ella dijo hola y me sonrió.</div>
  </div>
</div>
</body></html>`;
{
  const { info } = run('linguee', lingueeHtml, 'https://www.linguee.com/english-spanish/search?query=hello');
  assert(info.word === 'hello', 'linguee: word from #queryinput');
  assert(!!info.langs && info.langs.codes.join(',') === 'en,es', 'linguee: languages en+es');
  assert(info.langs.label === 'english → spanish', 'linguee: label for card footer');
  const translations = info.results.filter(r => r.kind === 'translation');
  assert(translations.length === 3, `linguee: 3 unique translations (got ${translations.length})`);
  assert(translations.every(t => !t.anchor.closest('.lemma_desc')), 'linguee: lemma header not picked as translation');
  const hola = translations.find(t => t.text === 'hola');
  assert(hola && hola.tags.includes('colloquial'), 'linguee: usage tags captured');
  const buenos = translations.find(t => t.text === 'buenos días');
  assert(buenos && buenos.tags.includes('Politeness formula'), 'linguee: subject field captured');
  const examples = info.results.filter(r => r.kind === 'example');
  assert(examples.length === 2, 'linguee: 1 example, both languages');
  assert(examples[1].text === 'Ella dijo {{c1::hola}} y me sonrió.' && examples[1].extra.startsWith('She said'), 'linguee: no highlight in the translation: a listed translation is clozed');
  assert(examples[0].text.includes('{{c1::hello}}'), 'linguee: bold target clozed: ' + examples[0].text);
  assert(examples[0].extra.includes('sonrió'), 'linguee: parallel sentence as extra');

  const phrases = info.results.filter(r => r.kind === 'phrase');
  assert(phrases.length === 2, `linguee: 2 unique phrases (got ${phrases.length})`);
  const there = phrases.find(p => p.text === 'hello there');
  assert(!!there && there.extra === '¡hola!', 'linguee: phrase pair captured');
  const say = phrases.find(p => p.text === 'to say hello to sb');
  assert(!!say && say.extra.includes('saludar a algn') && say.extra.includes('dar los buenos días a algn'), 'linguee: multiple phrase translations joined');
  assert(phrases.every(p => p.word === 'hello' && p.langs && p.langs.codes.join(',') === 'en,es'), 'linguee: phrases carry word + langs');
  assert(phrases.every(p => !p.anchor.closest('.translation') || p.anchor.tagName === 'SPAN'), 'linguee: phrase anchor is the inline span');
}

// "Examples" section + unverified external sources
{
  const html = `<html><body><input id="queryinput" value="touch base">
  <div id="dictionary"><div class="example_lines inexact"><h3>Examples:</h3>
    <div class="lemma singleline"><h2 class="line lemma_desc"><span class="tag_lemma"><a class="dictLink">touch base with sb.</a></span></h2>
      <div class="lemma_content">
        <div class="translation"><span class="tag_trans"><a class="dictLink">conversar com alguém</a><span class="tag_type">v</span></span></div> ·
        <span class="tag_trans"><a class="dictLink">falar com alguém</a></span>
      </div></div>
    <div class="lemma singleline"><h2 class="line lemma_desc"><a class="dictLink">touch base on sth.</a></h2>
      <div class="lemma_content"><div class="translation"><a class="dictLink">falar com alguém</a></div></div></div>
  </div></div>
  <div id="result_container"><table><tbody>
    <tr><td colspan="2">Unverified sources</td></tr>
    <tr id="r1"><td><span class="placeholder_begin">[...]</span><span class="shortened_begin">Hidden <b class="b5">touch</b> text</span> that <span class="shortened_begin2">we</span> <b class="b1">will</b> <b class="b5">touch</b> <b class="b4">base</b> with you. <span class="placeholder_end2">[...]</span><div class="source_url"><a href="#">lawatl.com</a></div></td>
        <td><span class="placeholder_begin2">[...]</span>que <b class="b2">em</b> breve entraremos <b class="b1">em</b> <b class="b4"> contato </b>. <a href="#">lawatl.com</a></td></tr>
    <tr id="r2"><td>Please get in <b>touch</b> with us<span class="shortened_end"> or <b class="b5">call</b> today.</span><span class="placeholder_end">[...]</span></td><td>Entre em contato.</td></tr>
    <tr id="r3"><td>Let's touch base soon.</td><td>Vamos conversar.</td></tr>
  </tbody></table></div></body></html>`;
  const { info } = run('linguee', html, 'https://www.linguee.com.br/portugues-ingles/search?source=auto&query=touch+base');
  assert(info.langs.codes.join() === 'pt,en', 'linguee.com.br: languages from Portuguese names');
  const tr = info.results.filter(r => r.kind === 'translation');
  assert(tr.map(t => t.word + '=' + t.text).join('; ') ===
    'touch base with sb.=conversar com alguém; touch base with sb.=falar com alguém; touch base on sth.=falar com alguém',
    'linguee Examples: each translation carries its own headword');
  assert(tr.every(t => !t.tags.length), 'linguee Examples: translation not repeated as a tag');
  const ex = info.results.filter(r => r.kind === 'example');
  assert(ex.map(e => e.anchor.parentElement.id + e.anchor.cellIndex).join() === 'r10,r11,r20,r21,r30,r31', 'linguee external: both columns of every pair, no headings');
  assert(ex[0].text === '[...] that we will {{c1::touch base}} with you.' && ex[0].extra === 'que em breve entraremos em contato .', 'linguee external: only visible text, strongest highlight clozed: ' + ex[0].text);
  assert(ex[1].text === 'que em breve entraremos em {{c1::contato}} .' && ex[1].extra === '[...] that we will touch base with you.', 'linguee external: right column: ' + ex[1].text);
  assert(ex[2].text === 'Please get in {{c1::touch}} with us [...]' && ex[4].text.includes('{{c1::touch base}}'), 'linguee external: highlighted match, else the query');
  assert(ex[3].text === 'Entre em contato.' && buildCloze('em casa, em paz', 'em', '', 9) === 'em casa, {{c1::em}} paz', 'no guess without a clue; repeated word clozed at its position');
}

// cloze introduction: the equivalent expression in the other column
{
  const html = `<html><body><input id="queryinput" value="touch base">
  <div id="dictionary"><div class="example_lines inexact"><h2 class="lemma_desc"><a class="dictLink">touch base with sb.</a></h2>
      <div class="translation"><a class="dictLink">conversar com alguém</a></div>
      <div class="translation"><a class="dictLink">entrar em contato com alguém</a></div></div>
    <div class="inexact"><div class="translation"><a class="dictLink">toque</a></div></div></div>
  <table id="result_container"><tbody>
    <tr><td>very little time <b class="b2">to</b> <b class="b5">touch</b> <b class="b5">base</b> <b class="b3">with</b> your business</td>
        <td>pouco tempo <b class="b2">para</b> <b class="b3">conversar</b> <b class="b2">com</b> a <b class="b4">razão</b> da sua empresa</td></tr>
    <tr><td>We will <b class="b5">touch</b> <b class="b5">base</b>.</td><td>Vamos entrar <b class="b1">em</b> <b class="b5">contato</b> logo.</td></tr>
    <tr><td>Let us <b class="b5">touch</b> <b class="b5">base</b>.</td><td>Um <b class="b2">toque</b> e <b class="b4">falamos</b>.</td></tr>
    <tr><td>Time to touch base now.</td><td>Hora de agir.</td></tr>
  </tbody></table></body></html>`;
  const { info } = run('linguee', html, 'https://www.linguee.com.br/portugues-ingles/search?query=touch+base');
  const ex = info.results.filter(r => r.kind === 'example');
  const intros = ex.map(e => e.intro).join('; ');
  assert(ex[0].text.includes('to {{c1::touch base}} with') && ex[0].intro === 'conversar', 'intro: suggested translation beats a stronger stray highlight: ' + ex[0].intro);
  assert(ex[1].text.includes('para {{c1::conversar}} com') && ex[1].intro === 'touch base', 'intro: right column gets the original expression');
  assert(ex[2].intro === 'entrar em contato' && ex[3].text.includes('{{c1::entrar em contato}}'), 'intro: partly highlighted suggestion is completed');
  assert(ex[4].intro === 'falamos', 'intro: no suggestion in the sentence: strongest highlight, "See also" ignored');
  assert(ex[6].intro === 'conversar com alguém' && ex[7].intro === 'touch base', 'intro: no clue in the sentence: first suggestion: ' + intros);
}

/* ------------------------------ Thesaurus ------------------------------ */
const thesaurusHtml = `
<html><body>
<h1>happy<br><span>Thesaurus</span></h1>
<div id="meanings"><ul><li><button>feeling pleasure</button></li></ul></div>
<section>
  <div id="synonyms-0"><h3>glad</h3>
    <ul>
      <li><a href="/browse/cheerful">cheerful</a></li>
      <li><a href="/browse/content">content</a><button aria-label="3"></button></li>
    </ul>
  </div>
  <div id="synonyms-1"><h3>fortunate</h3>
    <ul><li><a href="/browse/lucky">lucky</a></li></ul>
  </div>
  <div id="antonyms-0"><h3>unhappy</h3>
    <ul><li><a href="/browse/sad">sad</a></li></ul>
  </div>
</section>
<div id="examples"><ul><li>She was <b>happy</b> with the results.</li></ul></div>
</body></html>`;
{
  const { info } = run('thesaurus', thesaurusHtml, 'https://www.thesaurus.com/browse/happy');
  assert(info.word === 'happy', 'thesaurus: headword from h1');
  assert(info.langs && info.langs.codes.join(',') === 'en', 'thesaurus: english-only → lang:en');
  const syn = info.results.filter(r => r.kind === 'synonym');
  assert(syn.length === 3, `thesaurus: 3 synonyms (got ${syn.length})`);
  assert(syn.every(s => !s.text.includes('Thesaurus')), 'thesaurus: h1 junk not picked');
  const lucky = syn.find(s => s.text === 'lucky');
  assert(lucky && lucky.tags.includes('fortunate'), 'thesaurus: sense-group label captured');
  const ant = info.results.filter(r => r.kind === 'antonym');
  assert(ant.length === 1 && ant[0].text === 'sad', 'thesaurus: antonyms captured');
  const ex = info.results.filter(r => r.kind === 'example');
  assert(ex.length === 1 && ex[0].text.includes('{{c1::happy}}'), 'thesaurus: example clozed');
}

// current layout: definitions, word chips and .txt-example paragraphs
{
  const chip = (id, w) => `<li><a id="${id}" class="synonym-antonym-word-chip" href="/browse/${w}">${w}</a></li>`;
  const html = `<html><body><h1>run</h1><a href="#s">Synonyms &amp; Antonyms</a>
  <section><div class="definition" id="d1"><span>NOUN</span><p>journey</p></div>
    <div><h3>Synonyms</h3><p>STRONGEST</p><ul>${chip('c1', 'race')}${chip('c2', 'joy ride')}</ul></div></section>
  <section><span>verb</span><div class="definition" id="d2">move rapidly, <!-- -->flowingly</div>
    <div><h3>Synonyms</h3><ul>${chip('c3', 'race')}</ul></div>
    <div><h3>Antonyms</h3><ul>${chip('c4', 'stop')}</ul></div></section>
  <h2>Example Sentences</h2>
  <p class="txt-example" id="x1">He "<strong>ran</strong>" and she <strong>ran</strong> &amp; Iran won.</p>
  <p class="txt-example" id="x2">A long run ahead.</p></body></html>`;
  const { info } = run('thesaurus', html, 'https://www.thesaurus.com/browse/run');
  const show = (kind) => info.results.filter(r => r.kind === kind).map(r => `${r.anchor.id}=${r.text} (${r.tags})`).join('; ');
  assert(show('meaning') === 'd1=journey (noun); d2=move rapidly, flowingly (verb)', 'thesaurus: definitions as meanings: ' + show('meaning'));
  assert(show('synonym') === 'c1=race (journey); c2=joy ride (journey); c3=race (move rapidly, flowingly)', 'thesaurus: synonym chips with their sense: ' + show('synonym'));
  assert(show('antonym') === 'c4=stop (move rapidly, flowingly)', 'thesaurus: chips under Antonyms are antonyms');
  const ex = info.results.filter(r => r.kind === 'example');
  assert(ex[0].text === 'He &quot;{{c1::ran}}&quot; and she {{c1::ran}} &amp; Iran won.', 'thesaurus: every <strong> hidden: ' + ex[0].text);
  assert(ex[1].text === 'A long {{c1::run}} ahead.', 'thesaurus: headword hidden when nothing is marked');
  assert(ex[0].intro === 'journey / move rapidly, flowingly', 'thesaurus: definitions as cloze introduction');
}

/* ------------------------------ Cambridge ------------------------------ */
const cambridgeHtml = `
<html><body>
<div class="pr entry">
  <div class="entry-body__content">
    <span class="hw-info"><span class="dhw">happy</span>
      <span class="dpos">adjective</span>
      <span class="uk"><span class="ipa">ˈhæp.i</span></span>
    </span>
    <div class="ddef_block">
      <div class="ddef_d">feeling, showing, or causing pleasure or satisfaction</div>
      <div class="def-body">
        <div class="eg">I wasn't very happy with my last essay.</div>
      </div>
    </div>
    <div class="ddef_block">
      <div class="ddef_d">willing to do something</div>
      <div class="eg">He seems happy enough to work alone.</div>
    </div>
  </div>
</div>
</body></html>`;
{
  const { info } = run('cambridge', cambridgeHtml, 'https://dictionary.cambridge.org/dictionary/english/happy');
  assert(info.word === 'happy', 'cambridge: page word');
  assert(info.langs && info.langs.codes.join(',') === 'en', 'cambridge: english dictionary → lang:en');
  const meanings = info.results.filter(r => r.kind === 'meaning');
  assert(meanings.length === 2, `cambridge: 2 definitions (got ${meanings.length})`);
  assert(meanings.every(m => m.word === 'happy' && m.pos === 'adjective' && m.ipa === 'ˈhæp.i'), 'cambridge: pos+ipa captured');
  const ex = info.results.filter(r => r.kind === 'example');
  assert(ex.length === 2, `cambridge: 2 examples (got ${ex.length})`);
  const e1 = ex.find(e => e.text.includes('essay'));
  assert(e1.text.includes('{{c1::happy}}'), 'cambridge: example clozed via stem: ' + e1.text);
  assert(e1.intro === 'feeling, showing, or causing pleasure or satisfaction' && !e1.extra, 'cambridge: definition as cloze introduction');
}

// related words marked up as headwords, before and after the examples
{
  const item = (w) => `<div class="item"><a href="/dictionary/english/${w}"><span class="hw dhw">${w}</span> <span class="pos">adjective</span></a></div>`;
  const box = (...w) => `<div class="smartt"><header><strong>SMART Vocabulary: related words and phrases</strong></header><a href="/topics/x/">Topic</a>
    ${w.map(item).join('')}<span class="hw">profligacy</span><p>You can also find related words in the topics: <a href="/topics/y/">Spending</a></p></div>`;
  const def = (id, text, eg) => `<div class="pr dsense"><div class="def-block ddef_block"><div class="ddef_h"><span class="epp-xref">C2</span><div class="def ddef_d db" id="${id}">${text}</div></div>
    <div class="def-body ddef_b">${eg.map((e) => `<div class="examp dexamp"><span class="eg deg">${e}</span></div>`).join('')}</div></div>`;
  const html = `<html><body><ul><li><a class="hw" href="/dictionary/english/zebra">zebra</a></li></ul>
    <div class="pr entry-body__el"><div class="pos-header dpos-h"><span class="hw dhw">profligacy</span> <span class="pos dpos">noun</span><span class="uk"><span class="ipa dipa">ˈprɒf</span></span></div>
    ${def('p1', 'the fact of <a>spending</a> money in a wasteful way: ', ['The <b>sheer</b> profligacy of it shocked him.', 'Nobody expected <b>that</b> outcome.'])}${box('abstemious', 'splurge')}</div>
    ${def('p2', 'a very large amount', ['A profligate amount of things.'])}${box('ample')}</div></div></body></html>`;
  const { info } = run('cambridge', html, 'https://dictionary.cambridge.org/dictionary/english/profligacy');
  const of = (kind) => info.results.filter(r => r.kind === kind);
  assert(info.word === 'profligacy' && info.results.every(r => r.word === 'profligacy'), 'cambridge: word never taken from the related words');
  assert(of('meaning').map(m => m.anchor.id + '=' + m.text).join('; ') === 'p1=the fact of spending money in a wasteful way; p2=a very large amount', 'cambridge: button on the definition, no trailing colon');
  assert(of('meaning').every(m => m.pos === 'noun' && m.ipa === 'ˈprɒf'), 'cambridge: pos+ipa from the entry header');
  assert(of('example').map(e => e.text).join('; ') === 'The sheer {{c1::profligacy}} of it shocked him.; Nobody expected that outcome.<br><br>{{c1::profligacy}}; A {{c1::profligate}} amount of things.',
    'cambridge: the entry word is the cloze: ' + of('example').map(e => e.text).join('; '));
  assert(of('synonym').map(s => s.text).join() === 'abstemious,splurge,ample', 'cambridge: related words, without topics or the word itself: ' + of('synonym').map(s => s.text));
  const at = (hostname) => ADAPTERS.some(a => a.matches({ hostname }));
  assert(at('dictionary.cambridge.org') && !at('www.cambridge.org') && !at('cambridge.org'), 'cambridge: only the dictionary subdomain');
  const manifest = JSON.parse(fs.readFileSync(root + '/manifest.json', 'utf8'));
  assert([...manifest.host_permissions, ...manifest.content_scripts[0].matches].filter(m => /cambridge/.test(m)).every(m => m === '*://dictionary.cambridge.org/*'), 'manifest: same');
  assert(buildCloze('A party for art.', findWordIn('A party for art.', 'art'), 'art') === 'A party for {{c1::art}}.' && findWordIn('Iran is running.', 'run') === 'running', 'cloze: whole words, doubled consonants');
}

// bilingual Cambridge dictionary page: /dictionary/english-spanish/
{
  const dom2 = new JSDOM(cambridgeHtml, { url: 'https://dictionary.cambridge.org/es/dictionary/english-spanish/happy' });
  const a2 = ADAPTERS.find(a => a.matches(dom2.window.location));
  const info2 = a2.scan(dom2.window.document, HELPERS);
  assert(info2.langs.codes.join(',') === 'en,es', 'cambridge bilingual: en+es from URL path');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
