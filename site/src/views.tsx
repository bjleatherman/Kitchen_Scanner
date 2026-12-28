import type { Child, FC } from "hono/jsx";
import type { KrogerProduct } from "./kroger";
import type { Scan, ScanStatus } from "./scans";
import type { DeviceSettings } from "./settings";

export const Page: FC<{ title: string; path: string; notice?: string; children?: Child }> = (p) => (
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>{p.title} · Kitchen Scanner</title>
      <link rel="stylesheet" href="/style.css" />
    </head>
    <body>
      <nav>
        {[["/", "Scans"], ["/list", "List"], ["/items", "Items"], ["/settings", "Settings"]].map(
          ([href, label]) => (
            <a href={href} aria-current={p.path === href ? "page" : undefined}>{label}</a>
          ),
        )}
      </nav>
      <main>
        <h1>{p.title}</h1>
        {p.notice && <p class="notice" role="status">{p.notice}</p>}
        {p.children}
      </main>
    </body>
  </html>
);

const Button: FC<{ action: string; label: string; quiet?: boolean }> = (p) => (
  <form method="post" action={p.action}>
    <button class={p.quiet ? "quiet" : undefined}>{p.label}</button>
  </form>
);

const LABEL: Record<ScanStatus, string> = {
  processing: "Working on it",
  queued: "Will retry",
  added: "Added to cart",
  listed: "On your list",
  repeat: "Repeat, ignored",
  needs_you: "Needs you",
  failed: "Not added",
  check_cart: "Check your cart",
  dismissed: "Dismissed",
};

export type ScanRow = Scan & { item_name: string | null; image_url: string | null; has_photo: number };

const nameOf = (s: ScanRow) =>
  s.product_name ?? s.item_name ?? (s.gtin ? `Barcode ${s.gtin}` : "Unknown item");

const Picture: FC<{ scan: ScanRow; large?: boolean }> = ({ scan, large }) => {
  const src = scan.has_photo ? `/scans/${scan.id}/photo` : scan.image_url;
  const cls = large ? "photo" : "thumb";
  return src ? <img class={cls} src={src} alt="" loading="lazy" /> : large ? null : <span class="thumb" />;
};

export const Scans: FC<{ attention: ScanRow[]; recent: ScanRow[]; when: (ms: number) => string }> = (p) => (
  <>
    {p.attention.length > 0 && (
      <section>
        <h2>Needs you ({p.attention.length})</h2>
        <ul class="rows">
          {p.attention.map((s) => (
            <li>
              <Picture scan={s} />
              <div class="grow">
                <strong>{nameOf(s)}</strong>
                <small>{LABEL[s.status]} · {p.when(s.scanned_at)}{s.detail ? ` · ${s.detail}` : ""}</small>
              </div>
              <div class="actions">
                {s.status === "needs_you" && <a class="button" href={`/scans/${s.id}`}>Identify</a>}
                {s.status === "failed" && <Button action={`/scans/${s.id}/retry`} label="Try again" />}
                {s.status === "check_cart" && (
                  <>
                    <Button action={`/scans/${s.id}/in-cart`} label="It's there" />
                    <Button action={`/scans/${s.id}/retry`} label="Add it" quiet />
                  </>
                )}
                <Button action={`/scans/${s.id}/dismiss`} label="Dismiss" quiet />
              </div>
            </li>
          ))}
        </ul>
      </section>
    )}
    <section>
      <h2>Recent</h2>
      {p.recent.length === 0 && <p>Nothing scanned yet.</p>}
      <ul class="rows">
        {p.recent.map((s) => (
          <li class={s.status}>
            <Picture scan={s} />
            <div class="grow">
              <strong>{nameOf(s)}</strong>
              <small>{LABEL[s.status]} · {p.when(s.scanned_at)}{s.detail ? ` · ${s.detail}` : ""}</small>
            </div>
            {s.gtin && <a href={`/items/${s.gtin}`}>Edit</a>}
          </li>
        ))}
      </ul>
      <p class="hint">
        A wrong item has to be removed in Kroger's own app. Kroger doesn't let this site take things out of the cart.
      </p>
    </section>
  </>
);

interface PickerProps {
  action: string;
  query: string;
  results: KrogerProduct[];
  error?: string;
  button: string;
}

const Picker: FC<PickerProps> = (p) => (
  <section>
    <h2>Find it at Kroger</h2>
    <form method="get" class="inline">
      <input name="q" value={p.query} placeholder="Name of the item" aria-label="Name of the item" required />
      <button>Search</button>
    </form>
    {p.error && <p class="notice" role="status">{p.error}</p>}
    {p.query && !p.error && p.results.length === 0 && <p>Nothing found. Try fewer words.</p>}
    <ul class="rows">
      {p.results.map((r) => (
        <li>
          {r.imageUrl ? <img class="thumb" src={r.imageUrl} alt="" loading="lazy" /> : <span class="thumb" />}
          <div class="grow">
            <strong>{r.name}</strong>
            <small>{[r.brand, r.size].filter(Boolean).join(" · ")}</small>
          </div>
          <form method="post" action={p.action}>
            <input type="hidden" name="id" value={r.id} />
            <input type="hidden" name="name" value={r.name} />
            <input type="hidden" name="size" value={r.size ?? ""} />
            <button>{p.button}</button>
          </form>
        </li>
      ))}
    </ul>
  </section>
);

export const Identify: FC<{ scan: ScanRow; waiting: number; picker: PickerProps }> = ({ scan, waiting, picker }) => (
  <>
    <Picture scan={scan} large />
    <p>
      {scan.item_name && <><strong>{scan.item_name}</strong><br /></>}
      {scan.gtin ? `Barcode ${scan.gtin}` : "No barcode, so this choice can't be remembered for next time."}
      {waiting > 1 && <><br />Scanned {waiting} times. Picking a product adds {waiting}.</>}
    </p>
    <Picker {...picker} />
    <section>
      <h2>Not from Kroger?</h2>
      <form method="post" action={`/scans/${scan.id}/list`} class="inline">
        <input name="name" value={scan.item_name ?? ""} placeholder="Name of the item" aria-label="Name for your list" required />
        <button>Put on my list</button>
      </form>
    </section>
  </>
);

export interface ListRow { id: string; name: string; count: number }

export const List: FC<{ sent: ListRow[]; elsewhere: ListRow[] }> = ({ sent, elsewhere }) => (
  <>
    <section>
      <h2>Sent to your Kroger cart</h2>
      {sent.length === 0 ? <p>Nothing sent since your last order.</p> : (
        <>
          <ul class="rows">
            {sent.map((r) => <li><span class="grow">{r.name}</span><span>× {r.count}</span></li>)}
          </ul>
          <p class="hint">This is what was sent, not what is in the cart now. Review and order in Kroger's app.</p>
          <div class="actions">
            <a class="button" href="https://www.kroger.com/cart">Open Kroger cart</a>
            <Button action="/list/bought" label="I ordered these" quiet />
          </div>
        </>
      )}
    </section>
    <section>
      <h2>Buy somewhere else</h2>
      <ul class="rows">
        {elsewhere.map((r) => (
          <li><span class="grow">{r.name}</span><Button action={`/list/${r.id}/bought`} label="Got it" quiet /></li>
        ))}
      </ul>
      <form method="post" action="/list" class="inline">
        <input name="name" placeholder="Add something" aria-label="Add something" required />
        <button>Add</button>
      </form>
    </section>
  </>
);

export interface ItemRow {
  gtin: string;
  name: string | null;
  size: string | null;
  source: string | null;
  buy_mode: "kroger" | "list";
  product_name: string | null;
  product_size: string | null;
}

export const Items: FC<{ items: ItemRow[] }> = ({ items }) => (
  <>
    {items.length === 0 && <p>Items appear here after their first scan.</p>}
    <ul class="rows">
      {items.map((i) => (
        <li>
          <div class="grow">
            <strong>{i.name ?? `Barcode ${i.gtin}`}</strong>
            <small>
              {i.buy_mode === "list" ? "Goes on your own list" : i.product_name ? `Buys ${i.product_name}` : "No Kroger product yet"}
            </small>
          </div>
          <a href={`/items/${i.gtin}`}>Edit</a>
        </li>
      ))}
    </ul>
  </>
);

export const EditItem: FC<{ item: ItemRow; picker: PickerProps }> = ({ item, picker }) => (
  <>
    <form method="post" action={`/items/${item.gtin}`} class="stack">
      <label>Name<input name="name" value={item.name ?? ""} required /></label>
      <label>
        When it runs out
        <select name="buy_mode">
          <option value="kroger" selected={item.buy_mode === "kroger"}>Add it to my Kroger cart</option>
          <option value="list" selected={item.buy_mode === "list"}>Put it on my own list</option>
        </select>
      </label>
      <button>Save</button>
    </form>
    <p>
      Barcode {item.gtin}<br />
      {item.product_name
        ? `Buys ${[item.product_name, item.product_size].filter(Boolean).join(", ")}`
        : "No Kroger product chosen yet"}
      {item.source === "openfoodfacts" && (
        <><br />Name from <a href="https://openfoodfacts.org">Open Food Facts</a>, under the Open Database License</>
      )}
    </p>
    <Picker {...picker} />
  </>
);

export interface DeviceStatus {
  last_seen: number;
  firmware: string | null;
  rssi: number | null;
  queue_length: number | null;
}

export const Settings: FC<{
  settings: DeviceSettings;
  device: DeviceStatus | null;
  kroger: "not_set_up" | "disconnected" | "reconnect" | "connected";
  when: (ms: number) => string;
}> = ({ settings, device, kroger, when }) => (
  <>
    <section>
      <h2>Kroger</h2>
      {kroger === "not_set_up" && <p>The Kroger app's ID and secret haven't been added yet. See docs/setup.md, step 4.</p>}
      {kroger === "disconnected" && <p>Not connected, so nothing can go into your cart.</p>}
      {kroger === "reconnect" && <p class="notice">Kroger signed you out. Connect again to keep adding items.</p>}
      {kroger === "connected" && <p>Connected. Scanned items go into your cart.</p>}
      {kroger === "connected"
        ? <Button action="/kroger/disconnect" label="Disconnect" quiet />
        : kroger !== "not_set_up" && <Button action="/kroger/connect" label="Connect Kroger" />}
    </section>
    <section>
      <h2>Scanner</h2>
      <p>
        {!device
          ? "The scanner has never checked in."
          : `${Date.now() - device.last_seen < 3 * 60_000 ? "Online" : "Offline"}. Last seen ${when(device.last_seen)}.`}
        {device && (
          <small>
            Firmware {device.firmware ?? "?"} · Wi-Fi {device.rssi ?? "?"} dBm · {device.queue_length ?? 0} waiting to send
          </small>
        )}
      </p>
      <form method="post" action="/settings" class="stack">
        <label>Ignore the same item for (seconds)
          <input type="number" name="cooldown_s" min="1" max="120" value={settings.cooldown_s} />
        </label>
        <label>Item counts as shown within (mm)
          <input type="number" name="present_mm" min="40" max="400" value={settings.present_mm} />
        </label>
        <label>Take a photo if nothing reads after (milliseconds)
          <input type="number" name="photo_after_ms" min="500" max="10000" step="100" value={settings.photo_after_ms} />
        </label>
        <label class="check"><input type="checkbox" name="sound" checked={settings.sound} /> Beep</label>
        <button>Save</button>
        <p class="hint">The scanner picks up changes within a minute.</p>
      </form>
    </section>
  </>
);
