// Moves pictures in and out of the database as text. D1 otherwise sends each byte as a number in a
// list, which for one photo can take longer than the 10 ms of computing a free request may use.

// In every browser and in Workers, but not yet in the types.
type Hex = { toHex(): string; toBase64(): string };
const bytes = Uint8Array as unknown as { fromHex(text: string): Uint8Array<ArrayBuffer> };

/** The value for a `unhex(?)` in a query. */
export const toHex = (jpeg: Uint8Array) => (jpeg as unknown as Hex).toHex();
/** Reads a column that the query wrapped in `hex()`. */
export const fromHex = (text: string) => bytes.fromHex(text);
export const base64 = (jpeg: Uint8Array) => (jpeg as unknown as Hex).toBase64();
