# Language Queries → Anki

A Chrome/Chromium extension (Manifest V3) that turns language lookups into
[Anki](https://apps.ankiweb.net/) flashcards while you browse. It adds small
**✚ buttons** directly on the results of **Linguee**, **Thesaurus.com** and
**Cambridge Dictionary**, so you can pick exactly what you want to memorise
and send it to a locally running Anki via
[AnkiConnect](https://foosoft.net/projects/anki-connect/).

## Card kinds

All cards go to **one single deck** (default: `Language Learning`, change it
in the settings). Card type and language are expressed as **tags** —
`type:…` (one per card type) and `lang:…` (one per language) — so you can
filter everything in Anki’s browser instead of juggling decks.

| Kind / tag | Trigger | Default note type | Example |
|---|---|---|---|
| `type:meaning` | definition buttons on Cambridge and Thesaurus.com | `Basic` | *happy → feeling pleasure / willing to do something* |
| `type:synonym` | synonym & antonym buttons on Thesaurus.com, related words on Cambridge | `Basic` | *happy → cheerful, content (sad)* |
| `type:translation` | translation buttons on Linguee | `Basic (and reversed card)` | *hello → hola, buenos días* (both directions) |
| `type:phrase` | phrase/expression buttons on Linguee | `Basic (and reversed card)` | *say **hello** to sb ↔ saludar a algn* (one card per phrase) |
| `type:cloze` | example-sentence buttons on any site | `Cloze` | *She said {{c1::hello}} and smiled at me.* |
| `type:word` | selection → “Word card” on any other site | `Basic` | front-only card to fill in later |

Language tags are detected per site: Linguee from the URL pair
(`/english-spanish/…` → `lang:en` + `lang:es`), Cambridge from the dictionary
path (`/dictionary/english-spanish/…` → `lang:en` + `lang:es`), Thesaurus.com
is always `lang:en`. Your native language (default: `pt`, change it in the
settings) gets no tag unless it is the only language of the card.

Extra touches:

- grouped staging tray: pick several meanings/translations and they become
  **one** card with a list on the back; every example becomes its own cloze card
- inflection-tolerant cloze generation (finds *means*, *spoke*→stems, etc.;
  falls back to “sentence + clozed word below” when the form can’t be matched)
- pronunciation (IPA) and part of speech on card fronts, when the site has them
- subject/register labels from Linguee (e.g. *(colloquial)*, *(law)*) kept on the card
- choose the direction of each card (except examples) in the tray:
  **→** (word on the front), **←** (word on the back) or **⇄** (both). Results
  that are grouped into one card share its direction
- double-click any staged item in the tray to edit it before sending
- auto tags: one per card type (`type:translation`, …), one per language
  (`lang:en`, `lang:es`, …), optional site tag, plus your own tags
- nothing is sent to Anki before you review it in the tray; closing or leaving
  a page with cards still staged asks for confirmation
- cards that could not be added stay in the tray, in red with the error message,
  so you can fix the problem and try again
- results that already have a card show a green **✓** instead of ✚, in every
  browser profile (see [Already-added marks](#already-added-marks))
- works on **any other website** in selection mode: select text → floating toolbar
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
translation row, every phrase/expression (with its translation(s), e.g.
*“hello there” → “¡hola!”*) and every example sentence gets a small ✚. Hover
it, click to stage, then open the bubble in the bottom-right corner and
**Add to Anki**. Translations group into a (reversible) *word → translations*
card; each phrase becomes its own reversible *phrase ↔ translation* card with
the queried word bolded; examples become cloze cards with the queried term
hidden. This includes the unverified external sources, where both columns have a
✚: the sentence you click becomes the cloze card and the other one its *Extra*.
The hidden word is the one Linguee highlights most strongly; to change it,
double-click the sentence in the tray and move the `[brackets]`. Text that
Linguee only reveals on hover is replaced with `[...]`. The equivalent of the
hidden expression in the other language goes in the note type's introduction
field (any field with “intro” in its name, e.g. *Introduction* or *Introdução*;
without one, at the top of *Extra*). It is found from Linguee's highlights and
suggested translations, and can be edited in the tray.
Translations in the *Examples* section go on a card of their own headword
(e.g. *“touch base with sb.” → “falar com alguém”*).

### Thesaurus.com
Browse a word. Synonyms and antonyms get ✚ buttons inside their chips (the
definition of their sense is kept as a small hint on the card), and so does each
definition, for *word → meanings* cards. Example sentences become cloze cards
with the word in bold hidden, and all the definitions on the page, separated by
slashes, in the introduction field (see Linguee above).

### dictionary.cambridge.org
Look up a word in the English dictionary. Each definition, each example sentence
and each entry of the *SMART Vocabulary: related words and phrases* boxes gets a
✚. The related words are staged as synonyms. Definitions group into a *word → meanings* card
(with POS and IPA on the front); examples become cloze cards with the
definition in the introduction field (see Linguee above).

### Any other site
Select any text → a small toolbar appears near the selection
(**✂ Cloze** hides the selection inside its sentence; **＋ Word** creates a
front-only card to fill in later), or use the right-click menu. Neither appears
on the three dictionary sites, which have the ✚ buttons instead.

## Already-added marks

Once a translation, meaning, synonym, phrase or example is in Anki, its button
turns into a green **✓** and a normal click no longer adds it (Shift+click
does; Anki may still refuse the card unless *Allow duplicate cards* is on).

The marks are derived from the notes in the configured deck, not from browser
data. So they are the same in every browser profile that uses the same Anki
collection and deck, they cover cards made with earlier versions, and they
disappear if you delete the card. Open pages update when you return to them.
While Anki is closed, each profile shows the marks it last saw.

## Settings

Open the popup (toolbar icon) for a quick status check and site toggles, or
**Settings…** for:

- AnkiConnect URL + connection test
- the single deck every card goes to
- default direction of translation, meaning, synonym and phrase cards
- note types for one-way cards, two-way cards and examples (with autocomplete
  loaded from your Anki)
- duplicate handling, IPA on fronts, type/language/site tags,
  native language,
  custom tags

The deck is created on demand; note types must exist in Anki (`Basic`,
`Basic (and reversed card)` and `Cloze` ship with every collection — using
the reversed type for two-way cards gives you *word → translation* **and**
*translation → word* cards).

## Development

```
tests/
  npm install && npm test
```

jsdom-based unit + integration tests: adapters (realistic DOM fixtures for
the three sites), note building/grouping, AnkiConnect field mapping, and a
full UI pipeline run (badges → tray → add-note message), and already-added
marks across two simulated browser profiles sharing one Anki.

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
  selector fallbacks and degrade gracefully (worst case some buttons are
  missing). If a site changes, its adapter in `content/adapters.js`
  is the only file that needs updating.
- Duplicate detection uses AnkiConnect’s own check (per deck) and is
  reported as a toast, never an error.

## License

[MIT](LICENSE)
