import { mockDeep, type DeepMockProxy } from "jest-mock-extended";
import { LinkPreviewService } from "../../src/link-preview/link-preview.service";
import { PrismaService } from "../../src/prisma/prisma.service";
import * as safeFetchModule from "../../src/link-preview/safe-fetch";
import { UpstreamError } from "../../src/link-preview/safe-fetch";

jest.mock("../../src/link-preview/safe-fetch", () => {
  const actual = jest.requireActual("../../src/link-preview/safe-fetch");
  return { ...actual, safeFetch: jest.fn() };
});

const safeFetch = safeFetchModule.safeFetch as jest.MockedFunction<
  typeof safeFetchModule.safeFetch
>;

const PAGE = `<meta property="og:title" content="Cliffside villa">
  <meta property="og:image" content="https://cdn.example/villa.jpg">`;

function html(body: string) {
  return {
    url: "https://example.com/rooms/1",
    contentType: "text/html; charset=utf-8",
    body: Buffer.from(body, "utf8"),
  };
}

function image(contentType = "image/jpeg") {
  return {
    url: "https://cdn.example/villa.jpg",
    contentType,
    body: Buffer.from([0xff, 0xd8, 0xff]),
  };
}

describe("LinkPreviewService", () => {
  let prisma: DeepMockProxy<PrismaService>;
  let service: LinkPreviewService;

  /** The `data` of the last commentLink.update call. */
  const updateData = (): Record<string, unknown> => {
    const calls = prisma.commentLink.update.mock.calls;
    const last = calls[calls.length - 1]?.[0] as
      { data?: Record<string, unknown> } | undefined;
    return last?.data ?? {};
  };

  beforeEach(() => {
    safeFetch.mockReset();
    prisma = mockDeep<PrismaService>();
    prisma.commentLink.update.mockResolvedValue({} as never);
    service = new LinkPreviewService(prisma);
  });

  describe("resolveNow", () => {
    it("stores what the unfurl found", async () => {
      safeFetch.mockResolvedValue(html(PAGE));

      await service.resolveNow("link-1", "https://example.com/rooms/1");

      expect(prisma.commentLink.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "link-1" },
          data: expect.objectContaining({
            status: "READY",
            title: "Cliffside villa",
            imageUrl: "https://cdn.example/villa.jpg",
          }),
        }),
      );
    });

    /**
     * A paywall, a bot wall or a dead link is an ordinary outcome, not a
     * fault — it has to land as FAILED so the thread stops waiting on it.
     */
    it("marks the link FAILED when the site says no", async () => {
      safeFetch.mockRejectedValue(new UpstreamError("responded 403", 403));

      await service.resolveNow("link-1", "https://example.com/rooms/1");

      expect(prisma.commentLink.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "FAILED" }),
        }),
      );
    });

    it("marks the link FAILED when the page has nothing to show", async () => {
      safeFetch.mockResolvedValue(html("<html><head></head></html>"));

      await service.resolveNow("link-1", "https://example.com/rooms/1");

      expect(prisma.commentLink.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "FAILED" }),
        }),
      );
    });

    /** The comment can be deleted while its link is still being fetched. */
    it("does not throw when the row has gone", async () => {
      safeFetch.mockResolvedValue(html(PAGE));
      prisma.commentLink.update.mockRejectedValue({ code: "P2025" });

      await expect(
        service.resolveNow("link-1", "https://example.com/rooms/1"),
      ).resolves.toBeUndefined();
      // Nothing to fall back to — the row is gone, so there is no second write.
      expect(prisma.commentLink.update).toHaveBeenCalledTimes(1);
    });

    /**
     * Any other write failure leaves a row that still exists, and a row left
     * at PENDING is a spinner that never resolves for anyone, forever.
     */
    it("marks the link FAILED when storing the preview fails", async () => {
      safeFetch.mockResolvedValue(html(PAGE));
      prisma.commentLink.update
        .mockRejectedValueOnce(new Error("data too long for column"))
        .mockResolvedValueOnce({} as never);

      await service.resolveNow("link-1", "https://example.com/rooms/1");

      expect(prisma.commentLink.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: "FAILED" }),
        }),
      );
    });

    /**
     * The column is VarChar(2048). Truncating a URL guarantees a 404, so an
     * over-long image reference has to become no image rather than a bad one —
     * and it must not take the whole row down with it.
     */
    it("drops an image URL too long for its column, keeping the text", async () => {
      const long = `https://cdn.example/${"x".repeat(2500)}.jpg`;
      safeFetch.mockResolvedValue(
        html(`<meta property="og:title" content="Cliffside villa">
              <meta property="og:image" content="${long}">`),
      );

      await service.resolveNow("link-1", "https://example.com/rooms/1");

      expect(prisma.commentLink.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "READY",
            title: "Cliffside villa",
            imageUrl: null,
          }),
        }),
      );
    });
  });

  describe("resolveInBackground", () => {
    /**
     * The unfurl is fired without an await, so the danger is not a synchronous
     * throw — it is a rejected promise nobody is holding, which in Node takes
     * the process down. This runs the real implementation rather than a mock,
     * because a mock cannot tell you whether the catch is actually attached.
     */
    it("never leaves a rejection unhandled", async () => {
      safeFetch.mockRejectedValue(new Error("instagram is down"));
      prisma.commentLink.update.mockRejectedValue(new Error("db is down too"));

      const unhandled = jest.fn();
      process.on("unhandledRejection", unhandled);
      try {
        expect(() =>
          service.resolveInBackground("link-1", "https://example.com/rooms/1"),
        ).not.toThrow();

        // Drain the microtask queue so a stray rejection would surface.
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        process.off("unhandledRejection", unhandled);
      }
    });
  });

  describe("column widths", () => {
    it("clips an over-long title to the column", async () => {
      safeFetch.mockResolvedValue(
        html(`<meta property="og:title" content="${"a".repeat(500)}">`),
      );

      await service.resolveNow("link-1", "https://example.com/rooms/1");

      const data = updateData();
      expect(data["title"]).toHaveLength(300);
      expect(data["title"]).toMatch(/…$/);
    });

    /**
     * `slice` counts UTF-16 units, so clipping an emoji-heavy title — which
     * Instagram supplies constantly — at an odd boundary used to leave a lone
     * surrogate, which is not a valid string for the database to store.
     */
    it("never splits a character in half", async () => {
      safeFetch.mockResolvedValue(
        html(`<meta property="og:title" content="${"😀".repeat(400)}">`),
      );

      await service.resolveNow("link-1", "https://example.com/rooms/1");

      const title = String(updateData()["title"]);
      // A surrogate not paired with its partner is the malformed leftover.
      expect(title).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      expect(title).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
      expect([...title].length).toBeLessThanOrEqual(300);
    });

    it("leaves a title that already fits untouched", async () => {
      safeFetch.mockResolvedValue(
        html(`<meta property="og:title" content="Cliffside villa">`),
      );

      await service.resolveNow("link-1", "https://example.com/rooms/1");

      expect(updateData()["title"]).toBe("Cliffside villa");
    });
  });

  describe("fetchImage", () => {
    const link = {
      id: "link-1",
      url: "https://example.com/rooms/1",
      imageUrl: "https://cdn.example/villa.jpg",
    };

    it("returns the bytes when the stored URL still works", async () => {
      prisma.commentLink.findUnique.mockResolvedValue(link as never);
      safeFetch.mockResolvedValue(image());

      const result = await service.fetchImage("link-1");

      expect(result?.contentType).toBe("image/jpeg");
      expect(safeFetch).toHaveBeenCalledTimes(1);
    });

    /**
     * The cost of storing a URL instead of the bytes: Instagram's signed CDN
     * links expire, so a card posted last week needs its image re-resolved
     * from the original post before it will load again.
     */
    it("re-resolves and retries once when the stored URL has expired", async () => {
      prisma.commentLink.findUnique.mockResolvedValue(link as never);
      safeFetch
        .mockRejectedValueOnce(new UpstreamError("responded 403", 403))
        .mockResolvedValueOnce(
          html(`<meta property="og:image" content="https://cdn.example/fresh.jpg">
                <meta property="og:title" content="Cliffside villa">`),
        )
        .mockResolvedValueOnce(image());

      const result = await service.fetchImage("link-1");

      expect(result).not.toBeNull();
      expect(prisma.commentLink.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            imageUrl: "https://cdn.example/fresh.jpg",
          }),
        }),
      );
    });

    it("gives up when re-resolving finds the same dead URL", async () => {
      prisma.commentLink.findUnique.mockResolvedValue(link as never);
      safeFetch
        .mockRejectedValueOnce(new UpstreamError("responded 403", 403))
        .mockResolvedValueOnce(html(PAGE)); // same og:image as before

      expect(await service.fetchImage("link-1")).toBeNull();
      // Two calls, not three: no point re-fetching a URL just shown to be dead.
      expect(safeFetch).toHaveBeenCalledTimes(2);
    });

    /**
     * An expired CDN link often answers 200 with an HTML error page, so the
     * status alone would let that through as if it were a photo.
     */
    it("refuses a response that is not an image", async () => {
      prisma.commentLink.findUnique.mockResolvedValue(link as never);
      safeFetch
        .mockResolvedValueOnce(html("<html>gone</html>"))
        .mockResolvedValueOnce(html(PAGE));

      expect(await service.fetchImage("link-1")).toBeNull();
    });

    /**
     * SVG is a scriptable document. This route serves it from the app's own
     * origin, so a member who opened the image URL directly would run a
     * third party's script under the SSO session.
     */
    it("refuses an SVG, however the origin labels it", async () => {
      prisma.commentLink.findUnique.mockResolvedValue(link as never);
      safeFetch
        .mockResolvedValueOnce({ ...image(), contentType: "image/svg+xml" })
        .mockResolvedValueOnce(html(PAGE));

      expect(await service.fetchImage("link-1")).toBeNull();
    });

    /** The origin's own header is never echoed into a response. */
    it("normalises the media type it reports", async () => {
      prisma.commentLink.findUnique.mockResolvedValue(link as never);
      safeFetch.mockResolvedValue({
        ...image(),
        contentType: 'image/jpg; charset="><script>',
      });

      expect((await service.fetchImage("link-1"))?.contentType).toBe(
        "image/jpeg",
      );
    });

    /**
     * Without this every member scrolling a thread re-fetches every card from
     * its origin — and a card whose image is dead pays two outbound requests
     * each time, since the miss triggers a re-resolve.
     */
    it("serves a second request from memory", async () => {
      prisma.commentLink.findUnique.mockResolvedValue(link as never);
      safeFetch.mockResolvedValue(image());

      await service.fetchImage("link-1");
      await service.fetchImage("link-1");

      expect(safeFetch).toHaveBeenCalledTimes(1);
      expect(prisma.commentLink.findUnique).toHaveBeenCalledTimes(1);
    });

    it("returns null for a link that never had an image", async () => {
      prisma.commentLink.findUnique.mockResolvedValue({
        ...link,
        imageUrl: null,
      } as never);

      expect(await service.fetchImage("link-1")).toBeNull();
      expect(safeFetch).not.toHaveBeenCalled();
    });
  });
});
