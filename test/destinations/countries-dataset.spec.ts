import {
  KNOWN_UNMAPPED,
  computeCountries,
} from "../../scripts/build-countries";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const committed = require("../../src/destinations/countries.generated.json");

/**
 * Guards the one hand-maintained allow-list in the whole destinations
 * pipeline: which topojson boundaries have no ISO 3166-1 counterpart (see
 * scripts/build-countries.ts). If a future `world-atlas` or `world-countries`
 * bump changes that set — a disputed territory gets a code, or a new one
 * appears — this fails loudly instead of silently changing which pins
 * resolve to a country.
 */
describe("country dataset generation", () => {
  it("unmaps exactly the known set of ISO-less boundaries", () => {
    const { unmapped } = computeCountries();
    expect(new Set(unmapped)).toEqual(KNOWN_UNMAPPED);
  });

  it("matches the committed dataset (regenerate with `npm run build:countries` if this fails)", () => {
    const { out } = computeCountries();
    expect(out).toEqual(committed);
  });
});
