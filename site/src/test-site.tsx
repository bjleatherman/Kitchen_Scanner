import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { Child } from "hono/jsx";
import { app, page } from "./app";
import { Button, Confirm, Icon, Tab, Thumb } from "./ui";
import type { App, Ctx, Env } from "./env";
import { explain, isReady, loadAi, MODELS, readWith, sawProduct, type Ai, type Read } from "./photo-reader";
import { krogerStatus } from "./kroger";
import {
  getMode, MODES, PRODUCTS, readCart, setMode, startOver, withPretendKroger, type CartRow, type Mode,
} from "./pretend-kroger";
import { PRETEND_PHOTO } from "./pretend-photo";
import { getScan, onTheHour, runScheduled, type Scan } from "./scans";
import { createPairingCode, findByToken, saveScanner, type Scanner } from "./scanners";
import { newId } from "./crypto";

// The entry point of the test site only (see "env.test" in wrangler.jsonc). It is the live site
// plus this page. The live site's entry point is index.ts, which never loads this file.

const COOKIE = "pretend_scanner";
const DAY_S = 86_400;

// ---- The pretend scanner: it talks to the same device API as a real one ----

/** Sends a request the way a board would, through the whole site. */
const send = (c: Ctx, method: string, path: string, body: string | Uint8Array<ArrayBuffer>, token?: string) =>
  app.request(
    `/api/device${path}`,
    {
      method,
      body,
      headers: {
        "CF-Connecting-IP": c.req.header("CF-Connecting-IP") ?? "local",
        "Content-Length": String(body.length),
        ...(token && { Authorization: `Bearer ${token}` }),
      },
    },
    c.env,
    c.executionCtx,
  );

const tokenOf = (c: Ctx) => getCookie(c, COOKIE) ?? "";

/** This browser's scanner, if it is still paired with the household of the person signed in. */
async function pretendScanner(c: Ctx): Promise<Scanner | null> {
  const scanner = tokenOf(c) ? await findByToken(c.env, tokenOf(c)) : null;
  return scanner?.household_id === c.var.user.household_id ? scanner : null;
}

const back = (c: Ctx, params: Record<string, string>) =>
  c.redirect(`/simulate?${new URLSearchParams(params)}`, 303);

async function sendScan(c: Ctx, scan: { id: string; code: string | null; ageMs: number; replaces?: string }, photo?: File, barcodePhoto?: File) {
  if (!(await pretendScanner(c))) return back(c, {});
  const token = tokenOf(c);
  const res = await send(
    c, "POST", "/scans",
    JSON.stringify({ scan_id: scan.id, code: scan.code, age_ms: scan.ageMs, replaces: scan.replaces }),
    token,
  );
  if (!res.ok) return back(c, { error: String(res.status) });
  const { result, want_photo } = await res.json<{ result: string; want_photo: boolean }>();
  const shown: Record<string, string> = { scan: scan.id, result };
  if (want_photo) {
    const read = async (file?: File) =>
      file?.size ? new Uint8Array(await file.arrayBuffer()) : Uint8Array.from(atob(PRETEND_PHOTO), (ch) => ch.charCodeAt(0));
    const jpeg = await read(photo);
    if (!scan.code) await send(c, "PUT", `/scans/${scan.id}/barcode-photo`, await read(barcodePhoto), token);
    shown.photo = String((await send(c, "PUT", `/scans/${scan.id}/photo`, jpeg, token)).status);
  }
  return back(c, shown);
}

// ---- The page ----

// Matches firmware/src/feedback.cpp.
const RESULTS: Record<string, { color: string; light: string; meaning: string }> = {
  added: { color: "#2ea043", light: "Green light, four rising notes", meaning: "In the cart, or on your own list" },
  repeat: { color: "#d0d0d0", light: "White flash", meaning: "Same barcode within the cooldown, so it was ignored" },
  needs_you: { color: "#f0a020", light: "Amber light, doorbell sound", meaning: "Waiting for you on the Scans page" },
  queued: { color: "#a050e0", light: "Purple light, one beep", meaning: "The site has it and will retry by itself" },
  failed: { color: "#e03030", light: "Red light, three falling notes", meaning: "Not added" },
};
const PHOTO: Record<string, string> = {
  "204": "It also sent a photo.",
  "413": "The site refused the photo because it is over 1 MB.",
  "400": "The site refused the photo because it is not a JPEG.",
};
const READING_LABELS: [keyof Read["reading"], string][] = [
  ["brand", "Brand"], ["product", "Product"], ["variety", "Flavor or kind"], ["size", "Size"], ["pack_count", "In the pack"],
  ["category", "Type"], ["other", "Also on it"], ["barcode", "Barcode number"], ["unsure", "Not sure about"],
];

const DONE: Record<string, string> = {
  "checked-in": "The scanner checked in and picked up its settings.",
  mode: "Pretend Kroger changed.",
  job: "The 5-minute job ran.",
  over: "Cleared. The scanner is still paired.",
};

const SAMPLES: [label: string, code: string][] = [
  ...PRODUCTS.map((p): [string, string] => [p.name, p.barcode]),
  [`${PRODUCTS[0]!.name}, as a QR code`, `https://example.com/01/00${PRODUCTS[0]!.barcode}`],
  ["Something Kroger doesn't know", "9506000134352"],
  ["Deli item weighed in the store", "201234500001"],
  ["A QR code that isn't a product", "https://example.com/recipes"],
];

const Post = ({ action, ...rest }: Parameters<typeof Button>[0]) => <Button action={`/simulate/${action}`} {...rest} />;

const Answer = ({ result, scan, photo }: { result: string; scan: Scan; photo?: string }) => {
  const r = RESULTS[result];
  if (!r) return null;
  return (
    <div class="card">
      <div class="device" role="status">
        <svg viewBox="0 0 144 84" aria-hidden="true">
          <rect x="4" y="4" width="136" height="76" rx="16" fill="#1c1a14" stroke="#8886" stroke-width="2" />
          <rect x="22" y="22" width="100" height="14" rx="7" fill={r.color} />
          <rect x="16" y="16" width="112" height="26" rx="13" fill={r.color} opacity=".3" />
          <rect x="46" y="56" width="52" height="8" rx="4" fill="#e5432d" />
        </svg>
        <strong>{r.light}</strong>
        <span>{scan.product_name ?? scan.gtin ?? scan.raw_code ?? "No barcode"}</span>
        <small>{r.meaning}</small>
        {scan.detail && <small>Site's note: {scan.detail}</small>}
        {photo && <small>{PHOTO[photo] ?? `The site refused the photo (${photo}).`}</small>}
      </div>
      <div class="actions">
        {scan.status === "needs_you" && <a class="button" href={`/scans/${scan.id}`}>Identify</a>}
        <Post action="resend" label="Send it again, same scan ID" kind="quiet" fields={{ id: scan.id }} />
        {!scan.raw_code && scan.status === "needs_you" && (
          <Post action="scan" label="Now its barcode reads" kind="quiet" fields={{ code: PRODUCTS[0]!.barcode, replaces: scan.id }} />
        )}
      </div>
    </div>
  );
};

const Simulate = (p: { scanner: Scanner; mode: Mode; cart: CartRow[]; kroger: string; answer?: Child }) => (
  <>
    <a class="card item" href="/simulate/photo">
      <span class="grow"><strong>Compare photo readers</strong><small>Give one photo to several AI models and see what each one reads.</small></span>
      <Icon name="next" />
    </a>
    {p.kroger !== "connected" && (
      <div class="notice">
        <p>The pretend Kroger account isn't connected, so scans will show red.</p>
        <Button action="/kroger/connect" label="Connect pretend Kroger" />
      </div>
    )}
    <div class="split">
      <div>
        {p.answer}
        <section>
          <h2>Hold up an item</h2>
          <ul class="rows">
            {[...SAMPLES, ["No readable barcode", ""]].map(([label, code]) => (
              <li>
                <form method="post" action="/simulate/scan">
                  <input type="hidden" name="code" value={code} />
                  <button class="item"><Thumb src={null} name={code ? label! : null} /><span class="grow">{label}</span><span class="pick">Scan</span></button>
                </form>
              </li>
            ))}
          </ul>
        </section>
      </div>
      <div>
        <section>
          <h2>Pretend cart</h2>
          {p.cart.length === 0 ? <p class="empty">Empty.</p> : (
            <ul class="rows">
              {p.cart.map((i) => (
                <li><div class="item"><span class="grow">{i.name ?? i.product_id}</span><span class="count">× {i.quantity}</span></div></li>
              ))}
            </ul>
          )}
        </section>
        <section>
          <h2>Make Kroger misbehave</h2>
          <form method="post" action="/simulate/mode" class="inline">
            <select name="mode" aria-label="How Kroger behaves">
              {Object.entries(MODES).map(([value, label]) => (
                <option value={value} selected={value === p.mode}>{label}</option>
              ))}
            </select>
            <button class="quiet">Set</button>
          </form>
          <p class="hint">This applies to everyone using the test site.</p>
        </section>
        <section>
          <h2>Or anything else</h2>
          <form method="post" action="/simulate/scan" enctype="multipart/form-data" class="card stack">
            <label>
              Any barcode or QR code text
              <input name="code" placeholder="Empty means no readable barcode" maxlength={512} autocomplete="off" />
            </label>
            <label>
              When
              <select name="age">
                <option value="0">Just now</option>
                <option value="300">5 minutes ago, while Wi-Fi was down</option>
                <option value="7200">2 hours ago, while Wi-Fi was down</option>
              </select>
            </label>
            <label>
              Photo of the front (optional)
              <input type="file" name="photo" accept="image/*" data-shrink />
            </label>
            <label>
              Photo of the barcode (optional)
              <input type="file" name="barcode_photo" accept="image/*" data-shrink />
              <small>Sent only when no barcode was read, for the AI to try.</small>
            </label>
            <button>Scan</button>
          </form>
        </section>
        <section>
          <h2>Scanner and tools</h2>
          <div class="card">
            <p>
              {p.scanner.name}: ignores repeats for {p.scanner.settings.cooldown_s} s, sees items within{" "}
              {p.scanner.settings.present_mm} mm, starts photos by &quot;{p.scanner.settings.photo_start}&quot; after {p.scanner.settings.photo_after_ms} ms, gives {p.scanner.settings.turn_ms} ms to turn an item around, sound{" "}
              {p.scanner.settings.sound ? "on" : "off"}. <a href={`/scanners/${p.scanner.id}`}>Change these</a>
            </p>
            <div class="actions">
              <Post action="check-in" label="Check in" kind="quiet" />
              <Post action="job" label="Run the 5-minute job now" kind="quiet" />
            </div>
            <small>The job retries scans that are waiting for Kroger. It also runs by itself.</small>
            <Confirm label="Start over" question="This clears your household's scans, items and pretend cart. The scanner stays paired." action="/simulate/start-over" yes="Clear everything" />
          </div>
        </section>
      </div>
    </div>
  </>
);

const simulate = new Hono<App>();

simulate.get("/", async (c) => {
  const scanner = await pretendScanner(c);
  if (!scanner) {
    return page(
      c,
      "Simulate",
        <div class="narrow card">
          <p>It pairs with your household and sends scans the same way a real one does.</p>
          <Post action="pair" label="Pair a pretend scanner" />
        </div>,
      { lead: "Start with a pretend scanner." },
    );
  }
  const household = c.var.user.household_id;
  const scan = c.req.query("scan") ? await getScan(c.env, household, c.req.query("scan")!) : null;
  const error = c.req.query("error");
  return page(
    c,
    "Simulate",
    <Simulate
      scanner={scanner}
      mode={await getMode(c.env)}
      cart={await readCart(c.env, household)}
      kroger={await krogerStatus(c.env, household)}
      answer={scan && <Answer result={c.req.query("result") ?? ""} scan={scan} photo={c.req.query("photo")} />}
    />,
    {
      lead: "Hold something up to the pretend scanner and see what happens.",
      notice: error
        ? `The site answered with error ${error}.${error === "429" ? " That's too many scans in a minute. A real scanner would try again." : ""}`
        : DONE[c.req.query("done") ?? ""],
    },
  );
});

simulate.post("/pair", async (c) => {
  const code = await createPairingCode(c.env, c.var.user.household_id);
  const res = await send(c, "POST", "/pair", JSON.stringify({ code }));
  if (!res.ok) return c.text("Pairing was refused. Wait a minute and try again.", 429);
  const { token } = await res.json<{ token: string }>();
  const scanner = (await findByToken(c.env, token))!;
  await saveScanner(c.env, scanner.household_id, scanner.id, { name: "Pretend scanner", sound: "on" });
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.env.SITE_URL).protocol === "https:",
    sameSite: "Lax",
    path: "/simulate",
    maxAge: 365 * DAY_S,
  });
  await send(c, "POST", "/check-in", CHECK_IN, token);
  return back(c, {});
});

simulate.post("/scan", async (c) => {
  const form = await c.req.parseBody();
  const field = (name: string) => (typeof form[name] === "string" ? form[name].trim() : "");
  return sendScan(
    c,
    {
      id: newId(),
      code: field("code") || null,
      ageMs: (Number(field("age")) || 0) * 1000,
      replaces: field("replaces") || undefined,
    },
    form.photo instanceof File ? form.photo : undefined,
    form.barcode_photo instanceof File ? form.barcode_photo : undefined,
  );
});

/** What a board does when it never heard the site's answer. It must not add a second item. */
simulate.post("/resend", async (c) => {
  const scan = await getScan(c.env, c.var.user.household_id, String((await c.req.parseBody()).id));
  return scan ? sendScan(c, { id: scan.id, code: scan.raw_code, ageMs: Date.now() - scan.scanned_at }) : back(c, {});
});

const CHECK_IN = JSON.stringify({ firmware: "pretend", rssi: -50, queue_length: 0 });

simulate.post("/check-in", async (c) => {
  if (await pretendScanner(c)) await send(c, "POST", "/check-in", CHECK_IN, tokenOf(c));
  return back(c, { done: "checked-in" });
});

simulate.post("/mode", async (c) => {
  await setMode(c.env, String((await c.req.parseBody()).mode));
  return back(c, { done: "mode" });
});
simulate.post("/job", async (c) => {
  await runScheduled(c.env);
  return back(c, { done: "job" });
});
simulate.post("/start-over", async (c) => {
  await startOver(c.env, c.var.user.household_id);
  return back(c, { done: "over" });
});

// ---- One photo, several AI models ----

type Compared = { name: string } & ({ read: Read } | { error: string });

const money = (dollars: number) => (dollars === 0 ? "cost not reported" : `$${dollars.toFixed(5)}`);

const Compare = ({ ai, results, error }: { ai: Ai; results?: Compared[]; error?: string }) => (
  <>
    <form method="post" action="/simulate/photo" enctype="multipart/form-data" class="card stack">
      {error && <p class="unsure" role="status">{error}</p>}
      <label>
        Photo of a package
        <input type="file" name="photo" accept="image/*" data-shrink required />
        <small>From your phone or computer. It's shrunk to the scanner camera's size first, and isn't saved.</small>
      </label>
      <fieldset>
        <legend>Models to ask</legend>
        {Object.entries(MODELS).map(([name, m]) => (
          <label class="choice">
            <input type="checkbox" name="model" value={name} checked={isReady(ai, m)} disabled={!isReady(ai, m)} />
            <span class="grow">{m.label}<small>{m.company === "Claude" ? "Paid, by API key" : "Cloudflare, within its free daily allowance"}</small></span>
          </label>
        ))}
      </fieldset>
      {!ai.keys.Claude && <small>To compare Claude too, <a href="/settings/photos#claude">add a key</a>.</small>}
      <button>Compare</button>
    </form>
    {results && (
      <section id="results">
        <h2>What each one read</h2>
        <ul class="compare">
          {results.map((r) => (
            <li class="card">
              <div>
                <strong>{MODELS[r.name]!.label}</strong>
                <small>{"read" in r ? `${(r.read.ms / 1000).toFixed(1)} s, ${money(r.read.dollars)}` : "No answer"}</small>
              </div>
              {"error" in r ? <p>{r.error}</p> : (
                <>
                  {!sawProduct(r.read.reading) && <p>It saw no product.</p>}
                  <dl>
                    {READING_LABELS.filter(([key]) => r.read.reading[key]).map(([key, label]) => (
                      <><dt>{label}</dt><dd>{r.read.reading[key]}</dd></>
                    ))}
                  </dl>
                </>
              )}
            </li>
          ))}
        </ul>
        <p class="hint">Costs are at list price. Cloudflare's first 10,000 units a day are free. <a href="/settings/photos">Choose which one reads your scanner's photos</a>.</p>
      </section>
    )}
  </>
);

const comparePage = async (c: Ctx, props: { results?: Compared[]; error?: string } = {}) =>
  page(c, "Compare photo readers", <Compare ai={await loadAi(c.env, c.var.user.household_id)} {...props} />, {
    back: { href: "/simulate", label: "Simulate" }, lead: "The same photo, read by each AI model.",
  });

simulate.get("/photo", (c) => comparePage(c));
simulate.post("/photo", async (c) => {
  const form = await c.req.parseBody({ all: true });
  const photo = [form.photo].flat()[0];
  const jpeg = photo instanceof File ? new Uint8Array(await photo.arrayBuffer()) : new Uint8Array();
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return comparePage(c, { error: "That isn't a JPEG photo." });
  if (jpeg.length > 4_000_000) return comparePage(c, { error: "That photo is over 4 MB." });
  const ai = await loadAi(c.env, c.var.user.household_id);
  const names = [form.model].flat().filter((n): n is string =>
    typeof n === "string" && Object.hasOwn(MODELS, n) && isReady(ai, MODELS[n]!));
  if (!names.length) return comparePage(c, { error: "Choose at least one model." });
  const { success } = await c.env.LIMIT_SEARCH.limit({ key: `compare:${c.var.user.household_id}` });
  if (!success) return comparePage(c, { error: "That's a lot of photos. Try again in a minute." });
  const results = await Promise.all(names.map(async (name): Promise<Compared> => {
    try {
      return { name, read: await readWith(ai, name, [jpeg], 60_000) };
    } catch (e) {
      return { name, error: explain(e) };
    }
  }));
  return comparePage(c, { results });
});

simulate.get("/kroger-sign-in", (c) => {
  const to = (params: Record<string, string>) =>
    `/kroger/callback?${new URLSearchParams({ state: c.req.query("state") ?? "", ...params })}`;
  return page(
    c,
    "Pretend Kroger sign-in",
    <div class="narrow card">
      <p>On the live site, this is Kroger's own sign-in page.</p>
      <div class="actions">
        <a class="button" href={to({ code: c.var.user.household_id })}>Allow</a>
        <a class="button quiet" href={to({ error: "access_denied" })}>Refuse</a>
      </div>
    </div>,
  );
});

// Added after the live site's own routes, so its sign-in and same-site checks run first.
app.route("/simulate", simulate);

// ---- Changes to the live site's answers ----

const KROGER_SIGN_IN = "https://api.kroger.com/v1/connect/oauth2/authorize?";

/** Marks every page as the test site, and never sends anyone to Kroger's real sign-in. */
function markAsTest(req: Request, res: Response): Response {
  const to = res.headers.get("Location");
  if (to?.startsWith(KROGER_SIGN_IN)) {
    res = new Response(res.body, res);
    res.headers.set("Location", `/simulate/kroger-sign-in?${to.slice(KROGER_SIGN_IN.length)}`);
    return res;
  }
  if (!res.headers.get("Content-Type")?.startsWith("text/html")) return res;
  const current = new URL(req.url).pathname === "/simulate";
  const tab = String(<Tab href="/simulate" label="Simulate" icon="simulate" current={current} />);
  res = new HTMLRewriter()
    .on("nav", { element: (e) => void e.append(tab, { html: true }) })
    .on("body", {
      element: (e) =>
        void e.prepend('<p class="test-site"><strong>Test site.</strong> Nothing here reaches a real Kroger cart.</p>', { html: true }),
    })
    .transform(res);
  res.headers.set("X-Robots-Tag", "noindex");
  return res;
}

export default {
  fetch: async (req, env, ctx) => markAsTest(req, await app.fetch(req, await withPretendKroger(env), ctx)),
  scheduled: (event, env, ctx) => ctx.waitUntil(withPretendKroger(env).then((e) => runScheduled(e, onTheHour(event)))),
} satisfies ExportedHandler<Env>;
