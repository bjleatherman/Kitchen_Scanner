# Read barcodes with the camera

The camera reads barcodes by itself until there's a scanner module, and backs the module up after that. It needs only the XIAO ESP32-S3 Sense with its camera and antenna attached. The distance sensor, light strip and buzzer are used if they're connected, on the pins in [the setup guide](setup.md#5-a-scanner).

It reads:

- **UPC-A, UPC-E and EAN**, at any angle
- **GS1 Digital Link QR codes**, the main 2D replacement for UPC, at any angle
- **GS1 DataMatrix**, the other 2D code in that changeover

QR codes with no product number in them, such as links to a website, are ignored.

It is slower and fussier than the module will be.

**With the scanner module connected**, the same builds read with both. Once the module has read an item, the camera's reads of that item are ignored, so it isn't added twice. The camera still reads what the module can't. The lights stop blinking for each picture, and the automatic photo comes after 4 seconds instead of 6. The monitor says which one made each read. If the module is unplugged or stops answering, the camera carries on alone.

## The camera sleeps most of the time

It gets hot, above all an OV5640 without a heat sink, so it sleeps until there's something to do. It wakes up:

- when an item is held close. With the scanner module, only if the module hasn't read it after 0.6 seconds. It looks for up to 8 seconds, once for each time something is held up, so a lid left open can't keep it on.
- for a photo, and stays on through the countdown.
- for 4 seconds out of every 16, if there is neither a distance sensor nor a scanner module, and while it waits for the setup QR code without a module.

Looking for barcodes can't add up to more than about a quarter of the time. After 20 seconds of it, or 30 with photos, the camera rests. These limits are guesses, in `firmware/lib/core/src/camera_power.h`.

The monitor prints `Camera on.` and `Camera off, after 3.1 s. On for 2% of the time since the start.` It warns if the camera doesn't go to sleep. Sleeping and waking are tested with a pretend camera only.

**With the VL53L4CX distance sensor connected**, only an item held close counts, as in the finished scanner. The usual limit is 12 cm, which may be nearer than the camera can focus. If so, raise it under the scanner's settings on the site.

**Without it, anything readable in view counts as a scan.** Use it on a table, not over the open can.

## The builds

| Build | What it does |
| --- | --- |
| `camera-bench` | Prints what it reads and shows the camera's view on a phone. Sends nothing. **Start here.** |
| `camera-test` | Sends scans to the [test site](test-site.md), with its pretend Kroger cart. |
| `camera` | Sends scans to the live site. **Items go into your real Kroger cart.** |

## Put it on the board

These steps are for Windows PowerShell.

1. In VS Code, install the **PlatformIO IDE** extension and wait for it to finish setting up. Then open a new PowerShell terminal in the repository folder.
2. The board's toolkit needs PlatformIO 6.2.0 or newer, and the extension may install an older one. Upgrade it:

   ```powershell
   & "$env:USERPROFILE\.platformio\penv\Scripts\python.exe" -m pip install platformio==6.2.0
   ```

3. Plug in the board over USB and run:

   ```powershell
   cd firmware
   $pio = "$env:USERPROFILE\.platformio\penv\Scripts\pio.exe"
   & $pio run -e camera-bench -t upload
   & $pio device monitor
   ```

   The first build is slow because it downloads the compiler and libraries. Press Ctrl+C to leave the monitor.

If the upload can't find the board, unplug it, hold the small **BOOT** button while plugging it back in, and upload again. Then press **RESET**.

## Check the parts

Each time `camera-bench` starts, it tests the lights and buzzer: green with four rising notes, then amber with a doorbell sound, then red with three falling notes. Three loud beeps follow. After that the lights are dim white, go off after 45 seconds with nothing to do, turn bright white when the distance sensor sees something within 25 cm, to light up the barcode, with a blink and a tick as each picture is taken, and flash green with a beep on every read. Blinking red means the camera didn't start; the monitor repeats the reason every 2 seconds. If the test colors come out mixed, or the last two lights stay dark, change `LIGHTS_HAVE_WHITE` in `firmware/include/config.h`: true for an RGBW stick, false for RGB. Any part you haven't connected is skipped.

## Find the distance that works

While something is held close, the monitor prints a line like this every 2 seconds. Otherwise it says `camera asleep`.

```
looking: 1.6 pictures/s, 560 ms to unpack one, 220 ms to search it, sharpness 210, focus fixed, camera 3660
```

The numbers above are examples. One half of the processor unpacks a picture while the other half searches the one before it. The board first finds where the bars are, turns that part upright, and reads only that.

When nothing else reads, the board tries to work out a blurry UPC-A by finding the code that would look like the picture if it were blurred. It copes with blur of about one thin bar, and would rather read nothing than guess, so a finger over the bars or strong glare stops it. It has been checked on two real pictures and on simulated ones, not yet on the board.

A barcode counts from a single picture when all of it looks like the code that was read. Then the monitor says `sure`. Otherwise a second picture has to agree.

The line below it shows the distance sensor's reading, or says there isn't one.

1. Join the Wi-Fi network **Kitchen Camera** on your phone, with the password the monitor shows every 10 seconds. It stays the same after a restart. Stay connected if the phone warns that it has no internet.
2. Open <http://192.168.4.1>.
3. In bright light, hold a package still about 25 cm from the camera, then slowly bring it closer. Watch where the bars look sharpest. Sharpness is only comparable for the same package.
4. A read shows up as `READ 0011110417008 (sure)`, on the phone too. With the distance sensor connected, the line below it says how long it took, such as `took 1.1 s from coming close, 2 pictures`. The `camera` and `camera-test` builds print that line too.

**When to hold still:** the lights blink off for a moment, and `camera-bench` ticks, right after each picture is taken. Move the package just after a blink, then hold it still until the next one. The lights also turn blue one by one. When all 8 are blue, after 6 seconds, it double-clicks and takes a photo to send to the site. It keeps trying to read before and after that.

Tilt shiny packages slightly so the light doesn't reflect into the camera.

Point the light strip at the package and keep it out of the camera's view. Block bright windows or lamps behind the package. If the bars look soft, move the package **back**: a sharp barcode a third as wide as the picture reads better than a blurry one that fills it.

## If photos look bad

These keys work in the monitor of every camera build:

- **f** tests the focus. Put something with print on it straight in front of the camera and keep it still for 20 seconds. The lens goes to seven positions, then tries the camera's own autofocus. The monitor gives the sharpness of each, and an address on your home network with the pictures, and a button to test again. Anyone on your Wi-Fi can open that page. It closes after 10 minutes without use.
- **n** turns the settings against vertical lines in an OV5640's pictures off, and on again, to compare. They start on. They come from Linux's driver and the maker's notes, and haven't been seen working on this camera yet.

**With the distance sensor, the lens goes straight to the position for the measured distance,** with no searching. The positions are guesses until you run the focus test with something at about 10 cm, and again at about 25 cm. The board remembers the results, also after an update. The item has to be in front of both the camera and the sensor.

Without the sensor, the camera searches by itself, which can take 5 seconds. Keep the package still while the lights are white, until the double click. The monitor says where the lens went, and how hard the sensor had to work for light. A gain over 8 means it was too dark, so the picture is grainy.

## If nothing reads

With an autofocus OV5640 camera, run the focus test, **f** in the monitor. A heat sink still helps, if you have one.

Other cameras say `focus fixed`, probably set for things farther away. A UPC needs its thinnest bars to stay separate in the picture.

- **Bars are sharp but small:** bring the package closer.
- **Bars are blurry up close and tiny when sharp, on a fixed-focus camera:** the lens needs refocusing. On most of these camera modules the lens is a small threaded barrel, lightly glued. Turning it counterclockwise, a fraction of a turn at a time, focuses closer. **This can break the camera**, and far-away things will then be blurry. Watch the preview while you turn it, and stop when a package at about 12 cm is sharp.
- **A big QR code reads but a UPC doesn't:** that is also a focus problem.

## Use it for real

1. On the site you want ([test](https://test.grocery-scanner.app) or [live](https://grocery-scanner.app)), open **Settings**, then **Add a scanner**, to get a code.
2. Upload the matching build:

   ```powershell
   & $pio run -e camera-test -t upload
   & $pio device monitor
   ```

3. On a phone, join the Wi-Fi network **Kitchen Scanner** and fill in the page that opens.

If the light strip isn't connected, the board's own small light stands in for it:

| Light | Meaning |
| --- | --- |
| Short flash | Barcode read |
| On for 2 seconds | Added |
| Fast blinking | Needs you, saved for later, or failed. The monitor says which. |
| Slow blinking | Setup mode, or the camera is missing |

To switch between the test and live sites, upload the other build, hold **BOOT** for 3 seconds, and pair again with a code from that site.

The same barcode is ignored for 10 seconds, as usual. With the distance sensor, an item held close for 6 seconds without a readable barcode is sent as a photo, for you to sort out on the site. The scanner's page can change [what starts a photo](photo-reading.md#when-the-barcode-cant-be-read).
