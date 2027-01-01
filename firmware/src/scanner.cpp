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
// looks when the light in front of it changes, and maybe also after each command, so the ring blips.
// In command mode it waits to be told, which never happens here. Waveshare's manual for the Module (D)
// leaves that one out. It's in the manual of the GROW GM861S, which takes the same commands.
constexpr uint8_t CONTINUOUS[] = {0x7E, 0x00, 0x08, 0x01, 0x00, 0x00, 0x02, 0x54, 0xDB};
constexpr uint8_t SENSE[] = {0x7E, 0x00, 0x08, 0x01, 0x00, 0x00, 0x03, 0x44, 0xFA};
constexpr uint8_t ON_COMMAND[] = {0x7E, 0x00, 0x08, 0x01, 0x00, 0x00, 0x01, 0x64, 0xB8};
constexpr uint32_t BETWEEN_COMMANDS_MS = 100;
constexpr uint32_t ASK_EVERY_MS = 2000, ASK_AGAIN_MS = 15000, GONE_AFTER_MS = 40000;

ModuleText incoming;
bool there = false;
uint32_t heardAt = 0, askedAt = 0, modeAt = 0;
bool awake = true, senseWhileResting = false;
int modeDue = 0;  // how many more times to send the mode, in case one gets lost

void heard() {
  heardAt = millis();
  if (!there) {
    Serial.println("Scanner module found.");
    modeDue = 2;  // it may still be in the other one, if only the board restarted
  }
  there = true;
}

void sendMode() {
  Serial1.write(awake ? CONTINUOUS : senseWhileResting ? SENSE : ON_COMMAND, sizeof CONTINUOUS);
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

void setAwake(bool on) {
  if (on == awake) return;
  awake = on;
  modeDue = 2;
  heardAt = millis();  // it wasn't asked anything while resting
  // Waking up can't wait: something is being held up.
  if (on && there) sendMode();
  if (there) Serial.println(on ? "Scanner module looking." : "Scanner module resting, lights off.");
}

void answerMonitor(char key) {
  if (key != 'b' && key != 'B') return;
  senseWhileResting = !senseWhileResting;
  if (!awake) modeDue = 1;
  Serial.println(senseWhileResting ? "Scanner module rests in sense mode: it looks when the light changes."
                                   : "Scanner module rests in command mode: it doesn't look at all.");
}

bool connected() { return there; }

}  // namespace scanner
