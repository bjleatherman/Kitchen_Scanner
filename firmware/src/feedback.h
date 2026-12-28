#pragma once
#include <cstdint>

// Lights and buzzer. Nothing here waits, so feedback never slows down a scan.
namespace feedback {

// What the lights go back to when nothing has just happened.
enum class Base {
  Connecting,  // dim purple: no Wi-Fi. Scans still work and are saved.
  Ready,       // dim white
  ItemSeen,    // blue
  Broken,      // blinking red: a part is missing, see the serial log
};

enum class Event {
  CodeRead,    // green flash, one short beep
  PhotoTaken,  // blue flash
  Added,       // solid green for 2 seconds
  Repeat,      // white flash
  NeedsYou,    // amber, two low beeps
  Saved,       // purple: Wi-Fi or an outside service is down, it will be sent later
  Failed,      // red, one long low beep
};

void begin();
void setSound(bool on);
void setBase(Base base);
void show(Event event);
void update();

}  // namespace feedback
