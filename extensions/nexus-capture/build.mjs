import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const sharedFiles = ['background.js', 'popup.html', 'popup.js'];

function copyShared(destDir) {
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });
  for (const file of sharedFiles) {
    fs.copyFileSync(path.join(root, file), path.join(destDir, file));
  }
  fs.cpSync(path.join(root, 'icons'), path.join(destDir, 'icons'), { recursive: true });
}

const baseManifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

// Firefox target (background.scripts, gecko settings, zero service_worker key)
const firefoxOut = path.join(root, 'dist', 'firefox');
copyShared(firefoxOut);
const firefoxManifest = JSON.parse(JSON.stringify(baseManifest));
firefoxManifest.background = { scripts: ['background.js'] };
fs.writeFileSync(
  path.join(firefoxOut, 'manifest.json'),
  JSON.stringify(firefoxManifest, null, 2) + '\n',
  'utf8'
);

// Chrome / Edge target (background.service_worker, no Firefox-only gecko block)
const chromeOut = path.join(root, 'dist', 'chrome');
copyShared(chromeOut);
const chromeManifest = JSON.parse(JSON.stringify(baseManifest));
chromeManifest.background = { service_worker: 'background.js' };
delete chromeManifest.browser_specific_settings;
fs.writeFileSync(
  path.join(chromeOut, 'manifest.json'),
  JSON.stringify(chromeManifest, null, 2) + '\n',
  'utf8'
);

console.log('Built Firefox extension at dist/firefox and Chrome extension at dist/chrome');
