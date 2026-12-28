-- Historical runs cannot distinguish new review items from previews.
ALTER TABLE `subscription_runs` ADD COLUMN `queued_count` INTEGER NULL;
