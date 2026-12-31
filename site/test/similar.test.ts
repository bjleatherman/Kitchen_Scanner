import { expect, test } from "vitest";
import { cleanReading } from "../src/photo-reader";
import { looser } from "../src/similar";

test("a known item is searched for with less and less of what is known", () => {
  const beans = cleanReading({ brand: "Bush's Best", product: "Black Beans", variety: "Low Sodium", size: "15 oz", category: "canned beans" });
  expect(looser("Bush's Best Black Beans Low Sodium", beans)).toEqual([
    "Bush's Best Black Beans", "Black Beans Low Sodium", "Black Beans", "canned beans",
  ]);
});

test("a typed name loses its size, then its first words", () => {
  expect(looser("Acme Organic Crunchy Peanut Butter 16 oz (454 g)", null)).toEqual([
    "Acme Organic Crunchy Peanut Butter", "Crunchy Peanut Butter", "Peanut Butter", "Butter",
  ]);
  expect(looser("Black Beans, Low Sodium, 12 pack", null).slice(0, 2)).toEqual(["Black Beans, Low Sodium", "Black Beans"]);
});

test("nothing is asked twice, and nothing too short is asked at all", () => {
  expect(looser("beans", null)).toEqual([]);
  expect(looser("Milk 2 L", null)).toEqual(["Milk"]);
  expect(looser("7 ab", null)).toEqual([]);
});
