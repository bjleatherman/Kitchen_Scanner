#include "focus.h"

#include <Arduino.h>
#include <Preferences.h>
#include <esp_camera.h>
#include <ov5640_af_firmware.h>

#include <atomic>

#include "lens_curve.h"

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
constexpr uint8_t SINGLE = 0x03, RELEASE = 0x08, SET_LENS = 0x1A;
constexpr uint8_t IDLE = 0x70, FOCUSED = 0x10, STARTING = 0x7F;

sensor_t *sensor = nullptr;
bool working = false;  // the chip's focusing program answers. Whether there is a lens to move is another matter
LensCurve curve;
std::atomic<int> lastStep{-1};  // the debug screen reads it from another task

bool write(uint16_t reg, uint8_t value) { return SCCB_Write16(sensor->slv_addr, reg, value) == 0; }

bool waitFor(uint16_t reg, int value, uint32_t forMs = 2000) {
  for (const uint32_t start = millis(); millis() - start < forMs; delay(5)) {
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

// The program clears COMMAND when it has understood one, and ACK once it's carried out. Focusing can
// take 5 seconds, so nothing waits for that here.
bool command(uint8_t what) {
  return write(ACK, 1) && write(COMMAND, what) && waitFor(COMMAND, 0, 300);
}

void complain(const char *what) {
  const auto get = [](uint16_t reg) { return sensor->get_reg(sensor, reg, 0xFF); };
  Serial.printf("%s (state %02x, command %02x, answer %02x, reset %02x)\n", what, get(STATE), get(COMMAND), get(ACK), get(MCU_RESET));
}

bool start() {
  if (!load()) {
    complain("Autofocus: the program didn't start.");
    return false;
  }
  // Clocks for the focusing parts, and the lens driver on. From the PinePhone's driver:
  // https://github.com/CCF100/pinephone-linux/blob/master/media-ov5640-Implement-autofocus.patch
  sensor->set_reg(sensor, 0x3004, 0x60, 0x60);
  sensor->set_reg(sensor, 0x3005, 0x40, 0x40);
  write(0x3606, 0x3F);
  return true;
}

}  // namespace

void begin() {
  sensor = esp_camera_sensor_get();
  if (!sensor || sensor->id.PID != OV5640_PID) return;
  working = start();
  Serial.println(working ? "Autofocus is on" : "Autofocus did not start. It will be tried again each time the camera wakes up.");
  Preferences store;
  store.begin("focus");
  if (store.isKey("curve") && store.getBytesLength("curve") == sizeof curve) store.getBytes("curve", &curve, sizeof curve);
  store.end();
}

void release() {
  if (working && !command(RELEASE)) complain("The lens didn't answer.");
}

void sleep() {
  release();
  if (working) waitFor(ACK, 0, 200);
}

void once() {
  lastStep = -1;
  if (working && !command(SINGLE)) complain("Autofocus didn't answer.");
}

void wake() {
  if (!sensor || sensor->id.PID != OV5640_PID) return;
  if (!working || !command(RELEASE)) {
    Serial.println("Loading the autofocus program again.");
    working = start();
  }
}

bool moveTo(int step) {
  const bool moved = working && write(PARAMETER_4 - 1, 0) && write(PARAMETER_4, step) && command(SET_LENS) && waitFor(ACK, 0, 500);
  lastStep = moved ? step : -1;
  return moved;
}

int position() { return lastStep; }

void learn(int mm, float step) {
  curve.add(mm, step);
  Preferences store;
  store.begin("focus");
  store.putBytes("curve", &curve, sizeof curve);
  store.end();
}

int stepAt(int mm) { return curve.stepAt(mm); }

int measured() { return curve.count; }

bool locked() {
  return working && sensor->get_reg(sensor, ACK, 0xFF) == 0 && sensor->get_reg(sensor, STATE, 0xFF) == FOCUSED;
}

bool done() { return !working || locked(); }

const char *state() {
  if (!sensor || sensor->id.PID != OV5640_PID) return "fixed";
  if (!working) return "not working, autofocus doesn't answer";
  return locked() ? "locked" : "searching";
}

}  // namespace focus
