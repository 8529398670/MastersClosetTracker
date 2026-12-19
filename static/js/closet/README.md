# closet/

The encrypted family records: the key and PIN, the offline copy, and syncing.

| File | What it does |
|---|---|
| `link.js` | Takes the closet key out of a link's `#k=` before any other script runs, and puts it in links made here |
| `vault.js` | Keeps the key in this browser, behind a PIN |
| `records.js` | What a record looks like, how two edits are merged, and what a merge dropped |
| `sync.js` | Opens the offline copy and connects it to the server |
| `rules.js` | The closet's rules, with no storage or screen: days, names, barcodes, family size, cooloff, balances, merging, day totals, settings |
| `search.js` | An index of every record: search, barcodes, likely duplicates, and the rows each screen shows |
| `export.js` | The check-in history and barcode spreadsheets |
| `desk.js` | What the screens call: register, find, check in, merge, tally, settings, export |
| `offline.js` | Registers the service worker (`/sw.js`) and remembers who was signed in |
| `closet.js` | The screens |
| `docs_crypto.js`, `docs_client.js`, `docs_api.js`, `docs_sync.js` | E2EEDB's browser client |

The four `docs_*.js` files and `vendor/sodium.js` are copied unchanged from
E2EEDB at commit `7b762a7`. Fix a problem in them there, then copy them again.

`node scripts/check_rules.js` compares the rules with the old app's answers in
`testdata/rules`. `node scripts/check_closet.js` runs the rest, except the
screens, against a running app and its E2EEDB as several laptops would.
