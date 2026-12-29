#pragma once
#include <string>

// Shows what the camera sees on a phone, for finding the distance and focus where barcodes read.
// Only in the camera-bench build. The board makes its own Wi-Fi network and joins no other.
namespace preview {

void begin();
void update(const std::string &lastRead);

}  // namespace preview
