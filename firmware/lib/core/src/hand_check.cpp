#include "hand_check.h"

#include <algorithm>
#include <cmath>

namespace {
constexpr uint64_t AVERAGE_OVER_MS = 250;
constexpr uint64_t LOST_AFTER_MS = 300;  // a bad reading or two is not a new item
}  // namespace

void HandCheck::add(uint64_t now, int mm) {
  if (count_ && now - lastSeen_ > LOST_AFTER_MS) reset();
  if (mm < 0) return;
  lastSeen_ = now;
  if (!count_ || now - averages_[(count_ - 1) % KEPT].start >= AVERAGE_OVER_MS) {
    averages_[count_++ % KEPT] = {now, 0, 0};
  }
  Average &latest = averages_[(count_ - 1) % KEPT];
  latest.sum += mm;
  latest.readings++;
}

int HandCheck::movement(uint64_t now) const {
  // The first one is left out, because it holds the item's arrival.
  if (count_ < KEPT + 1 || now - lastSeen_ > LOST_AFTER_MS) return -1;
  float nearest = 1e9, farthest = 0;
  for (uint64_t i = count_ - KEPT; i < count_ - 1; i++) {
    const Average &a = averages_[i % KEPT];
    const float mm = float(a.sum) / a.readings;
    nearest = std::min(nearest, mm);
    farthest = std::max(farthest, mm);
  }
  return std::lround(farthest - nearest);
}
