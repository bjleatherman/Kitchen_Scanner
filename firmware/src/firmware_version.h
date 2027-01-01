#pragma once

// Which code this board runs. version.py works it out at build time.
namespace firmware_version {

// "<id> <build> <date of the commit, in seconds>", for the site. The id ends in "+" if the code had
// changes that weren't committed.
extern const char *const FOR_SITE;

// Prints it for a person.
void print();
// Prints it when someone presses v in the monitor. Call from every loop.
// Returns any other key that was pressed, or 0.
char answerMonitor();

}  // namespace firmware_version
