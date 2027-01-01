#pragma once
#include <cstdint>

// Decides when the camera is on. It gets hot, so it sleeps unless it has something to do: a look at
// an item whose barcode hasn't been read, or a photo.
//
// It counts warmth in milliseconds: one for each that the camera is on, and a third off again for
// each that it sleeps. So however it's used, looking for barcodes can't keep it on for more than
// a quarter of the time. The limits are GUESSES at what is safe without a heat sink.
//
// Times are milliseconds from any clock that only goes up.
class CameraPower {
 public:
  struct Scene {
    bool hasDistance = false;
    bool present = false;    // something is held close
    bool leftThere = false;  // but it's a lid, see ScanGate
    bool module = false;     // the scanner module is connected
    bool moduleRead = false; // and has read this item
  };

  // Call often. `photo` is true from the moment a photo is wanted until it's taken.
  bool update(uint64_t now, const Scene &scene, bool photo) {
    const uint64_t passed = last_ ? now - last_ : 0;
    last_ = now;
    if (on_) {
      warmth_ += passed;
    } else {
      warmth_ -= passed / 3.0 < warmth_ ? passed / 3.0 : warmth_;
    }
    lookRest_ = warmth_ >= LOOK_MAX_MS || (lookRest_ && warmth_ > LOOK_AGAIN_MS);
    photoRest_ = warmth_ >= PHOTO_MAX_MS || (photoRest_ && warmth_ > PHOTO_AGAIN_MS);
    on_ = (looking(now, scene) && !lookRest_) || (photo && !photoRest_);
    return on_;
  }

  // The camera read a barcode. It looks a little longer, in case another item follows.
  void cameraRead(uint64_t now) { readAt_ = now; }

  bool resting() const { return lookRest_ || photoRest_; }

  static constexpr uint32_t MODULE_FIRST_MS = 600;  // the module usually reads within this
  static constexpr uint32_t LOOK_MS = 8000;         // for each item held up
  // Without a distance sensor or the scanner module, it looks this long, this often.
  static constexpr uint32_t GLANCE_MS = 4000, GLANCE_EVERY_MS = 16000;
  static constexpr uint32_t LOOK_MAX_MS = 20000, LOOK_AGAIN_MS = 12000;
  static constexpr uint32_t PHOTO_MAX_MS = 30000, PHOTO_AGAIN_MS = 15000;

 private:
  static constexpr uint32_t AFTER_READ_MS = 2500;

  bool looking(uint64_t now, const Scene &s) {
    if (!s.hasDistance) {
      if (s.module) return false;
      if (!started_) started_ = now;
      return (now - started_) % GLANCE_EVERY_MS < GLANCE_MS || (readAt_ && now - readAt_ < AFTER_READ_MS);
    }
    if (!s.present) {
      closeSince_ = 0;
      return false;
    }
    if (!closeSince_) {
      closeSince_ = now;
      readAt_ = 0;
    }
    if (s.leftThere || s.moduleRead) return false;
    if (readAt_ && now - readAt_ >= AFTER_READ_MS) return false;
    const uint64_t since = now - closeSince_, from = s.module ? MODULE_FIRST_MS : 0;
    return since >= from && since < from + LOOK_MS;
  }

  bool on_ = false, lookRest_ = false, photoRest_ = false;
  double warmth_ = 0;
  uint64_t last_ = 0, started_ = 0, closeSince_ = 0, readAt_ = 0;
};
