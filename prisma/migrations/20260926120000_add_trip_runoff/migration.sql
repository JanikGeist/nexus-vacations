-- A runoff breaks a stalemate: the owner marks some proposals as finalists and
-- every member gets one vote among them until the trip is locked.

-- AlterTable
ALTER TABLE `proposals` ADD COLUMN `is_finalist` BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE `runoff_votes` (
    `id` VARCHAR(191) NOT NULL,
    `trip_id` VARCHAR(191) NOT NULL,
    `proposal_id` VARCHAR(191) NOT NULL,
    `user_id` VARCHAR(191) NOT NULL,
    `username` VARCHAR(150) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `runoff_votes_proposal_id_idx`(`proposal_id`),
    UNIQUE INDEX `runoff_votes_trip_id_user_id_key`(`trip_id`, `user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `runoff_votes` ADD CONSTRAINT `runoff_votes_trip_id_fkey` FOREIGN KEY (`trip_id`) REFERENCES `trips`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `runoff_votes` ADD CONSTRAINT `runoff_votes_proposal_id_fkey` FOREIGN KEY (`proposal_id`) REFERENCES `proposals`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
