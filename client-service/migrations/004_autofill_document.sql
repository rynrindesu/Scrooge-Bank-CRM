-- Apply once as clients_svc, inside a transaction, after 003_account_deposit_and_closure.sql.

-- Path 2 (Feature 6 confirm): the ClientDocument keeps what Textract extracted and
-- its overall confidence. Both stay NULL for ManualUpload documents (Feature 2 spec).
ALTER TABLE clients.client_document ADD COLUMN extracted_fields JSONB;
ALTER TABLE clients.client_document ADD COLUMN confidence_score NUMERIC(5,2);
ALTER TABLE clients.client_document ADD CONSTRAINT client_document_extracted_fields_check CHECK (
    extracted_fields IS NULL OR jsonb_typeof(extracted_fields) = 'object');
ALTER TABLE clients.client_document ADD CONSTRAINT client_document_confidence_score_check CHECK (
    confidence_score IS NULL OR confidence_score BETWEEN 0 AND 100);
ALTER TABLE clients.client_document ADD CONSTRAINT client_document_autofill_only_check CHECK (
    source = 'AutofillExtraction'
    OR (extracted_fields IS NULL AND confidence_score IS NULL));
