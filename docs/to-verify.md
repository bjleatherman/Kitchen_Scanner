# Things to verify

None of the unchecked items have been tested yet.

## Kroger

The code follows third-party copies of Kroger's documentation.

- [ ] The ID rule: barcode without its check digit, padded to 13. Look up about 20 real packages (`krogerId` in `site/src/barcode.ts`).
- [ ] One add appears in the cart, as pickup (`addToCart` in `site/src/kroger.ts`).
- [x] The Connect button gets through Kroger's sign-in. If the browser blocks the redirect, add the blocked address to `formAction` in `site/src/index.tsx`.
- [ ] The sign-in still works after 30 minutes, and after a few weeks.
- [ ] Choosing a store by ZIP code works (`findStores` in `site/src/kroger.ts`).
- [ ] Stock on the list matches Kroger's app for a few items: in stock, out of stock, and not available for pickup. Kroger's documentation contradicts itself on whether a lookup by product ID also looks at the store. If everything says "Stock unknown", it doesn't, and `productsAtStore` has to ask for one product at a time (`/products/{id}`).
- [ ] An item with "Not sold at your store" really isn't sold there. The site says this when Kroger returns nothing for it.
- [ ] With delivery chosen on the store page, an added item is in the cart for delivery.
- [ ] When Kroger has no match for a name, it returns nothing. If it returns loosely related products instead, the site takes them for matches and never says "similar" (`searchOrSimilar` in `site/src/similar.ts`).
- [ ] Kroger's terms allow saving product names and sizes.

## Google sign-in

- [x] Signing in works on the live site.
- [ ] Signing in works with a second Google account that isn't yours.

## Backup databases

- [ ] Open Food Facts and UPCitemdb accept requests from Cloudflare, which shares its addresses between customers.

- [ ] Their pictures show the right package for about 20 real items that Kroger doesn't know. The site shows Kroger's picture first, then your own, then theirs.
- [ ] Kroger's terms allow showing its pictures and keeping their addresses.
- [ ] Adding a picture works from an iPhone and an Android phone.

## Hardware

- [ ] The scanner's TX pin is 3.3 V.
- [ ] The scanner reads at 4 to 10 cm, and how fast. Try a can, a glossy bag and a small box.
- [ ] The monitor says `Scanner module found.`, which needs both of its data wires.
- [ ] The scanner module's lights go off together with the light strip, and it still reads the next item quickly. They may come on for a few seconds when the light in the room changes.
- [ ] The OV5640 camera says `Autofocus is on`, its photos aren't mirrored or upside down, and its `Camera on` and `Camera off` lines match what you do. It's cool after an hour idle, and only warm after 10 items in a row, without a heat sink. Tune `camera_power.h`.
- [ ] The focus test (**f** in the monitor) says the lens moves. After testing at 10 and 25 cm, photos are sharp from 5 to 35 cm.
- [ ] The settings against lines help (**n** in the monitor turns them off and on). Compare dark pictures.
- [ ] The first photo after the camera wakes up is sharp, with normal colors.
- [ ] The scanner module and the camera don't add the same item twice.
- [ ] `present_mm` (120) suits the real mounting, and nothing in the can sets it off.
- [ ] The debug screen appears when it's plugged in while the scanner runs, and the scanner keeps working when it's pulled out. Plugging it in doesn't restart the board.
- [ ] The distance sensor gives good readings very close up and on shiny packages. An untrusted reading counts as nothing there.
- [ ] Photos are sharp at that distance.
- [ ] Setup mode: the page opens by itself on iPhone and Android, and pairing works.
- [ ] Light colors and beep tones suit the kitchen.

## Reading barcodes with the camera

The `camera` builds pass on drawn pictures and in an emulator, never on a real board.

- [ ] The lens is sharp enough at some distance for a normal UPC. If not, see [the focus notes](camera-reader.md#if-nothing-reads).
- [ ] How long a picture takes to search (`camera-bench` prints it).
- [ ] The preview page works on a phone.
- [ ] No wrong reads over about 50 packages. Striped codes need two pictures that agree.

## Photos of unknown items

Tested with pretend AI answers and simulated distance readings, never with a real model or on a real board.

- [ ] Gemma 4 on Cloudflare accepts the photo and answers in the asked format. Try it on the test site: **Simulate**, **Compare photo readers**.
- [ ] Which model reads real packages best, above all the size and flavor.
- [ ] An unreadable barcode arrives as a second photo, and the AI copies its digits correctly. Count how often it's wrong.
- [ ] The scanner's photos are sharp and bright enough for small print.
- [ ] 5 seconds is enough to turn a package around, and "held still" doesn't fire too early.
- [ ] The photo button on D2 works: a press takes a photo, 3 to 10 seconds opens setup, 10 seconds restarts.
- [ ] Three shakes are noticed every time, and never by accident. Tune `shake_check.cpp`.
- [ ] A hand moves more than 4 mm in 2 seconds and an open lid less, for "When it's held in a hand". `camera-bench` prints the movement. Tune `hand_check.h`.
- [ ] Each case in [the table](photo-reading.md#when-the-barcode-cant-be-read), on the real can.
- [ ] A scanner-module build has room in memory for its larger photos (1600 x 1200).

## Known gaps

- Scans waiting for Wi-Fi are kept in memory, so cutting the power or entering setup mode loses them.
- Two identical items within 10 seconds count as one.

## Before opening it to customers

- **Kroger's permission.** Read the [terms](https://developer.kroger.com/terms) and the acceptable-use page for public APIs, and ask Kroger if they don't clearly allow a commercial product. Everything else depends on this.
- **Shared limits.** All customers share one Kroger app, reported to allow 10,000 product and 5,000 cart calls a day. UPCitemdb's free plan is 100 lookups a day in total.
- **Open Food Facts license.** Its data is under the Open Database License, which has conditions on sharing a database built from it. The `catalog` table mixes it with other sources.
- **Privacy policy and terms.** The site stores emails, purchases, photos taken in kitchens and Kroger logins. Google also asks for a privacy policy link when you publish the sign-in screen.
- **Cloudflare's free plan.** When its daily database limit is reached, the site stops until midnight UTC. Paying customers need the paid plan.
- **Updates.** Scanners can only be updated over USB. A product needs updates over Wi-Fi.
- **Device security.** The setup Wi-Fi has no password, so someone nearby could listen in while a customer types theirs. The saved token and Wi-Fi password are not encrypted on the board.
- **Hardware rules.** Selling electronics brings testing and labeling duties, such as FCC rules in the US. Get advice before selling.
- **Running it.** There are no alerts, no support tools and no tested way to restore the database.
