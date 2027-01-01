#pragma once
#include <string>

#include "camera.h"
#include "feedback.h"
#include "scan_gate.h"

// Sends scans to the site from its own task, so a slow network never delays the next scan.
namespace uploader {

// Trades a code from the site for this scanner's own token. For setup, before begin(). Waits for the
// answer. Returns the HTTP status, or a negative number if the site could not be reached.
int pair(const std::string &code, std::string &token);

void begin();

// Takes ownership of the photos. `code` is empty when no barcode could be read, and then
// `barcodeSide` may be the picture it could not be read from.
// `replaces` is the ID of an earlier photo-only scan of the same item, or empty.
// Returns the new scan's ID, or an empty string if the queue is full.
std::string submit(const std::string &code, camera::Photo photo, const std::string &replaces,
                   camera::Photo barcodeSide = {});

// Sends a photo for a scan that was already submitted. Takes ownership of the photo.
void sendPhoto(const std::string &scanId, camera::Photo photo);

struct Result {
  feedback::Event event;
  char scanId[33];
  bool wantsPhoto;  // nobody knows this item, and it was scanned just now, so ask to see its front
};
// What happened to a scan. Returns false when there is nothing new.
bool nextResult(Result &result);

struct Settings {
  ScanGate::Config gate;
  bool sound = true;
  uint32_t turnMs = 5000;  // see photo_countdown.h
};
// How many scans and photos haven't been sent yet, apart from the one being sent now.
int waiting();

// True when the site no longer accepts this scanner, for example because it was removed.
bool refused();

// Returns true when the site has sent settings since the last call.
bool newSettings(Settings &settings);

}  // namespace uploader
