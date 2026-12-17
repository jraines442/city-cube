'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Photo storage. Two backends share one interface:
//   put(key, buffer, mime)  store a file
//   get(key)                read it (Buffer)
//   remove(key)             delete it (ignores missing files)
// "local" keeps files in a folder (development). "s3" uses any S3-compatible service:
// AWS S3, MinIO, Ceph, or Azure Blob through an S3 gateway.

const KEY_PATTERN = /^[0-9a-f]{32}\.(jpg|png|webp)$/;
const checkKey = (key) => {
  if (!KEY_PATTERN.test(key)) throw new Error('Invalid storage key');
  return key;
};

function configFromEnv(env = process.env) {
  return {
    kind: (env.STORAGE_BACKEND || 'local').toLowerCase(),
    dir: env.UPLOAD_DIR || path.join(__dirname, '..', 'data', 'uploads'),
    bucket: env.S3_BUCKET || '',
    region: env.S3_REGION || 'us-east-1',
    endpoint: env.S3_ENDPOINT || '', // leave empty for AWS; set for MinIO or other gateways
    accessKeyId: env.S3_ACCESS_KEY_ID || '',
    secretAccessKey: env.S3_SECRET_ACCESS_KEY || '',
  };
}

function localStorage(dir) {
  return {
    kind: 'local',
    async put(key, buffer) {
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(path.join(dir, checkKey(key)), buffer, { flag: 'wx' });
    },
    async get(key) {
      return fs.promises.readFile(path.join(dir, checkKey(key)));
    },
    async remove(key) {
      await fs.promises.unlink(path.join(dir, checkKey(key))).catch(() => {});
    },
  };
}

function s3Storage(cfg) {
  // Loaded only when used, so local development does not need the AWS SDK.
  const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
  if (!cfg.bucket) throw new Error('S3_BUCKET is not set');
  const client = new S3Client({
    region: cfg.region,
    endpoint: cfg.endpoint || undefined,
    forcePathStyle: Boolean(cfg.endpoint), // gateways such as MinIO expect bucket-in-path URLs
    credentials: cfg.accessKeyId ? { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey } : undefined,
  });
  return {
    kind: 's3',
    async put(key, buffer, mime) {
      await client.send(new PutObjectCommand({
        Bucket: cfg.bucket,
        Key: checkKey(key),
        Body: buffer,
        ContentType: mime,
      }));
    },
    async get(key) {
      const res = await client.send(new GetObjectCommand({ Bucket: cfg.bucket, Key: checkKey(key) }));
      return Buffer.from(await res.Body.transformToByteArray());
    },
    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket: cfg.bucket, Key: checkKey(key) })).catch(() => {});
    },
  };
}

function createStorage(cfg = configFromEnv()) {
  if (cfg.kind === 's3') return s3Storage(cfg);
  if (cfg.kind === 'local') return localStorage(cfg.dir);
  throw new Error(`Unknown STORAGE_BACKEND "${cfg.kind}". Use "local" or "s3".`);
}

module.exports = { createStorage, configFromEnv };
