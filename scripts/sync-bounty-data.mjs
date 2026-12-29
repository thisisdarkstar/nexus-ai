#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const SOURCE_DIR = path.resolve(
  process.env.BOUNTY_DATA_SOURCE ||
    path.resolve(ROOT, '../BugBountyChecklist-Chrome-Extension/assets/data')
);
const TARGET_DIR = path.resolve(ROOT, 'public/data/bounty');

const FILES = [
  'methodology.json',
  'vulnerabilities.json',
  'payloads-manifest.json',
  'payloads-bundle.json',
  'external-sources.json',
];

function main() {
  if (!fs.existsSync(SOURCE_DIR)) {
    console.error(`[sync-bounty-data] Source directory not found: ${SOURCE_DIR}`);
    console.error('Set BOUNTY_DATA_SOURCE=/path/to/assets/data to override.');
    process.exit(1);
  }

  fs.mkdirSync(TARGET_DIR, { recursive: true });

  for (const name of FILES) {
    const src = path.join(SOURCE_DIR, name);
    const dst = path.join(TARGET_DIR, name);
    if (!fs.existsSync(src)) {
      console.error(`[sync-bounty-data] Missing source file: ${src}`);
      process.exit(1);
    }
    const raw = fs.readFileSync(src, 'utf8');
    // Validate JSON integrity before copying
    JSON.parse(raw);
    fs.writeFileSync(dst, raw, 'utf8');
    const kb = (Buffer.byteLength(raw, 'utf8') / 1024).toFixed(1);
    console.log(`  synced ${name} (${kb} KB)`);
  }

  console.log(`[sync-bounty-data] All ${FILES.length} datasets copied to ${TARGET_DIR}`);
}

main();
