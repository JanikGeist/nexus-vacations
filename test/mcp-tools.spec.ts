import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { mockDeep } from "jest-mock-extended";
import {
  checkMcpToolGuards,
  checkMcpToolsInDocument,
  type OpenApiDocumentLike,
} from "@nexusofconstructs/authz/mcp";
import { AppModule } from "../src/app.module";
import { PrismaService } from "../src/prisma/prisma.service";
import { LiveController } from "../src/live/live.controller";
import { TripsController } from "../src/trips/trips.controller";

// nexus-mcp turns every @McpTool route into a tool for AI clients. This fails
// CI on admin/internal routes, unconstrained path params, write tools with the
// read scope and tools behind AdminGuard/ServiceTokenGuard.
describe("MCP tools", () => {
  let app: INestApplication;
  let document: OpenApiDocumentLike;

  beforeAll(async () => {
    // Booting AppModule validates these. Port 1 refuses at once, so the
    // background broker connection fails fast instead of reaching a real one.
    process.env["INTERNAL_JWT_SECRET"] ??=
      "test-secret-at-least-32-bytes-long!!";
    process.env["INTERNAL_JWT_ISSUER"] ??= "http://auth.localhost";
    process.env["AMQP_URL"] ??= "amqp://vacations:test@127.0.0.1:1/nexus";
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(mockDeep<PrismaService>())
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
    document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().build(),
    ) as unknown as OpenApiDocumentLike;
  });

  // Closing waits for the messaging module's pending broker connect (the
  // broker is unreachable in tests), which can outlast Jest's 5 s default.
  afterAll(async () => {
    await app?.close();
  }, 30_000);

  it("exposes the trip list, a trip, its members and a proposal's comments, read only", () => {
    const tools = Object.entries(document.paths).flatMap(([path, item]) =>
      Object.entries(item)
        .filter(([, op]) => op && typeof op === "object" && "x-mcp" in op)
        .map(([method, op]) => {
          const ext = (op as { "x-mcp": { name: string; scope?: string } })[
            "x-mcp"
          ];
          return `${method.toUpperCase()} ${path} ${ext.name} ${ext.scope ?? "nexus:read"}`;
        }),
    );
    expect(tools.sort()).toEqual([
      "GET / trips nexus:read",
      "GET /{tripId} trip nexus:read",
      "GET /{tripId}/access/summary trip_members nexus:read",
      "GET /{tripId}/proposals/{proposalId}/comments/summary proposal_comments nexus:read",
    ]);
  });

  it("keeps the web roster route (with user ids) out of the tools", () => {
    const op = document.paths["/{tripId}/access"]?.["get"] as object;
    expect(op).not.toHaveProperty("x-mcp");
  });

  it("keeps the web comments route (with user ids) out of the tools", () => {
    const op = document.paths["/{tripId}/proposals/{proposalId}/comments"]?.[
      "get"
    ] as object;
    expect(op).not.toHaveProperty("x-mcp");
  });

  it("points the trip tool at the comments tool", () => {
    const op = document.paths["/{tripId}"]?.["get"] as {
      "x-mcp": { description: string };
    };
    expect(op["x-mcp"].description).toContain("vacations_proposal_comments");
  });

  it("gives the origin parameter its country-code pattern", () => {
    const op = document.paths["/{tripId}"]?.["get"] as {
      parameters: { name: string; schema?: { pattern?: string } }[];
    };
    const origin = op.parameters.find((p) => p.name === "origin");
    expect(origin?.schema?.pattern).toBe("^[A-Z]{2}$");
  });

  it("names only existing tools in tool descriptions, in the underscore form", () => {
    const own = new Set<string>();
    const descriptions: string[] = [];
    for (const item of Object.values(document.paths)) {
      for (const op of Object.values(item)) {
        const ext = (
          op as { "x-mcp"?: { name: string; description?: string } }
        )["x-mcp"];
        if (!ext) continue;
        own.add(`vacations_${ext.name}`);
        descriptions.push(ext.description ?? "");
      }
    }
    expect(descriptions.length).toBeGreaterThan(0);
    const known = new Set([...own, "nexus_whoami"]);
    for (const text of descriptions) {
      // A dotted source.name reference (the old form) is gone.
      expect(text).not.toMatch(/\b(?:vacations|nexus|todos|meals)\.[a-z_]+/);
      for (const ref of text.match(/\b(?:vacations|nexus)_[a-z_]+/g) ?? []) {
        expect(known).toContain(ref);
      }
    }
  });

  type Schema = {
    $ref?: string;
    type?: string;
    items?: Schema;
    properties?: Record<string, unknown>;
  };
  /** The schema (a list's item schema) describes named fields, so it is not an empty object. */
  const hasProperties = (schema: Schema): boolean => {
    const components = (
      document as unknown as { components: { schemas: Record<string, Schema> } }
    ).components.schemas;
    const resolved = schema.$ref
      ? components[schema.$ref.replace("#/components/schemas/", "")]
      : schema;
    if (!resolved) return false;
    if (resolved.type === "array")
      return !!resolved.items && hasProperties(resolved.items);
    return Object.keys(resolved.properties ?? {}).length > 0;
  };

  // nexus-mcp derives each tool's outputSchema from the 200/201 JSON response
  // (TKT-180); a route without one has no result schema, so no structured result.
  it("declares a JSON response schema with fields on every tool route that has a body", () => {
    const missing: string[] = [];
    for (const [path, item] of Object.entries(document.paths)) {
      for (const [method, op] of Object.entries(item)) {
        const operation = op as {
          "x-mcp"?: unknown;
          responses?: Record<
            string,
            { content?: Record<string, { schema?: Schema }> }
          >;
        };
        if (!operation?.["x-mcp"]) continue;
        const responses = operation.responses ?? {};
        if ("204" in responses) continue;
        const ok = responses["200"] ?? responses["201"];
        const schema = ok?.content?.["application/json"]?.schema;
        if (!schema || !hasProperties(schema))
          missing.push(`${method.toUpperCase()} ${path}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("passes the nexus-authz MCP checks", () => {
    expect(checkMcpToolsInDocument(document)).toEqual([]);
    expect(checkMcpToolGuards([TripsController, LiveController])).toEqual([]);
  });
});
