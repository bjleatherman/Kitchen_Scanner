# Setup

Steps 1 to 4 set up the site, and step 5 a scanner. Step 4 can wait until your Kroger app is ready.

If you started setting up Cloudflare Access for `grocery-scanner.app`, delete that Access application. It would put a second login in front of this one and block the scanners.

## 1. Run it locally

Follow "Try the site on your computer" in the [README](../README.md).

## 2. Put the site on Cloudflare

```sh
cd site
npx wrangler login
npm run deploy                       # creates the database and adds its ID to wrangler.jsonc
npm run db:migrate:remote            # creates the tables
openssl rand -hex 32                 # makes a key for encrypting Kroger logins
npx wrangler secret put TOKEN_KEY    # paste the key here
```

Commit the `database_id` that the deploy adds to `wrangler.jsonc`. It isn't a secret. Keep a private copy of `TOKEN_KEY`: if it changes, everyone has to connect Kroger again.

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

Install [PlatformIO](https://platformio.org/install), then plug the board in over USB.

**When only the barcode scanner has arrived**, use the bench build. It prints every read with its timing and never uses Wi-Fi. Measure the voltage on the scanner's TX pin before wiring it. It must be 3.3 V.

```sh
cd firmware
pio run -e bench -t upload && pio device monitor
```

**When everything is wired up:**

```sh
pio run -e device -t upload && pio device monitor
```

The same build goes on every scanner. Its lights blink blue until it is set up:

1. On the site, open Settings and choose **Add a scanner** to get a code.
2. On a phone, join the Wi-Fi network called **Kitchen Scanner** and fill in the page that opens.

To change the Wi-Fi or move the scanner to another account later, hold the BOOT button for 3 seconds.

To test against your computer instead of the live site, start the site with `npm run dev -- --ip 0.0.0.0`, then use your computer's address:

```sh
SITE_URL=http://192.168.1.20:8787 pio run -e local -t upload
```

| Part and pin | XIAO pin |
| --- | --- |
| Scanner TX, RX | D1, D3 |
| Distance sensor SDA, SCL, GPIO | D4, D5, D0 |
| Buzzer | D6 |
| Light strip data | D7 |

Pins are set in `firmware/include/config.h`.
