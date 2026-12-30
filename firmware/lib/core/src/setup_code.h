#pragma once
#include <string>

// The QR code that the site's "Add a scanner" page shows, so nobody has to join the scanner's own
// Wi-Fi or type a pairing code. site/public/pair.js writes it:
//   KS1:<pairing code>:<network>:<password>
// The last two are percent-encoded, as encodeURIComponent does.
struct SetupCode {
  std::string code, ssid, password;
};

// Returns false if `raw` is anything else.
bool parseSetupCode(const std::string &raw, SetupCode &out);
