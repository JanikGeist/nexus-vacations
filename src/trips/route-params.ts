/**
 * Route parameter patterns shared by every controller mounted under the
 * stripped `/api/vacations` prefix.
 *
 * Traefik strips the whole prefix, so the primary resource sits at the root
 * (`/api/vacations` -> list) and a bare `:tripId` would happily swallow the
 * sibling `/health` route regardless of controller registration order.
 * Constraining ids to a UUID shape is what keeps that from happening.
 */
const UUID =
  "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";

export const TRIP_ID = `:tripId(${UUID})`;
export const PROPOSAL_ID = `:proposalId(${UUID})`;
export const COMMENT_ID = `:commentId(${UUID})`;
export const ATTACHMENT_ID = `:attachmentId(${UUID})`;
export const LINK_ID = `:linkId(${UUID})`;
export const SHARE_ID = `:shareId(${UUID})`;
