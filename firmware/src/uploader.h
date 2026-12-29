#pragma once
#include <string>

#include "camera.h"
#include "feedback.h"
#include "scan_gate.h"

// Sends scans to the site from its own task, so a slow network never delays the next scan.
namespace uploader {

void begin();

// Takes ownership of the photo. `code` is empty when no barcode could be read.
// `replaces` is the ID of an earlier photo-only scan of the same item, or empty.
// Returns the new scan's ID, or an empty string if the queue is full.
std::string submit(const std::string &code, camera::Photo photo, const std::string &replaces);

// What happened to a scan, for the lights. Returns false when there is nothing new.
bool nextResult(feedback::Event &event);

struct Settings {
  ScanGate::Config gate;
  bool sound = true;
};
// True when the site no longer accepts this scanner, for example because it was removed.
bool refused();

// Returns true when the site has sent settings since the last call.
bool newSettings(Settings &settings);

}  // namespace uploader
