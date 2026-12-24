# Masters Closet Tracker

Checks families in at a clothing closet, from laptops with unreliable wifi. It is a web app, installed with Docker: laptops use it from the browser, and searching, registering, checking in and printing tickets keep working offline.

Family records are encrypted in the browser before they are sent. The server stores them and cannot read them.

It is a rewrite of the original app, [0187773933/MastersCloset](https://github.com/0187773933/MastersCloset).

**To set it up, see [INSTALL.md](INSTALL.md).**

## Parts

| Part | Where | What it does |
|---|---|---|
| Closet app | `main.go`, `server/`, `static/` | Sign-in, the screens, and the encrypted records |
| Public website | `site/` | The calendar, a family's QR code on their own phone, and the form for signing up or changing their info, which staff approve at the next check-in. Optional, in a container of its own |
| Print helper | `cmd/client/` | Prints tickets on a laptop's label printer. Optional: without it, tickets open in the browser's print window |

## Keys

| Key | Made by | Kept | If it is lost |
|---|---|---|---|
| Closet key | "Create the closet", in the browser | By you, in two safe places | The family records cannot be recovered |
| Server key, `config/secret.key` | `docker/run.sh`, on its first run | On the server, and in your own backup | The database cannot be read |
| Website key, private half | `docker/website-key.sh` | In the closet, encrypted | Make a new one: [INSTALL.md](INSTALL.md#replacing-the-website-key) |

## Everyday commands

Run these on the server, in the project folder.

| Command | What it does |
|---|---|
| `scripts/login.sh --docker` | Prints a new sign-in link for the owner |
| `docker/logs.sh` | Follows the app's log |
| `docker/restart.sh` | Restarts the app |
| `docker/update.sh` | Pulls the latest code and redeploys the app |
| `docker/run_site.sh` | Rebuilds and restarts the public website |
| `docker/restore.sh <backup.tar.gz>` | Puts a backup back |

## Scanners

A desk scanner must read QR codes and type what it reads, like a keyboard. To try a new one, scan the codes on **Scanner Test**, under **Admin**: they are like the ones on tickets, for families of different sizes, on the screen or printed.

The manuals of the scanners used so far are in [misc/scanner-manuals](misc/scanner-manuals/README.md), copied from the original app: [Eyoyo EY-H2](misc/scanner-manuals/eyoyo-ey-h2.pdf), [Honeywell Xenon 1900](misc/scanner-manuals/honeywell-xenon-1900.pdf) and [Netum NT-1228BL](misc/scanner-manuals/netum-nt-1228bl.pdf).

## Development

`scripts/run.sh` builds and runs the app from a checkout, without Docker. `scripts/install.sh`, or `scripts\install.bat` on Windows, also has it start with the computer: see [Without Docker](INSTALL.md#without-docker). `go test ./...` runs the tests, and `node scripts/check_phone_code.js` checks the QR codes between phones and the desk.

This repository is public. Never commit family data, keys, configs or logs.

## More

- [INSTALL.md](INSTALL.md): full setup, start to finish
- [PLAN.md](PLAN.md): design, decisions and accepted limits
- [misc/scanner-manuals/README.md](misc/scanner-manuals/README.md): the scanners' manuals, and where their common settings are
- [cmd/client/README.md](cmd/client/README.md): the print helper
- [config/config.example.yaml](config/config.example.yaml): every setting, explained
