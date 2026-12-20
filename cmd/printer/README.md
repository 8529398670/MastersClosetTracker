# printer

The print helper: a small program on each laptop that draws the ticket and
sends it to the label printer. The closet's page reaches it at
`http://127.0.0.1:5961`, so it works offline. It answers only the closets it
was installed for.

Build it for the laptops, with the address they open the closet at:

    scripts/build_printer.sh https://closet.example.org

That makes one zip for each kind of computer in `dist/`. On the laptop, unzip
it and open `install.bat` (Windows) or `install.command` (macOS). It copies
itself into the account's own folder, starts, and starts again at each login.
No administrator is needed. macOS asks about a program it does not know:
right-click `install.command` and choose Open.

Then pick the printer in the closet, under Closet settings, This laptop.

On a Mac or Linux, a network printer is asked what paper is in it. A ticket goes on its
own size when that is loaded, and otherwise at that size in the middle of the
smallest loaded paper it fits on, so the printer does not stop to ask for other
paper. A printer that does not say, such as one on a USB cable, gets the
ticket's own size. On Windows, the paper is the one set in the printer's
preferences: set it to 4x6 for a label printer.

| Command | What it does |
|---|---|
| `install <address>...` | Installs it for these closets, and replaces an older copy |
| `uninstall` | Removes it |
| `serve` | Runs it here |
| `version` | Says which build it is |

Its log is `printer.log` in its folder: `%LOCALAPPDATA%\MastersClosetPrinter`
or `~/Library/Application Support/MastersClosetPrinter`. It never holds a name
or a barcode.

It is one Go program and runs no other to print. On Windows it draws the ticket
at the printer's own dots and hands it to Windows (GDI). On macOS and Linux it
sends a PDF to the system's own printing (CUPS) over IPP. It also prints on
Linux, but there is no installer for it: run `printer serve`.

The fonts in `ticket/assets` are Comic Neue and Noto Sans (SIL Open Font
License).
