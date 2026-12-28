# Board-to-site messages

Every request needs `Authorization: Bearer DEVICE_TOKEN`. Code: `firmware/src/uploader.cpp` and `site/src/device-api.ts`.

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
| `added` | In the Kroger cart, or on your own list | Green |
| `repeat` | Same barcode within the cooldown | White flash |
| `needs_you` | Waiting on the site, including when Kroger gave no clear answer | Amber, two low beeps |
| `queued` | Kroger is down; the site has the scan and retries by itself | Purple |
| `failed` | Not added; the site says why | Red, one long low beep |

Sending the same `scan_id` again returns the first result and never adds twice. The board retries after no answer, `401`, `403`, `429` and `5xx`, and drops a scan on any other error.

## `PUT /api/device/scans/{scan_id}/photo`

A JPEG of up to 1 MB, sent only when `want_photo` was true. Answers `204`. The photo is deleted once the scan is dealt with.

## `POST /api/device/check-in`

Sent every minute with `firmware`, `rssi`, `queue_length` and `uptime_s`. The answer holds the settings from the site's Settings page:

```json
{ "cooldown_s": 10, "present_mm": 120, "photo_after_ms": 2000, "sound": true }
```
