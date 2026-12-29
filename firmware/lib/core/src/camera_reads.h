#pragma once
#include <cstdint>
#include <string>

#include "scan_gate.h"

// For the build that reads barcodes with the camera and has no distance sensor. A barcode in
// view stands in for an item being held up, so ScanGate's rules about repeats still apply.
class CameraReads {
 public:
  // Returns true once the read can be trusted. A `sure` read counts at once; any other needs a
  // second picture that agrees.
  bool trust(uint64_t now, const std::string &gtin, bool sure) {
    const bool agrees = gtin == last_ && now - lastAt_ <= AGREE_WITHIN_MS;
    last_ = gtin;
    lastAt_ = now;
    if (!sure && !agrees) return false;
    seen_ = true;
    seenAt_ = now;
    return true;
  }

  // What the distance sensor would say. Pass it to ScanGate::onDistance.
  int distance(uint64_t now) const { return seen_ && now - seenAt_ <= GONE_AFTER_MS ? 0 : ScanGate::NOTHING; }

 private:
  // Generous, because a picture can take most of a second to search and a hand is never still.
  static constexpr uint64_t AGREE_WITHIN_MS = 3000;
  static constexpr uint64_t GONE_AFTER_MS = 2500;

  std::string last_;
  uint64_t lastAt_ = 0;
  bool seen_ = false;
  uint64_t seenAt_ = 0;
};
