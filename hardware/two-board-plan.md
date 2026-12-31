# Two boards from one: the plan

Ordered as one board and snapped apart by hand. The schematic still shows a single board; this is the plan for changing it.

- **Main board, about 68 × 46 mm, upright:** ESP32-S3, USB-C on the bottom edge, 3.3 V supply, result lights along the top, buzzer, reset and setup buttons, and the two plugs for the photo button and touch pad on the side edge.
- **Sensor board, about 68 × 30 mm, tilted 45° down:** camera ribbon connector and its two regulators, distance sensor, the two white lights, a plug for the scanner module, and space for the module itself.
- **Joint:** two bridges, 4 mm wide, each with two rows of 0.6 mm holes, across a 2 mm gap. No copper crosses it. Keep parts, ceramic capacitors above all, away from the bridges.

## Photo button and touch pad

Both sit in the housing on their own wires, so neither has a fixed place on the board. Suggested spot: the sloping top face, above the sensors, where a press pushes the housing toward the wall and the hand stays out of the camera's view. The plugs face the side edge, clear of the sensor board in front.

## Ribbon cable

One 30-way, 0.5 mm flat cable, 60 mm long, with contacts on opposite sides (LCSC C5142523). One bottom-contact connector on each board (LCSC C2856808). The boards must never be joined by copper as well.

| Wires | Count |
| --- | --- |
| Camera picture data | 8 |
| Camera clocks and sync: XCLK, PCLK, VSYNC, HREF | 4 |
| Camera control: SDA, SCL | 2 |
| Distance sensor: SDA, SCL, interrupt | 3 |
| Scanner: TX, RX | 2 |
| White lights on/off | 1 |
| 3.3 V | 3 |
| 5 V, white lights only | 1 |
| Ground, including one on each side of XCLK and of PCLK | 6 |
| **Total** | **30** |

The camera, scanner and sensor pins stay the same, so the split itself should not need a firmware change.

## Check before layout

1. Pin order at both ends. A cable with opposite-side contacts, bent into a U, can reverse the numbering: check with the real cable or a paper strip.
2. Picture quality through the longer path. The camera's own ribbon plus this one carries a 20 MHz clock. If pictures are noisy, lower `xclk_freq_hz`.
3. The scanner module's real size, its cable's plug, and its current draw on the 3.3 V wires.
4. That the camera and scanner, aimed down, do not read items lying in the open can.
5. The factory's price. JLCPCB counts boards that can be separated as different designs and charges more.
