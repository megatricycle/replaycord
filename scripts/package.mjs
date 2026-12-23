// Packages the built extension (`dist/`) into a zip that can be uploaded to
// the Chrome Web Store. Run through `npm run publish`, which builds first.
//
// The zip is written by hand with `node:zlib` so packaging needs no dependency
// and works on any OS (Windows has no reliable `zip` binary on PATH).

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST_DIR = path.join(ROOT, 'dist');
const RELEASE_DIR = path.join(ROOT, 'release');
const ARTIFACT_NAME = 'replaycord';

// Sourcemaps are a debugging aid that the store does not need: they roughly
// double the artifact and the source is already public on GitHub.
const EXCLUDED_SUFFIX = '.map';

// A fixed DOS timestamp keeps rebuilds byte-identical, so the zip can be
// compared or checksummed across machines. 1980-01-01 00:00:00 is the epoch
// of the DOS date format.
const DOS_TIME = 0;
const DOS_DATE = (1 << 5) | 1;

const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;
const VERSION = 20;
const UTF8_NAME_FLAG = 0x0800;
const DEFLATE_METHOD = 8;

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let crc = n;
        for (let bit = 0; bit < 8; bit++) {
            crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
        }
        table[n] = crc;
    }
    return table;
})();

function crc32(data) {
    let crc = 0xffffffff;
    for (const byte of data) {
        crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function readManifest() {
    const manifestPath = path.join(DIST_DIR, 'manifest.json');
    let text;
    try {
        text = readFileSync(manifestPath, 'utf8');
    } catch {
        throw new Error(
            `No built manifest at ${manifestPath}; run "npm run build" first.`,
        );
    }

    let manifest;
    try {
        manifest = JSON.parse(text);
    } catch {
        throw new Error(
            `The built manifest at ${manifestPath} is not valid JSON.`,
        );
    }
    return manifest;
}

function manifestVersion() {
    const { version } = readManifest();
    if (typeof version !== 'string' || version.length === 0) {
        throw new Error('The built manifest has no version string.');
    }
    return version;
}

/**
 * Lists the files to package, as paths relative to `dist/` with forward
 * slashes, so `manifest.json` sits at the zip root as the store requires.
 */
function collectFiles(directory, prefix = '') {
    const files = [];
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        const absolute = path.join(directory, entry.name);

        if (entry.isDirectory()) {
            files.push(...collectFiles(absolute, relative));
        } else if (entry.isFile() && !entry.name.endsWith(EXCLUDED_SUFFIX)) {
            files.push({ absolute, relative });
        }
    }
    return files;
}

const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;

function buildZip(files) {
    if (files.length > MAX_UINT16) {
        throw new Error(
            `The zip would hold ${files.length} entries; the limit is ` +
                `${MAX_UINT16}.`,
        );
    }

    const localEntries = [];
    const centralEntries = [];
    let offset = 0;
    let totalUncompressed = 0;

    for (const { absolute, relative } of files) {
        const data = readFileSync(absolute);
        const compressed = deflateRawSync(data, { level: 9 });
        const checksum = crc32(data);
        const name = Buffer.from(relative, 'utf8');

        // Fail before any header is written: the 32-bit fields would
        // otherwise overflow silently or throw a RangeError mid-archive.
        if (data.length > MAX_UINT32 || compressed.length > MAX_UINT32) {
            throw new Error(
                `"${relative}" is too large for a zip (${data.length} bytes).`,
            );
        }
        if (offset > MAX_UINT32) {
            throw new Error('The zip exceeds the 4 GiB offset limit.');
        }

        const local = Buffer.alloc(30);
        local.writeUInt32LE(LOCAL_HEADER_SIGNATURE, 0);
        local.writeUInt16LE(VERSION, 4);
        local.writeUInt16LE(UTF8_NAME_FLAG, 6);
        local.writeUInt16LE(DEFLATE_METHOD, 8);
        local.writeUInt16LE(DOS_TIME, 10);
        local.writeUInt16LE(DOS_DATE, 12);
        local.writeUInt32LE(checksum, 14);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(name.length, 26);
        local.writeUInt16LE(0, 28);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(CENTRAL_HEADER_SIGNATURE, 0);
        central.writeUInt16LE(VERSION, 4);
        central.writeUInt16LE(VERSION, 6);
        central.writeUInt16LE(UTF8_NAME_FLAG, 8);
        central.writeUInt16LE(DEFLATE_METHOD, 10);
        central.writeUInt16LE(DOS_TIME, 12);
        central.writeUInt16LE(DOS_DATE, 14);
        central.writeUInt32LE(checksum, 16);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt16LE(0, 30); // extra length
        central.writeUInt16LE(0, 32); // comment length
        central.writeUInt16LE(0, 34); // disk number start
        central.writeUInt16LE(0, 36); // internal attributes
        central.writeUInt32LE(0, 38); // external attributes
        central.writeUInt32LE(offset, 42);

        localEntries.push(local, name, compressed);
        centralEntries.push(central, name);

        offset += local.length + name.length + compressed.length;
        totalUncompressed += data.length;
    }

    const centralSize = centralEntries.reduce(
        (sum, part) => sum + part.length,
        0,
    );
    if (centralSize > MAX_UINT32) {
        throw new Error('The zip central directory exceeds the 4 GiB limit.');
    }

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(EOCD_SIGNATURE, 0);
    eocd.writeUInt16LE(0, 4); // disk number
    eocd.writeUInt16LE(0, 6); // disk with central directory
    eocd.writeUInt16LE(files.length, 8); // entries on this disk
    eocd.writeUInt16LE(files.length, 10); // total entries
    eocd.writeUInt32LE(centralSize, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20); // comment length

    return {
        zip: Buffer.concat([...localEntries, ...centralEntries, eocd]),
        totalUncompressed,
    };
}

function formatBytes(bytes) {
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    return `${(bytes / 1024).toFixed(1)} KiB`;
}

function main() {
    const version = manifestVersion();
    const files = collectFiles(DIST_DIR).sort((a, b) =>
        a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0,
    );
    if (files.length === 0) {
        throw new Error(`No files to package in ${DIST_DIR}.`);
    }

    const { zip, totalUncompressed } = buildZip(files);
    mkdirSync(RELEASE_DIR, { recursive: true });

    const outputPath = path.join(
        RELEASE_DIR,
        `${ARTIFACT_NAME}-${version}.zip`,
    );
    writeFileSync(outputPath, zip);

    console.log(
        `Packaged ${files.length} files (${formatBytes(totalUncompressed)} ` +
            `uncompressed) into ${path.relative(ROOT, outputPath)} ` +
            `(${formatBytes(zip.length)}).`,
    );
}

try {
    main();
} catch (error) {
    console.error(
        `Packaging failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
}
