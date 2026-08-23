import {
  parseOEmbed,
  youtubeResolver,
} from "../../src/link-preview/resolvers/youtube-resolver";

describe("youtubeResolver.matches", () => {
  it.each([
    "https://www.youtube.com/watch?v=abc",
    "https://youtu.be/abc",
    "https://m.youtube.com/watch?v=abc",
    "https://www.youtube.com/shorts/abc",
  ])("matches %s", (url) => {
    expect(youtubeResolver.matches(new URL(url))).toBe(true);
  });

  it("does not match a lookalike host", () => {
    expect(
      youtubeResolver.matches(new URL("https://youtube.com.evil.test/watch")),
    ).toBe(false);
  });

  /**
   * oEmbed 404s on anything that is not a video, so claiming these would cost
   * them the perfectly good og: tags the fallback resolver finds instead.
   */
  it.each([
    "https://www.youtube.com/@somechannel",
    "https://www.youtube.com/",
    "https://www.youtube.com/results?search_query=lisbon",
    "https://www.youtube.com/feed/subscriptions",
  ])("leaves %s to the Open Graph fallback", (url) => {
    expect(youtubeResolver.matches(new URL(url))).toBe(false);
  });
});

describe("parseOEmbed", () => {
  it("maps the oEmbed fields onto a preview", () => {
    const preview = parseOEmbed(
      JSON.stringify({
        title: "48 hours in Lisbon",
        author_name: "Some Travel Channel",
        thumbnail_url: "https://i.ytimg.com/vi/abc/hqdefault.jpg",
        provider_name: "YouTube",
      }),
    );

    expect(preview).toEqual({
      siteName: "YouTube",
      title: "48 hours in Lisbon",
      description: "Some Travel Channel",
      imageUrl: "https://i.ytimg.com/vi/abc/hqdefault.jpg",
    });
  });

  it("returns null for a video that is gone", () => {
    expect(parseOEmbed(JSON.stringify({}))).toBeNull();
  });

  it("returns null for a non-JSON response", () => {
    expect(parseOEmbed("<html>404</html>")).toBeNull();
  });
});
