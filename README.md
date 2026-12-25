# BRAGATECH

A PS5 WebKit jailbreak chain for firmware **14.42**, **14.40**, **14.23**, **14.22**, **14.20**, **14.10** and **14.00**, built on **ElNino** by **BreadJS**, **Ascend** & **GK1899**.

Open the page in the PS5 browser and the chain runs automatically — all output
shows live in the on-screen **Logs** panel. It runs on any plain static/HTTPS
host (network telemetry is off by default); just make sure `elfldr.elf` is
served at the site root.

## How to use

1. On your PS5, go to **Settings → Network → Set Up Internet Connection**, edit
   your connection, and set the **Primary DNS** to **`45.56.67.85`** (or the
   newer `151.80.59.238`). Leave the **Secondary DNS** empty.
2. Open the **User's Guide** from Settings — with the DNS set, this opens the
   browser.
3. In that browser, go to **`https://bragaty.github.io/elnino/`**. The chain
   starts on its own — watch the Logs panel.
4. When it finishes, the bundled `elfldr.elf` autoloads the **Payload Manager
   v0.6.6** (`http://<PS5-IP>:8084`). Copy **kstuff** to a USB drive at
   `pldmgr/kstuff.elf` — the Payload Manager finds it there.

Using a fork, or hosting it yourself on your LAN? See
[`docs/HOSTING.md`](docs/HOSTING.md) — GitHub Pages setup, the local DNS+HTTPS
host (`tools/host.js`) and why the PS5 always opens
`https://manuals.playstation.net/document/<lang>/ps5/` first.

## Supported firmware

| Firmware | Status |
| :------: | :----- |
| 14.42    | 🟢 Supported |
| 14.40    | 🟢 Supported |
| 14.23    | 🟢 Supported |
| 14.22    | 🟢 Supported |
| 14.20    | 🟢 Supported |
| 14.10    | 🟢 Supported |
| 14.00    | 🟢 Supported |

## Credits

- **BreadJS**, **Ascend** & **GK1899** — authors
- **SSN (Jaden Miller)** — gave us userland R/W
- **TFujiwara** — gave NaN subscription for GLM 5.3
- **discodrew** — for using Claude subscription
- **UnknownLabs community** — thanks for the ride and the fun calls

## PR Credits

- **n13ldo** — small fixes for 14.00 support
- **siddhi ^^** — 14.40 and 14.42 support
