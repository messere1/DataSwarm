CREATE TABLE IF NOT EXISTS `dw_ontology_workbench` (
  `workspace_id` VARCHAR(128) NOT NULL,
  `record_kind` VARCHAR(32) NOT NULL,
  `record_id` VARCHAR(191) NOT NULL,
  `name_key` VARCHAR(64) NOT NULL,
  `body_json` LONGTEXT NOT NULL,
  `revision` INT NOT NULL DEFAULT 1,
  `created_at` VARCHAR(30) NOT NULL,
  `updated_at` VARCHAR(30) NOT NULL,
  PRIMARY KEY (`workspace_id`, `record_kind`, `record_id`),
  UNIQUE KEY `idx_ontology_name` (`workspace_id`, `record_kind`, `name_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
