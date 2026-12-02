import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function isServerlessRuntime(): boolean {
  return Boolean(
    process.env.NETLIFY === 'true' ||
      process.env.NETLIFY_LOCAL === 'true' ||
      process.env.AWS_LAMBDA_FUNCTION_NAME ||
      process.env.LAMBDA_TASK_ROOT
  );
}

export function getDataDir(): string {
  const custom = process.env.UOP_DATA_DIR?.trim();
  if (custom) return custom;
  if (isServerlessRuntime()) {
    return '/tmp/uop-data';
  }
  return path.resolve(process.cwd(), '.data');
}

const cacheResetCallbacks = new Set<() => void>();

export function registerDataCacheReset(fn: () => void): void {
  cacheResetCallbacks.add(fn);
}

export function resetAllDataCaches(): void {
  for (const fn of cacheResetCallbacks) {
    try {
      fn();
    } catch {
      // ignore reset errors
    }
  }
}

const syncedBlobEtags = new Map<string, string>();
const uploadedFileHashes = new Map<string, string>();
let blobSyncPromise: Promise<void> | null = null;

function shouldSyncKey(relPath: string): boolean {
  if (!relPath) return false;
  if (relPath.endsWith('.tmp') || relPath.includes('.tmp.')) return false;
  if (relPath.startsWith('videos/_chunks')) return false;
  return true;
}

function collectFilesRecursive(dir: string, baseDir: string, out: string[]): void {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(full, baseDir, out);
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, full).replace(/\\/g, '/');
      if (shouldSyncKey(rel)) {
        out.push(rel);
      }
    }
  }
}

async function getNetlifyBlobStore() {
  const mod = await import('@netlify/blobs');
  return mod.getStore('uop-data');
}

/**
 * Hydrates /tmp/uop-data from Netlify Blobs before handling a serverless API request.
 * Only downloads blobs whose ETag changed since last pull in this Lambda container.
 */
export async function syncBlobsToDisk(): Promise<void> {
  if (!isServerlessRuntime()) return;
  if (blobSyncPromise) return blobSyncPromise;

  blobSyncPromise = (async () => {
    const dataDir = getDataDir();
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    try {
      const store = await getNetlifyBlobStore();
      const { blobs } = await store.list();
      const remoteKeys = new Set<string>();
      let changedAny = false;

      const downloads: Promise<void>[] = [];
      for (const item of blobs) {
        const key = item.key;
        if (!shouldSyncKey(key)) continue;
        remoteKeys.add(key);

        const prevEtag = syncedBlobEtags.get(key);
        const dest = path.resolve(dataDir, key);
        if (!dest.startsWith(dataDir + path.sep)) continue;

        if (prevEtag && prevEtag === item.etag && fs.existsSync(dest)) {
          continue;
        }

        downloads.push(
          (async () => {
            const arrBuf = await store.get(key, { type: 'arrayBuffer' });
            if (!arrBuf) return;
            const buf = Buffer.from(arrBuf);
            const parent = path.dirname(dest);
            if (!fs.existsSync(parent)) {
              fs.mkdirSync(parent, { recursive: true });
            }
            fs.writeFileSync(dest, buf);
            const hash = crypto.createHash('sha1').update(buf).digest('hex');
            uploadedFileHashes.set(key, hash);
            syncedBlobEtags.set(key, item.etag);
            changedAny = true;
          })()
        );
      }

      if (downloads.length > 0) {
        await Promise.all(downloads);
      }

      // Remove stale local files deleted by another Lambda container
      for (const localKey of Array.from(syncedBlobEtags.keys())) {
        if (!remoteKeys.has(localKey)) {
          const target = path.resolve(dataDir, localKey);
          if (target.startsWith(dataDir + path.sep) && fs.existsSync(target)) {
            try {
              fs.unlinkSync(target);
              changedAny = true;
            } catch {
              // ignore
            }
          }
          syncedBlobEtags.delete(localKey);
          uploadedFileHashes.delete(localKey);
        }
      }

      if (changedAny) {
        resetAllDataCaches();
      }
    } catch (err) {
      console.warn('[NetlifyBlobs] Sync read warning:', err);
    }
  })();

  try {
    await blobSyncPromise;
  } finally {
    blobSyncPromise = null;
  }
}

/**
 * Flushes newly written/updated/deleted files in /tmp/uop-data back to Netlify Blobs
 * before returning a serverless HTTP response.
 */
export async function flushDiskChangesToBlobs(): Promise<void> {
  if (!isServerlessRuntime()) return;
  const dataDir = getDataDir();
  if (!fs.existsSync(dataDir)) return;

  try {
    const store = await getNetlifyBlobStore();
    const files: string[] = [];
    collectFilesRecursive(dataDir, dataDir, files);
    const presentKeys = new Set(files);

    const uploads: Promise<void>[] = [];
    for (const rel of files) {
      const full = path.resolve(dataDir, rel);
      const buf = fs.readFileSync(full);
      const hash = crypto.createHash('sha1').update(buf).digest('hex');
      if (uploadedFileHashes.get(rel) === hash) {
        continue;
      }

      uploads.push(
        (async () => {
          const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
          const result = await store.set(rel, ab);
          uploadedFileHashes.set(rel, hash);
          if (result && typeof result === 'object' && 'etag' in result && result.etag) {
            syncedBlobEtags.set(rel, String(result.etag));
          }
        })()
      );
    }

    // Delete any blobs whose local file was explicitly deleted during this request
    const deletions: Promise<void>[] = [];
    for (const trackedKey of Array.from(uploadedFileHashes.keys())) {
      if (!presentKeys.has(trackedKey)) {
        deletions.push(
          (async () => {
            await store.delete(trackedKey);
            uploadedFileHashes.delete(trackedKey);
            syncedBlobEtags.delete(trackedKey);
          })()
        );
      }
    }

    await Promise.all([...uploads, ...deletions]);
  } catch (err) {
    console.warn('[NetlifyBlobs] Flush write warning:', err);
  }
}
