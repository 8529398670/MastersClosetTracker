# client

The print helper: a small program on each closet laptop. The closet opens in
the browser from its own server, as anywhere else, and its pages send tickets
to this program at `http://127.0.0.1:5961`, which prints them on the label
printer. It answers only the closet's own origin, and only `/status` (the
printers it sees) and `/print`. It holds no sign-in, no closet key and no
records.

It keeps itself the closet's build: it checks hourly, downloads the build the
server lists for this kind of computer (`/api/client/version`,
`/api/client/binary`, both public), checks its SHA-512, and restarts.

A laptop without it still works: tickets open in the browser's print window.

## Getting it

On Account, Print helper, are the numbered steps, from what to have ready to a
test ticket. Pick the computer, and it shows a one-line command to
paste into PowerShell (Windows) or Terminal (macOS, Linux) on that laptop. It
fetches the program with curl, checks its SHA-512 against the one the page got
from `/api/client/version`, runs `install` with the closet's address, and
removes the fetched copy. A download that does not match is never run: it was
cut short or changed on the way, or the closet has a newer build than the page,
which a reload of Account fixes. The hash and the program come from the same
server, so this does not guard against the server itself being taken over. A file fetched with curl is not marked as
downloaded, so neither the browser's download checks nor Windows SmartScreen
or macOS Gatekeeper stop it. Nothing in the command is secret.

`install` copies itself into the account's own folder, has the system start it
and keep it running (below), puts Masters Closet among the computer's programs (it opens the
closet in the browser), and opens the closet. No administrator is needed.

`scripts/build_client.sh` builds every kind into `.run/clients/`.
`gitPushUpdate.sh` runs it and copies them to the live server's `clients`
folder, which `docker/run.sh` mounts at `/app/clients`.

## Always running

Nobody has to start it. The system starts it, and starts it again if it ends:

| System | Kept running by | Starts | Back after a crash |
|---|---|---|---|
| Windows | The Run key, and a scheduled task (`MastersCloset-<account id>`) that starts it when it is not running | At sign-in | Within a minute |
| macOS | A launchd agent (`org.masterscloset.client`) | At sign-in | Within seconds |
| Linux | A systemd service of the account (`masters-closet.service`), with lingering on | With the computer | Within seconds |

It belongs to the account that installed it, not to the whole computer: on
Windows, printers and their preferences are the account's own, and a system
service would not see them. Each account that uses the closet on a laptop
installs it once.

A Linux without systemd starts it at sign-in only. A copy installed before this
is changed over when it updates itself.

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

Every ticket goes on its own sheet, on one side, even when the printer is set
to print on both. The printer's own setting is not changed. A laptop without
the helper prints from the browser, which follows the print window's own
two-sided setting.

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
| `keep` | Runs it here unless it is already running (what the Windows task runs) |
| `version` | Says which build it is |
| `-folder <path> <command>` | Keeps everything in `<path>`, for trying it without installing |

Its folder is `%LOCALAPPDATA%\MastersCloset`, `~/Library/Application
Support/MastersCloset` or `~/.config/MastersCloset`. Its log, `client.log`, never
holds a name or a barcode.

The fonts in `ticket/assets` are Comic Neue and Noto Sans (SIL Open Font
License).
