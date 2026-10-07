describe("link preview config", () => {
  const original = { ...process.env };

  afterEach(() => {
    process.env = { ...original };
    jest.resetModules();
  });

  function load(env: Record<string, string>) {
    process.env = { ...original, ...env };
    jest.resetModules();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("../../src/link-preview/link-preview.config") as Record<
      string,
      unknown
    >;
  }

  it("uses the documented defaults", () => {
    const config = load({});
    expect(config["MAX_HTML_BYTES"]).toBe(524288);
    expect(config["TIMEOUT_MS"]).toBe(5000);
    expect(config["LINK_PREVIEW_ENABLED"]).toBe(true);
  });

  it("reads a valid override", () => {
    expect(
      load({ LINK_PREVIEW_MAX_HTML_BYTES: "1024" })["MAX_HTML_BYTES"],
    ).toBe(1024);
  });

  /**
   * The byte caps are the only thing standing between this service and an
   * attacker-controlled response read into memory unbounded, and the cap is
   * enforced with `total > maxBytes` — always false against NaN. A typo has to
   * stop the process, not silently remove the limit.
   */
  it.each(["5mb", "bogus", "0", "-1", "1.5"])(
    "refuses to start on %s",
    (value) => {
      expect(() => load({ LINK_PREVIEW_MAX_IMAGE_BYTES: value })).toThrow(
        /must be a positive integer/,
      );
    },
  );

  it("can be turned off", () => {
    expect(
      load({ LINK_PREVIEW_ENABLED: "false" })["LINK_PREVIEW_ENABLED"],
    ).toBe(false);
  });
});
