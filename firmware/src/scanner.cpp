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
constexpr uint32_t ASK_EVERY_MS = 2000, ASK_AGAIN_MS = 15000, GONE_AFTER_MS = 40000;

ModuleText incoming;
bool there = false;
uint32_t heardAt = 0, askedAt = 0;

void heard() {
  heardAt = millis();
  if (!there) Serial.println("Scanner module found.");
  there = true;
}

void ask() {
  if (there && millis() - heardAt > GONE_AFTER_MS) {
    there = false;
    Serial.println("The scanner module stopped answering. Check its wires.");
  }
  if (millis() - askedAt < (there ? ASK_AGAIN_MS : ASK_EVERY_MS)) return;
  askedAt = millis();
  Serial1.write(SHORT_PAUSE, sizeof SHORT_PAUSE);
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

bool connected() { return there; }

}  // namespace scanner
