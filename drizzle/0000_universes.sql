CREATE TABLE `universes` (
  `owner` text NOT NULL,
  `id` text NOT NULL,
  `title` text NOT NULL,
  `revision` integer NOT NULL,
  `payload` text NOT NULL,
  `updated_at` text NOT NULL,
  PRIMARY KEY (`owner`, `id`)
);
