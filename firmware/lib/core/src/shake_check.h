#pragma once
#include <array>
#include <cstdint>

// Notices an item being shaken toward and away from the distance sensor three times. Moving it out
// of view and back counts too.
class ShakeCheck {
 public:
  void reset() { swings_ = 0; }

  // Call with every distance reading. A negative one means that nothing was seen. Returns true once,
  // at the end of the third shake.
  bool update(uint64_t now, int mm);

 private:
  static constexpr int NEEDED = 6;  // three times there and back
  int swings_ = 0;                  // 0 until the first reading
  bool goingAway_ = false;
  int turnedAt_ = 0, farthest_ = 0;  // where this swing began, and how far it has got
  uint64_t startedAt_ = 0, lastSeen_ = 0;
  std::array<int, NEEDED> sizes_{};
};
