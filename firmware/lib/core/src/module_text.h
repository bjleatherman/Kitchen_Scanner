#pragma once
#include <cstddef>
#include <cstdint>
#include <string>

// Takes apart what the scanner module sends: text it has read, ending in a line break or a
// pause, and answers to commands. An answer is 02 00 00, a length, that many bytes, and a
// 2-byte checksum. No barcode text starts with 02.
class ModuleText {
 public:
  void add(uint64_t now, uint8_t c) {
    lastAt_ = now;
    if (answerAt_ || (c == 0x02 && text_.empty())) {
      if ((answerAt_ == 1 || answerAt_ == 2) && c != 0) {
        answerAt_ = 0;  // not an answer after all
        return;
      }
      if (answerAt_ == 3) answerEnd_ = 4 + c + 2;
      answerAt_++;
      if (answerAt_ > 3 && answerAt_ == answerEnd_) {
        answerAt_ = 0;
        answered_ = true;
      }
    } else if (c == '\r' || c == '\n') {
      complete_ = !text_.empty();
    } else if (c >= ' ' && c <= '~' && text_.size() < MAX_TEXT) {
      text_ += static_cast<char>(c);
    }
  }

  // True when a whole read is in. Check it after each byte, and also between bytes.
  bool take(uint64_t now, std::string &text) {
    const bool over = now - lastAt_ > END_AFTER_MS;
    if (over) answerAt_ = 0;
    if (!complete_ && (text_.empty() || !over)) return false;
    text.swap(text_);
    text_.clear();
    complete_ = false;
    return true;
  }

  // True once for each answer to a command.
  bool answered() {
    const bool was = answered_;
    answered_ = false;
    return was;
  }

 private:
  static constexpr size_t MAX_TEXT = 512;
  // At 9600 baud a character takes about 1 ms, so a longer silence means the read is over.
  static constexpr uint64_t END_AFTER_MS = 30;

  std::string text_;
  bool complete_ = false, answered_ = false;
  int answerAt_ = 0, answerEnd_ = 0;
  uint64_t lastAt_ = 0;
};
