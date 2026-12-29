# Reading photos of unknown items

1. A scan's barcode isn't in Kroger or the backup databases, or no barcode could be read.
2. The scanner gives two rising beeps and all 8 lights turn amber. They go out one by one, about 5 seconds in total. **Turn the front of the package to the camera.**
3. The lights turn white. **Hold still.** A flash and a double click mean the photo is taken.
4. An AI reads the brand, product, flavor, size and anything else useful.
5. The site shows it all in a form. You correct it, then put it on your list or search Kroger for it. Nothing is bought or listed before that. The details are remembered for that barcode.

With a distance sensor, the photo comes early once the package has been turned and is held still. Taking the package away for 2.5 seconds, or scanning something else, cancels it. The time is a setting on the scanner's page. Logic: `firmware/lib/core/src/photo_countdown.h`.

## Choosing the AI

`PHOTO_READERS` in `site/wrangler.jsonc` lists the models to try, in order. The next one is used if a model fails, or sees no product. It appears twice: once for the live site and once for the test site.

| Name | Model | Needs | Rough cost of a photo |
| --- | --- | --- | --- |
| `gemma-4` | Gemma 4, on Cloudflare | Nothing | $0.0002, or free within the daily allowance |
| `qwen-3.8` | Qwen 3.8, on Cloudflare | Nothing | $0.001, or free within the daily allowance |
| `claude-haiku` | Claude Haiku 5.5 | API key | $0.0004 |
| `claude-sonnet` | Claude Sonnet 5.6 | API key | $0.007 |
| `claude-opus` | Claude Opus 5.6 | API key | $0.015 |

The costs are estimates from list prices on 2026-12-29. Cloudflare gives every account 10,000 units a day, which is roughly 300 photos with Gemma 4 or 30 with Qwen 3.8. On the free plan, reading stops for the day after that.

To compare them on a real photo, open **Simulate** on the test site, then **Compare photo readers**.

## Turning on Claude

Claude needs an API key from <https://platform.claude.com>, which is billed separately. A claude.ai subscription can't be used by an app. In the `site` folder:

```sh
npx wrangler secret put ANTHROPIC_API_KEY --env test
npx wrangler secret put ANTHROPIC_API_KEY --env=
```

The first is for the test site and the second for the live site. Without a key, the Claude models are skipped. With the settings as they are, adding the key makes Claude Haiku the backup for Gemma 4. To put it first, change `PHOTO_READERS` to `claude-haiku,gemma-4`.

## Changing what it looks for

The instructions and the list of details are in `site/src/photo-reader/prompt.ts`, and every model gets the same ones. Bump `PROMPT_VERSION` when you change them. To add a model, add a line to `models.ts` in the same folder.

## Limits and safety

- Each household can have 60 photos read a day.
- A failed photo is tried 3 times, about 5 minutes apart. After that, use **Read the photo again** or type it in.
- Text on a package can't give the AI instructions that matter: its answer is only ever used as short, plain text in a form that a person checks.
- The photo goes to the company that runs the model. It is deleted from the site once the item is dealt with, or after 30 days.
- `npm run dev` runs without a Cloudflare login, so Cloudflare's models don't answer there. Claude's do, with a key in `.dev.vars`.
