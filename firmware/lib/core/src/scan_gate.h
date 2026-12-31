#pragma once
#include <array>
#include <cstdint>
#include <string>

#include "hand_check.h"

// Decides which barcode reads count. The scanner has no off switch and may read things
// lying in the can, so a read counts only while someone is holding an item up.
//
//  1. The view must be clear first, then show something close. An object that is always
//     there never counts.
//  2. Reads with no item held up are dropped.
//  3. The same barcode is ignored for a while, and that clock restarts for as long as the
//     item stays in view.
//  4. A different barcode is accepted at once.
//
// Times are milliseconds from any clock that only goes up.
class ScanGate {
 public:
  // What starts a photo when no barcode can be read. The scanner's button always does as well.
  enum class PhotoStart {
    Automatic,   // anything close for photoAfterMs
    Shake,       // three shakes, see shake_check.h. Not decided here
    Hold,        // close for photoAfterMs, and moving like something in a hand, see hand_check.h
    ButtonOnly,
  };

  struct Config {
    uint32_t cooldownMs = 10000;
    int presentMm = 120;
    uint32_t photoAfterMs = 2000;
    PhotoStart photoStart = PhotoStart::Automatic;
  };

  enum class Read {
    Dropped,       // nothing is being held up
    Accepted,      // a new scan
    Repeat,        // shown again within the cooldown: tell the user once
    StillShowing,  // the same item, still in view: say nothing
  };

  void configure(const Config &config) { config_ = config; }

  // Call with every distance reading. Use NOTHING when the sensor sees no target.
  static constexpr int NOTHING = -1;
  void onDistance(uint64_t now, int mm);

  // Call often. Without fresh readings, nothing counts as held up.
  void tick(uint64_t now);

  Read onCode(uint64_t now, const std::string &gtin);

  // True once per item, when Automatic or Hold calls for a photo. Barcodes don't wait for that: they
  // count as soon as something is close.
  bool photoDue(uint64_t now);

  // How far along the wait for that photo is, from 0 to 100, or -1 when none is coming.
  int photoProgress(uint64_t now) const;

  bool itemPresent() const { return present_; }

  // For Hold. Something has stopped in front of the scanner that no hand is holding, such as an open lid. If
  // it is an item after all, moving it a little is enough.
  bool leftThere(uint64_t now) const;

  const HandCheck &hand() const { return hand_; }

 private:
  struct Recent {
    std::string gtin;
    uint64_t lastSeen = 0;
    uint32_t showing = 0;  // which showing it was last read in
  };

  void refreshShown(uint64_t now);

  Config config_;
  HandCheck hand_;
  bool ready_ = false;  // the view has been clear since the last item
  bool present_ = false;
  bool handled_ = false;  // this item has been read or photographed
  uint32_t showing_ = 0;
  // At least this long, so that the movement of something arriving is over before it's judged.
  static constexpr uint64_t WATCH_FOR_MS = 3000;
  uint64_t waitMs() const {
    const bool longer = config_.photoStart == PhotoStart::Hold && config_.photoAfterMs < WATCH_FOR_MS;
    return longer ? WATCH_FOR_MS : config_.photoAfterMs;
  }
  bool byItself() const { return config_.photoStart == PhotoStart::Automatic || config_.photoStart == PhotoStart::Hold; }

  uint64_t presentSince_ = 0;
  uint64_t stillAt_ = 0;  // when it was last as still as a lid
  uint64_t clearSince_ = 0;
  bool clearing_ = false;
  uint64_t lastReading_ = 0;
  std::array<Recent, 16> recent_;
};
