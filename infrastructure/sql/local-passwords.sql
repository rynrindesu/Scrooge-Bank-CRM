-- Local development only (docker-compose). Never run against AWS.
ALTER ROLE users_svc PASSWORD 'localdev';
ALTER ROLE clients_svc PASSWORD 'localdev';
ALTER ROLE transactions_svc PASSWORD 'localdev';
ALTER ROLE scoring_svc PASSWORD 'localdev';
ALTER ROLE interactions_svc PASSWORD 'localdev';
ALTER ROLE documents_svc PASSWORD 'localdev';
