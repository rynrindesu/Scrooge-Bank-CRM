-- SQL integration checks for a disposable database after setup + migration 001.
-- Run with psql -X -v ON_ERROR_STOP=1 -f this-file.sql as its test administrator.
-- Test data and helper functions are rolled back. Never target shared/live data.
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.expect_error(statement TEXT, expected_state TEXT)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE actual_state TEXT;
BEGIN
    BEGIN
        EXECUTE statement;
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS actual_state = RETURNED_SQLSTATE;
        IF actual_state <> expected_state THEN
            RAISE EXCEPTION 'Expected SQLSTATE %, got %: %', expected_state, actual_state, SQLERRM;
        END IF;
        RETURN;
    END;
    RAISE EXCEPTION 'Expected SQLSTATE %, but statement succeeded: %', expected_state, statement;
END;
$$;

CREATE TEMP SEQUENCE client_phone_seq START 6500000000;
GRANT USAGE ON SEQUENCE pg_temp.client_phone_seq TO clients_svc;

CREATE FUNCTION pg_temp.new_client(overrides JSONB DEFAULT '{}'::JSONB)
RETURNS UUID LANGUAGE plpgsql AS $$
DECLARE inserted_id UUID;
DECLARE payload JSONB;
BEGIN
    payload := jsonb_build_object(
        'client_id', gen_random_uuid(),
        'assigned_agent_id', '11111111-1111-4111-8111-111111111111',
        'created_by', '11111111-1111-4111-8111-111111111111',
        'full_name', 'Test Client', 'first_name', 'Test', 'last_name', 'Client',
        'identity_type', 'NRIC', 'identity_number', 'TEST-SPECIMEN',
        'date_of_birth', '1990-01-01', 'gender', 'Prefer not to say',
        'nationality', 'Singaporean',
        'email', gen_random_uuid()::TEXT || '@example.invalid',
        'phone_number', '+' || nextval('pg_temp.client_phone_seq')::TEXT,
        'address', 'Example Road', 'city', 'Singapore', 'state', 'Singapore',
        'country', 'Singapore', 'postal_code', '123456',
        'employment_status', 'Student', 'source_of_income', 'Family Support',
        'annual_income_bracket', 'Below SGD 30,000',
        'status', 'Active', 'verification_status', 'Verified',
        'created_at', now() - interval '1 day', 'updated_at', now() - interval '1 day'
    ) || overrides;
    INSERT INTO clients.client
        SELECT (jsonb_populate_record(NULL::clients.client, payload)).*
        RETURNING client_id INTO inserted_id;
    RETURN inserted_id;
END;
$$;

-- Validate under the application's actual database privileges.
SET LOCAL ROLE clients_svc;
DO $tests$
#variable_conflict use_variable
DECLARE client_id UUID;
DECLARE command_key UUID := gen_random_uuid();
DECLARE onboarding_job_id UUID := gen_random_uuid();
DECLARE original_creator UUID := '11111111-1111-4111-8111-111111111111';
DECLARE reassigned_agent UUID := '22222222-2222-4222-8222-222222222222';
BEGIN
    client_id := pg_temp.new_client('{"email":"first@example.invalid"}');
    PERFORM pg_temp.new_client('{"email":"second@example.invalid"}');

    -- Case-insensitive email and canonical-phone uniqueness, including NULL safety.
    PERFORM pg_temp.expect_error(
        $$SELECT pg_temp.new_client('{"email":"FIRST@example.invalid"}')$$, '23505');
    PERFORM pg_temp.expect_error(format(
        'SELECT pg_temp.new_client(%L::jsonb)',
        jsonb_build_object('phone_number', (SELECT c.phone_number FROM clients.client c WHERE c.client_id = client_id))), '23505');
    -- Automated onboarding retains the full name even when no split is known.
    PERFORM pg_temp.new_client('{"full_name":"SUKARNO","first_name":null,"last_name":null}');
    PERFORM pg_temp.new_client(jsonb_build_object(
        'full_name', 'A O''Neil-Smith', 'first_name', 'A', 'last_name', 'O''Neil-Smith'));
    PERFORM pg_temp.new_client('{"full_name":"李 明","first_name":"明","last_name":"李"}');
    PERFORM pg_temp.expect_error(
        $$SELECT pg_temp.new_client('{"full_name":null}')$$, '23502');
    PERFORM pg_temp.expect_error(
        $$SELECT pg_temp.new_client('{"full_name":" "}')$$, '23514');
    PERFORM pg_temp.expect_error(
        $$SELECT pg_temp.new_client('{"first_name":" "}')$$, '23514');
    PERFORM pg_temp.expect_error(
        $$SELECT pg_temp.new_client('{"last_name":" "}')$$, '23514');

    -- NRIC birthplace is not nationality; passport nationality stays required.
    PERFORM pg_temp.new_client('{"nationality":null,"country_of_birth":"SINGAPORE"}');
    PERFORM pg_temp.new_client(
        '{"identity_type":"Passport","nationality":"UTO","country_of_birth":null}');
    PERFORM pg_temp.expect_error(
        $$SELECT pg_temp.new_client('{"identity_type":"Passport","nationality":null}')$$, '23514');
    PERFORM pg_temp.expect_error(
        $$SELECT pg_temp.new_client('{"nationality":" "}')$$, '23514');
    PERFORM pg_temp.expect_error(
        $$SELECT pg_temp.new_client('{"country_of_birth":" "}')$$, '23514');

    -- Multiple manual clients can omit a job; one job cannot create two clients.
    PERFORM pg_temp.new_client(jsonb_build_object('onboarding_job_id', onboarding_job_id));
    PERFORM pg_temp.expect_error(format(
        'SELECT pg_temp.new_client(%L::jsonb)',
        jsonb_build_object('onboarding_job_id', onboarding_job_id)), '23505');
    PERFORM pg_temp.expect_error(
        $$SELECT pg_temp.new_client('{"employment_status":"Employed"}')$$, '23514');
    PERFORM pg_temp.expect_error(
        $$SELECT pg_temp.new_client('{"employment_status":"Self-Employed","occupation":"Writer","employer_name":" "}')$$, '23514');
    PERFORM pg_temp.new_client('{"employment_status":"Employed","occupation":"Writer","employer_name":"Example Company"}');
    PERFORM pg_temp.new_client('{"employment_status":"Retired","source_of_income":"Pension"}');
    PERFORM pg_temp.expect_error(
        $$SELECT pg_temp.new_client('{"status":"Unknown"}')$$, '23514');
    PERFORM pg_temp.expect_error(
        $$SELECT pg_temp.new_client('{"verification_status":"Unknown"}')$$, '23514');

    UPDATE clients.client c SET assigned_agent_id = reassigned_agent WHERE c.client_id = client_id;
    IF NOT EXISTS (SELECT FROM clients.client c WHERE c.client_id = client_id
        AND c.assigned_agent_id = reassigned_agent AND c.created_by = original_creator
        AND c.updated_at = now()) THEN
        RAISE EXCEPTION 'Reassignment/history/timestamp contract failed';
    END IF;
    PERFORM pg_temp.expect_error(format(
        'UPDATE clients.client SET created_by = %L WHERE client_id = %L', reassigned_agent, client_id), 'P0001');

    INSERT INTO clients.command_result (actor_id, route, key_value, request_hash)
    VALUES (original_creator, 'POST /api/clients', command_key, repeat('b', 64));
    PERFORM pg_temp.expect_error(format(
        'UPDATE clients.command_result SET response_status=201 WHERE key_value=%L', command_key), '23514');
    UPDATE clients.command_result SET response_status = 201,
        response_body = jsonb_build_object('clientId', client_id) WHERE key_value = command_key;
    PERFORM pg_temp.expect_error(format(
        'INSERT INTO clients.command_result (actor_id,route,key_value,request_hash)
         VALUES (%L,''POST /api/clients'',%L,%L)', original_creator, command_key, repeat('b', 64)), '23505');
    -- Same UUID key is independent for another actor.
    INSERT INTO clients.command_result (actor_id, route, key_value, request_hash)
    VALUES (reassigned_agent, 'POST /api/clients', command_key, repeat('b', 64));

    INSERT INTO clients.audit_log (crud_action, entity_id, agent_id)
    VALUES ('Read', client_id::TEXT, reassigned_agent::TEXT);
    PERFORM pg_temp.expect_error('UPDATE clients.audit_log SET agent_id=''changed''', '42501');
    PERFORM pg_temp.expect_error('DELETE FROM clients.audit_log', '42501');
    PERFORM pg_temp.expect_error('TRUNCATE clients.audit_log', '42501');
    PERFORM pg_temp.expect_error('DELETE FROM clients.client', '42501');
    PERFORM pg_temp.expect_error('CREATE TABLE clients.runtime_must_not_create (id integer)', '42501');
    PERFORM pg_temp.expect_error('ALTER TABLE clients.client DISABLE TRIGGER client_before_update', '42501');

    -- Failed audit insert must roll back the client inserted in the same unit.
    BEGIN
        PERFORM pg_temp.new_client('{"email":"rollback@example.invalid"}');
        INSERT INTO clients.audit_log (crud_action, entity_id, agent_id)
        VALUES ('InvalidAction', 'rollback-test', original_creator::TEXT);
        RAISE EXCEPTION 'Invalid audit action was accepted';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    IF EXISTS (SELECT FROM clients.client WHERE email = 'rollback@example.invalid') THEN
        RAISE EXCEPTION 'Client survived failed audit transaction';
    END IF;
    RAISE NOTICE 'Client SQL integration checks passed';
END;
$tests$;
RESET ROLE;
ROLLBACK;
