CREATE TABLE IF NOT EXISTS "dw_ontology_workbench" (
  "workspace_id" TEXT NOT NULL,
  "record_kind" TEXT NOT NULL,
  "record_id" TEXT NOT NULL,
  "name_key" TEXT NOT NULL,
  "body_json" TEXT NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("workspace_id", "record_kind", "record_id"),
  UNIQUE ("workspace_id", "record_kind", "name_key")
);
