# All-in-one board

A schematic for one board that replaces the XIAO and every separate part except the camera and the barcode scanner module, which plug in. **Draft. Nothing here has been built, and there is no board layout yet, so it can't be ordered.**

| File | What it is |
| --- | --- |
| `schematic.pdf` | The schematic, to read |
| `kitchen-scanner.kicad_pro`, `.kicad_sch` | The same, to edit in KiCad 9 |
| `bom.csv` | Every part, with LCSC numbers for JLCPCB |
| `tools/make_schematic.py` | Script that drew the first version. After an edit in KiCad, KiCad's files are the master. |

## What is on it

- ESP32-S3-WROOM-1-N16R8: the same chip family as the XIAO, with 16 MB flash and 8 MB PSRAM
- USB-C for power, flashing and the serial monitor
- VL53L4CX distance sensor, eight colour lights (WS2812B type), a buzzer, and finger-sized RESET and SETUP buttons (6 mm square, 7 mm tall)
- A 2-pin plug, `J5`, for a photo button in the housing: GPIO3 to GND, pressed reads low
- A 3-pin plug, `J6`, for a touch pad in the housing: GND, 3.3 V, signal on GPIO7. It fits a ready-made touch module, or a bare metal pad on the signal pin alone.
- Two white lights for the camera, off unless the firmware turns GPIO41 on
- A 24-pin ribbon connector for the camera
- Holes for the Waveshare scanner module (D), in the module's own pin order, and for spare pins

## Firmware

Chip pins match the XIAO ESP32-S3 Sense. The one change is `PIN_BUZZER`, from 43 to 42. GPIO43 prints boot messages, and it idles high while flashing, which would keep this buzzer's coil switched on.

GPIO7 is new: the firmware doesn't read a touch pad yet. A ready-made module is a plain digital input. A bare pad needs the chip's touch peripheral, and its wire should be short and kept away from the camera and light wires.

## Before ordering

1. Prove the breadboard first: distance sensor, lights, buzzer, and whether the camera or the scanner module reads barcodes well enough.
2. Check the camera ribbon against `J2`: which side the contacts are on, and that pin 1 is where the drawing says. The wrong side reverses all 24 pins.
3. Check the footprints of the buzzer and the ribbon connector against their datasheets. KiCad has none for them, so `kitchen-scanner.pretty` holds the ones LCSC publishes.
4. Check the wire order on the cables bought for `J5` and `J6`. Both are JST PH, 2 mm pitch, and ready-made cables don't all use the same order.
5. Lay out the board. Keep copper away from the antenna, and follow the AP63200 datasheet's layout advice.
6. Export gerbers, the parts list and the placement file.
7. Check stock on the day. Parts sell out.

Leave R15 and R16 off unless the camera is an autofocus OV5640. On other cameras those two pins can be data outputs, and fitting the resistors would short them.
