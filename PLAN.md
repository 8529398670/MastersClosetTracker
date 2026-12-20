# Masters Closet Tracker: remake plan

## Goal

Masters Closet is a clothing closet that checks families in on laptops, often with unreliable wifi. Today each laptop runs a full copy of the app and syncs through a separate hub.

The remake is one web app on a server, used from the browser. It keeps the existing screens, keeps working offline, and encrypts family data in the browser before it is sent anywhere. [E2EEDB](https://github.com/8529398670/E2EEDB) stores the encrypted records.

**Decisions made**

- The server runs the app. A laptop needs only a browser and a small print helper.
- Search, scan, register, edit, check in and print all work offline. Deleting and merging families, exports of the full history, and managing accounts may require a connection.
- Sign-in uses a link and a session cookie. A 4-digit PIN then unlocks the data each session, and again after 30 idle minutes.
- Data from every older version is combined and deduplicated.

**Not in this version:** phones as check-in stations, Safari with the print helper, and changes to the public website or its QR passes.

## Public repository rules

This repository is public.

- Never commit family data, database copies, exports, keys, configs, logs, or screenshots showing real records.
- Examples and test cases use invented families.
- Hostnames, account names and data locations go in `PLAN.private.md`, which is git-ignored.
- Before every push, review the staged file list. `gitPushUpdate.sh` adds everything that is not ignored.

## Architecture

```
Browser (screens, rules, search, encryption, offline copy)
  |-- https --> Closet app: sign-in, static files, ciphertext relay
  |                 '-- private network --> E2EEDB: stores ciphertext
  '-- http://127.0.0.1:5961 --> Print helper --> label printer
```

- **Search** runs in the browser. After the PIN, it decrypts the records and builds an index in memory. There are hundreds of families and a few thousand visits, so this is small.
- **The server cannot read family data.** Spreadsheets, duplicate finding and closet settings therefore run in the browser, and API keys and MCP tools cannot see families.

### Records

One E2EEDB account has a root collection, `closet`, with four collections under it:

| Collection | Record id | When two edits conflict |
|---|---|---|
| `clients` | Random, made in the browser | Merge by field |
| `visits` | Random, made in the browser | Separate records, so check-ins never collide |
| `day_tallies` | The date | Merge by field |
| `settings` | The setting's name | Later edit wins |

- Ids are visible to the server, so they never contain names, phone numbers or barcodes.
- Every record carries a format version. Older code keeps fields it does not recognize, and refuses to edit a format newer than it knows.
- Printer and station settings belong to one laptop. They stay there and are not synced.

### Keys and PIN

1. The project owner creates `closet` and its four collections with the account's master key, then keeps that key offline in two places.
2. The app uses an E2EEDB access key for `closet`. It has two halves. An admin pastes the whole key once, on the Closet key screen. The API half goes to the closet server, encrypted in that instance's database and never shown again. The key half lives only in browsers. Record its expiry date, if it has one, so it cannot lapse on a collection day.
3. A sign-in or invite link made in an unlocked browser ends in `#k=<key half>`, never the API half. Browsers never send that part to a server. The page saves it, clears it from the address bar, and asks for a new PIN.
4. Links made elsewhere carry no key, so the unlock screen also accepts a pasted closet key.
5. The laptop stores the key wrapped by the PIN (Argon2id) and by a non-exportable browser key.
6. Ten wrong PINs erase the key. Unsent changes stay on the laptop, encrypted, and can be sent after a new link restores the same key.
7. Sign-out erases the key and the offline copy. If changes are unsent, it warns first.

### Offline and sync

- A service worker saves the app's pages: network first, then the saved copy after about 2.5 seconds. The page and its scripts always come from the same release.
- Without the server, only the Families and Sync screens open. A new release is used once all of its files are saved.
- IndexedDB holds the encrypted records, the sync position and an outbox. Every save goes to the outbox before it uploads.
- The app asks the browser for persistent storage and warns if it is refused. One tab at a time does the syncing.
- Each outbox entry keeps its encrypted bytes unchanged until the server answers. Encrypting again on a retry would look like a different edit. Newer edits to the same record wait behind it.
- **Family edits** use `if_version`. On a conflict, fields are merged against the version the edit started from, which the outbox keeps. If both sides changed one field, the later edit wins and the Sync panel shows the other value.
- "Later" uses the laptop's clock corrected by the server's time, because laptop clocks drift.
- Two offline check-ins for one family are both kept and flagged. So are two families given the same barcode.
- A record deleted elsewhere is not brought back by an old edit. The Sync panel shows the edit that was dropped.
- `410 sync_expired`, or a changed feed id after a server restore, triggers a full re-download that keeps the outbox.
- If the session has expired when wifi returns, the outbox waits and the user is asked to sign in again.
- The top bar shows online or offline, the number waiting, the last sync, and Lock.

### Accepted limits

- The PIN never reaches the server, so stolen server data alone does not expose families. The server does supply the app's code, so someone controlling it could serve a changed page.
- Four digits will not stop a skilled attacker who copies a laptop's disk. Laptops need disk encryption.
- Viewer, user and admin limits are enforced by the server. Everyone who can unlock the data holds the same key.
- A disabled account's laptop keeps its copy until it next connects.
- The server can see ids, sizes, counts and times of changes.
- If every copy of the key is lost, the data cannot be recovered.

## Build phases

Each phase ends with something that works and can be checked. A phase starts when the ones it depends on are done.

| Phase | Result | Depends on |
|---|---|---|
| 0. Preparation | Access and baseline ready | None |
| 1. E2EEDB updates | The database supports this app | None |
| 2. Scaffold and staging | An empty app on https | 0 |
| 3. Encrypted sync | One test record syncs offline and back | 1, 2 |
| 4. Rules and search | Old behavior matched in the browser | 2 |
| 5. Screens | A full check-in, without printing | 3, 4 |
| 6. Printing | Tickets print online and offline | 2, then 5 to finish |
| 7. Data import | A verified rehearsal with real data | 1, 4 |
| 8. Pilot and switch | The new app is in use | All |

### Phase 0: Preparation

- Get read access to the old closet server's containers and data.
- Take a read-only backup of every old data source, and confirm each one opens.
- Generate test cases from the old Go code using invented families. Phase 4 must match them.
- Confirm that nothing live updates itself from the repository that phase 8 replaces.

**Done when:** every source is backed up and the test cases exist.

**Status:** done.

- [x] Test cases: `tools/testcases` runs the old Go rules on invented families and writes the answers to `testdata/rules/`. Running it again gives identical files.
- [x] The original app's database and all known development copies are backed up with checksums, and each one opens.
- [x] The live hub and the older remote database are backed up. Their checksums matched before and after copying, and both open. A laptop copy holds exactly the same records as the hub.
- [x] Nothing live updates itself from the repository phase 8 replaces. One update script pulls from it, but only when someone runs it. The older services update from their own repositories.

**Found for phase 7:** the hub keeps deleted records, and the import must not bring those back from older databases. The original app and the older remote database hold some families and visits the hub lacks. Some of their visits also carry a later stamp than the hub's copy, so check why before letting "newest wins" replace hub data.

### Phase 1: E2EEDB updates

**Status:** done 2026-12-19.

These are additive, so existing E2EEDB users see no change. They ship from the E2EEDB repository with their own tests.

| Update | Why it is needed |
|---|---|
| `GET /api/changes?include_body=true`, with pages capped by size | The feed has no contents today, so each change costs another request. |
| A feed id in `/api/changes` that changes when a backup is restored | A restore winds change numbers back. Without this, laptops would silently miss later changes. |
| `POST /api/docs/batch`: up to 100 writes or deletes within the request size limit, each with its own `if_version` and result, plus an all-or-nothing option | Uploads an offline queue in a few requests. Merging two families must never half-finish. |
| Safe retries: resending the same encrypted body, or deleting something already deleted by that request, answers success | A reply lost to bad wifi would otherwise look like someone else's edit. |
| Rate limit per verified API key, with its own live setting | Every laptop reaches E2EEDB through the closet server's one address. |
| Key handling, sealing and opening split out of `static/js/docs.js` into a screen-free `docs_client.js` | The closet can use the same file instead of a rewritten copy. |
| Optional `docker.network` setting | The closet container can reach E2EEDB privately. |

Main files: `server/routes/docs.go`, `server/docstore/docs.go`, `server/backup/backup.go`, `server/middleware/middleware.go`, `client/client.go`, `static/js/docs.js`, `docker/run.sh`.

**Done when:** `go test ./...` and `scripts/check_crypto.js` pass, the Documents screen still works, and the release is healthy on the server.

### Phase 2: Scaffold and staging

**Status:** running on the deployment server behind https since 2026-12-19, rebuilding on each push. Left: a sign-in from a real laptop.

- Scaffold "Masters Closet" from the `go-webserver` template with all features on and the template's optional tests off. The closet's own checks in this plan are still written.
- Use the module path `github.com/8529398670/MastersClosetTracker`, the repository this will replace.
- The scaffold tool refuses a folder that already has files. Scaffold into an empty temporary folder, then copy the result here without replacing this plan, `tools/` or `testdata/`.
- Keep this repository's ignore rules after scaffolding, and check them before the first push.
- Deploy staging early behind https, rebuilding on each push. Service workers and browser encryption need it.
- Staging has its own E2EEDB account and never holds real family data.

**Done when:** a sign-in link works on the staging address from a real laptop.

### Phase 3: Encrypted sync

**Status:** built. The offline, interrupted upload, two-browser, update, restore, encryption, PIN and access checks below pass on a development machine, with the app and a copy of E2EEDB. The sync, two-browser, PIN and encryption ones also pass on staging over https. `scripts/check_closet.js` runs the sync and PIN ones again.

Server, kept thin:

- `server/closetdb/`: the E2EEDB relay client.
- `server/routes/closet.go`: pull, push and delete. Viewers read, users write, and only admins delete families or visits. It is bound to one instance and refuses any other.
- After a write, `Changes.Tell` prompts other open browsers to pull.
- `server/routes/service_worker.go`: serves `/sw.js` with a file list built from the embedded files.
- The closet's request size and rate limits allow a full offline queue to upload.

Browser, in `static/js/closet/`:

- `vault.js` (key and PIN), `records.js` (merging and the conflict list), `sync.js` (the relay and the offline store), `offline.js` (the service worker and the last known account), `link.js` (the key in links) and `closet.js` (screens and idle lock).
- Copied unchanged from E2EEDB: `docs_client.js`, `docs_crypto.js`, `docs_api.js`, `docs_sync.js` and `vendor/sodium.js`. `docs_sync.js` is the outbox, the retries and the one syncing tab.
- `scripts/make_closet_key.js` creates `closet`, its collections and the access key in an E2EEDB account.
- `docker.network` puts both containers on one private network.

Build the smallest complete path first: link, PIN, save one invented record offline, reconnect, and see it in a second browser. Then add conflicts, expiry and recovery.

**Done when:** the offline, two-browser, encryption and PIN checks below pass with invented records.

### Phase 4: Rules and search

**Status:** done 2026-12-19. All 702 test cases from phase 0 give the same result (`node scripts/check_rules.js`). `scripts/check_closet.js` covers two laptops registering, checking in, editing, merging and counting, against a running app.

- Port the rules from the old `server/{clients,visits,closet,index,views,settings}` into `rules.js`, `search.js` and `export.js`.
- Cover cooloff, balances, names, barcodes, family size, auto-verify, duplicates, merging, day totals and both spreadsheet exports.
- Work out days in the closet's time zone setting, not the laptop's.
- `desk.js` is what the screens call, in place of the old server's routes. It does not imitate the old URLs, so phase 5 writes its screens against it.
- Merging two families needs the server and an admin, and changes all of them or none. The kept family lists the ids merged into it, so a check-in made offline for one of the others still lands on it.
- The calendar link has no built-in value, because the old one names the closet's account. Phase 7 brings it over from the old settings.

**Done when:** every test case from phase 0 gives the same result in JavaScript.

### Phase 5: Screens

**Status:** built 2026-12-19. An invented family was registered, found by name and by barcode, and checked in with the server stopped, and everything was sent once it was back. Checked in Chrome as an admin, a user and a viewer, in both themes and at phone width. Left: a volunteer trying it on a real laptop with a real scanner.

- The public website's address is a closet setting now (`ticket.public_url`). Without it there is no phone pass. Phase 7 brings it over from the old settings, with the calendar link.
- Deleting a family or a check-in is for admins only, so only they are offered Undo after adding one.

1. **Check-in day first:** Check in, New user and Users, including barcode scanning and the pre-signup scan.
2. **Then the rest:** Barcodes, History, Day, Closet settings, Possible duplicates, and the Sync panel.

- The old interface has its own `app.css` that reuses names like `.btn`, `.card` and `.row`. Convert the markup to the template's Bootstrap with the same layout, wording and flow. The maroon `#913C67` becomes the accent.
- Text moves to `language.yaml`. Translated field labels and ticket languages are kept.
- Keep the public calendar link. The phone-pass QR setting is now part of the ticket's style (phase 6). The pre-signup format stays compatible with codes already saved on phones.

**Done when:** a volunteer can register, find and check in an invented family offline without help.

### Phase 6: Printing

**Status:** built 2026-12-19. With a stand-in for the printer, tickets printed from Chrome through the helper and from the browser's own print page, also with the server stopped, and their barcodes and QR codes scanned. Covered: every ticket language, guest tickets, reprints, and a printer that fails. The helper was installed, restarted after a crash, and removed on a Mac. On a Windows laptop, the helper was installed, printed on an inkjet, and was removed. Left: no ticket has come out of a real label printer yet, only out of an inkjet on Letter paper, and the closet has not been opened in a browser on Windows.

- `scripts/build_printer.sh <closet address>` makes a zip with an installer for Windows and for each kind of Mac. `cmd/printer/README.md` says how to install it.
- `cmd/printer` is one Go program for Windows and macOS that starts at login. It draws tickets like the old `server/printer`, and runs no other program to print: it hands them to Windows (GDI), or to CUPS on macOS and Linux.
- The browser words the ticket and the helper draws it, so translations are in one place. Arabic, Persian, Urdu and Hindi letters now join as they should; the old app printed them apart.
- The old font and SumatraPDF path settings are gone. The helper brings its own fonts, and takes no path or command from the page.
- On a Mac, the helper asks a network printer what paper is loaded. Without 4x6 it prints the ticket at its own size on what there is. On Windows, the printer's own preferences decide.
- It listens only on `127.0.0.1`, accepts requests only from the closet's address, and checks both the `Origin` and `Host` headers.
- The app's security policy allows `connect-src` to the helper's address and nothing else new.
- If the helper is not running, the browser opens a 4x6 print page that it draws itself. The helper normally draws the ticket, and the server cannot because it cannot read the data.
- A reprint uses the ticket saved with the visit, so it has the same name, language and limits as the original.
- Admins choose the ticket's style: one QR code under the name (the default), the barcode, or both. The QR code holds the family's barcode, inside the phone pass's link when there is a public website, so a scanner must read QR codes. After the barcode comes the number of that family's check-in ("9123456789-12"), so scanning a ticket also says which check-in it is from. They also choose the full name, only the last name (then a guest's own ticket says "Sample - Guest 1"), or no name. A family's record can have its own choice (`ticket_name`), which wins, and a volunteer can still change or clear the name on the check-in screen.
- Chrome may ask once for local network permission. Use Chrome or Firefox, since Safari blocks this connection.

**Done when:** a real 4x6 ticket prints from a Windows laptop offline, both with the helper and with the fallback page.

### Phase 7: Data import

A separate local tool in `tools/import/` carries its own copy of the old Go packages it needs. It works only on copies of the databases, in a git-ignored folder.

Sources are the newer hub, the older remote database, the original app's database, leftover development copies, and any laptop with unsent changes.

1. Read old databases with the old `server/legacy` importer, and the hub through its own export if it has one.
2. Combine by record id, newest wins (`syncproto.Wins`).
3. Show counts per source, and leave out development copies that hold test records.
4. Merge certain duplicates automatically: same full name and same birthday, or same full name and phone with no conflicting birthday. The conflict check keeps a parent and child with the same name apart. Everything else goes to Possible duplicates for a person to decide.
5. Keep every old barcode on the merged family, so cards and printed tickets still scan.
6. Dry run with a counts-only report that contains no names. Keep a private list of automatic merges so any can be undone.
7. Encrypt and upload to a separate live E2EEDB account, never to staging.

The tool can run again safely. Ids stay the same, and it never overwrites a record edited in the new app since the last import. It lists those instead.

**Done when:** counts match the sources after merging, a second run changes nothing, and a sample of families has been checked by hand.

### Phase 8: Pilot and switch

1. Turn on scheduled, encrypted backups of both the closet app and E2EEDB, then restore one on another machine. The master key is kept separately.
2. Replace the contents of the `MastersClosetTracker` repository in one new commit on `master`, without a force push. The old code stays in its history. Point `gitPushUpdate.sh` and automatic deployment at it.
3. Put the app on its live address, connected to the live account, and check that it is healthy.
4. Set up each laptop: disk encryption, browser, print helper, sign-in link, PIN, and a test ticket.
5. Import, then run one real collection day. The new app holds the official record for that day. The old system stays ready but is not used at the same time.
6. Fix what the day turned up, import again for late changes, and switch every laptop.
7. Turn the old hub, remote database and laptop apps off only when the project owner approves. The public website keeps running, so printed QR passes still work.

**Going back:** if the pilot fails, return to the old system and enter that day's check-ins there from the new app's day export. Nothing old is changed or deleted before step 7.

**Done when:** one full collection day runs on the new app with every check-in synced and no need for the old one.

## If a laptop is lost

1. Disable its account and end its sessions. This stops it syncing.
2. If its disk was not encrypted, rotate the `closet` keys in E2EEDB with the master key. This also cancels the app's access key.
3. Create a new access key, paste it on the Closet key screen, and send every user a new link.

Upload or export unsent changes on the other laptops before rotating, because they are sealed with the old key. Practice this on staging before phase 8.

## Verification

- **Rules:** JavaScript matches the old Go results for every test case.
- **Offline:** load, cut the network, reload, enter the PIN, search, register, check in and print. Reconnect and confirm it syncs. Repeat with the server stopped.
- **Interrupted upload:** drop the connection after a save lands but before the reply. Nothing is duplicated or reported as a conflict.
- **Two browsers:** edit different fields, edit the same field, delete against edit, and check in the same family twice while both are offline. Repeat with one clock an hour wrong.
- **Updates:** a laptop that was offline during a release loads the new version and still sends its outbox.
- **Restore:** after E2EEDB is restored from a backup, browsers download everything again and keep unsent changes.
- **Encryption:** search both apps' databases, logs and backups for a known test name and the key. Neither may appear.
- **PIN:** it locks after 30 idle minutes and on browser close. Ten wrong tries erase the key, and a new link recovers the unsent changes.
- **Access:** a viewer cannot write, a user cannot delete, and a disabled account is cut off and its laptop copy cleared on reconnect.
- **Import:** counts match, a second run changes nothing, and edits made in the new app survive it.
- **Printing:** a real 4x6 ticket from a Windows laptop, including offline and in a non-Latin language.
- **Speed:** on a real laptop with the full data, records are ready within 2 seconds after the PIN is accepted. Time the PIN check separately, since it is slow on purpose. If loading is slower, add an encrypted local snapshot.

## Still to decide

| Decision | Needed by | Default |
|---|---|---|
| Two safe places for the master key | Phase 7 | A password manager and an offline copy |
| When a laptop must next connect | Phase 8 | At least every 30 days, matching how long deletes are kept |
| Live address | Phase 8 | None |
| Date of the pilot day | Phase 8 | A quieter collection day |
| Approval to replace the repository, and later to retire the old system | Phase 8 | Wait for the project owner |
