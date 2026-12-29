import type { Child, FC } from "hono/jsx";
import type { KrogerProduct } from "./kroger";
import type { Scan, ScanStatus } from "./scans";
import type { Scanner } from "./scanners";

export const Page: FC<{ title: string; path: string; notice?: string; signedOut?: boolean; children?: Child }> = (p) => (
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>{p.title} · Kitchen Scanner</title>
      <link rel="stylesheet" href="/style.css" />
    </head>
    <body>
      {!p.signedOut && <nav>
        {[["/", "Scans"], ["/list", "List"], ["/items", "Items"], ["/settings", "Settings"]].map(
          ([href, label]) => (
            <a href={href} aria-current={p.path === href ? "page" : undefined}>{label}</a>
          ),
        )}
      </nav>}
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

const Online: FC<{ scanner: Scanner; when: (ms: number) => string }> = ({ scanner: s, when }) =>
  !s.last_seen ? <small>Hasn't checked in yet</small> : (
    <small>
      {Date.now() - s.last_seen < 12 * 60_000 ? "Online" : "Offline"} · Last seen {when(s.last_seen)} · Firmware{" "}
      {s.firmware ?? "?"} · Wi-Fi {s.rssi ?? "?"} dBm · {s.queue_length ?? 0} waiting to send
    </small>
  );

export const Settings: FC<{
  scanners: Scanner[];
  kroger: "not_set_up" | "disconnected" | "reconnect" | "connected";
  members: { id: string; email: string; name: string | null }[];
  me: string;
  when: (ms: number) => string;
}> = ({ scanners, kroger, members, me, when }) => (
  <>
    <section>
      <h2>Kroger</h2>
      {kroger === "not_set_up" && <p>Kroger isn't available on this site yet.</p>}
      {kroger === "disconnected" && <p>Not connected, so nothing can go into your cart.</p>}
      {kroger === "reconnect" && <p class="notice">Kroger signed you out. Connect again to keep adding items.</p>}
      {kroger === "connected" && <p>Connected. Items your household scans go into this Kroger account's cart.</p>}
      {kroger === "connected"
        ? <Button action="/kroger/disconnect" label="Disconnect" quiet />
        : kroger !== "not_set_up" && <Button action="/kroger/connect" label="Connect Kroger" />}
    </section>
    <section>
      <h2>Scanners</h2>
      {scanners.map((s) => (
        <details>
          <summary><strong>{s.name}</strong><Online scanner={s} when={when} /></summary>
          <form method="post" action={`/scanners/${s.id}`} class="stack">
            <label>Name<input name="name" value={s.name} maxlength={60} required /></label>
            <label>Ignore the same item for (seconds)
              <input type="number" name="cooldown_s" min="1" max="120" value={s.settings.cooldown_s} />
            </label>
            <label>Item counts as shown within (mm)
              <input type="number" name="present_mm" min="40" max="400" value={s.settings.present_mm} />
            </label>
            <label>Take a photo if nothing reads after (milliseconds)
              <input type="number" name="photo_after_ms" min="500" max="10000" step="100" value={s.settings.photo_after_ms} />
            </label>
            <label class="check"><input type="checkbox" name="sound" checked={s.settings.sound} /> Beep</label>
            <button>Save</button>
            <p class="hint">The scanner picks up changes within 5 minutes.</p>
          </form>
          <Button action={`/scanners/${s.id}/remove`} label="Remove this scanner" quiet />
        </details>
      ))}
      <Button action="/scanners/new" label="Add a scanner" quiet={scanners.length > 0} />
    </section>
    <section>
      <h2>Household</h2>
      <p>Everyone here shares the same scanners, lists and Kroger cart.</p>
      <ul class="rows">
        {members.map((m) => (
          <li>
            <div class="grow"><strong>{m.name ?? m.email}</strong>{m.name && <small>{m.email}</small>}</div>
            {members.length > 1 && (
              <Button action={`/household/${m.id}/remove`} label={m.id === me ? "Leave" : "Remove"} quiet />
            )}
          </li>
        ))}
      </ul>
      <div class="after"><Button action="/household/invite" label="Invite someone" quiet /></div>
    </section>
    <section>
      <h2>Your account</h2>
      <div class="actions">
        <Button action="/auth/logout" label="Sign out" quiet />
        <a class="button quiet" href="/account/delete">Delete account</a>
      </div>
    </section>
  </>
);

export const SignIn: FC<{ google: boolean; dev: boolean; failed: boolean; refused: boolean; invited: boolean }> = (p) => (
  <>
    <p>
      {p.invited
        ? "Sign in to join the household you were invited to."
        : "Scan what you throw away, and the replacement goes into your Kroger cart."}
    </p>
    {p.failed && <p class="notice" role="status">Google sign-in didn't finish. Please try again.</p>}
    {p.refused && <p class="notice" role="status">This is a private site, and that Google account isn't on its list.</p>}
    {p.google && <Button action="/auth/google" label="Continue with Google" />}
    {p.google && <p class="hint">New here? This creates your account.</p>}
    {p.dev && (
      <form method="post" action="/auth/dev" class="inline">
        <input type="email" name="email" placeholder="Any email, for testing" aria-label="Test email" required />
        <button>Test sign-in</button>
      </form>
    )}
    {!p.google && !p.dev && <p class="notice">Sign-in isn't set up yet. See docs/setup.md, step 3.</p>}
  </>
);

export const PairingCode: FC<{ code: string; minutes: number }> = ({ code, minutes }) => (
  <>
    <p class="code">{code}</p>
    <ol>
      <li>Plug in the scanner. A new one starts with its lights blinking blue. If yours doesn't, hold its BOOT button for 3 seconds.</li>
      <li>On your phone, join the Wi-Fi network called <strong>Kitchen Scanner</strong>. A setup page opens. If it doesn't, go to http://192.168.4.1</li>
      <li>Choose your home Wi-Fi, then enter its password and the code above.</li>
    </ol>
    <p class="hint">The code works once, within {minutes} minutes.</p>
    <a class="button" href="/settings">Done</a>
  </>
);

export const InviteLink: FC<{ link: string }> = ({ link }) => (
  <>
    <p>Send this link to the person you want to add. It works once, within 7 days.</p>
    <input readonly value={link} aria-label="Invite link" />
    <p class="hint">Whoever opens it can see your scans and add to your Kroger cart, so send it only to them.</p>
    <a class="button" href="/settings">Done</a>
  </>
);

export const Join: FC<{ token: string; from: string; blocked: boolean }> = ({ token, from, blocked }) =>
  blocked ? (
    <p>
      Your account already has its own scans, scanner, Kroger connection or members, and joining {from} would leave
      those behind. To join, use a different Google account, or delete this one in <a href="/settings">Settings</a> first.
    </p>
  ) : (
    <>
      <p>{from} invited you to share their household's scanners, lists and Kroger cart.</p>
      <Button action={`/join/${token}`} label="Join" />
    </>
  );

export const DeleteAccount: FC<{ last: boolean }> = ({ last }) => (
  <>
    <p>
      {last
        ? "This deletes your account and everything in it: scans, photos, lists, scanners and the Kroger connection. It can't be undone."
        : "This deletes your account. The household and its data stay with the other members. It can't be undone."}
    </p>
    <div class="actions">
      <Button action="/account/delete" label="Delete my account" />
      <a class="button quiet" href="/settings">Keep it</a>
    </div>
  </>
);
