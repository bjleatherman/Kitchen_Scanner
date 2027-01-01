#pragma once
#include <cstdint>

// Turns a button's raw state into a short press, or a long one. Call update() often. One that's down
// from the start doesn't count until it has been let go, because it's probably wired wrong.
class ButtonPress {
 public:
  explicit ButtonPress(uint32_t longMs) : longMs_(longMs) {}

  enum class Press { None, Short, Long };

  // False while it has been down since the start.
  bool ready() const { return ready_; }
  bool down() const { return down_; }

  // How long the last short press took.
  uint64_t heldFor() const { return heldFor_; }

  // Short comes when the button is let go, and Long as soon as it has been held long enough.
  Press update(uint64_t now, bool down) {
    if (!down) {
      ready_ = true;
      const bool isShort = down_ && !long_ && now - since_ >= BOUNCE_MS;
      heldFor_ = now - since_;
      down_ = long_ = false;
      return isShort ? Press::Short : Press::None;
    }
    if (!ready_) return Press::None;
    if (!down_) {
      down_ = true;
      since_ = now;
    }
    if (long_ || now - since_ < longMs_) return Press::None;
    long_ = true;
    return Press::Long;
  }

 private:
  static constexpr uint64_t BOUNCE_MS = 30;
  uint32_t longMs_;
  bool ready_ = false, down_ = false, long_ = false;
  uint64_t since_ = 0, heldFor_ = 0;
};
