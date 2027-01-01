#pragma once
#include <Arduino.h>

#include "camera.h"

// A web page on the home network with the pictures from the last focus test, and a button to run it
// again. It's there only after a test, until nobody has opened it for 10 minutes.
namespace test_page {

void start();
// Keeps the picture, and frees it later.
void add(const String &name, uint32_t sharpness, camera::Photo photo);
void finish(const char *verdict);

}  // namespace test_page
