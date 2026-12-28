import { expect, test } from "vitest";
import vectors from "../../shared/barcode-vectors.tsv?raw";
import { isStoreWeighed, krogerId, parseBarcode } from "../src/barcode";

const cases = vectors
  .split("\n")
  .filter((l) => l && !l.startsWith("#"))
  .map((l) => l.split("\t") as [string, string]);

test.each(cases)("%s becomes %s", (raw, expected) => {
  expect(parseBarcode(raw) ?? "-").toBe(expected);
});

test("Kroger ID drops the check digit and pads to 13", () => {
  expect(krogerId("0011110417008")).toBe("0001111041700");
});

test("store-weighed labels are recognised", () => {
  expect(isStoreWeighed("0212345678901")).toBe(true);
  expect(isStoreWeighed("2012345678900")).toBe(true);
  expect(isStoreWeighed("0011110417008")).toBe(false);
});
