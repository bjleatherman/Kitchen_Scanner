#include "distance.h"

#include <Arduino.h>
#include <Wire.h>
#include <vl53l4cx_class.h>

#include "config.h"
#include "scan_gate.h"

namespace distance {
namespace {

constexpr uint8_t ADDRESS = 0x29;
VL53L4CX sensor(&Wire, -1);

bool writeRegister(uint16_t index, uint8_t value) {
  Wire.beginTransmission(ADDRESS);
  Wire.write(index >> 8);
  Wire.write(index & 0xFF);
  Wire.write(value);
  return Wire.endTransmission() == 0;
}

bool trustworthy(uint8_t status) {
  return status == VL53L4CX_RANGESTATUS_RANGE_VALID ||
         status == VL53L4CX_RANGESTATUS_RANGE_VALID_MIN_RANGE_CLIPPED ||  // very close up
         status == VL53L4CX_RANGESTATUS_RANGE_VALID_MERGED_PULSE;
}

}  // namespace

bool begin() {
  pinMode(PIN_DISTANCE_INT, INPUT_PULLUP);
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL, 400000);
  // Restart the sensor, which may still be measuring from before the board restarted. This also
  // finds out if it is connected at all: ST's driver would wait forever for a missing one.
  if (!writeRegister(VL53L4CX_SOFT_RESET, 0)) return false;
  delay(1);
  writeRegister(VL53L4CX_SOFT_RESET, 1);
  delay(5);
  Wire.beginTransmission(ADDRESS);
  if (Wire.endTransmission() != 0) return false;

  sensor.begin();
  // The driver's defaults suit us: a reading about every 33 ms.
  return sensor.InitSensor(ADDRESS << 1) == VL53L4CX_ERROR_NONE &&
         sensor.VL53L4CX_StartMeasurement() == VL53L4CX_ERROR_NONE;
}

bool read(int &mm) {
  if (digitalRead(PIN_DISTANCE_INT) == HIGH) return false;  // low means a reading is ready
  static VL53L4CX_MultiRangingData_t data;
  const bool ok = sensor.VL53L4CX_GetMultiRangingData(&data) == VL53L4CX_ERROR_NONE;
  sensor.VL53L4CX_ClearInterruptAndStartMeasurement();
  if (!ok) return false;
  // This sensor can see several things at once. The nearest one is the item.
  mm = ScanGate::NOTHING;
  for (int i = 0; i < data.NumberOfObjectsFound && i < VL53L4CX_MAX_RANGE_RESULTS; i++) {
    const auto &target = data.RangeData[i];
    if (!trustworthy(target.RangeStatus)) continue;
    const int distance = max<int>(target.RangeMilliMeter, 0);  // slightly negative when touching
    if (mm == ScanGate::NOTHING || distance < mm) mm = distance;
  }
  return true;
}

}  // namespace distance
