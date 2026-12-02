# nexus-vacations

Collaborative vacation planning for the Nexus platform. Trip members propose
candidate locations by picking map coordinates, vote thumbs up/down per
proposal, and the trip creator locks in a winning proposal when the group is
done deciding.
NestJS + Prisma (MySQL), served behind Traefik at `/api/vacations`.

Part of [Nexus of Constructs](https://nexusofconstructs.de), a set of
independent services behind one sign-in. Infrastructure (Traefik, Keycloak,
MySQL, RabbitMQ, networks) comes from
[nexus-infra](https://github.com/JanikGeist/nexus-infra), the shared libraries
from [nexus-packages](https://github.com/JanikGeist/nexus-packages).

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
- To see or manage that access from this service instead of calling
  nexus-sharing directly, use `GET /:id/access` (any member — lists everyone
  with access) and `DELETE /:id/access/:shareId` (owner only — revokes and
  notifies the removed member).

The roster is authorised by **your own session**: nexus-sharing's
`GET /shares/members` lets any grantee of a collaborative resource list the
other grantees. This service calls it as you, with your access token exchanged
by Keycloak for one addressed to nexus-sharing (RFC 8693, TKT-125). Its own
service token is used only where there is genuinely no caller identity to
authorise with — the notification fan-out (any member triggers it, but it has
to reach everyone) and revoking a trip's shares when it is deleted (which must
also catch shares the deleting owner did not create) — and to tell
nexus-sharing and nexus-realtime who owns a trip, from the trip record.

## Notifications

Pushed through nexus-notifications (`src/notifications/`), fire-and-forget —
a down/slow nexus-notifications or nexus-sharing never blocks or fails the
action that triggered a notification:

| Event                      | Recipients                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| New proposal               | Every trip member and the owner, except the proposer                                                               |
| New comment                | The proposal's author only (not the whole trip — deliberately narrower, to avoid a comment thread paging everyone) |
| Trip locked / unlocked     | Every trip member (the owner is always the actor here)                                                             |
| Access revoked             | The removed member                                                                                                 |
| Vote cast                  | **None** — too frequent for a lightweight thumbs up/down                                                           |
| Invitation (share created) | **None** — that happens entirely on nexus-sharing, outside this service's view                                     |

## Trip settings (owner-configurable)

- `maxProposalsPerUser` — caps how many locations a single member may
  propose (`null` = unlimited).
- `anonymousVoting` — when on, per-proposal responses drop the voter
  userId/username breakdown; only aggregate up/down counts and the caller's
  own vote remain visible.

## Locking

`POST /:id/lock { proposalId }` (owner only) marks the trip `LOCKED` and
records the winning proposal. While locked, no new proposals or votes are
accepted (comments are still allowed — see below). `POST /:id/unlock`
reopens it.

## Renaming and deleting

`PATCH /:id { name }` and `DELETE /:id`, both owner-only. Deleting cascades to
the trip's proposals, votes and comments via the schema — and first revokes the
trip's `Share` rows in nexus-sharing, so removed members don't keep a dangling
grant that `GET /shares/granted` would otherwise return forever. Share
revocation is best-effort: if nexus-sharing is unreachable the trip is still
deleted (logged, not thrown). Only once the trip is really gone are its chat
room closed and its owner of record cleared, each in its own try.

## Trip chat

Every trip has a linked chat room in nexus-realtime (`sourceType: "trip"`). Its
roster is the trip's roster, read live from nexus-sharing over there, so this
service never adds or removes a chat member. It only:

- opens the room when a trip is created (and registers the creator as owner of
  record in nexus-sharing), caching the id in the nullable `Trip.chatRoomId`;
- re-asserts the room's title on rename;
- closes the room on delete.

All of it is best-effort: a trip create never fails because nexus-realtime or
nexus-sharing hiccuped. `POST /:tripId/chat` is the repair path any member may
call (idempotent, always owned by the trip's creator). For trips from before the
chat, run `npm run backfill:chat` (in the image:
`node dist/scripts/backfill-chat.js`); it exits 1 and lists trips still missing
a room or an owner of record, and is safe to re-run.

Config: `REALTIME_URL` (default `http://nexus-realtime:3000`),
`REALTIME_TIMEOUT_MS` (default 5000). nexus-realtime's `ALLOWED_CALLERS` must list
`nexus-vacations`.

## Destination info: distance, nearest airport, and a flight-search link

This service does not estimate or look up flight times or prices — both need
either a made-up model or a paid schedule feed, and neither belongs here (see
`src/destinations/`). Instead, every proposal in `GET /:id` carries a
`destination` object built entirely from **bundled, offline geography**:

- `country` — which country the pin falls in (point-in-polygon against a
  bundled Natural Earth boundary set, falling back to the nearest
  scheduled-service airport's country for a coastal miss or a small island
  the boundary data under-represents).
- `airport` — the nearest airport with real scheduled service, and how far it
  is from the actual pin (upgraded away from a tiny airstrip to a nearby
  larger airport when one exists — see `DestinationsService`).
- `distanceKm` — great-circle distance from the trip's departure country's
  closest large airport to the pin. `null` whenever there's no effective
  departure country (see below) or that country has no large/medium airport
  to measure from.
- `measuredFrom` — which origin airport `distanceKm` was measured from, so
  the number is explainable rather than a bare figure.
- `searchUrl` — a deep link to an external flight-search provider
  (Skyscanner by default), country to country, so pricing/booking/exact
  itineraries are answered by something that actually has that data. `null`
  unless both a departure and a resolved destination country are known.

No network call, account, API key, or quota is involved in any of the above —
the airport and country datasets are generated once at development time
(`npm run build:airports`, `npm run build:countries`; see `scripts/`), then
committed to `src/destinations/*.generated.json` and loaded once at boot.
They are third-party data, not covered by this repo's Apache-2.0 license
(details in [NOTICE](NOTICE)):

- `countries.generated.json`: country codes and names from
  [world-countries](https://github.com/mledoze/countries) (ODbL 1.0), boundaries
  from [Natural Earth](https://www.naturalearthdata.com/) (public domain) via
  [world-atlas](https://github.com/topojson/world-atlas). The file is a derivative
  database and stays under the [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
- `airports.generated.json`: from
  [airport-data-js](https://github.com/aashishvanand/airport-data-js)
  ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), a mirror of
  [OurAirports](https://ourairports.com/data/) (public domain).

The trip page credits both sources under the proposals.

## Place search

The one part of this service that talks to the outside world. `GET /places?q=`
is a thin, cached proxy in front of an external geocoder (Photon's public
instance by default), used by the map's search box so a member can type
"Cinque Terre" instead of hunting for it on a world map.

Deliberately kept out of `src/destinations/`, which is offline and synchronous
because `describe()` runs once per proposal on every trip load. The geocoding
client lives in `src/geocoding/` alongside the other outbound clients instead.

Results are normalised into this service's own shape — callers never see a
Photon payload, which is what makes `GEOCODER_URL` enough to swap providers or
point at a self-hosted Photon:

```json
{
  "id": "R5400890",
  "name": "Lisbon",
  "context": "Portugal",
  "lat": 38.7078,
  "lng": -9.1366,
  "bbox": [-9.2298, 38.6914, -9.0863, 38.7968],
  "countryCode": "PT",
  "kind": "city"
}
```

`bbox` is `[minLng, minLat, maxLng, maxLat]` — the same order as
`countries.generated.json`, and **not** the order Photon reports it in (it uses
an Elasticsearch envelope, `[west, north, east, south]`). It is omitted for
point features, and for boxes so wide they are useless to zoom to: Photon
widens any country straddling the antimeridian, such as Fiji, to the whole
globe. Callers fall back to flying to the point.

Results are deduped on what actually renders — name plus context. Photon
returns both the administrative county and the city for a place like Lisbon,
about 30 km apart but captioned identically, and two rows reading "Lisbon —
Portugal" look like a bug however far apart their coordinates are. The
settlement wins, since that is what someone planning a trip means by the name;
places that merely share a name keep their separate rows, because their context
differs.

A query's results are cached in-process (`GEOCODER_CACHE_TTL_MS`, bounded by
`GEOCODER_CACHE_MAX`) — shared across every user and tab, so the same search
typed by three people reaches the geocoder once. Empty results are cached, since
"no match" is a stable answer and type-ahead produces the same dead prefixes
constantly; failures never are.

When the geocoder is unreachable the endpoint returns **503**, not an empty
list. This is the one place the service deliberately does _not_ degrade
quietly: `200 []` would assert "there is no such place" when the truth is
"search is down", and those need different reactions from the user. Nothing
else is affected — the map, existing proposals, and the whole proposal flow
work exactly as before with search unavailable.

### Departure country

`Trip.originCountry` (ISO 3166-1 alpha-2, e.g. `"DE"`) is owner-set via
`PATCH /:id/settings`, and is nullable — with no departure country set,
proposals show country and nearest-airport info but no distance and no
search link.

Any member can temporarily view the trip as if departing from a different
country: `GET /:id?origin=<CODE>` recomputes every proposal's `distanceKm`,
`measuredFrom`, and `searchUrl` for that country, without touching the
trip's stored value. The response's `originOverridden` flag says whether the
current view reflects an override; `originCountry` is always the stored
value and `effectiveOriginCountry` is whichever one was actually used.

## Comments

`POST/GET /:id/proposals/:proposalId/comments` and
`DELETE /:id/proposals/:proposalId/comments/:commentId`. Any member —
including a read-only share — can comment; only the author or the trip
owner can delete a comment. Unlike votes, comment authorship is always
visible regardless of `anonymousVoting`, and commenting remains open even
after the trip is locked since it's discussion, not decision-making.

### Photo attachments

A comment carries up to **four images** — the point of arguing for a
destination is usually to show it. `body` and `photoFileIds` are each
optional, but a comment with neither is rejected: a photo needs no caption,
and an empty comment is nothing.

The bytes live in [nexus-files](https://github.com/JanikGeist/nexus-files),
and the two halves of the flow are deliberately asymmetric:

- **Uploading** does not touch this service. The browser posts the image
  straight to `POST /api/files/uploads` in the member's own session (as the
  plant photo uploader does) and sends the resulting id along with the
  comment. This service then asks nexus-files who owns that id and refuses
  anything not owned by the member attaching it — the ids come from the
  client, so that check is the only thing between a guessed id and this
  service serving someone's private file to a whole trip. Non-images are
  refused for the same reason the thread only ever renders `<img>`.
- **Reading** has to go through this service. nexus-files scopes a file to
  its owner, so every member _except_ the one who posted the image is
  refused there — a nexus-plants-style `photoUrl` would 403 for exactly the
  people the photo was posted for. `GET
/:id/proposals/:proposalId/comments/:commentId/attachments/:attachmentId/content`
  re-authorises against trip membership and proxies
  `GET /internal/files/:id/stream`. It is what `attachments[].url` points at;
  the nexus-files id is never sent to the browser, since nobody but the
  uploader could use it anyway. Responses are cached `private, max-age=300` —
  short, because this route is where a revoked share stops working.

The image belongs to whoever posted it and stays in their own drive, so they
can delete it later. The thread survives that: the proxy 404s that one
attachment and the frontend renders a placeholder, the same way a plant photo
degrades to `null` rather than breaking the page.

Uploads are downscaled in the browser before they are sent (~1600 px, JPEG,
EXIF rotation applied), which is also what keeps a long thread loadable.

`DELETE`ing a comment drops its attachment rows; the underlying files stay in
the uploader's drive, where they can delete them like any other file.

### Link previews

A comment body's **first** http(s) link is unfurled server-side into a preview
card — image, title, site — so the thread shows what someone meant without
anyone having to leave the app. One card per comment, as a messenger does; a
comment pasting five links would otherwise bury the thread.

Unfurling happens **after** the comment row is written, fire-and-forget, the
same way notifications are sent: the link starts `PENDING`, and a slow or
unreachable site never delays or fails posting. The row ends `READY` with what
was found, or `FAILED` — at which point the thread renders no card at all and
the URL simply stays a clickable link in the body, exactly as it did before
this feature existed.

Three resolvers, tried in order (`src/link-preview/resolvers/`):

- **Instagram** — the case this was built for. A plain GET of a post URL
  returns a login wall with no `og:` tags, so this fetches the public
  `/embed/captioned/` endpoint instead and reads the image, account and
  caption out of it. That endpoint is undocumented and Meta discourages its
  use, so **expect it to break one day**: the failure is contained to
  `status: FAILED` and a plain link, and nothing else in the thread notices.
- **YouTube** — the keyless public oEmbed endpoint, which returns the same
  fields as small JSON instead of half a megabyte of app shell, and changes
  shape far less often than the page markup.
- **Open Graph** — the fallback, and what does most of the work. Anything
  publishing `og:`/`twitter:` tags — Airbnb, Booking.com, TripAdvisor, blogs
  — previews with no site-specific code.

**Only `safe-fetch.ts` may call `fetch`.** Unfurling means requesting a URL a
member typed, from inside the Docker network where MySQL, Keycloak and every
other service are reachable by name, so that module refuses non-http(s)
schemes, non-web ports and URLs carrying credentials, and:

- **IPv4** is a denylist — loopback, RFC1918, link-local (including the cloud
  metadata address), CGNAT, multicast and reserved — applied to _every_ address
  a name resolves to, not just the first.
- **IPv6 is an allowlist**, `2000::/3` global unicast, and that asymmetry is
  deliberate. Matching IPv6 by text does not work: the URL parser re-serialises
  `[::ffff:127.0.0.1]` into `[::ffff:7f00:1]`, so a rule looking for a dotted
  quad never fires and loopback walks straight through. The same address has
  several more spellings (`::7f00:1`, `2002:7f00:1::`, `64:ff9b::7f00:1`), and
  enumerating them is a losing game — so the address is decoded to bytes and
  anything outside global unicast is refused by construction.
- Redirects are followed by hand so **every hop is re-checked** — a public host
  answering `302 Location: http://nexus-user/…` is the standard way past a
  check like this — under one deadline for the whole call.
- Bodies are capped while reading rather than trusting `Content-Length`.

`test/link-preview/safe-fetch.spec.ts` is the readable statement of all of it,
and it asserts through `new URL` rather than on bare strings, because the
re-serialisation above is exactly what a string-level test would hide.

**Parsing is bounded too.** `resolvers/html-meta.ts` reads meta tags with
regexes whose every quantifier has a limit, and only over the document's
`<head>`. Unbounded, they were quadratic on hostile input: one `<meta>` tag
padded to half a megabyte pinned the event loop for minutes, which is a denial
of service on the whole service reachable by pasting one link into a comment.

**Preview images are served as an allowlisted raster type** (`png`, `jpeg`,
`gif`, `webp`, `avif`), never as whatever the origin's header claimed. An
`image/` prefix test would admit `image/svg+xml`, which is a scriptable
document — and this route serves it from the app's own origin, so opening such
an image URL directly would run a third party's script under the SSO session.
The response carries `X-Content-Type-Options: nosniff` and an inline
`Content-Disposition`.

Known limitation, unchanged: the guard resolves a hostname and Node resolves it
again when it connects, so a zero-TTL name answering publicly the first time and
privately the second would get through. Closing that means dialling the vetted
IP and passing the hostname for SNI. The port allowlist is what bounds the
damage today.

Only the _URL_ of the preview image is stored, never the bytes. The image is
proxied through `GET
/:id/proposals/:proposalId/comments/:commentId/links/:linkId/image`, which
re-authorises trip membership exactly as the attachment route does and is what
`links[].imageUrl` points at. The origin's own URL is never sent to the
browser: it is usually a short-lived signed one, often hotlink-protected, and
always a third party with no business learning who is reading this trip.
Signed CDN URLs expire, which is the cost of not storing bytes — a stale one
is re-resolved from the original link and retried once before the route 404s
and the card drops its image.

Fetched images are held in a small byte-bounded, TTL'd in-process cache, in the
spirit of the geocoder's. The route is hit by an `<img>` tag, so without it
every member scrolling a thread re-fetches every card from its origin, and a
card whose image has died pays for the re-resolve each time — `Cache-Control`
only ever covers one browser re-reading its own copy.

Tunable via the `LINK_PREVIEW_*` settings in `.env.example`. `LINK_PREVIEW_ENABLED=false`
is a real kill switch: it stops new unfurls _and_ the image proxy, so no
already-stored card keeps making outbound requests. Every numeric setting must
be a positive integer — the service refuses to start otherwise, since a value
like `5mb` parses to `NaN` and would silently remove a cap rather than fail.

## Live channel: presence and push updates

A trip is planned by several people at once, so the page does not have to be
reloaded to find out what changed. Two routes carry it:

| Route                    | Direction       | Purpose                                                                    |
| ------------------------ | --------------- | -------------------------------------------------------------------------- |
| `GET /:tripId/events`    | server → client | Server-sent events: presence snapshots and every mutation any member makes |
| `POST /:tripId/presence` | client → server | Heartbeat, and what this viewer currently has open                         |

SSE rather than a WebSocket: the traffic is one-directional, and a plain `GET`
passes the existing Traefik + oauth2-proxy cookie gate with no upgrade handling
— the reverse direction is one small POST. Traefik's `vacations` service sets
`responseForwarding.flushInterval: 100ms` so frames are not buffered on the way
out.

**Payloads are ids, never rows.** A client that hears `vote.changed` re-fetches
the trip. That keeps the per-viewer shaping the read endpoints already do —
`myVote`, `voters` withheld under `anonymousVoting`, distances against that
viewer's own `?origin=` override — correct, instead of serialising a different
body per subscriber. `actorUserId` lets a client skip the echo of its own action.

**Presence is in-memory and per-process** (`src/live/presence.registry.ts`).
There is nothing worth persisting: if the process holding the sockets dies, the
clients reconnect and re-announce. It is keyed by connection rather than by
user, so one member with two tabs open is genuinely looking at two things and
closing one does not remove them. A connection with no heartbeat for
`PRESENCE_TTL_MS` (45s) is swept and its response closed, which makes the client
reconnect and re-join.

This does mean the roster and the fan-out are per-replica. nexus-vacations runs
a single container; scaling it out needs a shared bus behind `TripEventBus`
before either would be correct.

### Pings

`POST /:tripId/ping` with `{ lat, lng }` puts a transient marker on every open
map in the trip. Nothing is stored — a ping that arrives after you close the tab
never happened, which is exactly what separates it from a proposal: it is a
gesture for people planning together ("what about here?"), not a candidate to be
voted on.

It is the one event that carries its own content rather than an id, because
there is no row for a recipient to go and read. Any member may ping, read-only
ones included, on the same reasoning that lets them comment: it changes nothing
about the trip. One ping per member per second (`PING_MIN_INTERVAL_MS`) — a ping
costs nothing to send and appears on every screen in the trip, so that limit is
the only thing protecting the people watching. Over it, `429`.

Clients drop the marker after `PING_TTL_MS` (30s), which the event carries so
the policy stays server-side.

**Authorization.** Membership is checked at connect, and again every 5 minutes
on the open stream — a stream can otherwise outlive a revoked share by hours.
The stream sends a `revoked` frame and closes when it does. The heartbeat POST
deliberately skips the check: its connection id was minted by this process after
a membership check, is scoped to one trip, and is refused for any other
identity, so re-checking would put a nexus-sharing round-trip on a
20s-per-viewer loop. A stale id gets `410 Gone`, whose meaning to the client is
"reopen the stream", not "retry the beat".

## API

See `/docs` (Swagger) once running, or `src/trips/trips.controller.ts`.
Traefik strips the `/api/vacations` prefix before requests reach this
service (see `nexus-infra/traefik/dynamic/routers.yml`).

## Run locally

Start [nexus-infra](https://github.com/JanikGeist/nexus-infra) first (see its
README): it creates the Docker networks, MySQL with this service's database,
RabbitMQ and Keycloak. Then:

```bash
cp .env.example .env    # passwords from the nexus-infra .env
make -C ../nexus-infra keycloak-service-secret SERVICE=nexus-vacations   # → OIDC_CLIENT_SECRET in .env
docker compose build    # needs ~/.npm-token, see below
docker compose run --rm --no-deps nexus-vacations npx prisma migrate deploy   # the container doesn't migrate on start
docker compose up -d
curl http://nexus.localhost/api/vacations/health
```

The `@janikgeist/*` packages are installed from GitHub Packages, which needs a
token even for reading: a classic personal access token with only
`read:packages`, in `~/.npm-token` for the Docker build and in
`NODE_AUTH_TOKEN` for `npm ci`.

## Tests

```bash
npm ci
npm run lint:check && npm run typecheck && npm run format:check && npm test
```

The same checks run in CI on every pull request. These tests need no database or
broker.

```bash
npm run test:integration
```

The integration suites in `test/integration` need Docker: they start MySQL and
RabbitMQ (the production images) with
[`@janikgeist/nexus-testing`](https://github.com/JanikGeist/nexus-packages/tree/main/packages/testing)
and run the real app against them. What lives in other services is a stand-in:
nexus-sharing (membership, with its rules), nexus-files, nexus-realtime,
nexus-user and the geocoder. They check every trip route as an outsider (404,
the trip is not revealed) and as a read-only member (403 for changes; comments
are allowed), with nothing changed either way (a new route without an entry in
`ownership.int-spec.ts` fails). They also check that the migrations apply as a
production service user and match `schema.prisma`, and the file and user
cleanup consumers. CI runs them in their own job.

`npm run build:destination-data` regenerates the country and airport datasets
(see [Destination info](#destination-info-distance-nearest-airport-and-a-flight-search-link)).

## Configuration

Every variable is described in `.env.example`. The main ones:

| Variable                                               | Purpose                                                                                                    |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                         | MySQL connection string for the `nexus_vacations` schema                                                   |
| `OIDC_ISSUER`, `OIDC_JWKS_URL`                         | Verify the user's Keycloak access token                                                                    |
| `OIDC_CLIENT_SECRET`                                   | This service's Keycloak client, for its calls to nexus-sharing, nexus-files, nexus-user and nexus-realtime |
| `SHARING_URL`, `FILES_URL`, `USER_URL`, `REALTIME_URL` | The other services in the Docker network                                                                   |
| `AMQP_URL`                                             | RabbitMQ connection as broker user `vacations`                                                             |
| `GEOCODER_URL`                                         | Place search backend (default Photon's public instance)                                                    |
| `FLIGHT_SEARCH_URL_TEMPLATE`                           | The "Check flights" link (default Skyscanner)                                                              |
| `LINK_PREVIEW_ENABLED`                                 | Link previews in comments (`false` turns them off)                                                         |

This service needs its Keycloak client secret in
`OIDC_CLIENT_SECRET` (nexus-infra `make keycloak-services`), Keycloak must let
it call and exchange tokens for nexus-sharing (the same script), and
nexus-sharing's `ALLOWED_CALLERS` must include `nexus-vacations` — otherwise `GET /:id/access` and every
notification fan-out will fail (logged, not thrown — see the notifications
table above).

nexus-files' `ALLOWED_CALLERS` must include `nexus-vacations` too. Comment
photos are the one feature that does _not_ degrade quietly when that is
missing: attaching an image fails outright rather than posting a comment whose
photo can never be shown.

## License

[Apache License 2.0](LICENSE), see also [NOTICE](NOTICE). Provided as is,
without support. Contributions are not accepted
([CONTRIBUTING.md](CONTRIBUTING.md)); security issues go through
[SECURITY.md](SECURITY.md).
