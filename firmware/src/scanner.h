#pragma once
#include <string>

// Waveshare Barcode Scanner Module (D), with its factory settings. It decodes by itself and sends text over serial.
// UNTESTED. Measure the voltage on its TX pin before wiring it: it must be 3.3 V, not 5 V.
namespace scanner {

void begin();
// Fills `code` and returns true when a complete read has arrived. Call often.
bool read(std::string &code);
// It starts out awake. Resting, its lights are off and it only looks
// when the light in front of it changes, so wake it as soon as an item is held up. Call as often as you like.
void setAwake(bool awake);
// True while the module answers, or has just read something. False with nothing wired up.
bool connected();

}  // namespace scanner
