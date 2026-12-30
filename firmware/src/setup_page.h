#pragma once

// The page a phone shows in setup mode. It gets everything from /state, so nothing here needs
// escaping, and it stays open while the scanner tries what was typed, so nothing is lost.
constexpr char SETUP_PAGE[] = R"html(<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Kitchen Scanner</title>
<style>
body{font:18px system-ui;max-width:24em;margin:1em auto;padding:0 1em;color:#222;background:#fff}
label{display:block;margin:1em 0 .3em}
input,select,button{font:inherit;width:100%;box-sizing:border-box;padding:.6em;border:1px solid #888;border-radius:.4em;background:#fff;color:#222}
button{background:#1c5f3a;color:#fff;border:0;margin-top:1.2em}
button:disabled{opacity:.6}
.row{display:flex;gap:.5em}.row button{width:auto;margin:0;background:#eee;color:#222}
#problem{background:#fdecea;border-left:4px solid #b3261e;padding:.7em}
.bad{border:2px solid #b3261e}
small{color:#555}
[hidden]{display:none!important}
</style>
<h1>Kitchen Scanner</h1>
<p id="problem" role="alert" hidden></p>
<form id="form" hidden>
<label for="network">Your Wi-Fi network</label>
<select id="network"></select>
<div id="other" hidden><label for="ssid">Its name</label><input id="ssid" maxlength="32" autocapitalize="none" autocorrect="off" spellcheck="false"></div>
<label for="password">Wi-Fi password</label>
<div class="row"><input id="password" type="password" maxlength="63" autocapitalize="none" autocorrect="off" spellcheck="false"><button type="button" id="show">Show</button></div>
<label for="code">Pairing code from the website</label>
<input id="code" maxlength="20" autocapitalize="characters" autocorrect="off" spellcheck="false" autocomplete="off">
<button id="go">Connect</button>
<p><small>The scanner only sees 2.4 GHz networks.</small></p>
</form>
<div id="busy" hidden><p id="doing" role="status"></p>
<p><small>If your phone drops off the Kitchen Scanner Wi-Fi, join it again and this page will catch up.</small></p></div>
<div id="done" hidden><h2>All set</h2><p>The scanner is connected and restarting. Dim white lights mean it's ready.</p></div>
<script>
const $ = (id) => document.getElementById(id);
const show = (id, on) => { $(id).hidden = !on; };
let filled = false, waiting = false;
function fill(s) {
  for (const name of s.networks) $("network").add(new Option(name, name));
  $("network").add(new Option("Another network…", ""));
  if (s.ssid && !s.networks.includes(s.ssid)) { $("network").value = ""; $("ssid").value = s.ssid; }
  else if (s.ssid) $("network").value = s.ssid;
  hints(s);
  filled = true;
}
function hints(s) {
  const kept = s.keeps_password && name() === s.ssid;
  $("password").placeholder = kept ? "Leave empty to keep the saved one" : "";
  $("code").placeholder = s.has_code ? "Leave empty to use the last one" : s.paired ? "Leave empty to keep your account" : "ABCD-EFGH";
  show("other", !$("network").value);
}
const name = () => $("network").value || $("ssid").value;
let last = {};
$("network").onchange = $("ssid").oninput = () => hints(last);
$("show").onclick = () => {
  const hiddenNow = $("password").type === "password";
  $("password").type = hiddenNow ? "text" : "password";
  $("show").textContent = hiddenNow ? "Hide" : "Show";
};
function draw(s) {
  last = s;
  if (!filled) fill(s);
  const busy = s.step === "joining" || s.step === "pairing";
  show("busy", busy);
  show("done", s.step === "done");
  show("form", s.step === "form");
  show("problem", s.step === "form" && !!s.problem);
  $("problem").textContent = s.problem;
  $("doing").textContent = s.step === "pairing" ? "Joined " + s.ssid + ". Checking the pairing code…" : "Joining " + s.ssid + ". This takes up to 30 seconds…";
  hints(s);
  for (const id of ["network", "password", "code"]) $(id).classList.toggle("bad", s.step === "form" && s.field === id);
  if (waiting && s.step === "form" && s.field) $(s.field).focus();
  waiting = busy;
  if (busy) setTimeout(poll, 1000);
}
async function ask(url, options) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 5000);
  try { return await (await fetch(url, { ...options, signal: stop.signal })).json(); }
  finally { clearTimeout(timer); }
}
async function poll() {
  try { draw(await ask("/state")); } catch { setTimeout(poll, 1500); }
}
$("form").onsubmit = async (e) => {
  e.preventDefault();
  $("go").disabled = true;
  const body = new URLSearchParams({ ssid: name(), password: $("password").value, code: $("code").value });
  try { waiting = true; draw(await ask("/try", { method: "POST", body })); } catch { waiting = true; poll(); }
  $("go").disabled = false;
};
poll();
</script></html>)html";
