#pragma once
#include <string>

// Waveshare Barcode Scanner Module (D), with its factory settings. It decodes by itself and sends text over serial.
// UNTESTED. Measure the voltage on its TX pin before wiring it: it must be 3.3 V, not 5 V.
namespace scanner {

void begin();
// Fills `code` and returns true when a complete read has arrived. Call often.
bool read(std::string &code);
// It starts out awake. Resting, it doesn't look and its lights are off, so wake it as soon as an item is held up. Call as often as you like.
void setAwake(bool awake);
// For the monitor: b switches between two ways of resting, to see which one stays dark.
void answerMonitor(char key);
// True while the module answers, or has just read something. False with nothing wired up.
bool connected();

}  // namespace scanner
