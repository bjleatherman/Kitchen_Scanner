# Kitchen Scanner

A scanner that sits over the trash can. Hold up something you've used up, it beeps, and a replacement goes into your Kroger cart. You review the cart and place the order yourself.

Anyone with a Google account can sign up. Each household has its own scanners, scans, lists and Kroger connection, and can invite more people to share them.

**Status: early.** The site is live, and signing in with Google and connecting Kroger work. No scan has reached a real Kroger cart yet, and the firmware compiles but hasn't run on the real board. See [what still needs checking](docs/to-verify.md).

| Folder | What it is |
| --- | --- |
| `firmware/` | Code for the Seeed XIAO ESP32-S3 Sense (PlatformIO, Arduino) |
| `site/` | Cloudflare Worker and D1 database: scans, shopping list, Kroger connection, settings |
| `shared/` | Barcode test cases that the board and the site must agree on |
| `docs/` | [Setup](docs/setup.md), [board-to-site messages](docs/device-api.md), [test site](docs/test-site.md), [photo reading](docs/photo-reading.md), [things to verify](docs/to-verify.md) |

## Try the site on your computer

Needs Node 22 or newer. You don't need a Cloudflare, Google or Kroger account for this.

```sh
cd site
npm install
cp .dev.vars.example .dev.vars
npm run dev
```

Open <http://localhost:8787> and sign in with any made-up email. Use a second email in a private window to see that accounts are separate.

To pretend to be a scanner, choose Settings, then Add a scanner, and trade the code for a token:

```sh
curl http://localhost:8787/api/device/pair -d '{"code":"ABCD-EFGH"}'

curl http://localhost:8787/api/device/scans \
  -H "Authorization: Bearer THE_TOKEN" \
  -d '{"scan_id":"00000000000000000000000000000001","code":"011110417008","age_ms":0}'
```

Use a new `scan_id` each time, because a repeated one counts as a resend of the same scan.

Or skip the commands: `npm run dev:test` starts the [test site](docs/test-site.md), which has a page for simulating scans.

## Tests

```sh
cd site && npm run typecheck && npm test
cd firmware && make test        # needs only a C++ compiler
```

## What happens to a scan

1. The board accepts a barcode only while an item is held up close, and ignores the same barcode for 10 seconds.
2. It beeps at once and sends the scan in the background.
3. If Kroger knows that exact barcode, or your household has already picked a product for it, one goes into your cart.
4. If nobody knows the item, the lights count down while you turn its front to the camera. An AI reads the brand, product and size from that photo.
5. Anything not in your cart waits on the site under "Needs you", with its photo and what the photo says. Pick the product once and it's automatic from then on.

Choose your store, and pickup or delivery, in Settings to see what's in stock there. That is only information: a scanned item goes into the cart either way.

Kroger's public API can only add to a cart. Wrong items have to be removed in Kroger's own app.

This repository is public. Secrets belong in `site/.dev.vars` (ignored by git) or in `wrangler secret put`, never in a commit. The firmware holds none: each scanner gets its own token when it is paired.
