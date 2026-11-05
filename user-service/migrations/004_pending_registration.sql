-- Invitations are not completed registrations, including the initial Root Admin.
ALTER TABLE "user"
  DROP CONSTRAINT user_status_check,
  DROP CONSTRAINT user_check,
  DROP CONSTRAINT user_check1,
  ALTER COLUMN status SET DEFAULT 'PendingRegistration',
  ADD CONSTRAINT user_status_check CHECK (status IN ('PendingRegistration', 'Active', 'Disabled')),
  ADD CONSTRAINT user_root_admin_check CHECK (NOT is_root_admin OR
    (role = 'Admin' AND status IN ('PendingRegistration', 'Active') AND created_by IS NULL)),
  ADD CONSTRAINT user_disabled_reason_check CHECK (
    (status IN ('PendingRegistration', 'Active') AND disabled_reason IS NULL) OR
    (status = 'Disabled' AND length(btrim(disabled_reason)) BETWEEN 1 AND 1000));

-- mfa_enabled is set only after a successful CRM session acceptance. Correct
-- old invitations while preserving accounts that have already signed in.
WITH corrected AS (
  UPDATE "user" SET status='PendingRegistration'
  WHERE status='Active' AND NOT mfa_enabled
  RETURNING user_id
)
INSERT INTO audit_log(crud_action,entity_id,attribute_name,before_value,after_value,agent_id)
SELECT 'Update',user_id::text,'status','Active','PendingRegistration','system:migration'
FROM corrected;
