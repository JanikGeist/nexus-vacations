/**
 * Registers ownership of every trip that predates the resource owner registry
 * in nexus-sharing.
 *
 * Until a trip is registered, nexus-sharing falls back to the owner stamped on
 * its existing shares — and refuses outright if it has none. So an old trip
 * nobody has been invited to yet cannot be shared until this has run, and its
 * owner is not a member of it.
 *
 * Idempotent and re-runnable: registration is an upsert on the far side.
 *
 *   npm run backfill:trip-owners   (in the built image: node dist/scripts/backfill-trip-owners.js)
 */
import { PrismaClient } from "@prisma/client";
import {
  ServiceTokenClient,
  resolveAuthzOptions,
} from "@nexusofconstructs/authz";
import { SharingClient } from "../src/sharing/sharing.client";

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  const sharing = new SharingClient(
    new ServiceTokenClient(
      resolveAuthzOptions({
        serviceName: "nexus-vacations",
        callsServices: true,
      }),
    ),
  );

  try {
    const trips = await prisma.trip.findMany({
      select: { id: true, createdBy: true },
      orderBy: { createdAt: "asc" },
    });

    let registered = 0;
    const failed: string[] = [];

    for (const trip of trips) {
      try {
        await sharing.setResourceOwner(trip.id, trip.createdBy);
        registered += 1;
      } catch (err: unknown) {
        failed.push(`${trip.id}: ${String(err)}`);
      }
    }

    console.log(`Registered ${registered}/${trips.length} trip(s).`);
    if (failed.length > 0) {
      console.log("\nFailed — re-run to retry:\n");
      for (const line of failed) console.log(`  ${line}`);
      process.exitCode = 1;
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
