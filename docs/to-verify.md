# Things to verify

None of this could be tested while writing the scaffold.

## Kroger

The code follows third-party copies of Kroger's documentation.

- [ ] The ID rule: barcode without its check digit, padded to 13. Look up about 20 real packages (`krogerId` in `site/src/barcode.ts`).
- [ ] One add appears in the cart, as pickup (`addToCart` in `site/src/kroger.ts`).
- [ ] The Connect button gets through Kroger's sign-in. If the browser blocks the redirect, add the blocked address to `formAction` in `site/src/index.tsx`.
- [ ] The sign-in still works after 30 minutes, and after a few weeks.
- [ ] Kroger's terms allow saving product names and sizes.

## Backup databases

- [ ] Open Food Facts and UPCitemdb accept requests from Cloudflare, which shares its addresses between customers.

## Hardware

- [ ] The scanner's TX pin is 3.3 V.
- [ ] The scanner reads at 4 to 10 cm, and how fast. Try a can, a glossy bag and a small box.
- [ ] Set the scanner to start when its view changes, using the codes in its manual.
- [ ] `present_mm` (120) suits the real mounting, and nothing in the can sets it off.
- [ ] The distance sensor gives good readings very close up and on shiny packages. An untrusted reading counts as nothing there.
- [ ] Photos are sharp at that distance.
- [ ] Light colors and beep tones suit the kitchen.

## Known gaps

- Scans waiting for Wi-Fi are kept in memory, so cutting the power loses them.
- Changing Wi-Fi or the token means reflashing over USB.
- Two identical items within 10 seconds count as one.
