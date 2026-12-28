// Must behave the same as firmware/lib/core/src/barcode.cpp.
// Both are tested against shared/barcode-vectors.tsv.

function checkDigitOk(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const d = digits.charCodeAt(digits.length - 1 - i) - 48;
    sum += i % 2 === 0 ? d : d * 3;
  }
  return sum % 10 === 0;
}

/** Expands an 8-digit UPC-E code to UPC-A. The check digit stays the same. */
function expandUpcE(e: string): string {
  const s = e[0]!;
  const d = e.slice(1, 7);
  const check = e[7]!;
  const last = d[5]!;
  if (last <= "2") return s + d.slice(0, 2) + last + "0000" + d.slice(2, 5) + check;
  if (last === "3") return s + d.slice(0, 3) + "00000" + d.slice(3, 5) + check;
  if (last === "4") return s + d.slice(0, 4) + "00000" + d[4] + check;
  return s + d.slice(0, 5) + "0000" + last + check;
}

/** Turns scanner text into the standard barcode, or null if it is not a product code. */
export function parseBarcode(raw: string): string | null {
  const text = raw.trim();
  let digits: string | undefined;
  if (/^\d+$/.test(text) && [8, 12, 13, 14].includes(text.length)) {
    digits = text;
  } else {
    digits =
      text.match(/^https?:\/\/[^?#]*?\/01\/(\d{14}|\d{13}|\d{12}|\d{8})(?![0-9A-Za-z])/i)?.[1] ??
      text.match(/^(?:\(01\)|01)(\d{14})/)?.[1];
  }
  if (!digits) return null;
  if (digits.length === 8 && digits[0]! <= "1") {
    const expanded = expandUpcE(digits);
    if (checkDigitOk(expanded)) digits = expanded;
  }
  if (!checkDigitOk(digits) || /^0+$/.test(digits)) return null;
  if (digits.length === 14) return digits[0] === "0" ? digits.slice(1) : digits;
  return digits.padStart(13, "0");
}

/**
 * Kroger's ID is the barcode without its check digit, padded to 13.
 * UNCONFIRMED: this rule comes from an open-source project. Test it on real packages.
 */
export function krogerId(gtin: string): string {
  return gtin.slice(0, -1).padStart(13, "0");
}

/** Meat, deli and produce labels printed by a store's scale. No product database knows them. */
export function isStoreWeighed(gtin: string): boolean {
  return gtin.length === 13 && (gtin.startsWith("2") || gtin.startsWith("02"));
}
