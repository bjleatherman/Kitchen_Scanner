#pragma once

// Turns on continuous autofocus in an OV5640 camera. Other cameras have fixed focus and are
// left alone. UNTESTED on a real camera.
namespace focus {

// Call after the camera has started. Takes about 2 seconds for an OV5640.
void begin();
// For the monitor: what the lens is doing now, or "fixed".
const char *state();

}  // namespace focus
