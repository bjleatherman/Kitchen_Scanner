#pragma once
#include "screen_text.h"

// An optional SSD1306 screen, 128 x 64, on the distance sensor's two wires. It can be plugged in and
// pulled out while the scanner runs. UNTESTED on a real screen.
namespace screen {

void begin();
// Call from every loop. Sends at most a small piece, about 1 ms, so it never holds up a scan.
void update();
// True a few times a second while a screen is connected: call show() now.
bool wantsText();
void show(const ScreenText::Lines &lines);
// Something happened, so light it up again. It goes dark after a while, because these screens wear out.
void wake();

}  // namespace screen
