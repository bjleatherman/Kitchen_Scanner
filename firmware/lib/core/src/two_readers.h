#pragma once
#include <cstdint>
#include <string>

// The scanner module and the camera read the same item. The module is faster and surer, so once it
// has read an item, the camera's reads of that item are left out. The camera still counts for items
// the module can't read.
class TwoReaders {
 public:
  void moduleRead(uint64_t now, const std::string &gtin) {
    last_ = gtin;
    lastAt_ = now;
    readThisOne_ = true;
  }
  // False while the module keeps reading the item it has just read.
  bool isNew(const std::string &gtin) const { return !readThisOne_ || gtin != last_; }
  // Whether the module has read the item that's there now.
  bool moduleHasRead() const { return readThisOne_; }
  void nothingClose() { readThisOne_ = false; }

  // A picture takes a while to search, so its read can arrive when the next item is already there.
  bool cameraCounts(uint64_t now, const std::string &gtin) const {
    return !readThisOne_ && !(gtin == last_ && now - lastAt_ < LATE_MS);
  }

 private:
  static constexpr uint64_t LATE_MS = 5000;
  std::string last_;
  uint64_t lastAt_ = 0;
  bool readThisOne_ = false;
};
