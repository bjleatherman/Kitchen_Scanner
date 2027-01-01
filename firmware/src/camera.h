#pragma once
#include <cstddef>
#include <cstdint>

#include <esp_camera.h>

// The XIAO Sense's own camera. Takes photos. In the camera builds, camera_reader.h also
// looks for barcodes in them.
namespace camera {

struct Photo {
  uint8_t *jpeg = nullptr;  // free with free()
  size_t size = 0;
};

bool begin();
// Why begin() returned false, one or more lines. Empty if it worked.
const char *problem();
// Whether begin() worked.
bool ready();
// The camera sleeps after begin(), because it gets hot. Say here whether it's needed, as often as
// you like. Waking up and going to sleep happen in the background, and the monitor tells when.
void setAwake(bool awake);
bool awake();
// True when it has been awake long enough for a good photo.
bool settled();
// The newest picture, or null if it's asleep or takes longer than that. Give it back with
// esp_camera_fb_return().
camera_fb_t *frame(uint32_t waitMs);
// Returns an empty photo if the camera is missing or asleep, or memory is short.
Photo take();

}  // namespace camera
