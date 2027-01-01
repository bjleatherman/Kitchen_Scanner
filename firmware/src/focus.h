#pragma once

// Turns on continuous autofocus in an OV5640 camera. Other cameras have fixed focus and are
// left alone. UNTESTED on a real camera.
namespace focus {

// Call after the camera has started. Takes about 2 seconds for an OV5640.
void begin();
// Lets go of the lens, which otherwise keeps drawing power, before the camera sleeps.
void sleep();
// Starts focusing again once the camera is awake.
void wake();
// True when the picture is as sharp as it will get: focused, or a lens that doesn't move.
bool done();
// For the monitor: what the lens is doing now, or "fixed".
const char *state();

}  // namespace focus
