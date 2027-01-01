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
// Call with every reading of the distance sensor, or -1 when it sees nothing. The lens follows it.
// Without these, an OV5640 searches for the focus by itself, which takes up to 5 seconds.
void setDistance(int mm);
// Focuses on what's held up now, and then holds the lens still. settled() is true again when
// that's done, or has taken too long. The next take() ends it.
void focusForPhoto();
// For the monitor: what to do when a key is pressed. See docs/camera-reader.md.
void answerMonitor(char key);
// True while that needs the camera to be on.
bool testing();
// The newest picture, or null if it's asleep or takes longer than that. `since` leaves out those begun
// before then, in microseconds since the start. Give it back with esp_camera_fb_return().
camera_fb_t *frame(uint32_t waitMs, int64_t since = 0);
// Returns an empty photo if the camera is missing or asleep, or memory is short.
Photo take();

}  // namespace camera
