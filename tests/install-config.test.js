'use strict';
// The installer runs in Windows PowerShell, whose default encodings damage settings:
// other programs read its "utf8" files as invalid JSON, and it misreads theirs.
const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  { execFileSync } = require('node:child_process');
const project = path.resolve(__dirname, '..');

test(
  'reinstalling keeps the saved settings readable',
  { skip: process.platform !== 'win32' && 'the installer needs Windows PowerShell' },
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-install-'));
    const release = path.join(root, 'release'),
      target = path.join(root, 'installed'),
      config = path.join(target, 'workspace/config.json');
    try {
      // The smallest package the installer accepts. Checking a real one has its own test.
      for (const folder of ['scripts', 'samples']) fs.mkdirSync(path.join(release, folder), { recursive: true });
      for (const name of ['install-offline.ps1', 'scripts/install-samples.ps1'])
        fs.copyFileSync(path.join(project, name), path.join(release, name));
      fs.writeFileSync(path.join(release, 'verify-offline-release.ps1'), 'param($ReleasePath)\n');
      fs.writeFileSync(path.join(release, 'samples/catalog.json'), '{"schemaVersion":2,"assets":[]}');
      fs.writeFileSync(path.join(release, 'samples/aliases.json'), '{"schemaVersion":1,"aliases":{}}');
      const saved = { chromaModel: 'D:\\Mô hình\\chroma', featureModels: { inpainting: 'big-lama' } };
      fs.mkdirSync(path.dirname(config), { recursive: true });
      fs.writeFileSync(config, JSON.stringify(saved));
      const installer = path.join(release, 'install-offline.ps1');
      const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', installer];
      execFileSync('powershell.exe', [...args, '-ReleasePath', release, '-InstallPath', target], { windowsHide: true });
      const after = JSON.parse(fs.readFileSync(config, 'utf8'));
      assert.equal(after.chromaModel, saved.chromaModel);
      assert.deepEqual(after.featureModels, saved.featureModels);
      assert(after.installedAt);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);
