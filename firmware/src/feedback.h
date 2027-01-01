#pragma once
#include <cstdint>

// Lights and buzzer. Nothing here waits, so feedback never slows down a scan.
namespace feedback {

// What the lights go back to when nothing has just happened.
enum class Base {
  Connecting,  // dim purple: no Wi-Fi. Scans still work and are saved.
  Setup,       // blinking blue: waiting to be set up from a phone
  Ready,       // dim white, then off after IDLE_LIGHTS_MS until something happens
  ItemSeen,    // blue, or bright white in the camera builds, to light up the barcode
  Broken,      // blinking red: a part is missing, or the scanner was removed from its account
};

enum class Event {
  CodeRead,    // green flash, one short beep
  PhotoTaken,  // blue flash. In the camera builds, a longer one with a double click
  Added,       // solid green for 2 seconds, four quick rising notes
  Repeat,      // white flash
  NeedsYou,    // amber, a doorbell: high, then lower
  Saved,       // purple: Wi-Fi or an outside service is down, it will be sent later. One soft beep
  TurnAround,  // the doorbell and a third, higher note: turn the front of the package to the camera. setTurn() does the lights
  Failed,      // red, three falling low notes
};

void begin();
void setSound(bool on);
void setBase(Base base);
void show(Event event);
#ifdef CAMERA_READER
// While an item is seen: how many lights have turned blue, counting up to the photo.
void setCountdown(int lights);
// Blinks the lights, and ticks if asked, to say that a picture was just taken to search.
void pictureTaken(bool tick);
#endif
// The countdown to the photo of an unknown item: this many amber lights are left. 0 turns them all
// white, to light up the package for the photo. -1 ends it. Shown on top of everything else.
void setTurn(int lightsLeft);
void update();
// True while the lights are off because nothing has happened for a while.
bool asleep();

}  // namespace feedback
