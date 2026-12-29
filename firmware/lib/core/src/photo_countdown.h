#pragma once
#include <cstdint>

// The wait before photographing an unknown item. The barcode is rarely on the front, so the person
// gets a few seconds to turn the package around first. The lights count down meanwhile.
//
//  1. With a distance sensor, the photo comes early once the package has moved and is then held
//     still. Without one, the full time always passes.
//  2. If the item goes away and stays away, there is no photo.
//  3. If it is briefly out of view when time runs out, the photo waits for it to come back.
//
// Times are milliseconds from any clock that only goes up.
class PhotoCountdown {
 public:
  enum class Step {
    Idle,
    Turning,   // counting down
    Lighting,  // hold still: the lights turn white just before the photo
    TakePhoto,  // returned once
    GaveUp,     // returned once: the item is gone
  };

  void configure(uint32_t turnMs) { turnMs_ = turnMs; }
  void start(uint64_t now, bool hasDistance);
  void cancel() { step_ = Step::Idle; }

  // Call with every distance reading. ScanGate::NOTHING when the sensor sees no target.
  void onDistance(uint64_t now, int mm);

  // Call often.
  Step update(uint64_t now);

  bool running() const { return step_ != Step::Idle; }

  // How many of the lights are still lit: from `lights` down to 1, then 0 while Lighting.
  // -1 when not running.
  int lightsLeft(uint64_t now, int lights) const;

 private:
  uint32_t turnMs_ = 5000;
  Step step_ = Step::Idle;
  bool hasDistance_ = false;
  uint64_t start_ = 0, end_ = 0, lightingSince_ = 0;
  bool inView_ = true;
  uint64_t lastInView_ = 0;
  bool moved_ = false;
  int firstMm_ = -1;                // where the item was held at the start
  int steadyMm_ = -1;               // where it has been held since steadySince_
  uint64_t steadySince_ = 0;
};
