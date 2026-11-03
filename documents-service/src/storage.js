'use strict';
/**
 * Presigned upload URLs for crm-client-documents. The browser PUTs the ID
 * image straight to S3, so this service never handles the raw file.
 *
 * In AWS the task role signs the URL. Locally, S3_ENDPOINT points at the S3
 * stand-in, which needs its own dummy credentials (S3_ACCESS_KEY_ID /
 * S3_SECRET_ACCESS_KEY), the same convention as the crm-extraction Lambda.
 */
const { getConfig, requireEnv } = require('@crm/shared');

const DEFAULT_TTL_SECONDS = 300;
const MAX_TTL_SECONDS = 900;
// The review page shows the uploaded ID beside the form; the link is only for that view.
const VIEW_URL_TTL_SECONDS = 300;

function getSettings(env = process.env) {
  const ttl = Number(env.UPLOAD_URL_TTL_SECONDS ?? DEFAULT_TTL_SECONDS);
  if (!Number.isInteger(ttl) || ttl < 60 || ttl > MAX_TTL_SECONDS)
    throw new Error(`UPLOAD_URL_TTL_SECONDS must be a whole number from 60 to ${MAX_TTL_SECONDS}`);
  return { uploadUrlTtlSeconds: ttl, s3Endpoint: env.S3_ENDPOINT || undefined };
}

/** Only this prefix triggers crm-extraction, and the job row's CHECK requires it. */
function uploadKey(jobId) {
  return `onboarding/${jobId}/document`;
}

/** The back of an NRIC (address side). Its own S3 event is ignored; extraction reads it with the front. */
function backKey(jobId) {
  return `onboarding/${jobId}/document-back`;
}

function createStorage() {
  const { uploadUrlTtlSeconds, s3Endpoint } = getSettings();
  const bucket = requireEnv('DOCUMENTS_BUCKET');
  const { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, CopyObjectCommand } = require('@aws-sdk/client-s3');
  const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
  const client = new S3Client({
    region: getConfig().region,
    // Without this the SDK signs a CRC32 of an empty body into the URL, and S3
    // rejects the browser's upload of the real file (BadDigest).
    requestChecksumCalculation: 'WHEN_REQUIRED',
    ...(s3Endpoint && {
      endpoint: s3Endpoint,
      forcePathStyle: true,
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY_ID,
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
      },
    }),
  });

  return {
    /** A PUT URL for exactly this key, valid for uploadUrlTtlSeconds. */
    async presignUpload(key) {
      const url = await getSignedUrl(client, new PutObjectCommand({ Bucket: bucket, Key: key }), {
        expiresIn: uploadUrlTtlSeconds,
      });
      return { url, expiresAt: new Date(Date.now() + uploadUrlTtlSeconds * 1000).toISOString() };
    },

    /** A short-lived GET URL to show the uploaded document in the browser (inline, not a download). */
    async presignView(key) {
      const url = await getSignedUrl(client, new GetObjectCommand({
        Bucket: bucket, Key: key, ResponseContentDisposition: 'inline',
      }), { expiresIn: VIEW_URL_TTL_SECONDS });
      return { url, expiresAt: new Date(Date.now() + VIEW_URL_TTL_SECONDS * 1000).toISOString() };
    },

    /** The uploaded object's details, or null if nothing was ever uploaded to this key. */
    async findUpload(key) {
      try {
        return await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      } catch (err) {
        if (err.$metadata?.httpStatusCode === 404 || err.name === 'NotFound') return null;
        throw err;
      }
    },

    /**
     * Copies the object onto itself, so S3 sends a new ObjectCreated event and the job goes
     * through the usual queue and Lambda again. S3 only allows this if the metadata changes.
     */
    async resendUploadEvent(key, upload) {
      await client.send(new CopyObjectCommand({
        Bucket: bucket, Key: key, CopySource: `${bucket}/${key}`, MetadataDirective: 'REPLACE',
        ContentType: upload.ContentType,
        Metadata: { ...upload.Metadata, 'extraction-retried-at': new Date().toISOString() },
      }));
    },
  };
}

module.exports = { createStorage, uploadKey, backKey, getSettings };
