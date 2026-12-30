#include "firmware_version.h"

#include <Arduino.h>
#include <firmware_id.h>

#define TEXT_OF(x) #x
#define TEXT(x) TEXT_OF(x)

namespace firmware_version {

const char *const FOR_SITE = FIRMWARE_ID " " FIRMWARE_BUILD " " TEXT(FIRMWARE_DATE);

void print() { Serial.println("Firmware " FIRMWARE_ID ", build " FIRMWARE_BUILD ", code from " FIRMWARE_DATE_TEXT); }

void answerMonitor() {
  while (Serial.available()) {
    const int key = Serial.read();
    if (key == 'v' || key == 'V') print();
  }
}

}  // namespace firmware_version
