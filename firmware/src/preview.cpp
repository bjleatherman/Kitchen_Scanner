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
std::string lastRead;
String password;
uint32_t lastTold = 0;

const char PAGE[] = R"(<!doctype html><meta charset=utf-8>
<meta name=viewport content='width=device-width'><title>Kitchen Camera</title>
<style>body{font:18px system-ui;margin:0;background:#111;color:#eee}img{width:100%;display:block}
p{margin:.6em 1em}b{font-size:1.6em}</style>
<img id=i alt='What the camera sees'><p>Sharpness <b id=s>-</b> (higher is better)<p>Last read: <b id=r>-</b>
<script>
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{for(;;){try{
 const b=await(await fetch('/picture')).blob(),old=i.src;i.src=URL.createObjectURL(b);if(old)URL.revokeObjectURL(old);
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
    server.send(200, "text/plain", String(camera_reader::status().sharpness) + " " + lastRead.c_str());
  });
  server.begin();
}

void update(const std::string &read) {
  lastRead = read;
  if (millis() - lastTold >= 10000) tell();
  server.handleClient();
}

}  // namespace preview
#endif
