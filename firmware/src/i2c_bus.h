#pragma once

// The two wires that the distance sensor and the debug screen share. Only use them from the loop.
namespace i2c_bus {

void begin();  // more than once is fine
// Frees the wires when something got stuck halfway, for example because a part was plugged in.
void recover();

}  // namespace i2c_bus
