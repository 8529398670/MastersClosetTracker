# client

The print helper: a small program on each closet laptop. The closet opens in
the browser from its own server, as anywhere else, and its pages send tickets
to this program at `http://127.0.0.1:5961`, which prints them on the label
printer. It answers only the closet's own origin, and only `/status` (the
printers it sees) and `/print`. It holds no sign-in, no closet key and no
records.

It keeps itself the closet's build: it checks hourly, downloads the build the
server lists for this kind of computer (`/api/client/version`,
`/api/client/binary`, both public), checks its hash, and restarts.

A laptop without it still works: tickets open in the browser's print window.

## Getting it

On Account, Print helper, pick the computer. It shows a one-line command to
paste into PowerShell (Windows) or Terminal (macOS, Linux) on that laptop. It
fetches the program with curl, runs `install` with the closet's address, and
removes the fetched copy. A file fetched with curl is not marked as
downloaded, so neither the browser's download checks nor Windows SmartScreen
or macOS Gatekeeper stop it. Nothing in the command is secret.

`install` copies itself into the account's own folder, starts, starts again at
each login, puts Masters Closet among the computer's programs (it opens the
closet in the browser), and opens the closet. No administrator is needed.

`scripts/build_client.sh` builds every kind into `.run/clients/`.
`gitPushUpdate.sh` runs it and copies them to the live server's `clients`
folder, which `docker/run.sh` mounts at `/app/clients`.

## Printing

Pick the printer in the closet, under Closet settings, This laptop. The list
is what the helper sees, with the computer's default marked, and for each
printer its model, its ID and the paper loaded in it. Fax queues are left out.

The choice is kept by what lasts about the printer, not its name. Its ID is
the device's own: a network printer's uuid (the same on a Mac and on Windows,
where it is the print queue's container), or a USB printer's serial number.
CUPS's queue uuid and address, and Windows's device instance id, are kept too.
When the printer is renamed, on the computer or on the network, or it comes
back on another USB port as "(Copy 1)", it is still found; without an ID, by
its model and then its name. A printer that is not connected says so.

On a Mac or Linux, a network printer is asked what paper is in it, when the
helper starts and whenever the list is shown. A ticket goes on its own size
when that is loaded, and otherwise at that size in the middle of the smallest
loaded paper it fits on. One that is asleep and does not answer in time gets
the paper it last said it had, or else the paper CUPS set up for it. A printer
on a USB cable, which does not say, gets the ticket's own size. On Windows,
the paper is the one set in the printer's preferences: set it to 4x6 for a
label printer.

On Windows it draws the ticket at the printer's own dots and hands it to
Windows (GDI). On macOS and Linux it sends a PDF to CUPS over IPP. It runs no
other program to print.

## Commands

| Command | What it does |
|---|---|
| `install <address>` | Installs it for that closet, and replaces an older copy |
| `open` | Opens the closet in the browser (what the icon does) |
| `uninstall` | Removes it and its settings |
| `serve` | Runs it here |
| `version` | Says which build it is |
| `-folder <path> <command>` | Keeps everything in `<path>`, for trying it without installing |

Its folder is `%LOCALAPPDATA%\MastersCloset`, `~/Library/Application
Support/MastersCloset` or `~/.config/MastersCloset`. Its log, `client.log`, never
holds a name or a barcode.

The fonts in `ticket/assets` are Comic Neue and Noto Sans (SIL Open Font
License).
