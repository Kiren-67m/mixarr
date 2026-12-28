-- AlterTable
ALTER TABLE `subscription_results` ADD COLUMN `worker_action` VARCHAR(20) NULL;

-- AlterTable
ALTER TABLE `subscription_runs` ADD COLUMN `lidarr_added_count` INTEGER NULL;

-- AlterTable
ALTER TABLE `subscriptions` ADD COLUMN `counters_since` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ADD COLUMN `lidarr_added_total` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `review_queued_total` INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX `subscription_results_worker_action_id_idx` ON `subscription_results`(`worker_action`, `id`);
