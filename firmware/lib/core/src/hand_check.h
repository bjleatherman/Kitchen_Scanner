#pragma once
#include <array>
#include <cstdint>

// Tells something held in a hand from a lid that has stopped open, or things on their way into the
// can, by how much its distance changes over two seconds. A hand is never quite still, a lid is, and
// a tossed item never stays that long.
//
// The sensor's own readings wander too, so quarter-second averages are compared.
class HandCheck {
 public:
  // GUESSES until measured on the real can. The monitor prints the movement, to set them by.
  static constexpr int STILL_MM = 4;       // moving less than this is a lid
  static constexpr int PASSING_MM = 60;    // moving more than this is not being held up

  void reset() { count_ = 0; }

  // Call with every distance reading. A negative one means that nothing was seen.
  void add(uint64_t now, int mm);

  // How far apart the nearest and farthest averages of the last two seconds are, in millimeters.
  // -1 until something has been in view for that long.
  int movement(uint64_t now) const;

  bool held(uint64_t now) const { return movement(now) >= STILL_MM && movement(now) <= PASSING_MM; }
  bool still(uint64_t now) const { return movement(now) >= 0 && movement(now) < STILL_MM; }

 private:
  struct Average {
    uint64_t start = 0;
    int sum = 0, readings = 0;
  };
  static constexpr int KEPT = 9;  // eight full ones make two seconds, and one is still filling
  std::array<Average, KEPT> averages_;
  uint64_t count_ = 0;  // since something came into view
  uint64_t lastSeen_ = 0;
};
