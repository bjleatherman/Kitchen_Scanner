#include "screen.h"

#include <Arduino.h>
#include <Wire.h>

#include "i2c_bus.h"

namespace screen {
namespace {

constexpr uint8_t ADDRESSES[] = {0x3C, 0x3D};  // depends on the make
constexpr uint32_t LOOK_EVERY_MS = 1000;
constexpr uint32_t START_AFTER_MS = 100;  // for its power to settle, and its plug to be all the way in
constexpr uint32_t REFRESH_EVERY_MS = 3000;
constexpr uint32_t TEXT_EVERY_MS = 200;
constexpr uint32_t DARK_AFTER_MS = 10 * 60 * 1000;
constexpr int PIECE = 32;

// From the SSD1306 datasheet, for 128 x 64 with its own 3.3 V supply. Turned on separately.
constexpr uint8_t SETTINGS[] = {
    0xD5, 0x80,        // clock
    0xA8, 63,          // 64 lines
    0xD3, 0, 0x40,     // no offset
    0x8D, 0x14,        // make the high voltage from 3.3 V
    0x20, 0x02,        // each row gets its own address
    0xA1, 0xC8,        // the right way up
    0xDA, 0x12,        // how 64 lines are wired
    0x81, 0x60,        // not too bright
    0xD9, 0xF1, 0xDB, 0x40,
    0xA4, 0xA6, 0x2E,  // show the memory, not inverted, no scrolling
};

enum class State { Missing, Starting, On } state = State::Missing;
uint8_t address;
uint32_t since = 0, lookedAt = 0, refreshedAt = 0, textAt = 0, wokenAt = 0;
ScreenText::Dots wanted, sent;
constexpr int PIECES = sizeof(ScreenText::Dots) / PIECE;
bool stale[PIECES];  // has to be sent, even if it looks the same
int next = 0;
bool dark = false;

// 0 when it worked, or 5 when the wires are stuck. See Wire.endTransmission().
int send(uint8_t kind, const uint8_t *data, size_t size) {
  Wire.beginTransmission(address);
  Wire.write(kind);
  Wire.write(data, size);
  return Wire.endTransmission();
}
bool command(const uint8_t *data, size_t size) { return send(0x00, data, size) == 0; }

void lost() {
  state = State::Missing;
  lookedAt = millis();
  Serial.println("Debug screen: gone.");
}

void look() {
  static uint32_t recoveredAt = 0;
  for (const uint8_t a : ADDRESSES) {
    Wire.beginTransmission(a);
    const int answer = Wire.endTransmission();
    if (answer == 0) {
      address = a;
      state = State::Starting;
      since = millis();
      return;
    }
    if (answer == 5) {
      if (millis() - recoveredAt > 10000) {
        recoveredAt = millis();
        i2c_bus::recover();
      }
      return;
    }
  }
}

// Also done now and then while it's on. A screen that was swapped quickly starts out dark, and a
// loose plug can garble it. Neither can be noticed otherwise.
bool configure() {
  const uint8_t on = dark ? 0xAE : 0xAF;
  if (!command(SETTINGS, sizeof SETTINGS) || !command(&on, 1)) return false;
  refreshedAt = millis();
  for (bool &s : stale) s = true;
  return true;
}

// Returns false when there's nothing to send.
bool sendPiece(bool &ok) {
  for (int i = 0; i < PIECES; i++) {
    const int piece = (next + i) % PIECES, at = piece * PIECE;
    if (!stale[piece] && !memcmp(&wanted[at], &sent[at], PIECE)) continue;
    const int x = at % ScreenText::WIDTH;
    const uint8_t where[] = {uint8_t(0xB0 | at / ScreenText::WIDTH), uint8_t(x & 0x0F), uint8_t(0x10 | x >> 4)};
    ok = command(where, sizeof where) && send(0x40, &wanted[at], PIECE) == 0;
    memcpy(&sent[at], &wanted[at], PIECE);
    stale[piece] = false;
    next = piece + 1;
    return true;
  }
  return false;
}

}  // namespace

void begin() {
  i2c_bus::begin();
  look();
}

void update() {
  const uint32_t now = millis();
  if (state == State::Missing) {
    if (now - lookedAt < LOOK_EVERY_MS) return;
    lookedAt = now;
    look();
    return;
  }
  bool ok = true;
  if (state == State::Starting) {
    if (now - since < START_AFTER_MS) return;
    wokenAt = now;
    dark = false;
    wanted.fill(0);
    if (!configure()) {
      state = State::Missing;  // not all the way in yet
      lookedAt = now;
      return;
    }
    state = State::On;
    textAt = now - TEXT_EVERY_MS;
    Serial.printf("Debug screen: found at 0x%02x.\n", address);
    return;
  }
  const bool shouldBeDark = now - wokenAt >= DARK_AFTER_MS;
  if (shouldBeDark != dark || now - refreshedAt >= REFRESH_EVERY_MS) {
    dark = shouldBeDark;
    ok = configure();
  } else {
    sendPiece(ok);
  }
  if (!ok) lost();
}

bool wantsText() { return state == State::On && !dark && millis() - textAt >= TEXT_EVERY_MS; }

void show(const ScreenText::Lines &lines) {
  textAt = millis();
  ScreenText::draw(lines, wanted);
}

void wake() { wokenAt = millis(); }

}  // namespace screen
