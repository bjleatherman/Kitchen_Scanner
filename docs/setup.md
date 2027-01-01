# Setup

Steps 1 to 4 set up the site, and step 5 a scanner. [Automatic deploys](#automatic-deploys) come last. Step 4 can wait until your Kroger app is ready.

If you started setting up Cloudflare Access for `grocery-scanner.app`, delete that Access application. It would put a second login in front of this one and block the scanners.

## 1. Run it locally

Follow "Try the site on your computer" in the [README](../README.md).

## 2. Put the site on Cloudflare

```sh
cd site
npx wrangler login
npx wrangler d1 create kitchen-scanner   # answer no if it offers to edit the config
```

Put the `database_id` it prints on the `DB` line in `wrangler.jsonc`, and commit it. It isn't a secret. Then:

```sh
npm run deploy
npm run db:migrate:remote            # creates the tables
openssl rand -hex 32                 # makes a key for encrypting Kroger logins
npx wrangler secret put TOKEN_KEY    # paste the key here
```

Keep a private copy of `TOKEN_KEY`: if it changes, everyone has to connect Kroger and add their AI key again.

The address `grocery-scanner.app` is already set in `wrangler.jsonc`. To use another one, change both `routes` and `SITE_URL`.

## 3. Turn on Google sign-in

1. In your Google Cloud project, create an OAuth client of type **Web application**. Make a new one rather than reusing the one for Cloudflare Access.
2. Add these redirect addresses:
   - `https://grocery-scanner.app/auth/google/callback`
   - `http://localhost:8787/auth/google/callback`
3. Put the client ID in `GOOGLE_CLIENT_ID` in `site/wrangler.jsonc`, then:

   ```sh
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   npm run deploy
   ```

While the Google app is in **Testing**, only the test users you list can sign in. To let anyone sign up, publish it from its **Audience** page.

To let in only certain people, whatever Google's setting is, give the site a list of their Google addresses, separated by commas:

```sh
npx wrangler secret put ALLOWED_EMAILS
```

Anyone you invite to your household has to be on it too. Run the command again to replace the whole list. To open the site to everyone, remove it with `npx wrangler secret delete ALLOWED_EMAILS`.

## 4. Connect Kroger

1. In your Kroger developer app, use the Production environment and the `product.compact` and `cart.basic:write` scopes.
2. Set the redirect address to `https://grocery-scanner.app/kroger/callback`. For local testing, also add `http://localhost:8787/kroger/callback`.
3. Add the app's ID and secret. Locally they go in `site/.dev.vars`. For the live site:

   ```sh
   npx wrangler secret put KROGER_CLIENT_ID
   npx wrangler secret put KROGER_CLIENT_SECRET
   ```

4. On the site, open Settings and choose Connect Kroger. Each household connects its own Kroger account.

The first scan after this adds a real item to your real cart.

## 5. A scanner

Install [PlatformIO](https://platformio.org/install) 6.2.0 or newer, then plug the board in over USB.

**When only the barcode scanner has arrived**, use the bench build. It prints every read with its timing and never uses Wi-Fi. Measure the voltage on the scanner's TX pin before wiring it. It must be 3.3 V.

```sh
cd firmware
pio run -e bench -t upload && pio device monitor
```

**For daily use**, one build reads with the scanner module and with the board's own camera. It works with either one missing, so nothing has to be flashed again when a part is added. See [Read barcodes with the camera](camera-reader.md).

```sh
pio run -e camera -t upload && pio device monitor
```

The monitor says `Scanner module found.` within a few seconds if the module is wired up. The Waveshare Module (D) needs no setup: its factory settings are UART, 9600 baud and continuous mode, and the firmware shortens its pause between reads each time it starts. Its lights go off and on together with the light strip: after 45 seconds without an item, the firmware switches it to a mode in which it doesn't look. That needs the distance sensor. If its ring still lights up, or stays on, press **b** in the monitor to try its sense mode instead. If its settings were changed, scan the factory reset code in its manual.

The `device` build reads with the module only.

The same build goes on every scanner. Its lights blink blue until it is set up:

1. On your phone, open the site, then Settings, then **Add a scanner**. Enter your Wi-Fi name and password. The page puts them in a QR code with a pairing code, without sending them to the site.
2. Hold the phone about 20 cm in front of the scanner's camera, or its scanner module. It beeps, joins your Wi-Fi and pairs. The page moves on by itself. Without the scanner module, this can take 15 seconds, because the camera only looks now and then.

Amber lights and a doorbell sound mean it couldn't connect. Fix the details and show it the new code. To try the same code again, take the phone away for 3 seconds first.

**If it won't read the code,** choose **Type a code instead** on that page. Join the Wi-Fi network called **Kitchen Scanner** and fill in the page that opens. The scanner tries the Wi-Fi and the code while you wait, and says what to fix if either is wrong.

To change the Wi-Fi or move the scanner to another account later, hold the BOOT button for 3 seconds, or hold the photo button on D2 for 3 to 10 seconds and let go. Holding the photo button for 10 seconds restarts the scanner instead. If the router stops accepting the saved password after a restart, the scanner opens setup by itself and says so on the page.

To test against your computer instead of the live site, start the site with `npm run dev -- --ip 0.0.0.0`, then use your computer's address:

```sh
SITE_URL=http://192.168.1.20:8787 pio run -e local -t upload
```

| Part and pin | XIAO pin |
| --- | --- |
| Scanner TX, RX | D1, D3 |
| Distance sensor (VL53L4CX) SDA, SCL, GPIO | D4, D5, D0 |
| Debug screen (SSD1306, 128 x 64, I2C), optional: SDA, SCL | D4, D5, next to the distance sensor's |
| Photo button, optional: one side to the pin, the other to GND | D2 |
| Buzzer | D6 |
| Light strip data | D7 |

Pins are set in `firmware/include/config.h`.

**The debug screen** also needs 3V3 and GND. Go by the labels on its pins: some makes have GND and VCC the other way around, and swapping them can destroy the screen. The scanner finds it within about a second of being plugged in, and carries on when it's pulled out. It shows what the scanner is doing, the Wi-Fi signal, the distance, the scanner module and camera, the lens position and sharpness, the last barcode and what became of it, and the firmware and address in turn. It goes dark after 10 minutes without use, because these screens wear out, and lights up when something comes close.

## Automatic deploys

GitHub Actions runs the site tests and firmware builds on every pull request. When a change reaches `main`, Cloudflare's Workers Builds tests the site again and deploys it. It doesn't wait for GitHub Actions, so the build command below is what stops a broken site from going live.

In the Cloudflare dashboard, open **Workers & Pages**, `kitchen-scanner`, **Settings**, **Builds**, and connect this repository. If the page says the project is disconnected from your Git account, choose **Manage** and give Cloudflare's GitHub app access to the repository. Until then, merges don't deploy.

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Preview builds (other branches) | Off |
| Root directory | `site` |
| Build command | `npm run typecheck && npm test` |
| Deploy command | `npx wrangler d1 migrations apply DB --remote && npx wrangler deploy` |
| Watch paths, include | `site/*`, `shared/*`, `firmware/*` |

Cloudflare's docs don't list database access among the permissions of the token it creates for builds. Under **My Profile**, **API Tokens**, edit that token and add **Account, D1, Edit**.

Secrets stay on the Worker, and deploys keep them. Everything under `vars` in `wrangler.jsonc` is replaced by what is on `main`, so change those values in the repository and not in the dashboard.

**Database changes** run just before the new code goes live, so the old code runs on the new tables for a moment. Add columns and tables first, and remove old ones in a later change. Never edit a migration that has already run.

**To undo a bad deploy**, open the Worker's **Deployments** page and roll back, then revert the change on `main`. This doesn't undo database changes.

Scanners aren't updated automatically. Their firmware goes on over USB, as in step 5.

**To see if a scanner is up to date,** open it under Settings on the site. It compares the board's code with the code on the site's branch when the site was last deployed, so `firmware/*` has to be in the watch paths above. Changes to the site alone don't make a scanner look outdated. Without the site, press **v** in the monitor to see what's on the board, and run `pio run -e camera -t latest` to see the newest on GitHub.
