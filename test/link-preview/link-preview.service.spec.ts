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
      prisma.commentLink.update.mockRejectedValue(new Error("no such row"));

      await expect(
        service.resolveNow("link-1", "https://example.com/rooms/1"),
      ).resolves.toBeUndefined();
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
