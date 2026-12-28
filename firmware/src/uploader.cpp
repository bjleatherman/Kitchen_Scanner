#include "uploader.h"

#include <Arduino.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <esp_random.h>
#include <esp_timer.h>

#include <climits>

#include "config.h"
#if __has_include("secrets.h")
#include "secrets.h"
#else
#warning "No include/secrets.h, so this build cannot connect. Copy secrets.example.h."
#include "secrets.example.h"
#endif

namespace uploader {
namespace {

struct Job {
  std::string id;
  std::string code;
  std::string replaces;
  camera::Photo photo;
  int64_t scannedAt;  // microseconds since start
};

QueueHandle_t jobs, results, settingsBox;
WiFiClient plainClient;
WiFiClientSecure secureClient;
HTTPClient http;

std::string newId() {
  uint32_t r[4];
  esp_fill_random(r, sizeof r);
  char id[33];
  snprintf(id, sizeof id, "%08lx%08lx%08lx%08lx", (unsigned long)r[0], (unsigned long)r[1],
           (unsigned long)r[2], (unsigned long)r[3]);
  return id;
}

void report(feedback::Event event) { xQueueSend(results, &event, 0); }

// Returns the HTTP status, or a negative number if the site could not be reached.
int request(const char *method, const String &path, const char *type, uint8_t *body, size_t size,
            JsonDocument *reply) {
  if (WiFi.status() != WL_CONNECTED) return -1;
  const String url = String(SITE_URL) + path;
  NetworkClient &client = url.startsWith("https://") ? static_cast<NetworkClient &>(secureClient) : plainClient;
  if (!http.begin(client, url)) return -1;
  http.setConnectTimeout(8000);
  http.setTimeout(25000);  // the site may be waiting on Kroger
  http.addHeader("Authorization", String("Bearer ") + DEVICE_TOKEN);
  http.addHeader("Content-Type", type);
  const int status = http.sendRequest(method, body, size);
  if (status == 200 && reply && deserializeJson(*reply, http.getString())) {
    http.end();
    return -1;  // cut off or garbled, so ask again; the scan ID makes that safe
  }
  http.end();
  return status;
}

int postJson(const char *path, const JsonDocument &body, JsonDocument &reply) {
  String text;
  serializeJson(body, text);
  return request("POST", path, "application/json", reinterpret_cast<uint8_t *>(text.begin()),
                 text.length(), &reply);
}

void checkIn() {
  JsonDocument body, reply;
  body["firmware"] = FIRMWARE_VERSION;
  body["rssi"] = WiFi.RSSI();
  body["queue_length"] = uxQueueMessagesWaiting(jobs);
  body["uptime_s"] = esp_timer_get_time() / 1000000;
  const int status = postJson("/api/device/check-in", body, reply);
  if (status != 200) {
    log_w("Check-in failed: %d", status);
    return;
  }
  Settings s;
  s.gate.cooldownMs = (reply["cooldown_s"] | 10) * 1000;
  s.gate.presentMm = reply["present_mm"] | 120;
  s.gate.photoAfterMs = reply["photo_after_ms"] | 2000;
  s.sound = reply["sound"] | true;
  xQueueOverwrite(settingsBox, &s);
}

feedback::Event eventFor(const char *result) {
  if (!strcmp(result, "added")) return feedback::Event::Added;
  if (!strcmp(result, "repeat")) return feedback::Event::Repeat;
  if (!strcmp(result, "needs_you")) return feedback::Event::NeedsYou;
  if (!strcmp(result, "queued")) return feedback::Event::Saved;
  return feedback::Event::Failed;
}

// The site is unreachable, busy or not accepting the token yet. Worth trying again.
bool shouldRetry(int status) {
  return status < 0 || status == 401 || status == 403 || status == 429 || status >= 500;
}

// Repeats a request until the site gives a real answer. Resending is safe because the site
// recognises the scan's ID.
template <typename Send>
int untilAnswered(Send send, bool tellUser, int maxTries = INT_MAX) {
  uint32_t wait = 2000;
  while (true) {
    const int status = send();
    if (!shouldRetry(status) || --maxTries <= 0) return status;
    log_w("Site answered %d, trying again in %lu ms", status, (unsigned long)wait);
    if (tellUser) report(feedback::Event::Saved);
    tellUser = false;
    delay(wait);
    wait = min<uint32_t>(wait * 2, 60000);
  }
}

void send(const Job &job) {
  JsonDocument reply;
  const int status = untilAnswered(
      [&] {
        JsonDocument body;
        body["scan_id"] = job.id;
        if (job.code.empty()) {
          body["code"] = nullptr;
        } else {
          body["code"] = job.code;
        }
        body["age_ms"] = (esp_timer_get_time() - job.scannedAt) / 1000;
        if (!job.replaces.empty()) body["replaces"] = job.replaces;
        return postJson("/api/device/scans", body, reply);
      },
      true);
  if (status != 200) {
    log_e("Site refused the scan: %d", status);
    report(feedback::Event::Failed);
    return;
  }
  report(eventFor(reply["result"] | "failed"));

  if (job.photo.jpeg && (reply["want_photo"] | false)) {
    const String path = String("/api/device/scans/") + job.id.c_str() + "/photo";
    // Give up on a photo after a while, so it cannot hold up the scans behind it.
    untilAnswered(
        [&] { return request("PUT", path, "image/jpeg", job.photo.jpeg, job.photo.size, nullptr); }, false, 5);
  }
}

void run(void *) {
  uint32_t lastCheckIn = 0;
  bool checkedIn = false;
  while (true) {
    Job *job = nullptr;
    if (xQueueReceive(jobs, &job, pdMS_TO_TICKS(1000)) == pdTRUE) {
      send(*job);
      free(job->photo.jpeg);
      delete job;
    }
    if (WiFi.status() == WL_CONNECTED && (!checkedIn || millis() - lastCheckIn >= CHECK_IN_EVERY_MS)) {
      checkIn();
      checkedIn = true;
      lastCheckIn = millis();
    }
  }
}

}  // namespace

void begin() {
  jobs = xQueueCreate(MAX_QUEUED_SCANS, sizeof(Job *));
  results = xQueueCreate(8, sizeof(feedback::Event));
  settingsBox = xQueueCreate(1, sizeof(Settings));
  secureClient.useBuiltinCACertBundle();
  http.setReuse(true);  // skips the slow secure handshake when scans come close together
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  xTaskCreatePinnedToCore(run, "uploader", 12 * 1024, nullptr, 1, nullptr, 0);
}

std::string submit(const std::string &code, camera::Photo photo, const std::string &replaces) {
  Job *job = new Job{newId(), code, replaces, photo, esp_timer_get_time()};
  const std::string id = job->id;
  if (xQueueSend(jobs, &job, 0) == pdTRUE) return id;
  free(photo.jpeg);
  delete job;
  return "";
}

bool nextResult(feedback::Event &event) { return xQueueReceive(results, &event, 0) == pdTRUE; }
bool newSettings(Settings &s) { return xQueueReceive(settingsBox, &s, 0) == pdTRUE; }

}  // namespace uploader
