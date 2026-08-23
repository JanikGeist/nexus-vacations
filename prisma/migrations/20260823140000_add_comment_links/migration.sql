-- CreateTable
CREATE TABLE `comment_links` (
    `id` VARCHAR(191) NOT NULL,
    `comment_id` VARCHAR(191) NOT NULL,
    `url` VARCHAR(2048) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'PENDING',
    `site_name` VARCHAR(100) NULL,
    `title` VARCHAR(300) NULL,
    `description` VARCHAR(500) NULL,
    `image_url` VARCHAR(2048) NULL,
    `resolved_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `comment_links_comment_id_idx`(`comment_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `comment_links` ADD CONSTRAINT `comment_links_comment_id_fkey` FOREIGN KEY (`comment_id`) REFERENCES `comments`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
