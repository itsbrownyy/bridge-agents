// Linux x86_64. Use Tauri's cached AppImage tools and a throwaway key, never a release key.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { env, stdout } from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';

const dir = fs.mkdtempSync(join(tmpdir(), 'bridge-update-'));
const file = (...parts) => join(dir, ...parts);
const version = '0.5.1';
const server = createServer();
try {
  const plugin = join(
    env.XDG_CACHE_HOME || join(homedir(), '.cache'),
    'tauri/linuxdeploy-plugin-appimage.AppImage',
  );
  const run = (cmd, args, extra = {}) =>
    execFileSync(cmd, args, { cwd: dir, env: { ...env, ...extra } });
  // Reuse the plugin's embedded type-2 runtime to avoid downloading one.
  run(plugin, ['--appimage-extract']);
  const offset = Number(run(plugin, ['--appimage-offset']));
  fs.writeFileSync(file('runtime'), fs.readFileSync(plugin).subarray(0, offset));
  fs.mkdirSync(file('AppDir'));
  fs.copyFileSync('apps/bridge/src-tauri/icons/icon.png', file('AppDir/bridge.png'));
  fs.writeFileSync(
    file('AppDir/bridge.desktop'),
    '[Desktop Entry]\nType=Application\nName=Bridge\nExec=AppRun\nIcon=bridge\nCategories=Utility;\n',
  );
  for (const label of ['old', 'new']) {
    fs.writeFileSync(file('AppDir/AppRun'), `#!/bin/sh\necho ${label} > "$1"\n`, { mode: 0o755 });
    run(
      file('squashfs-root/usr/bin/appimagetool'),
      ['--runtime-file', 'runtime', 'AppDir', label + '.AppImage'],
      { ARCH: 'x86_64' },
    );
  }
  const macs = ['darwin-aarch64', 'darwin-x86_64'];
  fs.mkdirSync(file('Bridge.app/Contents/MacOS'), { recursive: true });
  for (const mac of macs) {
    fs.writeFileSync(file('Bridge.app/Contents/MacOS/bridge'), '#!/bin/sh\necho ' + mac + '\n', {
      mode: 0o755,
    });
    run('tar', ['czf', mac + '.app.tar.gz', 'Bridge.app']);
  }
  const tauri = resolve('node_modules/.bin/tauri');
  run(tauri, ['signer', 'generate', '--ci', '-w', 'test.key', '-p', '']);
  const targets = [];
  for (const target of ['linux-x86_64', ...macs]) {
    const asset = target === 'linux-x86_64' ? 'new.AppImage' : target + '.app.tar.gz';
    fs.mkdirSync(file(target));
    fs.renameSync(file(asset), file(target, asset));
    run(
      tauri,
      ['signer', 'sign', '--app-version', version, '-f', 'test.key', '-p', '', join(target, asset)],
      { TAURI_SIGNING_PRIVATE_KEY: undefined },
    );
    targets.push(target + '=' + target);
  }
  const release = (args) =>
    run('node', [resolve('scripts/releases/desktop.mjs'), ...args], {
      BRIDGE_RELEASE_VERSION: version,
      BRIDGE_UPDATE_URL: '',
      BRIDGE_PQ_REQUIRED: '',
      BRIDGE_UPDATER_PUBKEY: fs.readFileSync(file('test.key.pub'), 'utf8'),
    });
  release(['config', 'config.json']);
  release(['manifest', 'feed', ...targets]);
  const read = (path) => JSON.parse(fs.readFileSync(file(path), 'utf8'));
  const config = read('config.json').plugins.updater;
  const feed = read('feed/latest.json');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const assets = new Map();
  for (const entry of Object.values(feed.platforms)) {
    const name = entry.url.split('/').pop();
    assets.set('/' + name, fs.readFileSync(file('feed', name)));
    entry.url = base + '/' + name;
  }
  server.on('request', (req, res) => {
    if (req.url === '/latest.json') return res.end(JSON.stringify(feed));
    if (assets.has(req.url)) return res.end(assets.get(req.url));
    res.writeHead(404).end();
  });
  config.endpoints = [base + '/latest.json'];
  config.dangerousInsecureTransportProtocol = true;
  const child = spawn(
    'cargo',
    [
      'test',
      '--locked',
      '--manifest-path',
      'apps/bridge/src-tauri/Cargo.toml',
      '--lib',
      '--',
      '--ignored',
      '--exact',
      'update_smoke::signed_update',
      '--nocapture',
    ],
    {
      stdio: 'inherit',
      env: {
        ...env,
        CARGO_BUILD_JOBS: '2',
        BRIDGE_SMOKE_DIR: dir,
        BRIDGE_SMOKE_CONFIG: JSON.stringify(config),
        APPIMAGE_EXTRACT_AND_RUN: '1',
      },
    },
  );
  const [code] = await once(child, 'exit');
  assert.equal(code, 0);
  for (let i = 0; i < 100 && !fs.statSync(file('restarted'), { throwIfNoEntry: false })?.size; i++)
    await delay(100);
  assert.equal(fs.readFileSync(file('restarted'), 'utf8').trim(), 'new');
  stdout.write('Verified both Mac archives and restarted the new signed AppImage.\n');
} finally {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
