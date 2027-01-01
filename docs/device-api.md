# Board-to-site messages

Every request except pairing needs `Authorization: Bearer` and the scanner's own token. The token decides which household the scan belongs to. Code: `firmware/src/uploader.cpp` and `site/src/device-api.ts`.

## `POST /api/device/pair`

```json
{ "code": "ABCD-EFGH" }
```

Answers `{ "token": "64 hex characters" }`, or `400` if the code is wrong, used or older than 15 minutes. Codes come from Add a scanner on the Settings page. The site keeps only a hash of the token, and removing the scanner on the site ends it.

## `POST /api/device/scans`

```json
{ "scan_id": "32 lowercase hex characters", "code": "0011110417008", "age_ms": 1200, "replaces": "optional scan_id" }
```

- `code` is `null` when an item was held up and no barcode could be read.
- `age_ms` is how long ago the scan happened. The board has no clock, and a scan may have waited for Wi-Fi.
- `replaces` is an earlier photo-only scan of the same item, when its barcode was read after all.

```json
{ "scan_id": "...", "result": "added", "name": "Milk", "want_photo": false }
```

| `result` | Meaning | Lights |
| --- | --- | --- |
| `added` | In the Kroger cart, or on your own list | Green, four quick rising notes |
| `repeat` | Same barcode within the cooldown | White flash |
| `needs_you` | Waiting on the site, including when Kroger gave no clear answer | Amber, a doorbell sound. If `want_photo` is true, the countdown below instead |
| `queued` | Kroger is down; the site has the scan and retries by itself | Purple, one beep |
| `failed` | Not added; the site says why | Red, three falling low notes |

Sending the same `scan_id` again returns the first result and never adds twice. The board retries after no answer, `401`, `403`, `429` and `5xx`, and drops a scan on any other error.

## `PUT /api/device/scans/{scan_id}/photo`

A JPEG of up to 1 MB, sent only when `want_photo` was true. Answers `204`, or `413` if it is larger or the household has no room left for photos (50 MB, `MAX_STORED` in `site/src/pictures.ts`). Then the site has an AI read it ([photo-reading.md](photo-reading.md)).

`want_photo` is true when nobody knows the item: no barcode was read, or no database has a name for it. It is false if an earlier scan of the same barcode already has a photo waiting. The photo should show the front of the package, so the board first gives the person `turn_ms` to turn it around. It doesn't ask about a scan that is more than 10 seconds old. The photo is deleted once the scan is dealt with, or after 30 days.

## `PUT /api/device/scans/{scan_id}/barcode-photo`

The same, for the picture of a barcode that couldn't be read. Only for scans without a `code`, and sent before the photo of the front, because the AI starts on both when that one arrives. It is optional.

## `POST /api/device/check-in`

Sent every 5 minutes with `firmware`, `rssi` and `queue_length`. The answer holds this scanner's settings:

```json
{ "cooldown_s": 10, "present_mm": 120, "photo_start": "auto", "photo_after_ms": 2000, "turn_ms": 5000, "sound": true }
```

`photo_start` is what starts a photo when no barcode can be read: `auto`, `shake`, `hold` or `button`. See [photo reading](photo-reading.md#when-the-barcode-cant-be-read).
