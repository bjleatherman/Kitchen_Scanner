#pragma once

// Autofocus for an OV5640 camera. Other cameras have fixed focus and are
// left alone. UNTESTED on a real camera.
namespace focus {

// Call after the camera has started. Takes about 2 seconds for an OV5640.
void begin();
// Lets go of the lens, which otherwise keeps drawing power, before the camera sleeps.
void sleep();
// Once the camera is awake: checks that the focusing program still answers.
void wake();
// Focuses once on what's in the middle, then holds the lens still. Takes up to 5 seconds.
void once();
// Lets the lens go back to far away.
void release();
// Moves the lens, from 0 for far away to 255 for closest. False if it didn't answer.
bool moveTo(int step);
// Where it was last moved to, or -1 if it can't be, or an autofocus search moved it.
int position();
// Remembers, also without power, which position was sharpest at a distance.
void learn(int mm, float step);
// The position for a distance, and how many distances that's based on. With none it's a guess.
int stepAt(int mm);
int measured();
// Says whether it focused on something.
bool locked();
// True when there's nothing to wait for: it focused, or can't.
bool done();
// For the monitor: what the lens is doing now, or "fixed".
const char *state();

}  // namespace focus
