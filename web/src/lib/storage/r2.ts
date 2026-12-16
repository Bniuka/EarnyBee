import crypto from "crypto";

/**
 * Server-only Cloudflare R2 (S3-compatible) storage client using AWS SigV4.
 * Provides $0 egress video storage, presigned browser PUT/GET URLs, server PUT,
 * and recursive prefix listing + batch deletion so deleted projects leave zero
 * orphaned files behind.
 */

export const R2_PATH_PREFIX = "r2:";

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  endpoint: string; // https://<accountId>.r2.cloudflarestorage.com
  publicBaseUrl: string | null; // Optional custom public domain (only used if explicitly configured)
}

export function getR2Config(): R2Config | null {
  const accountId = process.env.R2_ACCOUNT_ID?.trim() || "";
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim() || "";
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim() || "";
  const bucketName = process.env.R2_BUCKET_NAME?.trim() || "";

  if (!accountId || !accessKeyId || !secretAccessKey || !bucketName) {
    return null;
  }
  if (
    accountId.startsWith("your_") ||
    accessKeyId.startsWith("your_") ||
    secretAccessKey.startsWith("your_")
  ) {
    return null;
  }

  const endpoint = (
    process.env.R2_ENDPOINT?.trim() ||
    `https://${accountId}.r2.cloudflarestorage.com`
  ).replace(/\/+$/, "");

  const publicBaseUrl =
    process.env.R2_PUBLIC_URL?.trim().replace(/\/+$/, "") || null;

  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucketName,
    endpoint,
    publicBaseUrl,
  };
}

export function isR2Configured(): boolean {
  return getR2Config() !== null;
}

export function isR2StoragePath(storagePath: string | null | undefined): boolean {
  return Boolean(storagePath && storagePath.startsWith(R2_PATH_PREFIX));
}

export function toR2StoragePath(objectKey: string): string {
  const cleanKey = objectKey.replace(/^\/+/, "");
  return cleanKey.startsWith(R2_PATH_PREFIX)
    ? cleanKey
    : `${R2_PATH_PREFIX}${cleanKey}`;
}

export function fromR2StoragePath(storagePath: string): string {
  return storagePath.startsWith(R2_PATH_PREFIX)
    ? storagePath.slice(R2_PATH_PREFIX.length).replace(/^\/+/, "")
    : storagePath.replace(/^\/+/, "");
}

// ---------------------------------------------------------------------------
// AWS Signature Version 4 Helpers (compatible with Cloudflare R2 region="auto")
// ---------------------------------------------------------------------------

function sha256Hex(data: string | Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data).digest();
}

function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodeS3Path(bucket: string, key?: string): string {
  const parts = [encodeRfc3986(bucket)];
  if (key) {
    for (const seg of key.replace(/^\/+/, "").split("/")) {
      parts.push(encodeRfc3986(seg));
    }
  }
  return `/${parts.join("/")}`;
}

function formatAmzDates(now: Date): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return {
    amzDate: iso, // YYYYMMDDTHHMMSSZ
    dateStamp: iso.slice(0, 8), // YYYYMMDD
  };
}

function buildCanonicalQueryString(params: Record<string, string>): string {
  return Object.keys(params)
    .sort()
    .map((k) => `${encodeRfc3986(k)}=${encodeRfc3986(params[k])}`)
    .join("&");
}

function deriveSigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region = "auto",
  service = "s3"
): Buffer {
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, "aws4_request");
}

/**
 * Generates a presigned Cloudflare R2 URL (GET or PUT) using AWS SigV4 query auth.
 */
export function createR2PresignedUrl(params: {
  method: "GET" | "PUT";
  objectKey: string;
  expiresInSeconds?: number;
  contentType?: string;
  downloadFilename?: string;
  config?: R2Config;
  now?: Date;
}): string {
  const cfg = params.config ?? getR2Config();
  if (!cfg) {
    throw new Error("Cloudflare R2 is not configured.");
  }

  const key = fromR2StoragePath(params.objectKey);
  const expires = Math.max(
    60,
    Math.min(7 * 24 * 3600, Math.floor(params.expiresInSeconds ?? 3600))
  );
  const { amzDate, dateStamp } = formatAmzDates(params.now ?? new Date());
  const region = "auto";
  const service = "s3";
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

  const endpointUrl = new URL(cfg.endpoint);
  const host = endpointUrl.host;
  const canonicalUri = encodeS3Path(cfg.bucketName, key);

  const signedHeaderMap: Record<string, string> = { host };
  if (params.method === "PUT" && params.contentType) {
    signedHeaderMap["content-type"] = params.contentType;
  }

  const sortedHeaderKeys = Object.keys(signedHeaderMap).sort();
  const signedHeaders = sortedHeaderKeys.join(";");
  const canonicalHeaders = sortedHeaderKeys
    .map((k) => `${k}:${signedHeaderMap[k].trim()}\n`)
    .join("");

  const queryParams: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${cfg.accessKeyId}/${credentialScope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expires),
    "X-Amz-SignedHeaders": signedHeaders,
  };

  if (params.method === "GET" && params.downloadFilename) {
    const safeName = params.downloadFilename.replace(/["\\\r\n]/g, "");
    queryParams["response-content-disposition"] =
      `attachment; filename="${safeName}"`;
  }

  const canonicalQuery = buildCanonicalQueryString(queryParams);
  const canonicalRequest = [
    params.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const signingKey = deriveSigningKey(
    cfg.secretAccessKey,
    dateStamp,
    region,
    service
  );
  const signature = crypto
    .createHmac("sha256", signingKey)
    .update(stringToSign)
    .digest("hex");

  return `${cfg.endpoint}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

async function signedR2Fetch(params: {
  method: "GET" | "PUT" | "POST" | "DELETE";
  objectKey?: string;
  query?: Record<string, string>;
  body?: Buffer | string;
  contentType?: string;
  extraHeaders?: Record<string, string>;
  config?: R2Config;
}): Promise<Response> {
  const cfg = params.config ?? getR2Config();
  if (!cfg) {
    throw new Error("Cloudflare R2 is not configured.");
  }

  const bodyBuf =
    params.body === undefined
      ? Buffer.alloc(0)
      : typeof params.body === "string"
        ? Buffer.from(params.body, "utf8")
        : params.body;

  const payloadHash = sha256Hex(bodyBuf);
  const { amzDate, dateStamp } = formatAmzDates(new Date());
  const region = "auto";
  const service = "s3";
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

  const endpointUrl = new URL(cfg.endpoint);
  const host = endpointUrl.host;
  const canonicalUri = encodeS3Path(
    cfg.bucketName,
    params.objectKey ? fromR2StoragePath(params.objectKey) : undefined
  );
  const canonicalQuery = params.query
    ? buildCanonicalQueryString(params.query)
    : "";

  const headersToSign: Record<string, string> = {
    host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (params.contentType) {
    headersToSign["content-type"] = params.contentType;
  }
  if (params.extraHeaders) {
    for (const [k, v] of Object.entries(params.extraHeaders)) {
      headersToSign[k.toLowerCase()] = v;
    }
  }

  const sortedKeys = Object.keys(headersToSign).sort();
  const signedHeaders = sortedKeys.join(";");
  const canonicalHeaders = sortedKeys
    .map((k) => `${k}:${headersToSign[k].trim()}\n`)
    .join("");

  const canonicalRequest = [
    params.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const signingKey = deriveSigningKey(
    cfg.secretAccessKey,
    dateStamp,
    region,
    service
  );
  const signature = crypto
    .createHmac("sha256", signingKey)
    .update(stringToSign)
    .digest("hex");

  const requestHeaders: Record<string, string> = {
    Authorization: `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (params.contentType) {
    requestHeaders["Content-Type"] = params.contentType;
  }
  if (params.extraHeaders) {
    for (const [k, v] of Object.entries(params.extraHeaders)) {
      requestHeaders[k] = v;
    }
  }

  const url = canonicalQuery
    ? `${cfg.endpoint}${canonicalUri}?${canonicalQuery}`
    : `${cfg.endpoint}${canonicalUri}`;

  return fetch(url, {
    method: params.method,
    headers: requestHeaders,
    body: bodyBuf.length > 0 ? new Uint8Array(bodyBuf) : undefined,
  });
}

/**
 * Uploads a buffer directly to Cloudflare R2.
 */
export async function uploadBufferToR2(params: {
  objectKey: string;
  body: Buffer;
  contentType: string;
}): Promise<string> {
  const key = fromR2StoragePath(params.objectKey);
  const res = await signedR2Fetch({
    method: "PUT",
    objectKey: key,
    body: params.body,
    contentType: params.contentType,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(
      `Cloudflare R2 upload failed (HTTP ${res.status}): ${errText.slice(0, 200)}`
    );
  }

  return toR2StoragePath(key);
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Lists ALL object keys under a prefix in Cloudflare R2 (handles pagination).
 */
export async function listR2ObjectsByPrefix(prefix: string): Promise<string[]> {
  const cleanPrefix = fromR2StoragePath(prefix);
  const keys: string[] = [];
  let continuationToken: string | null = null;

  for (let page = 0; page < 25; page++) {
    const query: Record<string, string> = {
      "list-type": "2",
      prefix: cleanPrefix,
      "max-keys": "1000",
    };
    if (continuationToken) {
      query["continuation-token"] = continuationToken;
    }

    const res = await signedR2Fetch({
      method: "GET",
      query,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(
        `Cloudflare R2 list failed (HTTP ${res.status}): ${errText.slice(0, 200)}`
      );
    }

    const xml = await res.text();
    const keyMatches = xml.matchAll(/<Key>([^<]+)<\/Key>/g);
    for (const m of keyMatches) {
      if (m[1]) keys.push(decodeXmlEntities(m[1]));
    }

    const truncatedMatch = xml.match(/<IsTruncated>([^<]+)<\/IsTruncated>/);
    const nextTokenMatch = xml.match(
      /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/
    );
    if (truncatedMatch?.[1] === "true" && nextTokenMatch?.[1]) {
      continuationToken = decodeXmlEntities(nextTokenMatch[1]);
    } else {
      break;
    }
  }

  return keys;
}

/**
 * Deletes an array of object keys from Cloudflare R2 in S3 DeleteObjects batches.
 */
export async function deleteR2Objects(keys: string[]): Promise<number> {
  const uniqueKeys = Array.from(
    new Set(keys.map((k) => fromR2StoragePath(k)).filter(Boolean))
  );
  if (uniqueKeys.length === 0) return 0;

  let deletedCount = 0;

  // S3 multi-object delete supports up to 1000 keys per request
  for (let i = 0; i < uniqueKeys.length; i += 500) {
    const batch = uniqueKeys.slice(i, i + 500);
    const xmlBody = `<?xml version="1.0" encoding="UTF-8"?><Delete><Quiet>true</Quiet>${batch
      .map((k) => `<Object><Key>${escapeXml(k)}</Key></Object>`)
      .join("")}</Delete>`;
    const bodyBuf = Buffer.from(xmlBody, "utf8");
    const contentMd5 = crypto.createHash("md5").update(bodyBuf).digest("base64");

    const res = await signedR2Fetch({
      method: "POST",
      query: { delete: "" },
      body: bodyBuf,
      contentType: "application/xml",
      extraHeaders: { "Content-MD5": contentMd5 },
    });

    if (!res.ok) {
      // Fallback: delete individually so a single malformed key never blocks cleanup
      for (const key of batch) {
        const singleRes = await signedR2Fetch({
          method: "DELETE",
          objectKey: key,
        });
        if (singleRes.ok || singleRes.status === 404) {
          deletedCount += 1;
        }
      }
    } else {
      deletedCount += batch.length;
    }
  }

  return deletedCount;
}

/**
 * Recursively deletes ALL Cloudflare R2 files belonging to a project
 * (both `sources/{userId}/{projectId}/` and `clips/{userId}/{projectId}/`,
 * plus any explicit `r2:` paths recorded on the project/clips rows).
 */
export async function deleteProjectFilesFromR2(params: {
  userId: string;
  projectId: string;
  extraPaths?: Array<string | null | undefined>;
}): Promise<number> {
  if (!isR2Configured()) return 0;

  const keysToDelete = new Set<string>();

  for (const p of params.extraPaths ?? []) {
    if (p && isR2StoragePath(p)) {
      keysToDelete.add(fromR2StoragePath(p));
    }
  }

  const prefixes = [
    `sources/${params.userId}/${params.projectId}/`,
    `clips/${params.userId}/${params.projectId}/`,
  ];

  for (const prefix of prefixes) {
    try {
      const listed = await listR2ObjectsByPrefix(prefix);
      for (const key of listed) {
        keysToDelete.add(key);
      }
    } catch {
      // Non-fatal: still delete explicit keys
    }
  }

  return deleteR2Objects(Array.from(keysToDelete));
}
