# closet/

The encrypted family records: the key and PIN, the offline copy, and syncing.

| File | What it does |
|---|---|
| `link.js` | Takes the closet key out of a link's `#k=` before any other script runs, and puts it in links made here |
| `vault.js` | Keeps the key in this browser, behind a PIN |
| `keys.js` | Makes the closet key, and replaces it by sealing every record again |
| `records.js` | What a record looks like, how two edits are merged, and what a merge dropped |
| `sync.js` | Opens the offline copy and connects it to the server |
| `rules.js` | The closet's rules, with no storage or screen: days, names, barcodes, family size, cooloff, balances, merging, day totals, settings |
| `search.js` | An index of every record: search, barcodes, likely duplicates, and the rows each screen shows |
| `export.js` | The check-in history and barcode spreadsheets |
| `desk.js` | What the screens call: register, find, check in, merge, tally, settings, export |
| `offline.js` | Registers the service worker (`/sw.js`) and remembers who was signed in |
| `closet.js` | The key and PIN screens, unlocking, locking, the Sync screen and the setup screen |
| `screens.js` | What the screens below share, and what each one must have |
| `check_in.js`, `new_user.js`, `clients.js`, `history.js`, `barcodes.js`, `closet_settings.js` | One screen each; `history.js` also has the Day screen |
| `scanner_test.js` | The admins' Scanner Test screen: codes of different sizes, to try a scanner or a phone with |
| `family_form.js` | The form for one family, new or edited |
| `languages.js` | Ticket languages: their phrases and field labels |
| `phone_code.js` | The encrypted codes between a family's phone and the desk, both ways, and the links on tickets. The public website (`site/`) uses it too |
| `pieces.js` | Text and buttons that the screens and the public website share |
| `printer.js` | Words a visit's tickets and prints them, through the print helper (`cmd/client`) or the browser |
| `print_page.js` | Draws the tickets for the browser's own print window |
| `pass.js` | The phone pass and a ticket's QR code: the links, their size and where they are drawn |
| `look.js` | How the QR codes look: the shapes, the colors and the picture in the middle |
| `docs_crypto.js`, `docs_client.js`, `docs_api.js`, `docs_sync.js` | E2EEDB's browser client |

The four `docs_*.js` files began as E2EEDB's browser client and are this app's
own now: change them here. Keep the format of what they seal as it is, so the
remote E2EEDB backup still reads it. `vendor/sodium.js` is libsodium.js 0.8.4
(sumo) as released, run as WebAssembly.

The public website also loads `pieces.js`, `languages.js`, `look.js`, `pass.js`,
`print_page.js` and `family_form.js`, so those run without the other files. The
list is in `site/files.go` and `docker/site/Dockerfile`.

`node scripts/check_phone_code.js` checks the codes.
`node scripts/check_rules.js` compares the rules with the old app's answers in
`testdata/rules`. `node scripts/check_closet.js` runs the rest, except the
screens, against a new running app with no closet yet, as several laptops would.
Neither needs an E2EEDB: the app's server stores the records itself.
