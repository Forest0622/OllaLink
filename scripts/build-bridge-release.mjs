#!/usr/bin/env node
/**
 * Builds a standalone Node.js 22+ Single Executable Application (SEA) release archive
 * for `@ollalink/bridge`, including platform-specific background service scripts and
 * a self-contained quickstart README.
 *
 * Usage:
 *   node scripts/build-bridge-release.mjs [--version v1.0.0] [--target macos-arm64] [--out-dir build/release]
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const BRIDGE_DIR = path.join(REPO_ROOT, 'packages', 'bridge');
const BRIDGE_PKG_PATH = path.join(BRIDGE_DIR, 'package.json');
const bridgeRequire = createRequire(BRIDGE_PKG_PATH);
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const OFFICIAL_NODE_FALLBACK_VERSION = 'v22.14.0';

function binaryHasSeaFuse(binPath) {
  const buf = fs.readFileSync(binPath);
  return buf.includes(Buffer.from(SEA_FUSE, 'ascii'));
}

/**
 * Ensures we inject SEA into a portable, statically-linked Node.js binary containing
 * NODE_SEA_FUSE. On GitHub Actions (`actions/setup-node`) `process.execPath` already
 * satisfies this; on macOS Homebrew Node (which dynamically links libnode/icu/openssl),
 * this downloads and caches the official nodejs.org binary so the output is 100% portable.
 */
function resolveSeaNodeBinary(explicitNodeBin) {
  if (explicitNodeBin) {
    if (!binaryHasSeaFuse(explicitNodeBin)) {
      throw new Error(`Provided --node-bin does not contain SEA fuse: ${explicitNodeBin}`);
    }
    return explicitNodeBin;
  }

  if (binaryHasSeaFuse(process.execPath)) {
    return process.execPath;
  }

  const platformTag =
    process.platform === 'darwin'
      ? 'darwin'
      : process.platform === 'win32'
        ? 'win'
        : 'linux';
  const archTag = process.arch;
  const distName = `node-${OFFICIAL_NODE_FALLBACK_VERSION}-${platformTag}-${archTag}`;
  const cacheDir = path.join(os.homedir(), '.cache', 'ollalink-sea-node', distName);
  const cachedBin =
    process.platform === 'win32'
      ? path.join(cacheDir, 'node.exe')
      : path.join(cacheDir, 'bin', 'node');

  if (fs.existsSync(cachedBin) && binaryHasSeaFuse(cachedBin)) {
    console.log(`  Using cached portable Node binary: ${cachedBin}`);
    return cachedBin;
  }

  console.log(
    `  Current Node (${process.execPath}) is dynamically linked without SEA fuse (e.g. Homebrew).`,
  );
  console.log(
    `  Downloading portable official Node ${OFFICIAL_NODE_FALLBACK_VERSION} (${platformTag}-${archTag})...`,
  );
  fs.mkdirSync(path.dirname(cacheDir), { recursive: true });

  const ext = process.platform === 'win32' ? 'zip' : 'tar.gz';
  const url = `https://nodejs.org/dist/${OFFICIAL_NODE_FALLBACK_VERSION}/${distName}.${ext}`;
  const tmpArchive = path.join(os.tmpdir(), `${distName}.${ext}`);
  try {
    run('curl', ['-fsSL', url, '-o', tmpArchive]);
    if (process.platform === 'win32') {
      run('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Expand-Archive -Path '${tmpArchive.replace(/'/g, "''")}' -DestinationPath '${path.dirname(cacheDir).replace(/'/g, "''")}' -Force`,
      ]);
    } else {
      run('tar', ['-xzf', tmpArchive, '-C', path.dirname(cacheDir)]);
    }
  } finally {
    if (fs.existsSync(tmpArchive)) fs.rmSync(tmpArchive, { force: true });
  }

  if (!fs.existsSync(cachedBin) || !binaryHasSeaFuse(cachedBin)) {
    throw new Error(`Downloaded Node binary missing SEA fuse: ${cachedBin}`);
  }
  return cachedBin;
}

function parseArgs(argv) {
  const args = argv.slice(2);
  let version = '';
  let target = '';
  let outDir = path.join(REPO_ROOT, 'build', 'release');
  let nodeBin = '';
  let skipSmokeTest = false;
  let bundleOnly = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--version' && args[i + 1]) version = args[++i];
    else if (a === '--target' && args[i + 1]) target = args[++i];
    else if (a === '--out-dir' && args[i + 1]) outDir = path.resolve(args[++i]);
    else if (a === '--node-bin' && args[i + 1]) nodeBin = path.resolve(args[++i]);
    else if (a === '--skip-smoke-test') skipSmokeTest = true;
    else if (a === '--bundle-only') bundleOnly = true;
  }

  return { version, target, outDir, nodeBin, skipSmokeTest, bundleOnly };
}

function detectTarget() {
  const osName =
    process.platform === 'darwin'
      ? 'macos'
      : process.platform === 'win32'
        ? 'windows'
        : process.platform === 'linux'
          ? 'linux'
          : process.platform;
  const arch = process.arch === 'x64' || process.arch === 'arm64' ? process.arch : process.arch;
  return `${osName}-${arch}`;
}

function run(cmd, args, opts = {}) {
  console.log(`$ ${cmd} ${args.join(' ')}`);
  return execFileSync(cmd, args, {
    stdio: 'inherit',
    ...opts,
  });
}

function resolvePostjectBin() {
  const candidates = [
    path.join(BRIDGE_DIR, 'node_modules', 'postject', 'dist', 'cli.js'),
    path.join(REPO_ROOT, 'node_modules', 'postject', 'dist', 'cli.js'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('postject CLI not found. Run `pnpm install` first.');
}

async function bundleBridgeCjs(bundleOut) {
  const esbuild = bridgeRequire('esbuild');
  await esbuild.build({
    entryPoints: [path.join(BRIDGE_DIR, 'src', 'cli.ts')],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    outfile: bundleOut,
    external: ['bufferutil', 'utf-8-validate'],
    banner: {
      js: "process.env.WS_NO_BUFFER_UTIL='1';process.env.WS_NO_UTF_8_VALIDATE='1';",
    },
  });
  const kb = (fs.statSync(bundleOut).size / 1024).toFixed(1);
  console.log(`Bundled ${path.relative(REPO_ROOT, bundleOut)} (${kb} KB)`);
}

function sha256File(filePath) {
  const hash = createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function buildQuickstartText(version, target) {
  const isWin = target.startsWith('windows');
  const isMac = target.startsWith('macos');

  if (isWin) {
    return [
      `OllaLink Bridge ${version} (${target})`,
      '========================================',
      '',
      '1. Make sure Ollama is running locally on http://127.0.0.1:11434.',
      '',
      '2. Start Bridge in foreground:',
      '     .\\ollalink-bridge.exe',
      '   Or with a Cloudflare Workers zero-knowledge Relay:',
      '     .\\ollalink-bridge.exe --relay wss://your-relay.workers.dev',
      '',
      '3. Optional: install as a Windows Scheduled Task (auto-start at logon) and allow LAN firewall:',
      '   Run in Administrator PowerShell:',
      '     powershell -ExecutionPolicy Bypass -File .\\install-windows-task.ps1 -ConfigureFirewall',
      '   With Relay:',
      '     powershell -ExecutionPolicy Bypass -File .\\install-windows-task.ps1 -RelayUrl "wss://your-relay.workers.dev" -ConfigureFirewall',
      '',
      '4. Remote pairing (off-LAN):',
      '     .\\ollalink-bridge.exe pair --remote --relay wss://your-relay.workers.dev',
      '',
      'Project & docs: https://github.com/Forest0622/OllaLink',
      '',
    ].join('\r\n');
  }

  if (isMac) {
    return [
      `OllaLink Bridge ${version} (${target})`,
      '========================================',
      '',
      '1. Make sure Ollama is running locally on http://127.0.0.1:11434.',
      '',
      '2. If downloaded via a browser, clear macOS quarantine once:',
      '     xattr -d com.apple.quarantine ./ollalink-bridge',
      '',
      '3. Start Bridge in foreground:',
      '     ./ollalink-bridge',
      '   Or with a Cloudflare Workers zero-knowledge Relay:',
      '     ./ollalink-bridge --relay wss://your-relay.workers.dev',
      '',
      '4. Optional: install as a macOS LaunchAgent (auto-start on login):',
      '     ./install-macos-launchagent.sh [wss://your-relay.workers.dev]',
      '',
      '5. Remote pairing (off-LAN):',
      '     ./ollalink-bridge pair --remote --relay wss://your-relay.workers.dev',
      '',
      'Project & docs: https://github.com/Forest0622/OllaLink',
      '',
    ].join('\n');
  }

  return [
    `OllaLink Bridge ${version} (${target})`,
    '========================================',
    '',
    '1. Make sure Ollama is running locally on http://127.0.0.1:11434.',
    '',
    '2. Start Bridge in foreground:',
    '     ./ollalink-bridge',
    '   Or with a Cloudflare Workers zero-knowledge Relay:',
    '     ./ollalink-bridge --relay wss://your-relay.workers.dev',
    '',
    '3. Optional: install as a Linux systemd service (Restart=always):',
    '     ./install-linux-systemd.sh --user --relay wss://your-relay.workers.dev',
    '   Or system-wide with automatic firewalld/ufw configuration:',
    '     sudo ./install-linux-systemd.sh --system --configure-firewall --relay wss://your-relay.workers.dev',
    '',
    '4. Remote pairing (off-LAN):',
    '     ./ollalink-bridge pair --remote --relay wss://your-relay.workers.dev',
    '',
    'Project & docs: https://github.com/Forest0622/OllaLink',
    '',
  ].join('\n');
}

async function main() {
  const pkg = JSON.parse(fs.readFileSync(BRIDGE_PKG_PATH, 'utf8'));
  const opts = parseArgs(process.argv);
  const version = opts.version || `v${pkg.version}`;
  const target = opts.target || detectTarget();
  const isWin = target.startsWith('windows');
  const isMac = target.startsWith('macos');

  const archiveBaseName = `ollalink-bridge-${version}-${target}`;
  const bundleOut = path.join(BRIDGE_DIR, 'dist', 'cli.cjs');

  // 1. Bundle TypeScript + workspace @ollalink/protocol + runtime deps into single CJS file
  await bundleBridgeCjs(bundleOut);
  if (opts.bundleOnly) {
    return;
  }

  console.log(`\n=== Building OllaLink Bridge Release ===`);
  console.log(`  Version : ${version}`);
  console.log(`  Target  : ${target}`);
  console.log(`  Node    : ${process.version}`);
  console.log(`  OutDir  : ${opts.outDir}\n`);

  // 2. Resolve portable Node.js binary with SEA fuse & build SEA preparation blob
  const seaNodeBin = resolveSeaNodeBinary(opts.nodeBin);
  const tmpWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ollalink-sea-'));
  const stageRoot = path.join(tmpWorkDir, archiveBaseName);
  fs.mkdirSync(stageRoot, { recursive: true });
  fs.mkdirSync(opts.outDir, { recursive: true });

  try {
    const seaBlobPath = path.join(tmpWorkDir, 'sea-prep.blob');
    const seaConfigPath = path.join(tmpWorkDir, 'sea-config.json');
    fs.writeFileSync(
      seaConfigPath,
      JSON.stringify(
        {
          main: bundleOut,
          output: seaBlobPath,
          disableExperimentalSEAWarning: true,
          useSnapshot: false,
          useCodeCache: false,
        },
        null,
        2,
      ),
    );

    run(seaNodeBin, ['--experimental-sea-config', seaConfigPath]);

    // 3. Copy portable Node binary and inject SEA blob via postject
    const binFilename = isWin ? 'ollalink-bridge.exe' : 'ollalink-bridge';
    const binPath = path.join(stageRoot, binFilename);
    fs.copyFileSync(seaNodeBin, binPath);
    if (!isWin) {
      // Ensure writable bit (e.g. Homebrew or read-only dist installs)
      fs.chmodSync(binPath, 0o755);
    }

    if (isMac) {
      run('codesign', ['--remove-signature', binPath]);
    }

    const postjectCli = resolvePostjectBin();
    const postjectArgs = [
      postjectCli,
      binPath,
      'NODE_SEA_BLOB',
      seaBlobPath,
      '--sentinel-fuse',
      SEA_FUSE,
      '--overwrite',
    ];
    if (isMac) {
      postjectArgs.push('--macho-segment-name', 'NODE_SEA');
    }
    run(process.execPath, postjectArgs);

    if (isMac) {
      run('codesign', ['--sign', '-', binPath]);
    } else if (!isWin) {
      fs.chmodSync(binPath, 0o755);
    }

    // 4. Smoke-test the standalone binary without touching ~/.ollalink
    if (!opts.skipSmokeTest) {
      const smokeDataDir = path.join(tmpWorkDir, 'smoke-data');
      const verOut = execFileSync(binPath, ['--version'], {
        encoding: 'utf8',
        env: { ...process.env, OLLALINK_DATA_DIR: smokeDataDir },
      }).trim();
      const devOut = execFileSync(binPath, ['devices', 'list'], {
        encoding: 'utf8',
        env: { ...process.env, OLLALINK_DATA_DIR: smokeDataDir },
      }).trim();
      console.log(`  Smoke --version : ${verOut}`);
      console.log(`  Smoke devices   : ${devOut}`);
      if (!verOut) {
        throw new Error('Standalone binary returned empty version output');
      }
    }

    // 5. Copy platform service scripts, LICENSE, and README.txt into staging folder
    const scriptsToCopy = isWin
      ? ['install-windows-task.ps1', 'uninstall-windows-task.ps1']
      : isMac
        ? ['install-macos-launchagent.sh', 'uninstall-macos-launchagent.sh']
        : ['install-linux-systemd.sh', 'uninstall-linux-systemd.sh'];

    for (const s of scriptsToCopy) {
      const src = path.join(REPO_ROOT, 'scripts', s);
      const dst = path.join(stageRoot, s);
      fs.copyFileSync(src, dst);
      if (!isWin) fs.chmodSync(dst, 0o755);
    }

    fs.copyFileSync(path.join(REPO_ROOT, 'LICENSE'), path.join(stageRoot, 'LICENSE'));
    fs.writeFileSync(path.join(stageRoot, 'README.txt'), buildQuickstartText(version, target));

    // 6. Create final release archive (.zip on Windows, .tar.gz on macOS/Linux)
    const archivePath = path.join(
      opts.outDir,
      isWin ? `${archiveBaseName}.zip` : `${archiveBaseName}.tar.gz`,
    );
    if (fs.existsSync(archivePath)) {
      fs.rmSync(archivePath, { force: true });
    }

    if (isWin) {
      run('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Compress-Archive -Path '${stageRoot.replace(/'/g, "''")}' -DestinationPath '${archivePath.replace(/'/g, "''")}' -Force`,
      ]);
    } else {
      run('tar', ['-czf', archivePath, '-C', tmpWorkDir, archiveBaseName]);
    }

    const sizeMb = (fs.statSync(archivePath).size / (1024 * 1024)).toFixed(1);
    const sha256 = sha256File(archivePath);
    console.log(`\nRelease archive ready:`);
    console.log(`  File   : ${archivePath}`);
    console.log(`  Size   : ${sizeMb} MB`);
    console.log(`  SHA256 : ${sha256}\n`);
  } finally {
    fs.rmSync(tmpWorkDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
