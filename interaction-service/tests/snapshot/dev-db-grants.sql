-- Local dev only: grant interactions_svc access to the tables created by the migration.
GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA interactions TO interactions_svc;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA interactions TO interactions_svc;
