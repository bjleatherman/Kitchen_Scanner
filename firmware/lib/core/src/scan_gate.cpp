#include "scan_gate.h"

#include <algorithm>

namespace {
// Leaving takes a bit more distance than arriving, so a hand at the edge does not flicker.
constexpr int LEAVE_MARGIN_MM = 40;
constexpr uint64_t CLEAR_FOR_MS = 150;
constexpr uint64_t SENSOR_STALE_MS = 500;
}  // namespace

void ScanGate::onDistance(uint64_t now, int mm) {
  lastReading_ = now;
  hand_.add(now, mm);
  const int limit = config_.presentMm + (present_ ? LEAVE_MARGIN_MM : 0);
  const bool close = mm != NOTHING && mm <= limit;

  if (close) {
    clearing_ = false;
    if (!present_ && ready_) {
      present_ = true;
      ready_ = false;
      handled_ = false;
      presentSince_ = now;
      stillAt_ = 0;
      showing_++;
    }
  } else {
    if (!clearing_) {
      clearing_ = true;
      clearSince_ = now;
    }
    if (now - clearSince_ >= CLEAR_FOR_MS) {
      present_ = false;
      ready_ = true;
    }
  }
  if (present_) refreshShown(now);
  if (present_ && hand_.still(now)) stillAt_ = now;
}

void ScanGate::tick(uint64_t now) {
  if (now - lastReading_ > SENSOR_STALE_MS) {
    present_ = false;
    ready_ = false;
    clearing_ = false;
  }
}

void ScanGate::refreshShown(uint64_t now) {
  for (Recent &r : recent_) {
    if (r.showing == showing_) r.lastSeen = now;
  }
}

ScanGate::Read ScanGate::onCode(uint64_t now, const std::string &gtin) {
  if (!present_ || gtin.empty()) return Read::Dropped;
  handled_ = true;

  for (Recent &r : recent_) {
    if (r.gtin != gtin || now - r.lastSeen >= config_.cooldownMs) continue;
    const bool sameShowing = r.showing == showing_;
    r.showing = showing_;
    r.lastSeen = now;
    return sameShowing ? Read::StillShowing : Read::Repeat;
  }

  auto same = std::find_if(recent_.begin(), recent_.end(), [&](const Recent &r) { return r.gtin == gtin; });
  if (same == recent_.end()) {
    same = std::min_element(recent_.begin(), recent_.end(),
                            [](const Recent &a, const Recent &b) { return a.lastSeen < b.lastSeen; });
  }
  *same = {gtin, now, showing_};
  return Read::Accepted;
}

bool ScanGate::photoDue(uint64_t now) {
  if (!byItself() || !present_ || handled_ || now - presentSince_ < waitMs()) return false;
  // Trash that shifts or a lid that is nudged moves once. A hand keeps moving.
  if (config_.photoStart == PhotoStart::Hold && (!hand_.held(now) || now - stillAt_ < WATCH_FOR_MS)) return false;
  handled_ = true;
  return true;
}

bool ScanGate::leftThere(uint64_t now) const {
  return config_.photoStart == PhotoStart::Hold && present_ && !handled_ && hand_.still(now);
}

int ScanGate::photoProgress(uint64_t now) const {
  if (!byItself() || !present_ || handled_ || leftThere(now)) return -1;
  const uint64_t held = now - presentSince_;
  return held >= waitMs() ? 100 : int(held * 100 / waitMs());
}
