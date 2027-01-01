#include "uploader.h"

#include <Arduino.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <esp_random.h>
#include <esp_timer.h>

#include <atomic>
#include <climits>

#include "config.h"
#include "firmware_version.h"
#include "saved.h"
#include "wifi_help.h"

namespace uploader {
namespace {

struct Job {
  std::string id;
  std::string code;
  std::string replaces;
  camera::Photo photo;
  int64_t scannedAt;  // microseconds since start
  bool photoOnly = false;  // the site already has the scan
  camera::Photo barcodeSide = {};
};

QueueHandle_t jobs, results, settingsBox;
WiFiClient plainClient;
WiFiClientSecure secureClient;
HTTPClient http;
saved::Config config;  // only the uploader task changes this after begin()
std::atomic<bool> tokenRefused{false};

std::string newId() {
  uint32_t r[4];
  esp_fill_random(r, sizeof r);
  char id[33];
  snprintf(id, sizeof id, "%08lx%08lx%08lx%08lx", (unsigned long)r[0], (unsigned long)r[1],
           (unsigned long)r[2], (unsigned long)r[3]);
  return id;
}

// Later than this, for example after Wi-Fi was down, the person is no longer there to ask.
constexpr int64_t ASK_WITHIN_US = 10 * 1000000;

void report(const Job &job, feedback::Event event, bool wantsPhoto = false) {
  Result result = {event, {}, wantsPhoto};
  strlcpy(result.scanId, job.id.c_str(), sizeof result.scanId);
  xQueueSend(results, &result, 0);
}

// Returns the HTTP status, or a negative number if the site could not be reached.
int request(const char *method, const String &path, const char *type, uint8_t *body, size_t size,
            JsonDocument *reply) {
  if (WiFi.status() != WL_CONNECTED) return -1;
  const String url = String(SITE_URL) + path;
  NetworkClient &client = url.startsWith("https://") ? static_cast<NetworkClient &>(secureClient) : plainClient;
  if (!http.begin(client, url)) return -1;
  http.setConnectTimeout(8000);
  http.setTimeout(25000);  // the site may be waiting on Kroger
  if (!config.token.empty()) http.addHeader("Authorization", String("Bearer ") + config.token.c_str());
  http.addHeader("Content-Type", type);
  const int status = http.sendRequest(method, body, size);
  if (status > 0 && !config.token.empty()) tokenRefused = status == 401;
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

ScanGate::PhotoStart photoStartFor(const char *name) {
  if (!strcmp(name, "shake")) return ScanGate::PhotoStart::Shake;
  if (!strcmp(name, "hold")) return ScanGate::PhotoStart::Hold;
  if (!strcmp(name, "button")) return ScanGate::PhotoStart::ButtonOnly;
  return ScanGate::PhotoStart::Automatic;
}

void checkIn() {
  JsonDocument body, reply;
  body["firmware"] = firmware_version::FOR_SITE;
  body["rssi"] = WiFi.RSSI();
  body["queue_length"] = uxQueueMessagesWaiting(jobs);
  const int status = postJson("/api/device/check-in", body, reply);
  if (status != 200) {
    log_w("Check-in failed: %d", status);
    return;
  }
  Settings s;
  s.gate.cooldownMs = (reply["cooldown_s"] | 10) * 1000;
  s.gate.presentMm = reply["present_mm"] | 120;
  s.gate.photoAfterMs = reply["photo_after_ms"] | 2000;
  s.gate.photoStart = photoStartFor(reply["photo_start"] | "auto");
  s.sound = reply["sound"] | true;
  s.turnMs = reply["turn_ms"] | 5000;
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
int untilAnswered(Send send, const Job *tellAbout, int maxTries = INT_MAX) {
  uint32_t wait = 2000;
  while (true) {
    const int status = send();
    if (!shouldRetry(status) || --maxTries <= 0) return status;
    log_w("Site answered %d, trying again in %lu ms", status, (unsigned long)wait);
    if (tellAbout) report(*tellAbout, feedback::Event::Saved);
    tellAbout = nullptr;
    delay(wait);
    wait = min<uint32_t>(wait * 2, 60000);
  }
}

void sendJobPhoto(const Job &job, const camera::Photo &photo, const char *kind = "/photo") {
  const String path = String("/api/device/scans/") + job.id.c_str() + kind;
  // Give up on a photo after a while, so it cannot hold up the scans behind it.
  const int status = untilAnswered(
      [&] { return request("PUT", path, "image/jpeg", photo.jpeg, photo.size, nullptr); }, nullptr, 5);
  if (status != 204) log_w("Site did not take the photo: %d", status);
}

void send(const Job &job) {
  if (job.photoOnly) return sendJobPhoto(job, job.photo);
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
      &job);
  if (status != 200) {
    log_e("Site refused the scan: %d", status);
    report(job, feedback::Event::Failed);
    return;
  }
  const bool wanted = reply["want_photo"] | false;
  const bool justNow = esp_timer_get_time() - job.scannedAt < ASK_WITHIN_US;
  report(job, eventFor(reply["result"] | "failed"), wanted && !job.photo.jpeg && justNow);
  if (!wanted) return;
  // The site starts reading both when the photo of the front arrives, so that one goes last.
  if (job.barcodeSide.jpeg) sendJobPhoto(job, job.barcodeSide, "/barcode-photo");
  if (job.photo.jpeg) sendJobPhoto(job, job.photo);
}

// Counts how often in a row the router turned the password down, until the first time it works.
std::atomic<int> refusals{0};
std::atomic<bool> everJoined{false};
constexpr int REFUSALS_ARE_FINAL = 5;

void watchWifi(arduino_event_id_t event, arduino_event_info_t info) {
  if (event == ARDUINO_EVENT_WIFI_STA_GOT_IP) everJoined = true;
  if (event != ARDUINO_EVENT_WIFI_STA_DISCONNECTED) return;
  const auto trouble = wifi_help::fromReason(info.wifi_sta_disconnected.reason);
  if (trouble != wifi_help::Trouble::None) refusals = trouble == wifi_help::Trouble::Password ? refusals + 1 : 0;
}

void run(void *) {
  uint32_t lastCheckIn = 0;
  bool checkedIn = false;
  while (true) {
    Job *job = nullptr;
    if (xQueueReceive(jobs, &job, pdMS_TO_TICKS(1000)) == pdTRUE) {
      send(*job);
      free(job->photo.jpeg);
      free(job->barcodeSide.jpeg);
      delete job;
    }
    // The password was right when it was set up, so the router's has changed. Waiting won't help.
    // Only with nothing left to send, because restarting forgets it.
    if (!everJoined && refusals >= REFUSALS_ARE_FINAL && !uxQueueMessagesWaiting(jobs)) {
      saved::restartIntoSetup((config.ssid + " no longer accepts the saved password. Enter the new one.").c_str());
    }
    if (WiFi.status() == WL_CONNECTED && (!checkedIn || millis() - lastCheckIn >= CHECK_IN_EVERY_MS)) {
      checkIn();
      checkedIn = true;
      lastCheckIn = millis();
    }
  }
}

}  // namespace

int pair(const std::string &code, std::string &token) {
  secureClient.useBuiltinCACertBundle();
  JsonDocument body, reply;
  body["code"] = code;
  const int status = postJson("/api/device/pair", body, reply);
  token = reply["token"] | "";
  return status;
}

void begin() {
  jobs = xQueueCreate(MAX_QUEUED_SCANS, sizeof(Job *));
  results = xQueueCreate(8, sizeof(Result));
  settingsBox = xQueueCreate(1, sizeof(Settings));
  secureClient.useBuiltinCACertBundle();
  http.setReuse(true);  // skips the slow secure handshake when scans come close together
  config = saved::load();
  WiFi.onEvent(watchWifi);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(config.ssid.c_str(), config.password.c_str());
  xTaskCreatePinnedToCore(run, "uploader", 12 * 1024, nullptr, 1, nullptr, 0);
}

std::string submit(const std::string &code, camera::Photo photo, const std::string &replaces, camera::Photo barcodeSide) {
  Job *job = new Job{newId(), code, replaces, photo, esp_timer_get_time(), false, barcodeSide};
  const std::string id = job->id;
  if (xQueueSend(jobs, &job, 0) == pdTRUE) return id;
  free(photo.jpeg);
  free(barcodeSide.jpeg);
  delete job;
  return "";
}

void sendPhoto(const std::string &scanId, camera::Photo photo) {
  if (!photo.jpeg) return;
  Job *job = new Job{scanId, "", "", photo, esp_timer_get_time(), true};
  if (xQueueSend(jobs, &job, 0) == pdTRUE) return;
  free(photo.jpeg);
  delete job;
}

bool nextResult(Result &result) { return xQueueReceive(results, &result, 0) == pdTRUE; }
int waiting() { return uxQueueMessagesWaiting(jobs); }
bool refused() { return tokenRefused; }
bool newSettings(Settings &s) { return xQueueReceive(settingsBox, &s, 0) == pdTRUE; }

}  // namespace uploader
