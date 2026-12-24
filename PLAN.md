# Masters Closet Tracker: remake plan

## Goal

Masters Closet is a clothing closet that checks families in on laptops, often with unreliable wifi. Today each laptop runs a full copy of the app and syncs through a separate hub.

The remake is one web app on a server, used from the browser. It keeps the existing screens, keeps working offline, and encrypts family data in the browser before it is sent anywhere. The server keeps the encrypted records in its own database, on a device used for nothing else. [E2EEDB](https://github.com/8529398670/E2EEDB) can hold an automatic copy somewhere else.

**Decisions made**

- The server runs the app and stores the records itself. It needs no other server to work; the remote backup is optional.
- The server runs on its own device. A laptop needs a browser, and its laptop client (`cmd/client`) for printing and a closet that opens at once. Without the client, the browser alone still works.
- Search, scan, register, edit, check in and print all work offline. Deleting and merging families, exports of the full history, and managing accounts may require a connection.
- Sign-in uses a link and a session cookie. A 4-digit PIN then unlocks the data each session, and again after 30 idle minutes.
- Data from every older version is combined and deduplicated.

**Not in this version:** phones as check-in stations, and Safari printing without the laptop client.

## Public repository rules

This repository is public.

- Never commit family data, database copies, exports, keys, configs, logs, or screenshots showing real records.
- Examples and test cases use invented families.
- Hostnames, account names and data locations go in `PLAN.private.md`, which is git-ignored.
- Before every push, review the staged file list. `gitPushUpdate.sh` adds everything that is not ignored.

## Architecture

```
Browser (screens, rules, search, encryption, offline copy)
  '-- http://127.0.0.1:5961 --> Laptop client: the pages, the unlocked key and opened records, printing
                                  |-- https --> Closet app: sign-in, static files, the encrypted records
                                  |                 '-- every hour, if turned on --> E2EEDB: encrypted backups
                                  '-- label printer
```

A laptop without the client opens the closet from the server itself, keeps its pages with a service worker, and prints from the browser's print window.

- **Search** runs in the browser. After the PIN, it decrypts the records and builds an index in memory. There are hundreds of families and a few thousand visits, so this is small.
- **The server cannot read family data.** Spreadsheets, duplicate finding and closet settings therefore run in the browser, and API keys and MCP tools cannot see families.

### Records

The server's database (`app.db`) has four collections:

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

1. An admin presses "Create the closet" on the Closet key screen. The browser makes the closet key and shows it once. The closet is created only after the admin confirms that the key is saved, in two places that are not the closet's laptops.
2. The key lives only in browsers. The server gets the key's id, and each collection's own keys locked with it. It accepts only sealed records, and refuses a browser that holds a replaced key.
3. A sign-in or invite link made in an unlocked browser ends in `#k=<closet key>`. Browsers never send that part to a server. The page saves it, clears it from the address bar, and asks for a new PIN.
4. Links made elsewhere carry no key, so the unlock screen also accepts a pasted closet key.
5. The laptop stores the key wrapped by the PIN (Argon2id) and by a non-exportable browser key.
6. Ten wrong PINs erase the key. Unsent changes stay on the laptop, encrypted, and can be sent after a new link restores the same key.
7. Sign-out erases the key and the offline copy. If changes are unsent, it warns first.
8. "Replace closet key" seals every record again under a new key, in the admin's browser. The server changes over all at once, and only when nothing is missing, so records saved meanwhile are kept. Every other laptop then needs a new link or the new key.

### Backups

- **Local:** the daily backup in the data directory has the records, accounts, settings and files.
- **Remote, optional:** the owner makes an E2EEDB folder used for nothing else and a read and write access key for it, and saves both on the Jobs screen. Every hour a full backup is encrypted on this server and sent there. The newest three stay, and the newest of each of the last seven days, or fewer when the folder is nearly full. An old copy is deleted only after a new one has arrived.
- A failed upload shows on the Jobs screen and is tried again at the next run. The closet does not depend on it.
- The remote copy includes `secret.key`, so it and the folder's access key are enough to rebuild a lost server. The records in it stay sealed by the closet key, which no backup has. Keep the access key and the closet key away from the device.
- To recover on a new device: `manage fetch-backup -url <address> -token-file <file> -out backup.tar.gz`, then `docker/restore.sh backup.tar.gz`.
- Whatever was saved after the last copy, up to about an hour, is lost if the device dies.
- A backup from before the closet key was replaced needs the old closet key.
- A backup of 1,000 families and 5,000 visits is about 8 MB.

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
- The top bar has the cross: green while the closet is open, where a press locks it, and red while it is locked, where a press goes to the PIN. The bar's sync status, and the Sync link in the sidebar, appear only when something needs a look: a day offline, a problem, changes waiting, conflicts, or records that did not open. Offline alone shows only after a day without a sync, and a failed sync stays shown until one succeeds. Nothing else says that the app is offline. A page that started without the server loads again when the closet locks and the server is back, for the other screens. The Sync screen stays at `/sync`. A dropped live stream makes the page try the server at once.

### Accepted limits

- The PIN never reaches the server, so stolen server data alone does not expose families. The server does supply the app's code, so someone controlling it could serve a changed page.
- Four digits will not stop a skilled attacker who copies a laptop's disk. Laptops need disk encryption.
- Viewer, user and admin limits are enforced by the server. Everyone who can unlock the data holds the same key.
- A disabled account's laptop keeps its copy until it next connects.
- The server can see ids, sizes, counts and times of changes.
- If every copy of the key is lost, the data cannot be recovered.
- A connected Google Sheet holds each collection day's check-ins in the clear, names included. It is outside the closet's encryption: whoever it is shared with can read it.

## Build phases

Each phase ends with something that works and can be checked. A phase starts when the ones it depends on are done.

| Phase | Result | Depends on |
|---|---|---|
| 0. Preparation | Access and baseline ready | None |
| 1. Records and sync format | The server stores encrypted records | None |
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

### Phase 1: Records and sync format

**Status:** done 2026-12-20.

The records were first kept in E2EEDB. They are now in this server's own database, with the same format and sync rules, so E2EEDB's browser client is used unchanged.

- `server/models/closet_records.go`: the records, the change feed, batches of up to 100 with an all-or-nothing option, safe retries, and replacing the key.
- The feed has an id that changes when a backup is restored. A restore winds change numbers back, and laptops would otherwise miss later changes.
- `server/backup/remote.go`: the remote backup. `server/manage/fetch_backup.go` gets one back.
- Deleted records are kept 30 days, so a laptop that was away that long downloads everything again.

**Done when:** `go test ./...` passes and `scripts/check_closet.js` passes with no E2EEDB running.

### Phase 2: Scaffold and staging

**Status:** done. Staging ran on the deployment server from 2026-12-19 and was switched off on 2026-12-20, when the app moved to its own device. Left: a sign-in from a real laptop, now at the live address.

- Scaffold "Masters Closet" from the `go-webserver` template with all features on and the template's optional tests off. The closet's own checks in this plan are still written.
- Use the module path `github.com/8529398670/MastersClosetTracker`, the repository this will replace.
- The scaffold tool refuses a folder that already has files. Scaffold into an empty temporary folder, then copy the result here without replacing this plan, `tools/` or `testdata/`.
- Keep this repository's ignore rules after scaffolding, and check them before the first push.
- Deploy staging early behind https, rebuilding on each push. Service workers and browser encryption need it.
- Staging never holds real family data.

**Done when:** a sign-in link works on the staging address from a real laptop.

### Phase 3: Encrypted sync

**Status:** built. The offline, interrupted upload, two-browser, update, restore, encryption, PIN and access checks below pass on a development machine, with the records in the app's own database and no E2EEDB running. `scripts/check_closet.js` runs the sync and PIN ones again.

Server, kept thin:

- `server/routes/closet.go`: pull, push, delete, creating the closet and replacing its key. Viewers read, users write, and only admins delete families or visits, or write or delete settings.
- After a write, `Changes.Tell` prompts other open browsers to pull.
- The app is standalone: one database (`app.db`, sealed with `secret.key`), one closet, one activity log. There are no instances, no ProjectPortal, no account moves or mirrors, no file uploads and no passwords. The owner is the first admin, an ordinary account with its own login links and two-factor. Nothing reads an older data layout: data comes back in through the Import page.
- `server/routes/service_worker.go`: serves `/sw.js` with a file list built from the embedded files.
- The closet's request size and rate limits allow a full offline queue to upload.

Browser, in `static/js/closet/`:

- `vault.js` (key and PIN), `records.js` (merging and the conflict list), `keys.js` (making and replacing the closet key), `sync.js` (the server and the offline store), `offline.js` (the service worker and the last known account), `link.js` (the key in links) and `closet.js` (screens and idle lock).
- Copied unchanged from E2EEDB: `docs_client.js`, `docs_crypto.js`, `docs_api.js`, `docs_sync.js` and `vendor/sodium.js`. `docs_sync.js` is the outbox, the retries and the one syncing tab.
- `docker.network` lets the container reach an E2EEDB on the same machine, for the remote backup.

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
- Keep the public calendar link. The phone-pass QR setting is now part of the ticket's style (phase 6). Sign-up codes already saved on phones can still be read.

**Done when:** a volunteer can register, find and check in an invented family offline without help.

### Phase 6: Printing

**Status:** built 2026-12-19. With a stand-in for the printer, tickets printed from Chrome through the helper and from the browser's own print page, also with the server stopped, and their barcodes and QR codes scanned. Covered: every ticket language, guest tickets, reprints, and a printer that fails. The helper was installed, restarted after a crash, and removed on a Mac. On a Windows laptop, the helper was installed, printed on an inkjet, and was removed. Left: no ticket has come out of a real label printer yet, only out of an inkjet on Letter paper, and the closet has not been opened in a browser on Windows.

- The print helper became the laptop client (2026-12-20, below). `cmd/client/README.md` says how it is installed.
- `cmd/client` is one Go program for Windows, macOS and Linux that starts at login. It draws tickets like the old `server/printer`, and runs no other program to print: it hands them to Windows (GDI), or to CUPS on macOS and Linux.
- The browser words the ticket and the helper draws it, so translations are in one place. Arabic, Persian, Urdu and Hindi letters now join as they should; the old app printed them apart.
- The old font and SumatraPDF path settings are gone. The helper brings its own fonts, and takes no path or command from the page.
- On a Mac, the helper asks a network printer what paper is loaded. Without 4x6 it prints the ticket at its own size on what there is. On Windows, the printer's own preferences decide.
- It listens only on `127.0.0.1`, accepts requests only from the closet's address, and checks both the `Origin` and `Host` headers.
- The app's security policy allows `connect-src` to the helper's address and nothing else new.
- If the helper is not running, the browser opens a 4x6 print page that it draws itself. The helper normally draws the ticket, and the server cannot because it cannot read the data.
- A reprint uses the ticket saved with the visit, so it has the same name, language and limits as the original.
- After a check-in, **View PDF** beside "Print ticket again" opens the ticket in a new tab. The helper draws it (`/pdf`) and keeps it in memory for an hour at most. Without the helper the link is not there.
- Admins choose the ticket's style: one QR code under the name (the default), the barcode, or both. The QR code holds the family's barcode, inside the phone pass's link when there is a public website, so a scanner must read QR codes. After the barcode comes the number of that family's check-in ("9123456789-12"), so scanning a ticket also says which check-in it is from. They also choose the full name, only the last name (then a guest's own ticket says "Sample - Guest 1"), or no name. A family's record can have its own choice (`ticket_name`), which wins, and a volunteer can still change or clear the name on the check-in screen.
- Admins try a scanner on **Scanner Test** (`scanner_test.js`, 2026-12-21): a barcode, and the QR codes of invented families of 1 to 15 people with each choice of what the code holds, from 0.8 to 2.4 inches wide. A code scanned into its box is marked as read. It prints on Letter paper, or as four sample tickets. The scanners' manuals are in `misc/scanner-manuals`.
- Chrome may ask once for local network permission. Use Chrome or Firefox, since Safari blocks this connection.

**Done when:** a real 4x6 ticket prints from a Windows laptop offline, both with the helper and with the fallback page.

### The laptop client

**Status:** built 2026-12-20. `cmd/client` replaced the print helper. Each staff member downloads it from Account, for the computer the browser says it is (Apple silicon for a Mac, Intel as a link), or another. The download carries a one-time sign-in for that account (7 days, listed and revocable), so the laptop is signed in as it installs.

- The browser opens the closet from the client at `http://127.0.0.1:5961`. The client keeps the newest complete release of the pages, checked file by file against the server's hashes, so pages open offline without a service worker. It passes the page's calls on to the server with its own sign-in.
- Only the browser it let in reaches it: a one-time pairing code, then an HttpOnly cookie, plus `Host`, `Sec-Fetch-Site` and `Origin` checks. Loopback traffic never leaves the laptop, so there is no TLS on it; the records are sealed as always on the way to the server.
- While the closet is unlocked, the client holds the closet key and the records already opened, in memory only. Reloading or opening another tab takes about 70 ms and no PIN, where a fresh unlock took 3.5 s with 300 families. Locking, 30 idle minutes, or two minutes with no page open drops both.
- Changed from the first plan: the sealed copy, the waiting changes and the PIN-sealed key stay in the browser's own database, as without the client, and syncing still runs in an open page. A Go copy of the record crypto and of the sync was not needed for the speed, and would have been a second place for the merge rules. So nothing syncs while no closet page is open.
- Printers are chosen from a list the client sends, and kept by what lasts about them (CUPS uuid and device address, Windows device instance id and driver), so a renamed printer is still found.
- The server builds the client for Windows, both kinds of Mac and Linux in its image, with its own version. A client updates itself within the hour of a new server version, after checking the build's hash.
- The programs are not signed: SmartScreen and Gatekeeper warn on the first open. Signing needs an Apple Developer ID and a Windows code-signing certificate.

### Phase 7: Data import

**Status:** rehearsed 2026-12-20 on the newest copy of the old data, into a temporary closet. Every record read back the same, and no family name tried was readable on the server. Left: the real import, into the live closet.

The import is a throwaway script, kept outside this repository and deleted after the switch. The app never reads an old format. Its Import page takes only what the Export page makes (spreadsheets and the full closet copy) and simple lists typed by hand.

- The newer hub is the source. What was deleted there stays deleted.
- Three collection days in 2025 never fully reached the hub. Their missing families and check-ins come from the original app.
- A recovered registration that was never used is folded into the family with the same name. No two hub families matched the automatic merge rules, so possible duplicates are left for a person to decide.
- Every barcode is kept, so cards and printed tickets still scan.
- The calendar link, the public website's address and the closet's own settings come along.
- It loads only into an empty closet, once, then reads every record back and compares it.

For the real import: copy the old databases again after their last use, run the script against the live closet, check a few families by hand, then delete the script and its working files.

**Done when:** the live closet holds every record and a sample of families has been checked by hand.

### The public website

**Status:** built 2026-12-20 and checked with invented families, in Chrome as the family's phone and the laptop. Live at the public address since then, with the calendar and the QR code. The form stays hidden until the live closet has a website key. Left: that key, then a real phone with the desk's scanner.

A small container of its own, from this repository (`site/`, `docker/site/Dockerfile`, `docker/run_site.sh`). It has no database and no accounts. Of the closet app it reaches one socket with two calls: what the link on a ticket holds, and saving what a family changed (`server/website`).

- It shows the calendar, and the family's QR code once they scanned a ticket or the laptop's screen. The phone keeps the code, also without a signal.
- "Edit my info" and the sign-up before a first visit are the desk's own form (`family_form.js`), without the barcodes and the verified mark.
- What a family types is encrypted on their phone into the QR code they show. Only an unlocked closet can read it. The website's server never gets it readable.
- At the desk a sign-up fills the new user form. Changes come up beside the family, old and new, each with a checkbox. The volunteer accepts those that are right, or ignores them all. A code is asked about once.
- All of a family's current info reaches their phone only through "Send to phone" on the laptop: a code that whoever scans it can read, on the screen for a minute and never printed. It also sets up a new phone.
- After scanning a ticket, "Edit my info" is an ordinary form with their name, language and family members filled in (`site/www/edit_form.js`). What the closet does not have is an "Add" button. What it has but the ticket does not show says "On file at the closet", with "Change". Saving sends only what is different. The phone remembers what was typed on it and starts from that the next time.
- That is `ticket.fill_form`, on by default. Off, a phone can read nothing on a ticket, and every part of the form says "Not on this phone".
- The name on tickets is the closet's setting (`ticket.name`). Staff can choose differently for one user. Families only can with `ticket.name_by_family`, off by default; otherwise their form does not have it and the desk drops it from their codes.
- An admin chooses what the QR code on a ticket does (`ticket.code_holds`), on Closet settings: a link to the family's info (the default), the info inside the code, or only the barcode number. The next points are about the link, the two after them about info inside the code.
- **The link** is `https://<site>/#.<secret>-<check-in number>`, 33 squares across where the info inside takes 41. The secret is worked out from the website key's private half, the family's id and a round number, so every unlocked laptop makes and recognises the same one, also offline. What follows the `#` never reaches a server.
- From the secret come a lookup id and a key. An unlocked laptop uploads a card, what the family may see, sealed with that key. The family's phone uploads one edit, sealed the same way and replaced each time they save. The server keeps both under the id and can read neither (`server/models/family_link.go`).
- To the family it is saved: their page says so, and any phone with the link shows it. The closet's record changes only when someone accepts it at the next check-in, in the same old and new table. Ignored, their page goes back to the closet's version.
- What it shows is `ticket.link_info`. Minimal (the default): name, language and family members with ages, and phone, email and address can be replaced but not read. A new one typed there is sealed for the closet alone, so nobody else with the link reads it either. Minimal with hints: the same without the names, which can then be replaced but not read either, and a masked hint of names, phone, email and address (`M•••`, `•••-•••-0142`, `m•••@g•••.com`, `1••• M•••, D•••, OH 454••`), so a family can tell whether it is right. The laptop makes the hint (`PhoneCode.hint`), and what it leaves out is never sent to the website. All: everything.
- "New QR code" on the Users screen ends a family's links, as for a lost ticket. A merged family keeps the old tickets of both. Changing to another kind of code ends every link and drops changes that were not answered, after a question.
- With **info inside the code**, the QR code on a ticket has the family's info in up to two parts. One is sealed so that only an unlocked closet can open it, like the phone's codes. The other, with `ticket.fill_form`, is the minimal part, which the phone reads: never a phone number, email or address, only whether the closet has them. It has the full name, whatever `ticket.name` prints on the paper. The phone takes that part out before it keeps the rest, because the website's server gets the rest back as a cookie. The desk reads only the barcode from it, and never takes the rest for a change. Beside it, readable, is the random number of the change the desk answered last, so the phone knows that it is done. Admins choose how much a ticket has (`ticket.phone_info`): all, or minimal (name, language, family size, and the members with ages; the default). Guests' own tickets never have it.
- The owner makes the website key on the server: `docker/website-key.sh` (`config website-key`). It writes the public half into `website.key` in `config.yaml` and prints the private half once. The owner pastes that into Settings, which checks that the two are one pair and keeps it as a sealed record. The server never keeps the private half. A new key (`--replace`) ends the codes already out, but not the barcodes.
- The codes are protobuf, deflated when that is smaller, then encrypted (`phone_code.js`). Admins choose how every QR code looks under Closet settings (`qr.*`, `look.js`): the shapes, the colors, and the app's icon (the default), their own picture or nothing in the middle. The website, and the login, invite and two-factor codes, look the same: an admin's unlocked laptop sends the look to the server, and each browser keeps the last one for while the closet is locked. Tickets have it in black. With the icon, no code is drawn as version 7, because it covers a mark that some scanners need there. Their own picture would cover that mark in versions 7 to 13 and 21 to 27, so on a screen the next version without one is used, and a ticket leaves the picture out.

**Accepted limits:** whoever has a ticket with a link can read what `ticket.link_info` allows and send changes, until "New QR code"; with hints, someone who already knows the family can check a guess against them; a volunteer accepts every change. A ticket printed offline opens on a phone once that laptop is online again. A change sent after a laptop went offline shows up at the check-in after. Undoing an accepted change does not bring the question back. A new website key ends every link. With info inside the code and `ticket.fill_form` on, anyone who scans a found ticket can read the family's name, language, ages and sexes. Anyone who scans the laptop's screen during "Send to phone" can read that family's info. Safari can erase what a phone remembers for the form after seven days without a visit; the QR code stays. Anyone who knows a barcode can make a change code, which is why a volunteer accepts it. The website's server briefly gets the barcode and the encrypted codes, to give them back as cookies that outlast Safari's seven days.

**To turn the form on:** run `docker/website-key.sh` on the server, as the owner, paste the private half it prints into Settings on an unlocked laptop, and run `docker/run_site.sh`. Then try a phone and the scanner.

**Done when:** a family's change goes from their own phone through the desk's scanner into the closet.

### The Google Sheet

Each collection day's check-ins go to their own tab of a Google Sheet that the owner keeps in her own Google account and shares view-only. No Google Cloud project: the sheet's own Apps Script (`static/google_sheet.txt`, copied from Closet settings) is deployed as a web app that runs as her, and its `connect` prints the web app's link and a secret.

- An admin pastes that line into Closet settings. It is kept as the sealed `google-sheet` settings record, so the server never sees it.
- Every unlocked laptop sends the days whose tab changed since it last sent them: a minute after a change, every 5 minutes, and from "Send now" on the Export page. A tab is the day's sheet of the Check-Ins export. Sending a day again replaces its tab, so laptops sending the same day do no harm.
- The script keeps tabs newest first by the day each was sent for, and writes text starting with `=`, `+`, `-` or `@` as text, not formulas.
- A secret that does not match is refused. Running `connect` again makes a new one, which ends the old.

### Phase 8: Pilot and switch

1. Turn on the remote backup, then restore one on another machine. The closet key and the access key are kept separately.
2. Done 2026-12-20: this project replaced the contents of the `MastersClosetTracker` repository with a force push, after a full backup of the old repository. `gitPushUpdate.sh` and automatic deployment point at it.
3. Put the app on its own device at its live address, create the closet, and check that it is healthy. Installed there 2026-12-20, deploying each push to `master` by itself. Left: the address and the closet.
4. Set up each laptop: disk encryption, browser, the laptop client from Account (it comes signed in), the closet key, PIN, the printer in Closet settings, and a test ticket.
5. Import once, after the old system's last use, then run one real collection day. The new app holds the official record for that day. The old system stays ready but is not used at the same time.
6. Fix what the day turned up and switch every laptop.
7. Turn the old hub, remote database and laptop apps off only when the project owner approves. The public website was replaced on its own (above), and printed QR passes still work.

**Going back:** if the pilot fails, return to the old system and enter that day's check-ins there from the new app's day export. Nothing old is changed or deleted before step 7.

**Done when:** one full collection day runs on the new app with every check-in synced and no need for the old one.

## If a laptop is lost

1. Disable its account and end its sessions. This stops it syncing.
2. If its disk was not encrypted, have every other laptop send its changes, then use "Replace closet key" on the Closet key screen.
3. Save the new key and send every user a new link.

Changes still unsent on another laptop are lost with the old key, because they are sealed with it. Replacing the key takes under a minute for a few thousand records. Practice this on a development machine with invented families before phase 8.

## Verification

- **Rules:** JavaScript matches the old Go results for every test case.
- **Offline:** load, cut the network, reload, enter the PIN, search, register, check in and print. Reconnect and confirm it syncs. Repeat with the server stopped.
- **Interrupted upload:** drop the connection after a save lands but before the reply. Nothing is duplicated or reported as a conflict.
- **Two browsers:** edit different fields, edit the same field, delete against edit, and check in the same family twice while both are offline. Repeat with one clock an hour wrong.
- **Updates:** a laptop that was offline during a release loads the new version and still sends its outbox.
- **Restore:** after the server is restored from a backup, browsers download everything again and keep unsent changes.
- **Remote backup:** upload to a test E2EEDB, fetch into an empty folder, restore there, and open the records with the closet key. With E2EEDB stopped, the closet keeps working and the Jobs screen shows the failure.
- **Replacing the key:** records saved on another laptop meanwhile are kept, and the old key opens and saves nothing afterwards.
- **Encryption:** search the database, logs, and local and remote backups for a known test name and the closet key, also with `encrypt_at_rest` off. Neither may appear.
- **PIN:** it locks after 30 idle minutes and on browser close. Ten wrong tries erase the key, and a new link recovers the unsent changes.
- **Access:** a viewer cannot write, a user cannot delete, and a disabled account is cut off and its laptop copy cleared on reconnect.
- **Import:** counts match, every record reads back the same, and no barcode is lost.
- **Printing:** a real 4x6 ticket from a Windows laptop, including offline and in a non-Latin language.
- **Speed:** on a real laptop with the full data, records are ready within 2 seconds after the PIN is accepted. Time the PIN check separately, since it is slow on purpose. If loading is slower, add an encrypted local snapshot.

## Still to decide

| Decision | Needed by | Default |
|---|---|---|
| Two safe places for the closet key, and for the backup's access key | Phase 7 | A password manager and an offline copy |
| When a laptop must next connect | Phase 8 | At least every 30 days, matching how long deletes are kept |
| Live address | Phase 8 | None |
| Date of the pilot day | Phase 8 | A quieter collection day |
| Approval to replace the repository, and later to retire the old system | Phase 8 | Wait for the project owner |
