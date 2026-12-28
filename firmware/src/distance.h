#pragma once

// VL53L4CD distance sensor: tells whether an item is being held up. UNTESTED.
namespace distance {

bool begin();
// Returns true when there is a new reading. `mm` is ScanGate::NOTHING when nothing is in range.
bool read(int &mm);

}  // namespace distance
