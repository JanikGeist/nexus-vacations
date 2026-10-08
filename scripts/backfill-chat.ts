/**
 * Provisions every trip that predates the chat integration: registers its owner
 * with nexus-sharing and opens its chat room in nexus-realtime, caching the
 * room id.
 *
 * Does exactly what TripsService.create now does, so a trip created after this
 * has run needs nothing further. Idempotent and re-runnable — the room open is
 * keyed on (sourceType, sourceId) over there and ownership registration is an
 * upsert — which makes re-running it the remedy for a partial failure.
 *
 *   npm run backfill:chat   (in the built image: node dist/scripts/backfill-chat.js)
 */
import { NestFactory } from "@nestjs/core";
import { AppModule } from "../src/app.module";
import { PrismaService } from "../src/prisma/prisma.service";
import { TripsService } from "../src/trips/trips.service";

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ["warn", "error"],
  });

  try {
    const prisma = app.get(PrismaService);
    const trips = app.get(TripsService);

    const rows = await prisma.trip.findMany({ orderBy: { createdAt: "asc" } });

    let withChat = 0;
    const stillMissing: string[] = [];

    for (const trip of rows) {
      const updated = await trips.provisionTripAsService(trip);
      if (updated.chatRoomId) withChat += 1;
      else stillMissing.push(trip.id);
    }

    console.log(
      `Provisioned ${withChat}/${rows.length} trip(s) with a chat room.`,
    );
    if (stillMissing.length > 0) {
      // provisionTrip swallows its own failures by design, so the only signal
      // of a miss is a trip that came back without a room id.
      console.log("\nNo chat room — re-run to retry:\n");
      for (const id of stillMissing) console.log(`  ${id}`);
      process.exitCode = 1;
    }
  } finally {
    await app.close();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
