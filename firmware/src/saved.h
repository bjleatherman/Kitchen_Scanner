#pragma once
#include <string>

// What the scanner remembers without power: the home Wi-Fi, and its own token for the site.
// Stored unencrypted, so someone who takes the scanner apart could read them.
namespace saved {

struct Config {
  std::string ssid;
  std::string password;
  std::string pairingCode;  // from the site, waiting to be traded for a token
  std::string token;
};

Config load();
void saveNetwork(const std::string &ssid, const std::string &password);
// Saving a code drops the old token, because the scanner is about to join another account.
void savePairingCode(const std::string &code);
void saveToken(const std::string &token);
void dropPairingCode();

// Setup mode always starts from a clean restart. `problem` is shown on the setup page.
void restartIntoSetup(const char *problem);
// True once after restartIntoSetup.
bool takeSetupRequest(std::string &problem);

}  // namespace saved
