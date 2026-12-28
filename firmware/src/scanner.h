#pragma once
#include <string>

// Waveshare Barcode Scanner Module (D). It decodes by itself and sends text over serial.
// UNTESTED. Measure the voltage on its TX pin before wiring it: it must be 3.3 V, not 5 V.
namespace scanner {

void begin();
// Fills `code` and returns true when a complete read has arrived.
bool read(std::string &code);

}  // namespace scanner
