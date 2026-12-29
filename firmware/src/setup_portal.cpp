#include "setup_portal.h"

#include <Arduino.h>
#include <DNSServer.h>
#include <WebServer.h>
#include <WiFi.h>

#include "feedback.h"
#include "saved.h"

namespace setup_portal {
namespace {

constexpr uint32_t GIVE_UP_AFTER_MS = 10 * 60 * 1000;

WebServer server(80);
DNSServer dns;
String networks;  // <option> list
String problemText;
bool paired = false;
bool done = false;

// Network names come from whoever is nearby, so they cannot be trusted as HTML.
String escape(const String &text) {
  String out;
  for (const char c : text) {
    switch (c) {
      case '&': out += "&amp;"; break;
      case '<': out += "&lt;"; break;
      case '>': out += "&gt;"; break;
      case '"': out += "&quot;"; break;
      default: out += c;
    }
  }
  return out;
}

void findNetworks() {
  const int found = WiFi.scanNetworks();
  for (int i = 0; i < found; i++) {
    const String name = escape(WiFi.SSID(i));
    if (name.isEmpty() || networks.indexOf("\"" + name + "\"") >= 0) continue;
    networks += "<option value=\"" + name + "\">";
  }
  WiFi.scanDelete();
}

String page(const String &body) {
  return "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'>"
         "<title>Kitchen Scanner</title><style>body{font:18px system-ui;max-width:24em;margin:1em auto;"
         "padding:0 1em}label{display:block;margin:1em 0}input,button{font:inherit;width:100%;"
         "box-sizing:border-box;padding:.6em;margin-top:.3em}</style><h1>Kitchen Scanner</h1>" +
         body;
}

void showForm() {
  String body;
  if (!problemText.isEmpty()) body += "<p><strong>" + escape(problemText) + "</strong></p>";
  body += "<form method=post action=/save>"
          "<label>Your Wi-Fi network<input name=ssid list=networks maxlength=32 required></label>"
          "<datalist id=networks>" + networks + "</datalist>"
          "<label>Its password<input name=password type=password maxlength=63></label>";
  body += paired ? "<label>Pairing code (leave empty to stay on the same account)<input name=code maxlength=12></label>"
                 : "<label>Pairing code from the website<input name=code maxlength=12 required></label>";
  body += "<button>Save</button></form><p>The scanner uses 2.4 GHz Wi-Fi only.</p>";
  server.send(200, "text/html", page(body));
}

void save() {
  const String ssid = server.arg("ssid");
  String code = server.arg("code");
  code.trim();
  if (ssid.isEmpty() || ssid.length() > 32 || code.length() > 12 || (code.isEmpty() && !paired)) {
    problemText = "Please fill in the network and the pairing code.";
    showForm();
    return;
  }
  saved::saveNetwork(ssid.c_str(), server.arg("password").c_str());
  if (!code.isEmpty()) saved::savePairingCode(code.c_str());
  server.send(200, "text/html",
              page("<p>Saved. The scanner is restarting.</p><p>White lights mean it's ready. If they stay "
                   "purple, the Wi-Fi name or password is wrong: hold the BOOT button for 3 seconds to try "
                   "again. Blinking blue means the code didn't work.</p>"));
  done = true;
}

}  // namespace

void run(const std::string &problem) {
  problemText = problem.c_str();
  const saved::Config config = saved::load();
  paired = !config.token.empty();
  feedback::setBase(feedback::Base::Setup);
  feedback::update();

  WiFi.mode(WIFI_AP_STA);  // station mode is needed to look for networks
  findNetworks();
  WiFi.softAP("Kitchen Scanner");
  dns.start(53, "*", WiFi.softAPIP());  // sends every address here, so phones open the page by themselves
  server.on("/", HTTP_GET, showForm);
  server.on("/save", HTTP_POST, save);
  server.onNotFound([] {
    server.sendHeader("Location", "http://" + WiFi.softAPIP().toString() + "/");
    server.send(302);
  });
  server.begin();

  while (!done && !(paired && millis() > GIVE_UP_AFTER_MS)) {
    dns.processNextRequest();
    server.handleClient();
    feedback::update();
    delay(2);
  }
  delay(1000);  // let the last page reach the phone
  ESP.restart();
  while (true) delay(1000);
}

}  // namespace setup_portal
