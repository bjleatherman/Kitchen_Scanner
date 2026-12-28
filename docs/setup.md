# Setup

Steps 1 to 4 set up the site, and step 5 the board. The site works without Kroger, so you can do step 4 whenever your Kroger app is ready.

## 1. Run it locally

Follow "Try the site on your computer" in the [README](../README.md).

## 2. Put the site on Cloudflare

```sh
cd site
npx wrangler login
npm run deploy                          # creates the database and adds its ID to wrangler.jsonc
npm run db:migrate:remote               # creates the tables
openssl rand -hex 32                    # makes a token for the board; copy it
npx wrangler secret put DEVICE_TOKEN    # paste it here
```

Commit the `database_id` that the deploy adds to `wrangler.jsonc`. It isn't a secret.

Every page answers "Login is not set up" until step 3 is done. That is deliberate.

## 3. Turn on the login

The site uses Cloudflare Access, which can email you a one-time code. No Google Cloud project is needed.

1. In the Cloudflare dashboard, open Zero Trust and add a self-hosted Access application for the site's address, with a policy that allows only your email.
2. Add a second application for the same address with the path `api/device`, and give it a **Bypass** policy for everyone. The board can't do a login, so it uses `DEVICE_TOKEN` instead.
3. In `site/wrangler.jsonc`, set `ACCESS_TEAM_DOMAIN` (such as `yourname.cloudflareaccess.com`) and `ACCESS_AUD` (the first application's audience tag), then run `npm run deploy`.

## 4. Connect Kroger

1. In your Kroger developer app, use the Production environment and the `product.compact` and `cart.basic:write` scopes.
2. Set its redirect address. For local testing that is `http://localhost:8787/kroger/callback`. For the live site it is `https://YOUR-SITE/kroger/callback`.
3. Add the app's ID and secret. Locally they go in `site/.dev.vars`. For the live site:

   ```sh
   npx wrangler secret put KROGER_CLIENT_ID
   npx wrangler secret put KROGER_CLIENT_SECRET
   ```

   Also set `KROGER_REDIRECT_URI` in `wrangler.jsonc` to the live address and deploy.
4. On the site, open Settings and choose Connect Kroger.

The first scan after this adds a real item to your real cart.

## 5. The board

Install [PlatformIO](https://platformio.org/install), then plug the board in over USB.

**When only the scanner has arrived**, use the bench build. It prints every read with its timing and never uses Wi-Fi. Measure the voltage on the scanner's TX pin before wiring it. It must be 3.3 V.

```sh
cd firmware
pio run -e bench -t upload && pio device monitor
```

**When everything is wired up:**

```sh
cp include/secrets.example.h include/secrets.h   # then fill it in
pio run -e device -t upload && pio device monitor
```

To test against your computer instead of the live site, start the site with `npm run dev -- --ip 0.0.0.0` and set `SITE_URL` to your computer's address, such as `http://192.168.1.20:8787`.

| Part and pin | XIAO pin |
| --- | --- |
| Scanner TX, RX | D1, D3 |
| Distance sensor SDA, SCL, GPIO | D4, D5, D0 |
| Buzzer | D6 |
| Light strip data | D7 |

Pins are set in `firmware/include/config.h`.
