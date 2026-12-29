#include "camera.h"

#include <Arduino.h>
#include <Wire.h>
#include <esp_camera.h>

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

bool working = false;
String why;  // the reason it did not start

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
    focus::begin();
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

Photo take() {
  Photo photo;
  if (!working) return photo;
  camera_fb_t *frame = esp_camera_fb_get();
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
