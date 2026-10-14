'use strict';

const { S3Client, PutObjectCommand, HeadObjectCommand } = require('@aws-sdk/client-s3');
const { AppError } = require('@crm/shared');

function createDocumentStorage({ client, bucket = process.env.CLIENT_DOCUMENTS_BUCKET } = {}) {
  // Construct lazily: existing reads work even before uploads are configured.
  let s3 = client;
  async function ensureUploaded({ objectKey, bytes, document }) {
    if (!bucket) throw new AppError('DEPENDENCY_UNAVAILABLE', 'Document storage is not configured.');
    const endpoint = process.env.S3_ENDPOINT?.trim();
    s3 ||= new S3Client({
      region: process.env.AWS_REGION || 'ap-southeast-1', maxAttempts: 2,
      ...(endpoint && { endpoint, forcePathStyle: true })
    });
    const options = { abortSignal: AbortSignal.timeout(12000) };
    try {
      const result = await s3.send(new PutObjectCommand({
        Bucket: bucket, Key: objectKey, Body: bytes,
        ContentType: document.contentType,
        ChecksumSHA256: Buffer.from(document.sha256, 'hex').toString('base64'),
        Metadata: { sha256: document.sha256 },
        // Immutable key: retries must never overwrite an existing document.
        IfNoneMatch: '*'
      }), options);
      return { bucketName: bucket, objectKey, objectVersionId: result.VersionId || null,
        uploadedAt: null }; // S3 HEAD can supply a confirmed LastModified on retries.
    } catch (error) {
      if (error.$metadata?.httpStatusCode !== 412) {
        throw new AppError('DEPENDENCY_UNAVAILABLE', 'Document upload could not be confirmed. Retry the same submission.');
      }
    }
    try {
      const stored = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey }), options);
      if (stored.ContentLength !== document.sizeBytes || stored.ContentType !== document.contentType
          || stored.Metadata?.sha256 !== document.sha256) {
        throw new AppError('IDEMPOTENCY_CONFLICT', 'The stored document does not match this submission.');
      }
      return { bucketName: bucket, objectKey, objectVersionId: stored.VersionId || null,
        uploadedAt: stored.LastModified || null };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('DEPENDENCY_UNAVAILABLE', 'Document upload could not be confirmed. Retry the same submission.');
    }
  }
  return { ensureUploaded };
}

module.exports = { createDocumentStorage };
