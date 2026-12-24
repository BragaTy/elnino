# Hosting ElNino (fork, LAN host and GitHub Pages)

ElNino is a static site: `index.html` plus `src/`, `styles.css`, `project-logo.png`,
`elfldr.elf` and `payloads/`. Any HTTPS host works — but the PS5 will not be steered
to it by typing a URL, which is what this page explains.

## 1. Put the fork on GitHub Pages

1. Fork `BreadJS/elnino` (or push this repo) to `https://github.com/<user>/elnino`.
2. In the repo: **Settings → Pages → Source: Deploy from a branch → `main` / `/ (root)`**.
3. Wait for the first build, then the site lives at:

   `https://<user>.github.io/elnino/`

   Note the sub-path `/elnino/`: the site is served from a directory, not from the
   domain root.

## 2. Why the PS5 never opens your URL directly

The **User's Guide** button on the PS5 always opens

```
https://manuals.playstation.net/document/<lang>/ps5/
```

No matter what you set in the browser, that is the first page. So two things must be
true for your own files to load:

* **DNS** for `manuals.playstation.net` must answer with the IP of the machine that
  serves the page (the PS5 resolves the name; the community DNS `45.56.67.85` does
  exactly this and points at the official host).
* **An HTTPS server** must be listening on that IP, port 443, and answer for the host
  `manuals.playstation.net` with a certificate whose CN/SAN is that name. A
  **self-signed** certificate is fine: the PS5 shows a "not secure" prompt, accept it
  and continue. (A cert for a different host name is rejected before you get a prompt.)

`tools/host.js` does both jobs in one process: a DNS server on UDP 53 that returns
your LAN IP for `manuals.playstation.net` (and NXDOMAIN for the other PlayStation
domains, so the console cannot reach its update servers), and an HTTPS server on TCP
443 that maps `/document/<lang>/ps5/...` onto the local `--root` folder.

## 3. Option 1 — community DNS (official site only)

Set the PS5 **Primary DNS** to `45.56.67.85` and open the User's Guide. It serves the
official `BreadJS` ElNino from `/document/en/ps5/` — **not your fork**, and not a
GitHub Pages mirror. Quickest path, no PC needed.

## 4. Option 2 — recommended for a fork: run the host on your PC

On a PC on the same network as the PS5:

```bash
node tools/host.js --ip <YOUR_LAN_IP> --root . --upstream 8.8.8.8
```

* `--ip` is the PC's address as seen by the PS5 (e.g. `192.168.1.50`). It is also what
  the DNS answers hand out; omit it and the first non-loopback IPv4 is used.
* `--root .` serves this repository: `index.html` at `/document/en/ps5/`, `src/...`
  underneath, `elfldr.elf` at the root.
* `--upstream 8.8.8.8` is the resolver used for every non-PlayStation name.

Then on the PS5: **Settings → Network → Set Up Internet Connection → your connection →
Advanced Settings → DNS Settings → Manual → Primary DNS = the PC's IP**, leave
**Secondary DNS empty**, and open the **User's Guide**. The page loads from your PC.

## 5. Option 3 — local host as DNS + HTTPS only (loads GitHub Pages)

If you would rather the PS5 fetch the site from GitHub Pages while DNS and the
certificate still come from your PC, run the host with `--redirect` and an empty root:

```bash
mkdir -p /tmp/elnino-empty
node tools/host.js --ip <YOUR_LAN_IP> --root /tmp/elnino-empty --redirect https://<user>.github.io/elnino/
```

Every request that does not match a local file (which is all of them, the root is
empty) is answered with `302 Location: https://<user>.github.io/elnino/` instead of
404, so the PS5 ends up on your GitHub Pages copy. Same PS5 DNS steps as option 2.

## 6. Certificate

`tools/host.js` generates `certs/localhost.pem` automatically with `openssl` if it is
missing (key and cert in the same PEM, SAN `manuals.playstation.net`). Override the
location with `--cert <file>`. To make one by hand:

```bash
mkdir -p certs
openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout certs/localhost.pem -out certs/localhost.pem \
  -days 3650 -subj /CN=manuals.playstation.net \
  -addext subjectAltName=DNS:manuals.playstation.net
```

Both `-keyout` and `-out` must point at the same file: the server reads it as one
combined key+cert PEM.

## 7. Notes

* Leave the **Secondary DNS empty** — a fallback resolver can answer
  `manuals.playstation.net` with the real Internet address and the page will fail to
  load.
* Other PlayStation/Sony domains are answered NXDOMAIN on purpose, so the console
  does not update itself while you work.
* Ports 53/UDP and 443/TCP are privileged: on Windows run the shell **as
  administrator**, on Linux/macOS use `sudo`. A port already in use fails loudly at
  startup (`--bind`/`--port`/`--dns-port` change the listeners).
* Useful flags: `--log <file>` appends every request and DNS match to a file,
  `--cert <pem>`, `--root <dir>`, `--upstream <ip>`.

## 8. Troubleshooting

* **"Something failed — please restart your PS5 and reload this page to try again."**
  The chain is timing/heap sensitive; most verdicts on 14.23 are intermittent. The
  page already retries twice on its own (see the Logs panel: it prints a hint for the
  verdict and a `↻ Retrying automatically (1/2)…` banner). If all attempts fail:
  clear the cache in the **PS5 recovery menu** (Safe Mode → Clear Cache), power the
  console off for a few minutes, then open the User's Guide again.
* **Page loads but the chain never starts** — `src/main.js` did not load: check the
  Logs panel for 404s in `tools/host.js` output; in Option 3 the redirect target must
  end with a slash.
* **Certificate warning / `ERR_CERT_*`** — accept the prompt on the PS5; if there is
  none, the certificate name does not match `manuals.playstation.net` (regenerate
  with the SAN above).
* **DNS "miss" lines in the log for unrelated domains** — expected; only
  `manuals.playstation*` is answered locally.
