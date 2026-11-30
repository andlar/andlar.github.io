// Builds the wedding gallery from a Dropbox shared folder (or a local folder / zip).
//
//   cd tools && npm install      (first time only)
//   npm run wedding
//
// Photo source, in priority order:
//   1. First CLI argument: a Dropbox shared link, a .zip file, or a folder
//   2. "dropboxLink" in tools/wedding.config.json (git-ignored; see wedding.config.example.json)
//   3. assets/wedding/originals/ (git-ignored)
// Sub-folders are included and everything lands in one combined gallery.
//
// Writes, under assets/wedding/:
//   full/<id>.jpg    web-sized copy, max 2048px on the long edge
//   thumbs/<id>.jpg  thumbnail, max 600px on the long edge
//   photos.js        manifest the page loads (sizes + EXIF capture time for chronological view)
// Outputs are re-oriented per EXIF and have all metadata (camera info, GPS) stripped.
//
// Order is pseudo-random but stable: sorted by the SHA1 of each photo's path within the
// source folder (e.g. "baltimore/IMG_0001.JPG"). Renaming or moving a photo reshuffles it.
// <id> is the start of that same hash, so published filenames reveal nothing about the
// originals (which often contain guests' names) and sort in gallery order.
//
// Re-running is cheap: photos whose fingerprint (zip CRC + size, or file size + mtime) is
// unchanged are skipped, and outputs whose source photo is gone are deleted.

import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import exifReader from 'exif-reader';
import sharp from 'sharp';
import yauzl from 'yauzl';

const toolsDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(toolsDir, '..');
const outDir = path.resolve(process.argv[3] ?? path.join(repoRoot, 'assets', 'wedding'));
const fullDir = path.join(outDir, 'full');
const thumbDir = path.join(outDir, 'thumbs');
const cacheDir = path.join(toolsDir, '.cache');
const buildCachePath = path.join(cacheDir, `build-${sha1(outDir).slice(0, 8)}.json`);

const FULL_SIZE = 2048;
const THUMB_SIZE = 600;
const SUPPORTED = new Set(['.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff', '.avif']);

function sha1(s) {
  return createHash('sha1').update(s, 'utf8').digest('hex');
}

const ID_LENGTH = 12; // 48 bits of the hash; collisions are handled below anyway

// Skip OS clutter and anything that isn't a supported image.
function classify(relPath) {
  const parts = relPath.split('/');
  const base = parts[parts.length - 1];
  if (parts.includes('__MACOSX') || base.startsWith('.') || base === 'Thumbs.db' || base === 'desktop.ini') {
    return 'ignore';
  }
  return SUPPORTED.has(path.posix.extname(base).toLowerCase()) ? 'image' : 'unsupported';
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw new Error(`Could not read ${file}: ${err.message}`);
  }
}

async function resolveSource() {
  if (process.argv[2]) return process.argv[2];
  const config = await readJson(path.join(toolsDir, 'wedding.config.json'), {});
  if (config.dropboxLink) return config.dropboxLink;
  return path.join(repoRoot, 'assets', 'wedding', 'originals');
}

// ---------- Sources: each yields { relPath, fingerprint, read() -> Buffer } ----------

async function listFolder(root) {
  const photos = [];
  async function walk(dir) {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      const relPath = path.relative(root, abs).split(path.sep).join('/');
      if (e.isDirectory()) {
        if (classify(relPath + '/x.jpg') !== 'ignore') await walk(abs);
        continue;
      }
      const kind = classify(relPath);
      if (kind === 'unsupported') warnUnsupported(relPath);
      if (kind !== 'image') continue;
      const s = await stat(abs);
      photos.push({ relPath, fingerprint: `${s.size}:${s.mtimeMs}`, read: () => readFile(abs) });
    }
  }
  await mkdir(root, { recursive: true });
  await walk(root);
  return { photos, close() {} };
}

// Zip entry names are raw bytes. Dropbox writes UTF-8 without setting the zip "UTF-8" flag,
// so try UTF-8 first and only fall back to Latin-1 for names that aren't valid UTF-8.
const utf8 = new TextDecoder('utf-8', { fatal: true });
function decodeEntryName(buf) {
  try {
    return utf8.decode(buf);
  } catch {
    return buf.toString('latin1');
  }
}

// Returns a clean "a/b/c.jpg" path, or null for entries to skip. Dropbox zips include a
// "/" entry for the shared folder itself. Names are only used for sorting and slugs, never
// as filesystem paths, but anything with ".." is skipped anyway.
function normalizeEntryName(name) {
  const relPath = name.replace(/\\/g, '/').replace(/^\/+/, '');
  if (relPath === '' || relPath.split('/').includes('..')) return null;
  return relPath;
}

function openZip(zipPath) {
  return new Promise((resolve, reject) => {
    // decodeStrings: false turns off yauzl's own name validation, which rejects Dropbox's "/" entry.
    yauzl.open(zipPath, { lazyEntries: true, autoClose: false, decodeStrings: false }, (err, zip) => {
      if (err) return reject(new Error(`Could not open zip ${zipPath}: ${err.message}`));
      const photos = [];
      zip.on('error', reject);
      zip.on('end', () => resolve({ photos, close: () => zip.close() }));
      zip.on('entry', (entry) => {
        const relPath = normalizeEntryName(decodeEntryName(entry.fileName));
        if (relPath && !relPath.endsWith('/')) {
          const kind = classify(relPath);
          if (kind === 'unsupported') warnUnsupported(relPath);
          if (kind === 'image') {
            photos.push({
              relPath,
              fingerprint: `${entry.uncompressedSize}:${entry.crc32}`,
              read: () => readZipEntry(zip, entry)
            });
          }
        }
        zip.readEntry();
      });
      zip.readEntry();
    });
  });
}

function readZipEntry(zip, entry) {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (err, stream) => {
      if (err) return reject(err);
      const chunks = [];
      stream.on('data', (c) => chunks.push(c));
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', reject);
    });
  });
}

// Dropbox serves a shared folder as a zip when the link has dl=1.
async function downloadDropbox(link) {
  const url = new URL(link);
  if (!/(^|\.)dropbox\.com$/.test(url.hostname)) {
    throw new Error(`Not a Dropbox link: ${url.hostname}`);
  }
  url.searchParams.set('dl', '1');

  await mkdir(cacheDir, { recursive: true });
  const zipPath = path.join(cacheDir, 'dropbox-download.zip');
  console.log('Downloading Dropbox folder (this can take a while)...');

  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Dropbox download failed: HTTP ${res.status} ${res.statusText}`);
  const type = res.headers.get('content-type') || '';
  if (type.includes('text/html')) {
    throw new Error('Dropbox returned a web page instead of a zip. Check that the link is a shared ' +
      'folder link that anyone with the link can view.');
  }
  await pipeline(Readable.fromWeb(res.body), createWriteStream(zipPath));
  const { size } = await stat(zipPath);
  console.log(`  downloaded ${(size / 1024 / 1024).toFixed(1)} MB`);
  return zipPath;
}

async function openSource(source) {
  if (/^https?:\/\//i.test(source)) return openZip(await downloadDropbox(source));
  if (source.toLowerCase().endsWith('.zip')) return openZip(path.resolve(source));
  return listFolder(path.resolve(source));
}

const warned = new Set();
function warnUnsupported(relPath) {
  if (warned.has(relPath)) return;
  warned.add(relPath);
  const heic = /\.hei[cf]$/i.test(relPath) ? ' (export HEIC photos as JPEG first)' : '';
  console.warn(`  skipping unsupported file: ${relPath}${heic}`);
}

// ---------- Build ----------

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

async function render(input, outPath, size, quality) {
  await sharp(input)
    .rotate() // apply EXIF orientation before metadata is dropped
    .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality, mozjpeg: true })
    .toFile(outPath);
}

// EXIF capture time as camera-local "YYYY-MM-DDTHH:MM:SS", or null if the photo has none.
// Timezone offsets are ignored: most cameras don't record one, and they're all set to
// the local time where the photo was taken, so comparing local clock times is consistent.
// exif-reader parses the zone-less EXIF string as if it were UTC, so the ISO string
// reproduces the camera's clock reading exactly.
async function captureTime(input) {
  try {
    const { exif } = await sharp(input).metadata();
    if (!exif) return null;
    const { Photo = {} } = exifReader(exif);
    const taken = Photo.DateTimeOriginal ?? Photo.DateTimeDigitized;
    return taken instanceof Date && !isNaN(taken) ? taken.toISOString().slice(0, 19) : null;
  } catch {
    return null;
  }
}

async function removeStale(dir, keep) {
  for (const f of await readdir(dir)) {
    if (f.endsWith('.jpg') && !keep.has(f)) {
      await unlink(path.join(dir, f));
      console.log(`  removed stale ${path.basename(dir)}/${f}`);
    }
  }
}

async function main() {
  const source = await resolveSource();
  await mkdir(fullDir, { recursive: true });
  await mkdir(thumbDir, { recursive: true });

  const { photos: found, close } = await openSource(source);
  const cache = await readJson(buildCachePath, {});
  const nextCache = {};

  // Stable pseudo-random order: alphabetical by SHA1(path within the source folder).
  found.sort((a, b) => sha1(a.relPath).localeCompare(sha1(b.relPath)));

  // Lets an unchanged photo whose output name changed be renamed instead of re-rendered.
  const nameByKey = new Map(Object.entries(cache).map(([name, entry]) => [entry.key, name]));

  const used = new Set();
  const manifest = [];
  let built = 0;
  let renamed = 0;
  let failed = 0;

  try {
    for (const photo of found) {
      const hash = sha1(photo.relPath);
      let outName = hash.slice(0, ID_LENGTH) + '.jpg';
      if (used.has(outName)) outName = hash + '.jpg'; // vanishingly rare prefix collision

      const fullPath = path.join(fullDir, outName);
      const thumbPath = path.join(thumbDir, outName);
      const key = `${photo.relPath}|${photo.fingerprint}`;

      try {
        let dims = cache[outName]?.key === key ? cache[outName] : null;

        const oldName = nameByKey.get(key);
        if (!dims && oldName && oldName !== outName && !used.has(oldName)) {
          const oldFull = path.join(fullDir, oldName);
          const oldThumb = path.join(thumbDir, oldName);
          if ((await exists(oldFull)) && (await exists(oldThumb))) {
            await rename(oldFull, fullPath);
            await rename(oldThumb, thumbPath);
            dims = cache[oldName];
            renamed++;
          }
        }

        if (!dims || !(await exists(fullPath)) || !(await exists(thumbPath))) {
          const input = await photo.read();
          await render(input, fullPath, FULL_SIZE, 82);
          await render(input, thumbPath, THUMB_SIZE, 75);
          const { width, height } = await sharp(fullPath).metadata();
          dims = { key, width, height, taken: await captureTime(input) };
          built++;
          console.log(`  built ${outName}  (${photo.relPath})`);
        } else if (dims.taken === undefined) {
          // Cache entry from before capture times were recorded: read the original once.
          dims = { ...dims, taken: await captureTime(await photo.read()) };
        }
        used.add(outName);
        nextCache[outName] = dims;
        manifest.push({
          full: `full/${outName}`,
          thumb: `thumbs/${outName}`,
          width: dims.width,
          height: dims.height,
          taken: dims.taken
        });
      } catch (err) {
        failed++;
        console.error(`  FAILED ${photo.relPath}: ${err.message}`);
      }
    }
  } finally {
    close();
  }

  await removeStale(fullDir, used);
  await removeStale(thumbDir, used);

  await mkdir(cacheDir, { recursive: true });
  await writeFile(buildCachePath, JSON.stringify(nextCache, null, 2));
  await writeFile(
    path.join(outDir, 'photos.js'),
    '// Generated by tools/build-wedding-gallery.mjs. Do not edit by hand.\n' +
      `window.WEDDING_PHOTOS = ${JSON.stringify(manifest, null, 2)};\n`
  );

  console.log(`Done: ${manifest.length} photo(s) in gallery, ${built} (re)built` +
    (renamed ? `, ${renamed} renamed` : '') + (failed ? `, ${failed} FAILED` : '') + '.');
  if (failed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
