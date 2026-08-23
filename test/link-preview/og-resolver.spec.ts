import { parseOpenGraph } from "../../src/link-preview/resolvers/og-resolver";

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
