#include "camera.h"

#include <Arduino.h>
#include <esp_camera.h>

namespace camera {
namespace {
bool working = false;
}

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
  c.frame_size = FRAMESIZE_SVGA;  // 800 x 600
  c.jpeg_quality = 12;
  c.fb_count = 2;
#endif
  c.fb_location = CAMERA_FB_IN_PSRAM;
  c.grab_mode = CAMERA_GRAB_LATEST;  // the newest frame, not one from before the scan
  working = esp_camera_init(&c) == ESP_OK;
  return working;
}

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
