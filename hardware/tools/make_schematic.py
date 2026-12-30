"""Writes hardware/kitchen-scanner.kicad_sch, its symbol library and bom.csv.

Usage: python3 make_schematic.py <folder with KiCad's own .kicad_sym files>
Only needed to rebuild the schematic from scratch: once you edit it in KiCad, KiCad's file is the master.
"""
import csv, math, re, sys, uuid
from collections import defaultdict
from pathlib import Path

LIBS = Path(sys.argv[1])
OUT = Path(__file__).resolve().parent.parent
NAME = "kitchen-scanner"
ROOT = str(uuid.uuid5(uuid.NAMESPACE_URL, NAME))
_n = 0


def uid():
    global _n
    _n += 1
    return str(uuid.uuid5(uuid.UUID(ROOT), str(_n)))


def block(text, start):
    depth, j = 0, start
    while True:
        c = text[j]
        if c == '"':
            j += 1
            while text[j] != '"':
                j += 2 if text[j] == "\\" else 1
        elif c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if not depth:
                return text[start:j + 1]
        j += 1


symbols = {}  # name -> (text, pins)


def load(lib, source, name=None, footprint="", datasheet="", description=None):
    """Copies a KiCad symbol into the project's own library, flattened and renamed."""
    name = name or source
    text = (LIBS / f"{lib}.kicad_sym").read_text()
    b = block(text, text.index(f'(symbol "{source}"'))
    parent = re.search(r'\(extends "([^"]+)"', b)
    if parent:
        own = {p: re.search(rf'\(property "{p}" "([^"]*)"', b) for p in ("Datasheet", "Description")}
        source = parent[1]
        b = block(text, text.index(f'(symbol "{source}"'))
        datasheet = datasheet or (own["Datasheet"][1] if own["Datasheet"] else "")
        description = description or (own["Description"][1] if own["Description"] else None)
    b = b.replace(f'(symbol "{source}', f'(symbol "{name}')
    for prop, val in (("Value", name), ("Footprint", footprint), ("Datasheet", datasheet), ("Description", description)):
        if val:
            b = re.sub(rf'(\(property "{prop}") "[^"]*"', lambda m: f'{m[1]} "{val}"', b, count=1)
    pins = {}
    for m in re.finditer(r'\(pin (\w+) \w+\s*\(at ([-\d.]+) ([-\d.]+) (\d+)\).*?\(number "([^"]*)"', b, re.S):
        pins[m[5]] = (float(m[2]), float(m[3]), int(m[4]), m[1])
    symbols[name] = (b, pins)


items, bom, points, wires = [], [], defaultdict(int), []
used = set()
r = lambda v: round(v, 4) + 0.0


def text(x, y, s, size=1.27, bold=False):
    s = s.replace('"', "'").replace("\n", "\\n")
    items.append(f'(text "{s}" (exclude_from_sim no) (at {r(x)} {r(y)} 0) (effects (font (size {size} {size}){" (bold yes)" if bold else ""}) (justify left top)) (uuid "{uid()}"))')


def box(x0, y0, x1, y1, title):
    items.append(f'(rectangle (start {x0} {y0}) (end {x1} {y1}) (stroke (width 0.2) (type dash) (color 120 120 120 1)) (fill (type none)) (uuid "{uid()}"))')
    text(x0 + 1.5, y0 + 1.5, title, 2, True)


def place(name, ref, x, y, value=None, rot=0, lcsc="", mpn="", fp=None, ref_at=None, val_at=None, dnp=False, in_bom=True, hide_value=False):
    b, pins = symbols[name]
    used.add(name)
    value = value or name
    power = ref.startswith("#")
    fp = fp if fp is not None else re.search(r'\(property "Footprint" "([^"]*)"', b)[1]
    side = rot in (90, 270)
    ref_at = ref_at or ((x, y - 3.2) if side else (x + 2.2, y - 1.27))
    val_at = val_at or ((x, y + 3.2) if side else (x + 2.2, y + 1.27))
    ang = 90 if side else 0
    just = "" if side else " (justify left)"

    def prop(k, v, at, hide=False, j=just):
        return f'(property "{k}" "{v}" (at {r(at[0])} {r(at[1])} {ang}) (effects (font (size 1.27 1.27)){j}{" (hide yes)" if hide else ""}))'

    ds = re.search(r'\(property "Datasheet" "([^"]*)"', b)
    s = [f'(symbol (lib_id "{NAME}:{name}") (at {r(x)} {r(y)} {rot}) (unit 1) (exclude_from_sim no) (in_bom {"yes" if in_bom and not power else "no"}) (on_board yes) (dnp {"yes" if dnp else "no"}) (uuid "{uid()}")',
         prop("Reference", ref, ref_at, power), prop("Value", value, val_at, hide_value),
         prop("Footprint", fp, (x, y), True), prop("Datasheet", ds[1] if ds else "", (x, y), True)]
    if lcsc:
        s += [prop("LCSC", lcsc, (x, y), True), prop("MPN", mpn, (x, y), True)]
    s += [f'(pin "{n}" (uuid "{uid()}"))' for n in pins]
    s.append(f'(instances (project "{NAME}" (path "/{ROOT}" (reference "{ref}") (unit 1)))))')
    items.append(" ".join(s))
    a = math.radians(rot)
    at = {}
    for n, (px, py, *_) in pins.items():
        qx, qy = px * math.cos(a) - py * math.sin(a), px * math.sin(a) + py * math.cos(a)
        at[n] = (r(x + qx), r(y - qy))
    for p in set(at.values()):
        points[p] += 1
    if in_bom and not power:
        bom.append((ref, value, fp, lcsc, mpn, dnp))
    return at


def wire(*pts):
    pts = [tuple(map(r, p)) for p in pts]
    for a, b in zip(pts, pts[1:]):
        assert a[0] == b[0] or a[1] == b[1], (a, b)
        if a != b:
            wires.append((a, b))


def label(p, net, ang=0):
    just = "right" if ang in (180, 270) else "left"
    items.append(f'(label "{net}" (at {r(p[0])} {r(p[1])} {ang}) (effects (font (size 1.27 1.27)) (justify {just} bottom)) (uuid "{uid()}"))')
    points[(r(p[0]), r(p[1]))] += 0


_pwr = 0


def power(p, net, rot=0):
    global _pwr
    _pwr += 1
    dy = 3.6 if net == "GND" else -3.6
    place(net, f"#PWR{_pwr:03d}", *p, value=net, rot=rot, val_at=(p[0] - 1.9, p[1] + dy))


def nc(p):
    items.append(f'(no_connect (at {p[0]} {p[1]}) (uuid "{uid()}"))')


def stub(p, net, d="r", n=5.08):
    dx, dy, ang = {"r": (n, 0, 0), "l": (-n, 0, 180), "u": (0, -n, 90), "d": (0, n, 270)}[d]
    q = (r(p[0] + dx), r(p[1] + dy))
    wire(p, q)
    label(q, net, ang)


def flag(p):
    global _pwr
    _pwr += 1
    place("PWR_FLAG", f"#FLG{_pwr:03d}", *p, value="PWR_FLAG", val_at=(p[0] + 1.3, p[1] - 3), hide_value=True)


P = {  # LCSC number, maker's part number, footprint
    "10uF": ("C15850", "CL21A106KAYNNNE", "Capacitor_SMD:C_0805_2012Metric"),
    "22uF": ("C45783", "CL21A226MAQNNNE", "Capacitor_SMD:C_0805_2012Metric"),
    "100uF": ("C15008", "CL31A107MQHNNNE", "Capacitor_SMD:C_1206_3216Metric"),
    "100nF": ("C14663", "CC0603KRX7R9BB104", "Capacitor_SMD:C_0603_1608Metric"),
    "1uF": ("C15849", "CL10A105KB8NNNC", "Capacitor_SMD:C_0603_1608Metric"),
    "4.7uF": ("C19666", "CL10A475KO8NNNC", "Capacitor_SMD:C_0603_1608Metric"),
    "0R": ("C21189", "0603WAF0000T5E", ""), "22R": ("C23345", "0603WAF220JT5E", ""), "33R": ("C23140", "0603WAF330JT5E", ""),
    "51R": ("C23197", "0603WAF510JT5E", ""), "100R": ("C22775", "0603WAF1000T5E", ""),
    "330R": ("C23138", "0603WAF3300T5E", ""), "1k": ("C21190", "0603WAF1001T5E", ""),
    "3.6k": ("C22980", "0603WAF3601T5E", ""), "4.7k": ("C23162", "0603WAF4701T5E", ""),
    "5.1k": ("C23186", "0603WAF5101T5E", ""), "10k": ("C25804", "0603WAF1002T5E", ""),
    "15k": ("C22809", "0603WAF1502T5E", ""), "47k": ("C25819", "0603WAF4702T5E", ""),
    "220pF": ("C1603", "CL10B221KB8NNNC", "Capacitor_SMD:C_0603_1608Metric"),
}
num = defaultdict(int)


def C(x, y, value, top, bottom="GND"):
    num["C"] += 1
    lcsc, mpn, fp = P[value]
    at = place("C", f"C{num['C']}", x, y, value, lcsc=lcsc, mpn=mpn, fp=fp)
    for pin, net in (("1", top), ("2", bottom)):
        if net:
            power(at[pin], net)
    return at


def R(x, y, value, rot=0, dnp=False):
    num["R"] += 1
    lcsc, mpn, _ = P[value]
    return place("R", f"R{num['R']}", x, y, value, rot, lcsc, mpn, "Resistor_SMD:R_0603_1608Metric", dnp=dnp)


for n in ("+5V", "+3V3", "+2V8", "+1V5", "GND", "PWR_FLAG"):
    load("power", n)
load("Device", "R"); load("Device", "C"); load("Device", "L"); load("Device", "Polyfuse"); load("Device", "LED")
load("Device", "D"); load("Device", "Buzzer")
load("Switch", "SW_Push", footprint="Button_Switch_SMD:SW_SPST_PTS645Sx43SMTR92")
load("Connector_Generic", "Conn_01x24", "Camera_FPC_24")
load("Connector_Generic_MountingPin", "Conn_01x02_MountingPin"); load("Connector_Generic_MountingPin", "Conn_01x03_MountingPin")
load("Device", "D_Zener")
load("Connector_Generic", "Conn_01x06"); load("Connector_Generic", "Conn_01x08")
load("Connector", "TestPoint", footprint="TestPoint:TestPoint_Pad_D1.5mm"); load("Mechanical", "MountingHole", footprint="MountingHole:MountingHole_3.2mm_M3")
load("RF_Module", "ESP32-S3-WROOM-1")
load("Regulator_Switching", "AP63200WU")
load("Sensor_Distance", "VL53L1CXV0FY1", "VL53L4CX", footprint="Sensor_Distance:ST_VL53L1x",
     datasheet="https://www.st.com/resource/en/datasheet/vl53l4cx.pdf", description="Time-of-flight distance sensor, same pins as VL53L1X")
load("LED", "WS2812B")
load("Connector", "USB_C_Receptacle_USB2.0_16P", footprint="Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12")
load("Power_Protection", "USBLC6-2SC6", footprint="Package_TO_SOT_SMD:SOT-23-6")
load("74xGxx", "74AHCT1G125", footprint="Package_TO_SOT_SMD:SOT-23-5")
load("Regulator_Linear", "ME6211C28M5", footprint="Package_TO_SOT_SMD:SOT-23-5")
load("Regulator_Linear", "ME6211C15M5", footprint="Package_TO_SOT_SMD:SOT-23-5")
load("Transistor_FET", "AO3400A", footprint="Package_TO_SOT_SMD:SOT-23")

# ---------------------------------------------------------------- 1 USB-C in
box(12.7, 12.7, 134.62, 96.52, "1  USB-C: power, flashing and serial monitor")
j = place("USB_C_Receptacle_USB2.0_16P", "J1", 35.56, 50.8, "USB-C", lcsc="C165948", mpn="TYPE-C-31-M-12", ref_at=(27.94, 29.21), val_at=(35.56, 29.21))
wire(j["A4"], (55.88, 35.56)); wire((55.88, 35.56), (62.23, 35.56))
f = place("Polyfuse", "F1", 66.04, 35.56, "1.5A hold", 90, "C20810", "SMD1812P150TF/16", "Fuse:Fuse_1812_4532Metric")
wire((62.23, 35.56), f["2"] if f["2"][0] < f["1"][0] else f["1"])
right = max(f["1"], f["2"])
wire(right, (80.01, 35.56)); power((80.01, 35.56), "+5V")
wire((80.01, 35.56), (87.63, 35.56)); flag((87.63, 35.56))
label((52.07, 35.56), "VBUS")
wire((59.69, 35.56), (59.69, 33.02)); flag((59.69, 33.02))
for pin, x in (("A5", 60.96), ("B5", 71.12)):
    a = R(x, 53.34, "5.1k")
    wire(j[pin], (x, j[pin][1]), a["1"]); power(a["2"], "GND")
    label((52.07, j[pin][1]), "CC1" if pin == "A5" else "CC2")
wire(j["A7"], (53.34, 48.26), (53.34, 50.8), j["B7"]); wire(j["A6"], (53.34, 53.34), (53.34, 55.88), j["B6"])
wire((53.34, 48.26), (55.88, 48.26)); label((55.88, 48.26), "D-"); wire((53.34, 55.88), (55.88, 55.88)); label((55.88, 55.88), "D+")
nc(j["A8"]); nc(j["B8"]); power(j["A1"], "GND"); wire(j["S1"], (27.94, 76.2)); power((27.94, 76.2), "GND")
wire(j["A1"], (35.56, 73.66), (40.64, 73.66)); flag((40.64, 73.66))
u = place("USBLC6-2SC6", "U1", 106.68, 53.34, lcsc="C7519", mpn="USBLC6-2SC6", ref_at=(109.22, 45.085), val_at=(109.22, 48.26))
stub(u["1"], "D+", "l"); stub(u["3"], "D-", "l"); power(u["5"], "+5V"); power(u["2"], "GND")
for pin, net in (("6", "USB_DP"), ("4", "USB_DM")):
    y = u[pin][1]
    ry = y if pin == "6" else y
    a = R(119.38, ry, "22R", 90) if pin == "6" else None
    if a:
        lo, hi = sorted(a.values()); wire(u[pin], lo); stub(hi, net, "r", 1.27)
    else:
        wire(u[pin], (113.03, y), (113.03, 63.5), (115.57, 63.5)); a = R(119.38, 63.5, "22R", 90)
        lo, hi = sorted(a.values()); wire((115.57, 63.5), lo); stub(hi, net, "r", 1.27)
C(93.98, 83.82, "100uF", "+5V"); C(109.22, 83.82, "22uF", "+5V"); C(123.19, 83.82, "100nF", "+5V")
text(45.72, 70.0, "5.1k on CC1 and CC2 asks any USB-C charger for 5 V.\nUse a charger rated 5 V, 2 A or more.", 1.27)

# ---------------------------------------------------------------- 2 3.3 V
box(137.16, 12.7, 246.38, 96.52, "2  3.3 V supply, 2 A buck")
u = place("AP63200WU", "U2", 175.26, 40.64, lcsc="C2071868", mpn="AP63200WU-7", ref_at=(165.1, 33.02), val_at=(172.72, 33.02))
wire((154.94, 38.1), u["3"]); power((154.94, 38.1), "+5V"); wire((160.02, 38.1), (160.02, 43.18), u["2"])
power(u["4"], "GND")
num["C"] += 1
cb = place("C", f"C{num['C']}", 190.5, 40.64, "100nF", 90, *P["100nF"], ref_at=(190.5, 34.29), val_at=(193.04, 45.72))
lo, hi = sorted(cb.values()); wire(u["6"], lo)
wire(hi, (196.85, 40.64), (196.85, 38.1)); wire(u["5"], (185.42, 38.1), (185.42, 36.83), (196.85, 36.83), (196.85, 38.1)); wire((196.85, 38.1), (200.66, 38.1))
l = place("L", "L1", 204.47, 38.1, "6.8uH", 90, "C167876", "FNR4030S6R8MT", "Inductor_SMD:L_Changjiang_FNR4030S")
lo, hi = sorted(l.values()); wire((200.66, 38.1), lo); wire(hi, (219.71, 38.1)); power((219.71, 38.1), "+3V3"); wire((219.71, 38.1), (229.87, 38.1)); flag((229.87, 38.1))
wire(u["1"], (185.42, 50.8)); stub((185.42, 50.8), "FB", "r", 2.54)
a = R(213.36, 48.26, "47k"); wire((213.36, 38.1), a["1"]); b = R(213.36, 60.96, "15k"); wire(a["2"], b["1"]); power(b["2"], "GND")
c = C(226.06, 48.26, "220pF", None, None); wire((213.36, 40.64), (226.06, 40.64), c["1"]); wire(c["2"], (226.06, 54.61), (213.36, 54.61))
stub((213.36, 54.61), "FB", "l", 2.54)
label((198.12, 36.83), "SW")
wire((196.85, 36.83), (198.12, 36.83))
C(149.86, 74.93, "10uF", "+5V"); C(165.1, 74.93, "100nF", "+5V"); C(185.42, 74.93, "22uF", "+3V3"); C(200.66, 74.93, "22uF", "+3V3"); C(231.14, 74.93, "100nF", "+3V3")
text(144.78, 87.63, "Worst case on 3.3 V is about 0.9 A: Wi-Fi 0.5,\ncamera 0.15, scanner 0.12, buzzer 0.1, distance sensor 0.04.", 1.27)

# ---------------------------------------------------------------- 3 camera supplies
box(248.92, 12.7, 325.12, 96.52, "3  Camera supplies")
for name, y, net, lcsc, mpn, ref in (("ME6211C28M5", 33.02, "+2V8", "C53099", "ME6211C28M5G-N", "U3"), ("ME6211C15M5", 68.58, "+1V5", "C53100", "ME6211C15M5G-N", "U4")):
    u = place(name, ref, 279.4, y, lcsc=lcsc, mpn=mpn, ref_at=(273.05, y - 7.62), val_at=(278.13, y - 7.62))
    wire((264.16, y - 2.54), u["1"]); wire((269.24, y - 2.54), (269.24, y), u["3"]); power((264.16, y - 2.54), "+3V3")
    power(u["2"], "GND"); wire(u["5"], (299.72, y - 2.54)); power((299.72, y - 2.54), net)
    a = C(256.54, y + 6.35, "1uF", "+3V3"); a = C(299.72, y + 10.16, "1uF", None); wire((299.72, y - 2.54), a["1"])
    a = C(312.42, y + 10.16, "100nF", None); wire((299.72, y - 2.54), (312.42, y - 2.54), a["1"])
    nc(u["4"])

# ---------------------------------------------------------------- 4 buttons
box(327.66, 12.7, 407.67, 96.52, "4  Reset, setup button, status light")
a = R(347.98, 33.02, "10k"); power(a["1"], "+3V3"); wire(a["2"], (347.98, 41.91)); stub((347.98, 41.91), "EN", "l")
c = C(347.98, 48.26, "1uF", None); wire((347.98, 41.91), c["1"])
s = place("SW_Push", "SW1", 361.95, 41.91, "RESET", lcsc="C381044", mpn="TS-1102S-C-G-B", ref_at=(358.14, 35.56), val_at=(358.14, 45.72))
wire((347.98, 41.91), s["1"]); wire(s["2"], (367.03, 52.07)); power((367.03, 52.07), "GND")
a = R(347.98, 68.58, "10k"); power(a["1"], "+3V3"); wire(a["2"], (347.98, 77.47)); stub((347.98, 77.47), "BOOT", "l")
s = place("SW_Push", "SW2", 361.95, 77.47, "SETUP / BOOT", lcsc="C381044", mpn="TS-1102S-C-G-B", ref_at=(358.14, 71.12), val_at=(354.33, 81.28))
wire((347.98, 77.47), s["1"]); wire(s["2"], (367.03, 83.82)); power((367.03, 83.82), "GND")
a = R(389.89, 36.83, "1k"); power(a["1"], "+3V3")
d = place("LED", "D1", 389.89, 48.26, "Green", 90, "C2297", "KT-0805G", "LED_SMD:LED_0805_2012Metric", ref_at=(394.97, 46.355), val_at=(394.97, 48.895))
top, bot = sorted(d.values(), key=lambda p: p[1]); wire(a["2"], top); wire(bot, (389.89, 57.15)); stub((389.89, 57.15), "STATUS_LED", "l", 2.54)

# ---------------------------------------------------------------- 5 ESP32-S3
box(12.7, 99.06, 172.72, 187.96, "5  ESP32-S3 with Wi-Fi: 16 MB flash, 8 MB PSRAM")
u = place("ESP32-S3-WROOM-1", "U5", 78.74, 144.78, "ESP32-S3-WROOM-1-N16R8", lcsc="C2913202", mpn="ESP32-S3-WROOM-1-N16R8", ref_at=(83.82, 116.205), val_at=(90.17, 116.205))
gpio = {27: "BOOT", 15: "PHOTO", 39: "DIST_INT", 38: "SCAN_TX", 4: "SCAN_RX", 5: "I2C_SDA", 6: "I2C_SCL", 7: "TOUCH", 12: "IO8", 17: "IO9",
        18: "CAM_XCLK", 19: "CAM_Y8", 20: "CAM_Y7", 21: "CAM_PCLK", 22: "CAM_Y6", 8: "CAM_Y2", 9: "CAM_Y5", 3: "EN",
        10: "CAM_Y3", 11: "CAM_Y4", 13: "USB_DM", 14: "USB_DP", 23: "STATUS_LED", 31: "CAM_VSYNC", 32: "CAM_SCL", 33: "CAM_SDA",
        34: "FLOOD", 35: "BUZZER", 24: "CAM_HREF", 25: "CAM_Y9", 36: "LIGHTS", 37: "UART_LOG"}
for pin, (px, *_r) in symbols["ESP32-S3-WROOM-1"][1].items():
    if px == 0:
        continue
    if int(pin) in gpio:
        stub(u[pin], gpio[int(pin)], "l" if px < 0 else "r", 5.08)
    else:
        nc(u[pin])
power(u["2"], "+3V3"); power(u["1"], "GND")
C(120.65, 119.38, "22uF", "+3V3"); C(135.89, 119.38, "100nF", "+3V3")
tp = place("TestPoint", "TP1", 160.02, 118.11, "boot log", in_bom=False); wire(tp["1"], (160.02, 123.19)); stub((160.02, 123.19), "UART_LOG", "l", 2.54)
text(113.03, 134.62, "Pins match the XIAO ESP32-S3 Sense, so the firmware\nneeds one change: PIN_BUZZER moves from 43 to 42.\n43 carries the chip's own boot messages, which would\nhold the louder buzzer's coil on while flashing.\n\nIO35 to IO37 are used inside the module by the PSRAM.\nIO45 and IO46 set boot options, so stay unconnected.\nIO3 only picks a debug port, and only after a fuse is\nburned, so the photo button can use it (D2 on the XIAO).\nThe touch pad is on IO7 (D8), which can sense touch.\nKeep copper out from under the antenna end.", 1.27)

# ---------------------------------------------------------------- 6 camera
box(175.26, 99.06, 293.37, 187.96, "6  Camera connector: OV3660 or OV5640, 24-pin ribbon")
j = place("Camera_FPC_24", "J2", 218.44, 144.78, "FPC 24-pin 0.5 mm", lcsc="C2856805", mpn="FPC-05F-24PH20", fp=f"{NAME}:FPC_24P_P0.5mm_XUNPU_FPC-05F-24PH20", ref_at=(214.63, 110.49), val_at=(214.63, 113.03))
cam = {1: None, 2: "GND", 3: "CAM_SDA", 4: "+2V8", 5: "CAM_SCL", 6: "CAM_RESET", 7: "CAM_VSYNC", 8: "CAM_PWDN", 9: "CAM_HREF", 10: "+1V5", 11: "+2V8",
       12: "CAM_Y9", 13: "CAM_XCLK_R", 14: "CAM_Y8", 15: "GND", 16: "CAM_Y7", 17: "CAM_PCLK", 18: "CAM_Y6", 19: "CAM_Y2", 20: "CAM_Y5", 21: "CAM_Y3", 22: "CAM_Y4", 23: "AF_VDD", 24: "AF_GND"}
for pin, net in cam.items():
    p = j[str(pin)]
    if net is None:
        nc(p)
    elif net in ("GND", "+2V8", "+1V5"):
        q = (p[0] - (20.32 if pin in (2, 4, 15) else 22.86 if pin == 10 else 27.94 if pin == 11 else 20.32), p[1])
        wire(p, q)
        place(net, f"#PWR{500 + pin}", *q, value=net, rot=270 if net == "GND" else 90, val_at=(q[0] - 6.35, q[1]))
    else:
        stub(p, net, "l", 5.08)
a = R(238.76, 119.38, "4.7k"); power(a["1"], "+2V8"); stub(a["2"], "CAM_SDA", "d", 1.27)
a = R(251.46, 119.38, "4.7k"); power(a["1"], "+2V8"); stub(a["2"], "CAM_SCL", "d", 1.27)
a = R(264.16, 119.38, "10k"); power(a["1"], "+2V8"); wire(a["2"], (264.16, 125.73)); stub((264.16, 125.73), "CAM_RESET", "r", 2.54); c = C(264.16, 131.445 + 0.635, "1uF", None); wire((264.16, 125.73), c["1"])
a = R(238.76, 154.94, "10k"); power(a["2"], "GND"); stub(a["1"], "CAM_PWDN", "r", 2.54)
a = R(270.51, 142.24, "33R", 90); lo, hi = sorted(a.values()); stub(lo, "CAM_XCLK", "l", 2.54); stub(hi, "CAM_XCLK_R", "r", 2.54)
a = R(270.51, 163.83, "0R", 90, True); lo, hi = sorted(a.values()); stub(hi, "AF_GND", "r", 2.54); wire(lo, (264.16, 163.83)); power((264.16, 163.83), "GND")
a = R(270.51, 154.94, "0R", 90, True); lo, hi = sorted(a.values()); stub(hi, "AF_VDD", "r", 2.54); wire(lo, (264.16, 154.94)); power((264.16, 154.94), "+3V3")
C(238.76, 177.8, "100nF", "+2V8"); C(252.73, 177.8, "1uF", "+2V8"); C(266.7, 177.8, "100nF", "+1V5"); C(280.67, 177.8, "10uF", "+3V3")
text(178.0, 179.5, f"Fit R{num['R'] - 1} and R{num['R']} only for an autofocus OV5640. On other cameras\npins 23 and 24 can be data outputs, so they stay open.", 1.0)

# ---------------------------------------------------------------- 7 distance sensor
box(295.91, 99.06, 407.67, 187.96, "7  Distance sensor: wakes the scan when an item is close")
u = place("VL53L4CX", "U6", 340.36, 144.78, lcsc="C3178292", mpn="VL53L4CXV0DH/1", ref_at=(345.44, 125.73), val_at=(345.44, 128.27))
wire(u["11"], (340.36, 127), (342.9, 127), u["1"]); power((340.36, 127), "+3V3"); wire(u["3"], (340.36, 162.56), (342.9, 162.56), u["2"]); power((340.36, 162.56), "GND")
for pin, net in (("7", "DIST_INT"), ("9", "I2C_SDA"), ("10", "I2C_SCL"), ("5", "DIST_ON")):
    stub(u[pin], net, "l", 5.08)
nc(u["8"])
for x, v, net in ((367.03, "10k", "DIST_INT"), (377.19, "10k", "DIST_ON"), (387.35, "3.6k", "I2C_SDA"), (397.51, "3.6k", "I2C_SCL")):
    a = R(x, 119.38, v); power(a["1"], "+3V3"); stub(a["2"], net, "d", 1.27)
C(369.57, 157.48, "100nF", "+3V3"); C(384.81, 157.48, "4.7uF", "+3V3")
text(300.99, 173.99, "Goes on the board edge facing the item, beside the camera, with an air gap or a proper\ncover window. Its I2C wires also reach the expansion header.", 1.27)

# ---------------------------------------------------------------- 8 lights
box(12.7, 190.5, 213.36, 284.48, "8  Result lights: eight colour LEDs")
u = place("74AHCT1G125", "U7", 40.64, 220.98, lcsc="C7484", mpn="SN74AHCT1G125DBVR", ref_at=(43.18, 212.09), val_at=(43.18, 231.14))
stub(u["2"], "LIGHTS", "l", 2.54); power(u["5"], "+5V"); power(u["3"], "GND")
wire(u["1"], (40.64, 208.28), (52.07, 208.28)); power((52.07, 208.28), "GND")
a = R(60.96, 220.98, "330R", 90); lo, hi = sorted(a.values()); wire(u["4"], lo)
prev = hi
for i in range(8):
    x, y = 80.01 + (i % 4) * 33.02, 220.98 if i < 4 else 255.27
    d = place("WS2812B", f"D{i + 2}", x, y, lcsc="C22461793", mpn="XL-5050RGBC-2812B-S", ref_at=(x + 2.54, y - 7.62), val_at=(x + 2.54, y + 7.62))
    if i == 4:
        wire(prev, (195.58, 220.98)); label((195.58, 220.98), "LIGHTS_ROW2"); wire(d["4"], (66.04, y)); label((66.04, y), "LIGHTS_ROW2", 180)
    else:
        wire(prev, d["4"])
    power(d["1"], "+5V"); power(d["3"], "GND")
    c = C(x + 15.24, y + 10.16 if False else y - 12.7 + 24.13, "100nF", "+5V")
    prev = d["2"]
nc(prev)
C(25.4, 252.73, "100nF", "+5V"); C(40.64, 252.73, "100uF", "+5V")
text(16.51, 268.0, "The buffer lifts the chip's 3.3 V\nsignal to the 5 V the LEDs expect.", 1.27)

# ---------------------------------------------------------------- 9 buzzer
box(215.9, 190.5, 287.02, 284.48, "9  Buzzer and camera light")
def driver(x, y, ref, net):
    q = place("AO3400A", ref, x, y, lcsc="C20917", mpn="AO3400A", ref_at=(x + 6.35, y - 1.27), val_at=(x + 6.35, y + 1.27))
    a = R(x - 12.7, y, "100R", 90); lo, hi = sorted(a.values()); wire(hi, q["1"]); stub(lo, net, "l", 1.27)
    b = R(x - 6.985 + 0.635 - 0.0, y + 7.62, "10k"); wire((b["1"][0], y), b["1"]); power(b["2"], "GND")
    power(q["2"], "GND")
    return q
q = driver(250.19, 223.52, "Q1", "BUZZER")
b = place("Buzzer", "BZ1", 259.08, 210.82, "MLT-8530", lcsc="C94599", mpn="MLT-8530", fp=f"{NAME}:Buzzer_MLT-8530", ref_at=(264.16, 209.55), val_at=(264.16, 212.09))
d = place("D", "D10", 247.65, 210.82, "1N4148W", 270, "C81598", "1N4148W", "Diode_SMD:D_SOD-123", ref_at=(238.76, 209.55), val_at=(236.22, 212.09))
wire(b["1"], (252.73, 208.28), (252.73, 204.47)); power((252.73, 204.47), "+3V3"); wire((252.73, 204.47), (247.65, 204.47), d["1"])
wire(b["2"], (252.73, 213.36), q["3"]); wire((252.73, 217.17), (247.65, 217.17), d["2"])
C(279.4, 223.52, "10uF", "+3V3")
q = driver(250.19, 266.7, "Q2", "FLOOD")
wire(q["3"], (252.73, 260.35), (267.97, 260.35))
for i, x in enumerate((252.73, 267.97)):
    d = place("LED", f"D{11 + i}", x, 255.27, "White", 90, "C2843876", "XL-2835UWC-02", "LED_SMD:LED_PLCC_2835", ref_at=(x + 4.445, 253.365), val_at=(x + 4.445, 255.905))
    top, bot = sorted(d.values(), key=lambda p: p[1]); wire(bot, (x, 260.35))
    a = R(x, 245.11, "51R"); wire(a["2"], top); power(a["1"], "+5V")

# ---------------------------------------------------------------- 10 connectors
box(289.56, 190.5, 407.67, 252.73, "10  Barcode scanner module and expansion")
j = place("Conn_01x06", "J3", 325.12, 213.36, "Waveshare scanner (D)", fp="Connector_PinHeader_2.54mm:PinHeader_1x06_P2.54mm_Vertical", ref_at=(322.58, 204.47), val_at=(327.66, 204.47), dnp=True)
wire(j["1"], (306.07, 208.28), (306.07, 209.55)); power((306.07, 209.55), "GND")
wire(j["4"], (299.72, 215.9)); power((299.72, 215.9), "+3V3"); nc(j["5"]); nc(j["6"])
stub(j["2"], "MOD_RX", "l", 5.08); stub(j["3"], "MOD_TX", "l", 5.08)
C(302.26, 234.95, "10uF", "+3V3")
for i, (m, e) in enumerate((("MOD_RX", "SCAN_RX"), ("MOD_TX", "SCAN_TX"))):
    a = R(325.12, 229.87 + i * 10.16, "1k", 90); lo, hi = sorted(a.values()); stub(lo, m, "l", 1.27); stub(hi, e, "r", 1.27)
j = place("Conn_01x08", "J4", 383.54, 215.9, "Expansion", fp="Connector_PinHeader_2.54mm:PinHeader_1x08_P2.54mm_Vertical", ref_at=(381, 204.47), val_at=(386.08, 204.47), dnp=True)
wire(j["1"], (360.68, 208.28)); power((360.68, 208.28), "+5V"); wire(j["2"], (353.06, 210.82), (353.06, 208.28)); power((353.06, 208.28), "+3V3")
for pin, net in (("3", "I2C_SDA"), ("4", "I2C_SCL"), ("6", "IO8"), ("7", "IO9")):
    stub(j[pin], net, "l", 5.08)
nc(j["5"])
wire(j["8"], (373.38, 226.06)); power((373.38, 226.06), "GND")
text(345.44, 234.95, "Plain holes, nothing fitted at the factory.\nModule pin order: GND, RX, TX, 3.3 V, NC, NC.", 1.27)
for i in range(4):
    place("MountingHole", f"H{i + 1}", 347.98 + i * 15.24, 245.11, "M3", in_bom=False, ref_at=(350.52 + i * 15.24, 243.84), val_at=(350.52 + i * 15.24, 246.38))

# ---------------------------------------------------------------- 11 plugs for the button and the touch pad
# Last, so the other parts keep their numbers
box(12.7, 287.02, 287.02, 330.2, "11  Plugs for a photo button and a touch pad, both off the board")
y = 311.15


def esd(ref, x):
    d = place("D_Zener", ref, x, y + 7.62, "ESD9L5.0", 270, "C82326", "ESD9L5.0ST5G", "Diode_SMD:D_SOD-923", ref_at=(x + 5.08, y + 5.08), val_at=(x + 7.62, y + 11.43))
    wire((x, y), d["1"]); power(d["2"], "GND")


a = R(38.1, y - 8.89, "10k"); power(a["1"], "+3V3"); wire(a["2"], (38.1, y)); stub((38.1, y), "PHOTO", "l", 2.54)
c = C(50.8, y + 7.62, "100nF", None); wire((50.8, y), c["1"])
a = R(62.23, y, "1k", 90); lo, hi = sorted(a.values()); wire((38.1, y), (50.8, y), lo)
esd("D13", 73.66)
j = place("Conn_01x02_MountingPin", "J5", 101.6, y, "Photo button", lcsc="C295747", mpn="S2B-PH-SM4-TB(LF)(SN)", fp="Connector_JST:JST_PH_S2B-PH-SM4-TB_1x02-1MP_P2.00mm_Horizontal", ref_at=(105.41, y), val_at=(105.41, y + 2.54))
wire(hi, (73.66, y), j["1"]); label((86.36, y), "BTN"); wire(j["2"], (93.98, y + 2.54), (93.98, y + 7.62)); power((93.98, y + 7.62), "GND")
wire(j["MP"], (j["MP"][0], y + 8.89)); power((j["MP"][0], y + 8.89), "GND")

a = R(165.1, y, "1k", 90); lo, hi = sorted(a.values()); stub(lo, "TOUCH", "l", 5.08)
esd("D14", 177.8)
j = place("Conn_01x03_MountingPin", "J6", 232.41, y - 2.54, "Touch pad", lcsc="C265101", mpn="S3B-PH-SM4-TB(LF)(SN)", fp="Connector_JST:JST_PH_S3B-PH-SM4-TB_1x03-1MP_P2.00mm_Horizontal", ref_at=(236.22, y - 2.54), val_at=(236.22, y))
# pin 1 GND, pin 2 3.3 V, pin 3 signal
wire(hi, (177.8, y), j["3"]); label((195.58, y), "PAD")
wire(j["1"], (223.52, j["1"][1]), (223.52, y + 7.62)); power((223.52, y + 7.62), "GND")
num["R"] += 1
b = place("R", f"R{num['R']}", 207.01, y - 2.54, "100R", 90, *P["100R"][:2], "Resistor_SMD:R_0603_1608Metric", ref_at=(207.01, y - 8.13), val_at=(207.01, y - 5.59)); lo, hi = sorted(b.values()); wire(hi, j["2"]); wire(lo, (199.39, y - 2.54)); power((199.39, y - 2.54), "+3V3")
c = C(213.36, y + 7.62, "100nF", None); wire((213.36, y - 2.54), c["1"])
wire(j["MP"], (j["MP"][0], y + 8.89)); power((j["MP"][0], y + 8.89), "GND")
text(114.3, 321.31, "Button: closes to GND,\npressed reads low.", 1.27)
text(243.84, 314.96, "Pins: GND, 3.3 V, signal.\nFits a ready-made touch\nmodule on all three, or a\nbare metal pad on the\nsignal pin alone.", 1.27)

# ---------------------------------------------------------------- write it
cuts = set(points) | {p for w in wires for p in w}
seg = set()
for a, b in wires:
    on = sorted(p for p in cuts if min(a[0], b[0]) <= p[0] <= max(a[0], b[0]) and min(a[1], b[1]) <= p[1] <= max(a[1], b[1]))
    seg |= {(p, q) for p, q in zip(on, on[1:]) if p != q}
ends = defaultdict(int)
for a, b in seg:
    ends[a] += 1; ends[b] += 1
    items.append(f'(wire (pts (xy {a[0]} {a[1]}) (xy {b[0]} {b[1]})) (stroke (width 0) (type default)) (uuid "{uid()}"))')
for p, n in ends.items():
    if n + points.get(p, 0) >= 3:
        items.append(f'(junction (at {p[0]} {p[1]}) (diameter 0) (color 0 0 0 0) (uuid "{uid()}"))')

lib = "\n".join(re.sub(rf'^\(symbol "{re.escape(n)}"', f'(symbol "{NAME}:{n}"', symbols[n][0]) for n in sorted(used))
(OUT / f"{NAME}.kicad_sch").write_text(
    f'(kicad_sch (version 20250114) (generator "eeschema") (generator_version "9.0") (uuid "{ROOT}") (paper "User" 420 343)\n'
    f'(title_block (title "Kitchen Scanner, all-in-one board") (date "2026-12-30") (rev "0.2 draft") (company "Not built or tested yet") (comment 1 "ESP32-S3, camera, distance sensor, lights, buzzer and plugs on one board"))\n'
    f'(lib_symbols\n{lib}\n)\n' + "\n".join(items) + '\n(sheet_instances (path "/" (page "1")))\n(embedded_fonts no))\n')
(OUT / f"{NAME}.kicad_sym").write_text('(kicad_symbol_lib (version 20241209) (generator "kicad_symbol_editor") (generator_version "9.0")\n' + "\n".join(symbols[n][0] for n in sorted(used)) + "\n)\n")

rows = defaultdict(list)
for ref, value, fp, lcsc, mpn, dnp in bom:
    rows[(value, fp.split(":")[-1], lcsc, mpn, dnp)].append(ref)
key = lambda s: (re.match(r"\D+", s)[0], int(re.search(r"\d+", s)[0]))
with open(OUT / "bom.csv", "w", newline="") as fh:
    w = csv.writer(fh)
    w.writerow(["Comment", "Designator", "Footprint", "LCSC Part Number", "Manufacturer Part Number", "Quantity", "Fitted at the factory"])
    for (value, fp, lcsc, mpn, dnp), refs in sorted(rows.items(), key=lambda kv: key(sorted(kv[1], key=key)[0])):
        w.writerow([value, ",".join(sorted(refs, key=key)), fp, lcsc, mpn, len(refs), "no" if dnp else "yes"])
print(len(bom), "parts,", len(rows), "different")
