-- Runs once, when the test Postgres container is first created. The team's SQL
-- is mounted as a folder at /sql, so setup-schemas.sql can include
-- setup-users.sql with \ir. local-passwords.sql reads the *_DB_PASSWORD
-- variables set in docker-compose.yml.
\i /sql/setup-schemas.sql
\i /sql/local-passwords.sql
