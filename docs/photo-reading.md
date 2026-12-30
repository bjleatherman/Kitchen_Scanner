# Reading photos of unknown items

1. A scan's barcode isn't in Kroger or the backup databases, or no barcode could be read.
2. The scanner gives two rising beeps and all 8 lights turn amber. They go out one by one, about 5 seconds in total. **Turn the front of the package to the camera.**
3. The lights turn white. **Hold still.** A flash and a double click mean the photo is taken.
4. An AI reads the brand, product, flavor, size and anything else useful.
5. The site shows it all in a form. You correct it, then put it on your list or search Kroger for it. Nothing is bought or listed before that. The details are remembered for that barcode.

With a distance sensor, the photo comes early once the package has been turned and is held still. Taking the package away for 2.5 seconds, or scanning something else, cancels it. The time is a setting on the scanner's page. Logic: `firmware/lib/core/src/photo_countdown.h`.

## When the barcode can't be read

The scanner also sends the picture in which it couldn't read the barcode, so the site shows two photos. The AI gets both, and copies the digits printed under the barcode as a second try.

An AI can misread a digit, and about 1 wrong number in 10 still passes the barcode's built-in check. So the number never does anything by itself. The site looks up what it belongs to and shows that next to the pictures. Once you tap **It's right, use it**, it's treated like a normal scan. If you correct the digits, the site shows what the new number is before using it.

If the package is taken away before the second photo, only the picture of the barcode is sent.

## Choosing the AI

In the site's **Settings**, open **Photo reading**. Pick the first choice and a backup, which is used when the first one fails or sees no product. The choice belongs to your household and applies from the next photo.

| Model | Runs on | Needs | Rough cost of 1,000 photos |
| --- | --- | --- | --- |
| Gemma 4 | Cloudflare | Nothing | $0.20, or free within the daily allowance |
| Qwen 3.8 | Cloudflare | Nothing | $1, or free within the daily allowance |
| Claude Haiku 5.5 | Anthropic | API key | $0.40 |
| Claude Sonnet 5.6 | Anthropic | API key | $7 |
| Claude Opus 5.6 | Anthropic | API key | $15 |

The costs are estimates from list prices on 2026-12-29, for one photo each. With a second photo of the barcode, expect up to twice as much. Cloudflare gives every account 10,000 units a day, which is roughly 300 photos with Gemma 4 or 30 with Qwen 3.8. On the free plan, reading stops for the day after that.

To compare them on a real photo, open **Simulate** on the test site, then **Compare photo readers**.

Until a household chooses, it uses `PHOTO_READERS` in `site/wrangler.jsonc`: Gemma 4, then Claude Haiku if there is a key, then Qwen 3.8.

## Turning on Claude

1. At <https://platform.claude.com>, add credits and create an API key. This is billed separately, and a claude.ai subscription can't be used by an app.
2. In **Settings**, **Photo reading**, paste the key. The site checks it with Anthropic, which costs nothing.

Each household has its own key, stored encrypted and never shown again. The secret that encrypts it is `TOKEN_KEY`, or on a test site without one, Google's client secret. If that secret changes, add the key again. The test site and the live site keep separate ones. If Anthropic later refuses the key or the credits run out, Settings says so, and the backup model reads the photos meanwhile. The older `ANTHROPIC_API_KEY` secret is no longer used and can be deleted.

## Changing what it looks for

The instructions and the list of details are in `site/src/photo-reader/prompt.ts`, and every model gets the same ones. Bump `PROMPT_VERSION` when you change them. To add a model, add a line to `models.ts` in the same folder, and it appears in Settings.

## Limits and safety

- Each household can have 60 photos read a day.
- A failed photo is tried 3 times, about 5 minutes apart. The item's page says why it failed, and **Read the photo again** tries at once.
- Every failure is also in the Worker's logs in Cloudflare's dashboard, as `could not read a photo`.
- Text on a package can't give the AI instructions that matter: its answer is only ever used as short, plain text in a form that a person checks.
- The photo goes to the company that runs the model. It is deleted from the site once the item is dealt with, or after 30 days. If the item has no other picture, the photo of the front is kept as its picture, which only your household can see and you can remove.
- `npm run dev` runs without a Cloudflare login, so Cloudflare's models don't answer there. Claude's do, with a key added in Settings.
