#pragma once
#include <string>
#include <vector>

// Works out what went wrong when the scanner could not join the home Wi-Fi, in words for its owner.
namespace wifi_help {

enum class Trouble { None, Password, NotFound, Security, NoAddress, Weak };

// What a disconnect reason from the Wi-Fi driver (wifi_err_reason_t) says about the cause.
Trouble fromReason(int reason);

// The network the person most likely meant: an exact match in `seen`, else one that differs only in
// capitals or spaces at the ends, else what they typed.
std::string bestName(const std::string &typed, const std::vector<std::string> &seen);

// A password that no network could have, so there is no need to try it. Empty if it could work.
std::string passwordProblem(const std::string &password);

std::string explain(Trouble trouble, const std::string &network, const std::string &password);

}  // namespace wifi_help
