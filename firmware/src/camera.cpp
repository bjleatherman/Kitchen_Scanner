#include "camera.h"

#include <Arduino.h>
#include <Wire.h>
#include <esp_camera.h>
#include <esp_timer.h>

#include <atomic>

#include "camera_reader.h"
#include "focus.h"

namespace camera {
namespace {
// Sets the brightness by the middle of the picture, where the package is, and turns the picture
// the right way round. Neither matters to a barcode in good light, but photos are for people.
void prepare(sensor_t *sensor) {
  const uint16_t pid = sensor->id.PID;
  if (pid == OV3660_PID || pid == OV5640_PID) {
    // How much each part of the picture counts, 4 across and 4 down, two to a register.
    const uint8_t weights[] = {0x11, 0x11, 0x81, 0x18, 0x81, 0x18, 0x11, 0x11};
    for (int i = 0; i < 8; i++) sensor->set_reg(sensor, 0x5688 + i, 0xFF, weights[i]);
  }
  // This one starts out mirrored.
  if (pid == OV3660_PID) sensor->set_hmirror(sensor, !sensor->status.hmirror);
}

// The driver leaves out the settings that the sensor's makers give for its analog side, and keeps the
// ones for small pictures when it takes large ones. Both can leave vertical lines in dark pictures.
// From Linux's driver (ov5640_init_setting and ov5640_setting_QSXGA_2592_1944) and OmniVision's
// application notes. UNTESTED on a real camera, so the key "n" in the monitor turns them off and on.
struct Setting {
  uint16_t reg;
  uint8_t value, before;
};
Setting cleaner[] = {
    {0x3630, 0x36}, {0x3631, 0x0e}, {0x3632, 0xe2}, {0x3633, 0x12}, {0x3621, 0xe0}, {0x3704, 0xa0}, {0x3703, 0x5a},
    {0x3715, 0x78}, {0x3717, 0x01}, {0x370b, 0x60}, {0x3705, 0x1a}, {0x3905, 0x02}, {0x3906, 0x10}, {0x3901, 0x0a},
    {0x3731, 0x12}, {0x3620, 0x52}, {0x371b, 0x20}, {0x3635, 0x13}, {0x3636, 0x03}, {0x3634, 0x40}, {0x3622, 0x01},
    // For full-size pictures
    {0x3618, 0x04}, {0x3612, 0x2b}, {0x3708, 0x21}, {0x3709, 0x12}, {0x370c, 0x00}, {0x4001, 0x02}, {0x4004, 0x06},
};
bool isClean = false;

void setClean(bool on) {
  sensor_t *sensor = esp_camera_sensor_get();
  if (sensor->id.PID != OV5640_PID) return;
  for (Setting &s : cleaner) {
    if (on) s.before = sensor->get_reg(sensor, s.reg, 0xFF);
    sensor->set_reg(sensor, s.reg, 0xFF, on ? s.value : s.before);
  }
  isClean = on;
}

// How hard the sensor has to work for enough light.
void printLight() {
  sensor_t *sensor = esp_camera_sensor_get();
  if (sensor->id.PID != OV5640_PID) return;
  const auto get = [&](int reg) { return sensor->get_reg(sensor, reg, 0xFF); };
  const int lines = (get(0x3500) & 15) << 12 | get(0x3501) << 4 | get(0x3502) >> 4;
  const int most = get(0x3a02) << 8 | get(0x3a03);
  const float gain = ((get(0x350a) & 3) << 8 | get(0x350b)) / 16.0f;
  Serial.printf("  light: exposure %d of %d, gain %.1f of 15.5%s\n", lines, most, gain,
                gain > 8 ? ". Too dark: expect a grainy picture" : "");
}

bool working = false;
String why;  // the reason it did not start

std::atomic<bool> needed{false}, isAwake{false}, goodForPhoto{false}, photoFocus{false}, photoDone{false}, focusTest{false};
std::atomic<int64_t> awakeSince{0};  // microseconds since start
SemaphoreHandle_t taking;            // only one task at a time may wait for a picture

// Sensor standby, from the OV3660's and OV5640's data sheets. Everything set in it is kept. On this board
// people measured an OV5640 go from 104 mA to 1.4 mA:
// https://forum.seeedstudio.com/t/xiao-esp32s3-sense-camera-sleep-current/271258
constexpr int SYSTEM = 0x3008, STANDBY = 0x40;

bool canSleep() {
  const uint16_t pid = esp_camera_sensor_get()->id.PID;
  return pid == OV3660_PID || pid == OV5640_PID;
}

bool setStandby(bool standby) {
  if (!canSleep()) return true;  // said once, in begin()
  sensor_t *sensor = esp_camera_sensor_get();
  sensor->set_reg(sensor, SYSTEM, STANDBY, standby ? STANDBY : 0);
  const int now = sensor->get_reg(sensor, SYSTEM, 0xFF);
  return now >= 0 && bool(now & STANDBY) == standby;
}

// Pictures from before it slept would otherwise come first.
void throwAwayOld() {
  while (esp_camera_available_frames()) {
    camera_fb_t *old = esp_camera_fb_get();
    if (!old) return;
    esp_camera_fb_return(old);
  }
}

void wakeUp() {
  xSemaphoreTake(taking, portMAX_DELAY);
  throwAwayOld();
  xSemaphoreGive(taking);
  if (!setStandby(false)) Serial.println("The camera didn't answer when woken up.");
  awakeSince = esp_timer_get_time();
  isAwake = true;
  Serial.println("Camera on.");
  focus::wake();
}

void goToSleep() {
  static int64_t total = 0;
  goodForPhoto = false;
  isAwake = false;
  focus::sleep();
  if (!setStandby(true)) {
    Serial.println("WARNING: the camera did not go to sleep, so it stays warm. Unplug the board if it gets hot.");
  }
  const int64_t now = esp_timer_get_time();
  total += now - awakeSince;
  Serial.printf("Camera off, after %.1f s. On for %.0f%% of the time since the start.\n", (now - awakeSince) / 1e6, total * 100.0 / now);
}

#ifdef CAMERA_READER
// Shows whether the lens moves at all: a picture with it let go, set for far away, and one after focusing.
void testFocus() {
  const auto measure = [] {
    const uint32_t from = camera_reader::status().taken;
    for (const uint32_t start = millis(); camera_reader::status().taken < from + 4 && millis() - start < 6000;) delay(20);
    return camera_reader::status().sharpness;
  };
  Serial.println("FOCUS TEST: hold something with print on it still, about 15 cm away.");
  delay(1500);
  focus::release();
  delay(500);
  const uint32_t away = measure();
  focus::once();
  for (const uint32_t start = millis(); !focus::done() && millis() - start < 4000;) delay(20);
  const bool locked = focus::done();
  const uint32_t close = measure();
  Serial.printf("FOCUS TEST: sharpness %lu with the lens set for far away, %lu after focusing. Focus %s.\n", away, close,
                locked ? "locked" : "did not lock");
  const bool moves = close * 2 > away * 3 || away * 2 > close * 3;
  Serial.println(moves ? "FOCUS TEST: the lens moves."
                       : "FOCUS TEST: no clear difference. Try again in better light. If that stays so, the lens is stuck, or this camera has no autofocus.");
  printLight();
  focus::wake();
  focusTest = false;
}
#else
void testFocus() {
  Serial.println("The focus test needs a camera build.");
  focusTest = false;
}
#endif

// In a task of its own, because the lens can take a while to answer.
void runPower(void *) {
  constexpr int64_t SETTLE_US = 800 * 1000, LONGEST_FOCUS_US = 2500 * 1000;
  awakeSince = 0;  // counts the start, when it was on too
  goToSleep();
  while (true) {
    if (needed != isAwake) needed ? wakeUp() : goToSleep();
    static int64_t searchingSince = 0;  // only counts for a photo
    if (!isAwake) searchingSince = 0, photoDone = false;
    if (isAwake && focusTest) testFocus();
    if (isAwake && photoDone.exchange(false) && searchingSince) {
      searchingSince = 0;
      focus::wake();
    }
    if (isAwake && photoFocus.exchange(false)) {
      goodForPhoto = false;
      searchingSince = esp_timer_get_time();
      focus::once();
    }
    if (isAwake && !goodForPhoto) {
      const int64_t since = esp_timer_get_time() - (searchingSince ? searchingSince : awakeSince.load());
      // The first pictures after sleeping can have odd colors.
      if (since > LONGEST_FOCUS_US || (since > SETTLE_US && focus::done())) {
        const bool locked = focus::done();
        goodForPhoto = true;
        Serial.printf("%s after %.1f s, focus %s%s.\n", searchingSince ? "Focused for the photo" : "Camera ready", since / 1e6,
                      focus::state(), locked ? "" : " (it didn't find anything sharp in time)");
        printLight();
      }
    }
    delay(20);
  }
}

String text(const char *format, ...) {
  char line[120];
  va_list values;
  va_start(values, format);
  vsnprintf(line, sizeof(line), format, values);
  va_end(values);
  return line;
}

#ifdef BENCH_SCANNER_ONLY
// Says why the camera did not start: the board's memory, no answer, or an unknown sensor.
void explain(const camera_config_t &c) {
  why += text("  extra memory: %u KB (should be about 8000)\n", unsigned(ESP.getPsramSize() / 1024));
  // A sensor only answers while it has a clock. The driver stopped its own when it gave up.
  ledcAttach(c.pin_xclk, c.xclk_freq_hz, 1);
  ledcWrite(c.pin_xclk, 1);
  delay(50);
  Wire1.begin(c.pin_sccb_sda, c.pin_sccb_scl, 100000);
  Wire1.setTimeOut(20);
  int answers = 0;
  for (int address = 0x08; address < 0x78; address++) {
    Wire1.beginTransmission(address);
    const uint8_t result = Wire1.endTransmission();
    if (result == 5) {  // timed out, and so would every other address
      why += "  the camera's wires are stuck, so it is badly seated or damaged\n";
      answers = -1;
      break;
    }
    if (result != 0) continue;
    answers++;
    // Sensors keep their model number at 0x300A, or at 0x0A on the OV2640.
    uint8_t id[4] = {};
    Wire1.beginTransmission(address);
    Wire1.write(0x30);
    Wire1.write(0x0A);
    Wire1.endTransmission();
    if (Wire1.requestFrom(address, 2) == 2) Wire1.readBytes(id, 2);
    Wire1.beginTransmission(address);
    Wire1.write(0x0A);
    Wire1.endTransmission();
    if (Wire1.requestFrom(address, 1) == 1) id[2] = Wire1.read();
    why += text("  something answers at 0x%02x, model %02x%02x or %02x\n", address, id[0], id[1], id[2]);
  }
  if (answers == 0) why += "  nothing answers on the camera's wires, so it is not connected or has no power\n";
  Wire1.end();
  ledcDetach(c.pin_xclk);
}
#endif
}  // namespace

bool begin() {
  camera_config_t c = {};
  c.ledc_channel = LEDC_CHANNEL_7;  // kept away from the buzzer, which gets the first free one
  c.ledc_timer = LEDC_TIMER_3;
  c.pin_pwdn = -1;
  c.pin_reset = -1;
  c.pin_xclk = 10;
  c.pin_sccb_sda = 40;
  c.pin_sccb_scl = 39;
  c.pin_d7 = 48;
  c.pin_d6 = 11;
  c.pin_d5 = 12;
  c.pin_d4 = 14;
  c.pin_d3 = 16;
  c.pin_d2 = 18;
  c.pin_d1 = 17;
  c.pin_d0 = 15;
  c.pin_vsync = 38;
  c.pin_href = 47;
  c.pin_pclk = 13;
  c.xclk_freq_hz = 20000000;
  c.pixel_format = PIXFORMAT_JPEG;
#ifdef CAMERA_READER
  c.frame_size = FRAMESIZE_UXGA;  // 1600 x 1200, because a barcode's thinnest bars need 2 pixels
  c.jpeg_quality = 10;
  c.fb_count = 3;  // one to fill, one being searched, one for take()
#else
  c.frame_size = FRAMESIZE_UXGA;  // 1600 x 1200, so that small print on a package can be read
  c.jpeg_quality = 12;
  c.fb_count = 2;
#endif
  c.fb_location = CAMERA_FB_IN_PSRAM;
  c.grab_mode = CAMERA_GRAB_LATEST;  // the newest frame, not one from before the scan
  esp_err_t error = esp_camera_init(&c);
  if (error != ESP_OK) {  // some sensors need longer to wake up
    delay(300);
    error = esp_camera_init(&c);
  }
  working = error == ESP_OK;
  if (working) {
    Serial.printf("Camera found, sensor 0x%x\n", esp_camera_sensor_get()->id.PID);
    prepare(esp_camera_sensor_get());
    if (!canSleep()) Serial.println("This kind of camera can't be put to sleep, so it stays warm.");
    setClean(true);
    focus::begin();
    taking = xSemaphoreCreateMutex();
    xTaskCreatePinnedToCore(runPower, "camera power", 6 * 1024, nullptr, 1, nullptr, 0);
  } else {
    why = text("Camera failed to start: %s\n", esp_err_to_name(error));
#ifdef BENCH_SCANNER_ONLY
    explain(c);
#endif
    Serial.print(why);
  }
  return working;
}

bool ready() { return working; }
const char *problem() { return why.c_str(); }

void setAwake(bool awake) { needed = awake; }
bool awake() { return isAwake; }
bool settled() { return goodForPhoto && !photoFocus; }
void focusForPhoto() { photoFocus = true; }
bool testing() { return focusTest; }

void answerMonitor(char key) {
  if (!working) return;
  if (key == 'f') focusTest = true;
  if (key == 'n' && esp_camera_sensor_get()->id.PID == OV5640_PID) {
    setClean(!isClean);
    Serial.printf("Settings against lines in the picture: %s\n", isClean ? "on" : "off");
  }
}

camera_fb_t *frame(uint32_t waitMs, int64_t since) {
  if (!working) return nullptr;
  camera_fb_t *found = nullptr;
  xSemaphoreTake(taking, portMAX_DELAY);
  for (const uint32_t start = millis(); isAwake && !found && millis() - start < waitMs; delay(2)) {
    if (!esp_camera_available_frames()) continue;  // the driver would wait for 4 seconds
    found = esp_camera_fb_get();
    if (found && found->timestamp.tv_sec * 1000000LL + found->timestamp.tv_usec < max(since, awakeSince.load())) {
      esp_camera_fb_return(found);  // too old, perhaps from before it slept
      found = nullptr;
    }
  }
  xSemaphoreGive(taking);
  return found;
}

Photo take() {
  Photo photo;
  // Not the picture that was already on its way when the lights changed or the lens moved.
  camera_fb_t *frame = camera::frame(2000, esp_timer_get_time());
  photoDone = true;
  if (!frame) return photo;
  photo.jpeg = static_cast<uint8_t *>(ps_malloc(frame->len));
  if (photo.jpeg) {
    memcpy(photo.jpeg, frame->buf, frame->len);
    photo.size = frame->len;
  }
  esp_camera_fb_return(frame);
  return photo;
}

}  // namespace camera
