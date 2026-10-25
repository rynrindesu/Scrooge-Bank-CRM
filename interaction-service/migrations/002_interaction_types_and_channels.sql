SET search_path TO interactions, public;

ALTER TABLE interaction DROP CONSTRAINT interaction_type_check;
ALTER TABLE interaction DROP CONSTRAINT interaction_channel_check;

UPDATE interaction
SET
  type = CASE
    WHEN type IN ('Call', 'Meeting', 'Email') THEN 'General Enquiry'
    ELSE type
  END,
  channel = CASE
    WHEN type = 'Call' THEN 'Phone'
    WHEN type = 'Email' THEN 'Email'
    WHEN channel = 'In-person' THEN 'In-Person'
    WHEN channel IN ('Chat', 'Video') THEN 'Video Call'
    ELSE channel
  END
WHERE type IN ('Call', 'Meeting', 'Email') OR channel IN ('In-person', 'Chat', 'Video');

ALTER TABLE interaction ADD CONSTRAINT interaction_type_check
  CHECK (type IN ('Complaint', 'Goal Discussion', 'Account Servicing', 'Financial Planning/Product Review', 'General Enquiry'));
ALTER TABLE interaction ADD CONSTRAINT interaction_channel_check
  CHECK (channel IN ('Phone', 'Email', 'In-Person', 'Video Call'));