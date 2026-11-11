# Language Queries → Anki

A Chrome/Chromium extension (Manifest V3) that turns language lookups into
[Anki](https://apps.ankiweb.net/) flashcards while you browse. It adds small
**✚ buttons** directly on the results of **Linguee**, **Thesaurus.com** and
**Cambridge Dictionary**, so you can pick exactly what you want to memorise
and send it to a locally running Anki via
[AnkiConnect](https://foosoft.net/projects/anki-connect/).

## Card kinds

| Kind | Trigger | Default note type | Example |
|---|---|---|---|
| **Word → meaning(s)** | definition buttons on Cambridge | `Basic` | *happy → feeling pleasure / willing to do something* |
| **Word → synonym(s)** | synonym & antonym buttons on Thesaurus.com | `Basic` | *happy → cheerful, content (sad)* |
| **Word → translation(s)** | translation buttons on Linguee | `Basic (and reversed card)` | *hello → hola, buenos días* (both directions) |
| **Example → cloze** | example-sentence buttons on any site | `Cloze` | *She said {{c1::hello}} and smiled at me.* |

Extra touches:

- grouped staging tray: pick several meanings/translations and they become
  **one** card with a list on the back; every example becomes its own cloze card
- inflection-tolerant cloze generation (finds *means*, *spoke*→stems, etc.;
  falls back to “sentence + clozed word below” when the form can’t be matched)
- pronunciation (IPA) and part of speech on card fronts, when the site has them
- subject/register labels from Linguee (e.g. *(colloquial)*, *(law)*) kept on the card
- double-click any staged item in the tray to edit it before sending
- auto tags: site name, card kind, language pair (`lqa:en-es`), plus your own tags
- quick mode (settings): add instantly on button click, no tray
- works on **any website** in selection mode: select text → floating toolbar
  or right-click → *“Add … to Anki”* (cloze from the surrounding sentence, or
  a front-only word card)

## Requirements

1. **Anki (desktop)** running
2. the **AnkiConnect** add-on (code `2055492159`) installed and running on its
   default address `http://127.0.0.1:8765`

## Install (unpacked, for now)

1. `git clone` / download this folder
2. open `chrome://extensions` (or `edge://extensions`, `brave://extensions`, …)
3. enable **Developer mode**
4. click **Load unpacked** and select this folder

## AnkiConnect one-time setup

AnkiConnect only accepts requests from origins in its `webCorsOriginList`.
Recent versions already allow browser extensions; if the *Test connection*
button in the extension settings fails:

1. In Anki: **Tools → Add-ons → AnkiConnect → Config**
2. make sure the list contains `"*"` (or your extension’s
   `chrome-extension://…` origin):

```json
{
  "apiKey": null,
  "apiLogPath": null,
  "ignoreOriginList": [],
  "webBindAddress": "127.0.0.1",
  "webBindPort": 8765,
  "webCorsOriginList": ["http://localhost", "moz-extension://*", "chrome-extension://*"],
  "webCorsOriginListDownload": []
}
```

3. restart Anki and try *Test connection* again.

## Usage

### Linguee (any language pair)
Search something (e.g. `/english-spanish/search?query=hello`). Every
translation row and every example sentence gets a small ✚. Hover it, click to
stage, then open the bubble in the bottom-right corner and **Add to Anki**.
Translations become a (reversible) *word → translations* card; examples become
cloze cards with the queried term hidden.

### Thesaurus.com
Browse a word. Synonyms and antonyms get ✚ buttons (sense-group labels are
kept as small hints on the card). Example sentences, when present, become
cloze cards.

### dictionary.cambridge.org
Look up a word in the English dictionary. Each definition block and each
example sentence gets a ✚. Definitions group into a *word → meanings* card
(with POS and IPA on the front); examples become cloze cards with the
definition as *Extra*.

### Any other site
Select any text → a small toolbar appears near the selection
(**✂ Cloze** hides the selection inside its sentence; **＋ Word** creates a
front-only card to fill in later), or use the right-click menu. On supported
sites the toolbar can also stage the selection as a meaning/synonym/translation.

## Settings

Open the popup (toolbar icon) for a quick status check and site toggles, or
**Settings…** for:

- AnkiConnect URL + connection test
- deck & note type per card kind (with autocomplete loaded from your Anki)
- quick mode, duplicate handling, IPA on fronts, automatic tags, custom tags

Decks are created on demand; note types must exist in Anki (`Basic`,
`Basic (and reversed card)` and `Cloze` ship with every collection — using
the reversed type for translations gives you *word → translation* **and**
*translation → word* cards automatically).

## Development

```
tests/
  npm install && npm test
```

jsdom-based unit + integration tests: adapters (realistic DOM fixtures for
the three sites), note building/grouping, AnkiConnect field mapping, and a
full UI pipeline run (badges → tray → add-note message).

```
tools/make_icons.py   # regenerates icons/*.png (pure stdlib)
```

## Structure

```
manifest.json              MV3 manifest (sites + localhost host permissions)
common/defaults.js         shared constants & default settings
background/service-worker.js  AnkiConnect client, message router, context menus
content/adapters.js        per-site extraction (Linguee / Thesaurus / Cambridge)
content/main.js            UI: badges, staging tray, selection toolbar, cloze builder
content/content.css        injected styles (.lqa-* namespaced)
options/                   settings page
popup/                     toolbar popup
tests/                     jsdom test suite
tools/make_icons.py        icon generator
```

## Notes & limitations

- The extension talks only to `127.0.0.1`/`localhost` (AnkiConnect) and runs
  content scripts on the three supported domains; nothing else is collected
  or sent anywhere.
- Dictionary sites redesign their DOM now and then; adapters use multiple
  selector fallbacks and degrade gracefully (worst case you still have the
  selection toolbar). If a site changes, its adapter in `content/adapters.js`
  is the only file that needs updating.
- Duplicate detection uses AnkiConnect’s own check (per deck) and is
  reported as a toast, never an error.
