import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  DeleteObjectsCommand,
} from '@aws-sdk/client-s3';

let s3Client = null;

export function getR2Config() {
  const bucket = (process.env.R2_BUCKET || '').trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || '').trim();
  let endpoint = (process.env.R2_ENDPOINT || '').trim();
  if (!endpoint && process.env.R2_ACCOUNT_ID) {
    endpoint = `https://${process.env.R2_ACCOUNT_ID.trim()}.r2.cloudflarestorage.com`;
  }
  if (endpoint && !/^https?:\/\//i.test(endpoint)) {
    endpoint = `https://${endpoint}`;
  }
  // Strip trailing bucket path or slash if pasted from Cloudflare R2 bucket URL
  endpoint = endpoint.replace(/\/+$/, '');
  if (bucket && endpoint.toLowerCase().endsWith(`/${bucket.toLowerCase()}`)) {
    endpoint = endpoint.slice(0, -(bucket.length + 1));
  }
  if (!bucket || !endpoint || !accessKeyId || !secretAccessKey) {
    throw new Error(
      'Cloudflare R2 is not fully configured (R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY).'
    );
  }
  return { bucket, endpoint, accessKeyId, secretAccessKey };
}

function getS3Client() {
  if (!s3Client) {
    const cfg = getR2Config();
    s3Client = new S3Client({
      region: 'auto',
      endpoint: cfg.endpoint,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
      forcePathStyle: true,
    });
  }
  return s3Client;
}

async function streamToBuffer(body) {
  if (!body) return Buffer.alloc(0);
  if (Buffer.isBuffer(body)) return body;
  if (typeof body.transformToByteArray === 'function') {
    const arr = await body.transformToByteArray();
    return Buffer.from(arr);
  }
  const chunks = [];
  for await (const chunk of body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export async function putImageObject(key, mimeType, bufferOrBase64) {
  const { bucket } = getR2Config();
  const client = getS3Client();
  const buffer = Buffer.isBuffer(bufferOrBase64)
    ? bufferOrBase64
    : Buffer.from(String(bufferOrBase64 || ''), 'base64');
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: buffer,
      ContentType: mimeType || 'image/jpeg',
    })
  );
  return { key, bytes: buffer.length };
}

export async function getImageObject(key) {
  const { bucket } = getR2Config();
  const client = getS3Client();
  try {
    const resp = await client.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
      })
    );
    const buffer = await streamToBuffer(resp.Body);
    if (!buffer.length) return null;
    return {
      mimeType: resp.ContentType || 'image/jpeg',
      buffer,
    };
  } catch (err) {
    const code = err?.name || err?.Code || '';
    const httpStatus = err?.$metadata?.httpStatusCode;
    if (code === 'NoSuchKey' || code === 'NotFound' || httpStatus === 404) {
      return null;
    }
    throw err;
  }
}

export async function deleteImageObject(key) {
  const { bucket } = getR2Config();
  const client = getS3Client();
  await client.send(
    new DeleteObjectCommand({
      Bucket: bucket,
      Key: key,
    })
  );
}

export async function deletePrefix(prefix) {
  const { bucket } = getR2Config();
  const client = getS3Client();
  let deleted = 0;
  let continuationToken = undefined;
  do {
    const listResp = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      })
    );
    const contents = listResp.Contents || [];
    if (contents.length > 0) {
      await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: {
            Objects: contents.map((obj) => ({ Key: obj.Key })),
            Quiet: true,
          },
        })
      );
      deleted += contents.length;
    }
    continuationToken = listResp.IsTruncated ? listResp.NextContinuationToken : undefined;
  } while (continuationToken);
  return deleted;
}
