#include "i2c_bus.h"

#include <Arduino.h>
#include <Wire.h>

#include "config.h"

namespace i2c_bus {

void begin() {
  static bool begun = false;
  if (begun) return;
  begun = true;
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL, 400000);
  Wire.setTimeOut(20);  // the longest message takes about 5 ms
}

void recover() {
  Wire.end();
  // A part that was sending a byte lets go of the data wire after at most 9 clock pulses.
  pinMode(PIN_I2C_SDA, INPUT_PULLUP);
  pinMode(PIN_I2C_SCL, OUTPUT_OPEN_DRAIN);
  for (int i = 0; i < 9; i++) {
    digitalWrite(PIN_I2C_SCL, LOW);
    delayMicroseconds(5);
    digitalWrite(PIN_I2C_SCL, HIGH);
    delayMicroseconds(5);
  }
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL, 400000);
  Wire.setTimeOut(20);
}

}  // namespace i2c_bus
