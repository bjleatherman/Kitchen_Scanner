#include "focus.h"

#include <Arduino.h>
#include <esp_camera.h>
#include <ov5640_af_firmware.h>

// From the camera driver, which does not declare it publicly. Its public set_reg() reads before
// every write, which would more than double the loading time.
extern "C" int SCCB_Write16(uint8_t address, uint16_t reg, uint8_t value);

namespace focus {
namespace {

// The sequence is the one in Espressif's sensors/ov5640_af.c, which the Arduino package has
// switched off.
constexpr uint16_t MCU_RESET = 0x3000;
constexpr uint16_t COMMAND = 0x3022, ACK = 0x3023, PARAMETER_4 = 0x3028;
constexpr uint16_t STATE = 0x3029;
constexpr uint16_t PROGRAM = 0x8000;
constexpr uint8_t RELEASE = 0x08, CONTINUOUS = 0x04;
constexpr uint8_t IDLE = 0x70, FOCUSED = 0x10, STARTING = 0x7F;

sensor_t *sensor = nullptr;
bool working = false;

bool write(uint16_t reg, uint8_t value) { return SCCB_Write16(sensor->slv_addr, reg, value) == 0; }

bool waitFor(uint16_t reg, int value) {
  for (const uint32_t start = millis(); millis() - start < 2000; delay(5)) {
    if (sensor->get_reg(sensor, reg, 0xFF) == value) return true;
  }
  return false;
}

bool load() {
  if (!write(MCU_RESET, 0x20)) return false;
  for (size_t i = 0; i < sizeof ov5640_af_firmware; i++) {
    if (!write(PROGRAM + i, ov5640_af_firmware[i])) return false;
  }
  for (uint16_t reg = COMMAND; reg <= PARAMETER_4; reg++) {
    if (!write(reg, 0)) return false;
  }
  return write(STATE, STARTING) && write(MCU_RESET, 0) && waitFor(STATE, IDLE);
}

bool keepFocusing() {
  return write(COMMAND, 0x01) && write(COMMAND, RELEASE) && waitFor(ACK, 0) && write(ACK, 1) &&
         write(COMMAND, CONTINUOUS) && waitFor(ACK, 0);
}

}  // namespace

void begin() {
  sensor = esp_camera_sensor_get();
  if (!sensor || sensor->id.PID != OV5640_PID) return;
  working = load() && keepFocusing();
  Serial.println(working ? "Autofocus is on" : "Autofocus did not start, so the focus stays where it is");
}

const char *state() {
  if (!sensor || sensor->id.PID != OV5640_PID) return "fixed";
  if (!working) return "autofocus did not start";
  return sensor->get_reg(sensor, STATE, 0xFF) == FOCUSED ? "locked" : "searching";
}

}  // namespace focus
