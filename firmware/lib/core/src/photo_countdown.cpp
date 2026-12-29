#include "photo_countdown.h"

#include <cstdlib>

namespace {
// Farther than a barcode is held, because the whole front has to fit in the picture.
constexpr int IN_VIEW_MM = 450;
constexpr uint64_t GONE_AFTER_MS = 2500;  // turning a package can hide it for a moment
constexpr int MOVED_MM = 25;
constexpr int STEADY_MM = 12;  // a hand is never quite still
constexpr uint64_t STEADY_FOR_MS = 1000;
constexpr uint64_t AT_LEAST_MS = 1500;
constexpr uint64_t SETTLE_MS = 1000;  // after coming back into view late
constexpr uint64_t LIGHTING_MS = 500;  // for the camera to get used to the light
}  // namespace

void PhotoCountdown::start(uint64_t now, bool hasDistance) {
  step_ = Step::Turning;
  hasDistance_ = hasDistance;
  start_ = now;
  end_ = now + turnMs_;
  inView_ = true;
  lastInView_ = now;
  moved_ = false;
  firstMm_ = steadyMm_ = -1;
  steadySince_ = now;
}

void PhotoCountdown::onDistance(uint64_t now, int mm) {
  if (step_ != Step::Turning) return;
  if (mm < 0 || mm > IN_VIEW_MM) {
    inView_ = false;
    steadyMm_ = -1;
    if (now - lastInView_ >= 150) moved_ = true;  // more than a bad reading or two
    return;
  }
  if (!inView_ && now >= end_) end_ = now + SETTLE_MS;
  inView_ = true;
  lastInView_ = now;
  if (firstMm_ < 0) firstMm_ = mm;
  if (std::abs(mm - firstMm_) >= MOVED_MM) moved_ = true;
  if (steadyMm_ < 0 || std::abs(mm - steadyMm_) > STEADY_MM) {
    steadyMm_ = mm;
    steadySince_ = now;
  }
}

PhotoCountdown::Step PhotoCountdown::update(uint64_t now) {
  if (step_ == Step::Turning) {
    if (hasDistance_ && now - lastInView_ >= GONE_AFTER_MS) {
      step_ = Step::Idle;
      return Step::GaveUp;
    }
    const bool timeUp = now >= end_ && (inView_ || !hasDistance_);
    const bool heldStill = moved_ && steadyMm_ >= 0 && now - steadySince_ >= STEADY_FOR_MS && now - start_ >= AT_LEAST_MS;
    if (timeUp || heldStill) {
      step_ = Step::Lighting;
      lightingSince_ = now;
    }
  } else if (step_ == Step::Lighting && now - lightingSince_ >= LIGHTING_MS) {
    step_ = Step::Idle;
    return Step::TakePhoto;
  }
  return step_;
}

int PhotoCountdown::lightsLeft(uint64_t now, int lights) const {
  if (step_ == Step::Idle) return -1;
  if (step_ == Step::Lighting) return 0;
  if (now >= end_) return 1;
  const int left = int((end_ - now) * lights / turnMs_) + 1;
  return left > lights ? lights : left;
}
