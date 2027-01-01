import type { Child, FC } from "hono/jsx";
import { describeFirmware } from "./firmware";
import type { KrogerProduct, KrogerStore, StoreStock } from "./kroger";
import { cleanReading, fullName, isReady, MODELS, sawProduct, type Ai, type Reading } from "./photo-reader";
import type { Scan, ScanStatus } from "./scans";
import { isOnline, PHOTO_STARTS, type PhotoStart, type Scanner } from "./scanners";
import { availability, type HouseholdStore, type StockMap } from "./stock";
import { Button, Confirm, Icon, Thumb, Zoom, type IconName } from "./ui";

/** Times in the visitor's own time zone. */
export interface Clock {
  /** 3:42 PM */
  time: (ms: number) => string;
  /** Today, Yesterday, or Mon, Dec 28 */
  day: (ms: number) => string;
}

export type KrogerState = "not_set_up" | "disconnected" | "reconnect" | "connected";

// ---- Scans, the first page ----

const STATUS: Record<ScanStatus, { label: string; icon: IconName; tone: string }> = {
  processing: { label: "Working on it", icon: "clock", tone: "wait" },
  queued: { label: "Will retry by itself", icon: "clock", tone: "wait" },
  added: { label: "Added to cart", icon: "check", tone: "good" },
  listed: { label: "On your list", icon: "list", tone: "info" },
  repeat: { label: "Repeat, ignored", icon: "repeat", tone: "dim" },
  needs_you: { label: "What is this?", icon: "question", tone: "warn" },
  failed: { label: "Not added", icon: "cross", tone: "bad" },
  check_cart: { label: "Might be in your cart", icon: "question", tone: "warn" },
  dismissed: { label: "Dismissed", icon: "cross", tone: "dim" },
};

/** What is known about an item or product, from Kroger, the backup databases and the household. */
export interface Known {
  /** The household's own details, as JSON. */
  details: string | null;
  /** The product to buy, if one was chosen or already sent. */
  product_id: string | null;
  /** Kroger's exact match for the barcode. */
  kroger_id: string | null;
  kroger_size: string | null;
  database_size: string | null;
  /** Kroger's picture, the household's own, or one from a backup database. */
  image_url: string | null;
}

/** For the pages about a single item. */
export interface KnownWell extends Known {
  gtin: string | null;
  source: string | null;
  database_brand: string | null;
  kroger_picture: string | null;
}

/** The details to start from in a form: the household's own, filled up from the databases. */
export function detailsOf(k: Pick<KnownWell, "details" | "database_brand" | "database_size">): Reading {
  const own = k.details ? (JSON.parse(k.details) as Reading) : null;
  return cleanReading({ brand: k.database_brand, ...own, size: own?.size || k.database_size });
}

/** Flavor or kind, size and pack, leaving out whatever the name already says. */
function about(k: Known, name: string | null): string {
  const own = k.details ? (JSON.parse(k.details) as Reading) : null;
  // The details describe what was scanned, which isn't always what gets bought in its place.
  const same = !k.product_id || k.product_id === k.kroger_id;
  const parts = [
    same && own?.variety,
    same ? k.kroger_size || own?.size || k.database_size : k.kroger_size,
    same && own?.pack_count && `pack of ${own.pack_count}`,
  ];
  return parts.filter((p) => p && !name?.toLowerCase().includes(p.toLowerCase())).join(" · ");
}

export type ScanRow = Scan & KnownWell & {
  item_name: string | null;
  database_name: string | null;
  /** The scan that holds the photo, which can be an earlier one of the same barcode. */
  photo_id: string | null;
  /** "stuck" means that the last try failed, and there will be another. */
  reading_state: "waiting" | "stuck" | "done" | "failed" | null;
  reading_problem: string | null;
  /** 1 if there is also a picture of the barcode that couldn't be read. */
  barcode_photo: number;
  reading: string | null;
};

const readingOf = (s: ScanRow) => (s.reading ? (JSON.parse(s.reading) as Reading) : null);

const knownName = (s: ScanRow) => s.product_name ?? s.item_name;
const nameOf = (s: ScanRow) => knownName(s) ?? (s.gtin ? `Barcode ${s.gtin}` : "Unknown item");
const pictureOf = (s: ScanRow) => (s.photo_id ? `/scans/${s.photo_id}/photo` : s.image_url);

const Status: FC<{ status: ScanStatus }> = ({ status }) => {
  const { label, icon, tone } = STATUS[status];
  return <span class={`status ${tone}`}><Icon name={icon} />{label}</span>;
};

const Stock: FC<{ stock: StoreStock | undefined; store: HouseholdStore }> = ({ stock, store }) => {
  const { label, tone } = availability(stock, store.fulfillment);
  const icon = tone === "good" ? "check" : tone === "bad" ? "cross" : tone === "warn" ? "alert" : "question";
  return <span class={`status ${tone}`}><Icon name={icon} />{label}</span>;
};

/** What the photo of a scan seems to show, for the first page. */
function guess(s: ScanRow): string | null {
  if (s.status !== "needs_you" || knownName(s)) return null;
  const reading = readingOf(s);
  if (reading && sawProduct(reading)) return `Looks like ${fullName(reading)}`;
  return s.reading_state === "waiting" ? "Reading the photo…" : null;
}

/** One scan that waits for a person, with the likeliest answer as the big button. */
const Waiting: FC<{ scan: ScanRow; clock: Clock }> = ({ scan: s, clock }) => (
  <li class="card">
    <div class="item">
      <Thumb src={pictureOf(s)} name={knownName(s)} />
      <div class="grow">
        <Status status={s.status} />
        <strong>{guess(s) ?? nameOf(s)}</strong>
        {knownName(s) && about(s, knownName(s)) && <small>{about(s, knownName(s))}</small>}
        <small>{clock.day(s.scanned_at)}, {clock.time(s.scanned_at)}{s.detail ? ` · ${s.detail}` : ""}</small>
      </div>
    </div>
    <div class="actions">
      {s.status === "needs_you" && <a class="button" href={`/scans/${s.id}`}>Identify</a>}
      {s.status === "failed" && <Button action={`/scans/${s.id}/retry`} label="Try again" />}
      {s.status === "check_cart" && (
        <>
          <Button action={`/scans/${s.id}/in-cart`} label="It's there" />
          <Button action={`/scans/${s.id}/retry`} label="Add it" kind="quiet" />
        </>
      )}
      <Button action={`/scans/${s.id}/dismiss`} label="Dismiss" kind="plain" hint={`Dismiss ${nameOf(s)}`} />
    </div>
  </li>
);

const Recent: FC<HomeData & { clock: Clock }> = ({ recent: scans, store, stock, clock }) => {
  /** Only bad news is worth a line here. The shopping list shows all of it. */
  const hasTrouble = (s: ScanRow) =>
    store && s.status === "added" && !s.bought_at && s.product_id && stock.has(s.product_id) &&
    availability(stock.get(s.product_id), store.fulfillment).trouble;
  const days = Map.groupBy(scans, (s) => clock.day(s.scanned_at));
  return (
    <section>
      <h2>Recent scans</h2>
      {[...days].map(([day, rows]) => (
        <>
          <h3>{day}</h3>
          <ul class="rows">
            {rows.map((s) => {
              const inside = (
                <>
                  <strong>{nameOf(s)}</strong>
                  {about(s, nameOf(s)) && <small>{about(s, nameOf(s))}</small>}
                  <Status status={s.status} />
                  {hasTrouble(s) && <Stock stock={stock.get(s.product_id!)} store={store!} />}
                  {s.detail && <small>{s.detail}</small>}
                </>
              );
              return (
                <li class={s.status} data-id={s.id}>
                  <div class="item">
                    <Thumb src={pictureOf(s)} name={knownName(s)} />
                    {s.gtin ? <a class="grow cover" href={`/items/${s.gtin}`}>{inside}</a> : <div class="grow">{inside}</div>}
                    <time>{clock.time(s.scanned_at)}</time>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      ))}
      <p class="hint">
        Wrong item? Tap it to fix what gets bought next time. To take one out of your cart, use Kroger's app, because
        Kroger doesn't let this site remove things.
      </p>
    </section>
  );
};

const Step: FC<{ done: boolean; n: number; title: string; children?: Child }> = (p) => (
  <li class={p.done ? "done" : undefined}>
    <span class="mark">{p.done ? <Icon name="check" /> : p.n}</span>
    <div class="grow"><strong>{p.title}</strong>{p.done ? <small>Done</small> : p.children}</div>
  </li>
);

export interface HomeData {
  attention: ScanRow[];
  recent: ScanRow[];
  scanners: Scanner[];
  kroger: KrogerState;
  /** How many were sent to the cart since the last order. */
  inCart: number;
  store: HouseholdStore | null;
  stock: StockMap;
}

/** What the top of the first page says, which is the most useful thing right now. */
export function headline(d: HomeData): string {
  if (needsSetup(d)) return "Let's get you set up";
  if (d.attention.length) return d.attention.length === 1 ? "1 scan needs you" : `${d.attention.length} scans need you`;
  return "All caught up";
}

const needsSetup = (d: HomeData) =>
  !d.scanners.length || d.kroger === "disconnected" || !(d.attention.length || d.recent.length);

export const Summary: FC<HomeData> = (d) => {
  if (needsSetup(d) && !d.inCart && !d.attention.length) return <>A few steps, and only once.</>;
  const online = d.scanners.filter(isOnline).length;
  return (
    <ul class="chips">
      <li><a href="/list"><Icon name="cart" />{d.inCart} sent to your cart</a></li>
      {d.scanners.length > 0 && (
        <li>
          <a href="/settings">
            <span class={online ? "dot on" : "dot"} />
            {d.scanners.length === 1
              ? online ? "Scanner online" : "Scanner offline"
              : `${online} of ${d.scanners.length} scanners online`}
          </a>
        </li>
      )}
    </ul>
  );
};

export const Scans: FC<HomeData & { clock: Clock }> = (d) => (
  <>
    {d.kroger === "reconnect" && (
      <div class="notice">
        <p><strong>Kroger signed you out.</strong> Scans can't go into your cart until you connect again.</p>
        <Button action="/kroger/connect" label="Connect Kroger" />
      </div>
    )}
    {needsSetup(d) && (
      <ol class="steps">
        {d.kroger !== "not_set_up" && (
          <Step n={1} done={d.kroger !== "disconnected"} title="Connect Kroger">
            <small>So that what you scan lands in your cart. You still review and order yourself.</small>
            <Button action="/kroger/connect" label="Connect Kroger" />
          </Step>
        )}
        {d.kroger !== "not_set_up" && (
          <Step n={2} done={d.store !== null} title="Choose your store">
            <small>So that you see what's in stock there. You can also do this later.</small>
            <a class="button quiet" href="/store">Choose your store</a>
          </Step>
        )}
        <Step n={d.kroger === "not_set_up" ? 1 : 3} done={d.scanners.length > 0} title="Add your scanner">
          <small>Your phone shows it a QR code with your Wi-Fi details.</small>
          <Button action="/scanners/new" label="Add a scanner" kind={d.kroger === "disconnected" ? "quiet" : undefined} />
        </Step>
        <Step n={d.kroger === "not_set_up" ? 2 : 4} done={d.recent.length + d.attention.length > 0} title="Scan something you've used up">
          <small>Hold its barcode up to the scanner. It shows up here a moment later.</small>
        </Step>
      </ol>
    )}
    {d.attention.length > 0 && (
      <section>
        <h2>Needs you</h2>
        <ul class="cards">{d.attention.map((s) => <Waiting scan={s} clock={d.clock} />)}</ul>
      </section>
    )}
    {d.recent.length > 0 && <Recent {...d} />}
  </>
);

// ---- Working out what a scan is ----

interface PickerProps {
  action: string;
  query: string;
  results: KrogerProduct[];
  error?: string;
  button: string;
  store: HouseholdStore | null;
  /** The results aren't what was searched for, only close to it. */
  similar: boolean;
  /** Whether the choice also counts for the next time the barcode is scanned. */
  remembered: boolean;
}

const Picker: FC<PickerProps & { title: string }> = (p) => (
  <section id="find">
    <h2>{p.title}</h2>
    <form method="get" action="#find" class="inline" role="search">
      <input type="search" name="q" value={p.query} placeholder="Name of the item" aria-label="Name of the item" enterkeyhint="search" required />
      <button class="quiet"><Icon name="search" />Search</button>
    </form>
    {p.error && <p class="notice" role="status">{p.error}</p>}
    {p.query && !p.error && p.results.length === 0 && (
      <p class="empty">
        {p.store ? <>Nothing found at {p.store.name}, and nothing similar. Try other words, or <a href="/store">change your store</a>.</> : "Nothing found, and nothing similar. Try other words."}
      </p>
    )}
    {p.similar && (
      <p class="notice" role="status">
        <span><strong>No match for “{p.query}”{p.store && ` at ${p.store.name}`}.</strong> These are similar, not the same.</span>
      </p>
    )}
    {p.results.length > 0 && (
      <ul class="rows">
        {p.results.map((r) => (
          <li class="item">
            <Thumb src={r.imageUrl} name={r.name} />
            <form method="post" action={p.action} class="grow">
              <input type="hidden" name="flow" value="next" />
              <input type="hidden" name="id" value={r.id} />
              <input type="hidden" name="name" value={r.name} />
              <input type="hidden" name="size" value={r.size ?? ""} />
              <button class="cover">
                <span class="grow">
                  <strong>{r.name}</strong>
                  <small>{[r.brand, r.size].filter(Boolean).join(" · ")}</small>
                  {p.similar && <span class="status warn"><Icon name="question" />Similar item</span>}
                  {p.store && <Stock stock={r.stock} store={p.store} />}
                </span>
                <span class="pick">{p.button}</span>
              </button>
            </form>
          </li>
        ))}
      </ul>
    )}
    {p.results.length > 0 && (
      <p class="hint">
        {p.similar ? "Check the brand, the flavor or kind, and the size." : "Check the size."} That exact package is what gets bought
        {p.similar && p.remembered ? ", also the next time you scan this." : "."}
        {p.store && ` Stock is for ${p.store.fulfillment} at ${p.store.name}.`}
      </p>
    )}
  </section>
);

const FIELDS: [name: Exclude<keyof Reading, "unsure" | "barcode">, label: string][] = [
  ["brand", "Brand"],
  ["product", "Product"],
  ["variety", "Flavor or kind"],
  ["size", "Size"],
  ["pack_count", "How many in the pack"],
  ["category", "Type"],
  ["other", "Also on the package"],
];

const Field: FC<{ field: (typeof FIELDS)[number]; reading: Reading; whole: boolean }> = ({ field: [name, label], reading, whole }) => (
  <label class={whole ? "whole" : undefined}>
    {label}
    <input name={name} value={reading[name]} maxlength={300} autocomplete="off" inputmode={name === "pack_count" ? "numeric" : undefined} />
  </label>
);

/**
 * What an item is, for a person to correct and confirm. What is already known shows as one line,
 * and only what has to be typed in shows as fields. Fields that are folded away are sent too.
 */
const Details: FC<{ scan: ScanRow; title: string; reading: Reading; fromPhoto: boolean; krogerFirst: boolean }> = ({ scan, title, reading, fromPhoto, krogerFirst }) => {
  const known = sawProduct(reading);
  const always = known ? [] : FIELDS.filter(([name]) => name === "brand" || name === "product");
  const folded = FIELDS.filter((f) => !always.includes(f));
  const more = [reading.category, reading.other].filter(Boolean).join(" · ");
  const kroger = <button name="then" value="kroger" class={krogerFirst ? undefined : "quiet"}>Find it at Kroger</button>;
  const list = <button name="then" value="list" class={krogerFirst ? "quiet" : undefined}>Put on my list</button>;
  return (
    <section id="details">
      <h2>{title}</h2>
      <form method="post" action={`/scans/${scan.id}/details`} class="card stack">
        {known && (
          <div>
            <strong class="big">{fullName(reading)}</strong>
            {more && <small>{more}</small>}
          </div>
        )}
        {fromPhoto && reading.unsure && <p class="unsure"><Icon name="question" />{reading.unsure}</p>}
        {always.length > 0 && <div class="fields">{always.map((f) => <Field field={f} reading={reading} whole />)}</div>}
        <details class="confirm">
          <summary>{known ? "Fix something" : "Add flavor, size and more"}</summary>
          <div class="fields">
            {folded.map((f) => <Field field={f} reading={reading} whole={["brand", "product", "other"].includes(f[0])} />)}
          </div>
        </details>
        <div class="actions">{krogerFirst ? <>{kroger}{list}</> : <>{list}{kroger}</>}</div>
        <small>
          {fromPhoto && "Read by AI, so check it against the package. "}
          {scan.gtin ? "This is remembered for the next time you scan it." : "Without its barcode number, this can't be remembered for next time."}
        </small>
      </form>
    </section>
  );
};

/** A barcode's number as the AI or a person read it. gtin is null if it can't be right. */
export interface ReadNumber { digits: string; gtin: string | null; product: { name: string; size: string | null; image_url: string | null } | null }

const BarcodeNumber: FC<{ scan: ScanRow; number: ReadNumber }> = ({ scan, number: { digits, gtin, product } }) => (
  <section id="barcode">
    <h2>Barcode number</h2>
    <form method="post" action={`/scans/${scan.id}/barcode`} class="card stack">
      {gtin && product && (
        <div class="known">
          <Thumb src={product.image_url} name={product.name} />
          <p>This number is <strong>{[product.name, product.size].filter(Boolean).join(", ")}</strong>.</p>
        </div>
      )}
      {gtin && !product && <p>No database knows this number.</p>}
      {digits && !gtin && <p class="unsure"><Icon name="question" />At least one digit is missing or wrong.</p>}
      <label>
        Digits under the barcode
        <input name="code" value={digits} inputmode="numeric" autocomplete="off" maxlength={30} required />
        <small>{digits ? "These can be misread, so check each one against the picture." : "Type them in if you can read them."}</small>
      </label>
      <input type="hidden" name="shown" value={gtin ?? ""} />
      <button class={gtin ? undefined : "quiet"}>{gtin ? "It's right, use it" : "Look it up"}</button>
      {gtin && <small>Then it's treated as if the scanner had read it.</small>}
    </form>
  </section>
);

const SOURCE_NAMES: Record<string, string> = { "images.openfoodfacts.org": "Open Food Facts" };

/** Where an item's picture comes from, so that a wrong one can be judged. */
const PictureFrom: FC<{ item: KnownWell }> = ({ item }) => {
  const src = item.image_url;
  if (!src) return null;
  if (src === item.kroger_picture) return <small>Picture from Kroger</small>;
  if (src.startsWith("/")) return <small>Your picture</small>;
  const host = URL.canParse(src) ? new URL(src).host : "";
  return <small>Picture from {SOURCE_NAMES[host] ?? "UPCitemdb"}. It may show another size or an older package.</small>;
};

/** Takes or chooses a picture on the phone. With scripts it's one button, and public/app.js sends the picture once it's chosen. */
const AddPicture: FC<{ gtin: string; scan?: string; label?: string }> = ({ gtin, scan, label = "Add your own picture" }) => (
  <form method="post" action={`/items/${gtin}/photo`} enctype="multipart/form-data" class="stack add-picture">
    {scan && <input type="hidden" name="scan" value={scan} />}
    <label>
      <Icon name="camera" />
      {label}
      <input type="file" name="photo" accept="image/*" data-shrink="1000" data-send required />
    </label>
    <button class="quiet">Save picture</button>
  </form>
);

export const Identify: FC<{ scan: ScanRow; waiting: number; number: ReadNumber; canRead: boolean; krogerFirst: boolean; picker: PickerProps }> = ({ scan, waiting, number, canRead, krogerFirst, picker }) => {
  const picture = pictureOf(scan);
  const saved = scan.details ? (JSON.parse(scan.details) as Reading) : null;
  const read = readingOf(scan);
  const seen = read && sawProduct(read) ? read : null;
  const reading = scan.reading_state === "waiting";
  const fromPhoto = !saved && seen !== null;
  const named = !scan.photo_id && !saved;
  const askNumber = !scan.gtin && (scan.photo_id || scan.barcode_photo === 1);
  return (
    <div class="split">
      <div>
        <div class="card seen">
          {(picture || scan.barcode_photo === 1) && (
            <div class="photos">
              {picture && (
                <Zoom src={picture} name={knownName(scan)}>
                  <img class="photo" src={picture} alt={scan.photo_id ? "Photo from your scanner" : ""} />
                </Zoom>
              )}
              {scan.barcode_photo === 1 && (
                <Zoom src={`/scans/${scan.id}/barcode-photo`} name="the barcode">
                  <img class="photo" src={`/scans/${scan.id}/barcode-photo`} alt="The barcode that couldn't be read" />
                </Zoom>
              )}
            </div>
          )}
          <div>
            {scan.item_name && <strong>{scan.item_name}</strong>}
            {about(scan, scan.item_name) && <small>{about(scan, scan.item_name)}</small>}
            {!scan.photo_id && <PictureFrom item={scan} />}
            {scan.gtin
              ? <small>Barcode {scan.gtin}</small>
              : <small>No barcode could be read.</small>}
            {scan.detail && scan.gtin && <small>{scan.detail}</small>}
            {waiting > 1 && <p class="warn">Scanned {waiting} times. Picking a product adds {waiting}.</p>}
          </div>
          {!picture && scan.gtin && <AddPicture gtin={scan.gtin} scan={scan.id} />}
          {reading && <p class="waiting" data-reading={scan.photo_id}><span class="spinner" />Reading the photo. This takes a few seconds.</p>}
          {!reading && !seen && scan.reading_state && (
            <div>
              <p class="warn">{scan.reading_state === "done" ? "The AI saw no product in the photo" : "The photo couldn't be read"}, so type in what you see.</p>
              {scan.reading_problem && <small>{scan.reading_problem}</small>}
              {scan.reading_state === "stuck" && <small>It will be tried again by itself in about 5 minutes.</small>}
            </div>
          )}
          {!reading && scan.photo_id && canRead && (
            <Button action={`/scans/${scan.photo_id}/read`} label={scan.reading_state ? "Read the photo again" : "Read the photo"} kind="plain" />
          )}
        </div>
      </div>
      <div>
        {askNumber && <BarcodeNumber scan={scan} number={number} />}
        {/* When a database already named it, it only has to be picked. */}
        {named && <Picker {...picker} title="Find it at Kroger" />}
        <Details
          scan={scan}
          title={named ? "Not at Kroger?" : fromPhoto ? "What the photo says" : "What is it?"}
          reading={saved || !seen ? { ...detailsOf(scan), product: saved?.product || scan.database_name || "" } : seen}
          fromPhoto={fromPhoto}
          krogerFirst={krogerFirst && !named}
        />
        {/* The button above starts the search, so there is nothing to show before that. */}
        {!named && picker.query && <Picker {...picker} title="At Kroger" />}
        <Button action={`/scans/${scan.id}/dismiss`} label="Dismiss" hint="Dismiss, and don't buy this one" kind="plain" fields={{ flow: "next" }} />
      </div>
    </div>
  );
};

// ---- Shopping list ----

export interface ListRow extends Known { id: string; gtin: string | null; name: string; count: number }

/** Says up front how much of the list can't be ordered. */
const Missing: FC<{ sent: ListRow[]; store: HouseholdStore; stock: StockMap }> = ({ sent, store, stock }) => {
  const known = sent.filter((r) => r.product_id && stock.has(r.product_id));
  const n = known.filter((r) => availability(stock.get(r.product_id!), store.fulfillment).trouble).length;
  if (!n) return null;
  return (
    <p class="notice">
      {n === 1 ? "1 item" : `${n} items`} may be missing from your {store.fulfillment} order. Look for something else to
      buy instead when you review your cart.
    </p>
  );
};

export const List: FC<{
  sent: ListRow[]; elsewhere: ListRow[]; store: HouseholdStore | null; stock: StockMap;
}> = ({ sent, elsewhere, store, stock }) => (
  <div class="columns">
    <section>
      <h2>Sent to your Kroger cart</h2>
      {sent.length === 0 ? <p class="empty">Nothing sent since your last order.</p> : (
        <>
          {store && <Missing sent={sent} store={store} stock={stock} />}
          <ul class="rows">
            {sent.map((r) => {
              const inside = (
                <>
                  <strong>{r.name}</strong>
                  {about(r, r.name) && <small>{about(r, r.name)}</small>}
                  {store && r.product_id && <Stock stock={stock.get(r.product_id)} store={store} />}
                </>
              );
              return (
                <li>
                  <div class="item">
                    <Thumb src={r.image_url} name={r.name} />
                    {r.gtin ? <a class="grow cover" href={`/items/${r.gtin}`}>{inside}</a> : <span class="grow">{inside}</span>}
                    {r.count > 1 && <span class="count">× {r.count}</span>}
                  </div>
                </li>
              );
            })}
          </ul>
          <div class="actions">
            <a class="button" href="https://www.kroger.com/cart"><Icon name="cart" />Open Kroger cart</a>
            <Button action="/list/bought" label="I ordered these" kind="quiet" />
          </div>
          <p class="hint">This is what was sent, not what is in the cart now. Review and order in Kroger's app.</p>
          <p class="hint">
            {store
              ? <>Stock is for {store.fulfillment} at {store.name}, checked within the last half hour. <a href="/store">Change</a></>
              : <><a href="/store">Choose your store</a> to see what's in stock.</>}
          </p>
        </>
      )}
    </section>
    <section id="elsewhere">
      <h2>Buy somewhere else</h2>
      <form method="post" action="/list" class="inline">
        <input name="name" placeholder="Add something" aria-label="Add something" autocomplete="off" enterkeyhint="done" maxlength={200} required />
        <button><Icon name="plus" />Add</button>
      </form>
      {elsewhere.length > 0 ? (
        <ul class="rows">
          {elsewhere.map((r) => (
            <li class="item">
              <form method="post" action={`/list/${r.id}/bought`} class="grow">
                <button class="cover tick" title="Got it">
                  <span class="circle"><Icon name="check" /></span>
                  <span class="grow">
                    {r.name}
                    {about(r, r.name) && <small>{about(r, r.name)}</small>}
                  </span>
                  {r.count > 1 && <span class="count">× {r.count}</span>}
                </button>
              </form>
              {r.image_url && <Thumb src={r.image_url} name={r.name} />}
            </li>
          ))}
        </ul>
      ) : <p class="empty">Nothing here. Add a note above, or set an item to go on your own list.</p>}
      {elsewhere.length > 0 && <p class="hint">Tap something once you've got it.</p>}
    </section>
  </div>
);

// ---- Saved items ----

export interface ItemRow extends KnownWell {
  gtin: string;
  name: string | null;
  /** 1 if the name comes from a database, and not from the household. */
  database_named: number;
  buy_mode: "kroger" | "list";
  product_name: string | null;
  product_size: string | null;
}

/** About the item itself, not the product that was picked to replace it. */
const aboutScanned = (i: ItemRow) => about({ ...i, product_id: null, kroger_size: null }, i.name);

export const Items: FC<{ items: ItemRow[] }> = ({ items }) =>
  items.length === 0 ? <p class="empty">Items appear here after their first scan.</p> : (
    <>
      {items.length > 7 && (
        <input type="search" class="filter" data-filter="#items" placeholder="Find an item" aria-label="Find an item" hidden />
      )}
      <ul class="rows wide" id="items">
        {items.map((i) => (
          <li>
            <div class="item">
              <Thumb src={i.image_url} name={i.name} />
              <a class="grow cover" href={`/items/${i.gtin}`}>
                <strong>{i.name ?? `Barcode ${i.gtin}`}</strong>
                {i.name && aboutScanned(i) && <small>{aboutScanned(i)}</small>}
                {i.buy_mode === "list" ? <small>Goes on your own list</small>
                  : i.product_name
                    ? <small>{[i.product_name === i.name ? "Buys this at Kroger" : `Buys ${i.product_name}`, i.product_id !== i.kroger_id && i.product_size].filter(Boolean).join(", ")}</small>
                    : <span class="status warn"><Icon name="question" />No Kroger product yet</span>}
              </a>
              <Icon name="next" />
            </div>
          </li>
        ))}
      </ul>
      <p class="empty" data-none hidden>No item with that name.</p>
    </>
  );

export const EditItem: FC<{ item: ItemRow; stock: StockMap; picker: PickerProps }> = ({ item, stock, picker }) => {
  const details = detailsOf(item);
  const ownPicture = item.image_url?.startsWith("/");
  const toCart = item.buy_mode === "kroger";
  const bought = toCart ? item.product_name : item.name;
  return (
    <div class="split">
      <div>
        {item.image_url && (
          <div class="card seen">
            <Zoom src={item.image_url} name={item.name}><img class="photo" src={item.image_url} alt={item.name ?? ""} /></Zoom>
            <PictureFrom item={item} />
            {/* Kroger's pictures can be trusted. Others can be wrong or missing. */}
            {!item.kroger_picture && (
              <details class="confirm">
                <summary>{ownPicture ? "Change or remove it" : "Use your own picture"}</summary>
                <div class="actions">
                  <AddPicture gtin={item.gtin} label="Choose a picture" />
                  {ownPicture && <Button action={`/items/${item.gtin}/photo/remove`} label="Remove your picture" kind="plain" />}
                </div>
              </details>
            )}
          </div>
        )}
        {bought && (
          <section>
            <h2>What gets bought</h2>
            <div class="card item">
              <Thumb src={item.image_url} name={bought} />
              <div class="grow">
                <strong>{bought}</strong>
                {toCart
                  ? item.product_size && <small>{item.product_size}</small>
                  : <span class="status info"><Icon name="list" />Goes on your own list</span>}
                {toCart && picker.store && item.product_id && <Stock stock={stock.get(item.product_id)} store={picker.store} />}
              </div>
            </div>
          </section>
        )}
        <Picker {...picker} title={!toCart ? "Or buy it at Kroger" : item.product_name ? "Buy something else instead" : "Choose what to buy at Kroger"} />
      </div>
      <div>
        <section>
          <h2>About this item</h2>
          <form method="post" action={`/items/${item.gtin}`} class="card stack">
            <label>Name<input name="name" value={item.name ?? ""} maxlength={200} required /></label>
            <div class="fields">
              {FIELDS.filter(([name]) => ["variety", "size", "pack_count"].includes(name))
                .map((f) => <Field field={f} reading={details} whole={f[0] === "variety"} />)}
            </div>
            <fieldset>
              <legend>When it runs out</legend>
              <label class="choice">
                <input type="radio" name="buy_mode" value="kroger" checked={toCart} />
                <Icon name="cart" />Add it to my Kroger cart
              </label>
              <label class="choice">
                <input type="radio" name="buy_mode" value="list" checked={!toCart} />
                <Icon name="list" />Put it on my own list
              </label>
            </fieldset>
            <button>Save</button>
            <small>
              Barcode {item.gtin}
              {item.database_named === 1 && item.source === "openfoodfacts" && (
                <><br />Name from <a href="https://openfoodfacts.org">Open Food Facts</a>, under the Open Database License</>
              )}
            </small>
          </form>
          {!item.image_url && <AddPicture gtin={item.gtin} />}
        </section>
      </div>
    </div>
  );
};

// ---- When something is missing or broken ----

export const Lost: FC<{ children: Child }> = ({ children }) => (
  <div class="narrow card">
    <p>{children}</p>
    <a class="button" href="/">Go to your scans</a>
  </div>
);

// ---- Settings ----

const signal = (rssi: number) => (rssi >= -60 ? "Strong" : rssi >= -72 ? "OK" : "Weak");

export const Settings: FC<{
  scanners: Scanner[];
  kroger: KrogerState;
  store: HouseholdStore | null;
  ai: Ai;
  members: { id: string; email: string; name: string | null }[];
  me: string;
  clock: Clock;
}> = ({ scanners, kroger, store, ai, members, me, clock }) => (
  <div class="columns">
    <section>
      <h2>Kroger</h2>
      <div class="card">
        {kroger === "not_set_up" && <p>Kroger isn't available on this site yet.</p>}
        {kroger === "disconnected" && (
          <>
            <p>Not connected, so nothing can go into your cart.</p>
            <Button action="/kroger/connect" label="Connect Kroger" />
          </>
        )}
        {kroger === "reconnect" && (
          <>
            <span class="status bad"><Icon name="cross" />Signed out</span>
            <p>Kroger signed you out. Connect again to keep adding items.</p>
            <Button action="/kroger/connect" label="Connect Kroger" />
          </>
        )}
        {kroger === "connected" && (
          <>
            <span class="status good"><Icon name="check" />Connected</span>
            <p>Items your household scans go into this Kroger account's cart.</p>
            <Confirm label="Disconnect" question="Scans will stop going into your cart until you connect again." action="/kroger/disconnect" yes="Disconnect Kroger" />
          </>
        )}
      </div>
    </section>
    {kroger !== "not_set_up" && (
      <section>
        <h2>Your store</h2>
        <ul class="rows">
          <li>
            <a class="item" href="/store">
              <span class="thumb"><Icon name="store" /></span>
              <span class="grow">
                <strong>{store?.name ?? "Choose your store"}</strong>
                <small>{store ? `${store.address} · ${store.fulfillment === "pickup" ? "Pickup" : "Delivery"}` : "To see what's in stock there."}</small>
              </span>
              <Icon name="next" />
            </a>
          </li>
        </ul>
      </section>
    )}
    <section>
      <h2>Scanners</h2>
      {scanners.length > 0 && (
        <ul class="rows">
          {scanners.map((s) => (
            <li>
              <a class="item" href={`/scanners/${s.id}`}>
                <span class="thumb"><Icon name="scanner" /></span>
                <span class="grow">
                  <strong>{s.name}</strong>
                  <small>
                    <span class={isOnline(s) ? "dot on" : "dot"} />
                    {isOnline(s) ? "Online" : s.last_seen ? `Offline since ${clock.day(s.last_seen)}, ${clock.time(s.last_seen)}` : "Hasn't checked in yet"}
                  </small>
                </span>
                <Icon name="next" />
              </a>
            </li>
          ))}
        </ul>
      )}
      <Button action="/scanners/new" label="Add a scanner" icon="plus" kind={scanners.length > 0 ? "quiet" : undefined} />
    </section>
    <section>
      <h2>Photo reading</h2>
      <ul class="rows">
        <li>
          <a class="item" href="/settings/photos">
            <span class="thumb"><Icon name="camera" /></span>
            <span class="grow">
              <strong>{ai.readers.length ? ai.readers.map((n) => MODELS[n]!.label).join(", then ") : "Off"}</strong>
              {ai.saved.Claude?.problem
                ? <span class="status bad"><Icon name="cross" />{ai.saved.Claude.problem}</span>
                : <small>Choose the AI that names unknown items, and add a key.</small>}
            </span>
            <Icon name="next" />
          </a>
        </li>
      </ul>
    </section>
    <section>
      <h2>Household</h2>
      <ul class="rows">
        {members.map((m) => (
          <li>
            <div class="item">
              <Thumb src={null} name={m.name ?? m.email} />
              <div class="grow">
                <strong>{m.name ?? m.email}{m.id === me && " (you)"}</strong>
                {m.name && <small>{m.email}</small>}
              </div>
            </div>
            {members.length > 1 && (m.id === me
              ? <Confirm label="Leave" question="You'll start over with an empty household. The scans and scanners stay here. A Kroger account or AI key that you added leaves with you." action={`/household/${m.id}/remove`} yes="Leave household" />
              : <Confirm label="Remove" question={`${m.name ?? m.email} will no longer see your scans or add to your cart.`} action={`/household/${m.id}/remove`} yes="Remove" />)}
          </li>
        ))}
      </ul>
      <Button action="/household/invite" label="Invite someone" icon="plus" kind="quiet" />
      <p class="hint">Everyone here shares the same scanners, lists and Kroger cart.</p>
    </section>
    <section>
      <h2>Your account</h2>
      <div class="actions">
        <Button action="/auth/logout" label="Sign out" kind="quiet" />
        <a class="button plain" href="/account/delete">Delete account</a>
      </div>
    </section>
  </div>
);

const KeyForm: FC<{ label: string }> = ({ label }) => (
  <form method="post" action="/settings/photos/claude" class="stack">
    <label>
      {label}
      <input type="password" name="key" placeholder="sk-ant-..." autocomplete="off" autocapitalize="off" spellcheck={false} maxlength={400} required />
      <small>It's checked with Anthropic, then stored encrypted. It's never shown again.</small>
    </label>
    <button>Save key</button>
  </form>
);

export const PhotoReading: FC<{ ai: Ai }> = ({ ai }) => {
  const [first, backup] = ai.readers;
  const key = ai.saved.Claude;
  const models = Object.entries(MODELS).map(([name, m]) => ({ name, ...m, ready: isReady(ai, m) }));
  return (
    <div class="columns">
      <section>
        <h2>Which AI reads photos</h2>
        <form method="post" action="/settings/photos" class="card stack">
          <fieldset>
            <legend>First choice</legend>
            {models.map((m) => (
              <label class="choice">
                <input type="radio" name="first" value={m.name} checked={m.name === first} disabled={!m.ready} required />
                <span class="grow">
                  {m.label}
                  <small>
                    {m.company === "Cloudflare" ? "Free, up to a daily limit" : `About ${m.thousand} for 1,000 photos`}
                    {!m.ready && (m.company === "Cloudflare" ? " · Not available on this site" : ` · Needs a ${m.company} key`)}
                  </small>
                </span>
              </label>
            ))}
            <label class="choice">
              <input type="radio" name="first" value="off" checked={!first} />
              <span class="grow">Off<small>You type in what unknown items are.</small></span>
            </label>
          </fieldset>
          <label>
            Backup
            <select name="backup">
              <option value="">None</option>
              {models.filter((m) => m.ready).map((m) => <option value={m.name} selected={m.name === backup}>{m.label}</option>)}
            </select>
            <small>Used when the first one fails or sees no product.</small>
          </label>
          <button>Save</button>
        </form>
      </section>
      <section id="claude">
        <h2>Claude key</h2>
        <div class="card">
          {key ? (
            <>
              {key.problem
                ? <span class="status bad"><Icon name="cross" />{key.problem}</span>
                : <span class="status good"><Icon name="check" />Added</span>}
              <p>Your key ends in {key.ending}.</p>
              <details class="confirm">
                <summary>Replace key</summary>
                <div><KeyForm label="New API key" /></div>
              </details>
              <Confirm label="Remove key" question="Claude will stop reading your photos. The key itself stays valid until you delete it at Anthropic." action="/settings/photos/claude/remove" yes="Remove key" />
            </>
          ) : (
            <>
              <p>
                To use a Claude model, make an API key at{" "}
                <a href="https://platform.claude.com/settings/keys" target="_blank" rel="noreferrer">platform.claude.com</a> and paste it here.
              </p>
              <KeyForm label="API key" />
            </>
          )}
        </div>
        <p class="hint">
          Anthropic bills you for what it reads, apart from any Claude subscription, and the account needs credits
          first. The key is used only for your household's photos.
        </p>
      </section>
    </div>
  );
};

export const StorePage: FC<{
  store: HouseholdStore | null; zip: string; results: KrogerStore[]; error?: string;
}> = ({ store, zip, results, error }) => (
  <div class="columns">
    {store && (
      <section>
        <h2>{store.name}</h2>
        <form method="post" action="/store/fulfillment" class="card stack">
          <p>{store.address}</p>
          <fieldset>
            <legend>How you get your groceries</legend>
            <label class="choice"><input type="radio" name="how" value="pickup" checked={store.fulfillment === "pickup"} />Pickup</label>
            <label class="choice"><input type="radio" name="how" value="delivery" checked={store.fulfillment === "delivery"} />Delivery</label>
          </fieldset>
          <button>Save</button>
        </form>
        <p class="hint">
          This doesn't change the store in your Kroger account. Kroger doesn't let this site see or set that, so check
          that it's the same one when you order.
        </p>
      </section>
    )}
    <section>
      <h2>{store ? "Use another store" : "Find your store"}</h2>
      <form method="get" action="/store" class="inline" role="search">
        <input name="zip" value={zip} inputmode="numeric" autocomplete="postal-code" maxlength={5} placeholder="ZIP code" aria-label="ZIP code" enterkeyhint="search" required />
        <button class="quiet"><Icon name="search" />Search</button>
      </form>
      {error && <p class="notice" role="status">{error}</p>}
      {zip && !error && results.length === 0 && <p class="empty">No store within 25 miles.</p>}
      {results.length > 0 && (
        <ul class="rows">
          {results.map((s) => (
            <li>
              <form method="post" action="/store">
                <input type="hidden" name="id" value={s.id} />
                <input type="hidden" name="name" value={s.name} />
                <input type="hidden" name="address" value={s.address} />
                <button class="item">
                  <span class="grow"><strong>{s.name}</strong><small>{s.address}</small></span>
                  <span class="pick">Choose</span>
                </button>
              </form>
            </li>
          ))}
        </ul>
      )}
      <p class="hint">Stores of every Kroger-owned chain are listed.</p>
    </section>
  </div>
);

/** A few sensible steps, plus whatever is saved now if it isn't one of them. */
const Steps: FC<{ name: string; value: number; steps: number[]; show: (n: number) => string }> = (p) => (
  <select name={p.name}>
    {[...new Set([...p.steps, p.value])].sort((a, b) => a - b).map((n) => (
      <option value={n} selected={n === p.value}>{p.show(n)}</option>
    ))}
  </select>
);

const PHOTO_START_LABELS: Record<PhotoStart, string> = {
  auto: "Automatically",
  shake: "After I shake it 3 times",
  hold: "When it's held in a hand",
  button: "Only with the button",
};

const seconds = (n: number) => (n === 1 ? "1 second" : `${n} seconds`);

const FirmwareStatus: FC<{ sent: string | null }> = ({ sent }) => {
  const { version, status, outdated } = describeFirmware(sent);
  return <>{status && <>{outdated ? <strong>{status}</strong> : status}<br /></>}<small>{version}</small></>;
};

export const EditScanner: FC<{ scanner: Scanner; clock: Clock }> = ({ scanner: s, clock }) => (
  <div class="split">
    <form method="post" action={`/scanners/${s.id}`} class="card stack">
      <label>Name<input name="name" value={s.name} maxlength={60} required /></label>
      <label>
        Ignore the same item for
        <Steps name="cooldown_s" value={s.settings.cooldown_s} steps={[5, 10, 15, 30, 60]} show={seconds} />
        <small>So one item held up a little long isn't bought twice.</small>
      </label>
      <label>
        Notice items closer than
        <Steps name="present_mm" value={s.settings.present_mm} steps={[60, 80, 100, 120, 150, 200, 300]} show={(n) => `${n / 10} cm (${(n / 25.4).toFixed(1)} in)`} />
        <small>Lower it if the scanner reacts to things in the can.</small>
      </label>
      <label>
        When no barcode can be read, take a photo
        <select name="photo_start">
          {PHOTO_STARTS.map((p) => (
            <option value={p} selected={p === s.settings.photo_start}>{PHOTO_START_LABELS[p]}</option>
          ))}
        </select>
        <small>The scanner's photo button works in every case. The first three need the distance sensor.</small>
      </label>
      <label>
        If automatic or held in a hand, wait
        <Steps name="photo_after_ms" value={s.settings.photo_after_ms} steps={[1000, 2000, 3000, 5000, 8000]} show={(n) => seconds(n / 1000)} />
        <small>At least 6 seconds on a scanner that reads barcodes with its camera, and at least 3 if held in a hand.</small>
      </label>
      <label>
        Time to turn an unknown item around
        <Steps name="turn_ms" value={s.settings.turn_ms} steps={[3000, 4000, 5000, 7000, 10000]} show={(n) => seconds(n / 1000)} />
        <small>The lights count down, then it takes a photo of the front.</small>
      </label>
      <label class="switch">Beep<input type="checkbox" name="sound" checked={s.settings.sound} /></label>
      <button>Save</button>
      <small>The scanner picks up changes within 5 minutes.</small>
    </form>
    <div>
      <section>
        <h2>Right now</h2>
        <dl class="card">
          <dt>Last seen</dt><dd>{s.last_seen ? `${clock.day(s.last_seen)}, ${clock.time(s.last_seen)}` : "Never"}</dd>
          <dt>Wi-Fi</dt><dd>{s.rssi === null ? "Unknown" : `${signal(s.rssi)} (${s.rssi} dBm)`}</dd>
          <dt>Waiting to send</dt><dd>{s.queue_length ?? 0}</dd>
          <dt>Firmware</dt><dd><FirmwareStatus sent={s.firmware} /></dd>
        </dl>
      </section>
      <Confirm label="Remove this scanner" question="It stops working right away. To use it again, pair it with a new code." action={`/scanners/${s.id}/remove`} yes="Remove scanner" />
    </div>
  </div>
);

export const scannerLead = (s: Scanner) => (
  <><span class={isOnline(s) ? "dot on" : "dot"} />{isOnline(s) ? "Online" : s.last_seen ? "Offline" : "Hasn't checked in yet"}</>
);

export const PairingCode: FC<{ code: string; minutes: number; scanners: number }> = ({ code, minutes, scanners }) => (
  <div class="narrow">
    <form id="wifi" class="card stack" data-code={code} autocomplete="off" hidden>
      <p>Plug in the scanner. A new one blinks blue. If yours doesn't, hold its BOOT button for 3 seconds.</p>
      <label>Your Wi-Fi network<input name="ssid" maxlength={32} required autocapitalize="none" autocorrect="off" spellcheck={false} /></label>
      <label>
        Wi-Fi password
        <input name="password" maxlength={63} autocapitalize="none" autocorrect="off" spellcheck={false} />
        <small>It stays on this phone, and goes to the scanner in a QR code. This website never gets it.</small>
      </label>
      <button>Show QR code</button>
    </form>
    <div id="show-scanner" class="card ticket" hidden>
      <canvas id="qr" role="img" aria-label="QR code for the scanner" />
      <strong>Hold this up to the scanner's camera</strong>
      <small>About 8 inches (20 cm) away. It beeps when it has read the code.</small>
      <small>Amber lights and a doorbell sound mean it couldn't connect. Check the Wi-Fi name and password, then show it the new code.</small>
      <button type="button" id="edit-wifi" class="button quiet">Change Wi-Fi details</button>
    </div>
    <p class="waiting" data-paired={String(scanners)} hidden><span class="spinner" />Waiting for your scanner. This page moves on by itself.</p>
    <details id="by-hand" class="confirm" open>
      <summary>Type a code instead</summary>
      <div class="narrow">
        <div class="card ticket">
          <p class="code">{code}</p>
          <small>Works once, within {minutes} minutes</small>
        </div>
        <ol class="steps">
          <li><span class="mark">1</span><div class="grow"><strong>Plug in the scanner</strong><small>A new one blinks blue. If yours doesn't, hold its BOOT button for 3 seconds.</small></div></li>
          <li><span class="mark">2</span><div class="grow"><strong>Join its Wi-Fi on your phone</strong><small>The network is called Kitchen Scanner. A setup page opens. If it doesn't, go to http://192.168.4.1</small></div></li>
          <li><span class="mark">3</span><div class="grow"><strong>Choose your home Wi-Fi</strong><small>Enter its password and the code above.</small></div></li>
        </ol>
      </div>
    </details>
    <a class="button quiet" href="/settings">Cancel</a>
    <script type="module" src="/pair.js" />
  </div>
);

export const InviteLink: FC<{ link: string }> = ({ link }) => (
  <div class="narrow">
    <div class="card stack">
      <label>Invite link<input id="invite" readonly value={link} /></label>
      <button type="button" data-share="#invite" hidden>Share link</button>
      <small>It works once, within 7 days. Whoever opens it can see your scans and add to your Kroger cart, so send it only to them.</small>
    </div>
    <a class="button quiet" href="/settings">Done</a>
  </div>
);

export const Join: FC<{ token: string; from: string; blocked: boolean }> = ({ token, from, blocked }) => (
  <div class="narrow card">
    {blocked ? (
      <p>
        Your account already has its own scans, scanner, Kroger connection or members, and joining {from} would leave
        those behind. To join, use a different Google account, or delete this one in <a href="/settings">Settings</a> first.
      </p>
    ) : (
      <>
        <p>{from} invited you to share their household's scanners, lists and Kroger cart.</p>
        <Button action={`/join/${token}`} label="Join" />
      </>
    )}
  </div>
);

export const DeleteAccount: FC<{ last: boolean }> = ({ last }) => (
  <div class="narrow card">
    <p>
      {last
        ? "This deletes your account and everything in it: scans, photos, lists, scanners and the Kroger connection. It can't be undone."
        : "This deletes your account. The household and its data stay with the other members. It can't be undone."}
    </p>
    <div class="actions">
      <Button action="/account/delete" label="Delete my account" kind="danger" />
      <a class="button quiet" href="/settings">Keep it</a>
    </div>
  </div>
);

// ---- Signing in ----

/** A carton dropping past the scanner into the can. Colours come from style.css. */
const Drawing: FC = () => (
  <svg class="drawing" viewBox="0 0 320 300" aria-hidden="true">
    <path class="wall" d="M0 0h320v248H0z" />
    <path class="floor" d="M0 248h320v52H0z" />
    <path class="shade" d="M76 262h196l24 14H100z" />
    <path class="beam" d="M160 58L92 150h136z" />
    <g class="carton">
      <path class="c1" d="M126 92l12-20h40l12 20v66h-64z" />
      <path class="c2" d="M174 92l4-20 12 20v66h-16z" />
      <path class="c3" d="M138 62h40v10h-40z" />
      <path class="ink" d="M134 116h3v24h-3zM139 116h1v24h-1zM142 116h4v24h-4zM148 116h1v24h-1zM151 116h3v24h-3zM156 116h1v24h-1zM159 116h4v24h-4zM165 116h2v24h-2z" />
      <path class="laser" d="M130 127h41v2h-41z" />
    </g>
    <path class="can1" d="M92 160h136l-12 108H104z" />
    <path class="can2" d="M188 160h40l-12 108h-34z" />
    <path class="can3" d="M84 152h152v14H84z" />
    <path class="ink" d="M126 20h68a6 6 0 0 1 6 6v24a6 6 0 0 1-6 6h-68a6 6 0 0 1-6-6V26a6 6 0 0 1 6-6z" />
    <path class="laser" d="M138 46h44v5h-44z" />
    <circle class="light" cx="186" cy="32" r="4" />
  </svg>
);

export const SignIn: FC<{ google: boolean; dev: boolean; failed: boolean; refused: boolean }> = (p) => (
  <div class="signin">
    <Drawing />
    <div class="stack">
      {p.failed && <p class="notice" role="status">Google sign-in didn't finish. Please try again.</p>}
      {p.refused && <p class="notice" role="status">This is a private site, and that Google account isn't on its list.</p>}
      {p.google && <Button action="/auth/google" label="Continue with Google" />}
      {p.google && <p class="hint">New here? This creates your account.</p>}
      {p.dev && (
        <form method="post" action="/auth/dev" class="inline">
          <input type="email" name="email" placeholder="Any email, for testing" aria-label="Test email" required />
          <button class="quiet">Test sign-in</button>
        </form>
      )}
      {!p.google && !p.dev && <p class="notice">Sign-in isn't set up yet. See docs/setup.md, step 3.</p>}
    </div>
  </div>
);
