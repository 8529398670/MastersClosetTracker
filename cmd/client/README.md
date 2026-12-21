# client

The laptop client: a small program on each closet laptop. The browser opens
the closet from it, at `http://127.0.0.1:5961`, instead of from the server.
It:

- **serves the closet's pages** from this computer. It downloads each release
  from the server, checks every file against the hashes the server lists in
  `/sw.js`, and serves the newest complete one, so the pages open with no
  network too. A page from it needs no service worker.
- **passes the page's calls on to the server** with its own sign-in, kept in
  `session.json`. The browser's own cookies never reach the server.
- **holds the closet key and the opened records** in memory while the closet
  is unlocked (`held.go`), so a page opened or reloaded meanwhile opens at once,
  with no PIN and nothing to decrypt again. Locking the closet, 30 minutes
  without use, or two minutes with no page open, ends that. The sealed copy and
  the PIN-sealed key stay in the browser, as without the client.
- **prints tickets** (`/print`), also for a page from the server itself.
- **keeps itself the server's version**: it checks hourly, downloads the build
  the server lists for this kind of computer, checks its hash, and restarts.

A laptop without it still works in the browser alone, as before.

## Getting it

On Account, Laptop client, pick the computer and choose Make the command. It
shows a one-line command and a 4-digit PIN. On the laptop, paste the command
into PowerShell (Windows) or Terminal (macOS, Linux). It fetches the program
with curl, installs it and removes the fetched copy.

The server writes the closet's address and a sign-in token into the end of
each copy it hands out (`server/clientstamp`); there is no zip or settings file
beside it. The link in the command works once, for an hour. A file fetched
with curl is not marked as downloaded, so neither the browser's download
checks nor Windows SmartScreen or macOS Gatekeeper stop it.

The token alone signs nothing in. Installed, the program opens the closet in
the browser, and every page asks for the PIN (`pin.go`) until it is typed:
then the program signs in as the account that made the command. The PIN works
for 7 days; five wrong ones use the token up, and a new command is needed.

When the closet was unlocked on the Account screen, the command also carries
the closet key, after `--key`. It never reaches the server: `install` opens
`/pair#<code>&k=<key>`, and the pages pass the key on, in the part of the
address a browser never sends, to the closet's own page, which takes it as a
sign-in link's (`static/js/closet/link.js`). The program keeps no copy. So the
laptop opens the closet with the closet PIN, not by asking for the key.

`install` copies itself into the account's own folder without the token,
starts, starts again at each login, and puts Masters Closet among the
computer's programs. No administrator is needed.

`scripts/build_client.sh` builds every kind into `.run/clients/`.
`gitPushUpdate.sh` runs it and copies them to the live server's `clients`
folder, which `docker/run.sh` mounts at `/app/clients`.

## The browser and the client

Only the browser it opened is let in. `install` and the icon open
`/pair#<code>`, a one-time code; the page sends it back and gets an HttpOnly,
SameSite=Strict cookie, remembered (hashed) in `settings.json`. Every other
request needs that cookie, the `Host` `127.0.0.1:5961`, a same-origin
`Sec-Fetch-Site`, and for changes the client's own `Origin`. Another browser
opens the closet from the icon, which lets it in the same way.

## Printing

Pick the printer in the closet, under Closet settings, This laptop. The list
is what the client sees, with the computer's default marked. The choice is
kept by what lasts about the printer, not its name: on macOS and Linux CUPS's
printer uuid and device address (a USB printer's has its serial number), on
Windows its device instance id (the same) and driver. When the computer renames
the printer, or it comes back on another USB port as "(Copy 1)", it is still
found. A printer that is not connected says so.

On a Mac or Linux, a network printer is asked what paper is in it. A ticket
goes on its own size when that is loaded, and otherwise at that size in the
middle of the smallest loaded paper it fits on. A printer that does not say,
such as one on a USB cable, gets the ticket's own size. On Windows, the paper
is the one set in the printer's preferences: set it to 4x6 for a label printer.

On Windows it draws the ticket at the printer's own dots and hands it to
Windows (GDI). On macOS and Linux it sends a PDF to CUPS over IPP. It runs no
other program to print.

## Commands

| Command | What it does |
|---|---|
| `install [<address>]` | Installs it for that closet, or the one written into it, and replaces an older copy |
| `open` | Opens the closet in the browser (what the icon does) |
| `uninstall` | Removes it, its sign-in and its kept pages |
| `serve` | Runs it here |
| `version` | Says which build it is |
| `-folder <path> <command>` | Keeps everything in `<path>`, for trying it without installing |

Its folder is `%LOCALAPPDATA%\MastersCloset`, `~/Library/Application
Support/MastersCloset` or `~/.config/MastersCloset`. Its log, `client.log`, never
holds a name or a barcode.

The fonts in `ticket/assets` are Comic Neue and Noto Sans (SIL Open Font
License).
