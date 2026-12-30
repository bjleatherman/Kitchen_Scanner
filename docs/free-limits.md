# Staying within the free limits

Cloudflare's free plan has daily limits for the whole account, so the live and the test site share them, and so do all households. They start again at midnight UTC. Checked 2026-12-30 on Cloudflare's pages for [D1](https://developers.cloudflare.com/d1/platform/pricing/), [Workers](https://developers.cloudflare.com/workers/platform/pricing/) and [Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/).

| Limit | Free plan | One busy household uses about | Enough for about |
| --- | --- | --- | --- |
| Requests | 100,000 a day | 420 a day, 288 of them scanner check-ins | 240 households |
| Rows written | 100,000 a day | 450 a day, 288 of them check-ins | 220 |
| Rows read | 5 million a day | 11,000 a day | 450 |
| Workers AI | 10,000 neurons a day | 2 photos, about 18 neurons each with Gemma 4 | 270 |
| Size of the database | 500 MB | 10 MB after a year, nearly all of it pictures | 50 |

"Busy" means 10 scans a day, 2 of them unknown items with a photo, the Scans page open for 15 minutes, and about 15 other page views, after a year of use. Rows were counted on a local copy with 20 such households. The AI and picture sizes are estimates: Gemma's use of tokens isn't measured yet (the site now logs it for each photo), and a picture is taken to be 250 KB with 40 kept per household.

What to do first when a limit gets close:

- **Database size:** move the pictures to R2, Cloudflare's file storage.
- **Requests and rows written:** let scanners check in every 15 minutes instead of 5 (`CHECK_IN_EVERY_MS` in the firmware, and `ONLINE_FOR` on the site).

`site/test/usage.test.ts` fails if a page starts reading much more than it needs. A new query on `scans` should start from `household_id` with a date or barcode, or from `status` and `bought_at IS NULL`.
