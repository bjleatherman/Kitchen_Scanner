# The test site

A second copy of the site at `test.grocery-scanner.app`, with a **Simulate** page. It has its own Worker (`kitchen-scanner-test`), database and sign-ins, so nothing done there touches the live site.

- **It can't fill a real cart.** Kroger is replaced by a pretend one (`site/src/pretend-kroger.ts`), including its sign-in page.
- **It isn't open to strangers.** Only the Google accounts in the `ALLOWED_EMAILS` secret can sign in. If the secret is missing, nobody can.
- **The live site has none of it.** The page is part of `site/src/test-site.tsx`, which only the test site loads.

## What you can simulate

The pretend scanner pairs with a real pairing code and uses the same [messages](device-api.md) as the board. The Simulate page shows the light and beeps each scan would cause.

- Sample items, or any barcode or QR code you type
- An item with no readable barcode, with its photo, and its barcode reading a moment later
- Scans sent late because Wi-Fi was down, and the same scan sent twice
- Kroger trouble: search down, no clear answer, item refused, signed out

It doesn't imitate the camera, the distance sensor, or the board's own cooldown. The site's backup check still ignores a repeat within about 8 seconds.

## Run it on your computer

Follow "Try the site on your computer" in the [README](../README.md), but start it with `npm run dev:test`. This needs no accounts.

## Set it up on Cloudflare

These commands work in PowerShell. Run them in the `site` folder.

1. Create the database, and answer no if it offers to edit the config:

   ```sh
   npx wrangler d1 create kitchen-scanner-test
   ```

   In `wrangler.jsonc`, add the `database_id` it prints to the `DB` line under `env.test`, and commit it. It isn't a secret.
2. In Google Cloud, open the OAuth client that the live site uses and add this redirect address:
   `https://test.grocery-scanner.app/auth/google/callback`
3. Create the tables and deploy:

   ```sh
   npm run deploy:test
   ```

4. Add the two secrets. Each command asks for the value:

   ```sh
   npx wrangler secret put GOOGLE_CLIENT_SECRET --env test
   npx wrangler secret put ALLOWED_EMAILS --env test
   ```

   The first is the live site's Google client secret. If you no longer have it, add a second secret to the same OAuth client. The old one keeps working. The second is the Google addresses that may sign in, separated by commas.
5. Open <https://test.grocery-scanner.app>, sign in, and choose **Simulate**.

**Always include `--env test`.** Without it, wrangler commands act on the live site.

## Deploys

To try a change before it goes live, run `npm run deploy:test` from its branch.

To also deploy it whenever `main` changes, connect the repository to the `kitchen-scanner-test` Worker in Cloudflare, with the same build settings as the live site except the deploy command, which is `npm run deploy:test`.

## Real product searches (optional)

To check real barcodes against Kroger's real products, also add `KROGER_CLIENT_ID` and `KROGER_CLIENT_SECRET` with `--env test`. Only searches become real. The sign-in and the cart stay pretend. The sample items stay pretend too.

## Use a real scanner with it

```sh
SITE_URL=https://test.grocery-scanner.app pio run -e local -t upload
```

In PowerShell, run `$env:SITE_URL="https://test.grocery-scanner.app"` first, then the `pio` command. Pair it with a code from the test site. To go back, upload the `device` build and pair again with the live site.
