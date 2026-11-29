#!/usr/bin/env node
/** Stamps the build id into out/sw.js so each deploy gets its own shell cache. */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PLACEHOLDER = '__BUILD_ID__';

export function stampServiceWorker(outDir, buildId) {
  const file = path.join(outDir, 'sw.js');
  const source = readFileSync(file, 'utf8');
  if (!source.includes(PLACEHOLDER)) {
    throw new Error(`${PLACEHOLDER} placeholder not found in ${file}`);
  }
  writeFileSync(file, source.split(PLACEHOLDER).join(buildId));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const buildId = process.env.GITHUB_SHA ?? String(Date.now());
  stampServiceWorker(path.join(root, 'out'), buildId);
  console.log(`Stamped out/sw.js with build ${buildId}`);
}
