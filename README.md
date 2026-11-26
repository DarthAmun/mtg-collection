# MTG Collection

A desktop app to record every Magic: The Gathering card you own and export the list, e.g. to sell it.

- Card data and prices come from Scryfall's free [bulk data](https://scryfall.com/docs/api/bulk-data). On first start
  the app downloads it once (~80 MB) and from then on looks everything up locally. Only card *images* are still
  loaded from Scryfall's image server.
- Your data lives in `~/.config/MTG Collection/` (`collection.db` = your cards, `scryfall.db` = card data).
  Reinstalling or updating the app never touches it. *Export → Open data folder* takes you there.

## Install (Linux)

Needs [Node.js](https://nodejs.org) once, to build the app.

```bash
npm install
npm run install-app
```

This builds the app and adds **MTG Collection** to your app menu (installed to `~/.local/share/mtg-collection`,
no sudo). Run `npm run install-app` again after changing the code to update it; `npm run uninstall-app` removes it
(your collection is kept). During development, `npm start` runs it straight from the source.

## Recording cards

1. Set the **defaults** (quantity, finish, condition, language, proxy). They apply to every card you add and are remembered.
2. **Set + number** (fastest for a pile of cards): type the set code and collector number from the bottom-left of
   the card. The set stays filled in, so you can go `123 ⏎ 124 ⏎ 131 ⏎ …`. You can also type `mh3 123` into the number field.
3. **Search by name**: pick the card, then click the exact printing (images shown).
4. **Proxies**: tick *Proxy* in the defaults to record proxies (the defaults box turns purple as a reminder that
   it stays on). Existing entries can be switched with the *Proxy* checkbox in the table. Proxies are kept as separate
   entries, get a PROXY badge, and are never counted in the collection value.
5. Adding the same printing with the same finish/condition/language/proxy status again just increases the quantity.
   Every add can be undone from *Recently added*.

In the collection table you can change quantity, condition, language and notes, sort by any column
(e.g. by *Total* to find your most valuable cards) and hover a name to see the card.

## Exports

| Format | Use it for |
|---|---|
| CSV – full detail | Spreadsheets, sending a list to a buyer or shop. Includes prices per card and totals. |
| CSV – Moxfield | Importing into Moxfield / Archidekt and other tools that read this format. |
| Text list | Pasting into forums, chats, or deck-list importers (`4 Lightning Bolt (M10) 146`). |
| JSON backup | Full backup; restore via *Export → Restore JSON backup*. |

The *Proxies* option at the top of the Export menu decides whether proxies are **left out** (default – for sales
lists), **included** (marked: `Proxy` column in CSV with prices left empty, `Proxy=True` in Moxfield, `*PROXY*` in the
text list), or exported **alone**.

## Keeping card data current

Prices (EUR from Cardmarket, USD from TCGplayer) and new sets come with the card data. Scryfall publishes a new file
daily; the header shows the date of yours (*prices from*). Click **Update card data** before you export a sales list –
it only downloads if Scryfall has a newer file, runs in the background, and updates the prices of every card in your
collection when done. If an update fails, the old data keeps working.

## Code

| File | What it does |
|---|---|
| `src/main.js` | Electron app: window, serves the UI via the private `app://` protocol, save dialogs |
| `src/collection.js` | Your collection (SQLite via Node's built-in `node:sqlite`), API routes, export formats |
| `src/catalog.js` | Downloads Scryfall bulk data and answers card lookups |
| `static/` | The user interface (plain HTML/CSS/JS) |
| `scripts/install-linux.sh` | Installs the built app + app-menu entry for the current user |

No native modules, so building needs nothing besides `npm install`.
