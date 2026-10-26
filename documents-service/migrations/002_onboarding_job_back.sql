-- documents-service: optional back of an NRIC on an onboarding job
--
-- The back of a Singapore NRIC carries the holder's address. When the agent
-- uploads it, crm-extraction reads the address and postal code from it as well
-- as the identity fields from the front. Passports have no back to upload.
-- The back sits under the job's own prefix like the front; its S3 event is
-- ignored, and extraction (triggered by the front) reads both.

ALTER TABLE onboarding_job ADD COLUMN back_object_key text;

ALTER TABLE onboarding_job ADD CONSTRAINT onboarding_job_back_key
  CHECK (back_object_key IS NULL
         OR (doc_type = 'NRIC' AND back_object_key = 'onboarding/' || job_id::text || '/document-back'));
