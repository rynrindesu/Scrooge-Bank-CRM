'use strict';

const { createHash } = require('node:crypto');
const shared = require('@crm/shared');
const { createDocumentStorage } = require('./document-storage');

const ROUTE = 'POST /api/clients';
const clientFields = {
  fullName: 'full_name', firstName: 'first_name', lastName: 'last_name',
  identityType: 'identity_type', identityNumber: 'identity_number', dateOfBirth: 'date_of_birth',
  gender: 'gender', countryOfBirth: 'country_of_birth', nationality: 'nationality',
  email: 'email', phoneNumber: 'phone_number', address: 'address', city: 'city', state: 'state',
  country: 'country', postalCode: 'postal_code', employmentStatus: 'employment_status',
  occupation: 'occupation', employerName: 'employer_name', sourceOfIncome: 'source_of_income',
  annualIncomeBracket: 'annual_income_bracket'
};

// shared helper to create client record
async function createClientRecord(tx, {
  input, agentId, assignedAgentId, verificationStatus, source,
  onboardingJobId = null, idempotencyKey
}) {
  const values = Object.keys(clientFields).map(field => input[field]);
  const columns = [...Object.values(clientFields),
    'assigned_agent_id', 'created_by', 'verification_status', 'onboarding_job_id'];
  values.push(assignedAgentId, agentId, verificationStatus, onboardingJobId);
  const placeholders = values.map((_, i) => `$${i + 1}`).join(', ');
  let clientId;
  try {
    const { rows } = await tx.query(`INSERT INTO clients.client
      (${columns.join(', ')}, status)
      VALUES (${placeholders}, 'Active') RETURNING client_id`, values);
    clientId = rows[0].client_id;
  } catch (error) {
    if (shared.isUniqueViolation(error)
      && ['client_email_unique', 'client_phone_number_unique'].includes(error.constraint)) {
      throw new shared.AppError('DUPLICATE', 'A client already uses this email address or phone number.');
    }
    throw error;
  }
  // Keep identity/contact/income values out of the audit payload.
  await shared.writeAudit(tx, {
    crudAction: 'Create', entityId: clientId, agentId, afterValue: { source }
  });
  return clientId;
}

function createManualClients(db = shared, storage = createDocumentStorage()) {
  return async function createManual({ agentId, idempotencyKey, input, file, document }) {
    const requestHash = createHash('sha256').update(JSON.stringify({ input, document })).digest('hex');
    const verificationStatus = 'Verified';
    try {
      return await db.withTransaction(async tx => {
        // Bounded waits for concurrent submissions. The S3 operation is bounded too.
        await tx.query("SET LOCAL lock_timeout = '5s'");
        await tx.query("SET LOCAL statement_timeout = '20s'");
        const claim = await tx.query(`INSERT INTO clients.command_result
          (actor_id, route, key_value, request_hash) VALUES ($1,$2,$3,$4)
          ON CONFLICT (actor_id, route, key_value) DO NOTHING RETURNING key_value`,
        [agentId, ROUTE, idempotencyKey, requestHash]);

        if (!claim.rowCount) {
          const { rows } = await tx.query(`SELECT request_hash, response_body
            FROM clients.command_result WHERE actor_id=$1 AND route=$2 AND key_value=$3`,
          [agentId, ROUTE, idempotencyKey]);
          const previous = rows[0];
          if (previous?.request_hash !== requestHash) {
            throw new shared.AppError('IDEMPOTENCY_CONFLICT', 'This submission key was used with different details or a different file.');
          }
          if (!previous.response_body) throw new shared.AppError('DEPENDENCY_UNAVAILABLE', 'This submission is still being processed. Retry it.');
          // Replaying a saved result must not restore access after reassignment.
          const allowed = await tx.query(`SELECT client_id FROM clients.client
            WHERE client_id=$1 AND assigned_agent_id=$2 FOR SHARE`,
          [previous.response_body.clientId, agentId]);
          if (!allowed.rowCount) throw new shared.AppError('NOT_FOUND', 'Client not found');
          return previous.response_body;
        }

        // Insert first to catch unique email/phone conflicts before uploading.
        // Nothing is visible outside this transaction until all work commits.
        const clientId = await createClientRecord(tx, {
          input, agentId, assignedAgentId: agentId, verificationStatus,
          source: 'ManualUpload'
        });
        const objectKey = `manual/${agentId}/${idempotencyKey}/${requestHash}.${document.extension}`;
        const stored = await storage.ensureUploaded({ objectKey, bytes: file.buffer, document });
        const saved = await tx.query(`INSERT INTO clients.client_document
          (client_id, document_type, bucket_name, object_key, object_version_id,
           content_type, size_bytes, sha256, source, uploaded_by, uploaded_at, expiry_date)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ManualUpload',$9,$10,$11)
          RETURNING document_id`,
        [clientId, input.identityType, stored.bucketName, stored.objectKey, stored.objectVersionId,
          document.contentType, document.sizeBytes, document.sha256, agentId, stored.uploadedAt, input.expiryDate]);
        const documentId = saved.rows[0].document_id;
        await shared.writeAudit(tx, { crudAction: 'Create', entityId: documentId, agentId });
        const result = { clientId, documentId, verificationStatus };
        await tx.query(`UPDATE clients.command_result SET response_status=201, response_body=$4
          WHERE actor_id=$1 AND route=$2 AND key_value=$3`, [agentId, ROUTE, idempotencyKey, result]);
        return result;
      });
    } catch (error) {
      // Never delete the S3 object here: COMMIT may have succeeded even when its
      // acknowledgement was lost. A retry reuses the same immutable object key.
      if (error instanceof shared.AppError) throw error;
      // PostgreSQL errors can include submitted personal data; do not log them.
      throw new shared.AppError('DEPENDENCY_UNAVAILABLE', 'Client creation could not be confirmed. Retry the same submission.');
    }
  };
}

module.exports = { createClientRecord, createManualClients };
