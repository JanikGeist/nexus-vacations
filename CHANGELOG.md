# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.10.3] - 2027-01-02

### Fixed

- A message that fails, for example because the database is briefly down, is tried again after a minute instead of at once. Before, an outage of a few seconds could use up all attempts, and the work was left undone (nexus-messaging 1.1.0)

## [1.10.2] - 2027-01-02

### Fixed

- A message that keeps failing is parked after 6 deliveries on RabbitMQ 4.3 and later too (nexus-messaging 1.0.2), instead of being redelivered forever

### Changed

- Updated NestJS to 11.2.16, class-validator to 0.15, Prettier and the test tools
- The integration tests run on MySQL 8.4.13.1 and RabbitMQ 4.4

## [1.10.1] - 2027-01-01

### Changed

- The shared libraries come from npmjs.com as `@nexusofconstructs/*` 1.0.1 (authz, http, messaging, config, testing) instead of `@janikgeist/nexus-*` on GitHub Packages: `npm ci` and the Docker build need no token, so `.npmrc`, the `npm_token` build secret and the Dependabot registry token are gone (TKT-138)
- The shared workflows are pinned to nexus-packages v1.0.1

### Fixed

- The Instagram link preview drops a tag in the caption that is never closed

## [1.10.0] - 2026-12-04

### Added

- The OpenAPI document describes the response of the four AI connector tool routes (the trip list, a trip with its proposals and runoff, a proposal's comment summary, the member summary), so the connector can publish each tool's result schema. Responses are unchanged
- `GET /:tripId/access/summary`: the trip's owner and members as `{ items, nextCursor }` with username, role (owner, editor or viewer) and whether they can edit, and no user or share ids; this is what the AI connector's trip members tool reads

- `GET /:tripId/proposals/:proposalId/comments/summary`: a proposal's comments as `{ items, nextCursor }` (20 per page, `limit` up to 200), oldest first, each with id, author username, text, time and photo count, and no user or attachment ids; the AI connector's `vacations_proposal_comments` tool reads it, so "what did Anna say about Rome?" works. Trips stay read-only for the connector

### Changed

- The AI connector's trip tools name each other as `vacations_trips` and `vacations_trip_members` (underscore instead of dot), and the trip tool's description no longer promises notes
- The AI connector's trip members tool reads the new summary route instead of `GET /:tripId/access`, which the web app keeps using unchanged
- The `origin` query parameter of `GET /:tripId` is documented as a two-letter upper-case country code (`^[A-Z]{2}$`); anything else was already a 400

## [1.9.0] - 2026-12-03

### Changed

- A trip member's access is checked with nexus-sharing once a minute instead of on every request; a refusal is never kept, and removing a member (here or anywhere nexus-sharing reports it) takes effect at once
- Deleting a trip ends all of its shares in one call to nexus-sharing instead of one per member, and still does when the member list can't be loaded
- A trip's proposals and a proposal's comments are read in order from an index, and deleting a user no longer scans the votes, comments and proposals tables; a redundant index is dropped
- Container memory limit lowered from 256 to 192 MiB, with the V8 heap capped at 144 MiB (`NODE_OPTIONS`), and the connection pool set explicitly (`connection_limit=3`, `pool_timeout=10` in the `DATABASE_URL` of `.env.example`) so it no longer depends on the host's CPU count

### Fixed

- A trip stream that opens while the service is shutting down is ended right away, so a restart no longer waits for it until the container is killed

## [1.8.0] - 2026-12-02

### Fixed

- Someone who isn't on a trip gets a 404 for it, as if it didn't exist, instead of a 403 that confirmed it does; members still get a 403 for what their access doesn't allow

### Changed

- Broker messages are handled once: a consumer's database changes and the record that it handled the message commit in one transaction, and at most two are handled at a time
- The outbox no longer stalls on a message the broker refuses (e.g. a command no service consumes): it is retried with a growing delay and parked after 5 attempts while later messages keep flowing; two instances never publish the same message
- The push to a proposal's author about a new comment is stored together with the comment: both happen, or neither
- Releases are built once in CI and deployed by image digest: the VPS no longer builds, the migration runs before the swap, and a failed smoke test rolls back to the previous release (also by hand with the Rollback workflow)

## [1.7.1] - 2026-12-01

### Security

- Updated body-parser, multer and @nestjs/platform-express to fix denial-of-service advisories

## [1.7.0] - 2026-10-18

### Added

- Published under the Apache License 2.0, with NOTICE, SECURITY.md, CONTRIBUTING.md, a README and this changelog

### Changed

- **Breaking:** the trip list is a `{ items, nextCursor }` page (default 50, at most 200)
- Calls to nexus-sharing on a user's behalf use a token exchanged for that user (RFC 8693); its own calls use a Keycloak service-account token instead of a shared HMAC secret
- NestJS 11 on Express 5
- The container runs as a non-root user with tini, a healthcheck and no capabilities; migrations run once as a one-off container, not on start
- Joins `nexus-edge` and its own backend network instead of the flat `nexus-net`
- CI runs the shared workflows from nexus-packages, with a blocking dependency audit

### Fixed

- Open live streams end on shutdown
- Malformed ids are a 404 on every route
- The README named the airport data public domain; it is CC BY 4.0, and the country data stays under the ODbL (see NOTICE)

### Security

- Every user request is authenticated by verifying the Keycloak access token Traefik passes on (`X-Auth-Request-Access-Token`) against the realm's keys, instead of trusting the forwarded headers
- Link previews connect to exactly the address that passed the public-address check, so a host can't switch to an internal address between the check and the request (DNS rebinding)

## [1.6.1] - 2026-10-09

### Fixed

- Keep voters out of live vote events
- Read nexus-sharing's 404 for a missing share as 'not a member'

## [1.6.0] - 2026-10-08

### Added

- Give every trip a chat room

### Fixed

- Declare trip ownership to nexus-sharing

## [1.5.0] - 2026-10-08

### Added

- RFC 9457 Problem Details for every error

### Changed

- Lint, format and tsconfig from the shared preset

## [1.4.0] - 2026-10-06

### Added

- Trips, a trip and its members as MCP tools

## [1.3.0] - 2026-10-01

### Added

- Send trip notifications through the RabbitMQ outbox
- Remove comment attachments of deleted files
- Clean up a deleted user's data on user.user.deleted

## [1.2.3] - 2026-09-29

### Changed

- Use @janikgeist/nexus-authz

## [1.2.2] - 2026-09-27

### Added

- Break a stalemate with a trip runoff

## [1.2.1] - 2026-08-23

No user-facing changes recorded.

## [1.2.0] - 2026-08-23

### Added

- Live presence and push updates for trips
- Ping a spot on the map
- Fix the live HTTP spec racing its own cleanup

## [1.1.2] - 2026-08-23

### Added

- Unfurl links in comments into preview cards

## [1.1.1] - 2026-08-23

### Added

- Attach photos to proposal comments

## [1.1.0] - 2026-08-22

### Added

- Add a cached place-search endpoint for the map

## [1.0.0] - 2026-08-22

### Added

- Initial release
- Add per-proposal flight time estimate and comments
- Replace the flight-time estimate with offline destination info
- Recover notifications, access, rename/delete and destination info onto main

[Unreleased]: https://github.com/JanikGeist/nexus-vacations/compare/v1.10.3...HEAD
[1.10.3]: https://github.com/JanikGeist/nexus-vacations/compare/v1.10.2...v1.10.3
[1.10.2]: https://github.com/JanikGeist/nexus-vacations/compare/v1.10.1...v1.10.2
[1.10.1]: https://github.com/JanikGeist/nexus-vacations/compare/v1.10.0...v1.10.1
[1.10.0]: https://github.com/JanikGeist/nexus-vacations/compare/v1.9.0...v1.10.0
[1.9.0]: https://github.com/JanikGeist/nexus-vacations/compare/v1.8.0...v1.9.0
[1.8.0]: https://github.com/JanikGeist/nexus-vacations/compare/v1.7.1...v1.8.0
[1.7.1]: https://github.com/JanikGeist/nexus-vacations/compare/v1.7.0...v1.7.1
[1.7.0]: https://github.com/JanikGeist/nexus-vacations/compare/v1.6.1...v1.7.0
[1.6.1]: https://github.com/JanikGeist/nexus-vacations/compare/v1.6.0...v1.6.1
[1.6.0]: https://github.com/JanikGeist/nexus-vacations/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/JanikGeist/nexus-vacations/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/JanikGeist/nexus-vacations/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/JanikGeist/nexus-vacations/compare/v1.2.3...v1.3.0
[1.2.3]: https://github.com/JanikGeist/nexus-vacations/compare/v1.2.2...v1.2.3
[1.2.2]: https://github.com/JanikGeist/nexus-vacations/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/JanikGeist/nexus-vacations/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/JanikGeist/nexus-vacations/compare/v1.1.2...v1.2.0
[1.1.2]: https://github.com/JanikGeist/nexus-vacations/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/JanikGeist/nexus-vacations/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/JanikGeist/nexus-vacations/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/JanikGeist/nexus-vacations/releases/tag/v1.0.0
