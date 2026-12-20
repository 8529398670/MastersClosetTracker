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

Each staff member downloads it from Account, Laptop client. The button offers
this computer's kind; the others are links under it. The zip holds the program,
an installer and `client.json`, which names the closet and carries a one-time
sign-in for that account (7 days). Unzip it and open:

- Windows: `Install Masters Closet.bat`
- macOS: `Install Masters Closet.command`. macOS asks about a program it does
  not know: right-click it and choose Open.
- Linux: `install.sh`

It copies itself into the account's own folder, signs the laptop in, starts,
starts again at each login, puts Masters Closet among the computer's programs,
and opens the closet. No administrator is needed. The programs are not signed,
so Windows SmartScreen and macOS warn the first time.

The server builds every kind in its Docker image (`docker/Dockerfile`).
`scripts/build_client.sh` builds them into `.run/clients/` for a server run
from here.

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
| `install [<address>]` | Installs it for that closet, or the one in `client.json`, and replaces an older copy |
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
