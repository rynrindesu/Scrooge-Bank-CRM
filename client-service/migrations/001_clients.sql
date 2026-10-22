-- Apply once as clients_svc, inside a transaction.

-- Current assignment controls access; original creation remains audit history.
-- Agent UUIDs belong to user-service, so there are no cross-service foreign keys.
CREATE TABLE clients.client (
    client_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    assigned_agent_id UUID NOT NULL,
    created_by UUID NOT NULL,
    -- fullName is authoritative; extraction's proposed split may be incomplete.
    full_name TEXT NOT NULL,
    first_name TEXT,
    last_name TEXT,
    -- Cross-service reference only. NULL for clients created manually.
    onboarding_job_id UUID UNIQUE,
    identity_type TEXT NOT NULL,
    identity_number VARCHAR(32) NOT NULL,
    date_of_birth DATE NOT NULL,
    gender TEXT NOT NULL,
    country_of_birth TEXT,
    nationality VARCHAR(50),
    email VARCHAR(254) NOT NULL,
    phone_number VARCHAR(16) NOT NULL,
    address VARCHAR(100) NOT NULL,
    city VARCHAR(50) NOT NULL,
    state VARCHAR(50) NOT NULL,
    country VARCHAR(50) NOT NULL,
    postal_code VARCHAR(10) NOT NULL,
    employment_status TEXT NOT NULL,
    occupation VARCHAR(50),
    employer_name VARCHAR(100),
    source_of_income TEXT NOT NULL,
    annual_income_bracket TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'Active',
    -- Creation explicitly supplies Verified only after validation/review.
    verification_status TEXT NOT NULL DEFAULT 'Pending',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT client_full_name_check CHECK (char_length(btrim(full_name)) >= 1),
    CONSTRAINT client_first_name_check CHECK (
        first_name IS NULL OR char_length(btrim(first_name)) >= 1),
    CONSTRAINT client_last_name_check CHECK (
        last_name IS NULL OR char_length(btrim(last_name)) >= 1),
    CONSTRAINT client_identity_type_check CHECK (identity_type IN ('NRIC', 'Passport')),
    CONSTRAINT client_identity_number_check CHECK (char_length(btrim(identity_number)) > 0),
    -- Age at onboarding, email/identity formats and country-specific postal rules
    -- are validated by the backend, not by time-dependent CHECK expressions.
    CONSTRAINT client_date_of_birth_check CHECK (isfinite(date_of_birth)),
    CONSTRAINT client_gender_check CHECK (
        gender IN ('Male', 'Female', 'Non-binary', 'Prefer not to say')),
    CONSTRAINT client_country_of_birth_check CHECK (
        country_of_birth IS NULL OR char_length(btrim(country_of_birth)) >= 1),
    CONSTRAINT client_nationality_check CHECK (
        nationality IS NULL OR char_length(btrim(nationality)) >= 1),
    -- NRIC extraction supplies birthplace, not nationality. Do not infer one
    -- from the other. Passport extraction supplies its nationality code.
    CONSTRAINT client_passport_nationality_check CHECK (
        identity_type <> 'Passport' OR nationality IS NOT NULL),
    CONSTRAINT client_email_check CHECK (email = btrim(email) AND char_length(email) >= 3),
    -- Backend normalizes to +country-code-and-number, without spaces/hyphens.
    CONSTRAINT client_phone_number_check CHECK (phone_number ~ '^[+][1-9][0-9]{9,14}$'),
    CONSTRAINT client_phone_number_unique UNIQUE (phone_number),
    CONSTRAINT client_address_check CHECK (char_length(btrim(address)) >= 5),
    CONSTRAINT client_city_check CHECK (char_length(btrim(city)) >= 2),
    CONSTRAINT client_state_check CHECK (char_length(btrim(state)) >= 2),
    CONSTRAINT client_country_check CHECK (char_length(btrim(country)) >= 2),
    CONSTRAINT client_postal_code_check CHECK (char_length(btrim(postal_code)) >= 4),
    CONSTRAINT client_employment_status_check CHECK (
        employment_status IN ('Employed', 'Self-Employed', 'Unemployed', 'Retired', 'Student')),
    CONSTRAINT client_occupation_check CHECK (
        occupation IS NULL OR char_length(btrim(occupation)) >= 2),
    CONSTRAINT client_employer_name_check CHECK (
        employer_name IS NULL OR char_length(btrim(employer_name)) >= 2),
    CONSTRAINT client_employment_details_check CHECK (
        employment_status NOT IN ('Employed', 'Self-Employed')
        OR (occupation IS NOT NULL AND employer_name IS NOT NULL)),
    CONSTRAINT client_source_of_income_check CHECK (
        source_of_income IN ('Salary', 'Business Income', 'Investments', 'Pension', 'Family Support')),
    CONSTRAINT client_annual_income_bracket_check CHECK (annual_income_bracket IN (
        'Below SGD 30,000', 'SGD 30,000–49,999', 'SGD 50,000–74,999',
        'SGD 75,000–99,999', 'SGD 100,000–149,999', 'SGD 150,000 and above')),
    CONSTRAINT client_status_check CHECK (status IN ('Active', 'Deactivated')),
    CONSTRAINT client_verification_status_check CHECK (
        verification_status IN ('Pending', 'Verified', 'Rejected'))
);

CREATE UNIQUE INDEX client_email_unique ON clients.client (lower(email));
CREATE INDEX client_assignment_idx
    ON clients.client (assigned_agent_id, created_at DESC, client_id DESC);

-- Onboarding jobs belong to Documents Service.


-- Claim, business changes, audit and final result must commit together.
-- Authentication/current ownership must also be checked before replaying data.
CREATE TABLE clients.command_result (
    actor_id UUID NOT NULL,
    route TEXT NOT NULL,
    key_value UUID NOT NULL,
    request_hash VARCHAR(64) NOT NULL,
    response_status INTEGER,
    response_body JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    PRIMARY KEY (actor_id, route, key_value),
    CONSTRAINT command_result_route_check CHECK (char_length(btrim(route)) > 0),
    CONSTRAINT command_result_hash_check CHECK (request_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT command_result_status_check CHECK (response_status BETWEEN 200 AND 299),
    CONSTRAINT command_result_response_check CHECK (
        (response_status IS NULL) = (response_body IS NULL)),
    CONSTRAINT command_result_body_check CHECK (
        response_body IS NULL OR jsonb_typeof(response_body) = 'object')
);

CREATE INDEX command_result_created_at_idx ON clients.command_result (created_at);

CREATE TABLE clients.client_document (
    document_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    client_id UUID NOT NULL
        REFERENCES clients.client(client_id)
        ON DELETE RESTRICT,

    document_type TEXT NOT NULL,

    -- The file lives in S3; these fields identify it.
    bucket_name TEXT NOT NULL,
    object_key TEXT NOT NULL,
    object_version_id TEXT,

    content_type TEXT,
    size_bytes INTEGER,
    sha256 VARCHAR(64),

    source TEXT NOT NULL,

    -- Historical uploader identity, not the current access owner.
    -- User identities belong to User Service.
    uploaded_by UUID NOT NULL,

    -- Leave NULL when the actual upload time is unknown.
    uploaded_at TIMESTAMPTZ,
    expiry_date DATE,

    CONSTRAINT client_document_type_check CHECK (
        document_type IN ('NRIC', 'Passport')
    ),

    CONSTRAINT client_document_bucket_check CHECK (
        char_length(btrim(bucket_name)) > 0
    ),

    CONSTRAINT client_document_object_key_check CHECK (
        char_length(btrim(object_key)) > 0
    ),

    CONSTRAINT client_document_version_check CHECK (
        object_version_id IS NULL
        OR char_length(btrim(object_version_id)) > 0
    ),

    CONSTRAINT client_document_content_type_check CHECK (
        content_type IN (
            'image/jpeg',
            'image/png',
            'application/pdf'
        )
    ),

    CONSTRAINT client_document_size_check CHECK (
        size_bytes > 0
    ),

    CONSTRAINT client_document_sha256_check CHECK (
        sha256 ~ '^[0-9A-Fa-f]{64}$'
    ),

    CONSTRAINT client_document_source_check CHECK (
        source IN (
            'ManualUpload',
            'AutofillExtraction',
            'ClientSubmission'
        )
    ),

    CONSTRAINT client_document_upload_time_check CHECK (
        uploaded_at IS NULL OR isfinite(uploaded_at)
    ),

    CONSTRAINT client_document_expiry_date_check CHECK (
        expiry_date IS NULL OR isfinite(expiry_date)
    ),

    CONSTRAINT client_document_passport_expiry_check CHECK (
        document_type <> 'Passport'
        OR expiry_date IS NOT NULL
    )
);

CREATE INDEX client_document_client_idx
    ON clients.client_document (client_id);

CREATE FUNCTION clients.before_client_update() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.client_id IS DISTINCT FROM OLD.client_id
        OR NEW.created_by IS DISTINCT FROM OLD.created_by
        OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'Client ID, original creator and creation time cannot change';
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

CREATE TRIGGER client_before_update BEFORE UPDATE ON clients.client
    FOR EACH ROW EXECUTE FUNCTION clients.before_client_update();

-- Retain client records and documents instead of deleting them.
-- P1001 identifies a blocked deletion or truncation.
CREATE FUNCTION clients.reject_retained_record_removal()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION USING
        ERRCODE = 'P1001',
        MESSAGE = format(
            '%s is not allowed on %I.%I',
            TG_OP, TG_TABLE_SCHEMA, TG_TABLE_NAME
        );
END;
$$;

CREATE TRIGGER client_before_delete
    BEFORE DELETE ON clients.client
    FOR EACH ROW
    EXECUTE FUNCTION clients.reject_retained_record_removal();

CREATE TRIGGER client_before_truncate
    BEFORE TRUNCATE ON clients.client
    FOR EACH STATEMENT
    EXECUTE FUNCTION clients.reject_retained_record_removal();

CREATE TRIGGER client_document_before_delete
    BEFORE DELETE ON clients.client_document
    FOR EACH ROW
    EXECUTE FUNCTION clients.reject_retained_record_removal();

CREATE TRIGGER client_document_before_truncate
    BEFORE TRUNCATE ON clients.client_document
    FOR EACH STATEMENT
    EXECUTE FUNCTION clients.reject_retained_record_removal();

-- CRM account records; funding and core-banking provisioning are separate integrations.
CREATE TABLE clients.account (
    account_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES clients.client(client_id) ON DELETE RESTRICT,
    account_type TEXT NOT NULL CHECK (account_type IN ('Savings', 'Checking', 'Business')),
    currency TEXT NOT NULL CHECK (currency IN ('SGD', 'USD', 'EUR', 'GBP')),
    branch_id VARCHAR(32) NOT NULL CHECK (branch_id ~ '^[A-Z0-9][A-Z0-9-]{0,31}$'),
    status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Closed')),
    created_by UUID NOT NULL,
    opened_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX account_client_idx ON clients.account (client_id, opened_at DESC, account_id DESC);

CREATE FUNCTION clients.before_account_update() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.account_id IS DISTINCT FROM OLD.account_id
        OR NEW.client_id IS DISTINCT FROM OLD.client_id
        OR NEW.created_by IS DISTINCT FROM OLD.created_by
        OR NEW.opened_at IS DISTINCT FROM OLD.opened_at THEN
        RAISE EXCEPTION 'Account identity, client, creator and opening time cannot change';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER account_before_update BEFORE UPDATE ON clients.account
    FOR EACH ROW EXECUTE FUNCTION clients.before_account_update();
CREATE TRIGGER account_before_delete BEFORE DELETE ON clients.account
    FOR EACH ROW EXECUTE FUNCTION clients.reject_retained_record_removal();
CREATE TRIGGER account_before_truncate BEFORE TRUNCATE ON clients.account
    FOR EACH STATEMENT EXECUTE FUNCTION clients.reject_retained_record_removal();
