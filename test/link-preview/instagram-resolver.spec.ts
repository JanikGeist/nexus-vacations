import {
  instagramResolver,
  parseInstagramEmbed,
} from "../../src/link-preview/resolvers/instagram-resolver";

describe("instagramResolver.matches", () => {
  it.each([
    "https://www.instagram.com/p/C1abcDEfGh/",
    "https://instagram.com/reel/C1abcDEfGh/",
    "https://www.instagram.com/tv/C1abcDEfGh/",
    "https://www.instagram.com/p/C1abcDEfGh/?igsh=xyz",
  ])("matches %s", (url) => {
    expect(instagramResolver.matches(new URL(url))).toBe(true);
  });

  it.each([
    "https://www.instagram.com/someprofile/",
    "https://www.instagram.com/",
    "https://example.com/p/C1abcDEfGh/",
  ])("does not match %s", (url) => {
    expect(instagramResolver.matches(new URL(url))).toBe(false);
  });
});

describe("parseInstagramEmbed", () => {
  /**
   * Shaped after what the live `/embed/captioned/` endpoint actually returns,
   * captured 2026-08-23 — markup, not the JSON blob an older embed shipped.
   */
  it("reads the image, account and caption from an embed page", () => {
    const preview = parseInstagramEmbed(
      `<html><body>
        <img class="EmbeddedMediaImage" src="https://scontent.cdninstagram.com/v/t51/photo.jpg?_nc_ht=x&amp;oh=abc">
        <div class="Caption"><a class="CaptionUsername" href="https://www.instagram.com/travelaccount/" data-ios-link="user?username=travelaccount&amp;utm_source=ig_embed" target="_blank">travelaccount</a><br /><br />Sunset over Positano &#8212; unreal<br /><br /><a href="/explore/tags/amalfi/">#amalfi</a><div class="CaptionComments"><a>View all comments</a></div></div>
      </body></html>`,
    );

    expect(preview).toEqual({
      siteName: "Instagram",
      title: "@travelaccount",
      description: "Sunset over Positano — unreal #amalfi",
      imageUrl:
        "https://scontent.cdninstagram.com/v/t51/photo.jpg?_nc_ht=x&oh=abc",
    });
  });

  /** `<br />` is the caption's paragraphing; without it words run together. */
  it("keeps caption lines apart", () => {
    const preview = parseInstagramEmbed(
      `<img class="EmbeddedMediaImage" src="https://scontent.cdninstagram.com/x.jpg">
       <div class="Caption"><a class="CaptionUsername" href="#">someone</a><br />First line<br />Second line<div class="CaptionComments"></div></div>`,
    );

    expect(preview?.description).toBe("First line Second line");
  });

  it("drops a tag that is never closed", () => {
    const preview = parseInstagramEmbed(
      `<img class="EmbeddedMediaImage" src="https://scontent.cdninstagram.com/x.jpg">
       <div class="Caption">Sunset<br /><b>today</b> <script src="x"<div class="CaptionComments"></div></div>`,
    );

    expect(preview?.description).toBe("Sunset today");
  });

  /** An older embed variant ships the same fields as JSON. */
  it("falls back to the JSON fields when there is no caption markup", () => {
    const preview = parseInstagramEmbed(
      `<img class="EmbeddedMediaImage" src="https://scontent.cdninstagram.com/x.jpg">
       <script>window.__additionalData = {"username":"travelaccount","caption":"Sunset over Positano \\u2014 unreal"};</script>`,
    );

    expect(preview?.title).toBe("@travelaccount");
    expect(preview?.description).toBe("Sunset over Positano — unreal");
  });

  /** The attribute order on that <img> is not stable across embed versions. */
  it("reads the image with the attributes the other way round", () => {
    const preview = parseInstagramEmbed(
      `<img src="https://scontent.cdninstagram.com/v/t51/other.jpg" class="EmbeddedMediaImage">`,
    );

    expect(preview?.imageUrl).toBe(
      "https://scontent.cdninstagram.com/v/t51/other.jpg",
    );
  });

  it("falls back to display_url in the embedded JSON", () => {
    const preview = parseInstagramEmbed(
      `<script>{"display_url":"https://scontent.cdninstagram.com/v/t51/json.jpg?a=1\\u0026b=2"}</script>`,
    );

    expect(preview?.imageUrl).toBe(
      "https://scontent.cdninstagram.com/v/t51/json.jpg?a=1&b=2",
    );
  });

  it("still previews a post with no caption", () => {
    const preview = parseInstagramEmbed(
      `<img class="EmbeddedMediaImage" src="https://scontent.cdninstagram.com/x.jpg">
       <a data-ios-link="user?username=someone&amp;utm_source=ig_embed">someone</a>`,
    );

    expect(preview?.title).toBe("@someone");
    expect(preview?.description).toBeUndefined();
  });

  /** The image is what a card needs; an unknown account still previews. */
  it("previews a post whose account it cannot name", () => {
    const preview = parseInstagramEmbed(
      `<img class="EmbeddedMediaImage" src="https://scontent.cdninstagram.com/x.jpg">`,
    );

    expect(preview?.title).toBe("Instagram");
    expect(preview?.imageUrl).toBe("https://scontent.cdninstagram.com/x.jpg");
  });

  /**
   * What a login wall looks like from here. It has to come back null so the
   * link is marked FAILED and the thread falls back to a plain clickable URL.
   */
  it("returns null when the embed carries no image", () => {
    expect(
      parseInstagramEmbed("<html><body>Login to continue</body></html>"),
    ).toBeNull();
  });

  it("returns null rather than trusting a non-http image", () => {
    expect(
      parseInstagramEmbed(
        `<img class="EmbeddedMediaImage" src="javascript:alert(1)">`,
      ),
    ).toBeNull();
  });
});
