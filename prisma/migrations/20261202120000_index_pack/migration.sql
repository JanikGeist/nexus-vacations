-- A trip's proposals and a proposal's comments are listed by created_at:
-- (trip_id, created_at) and (proposal_id, created_at) return them in order
-- instead of sorting. The user cleanup updates and deletes by
-- proposals.created_by and the user_id of votes, runoff votes and comments;
-- without an index each one scans the table and locks every scanned row
-- inside the cleanup transaction. proposals_trip_id_idx and
-- comments_proposal_id_idx are left prefixes of other indexes, which also
-- serve their foreign keys, so the new ones are added in the same statement
-- before the old ones go. Each table is changed in one ALTER: secondary index
-- changes run in place without blocking reads or writes.
ALTER TABLE `proposals`
    ADD INDEX `proposals_trip_id_created_at_idx`(`trip_id`, `created_at`),
    ADD INDEX `proposals_created_by_idx`(`created_by`),
    DROP INDEX `proposals_trip_id_idx`;

ALTER TABLE `votes` ADD INDEX `votes_user_id_idx`(`user_id`);

ALTER TABLE `runoff_votes` ADD INDEX `runoff_votes_user_id_idx`(`user_id`);

ALTER TABLE `comments`
    ADD INDEX `comments_proposal_id_created_at_idx`(`proposal_id`, `created_at`),
    ADD INDEX `comments_user_id_idx`(`user_id`),
    DROP INDEX `comments_proposal_id_idx`;
