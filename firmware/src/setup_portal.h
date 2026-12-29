#pragma once
#include <string>

// Setup mode: the scanner makes its own Wi-Fi network, and a page on it asks for the home
// Wi-Fi and the pairing code from the site. UNTESTED on a real board.
namespace setup_portal {

// Runs until setup is finished, then restarts the board. Never returns.
// If the scanner already works, it also gives up and restarts after 10 minutes.
[[noreturn]] void run(const std::string &problem);

}  // namespace setup_portal
