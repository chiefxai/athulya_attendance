"use strict";

const { randomUUID } = require("node:crypto");

const METADATA_TOKEN_URL = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";
const GCS_API_BASE = "https://storage.googleapis.com/storage/v1";
const GCS_UPLOAD_BASE = "https://storage.googleapis.com/upload/storage/v1";

function createGcsRecordingStore({
  bucket = process.env.OBJECT_STORAGE_BUCKET,
  fetchImpl = globalThis.fetch,
  accessTokenProvider,
  vobizAuthId = process.env.VOBIZ_AUTH_ID,
  vobizAuthToken = process.env.VOBIZ_AUTH_TOKEN,
  allowedRecordingHosts = [...new Set(["api.vobiz.ai", "media.vobiz.ai", ...(process.env.VOBIZ_RECORDING_ALLOWED_HOSTS || "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean)])],
  maxDownloadBytes = Number(process.env.MAX_RECORDING_DOWNLOAD_BYTES || 100 * 1024 * 1024),
} = {}) {
  if (!bucket) throw new Error("OBJECT_STORAGE_BUCKET is required");
  if (typeof fetchImpl !== "function") throw new Error("Fetch API implementation is required");

  let tokenCache = null;
  async function getAccessToken() {
    if (accessTokenProvider) return accessTokenProvider();
    if (tokenCache && tokenCache.expiry > Date.now() + 60_000) return tokenCache.token;
    const response = await fetchImpl(METADATA_TOKEN_URL, {
      headers: { "Metadata-Flavor": "Google" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`GCS credentials unavailable (${response.status})`);
    const payload = await response.json();
    if (!payload.access_token || !Number(payload.expires_in)) throw new Error("GCS metadata server returned an invalid access token response");
    tokenCache = { token: payload.access_token, expiry: Date.now() + Number(payload.expires_in) * 1000 };
    return tokenCache.token;
  }

  async function gcsRequest(method, url, { body, contentType } = {}) {
    const headers = { Authorization: `Bearer ${await getAccessToken()}` };
    if (contentType) headers["Content-Type"] = contentType;
    return fetchImpl(url, { method, headers, ...(body === undefined ? {} : { body }), signal: AbortSignal.timeout(60_000) });
  }

  async function readLimited(body) {
    const reader = body?.getReader?.();
    if (!reader) throw new Error("GCS response did not include a readable body");
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        size += chunk.length;
        if (size > maxDownloadBytes) {
          await reader.cancel();
          throw new Error("Recording exceeds configured download size limit");
        }
        chunks.push(chunk);
      }
    } finally { reader.releaseLock(); }
    return Buffer.concat(chunks, size);
  }

  function objectUrl(key, { media = false } = {}) {
    const object = `${GCS_API_BASE}/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(key)}`;
    return media ? `${object}?alt=media` : object;
  }

  async function upload(key, bytes, contentType, metadata) {
    const boundary = `attendance-recording-${randomUUID()}`;
    const metadataPart = Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: key, contentType, metadata })}\r\n--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`,
    );
    const body = Buffer.concat([metadataPart, bytes, Buffer.from(`\r\n--${boundary}--`)]);
    const response = await gcsRequest("POST", `${GCS_UPLOAD_BASE}/b/${encodeURIComponent(bucket)}/o?uploadType=multipart&name=${encodeURIComponent(key)}`, {
      body, contentType: `multipart/related; boundary=${boundary}`,
    });
    if (!response.ok) throw new Error(`GCS recording upload failed (${response.status})`);
    return { key, bucket, contentType, sizeBytes: bytes.length };
  }

  async function importProviderRecording(recordingUrl, { organizationId, sessionId, callAttemptId } = {}) {
    if (!recordingUrl || !organizationId || !sessionId || !callAttemptId) throw new Error("Recording URL and call ownership IDs are required");
    const parsedUrl = new URL(recordingUrl);
    if (parsedUrl.protocol !== "https:" || !allowedRecordingHosts.includes(parsedUrl.hostname.toLowerCase())) {
      throw new Error("Recording URL host is not in VOBIZ_RECORDING_ALLOWED_HOSTS");
    }
    const headers = {};
    if (vobizAuthId && vobizAuthToken) {
      headers["X-Auth-ID"] = vobizAuthId;
      headers["X-Auth-Token"] = vobizAuthToken;
    }
    const response = await fetchImpl(recordingUrl, { headers, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Recording download failed (${response.status})`);
    if (Number(response.headers.get("content-length") || 0) > maxDownloadBytes) throw new Error("Recording exceeds configured download size limit");
    const bytes = await readLimited(response.body);
    const key = `attendance/${encodeURIComponent(organizationId)}/${sessionId}/${callAttemptId}/recording.audio`;
    return upload(key, bytes, response.headers.get("content-type") || "application/octet-stream", {
      organizationid: String(organizationId), sessionid: String(sessionId), callattemptid: String(callAttemptId),
    });
  }

  async function storeCallRecordingBuffer(buffer, { organizationId, sessionId, callAttemptId } = {}) {
    if (!Buffer.isBuffer(buffer) || !buffer.length || !organizationId || !sessionId || !callAttemptId) {
      throw new Error("WAV recording buffer and call ownership IDs are required");
    }
    const key = `attendance/${encodeURIComponent(organizationId)}/${sessionId}/${callAttemptId}/recording.wav`;
    return upload(key, buffer, "audio/wav", { organizationid: String(organizationId), sessionid: String(sessionId), callattemptid: String(callAttemptId) });
  }

  async function storeProviderRecordingBuffer(buffer, { organizationId, sessionId, callAttemptId, contentType } = {}) {
    if (!Buffer.isBuffer(buffer) || !buffer.length || !organizationId || !sessionId || !callAttemptId) {
      throw new Error("Provider recording buffer and call ownership IDs are required");
    }
    const mimeType = contentType || "application/octet-stream";
    const key = `attendance/${encodeURIComponent(organizationId)}/${sessionId}/${callAttemptId}/recording.audio`;
    return upload(key, buffer, mimeType, { organizationid: String(organizationId), sessionid: String(sessionId), callattemptid: String(callAttemptId) });
  }

  async function getObjectBuffer(key) {
    const response = await gcsRequest("GET", objectUrl(key, { media: true }));
    if (!response.ok) throw new Error(`GCS recording download failed (${response.status})`);
    return readLimited(response.body);
  }
  async function objectExists(key) {
    const response = await gcsRequest("GET", objectUrl(key));
    if (response.status === 404) return false;
    if (!response.ok) throw new Error(`GCS recording metadata request failed (${response.status})`);
    return true;
  }
  async function deleteObject(key) {
    const response = await gcsRequest("DELETE", objectUrl(key));
    if (response.status === 404 || response.ok) return;
    throw new Error(`GCS recording deletion failed (${response.status})`);
  }

  return { importProviderRecording, storeCallRecordingBuffer, storeProviderRecordingBuffer, getObjectBuffer, objectExists, deleteObject, bucket };
}

function createRecordingStore(options = {}) {
  const mode = options.mode || process.env.OBJECT_STORAGE_MODE || "s3_compatible";
  if (mode === "gcs") return createGcsRecordingStore(options);
  if (mode === "s3_compatible") return require("./s3-recordings").createS3CompatibleRecordingStore(options);
  throw new Error("OBJECT_STORAGE_MODE must be gcs or s3_compatible");
}

module.exports = { createGcsRecordingStore, createRecordingStore };
