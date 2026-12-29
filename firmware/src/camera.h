#pragma once
#include <cstddef>
#include <cstdint>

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
// Returns an empty photo if the camera is missing or memory is short.
Photo take();

}  // namespace camera
