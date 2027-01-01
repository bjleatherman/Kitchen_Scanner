#if defined(CAMERA_READER) && defined(BENCH_SCANNER_ONLY)
#include "preview.h"

#include <Arduino.h>
#include <Preferences.h>
#include <WebServer.h>
#include <WiFi.h>
#include <esp_random.h>

#include "camera.h"
#include "camera_reader.h"

namespace preview {
namespace {

WebServer server(80);
QueueHandle_t latestRead;  // holds one
String password;
uint32_t lastTold = 0;

const char PAGE[] = R"(<!doctype html><meta charset=utf-8>
<meta name=viewport content='width=device-width'><title>Kitchen Camera</title>
<style>body{font:18px system-ui;margin:0;background:#111;color:#eee}img{width:100%;display:block}
p{margin:.6em 1em}b{font-size:1.6em}</style>
<img id=i alt='What the camera sees'><p>Sharpness <b id=s>-</b> (higher is better)<p>The camera sleeps until you hold something close.<p>Last read: <b id=r>-</b>
<script>
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{for(;;){try{
 const p=await fetch('/picture'),b=p.ok&&await p.blob(),old=i.src;if(b){i.src=URL.createObjectURL(b);if(old)URL.revokeObjectURL(old)}
 const t=(await(await fetch('/status')).text()).split(' ');s.textContent=t[0];r.textContent=t[1]||'-';
}catch(e){}await sleep(200)}})()
</script>)";

// Repeated, because the monitor often connects too late to see the first lines.
void tell() {
  Serial.printf("PHONE VIEW: join Wi-Fi \"Kitchen Camera\", password %s, then open http://%s\n", password.c_str(),
                WiFi.softAPIP().toString().c_str());
  lastTold = millis();
}

// Made up once and kept, so a phone that has joined before can join again.
void loadPassword() {
  Preferences store;
  store.begin("preview");
  password = store.getString("password", "");
  if (password.length() != 8) {
    char made[9];
    snprintf(made, sizeof made, "%08lu", (unsigned long)(esp_random() % 100000000));
    password = made;
    store.putString("password", password);
  }
  store.end();
}

void run(void *) {
  while (true) {
    server.handleClient();
    if (millis() - lastTold >= 10000) tell();
    delay(2);
  }
}

}  // namespace

void begin() {
  WiFi.mode(WIFI_AP);
  loadPassword();
  WiFi.softAP("Kitchen Camera", password);
  tell();

  server.on("/", [] { server.send(200, "text/html", PAGE); });
  server.on("/picture", [] {
    camera::Photo photo = camera::take();
    if (!photo.jpeg) return server.send(503);
    server.setContentLength(photo.size);
    server.send(200, "image/jpeg", "");
    server.client().write(photo.jpeg, photo.size);
    free(photo.jpeg);
  });
  server.on("/status", [] {
    char lastRead[15] = "";
    xQueuePeek(latestRead, lastRead, 0);
    server.send(200, "text/plain", String(camera_reader::status().sharpness) + " " + lastRead);
  });
  server.begin();
  latestRead = xQueueCreate(1, 15);
  // In a task of its own, so sending a picture to the phone never holds up the lights and sounds.
  xTaskCreatePinnedToCore(run, "preview", 8 * 1024, nullptr, 1, nullptr, 0);
}

void update(const std::string &read) {
  char gtin[15] = "";
  strlcpy(gtin, read.c_str(), sizeof gtin);
  xQueueOverwrite(latestRead, gtin);
}

}  // namespace preview
#endif
