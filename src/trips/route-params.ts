/**
 * Route parameters shared by every controller mounted under the stripped
 * `/api/vacations` prefix. Each is read with UuidParam from nexus-http (a
 * malformed id is a 404, as when the inline route pattern didn't match).
 *
 * Traefik strips the whole prefix, so the primary resource sits at the root
 * (`/api/vacations` -> list) and `:tripId` would swallow the sibling `/health`
 * route if it were registered first. Express 5 (NestJS 11) no longer takes an
 * inline pattern like `:tripId(<uuid>)`, so that now rests on registration
 * order: HealthModule is imported before the trips module (app.e2e covers it).
 */
export const TRIP_ID = ":tripId";
export const PROPOSAL_ID = ":proposalId";
export const COMMENT_ID = ":commentId";
export const ATTACHMENT_ID = ":attachmentId";
export const LINK_ID = ":linkId";
export const SHARE_ID = ":shareId";
