-- SQL integration checks for a disposable database after shared setup + all migrations applied as clients_svc.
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

CREATE FUNCTION pg_temp.new_document(target_client UUID, overrides JSONB DEFAULT '{}'::JSONB)
RETURNS UUID LANGUAGE plpgsql AS $$
DECLARE inserted_id UUID;
DECLARE payload JSONB;
BEGIN
    payload := jsonb_build_object(
        'client_id', target_client, 'document_type', 'NRIC',
        'bucket_name', 'test-documents', 'object_key', 'test/nric-front.jpg',
        'source', 'ManualUpload',
        'uploaded_by', '11111111-1111-4111-8111-111111111111'
    ) || overrides;
    -- Omit document_id to exercise the database-generated default.
    INSERT INTO clients.client_document (
        client_id, document_type, bucket_name, object_key, object_version_id,
        content_type, size_bytes, sha256, source, uploaded_by, uploaded_at, expiry_date
    ) SELECT
        d.client_id, d.document_type, d.bucket_name, d.object_key, d.object_version_id,
        d.content_type, d.size_bytes, d.sha256, d.source, d.uploaded_by, d.uploaded_at, d.expiry_date
      FROM jsonb_populate_record(NULL::clients.client_document, payload) AS d
      RETURNING document_id INTO inserted_id;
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
        '{"identity_type":"Passport","nationality":"Sweden","country_of_birth":null}');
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
    PERFORM pg_temp.expect_error('DELETE FROM clients.client', 'P1001');
    -- account references client, so it must be listed for the trigger (not the FK) to answer.
    PERFORM pg_temp.expect_error('TRUNCATE clients.client, clients.client_document, clients.account', 'P1001');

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

DO $document_tests$
DECLARE target_client UUID;
DECLARE first_document UUID;
DECLARE required_field TEXT;
DECLARE invalid_payload JSONB;
DECLARE rollback_client UUID;
BEGIN
    target_client := pg_temp.new_client('{"email":"documents@example.invalid"}');
    first_document := pg_temp.new_document(target_client);
    IF first_document IS NULL OR NOT EXISTS (
        SELECT FROM clients.client_document
        WHERE document_id = first_document AND client_id = target_client
            AND object_version_id IS NULL AND content_type IS NULL
            AND size_bytes IS NULL AND sha256 IS NULL
            AND uploaded_at IS NULL AND expiry_date IS NULL
    ) THEN
        RAISE EXCEPTION 'Document ID/defaults/optional fields contract failed';
    END IF;

    -- A client can have multiple files of the same type (for example, front/back).
    PERFORM pg_temp.new_document(target_client,
        '{"object_key":"test/nric-back.png","content_type":"image/png","source":"ClientSubmission"}');
    PERFORM pg_temp.new_document(target_client,
        '{"document_type":"Passport","expiry_date":"2030-01-01","content_type":"application/pdf",
          "object_key":"test/passport.pdf","source":"AutofillExtraction","object_version_id":"test-version"}');
    IF (SELECT count(*) FROM clients.client_document WHERE client_id = target_client) <> 3 THEN
        RAISE EXCEPTION 'Multiple documents per client were not retained';
    END IF;

    UPDATE clients.client_document SET content_type = 'image/jpeg', size_bytes = 2048,
        sha256 = repeat('A1', 32), uploaded_at = '2026-01-01T12:00:00Z'
        WHERE document_id = first_document;
    IF NOT EXISTS (SELECT FROM clients.client_document
        WHERE document_id = first_document AND content_type = 'image/jpeg'
            AND size_bytes = 2048 AND sha256 = repeat('A1', 32)
            AND uploaded_at = '2026-01-01T12:00:00Z'::timestamptz) THEN
        RAISE EXCEPTION 'Runtime document update/read failed';
    END IF;

    FOREACH required_field IN ARRAY ARRAY[
        'client_id', 'document_type', 'bucket_name', 'object_key', 'source', 'uploaded_by'
    ] LOOP
        PERFORM pg_temp.expect_error(format(
            'SELECT pg_temp.new_document(%L, %L::jsonb)', target_client,
            jsonb_build_object(required_field, NULL)), '23502');
    END LOOP;
    PERFORM pg_temp.expect_error(format(
        'SELECT pg_temp.new_document(%L)', gen_random_uuid()), '23503');

    FOR invalid_payload IN SELECT value FROM jsonb_array_elements('[
        {"document_type":"Passport"},
        {"document_type":"DrivingLicence"},
        {"source":"Unknown"},
        {"bucket_name":" "},
        {"object_key":" "},
        {"object_version_id":" "},
        {"content_type":"text/plain"},
        {"size_bytes":0},
        {"size_bytes":-1},
        {"sha256":"abc"},
        {"uploaded_at":"infinity"},
        {"expiry_date":"infinity"}
    ]'::jsonb) LOOP
        PERFORM pg_temp.expect_error(format(
            'SELECT pg_temp.new_document(%L, %L::jsonb)', target_client, invalid_payload), '23514');
    END LOOP;
    PERFORM pg_temp.expect_error(format(
        'SELECT pg_temp.new_document(%L, %L::jsonb)', target_client,
        jsonb_build_object('sha256', repeat('z', 64))), '23514');
    PERFORM pg_temp.expect_error('DELETE FROM clients.client_document', 'P1001');
    PERFORM pg_temp.expect_error('TRUNCATE clients.client_document', 'P1001');

    -- Invalid later document rolls back the client and an earlier valid document.
    BEGIN
        rollback_client := pg_temp.new_client('{"email":"document-rollback@example.invalid"}');
        PERFORM pg_temp.new_document(rollback_client);
        PERFORM pg_temp.new_document(rollback_client, '{"document_type":"Passport"}');
        RAISE EXCEPTION 'Passport without expiry was accepted';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    IF EXISTS (SELECT FROM clients.client WHERE email = 'document-rollback@example.invalid')
        OR EXISTS (SELECT FROM clients.client_document WHERE client_id = rollback_client) THEN
        RAISE EXCEPTION 'Client or document survived failed document transaction';
    END IF;
    RAISE NOTICE 'Document SQL integration checks passed';
END;
$document_tests$;

-- 002: deactivation keeps the row and requires a 1-500 character reason.
DO $deactivation_tests$
DECLARE target UUID;
BEGIN
    target := pg_temp.new_client('{"email":"deactivation@example.invalid"}');
    PERFORM pg_temp.expect_error(format(
        'UPDATE clients.client SET status = %L WHERE client_id = %L', 'Deactivated', target), '23514');
    PERFORM pg_temp.expect_error(format(
        'UPDATE clients.client SET status = %L, deactivation_reason = %L WHERE client_id = %L',
        'Deactivated', '   ', target), '23514');
    PERFORM pg_temp.expect_error(format(
        'UPDATE clients.client SET status = %L, deactivation_reason = %L WHERE client_id = %L',
        'Deactivated', repeat('x', 501), target), '23514');
    UPDATE clients.client SET status = 'Deactivated', deactivation_reason = 'Moved overseas'
        WHERE client_id = target;
    RAISE NOTICE 'Deactivation SQL checks passed';
END;
$deactivation_tests$;

-- 003: accounts require an initial deposit of 0.00 or more, and closure requires a reason.
DO $account_tests$
DECLARE target UUID;
DECLARE opened UUID;
BEGIN
    target := pg_temp.new_client('{"email":"account-closure@example.invalid"}');
    PERFORM pg_temp.expect_error(format(
        'INSERT INTO clients.account (client_id, account_type, currency, branch_id, created_by)
         VALUES (%L, %L, %L, %L, %L)', target, 'Savings', 'SGD', 'BR-1', target), '23502');
    PERFORM pg_temp.expect_error(format(
        'INSERT INTO clients.account (client_id, account_type, currency, branch_id, initial_deposit, created_by)
         VALUES (%L, %L, %L, %L, %s, %L)', target, 'Savings', 'SGD', 'BR-1', '-0.01', target), '23514');
    INSERT INTO clients.account (client_id, account_type, currency, branch_id, initial_deposit, created_by)
        VALUES (target, 'Savings', 'SGD', 'BR-1', 0.00, target) RETURNING account_id INTO opened;
    PERFORM pg_temp.expect_error(format(
        'UPDATE clients.account SET status = %L WHERE account_id = %L', 'Closed', opened), '23514');
    PERFORM pg_temp.expect_error(format(
        'UPDATE clients.account SET status = %L, closure_reason = %L WHERE account_id = %L',
        'Closed', repeat('x', 501), opened), '23514');
    UPDATE clients.account SET status = 'Closed', closure_reason = 'Client request' WHERE account_id = opened;
    PERFORM pg_temp.expect_error(format('DELETE FROM clients.account WHERE account_id = %L', opened), 'P1001');
    RAISE NOTICE 'Account deposit and closure SQL checks passed';
END;
$account_tests$;
RESET ROLE;

-- The retention trigger also rejects deletion by the administrator.
SELECT pg_temp.expect_error(
    $$DELETE FROM clients.client WHERE email = 'documents@example.invalid'$$, 'P1001');
ROLLBACK;
