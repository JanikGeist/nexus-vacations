import {
  ogResolver,
  parseOpenGraph,
} from "../../src/link-preview/resolvers/og-resolver";
import * as safeFetchModule from "../../src/link-preview/safe-fetch";

jest.mock("../../src/link-preview/safe-fetch", () => {
  const actual = jest.requireActual("../../src/link-preview/safe-fetch");
  return { ...actual, safeFetch: jest.fn() };
});

const safeFetch = safeFetchModule.safeFetch as jest.MockedFunction<
  typeof safeFetchModule.safeFetch
>;

const BASE = "https://www.airbnb.com/rooms/12345";

describe("parseOpenGraph", () => {
  it("reads the Open Graph tags", () => {
    const preview = parseOpenGraph(
      `<html><head>
        <meta property="og:site_name" content="Airbnb">
        <meta property="og:title" content="Cliffside villa in Praiano">
        <meta property="og:description" content="Sleeps 6. Sea view.">
        <meta property="og:image" content="https://cdn.example/villa.jpg">
      </head></html>`,
      BASE,
    );

    expect(preview).toEqual({
      siteName: "Airbnb",
      title: "Cliffside villa in Praiano",
      description: "Sleeps 6. Sea view.",
      imageUrl: "https://cdn.example/villa.jpg",
    });
  });

  it("falls back to twitter tags, then to <title>", () => {
    const preview = parseOpenGraph(
      `<html><head>
        <title>A travel blog post</title>
        <meta name="twitter:image" content="https://cdn.example/post.png">
      </head></html>`,
      "https://blog.example/post",
    );

    expect(preview?.title).toBe("A travel blog post");
    expect(preview?.imageUrl).toBe("https://cdn.example/post.png");
    // No og:site_name, so the host stands in — minus the www nobody wants to see.
    expect(preview?.siteName).toBe("blog.example");
  });

  it("resolves a relative image against the page it came from", () => {
    const preview = parseOpenGraph(
      `<meta property="og:title" content="X">
       <meta property="og:image" content="/static/hero.jpg">`,
      BASE,
    );

    expect(preview?.imageUrl).toBe("https://www.airbnb.com/static/hero.jpg");
  });

  it("handles a protocol-relative image", () => {
    const preview = parseOpenGraph(
      `<meta property="og:title" content="X">
       <meta property="og:image" content="//cdn.example/hero.jpg">`,
      BASE,
    );

    expect(preview?.imageUrl).toBe("https://cdn.example/hero.jpg");
  });

  it("decodes entities so the card does not read as broken", () => {
    const preview = parseOpenGraph(
      `<meta property="og:title" content="Bed &amp; Breakfast &#8212; Sicily">`,
      BASE,
    );

    expect(preview?.title).toBe("Bed & Breakfast — Sicily");
  });

  it("accepts single-quoted and unquoted attributes", () => {
    const preview = parseOpenGraph(
      `<meta property='og:title' content='Quoted oddly'>
       <meta property=og:image content=https://cdn.example/a.png>`,
      BASE,
    );

    expect(preview?.title).toBe("Quoted oddly");
    expect(preview?.imageUrl).toBe("https://cdn.example/a.png");
  });

  it("takes the first og:image when a page lists several sizes", () => {
    const preview = parseOpenGraph(
      `<meta property="og:image" content="https://cdn.example/large.jpg">
       <meta property="og:image" content="https://cdn.example/small.jpg">`,
      BASE,
    );

    expect(preview?.imageUrl).toBe("https://cdn.example/large.jpg");
  });

  /**
   * The parser is fed hostile HTML by design, so its cost has to be bounded.
   * The unbounded version of these regexes took minutes on inputs this size
   * and took the whole service down with it.
   */
  it("parses a hostile document in a sensible time", () => {
    for (const html of [
      `<meta ${"x".repeat(524000)}>`,
      "<title>".repeat(75000),
      `<meta ${'a="'.repeat(130000)}>`,
    ]) {
      const started = Date.now();
      parseOpenGraph(html, BASE);
      expect(Date.now() - started).toBeLessThan(1000);
    }
  });

  /** Tags live in <head>; the body is only ever cost on a hostile page. */
  it("ignores meta tags in the body", () => {
    const preview = parseOpenGraph(
      `<html><head><meta property="og:title" content="Real"></head>
       <body><meta property="og:title" content="Injected"></body></html>`,
      BASE,
    );

    expect(preview?.title).toBe("Real");
  });

  /** A card showing nothing but a hostname is worse than no card. */
  it("returns null when there is neither a title nor an image", () => {
    expect(parseOpenGraph("<html><head></head></html>", BASE)).toBeNull();
  });

  it("ignores a javascript: image", () => {
    const preview = parseOpenGraph(
      `<meta property="og:title" content="X">
       <meta property="og:image" content="javascript:alert(1)">`,
      BASE,
    );

    expect(preview?.imageUrl).toBeUndefined();
  });
});

describe("ogResolver character encodings", () => {
  beforeEach(() => safeFetch.mockReset());

  /**
   * Older European hotel and restaurant sites — exactly the kind of link a
   * trip thread collects — still serve Latin-1. Decoding those as UTF-8 turns
   * "Café Santé" into replacement characters.
   */
  it("honours a charset declared in the Content-Type header", async () => {
    safeFetch.mockResolvedValue({
      url: "https://hotel.test/",
      contentType: 'text/html; charset="iso-8859-1"',
      body: Buffer.from(
        `<meta property="og:title" content="Café Santé">`,
        "latin1",
      ),
    });

    const preview = await ogResolver.resolve(new URL("https://hotel.test/"));

    expect(preview?.title).toBe("Café Santé");
  });

  it("falls back to a charset declared in the markup", async () => {
    safeFetch.mockResolvedValue({
      url: "https://hotel.test/",
      contentType: "text/html",
      body: Buffer.from(
        `<meta charset="windows-1252"><meta property="og:title" content="Café Santé">`,
        "latin1",
      ),
    });

    const preview = await ogResolver.resolve(new URL("https://hotel.test/"));

    expect(preview?.title).toBe("Café Santé");
  });

  it("reads a UTF-8 page as UTF-8", async () => {
    safeFetch.mockResolvedValue({
      url: "https://hotel.test/",
      contentType: "text/html; charset=utf-8",
      body: Buffer.from(
        `<meta property="og:title" content="Café Santé 🌅">`,
        "utf8",
      ),
    });

    const preview = await ogResolver.resolve(new URL("https://hotel.test/"));

    expect(preview?.title).toBe("Café Santé 🌅");
  });

  it("ignores a response that is not HTML", async () => {
    safeFetch.mockResolvedValue({
      url: "https://hotel.test/x.pdf",
      contentType: "application/pdf",
      body: Buffer.from("%PDF-1.4"),
    });

    expect(
      await ogResolver.resolve(new URL("https://hotel.test/x.pdf")),
    ).toBeNull();
  });
});
