# Setup

Install Masters Closet with Docker: the app and the public website each run in a container on the server. To try the app on one computer, see [Without Docker](#without-docker).

Steps 1 to 4 give a working closet. Steps 5 and 6 add the public website and the family info in tickets' QR codes.

You need a server with Docker and git, and an HTTPS address for the app from a reverse proxy or tunnel. The public website needs a second HTTPS address.

Run server commands in the project folder on the server.

## 1. Start the app

1. Get the code and run it once:

   ```bash
   git clone https://github.com/8529398670/MastersClosetTracker.git
   cd MastersClosetTracker
   docker/run.sh
   ```

   The first run writes `config/config.yaml` and `config/secret.key`, then stops.

2. Review `config/config.yaml`, in particular:

   | Setting | Value |
   |---|---|
   | `server.public_url` | The app's HTTPS address, such as `https://closet.example.org`. Sign-in links use it |
   | `server.secure_cookies` | `true` behind HTTPS |
   | `server.trust_proxy`, `server.trusted_proxies` | `true`, and where the proxy reaches the app from |
   | `docker.host_port` | The port on this machine that the proxy points at |

3. Back up `config/secret.key` somewhere safe. Nothing else can read the database.
4. Run `docker/run.sh` again. It prints the owner's sign-in link, which works once. For another, run `scripts/login.sh --docker`.

## 2. Create the closet

1. Open the sign-in link in a browser.
2. Go to **Closet Key** and press **Create the closet**.
3. Save the closet key it shows, in two places that are not the closet's laptops. It is shown once. **If every copy is lost, every family and visit is lost with it.**
4. Confirm that it is saved, and choose a 4-digit PIN.

## 3. Set up each laptop

1. Turn on disk encryption.
2. In an unlocked browser, make a sign-in link for that person under **Staff Accounts**, and open it on the laptop. A link made in an unlocked browser carries the closet key. With any other link, paste the closet key when asked.
3. Choose a PIN.

## 4. Set up printing

1. On the laptop, go to **Account**, **Print helper**, pick the kind of computer, and run the command it shows.
2. Under **Closet Settings**, **This laptop**, pick the printer.
3. Print a test ticket.

Without the print helper, tickets open in the browser's print window.

To check the laptop's scanner, scan the codes on **Scanner Test**, under **Admin**. The [scanner manuals](misc/scanner-manuals/README.md) have the codes that change its settings.

## 5. Start the public website

1. In `config/config.yaml`, under `website`:

   | Setting | Value |
   |---|---|
   | `enabled` | `true` |
   | `published_port` | The port on this machine that the website's proxy points at |
   | `calendar`, `ical` | The calendar's addresses, or empty |

2. Run `docker/run_site.sh`.
3. Point the website's HTTPS address at that port.
4. In the closet, unlocked and signed in as the owner, under **Settings**, set **Public Site Address** to that address, such as `https://example.org`.

Tickets now have a QR code that opens the website and keeps the family's barcode on their phone. Changing their info needs the website key, next.

## 6. Make the website key

The website key encrypts what families type on their phones, and the family info in tickets' QR codes. Until it is set up, both are off, whatever **Family Info in the Ticket's QR Code** says.

It has two halves. The public half goes in `config.yaml`. The private half goes in the closet, and is what reads the codes.

1. On the server, make the key and restart the website with it:

   ```bash
   docker/website-key.sh && docker/run_site.sh
   ```

2. Copy the private half: the line of 43 characters under "The private half, shown only now". The website's build lines come after it, so scroll up. **Keep the window open until step 4 is done.** It is shown once, and must not be sent to anyone.
3. On an unlocked laptop, signed in as the owner, go to **Settings**, **Website key**. Paste it into **Private half** and press **Save website key**.
4. The card should say **In use. It matches config.yaml.** Other laptops get the key when they sync.
5. Choose **Family Info in the Ticket's QR Code**, in **Closet Settings**:

   | Choice | What the code has, encrypted |
   |---|---|
   | All | Everything in Minimal, and their phone, email and address |
   | Minimal | Their name, language, family size, and members with ages |
   | Barcode only | Nothing but the barcode and check-in number |

6. **Fill In the Edit Form From a Ticket**, beside it, is on. A phone that scans a ticket then reads the Minimal part and fills in the form with it. So can anyone who finds the ticket. Phone, email and address are never readable, only whether the closet has them. It has the full name, whatever **Name on Ticket** says. Turn it off to keep everything readable only by the closet; the form then starts empty.

### Check it with a phone

1. Print a new ticket, or reprint one. Tickets printed before the key do not have the info.
2. Scan the ticket's QR code with a phone. The website opens with their code and **Edit my info**.
3. Press **Edit my info**. Their name and family members are filled in. What the closet does not have is an **Add** button, and what it has but the ticket does not show says **On file at the closet**. Change something small, and save.
4. Scan the phone's code at the desk. The change comes up beside the family, to accept or ignore.

To fill in everything, also their phone, email and address, use **Send to phone** on the laptop.

### If something is not right

| What you see | What to do |
|---|---|
| "There is no website key in config.yaml yet" | Do step 1, then reload the page. If it still says so, run `docker/restart.sh` |
| "Paste the private half that docker/website-key.sh printed" | Do steps 2 and 3 |
| "That is not the private half of the website key in config.yaml" | Copy the whole line again. If it is gone, replace the key, below |
| No **Edit my info** on the phone | The website has no key. Run `docker/run_site.sh`, then reload the page |
| The ticket's link ends after the barcode and check-in number | The closet has no private half, or the setting is **Barcode only** |

### Replacing the website key

Do this if the private half was lost before it was saved, or someone else saw it:

```bash
docker/website-key.sh --replace && docker/run_site.sh
```

Then do steps 2 to 4 again. Codes already on families' phones and the info in printed tickets stop working. Their barcodes still work.

## 7. Backups

The app makes a backup every day in its data folder and keeps seven. That does not help if the server is lost, so also turn on the remote copy:

1. Make a folder in [E2EEDB](https://github.com/8529398670/E2EEDB) used for nothing else, and a read and write access key for it.
2. Set `backups.remote_url` in `config/config.yaml` to E2EEDB's address.
3. As the owner, add the access key on the **Jobs** screen.

Keep that access key and the closet key away from the server. Rebuilding needs both. [PLAN.md](PLAN.md#backups) has the recovery steps.

## Without Docker

For trying the app on one computer, or an internal one. It has none of the container's isolation, no public website, and does not offer the print helper's downloads. Use Docker for the real closet.

You need [Go](https://go.dev/dl/) and the code. In the project folder, as your normal account:

| System | Command |
|---|---|
| Linux with systemd, macOS | `scripts/install.sh` |
| Windows | `scripts\install.bat` |

It builds the app, starts it, and has it start with the computer, before anyone signs in. It asks for an administrator once, to register with the system, and prints the owner's sign-in link the first time. A Mac with FileVault starts it once the disk is unlocked.

Run the same command again after getting new code or moving the folder. To remove it, add `uninstall`: the config, key and database stay.
