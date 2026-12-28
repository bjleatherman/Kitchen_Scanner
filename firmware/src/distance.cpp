#include "distance.h"

#include <Arduino.h>
#include <Wire.h>
#include <vl53l4cd_class.h>

#include "config.h"
#include "scan_gate.h"

namespace distance {
namespace {
VL53L4CD sensor(&Wire, -1);
constexpr uint32_t MEASURE_MS = 33;
}  // namespace

bool begin() {
  pinMode(PIN_DISTANCE_INT, INPUT_PULLUP);
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL, 400000);
  sensor.begin();
  return sensor.InitSensor() == VL53L4CD_ERROR_NONE &&
         sensor.VL53L4CD_SetRangeTiming(MEASURE_MS, 0) == VL53L4CD_ERROR_NONE &&
         sensor.VL53L4CD_StartRanging() == VL53L4CD_ERROR_NONE;
}

bool read(int &mm) {
  if (digitalRead(PIN_DISTANCE_INT) == HIGH) return false;  // low means a reading is ready
  VL53L4CD_Result_t result = {};
  const bool ok = sensor.VL53L4CD_GetResult(&result) == VL53L4CD_ERROR_NONE;
  sensor.VL53L4CD_ClearInterrupt();
  if (!ok) return false;
  // Status 0 is a trustworthy reading. Anything else is treated as nothing there.
  mm = result.range_status == 0 ? result.distance_mm : ScanGate::NOTHING;
  return true;
}

}  // namespace distance
