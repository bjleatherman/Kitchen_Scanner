#include "shake_check.h"

#include <algorithm>
#include <cstdlib>

namespace {
// GUESSES until tried by hand.
constexpr int SWING_MM = 30;             // smaller movements are not a shake
constexpr uint64_t SWING_WITHIN_MS = 700;  // slower ones aren't either
constexpr int FAR_MM = 300;              // anything beyond counts as this far
constexpr uint64_t LOST_AFTER_MS = 100;  // a bad reading or two is not a movement
}  // namespace

bool ShakeCheck::update(uint64_t now, int mm) {
  if (mm >= 0) {
    lastSeen_ = now;
  } else if (now - lastSeen_ < LOST_AFTER_MS) {
    return false;
  }
  if (mm < 0 || mm > FAR_MM) mm = FAR_MM;

  if (swings_ > 0 && now - startedAt_ > SWING_WITHIN_MS) swings_ = 0;
  if (swings_ == 0) {  // wait for a first movement, from wherever it is now
    if (startedAt_ == 0 || now - startedAt_ > SWING_WITHIN_MS) {
      turnedAt_ = farthest_ = mm;
      startedAt_ = now;
    }
    if (std::abs(mm - turnedAt_) < SWING_MM) return false;
    goingAway_ = mm > turnedAt_;
    farthest_ = mm;
    startedAt_ = now;
    swings_ = 1;
    return false;
  }

  farthest_ = goingAway_ ? std::max(farthest_, mm) : std::min(farthest_, mm);
  if (std::abs(mm - farthest_) < SWING_MM) return false;
  // It has turned back.
  sizes_[swings_ - 1] = std::abs(farthest_ - turnedAt_);
  turnedAt_ = farthest_;
  farthest_ = mm;
  goingAway_ = !goingAway_;
  startedAt_ = now;
  if (++swings_ < NEEDED) return false;
  swings_ = 0;
  // A lid left to swing by itself moves less each time. A hand keeps going.
  return std::max(sizes_[3], sizes_[4]) * 10 >= std::max(sizes_[0], sizes_[1]) * 7;
}
