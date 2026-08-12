# nexus-vacations

Collaborative vacation planning for the Nexus platform. Trip members propose
candidate locations by picking map coordinates, vote thumbs up/down per
proposal, and the trip creator locks in a winning proposal when the group is
done deciding.

## Membership comes entirely from nexus-sharing

There is no invite flow and no membership table in this service. A trip's
creator is its owner (full access). Everyone else's access is a live
[nexus-sharing](https://github.com/JanikGeist/nexus-sharing) `Share`:

- To invite someone, call nexus-sharing directly —
  `POST /api/sharing/shares` with
  `{ "resourceType": "trip", "resourceId": "<tripId>", "granteeUsername": "<username>", "write": true }`
  (`write: false` for a read-only/view-only member).
- Revoking that share (`DELETE /api/sharing/shares/:id`) immediately revokes
  trip access — this service checks with nexus-sharing on every request from
  a non-owner (`src/sharing/sharing.client.ts`), it never caches membership.

## Trip settings (owner-configurable)

- `maxProposalsPerUser` — caps how many locations a single member may
  propose (`null` = unlimited).
- `anonymousVoting` — when on, per-proposal responses drop the voter
  userId/username breakdown; only aggregate up/down counts and the caller's
  own vote remain visible.

## Locking

`POST /:id/lock { proposalId }` (owner only) marks the trip `LOCKED` and
records the winning proposal. While locked, no new proposals or votes are
accepted. `POST /:id/unlock` reopens it.

## API

See `/docs` (Swagger) once running, or `src/trips/trips.controller.ts`.
Traefik strips the `/api/vacations` prefix before requests reach this
service (see `nexus-infra/traefik/dynamic/routers.yml`).

## Local development

```bash
cp .env.example .env
npm install
npm run prisma:generate
npm run start:dev
```

Requires a running `nexus-sharing` (for authorization) and the shared
`nexus-infra` MySQL instance — run both from `nexus-infra`'s
`docker compose up -d`.
