For an Aurora deployment, download the official RDS global CA bundle as `certs/global-bundle.pem`:
https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
Set DB_SSL=true and DB_SSL_CA=/app/certs/global-bundle.pem.
The existing .gitignore excludes *.pem; deliberately add only the public CA bundle if the team decides to version it.
Local PostgreSQL development uses DB_SSL=false and does not need this file.
