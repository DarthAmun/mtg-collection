# MTG Collection

A desktop app to record every Magic: The Gathering card you own and export the list, e.g. to sell it.

- Card data and prices come from Scryfall's free [bulk data](https://scryfall.com/docs/api/bulk-data). On first start
  the app downloads it once (~80 MB) and from then on looks everything up locally. Only card *images* are still
  loaded from Scryfall's image server.
- Your data lives in `~/.config/MTG Collection/` (`collection.db` = your cards, `scryfall.db` = card data).
  Reinstalling or updating the app never touches it. *Export → Open data folder* takes you there.

## Install (Arch / CachyOS)

Needs [Node.js](https://nodejs.org) to build the package.

```bash
npm install
npm run package
sudo pacman -U release/mtg-collection-<version>.pacman
```

**MTG Collection** then shows up in your app menu. To update, bump `version` in `package.json`, run
`npm run package` again and install the new file the same way. `sudo pacman -R mtg-collection` uninstalls
(your collection in `~/.config/MTG Collection` is kept). During development, `npm start` runs it straight from the source.

## Recording cards

1. Set the **defaults** (quantity, finish, condition, language, proxy). They apply to every card you add and are remembered.
2. **Set + number** (fastest for a pile of cards): type the set code and collector number from the bottom-left of
   the card. After each card the set field is selected again: type a new set to replace it, or press ⏎ to keep it
   and jump to the number – so a pile goes `⏎ 123 ⏎ ⏎ 124 ⏎ …`. You can also type `mh3 123` into the number field.
   The price of the card you just added is shown right away (highlighted from 10 on), handy for sorting out valuable cards.
3. **Search by name**: pick the card, then click the exact printing (images shown).
4. **Proxies**: tick *Proxy* in the defaults to record proxies (the defaults box turns purple as a reminder that
   it stays on). Existing entries can be switched with the *Proxy* checkbox in the table. Proxies are kept as separate
   entries, get a PROXY badge, and are never counted in the collection value.
5. Adding the same printing with the same finish/condition/language/proxy status again just increases the quantity.
   Every add can be undone from *Recently added*.

## Importing a list

**Import a list…** (sidebar, or the link under "Add cards") adds many cards at once. Paste the list or choose / drop a
file, then **Check list** shows what was recognised before anything is added.

- Plain lists: `4 Lightning Bolt`, `2x Counterspell`
- Arena / Moxfield / Archidekt text: `1 Sol Ring (C21) 263 *F*`, `*E*` for etched, `*PROXY*` for proxies
- Set + number: `MH3 123`
- CSV exports from Moxfield, Archidekt, ManaBox, Deckbox, Dragon Shield and this app (quantity, set, number, foil,
  condition and language are read when the file has them)

When a line gives no set, the cheapest (or newest) printing is picked and the line is marked, so you can check it.
Defaults for finish, condition, language and proxy apply where the list doesn't say. Unrecognised lines are skipped
and can be copied. Identical entries are merged by raising the quantity.

## Browsing your collection

- **Table or gallery** – switch with the two icons above the list. The table lets you change quantity, condition,
  language, proxy status and notes; hover a name to see the card. The gallery shows the card pictures; hover a card
  for − / + buttons. **Foils and etched foils shimmer** and catch the light as you move the mouse over them.
- **Group by name** – shows all versions of a card (different sets, foil, condition …) as one entry with the total
  quantity and value. Click a group to unfold its versions.
- **Sort** by name, value, price, quantity, set, rarity or date added (or click a table column); **filter** by name,
  set or notes.
- The list only draws what is on screen, so it stays fast with thousands of cards.
- **Cards worth 1 € or more** – the last box at the top shows how much of your value sits in those cards. Click it
  to list only them; click again (or the chip next to "Collection") to see everything.

## Price history

The Stats page starts with **Collection value over time**: what your current collection was worth on each day
(1 week / 1 month / 3 months / all), plus the cards that rose and fell the most, each with a small price curve.

- **Update prices daily** (sidebar, on by default) fetches Scryfall's new prices once a day while the app is open
  and records your cards' prices, so the history grows day by day.
- **Load 90-day price history** fills in the past from [MTGJSON](https://mtgjson.com) (Cardmarket € / TCGplayer $),
  one download of about 165 MB. The files stay in the data folder (`mtgjson/`), so cards you add later get their
  90 days automatically in the background, without downloading again (the files are refreshed when older than two
  weeks). MTGJSON curves are scaled to meet Scryfall's price, so switching sources causes no false jumps.

## Bulk hunter

Pick a set you own cards from (or all of them) and see every common and uncommon worth more than a chosen price, with
pictures, so you know what to dig out of a bulk box without entering all of it.

- Choose rarities (C / U / R / M), the minimum price (0.50 – 10) and the sort order, or filter by name.
- **Count foil prices** also lists cards whose foil version reaches the price.
- **Special printings** adds promos, showcase, borderless and serialized versions (hidden by default).
- **Hide cards I have** leaves out printings you already own; owned ones otherwise get a green frame.
- **+ Add / + Foil** puts a card straight into your collection (with the quantity, condition and language set on
  the Collection page).
- **Copy list** copies the list as text, e.g. to keep on your phone while sorting.

## Exporting only valuable cards

In the Export menu, **Only cards worth** limits the CSV and text exports to cards worth at least 1, 5 or 10 each
(in the currency you picked). The JSON backup always contains everything.

## Stats

The **Stats** tab (top left) shows:

- collection value, average and median card price, how many cards are worth selling as singles (≥ 1) vs. bulk,
  and how much of the value sits in your top 10 cards
- value by colour, card type and rarity; cards per price range; mana curve; finish and condition
- most valuable cards, most copies, and a few facts (oldest/newest card, foil share, …)
- **sets and their completion** – how many of a set's different cards you own (any version; proxies don't count),
  plus printings incl. showcase/borderless/promo versions. Click a set to see the missing cards and what completing it would cost.

Proxies are never counted in values. Hover any bar for the exact numbers.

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
| `static/importlist.js` | Import a list dialog |
| `src/importer.js` | List / CSV parsing and card matching |
| `static/hunt.js` | Bulk hunter view |
| `static/pricehist.js` | Price history chart, risers / fallers, daily price update |
| `src/history.js` | Price history storage, MTGJSON import (streamed) |
| `static/list.js` | The collection list: table/gallery, grouping, virtual scrolling, foil effect |
| `static/stats.js` | The stats page |

No native modules, so building needs nothing besides `npm install`.
