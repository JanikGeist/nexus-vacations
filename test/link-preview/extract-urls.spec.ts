import {
  extractFirstUrl,
  normaliseUrl,
} from "../../src/link-preview/extract-urls";

describe("extractFirstUrl", () => {
  it("finds a bare URL", () => {
    expect(extractFirstUrl("https://example.com/a")).toBe(
      "https://example.com/a",
    );
  });

  it("finds a URL inside a sentence", () => {
    expect(extractFirstUrl("look at https://example.com/a it is nice")).toBe(
      "https://example.com/a",
    );
  });

  /** "…/a." is a sentence, not a path segment. */
  it.each([".", ",", "!", "?", ")", "]", ":"])(
    "drops a trailing %s",
    (punctuation) => {
      expect(extractFirstUrl(`see https://example.com/a${punctuation}`)).toBe(
        "https://example.com/a",
      );
    },
  );

  /**
   * A Wikipedia disambiguation page is a plausible thing to paste into a trip
   * thread, and eating its closing bracket turns the link into a 404.
   */
  it.each([
    "https://en.wikipedia.org/wiki/Lisbon_(disambiguation)",
    "https://example.test/a_(b)_c",
    "https://example.test/x[1]",
  ])("keeps a bracket the URL itself opened: %s", (url) => {
    expect(extractFirstUrl(`see ${url}`)).toBe(url);
  });

  it("still drops a bracket the URL did not open", () => {
    expect(extractFirstUrl("(see https://example.test/a)")).toBe(
      "https://example.test/a",
    );
  });

  it("drops punctuation stacked after a balanced bracket", () => {
    expect(
      extractFirstUrl("see https://en.wikipedia.org/wiki/Lisbon_(x)."),
    ).toBe("https://en.wikipedia.org/wiki/Lisbon_(x)");
  });

  it("takes only the first of several links", () => {
    expect(
      extractFirstUrl("https://one.example/a and https://two.example/b"),
    ).toBe("https://one.example/a");
  });

  it("returns null when there is no link", () => {
    expect(extractFirstUrl("no links here")).toBeNull();
  });

  it("ignores schemes it will not fetch", () => {
    expect(extractFirstUrl("file:///etc/passwd")).toBeNull();
  });

  it("keeps the query, which is often the whole link", () => {
    expect(extractFirstUrl("https://www.youtube.com/watch?v=abc123")).toBe(
      "https://www.youtube.com/watch?v=abc123",
    );
  });
});

describe("normaliseUrl", () => {
  it("lowercases the scheme and host but not the path", () => {
    expect(normaliseUrl("HTTPS://Example.COM/Path")).toBe(
      "https://example.com/Path",
    );
  });

  /** The fragment never reaches the server, so it cannot change the preview. */
  it("drops the fragment", () => {
    expect(normaliseUrl("https://example.com/a#section")).toBe(
      "https://example.com/a",
    );
  });

  it("rejects a URL longer than the column", () => {
    expect(normaliseUrl(`https://example.com/${"x".repeat(3000)}`)).toBeNull();
  });

  it("rejects nonsense", () => {
    expect(normaliseUrl("not a url")).toBeNull();
  });
});
