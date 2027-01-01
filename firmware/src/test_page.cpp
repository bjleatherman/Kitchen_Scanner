#ifdef CAMERA_READER
#include "test_page.h"

#include <WebServer.h>
#include <WiFi.h>

#include <vector>

namespace test_page {
namespace {
constexpr uint32_t CLOSE_AFTER_MS = 10 * 60 * 1000;
constexpr size_t LEAVE_FREE = 400 * 1024;  // for scans and photos waiting to be sent
constexpr int PORT = 81;                   // camera-bench has another page on 80

struct Shot {
  String name;
  uint32_t sharpness;
  camera::Photo photo;
};
WebServer server(PORT);
SemaphoreHandle_t lock = xSemaphoreCreateRecursiveMutex();
std::vector<Shot> shots;
String verdict;
bool running = false;
uint32_t lastUsed = 0;
int round_ = 0;  // so that the browser doesn't show the last test's pictures

struct Locked {
  Locked() { xSemaphoreTakeRecursive(lock, portMAX_DELAY); }
  ~Locked() { xSemaphoreGiveRecursive(lock); }
};

void forget() {
  for (Shot &shot : shots) free(shot.photo.jpeg);
  shots.clear();
}

void sendPage() {
  Locked locked;
  lastUsed = millis();
  String page = "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><title>Focus test</title>"
                "<style>body{font:17px system-ui;margin:1em;background:#111;color:#eee}img{width:100%;max-width:800px;display:block}"
                "button{font:inherit;padding:.6em 1em}figure{margin:1.5em 0}</style><h1>Focus test</h1>";
  if (verdict.isEmpty()) {
    page += "<meta http-equiv=refresh content=3><p>Testing. Keep the item still, straight in front of the camera.";
  } else {
    page += "<p>" + verdict + "<form method=post action=/test><button>Test again</button></form>";
  }
  for (size_t i = 0; i < shots.size(); i++) {
    page += "<figure><figcaption>" + shots[i].name + ", sharpness " + shots[i].sharpness + "</figcaption>";
    page += shots[i].photo.jpeg ? "<img src='/picture?i=" + String(i) + "&t=" + round_ + "'>" : String("No room in memory for this one.");
    page += "</figure>";
  }
  server.send(200, "text/html", page);
}

void sendPicture() {
  Locked locked;
  const size_t i = server.arg("i").toInt();
  if (i >= shots.size() || !shots[i].photo.jpeg) return server.send(404);
  server.setContentLength(shots[i].photo.size);
  server.send(200, "image/jpeg", "");
  server.client().write(shots[i].photo.jpeg, shots[i].photo.size);
}

void run(void *) {
  while (true) {
    server.handleClient();
    {
      Locked locked;
      if (millis() - lastUsed > CLOSE_AFTER_MS) {
        forget();
        server.stop();
        running = false;
        break;
      }
    }
    delay(5);
  }
  vTaskDelete(nullptr);
}
}  // namespace

void start() {
  Locked locked;
  forget();
  verdict = "";
  round_++;
  lastUsed = millis();
  const bool home = WiFi.status() == WL_CONNECTED;
  if (!home && !(WiFi.getMode() & WIFI_AP)) {
    Serial.println("FOCUS TEST: no Wi-Fi, so there's no page with the pictures.");
    return;
  }
  Serial.printf("FOCUS TEST: see the pictures at http://%s:%d\n", (home ? WiFi.localIP() : WiFi.softAPIP()).toString().c_str(), PORT);
  if (running) return;
  static bool routed = false;
  if (!routed) {
    server.on("/", HTTP_GET, sendPage);
    server.on("/picture", HTTP_GET, sendPicture);
    server.on("/test", HTTP_POST, [] {
      {
        Locked locked;
        lastUsed = millis();
        verdict = "";
      }
      camera::answerMonitor('f');
      server.sendHeader("Location", "/");
      server.send(303);
    });
    routed = true;
  }
  server.begin();
  running = xTaskCreatePinnedToCore(run, "test page", 8 * 1024, nullptr, 1, nullptr, 0) == pdPASS;
}

void add(const String &name, uint32_t sharpness, camera::Photo photo) {
  Locked locked;
  if (!running || ESP.getFreePsram() < LEAVE_FREE) {
    free(photo.jpeg);
    photo = {};
  }
  shots.push_back({name, sharpness, photo});
}

void finish(const char *text) {
  Locked locked;
  verdict = text;
  lastUsed = millis();
}

}  // namespace test_page
#endif
