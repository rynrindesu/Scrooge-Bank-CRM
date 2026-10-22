'use strict';

const { createHash } = require('node:crypto');
const shared = require('@crm/shared');
const { invalid } = require('../validation/params');

const MAX_FILE_BYTES = 5 * 1024 * 1024;

function validateDocument(file) {
  const bytes = file?.buffer;
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) invalid('document', 'Select an identity document.');
  if (bytes.length > MAX_FILE_BYTES) invalid('document', 'The document must be 5 MB or smaller.');
  let contentType;
  let extension;
  // Check signatures and end markers instead of trusting browser MIME/name.
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      && bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex'))) {
    contentType = 'image/png'; extension = 'png';
  } else if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9) {
    contentType = 'image/jpeg'; extension = 'jpg';
  } else if (/^%PDF-\d\.\d/.test(bytes.subarray(0, 8).toString('ascii'))
      && /%%EOF\s*$/.test(bytes.subarray(-1024).toString('latin1'))) {
    contentType = 'application/pdf'; extension = 'pdf';
  } else {
    invalid('document', 'Select a JPEG, PNG or PDF file with a supported file signature.');
  }
  return { contentType, extension, sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex') };
}

// Participate in client creation's transaction so metadata and audit commit together.
// Path 2 passes source AutofillExtraction with the extracted fields and confidence.
async function createDocumentRecord(tx, { clientId, identityType, expiryDate, stored, document, agentId,
  source = 'ManualUpload', extractedFields = null, confidenceScore = null }) {
  const saved = await tx.query(`INSERT INTO clients.client_document
    (client_id, document_type, bucket_name, object_key, object_version_id,
     content_type, size_bytes, sha256, source, uploaded_by, uploaded_at, expiry_date,
     extracted_fields, confidence_score)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
    RETURNING document_id`,
  [clientId, identityType, stored.bucketName, stored.objectKey, stored.objectVersionId,
    document.contentType, document.sizeBytes, document.sha256, source, agentId, stored.uploadedAt, expiryDate,
    extractedFields === null ? null : JSON.stringify(extractedFields), confidenceScore]);
  const documentId = saved.rows[0].document_id;
  await shared.writeAudit(tx, { crudAction: 'Create', entityId: documentId, agentId });
  return documentId;
}

module.exports = { MAX_FILE_BYTES, validateDocument, createDocumentRecord };
