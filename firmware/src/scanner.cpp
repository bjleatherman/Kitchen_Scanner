#include "scanner.h"

#include <Arduino.h>
#include <driver/gpio.h>

#include "config.h"
#include "module_text.h"

namespace scanner {
namespace {
// Sets the pause after each read to 300 ms. It's 1 second from the factory, so a barcode read just
// before the item was close enough would be a second late. Not saved in the module, so it's sent
// again after a power cut. The answer also shows that the module is there.
constexpr uint8_t SHORT_PAUSE[] = {0x7E, 0x00, 0x08, 0x01, 0x00, 0x05, 0x03, 0xBB, 0x0F};
// Its blue light is on for as long as it's looking. In continuous mode that's always. In sense mode it
// only looks when the light in front of it changes, and for a moment after each command. The command
// mode of similar modules (1 instead of 3) doesn't work: its light stayed on.
constexpr uint8_t CONTINUOUS[] = {0x7E, 0x00, 0x08, 0x01, 0x00, 0x00, 0x02, 0x54, 0xDB};
constexpr uint8_t SENSE[] = {0x7E, 0x00, 0x08, 0x01, 0x00, 0x00, 0x03, 0x44, 0xFA};
// How much the light has to change in sense mode: the least sensitive there is, because the distance
// sensor does the waking. Waveshare's manual calls these two addresses reserved, but lists the two
// settings. The addresses are from the GM861S manual. Not saved in the module either.
constexpr uint8_t LEAST_SENSITIVE[] = {0x7E, 0x00, 0x08, 0x02, 0x00, 0x0F, 0xFF, 0xFF, 0x78, 0xFF};
constexpr uint32_t BETWEEN_COMMANDS_MS = 100;
constexpr uint32_t ASK_EVERY_MS = 2000, ASK_AGAIN_MS = 15000, GONE_AFTER_MS = 40000;

ModuleText incoming;
bool there = false;
uint32_t heardAt = 0, askedAt = 0, modeAt = 0;
bool awake = true;
bool sensitivityDue = false;
int modeDue = 0;  // how many more times to send the mode, in case one gets lost

void heard() {
  heardAt = millis();
  if (!there) {
    Serial.println("Scanner module found.");
    sensitivityDue = true;
    modeDue = 2;  // it may still be in the other one, if only the board restarted
  }
  there = true;
}

void sendMode() {
  Serial1.write(awake ? CONTINUOUS : SENSE, sizeof CONTINUOUS);
  modeAt = millis();
  modeDue--;
}

void ask() {
  if (modeDue > 0 && millis() - modeAt >= 5 * BETWEEN_COMMANDS_MS && millis() - askedAt >= BETWEEN_COMMANDS_MS) sendMode();
  if (there && awake && millis() - heardAt > GONE_AFTER_MS) {
    there = false;
    Serial.println("The scanner module stopped answering. Check its wires.");
  }
  if (there && !awake) return;  // leave it in peace, or its light may come on
  if (millis() - modeAt < BETWEEN_COMMANDS_MS) return;
  if (millis() - askedAt < (there ? ASK_AGAIN_MS : ASK_EVERY_MS)) return;
  askedAt = millis();
  // They take turns, in case one gets lost. Any answer shows that the module is there.
  if (there && sensitivityDue) Serial1.write(LEAST_SENSITIVE, sizeof LEAST_SENSITIVE);
  else Serial1.write(SHORT_PAUSE, sizeof SHORT_PAUSE);
  sensitivityDue = there && !sensitivityDue;
}
}  // namespace

void begin() {
  Serial1.setRxBufferSize(1024);
  Serial1.begin(SCANNER_BAUD, SERIAL_8N1, PIN_SCANNER_TX, PIN_SCANNER_RX);
  // Otherwise a pin with nothing on it picks up noise that looks like text.
  gpio_pullup_en(static_cast<gpio_num_t>(PIN_SCANNER_TX));
}

bool read(std::string &code) {
  bool complete = false;
  while (!complete && Serial1.available()) {
    incoming.add(millis(), Serial1.read());
    complete = incoming.take(millis(), code);
  }
  if (!complete) complete = incoming.take(millis(), code);
  // Noise is rarely this long.
  if (incoming.answered() || (complete && code.size() >= 6)) heard();
  ask();
  return complete;
}

void setAwake(bool on) {
  if (on == awake) return;
  awake = on;
  modeDue = 2;
  heardAt = millis();  // it wasn't asked anything while resting
  // Waking up can't wait: something is being held up.
  if (on && there) sendMode();
  if (there) Serial.println(on ? "Scanner module looking." : "Scanner module resting, lights off.");
}

bool connected() { return there; }

}  // namespace scanner
