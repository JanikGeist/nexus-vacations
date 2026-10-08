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

    let complete = 0;
    const stillMissing: string[] = [];

    for (const trip of rows) {
      // provisionTrip swallows its own failures by design, so a miss shows up
      // only in what it reports: a trip without a room id, or an owner of
      // record that didn't land.
      const { trip: updated, ownerRegistered } =
        await trips.provisionTripAsService(trip);
      const missing = [
        ...(updated.chatRoomId ? [] : ["chat room"]),
        ...(ownerRegistered ? [] : ["owner of record"]),
      ];
      if (missing.length === 0) complete += 1;
      else stillMissing.push(`${trip.id} (no ${missing.join(", no ")})`);
    }

    console.log(
      `Provisioned ${complete}/${rows.length} trip(s) with a chat room and an owner of record.`,
    );
    if (stillMissing.length > 0) {
      console.log("\nIncomplete — re-run to retry:\n");
      for (const line of stillMissing) console.log(`  ${line}`);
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
