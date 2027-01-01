#include "distance.h"

#include <Arduino.h>
#include <Wire.h>
#include <vl53l4cx_class.h>

#include "config.h"
#include "i2c_bus.h"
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

namespace {

bool start() {
  pinMode(PIN_DISTANCE_INT, INPUT_PULLUP);
  i2c_bus::begin();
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

// It measures about 30 times a second. Silence means that it lost its place, for example because a
// screen was plugged in on the same wires.
constexpr uint32_t SILENT_MS = 1000, TRY_EVERY_MS = 5000;
uint32_t heardAt = 0, triedAt = 0;
bool silent = false;

}  // namespace

bool begin() {
  const bool found = start();
  heardAt = millis();
  return found;
}

bool read(int &mm) {
  if (digitalRead(PIN_DISTANCE_INT) == HIGH) {  // low means a reading is ready
    const uint32_t now = millis();
    if (now - heardAt < SILENT_MS || (silent && now - triedAt < TRY_EVERY_MS)) return false;
    if (!silent) Serial.println("The distance sensor went quiet. Starting it again.");
    silent = true;
    i2c_bus::recover();
    start();
    triedAt = millis();
    mm = ScanGate::NOTHING;  // nothing counts as held up in the meantime
    return true;
  }
  static VL53L4CX_MultiRangingData_t data;
  const bool ok = sensor.VL53L4CX_GetMultiRangingData(&data) == VL53L4CX_ERROR_NONE;
  sensor.VL53L4CX_ClearInterruptAndStartMeasurement();
  if (!ok) return false;
  if (silent) Serial.println("The distance sensor works again.");
  silent = false;
  heardAt = millis();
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
