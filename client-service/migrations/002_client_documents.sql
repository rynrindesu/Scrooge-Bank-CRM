-- Apply once, after migration 001, inside a transaction.
-- Run as the migration/admin identity, not clients_svc.

DO $$
BEGIN
    IF current_user = 'clients_svc'
        OR session_user = 'clients_svc' THEN
        RAISE EXCEPTION
            'Run migrations as the migration/admin identity, not clients_svc';
    END IF;

    IF to_regclass('clients.client') IS NULL THEN
        RAISE EXCEPTION
            'Apply migration 001_clients.sql before this migration';
    END IF;
END;
$$;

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

REVOKE ALL ON clients.client_document FROM PUBLIC, clients_svc;

GRANT SELECT, INSERT, UPDATE
    ON clients.client_document
    TO clients_svc;
