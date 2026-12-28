#include "scanner.h"

#include <Arduino.h>

#include "config.h"

namespace scanner {
namespace {
constexpr size_t MAX_CODE = 512;
// At 9600 baud a character takes about 1 ms, so a longer silence means the read is over.
constexpr uint32_t END_AFTER_MS = 30;

std::string buffer;
uint32_t lastByte = 0;
}  // namespace

void begin() { Serial1.begin(SCANNER_BAUD, SERIAL_8N1, PIN_SCANNER_TX, PIN_SCANNER_RX); }

bool read(std::string &code) {
  bool complete = false;
  while (!complete && Serial1.available()) {
    const char c = static_cast<char>(Serial1.read());
    lastByte = millis();
    if (c == '\r' || c == '\n') {
      complete = !buffer.empty();
    } else if (c >= ' ' && c <= '~' && buffer.size() < MAX_CODE) {
      buffer += c;
    }
  }
  if (!buffer.empty() && millis() - lastByte > END_AFTER_MS) complete = true;
  if (!complete) return false;
  code.swap(buffer);
  buffer.clear();
  return true;
}

}  // namespace scanner
