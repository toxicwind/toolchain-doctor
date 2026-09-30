// src/bun-config-audit.mjs
// Tells you which linker mode Bun will actually use for a repo, per Bun documentation:
//   configVersion 0 or absent -> hoisted, always
//   configVersion 1           -> isolated for workspace projects, hoisted for single-package
// Checks bunfig.toml for explicit [install] linker overrides which win over defaults.

import fs from 'node:fs';
import path from 'node:path';

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function auditBunConfig(options = {}) {
  const rootDir = path.resolve(options.root || process.cwd());
  const pkgPath = path.join(rootDir, 'package.json');
  const pkg = readJsonSafe(pkgPath);

  if (!pkg) {
    return {
      status: 'error',
      root: rootDir,
      error: `no readable package.json at ${pkgPath}`,
      hasWorkspaces: false,
      lockfileFound: null,
      configVersion: null,
      configVersionExplicit: false,
      defaultLinkerForConfigVersion: null,
      bunfigOverride: null,
      effectiveLinker: null,
      notes: [`no readable package.json at ${pkgPath}`],
    };
  }

  const workspacesField = pkg.workspaces;
  const hasWorkspaces = Array.isArray(workspacesField)
    ? workspacesField.length > 0
    : Boolean(workspacesField && typeof workspacesField === 'object');

  const lockPath = path.join(rootDir, 'bun.lock');
  const binLockPath = path.join(rootDir, 'bun.lockb');

  const report = {
    status: 'ok',
    root: rootDir,
    hasWorkspaces,
    lockfileFound: null,
    configVersion: null,
    configVersionExplicit: false,
    defaultLinkerForConfigVersion: null,
    bunfigOverride: null,
    effectiveLinker: null,
    notes: [],
  };

  if (fs.existsSync(lockPath)) {
    report.lockfileFound = 'bun.lock';
    const raw = fs.readFileSync(lockPath, 'utf8');
    const m = raw.match(/"configVersion"\s*:\s*(\d+)/);
    if (m) {
      report.configVersion = Number(m[1]);
      report.configVersionExplicit = true;
    } else {
      report.configVersion = 0;
      report.notes.push('no "configVersion" key in bun.lock -- Bun treats this the same as configVersion 0 (pre-1.3.2 project)');
    }
  } else if (fs.existsSync(binLockPath)) {
    report.lockfileFound = 'bun.lockb';
    report.notes.push("bun.lockb is the old binary lockfile format, can't be text-scanned; run `bun install` once to migrate to bun.lock");
  } else {
    report.notes.push('no bun.lock or bun.lockb found -- run `bun install` at least once first, then re-run this');
  }

  if (report.configVersion === 0) {
    report.defaultLinkerForConfigVersion = 'hoisted';
  } else if (report.configVersion === 1) {
    report.defaultLinkerForConfigVersion = hasWorkspaces ? 'isolated' : 'hoisted';
  } else if (report.configVersion !== null) {
    report.notes.push(`unrecognized configVersion value ${report.configVersion} -- Bun currently documents only 0 and 1`);
  }

  const bunfigPath = path.join(rootDir, 'bunfig.toml');
  if (fs.existsSync(bunfigPath)) {
    const bunfig = fs.readFileSync(bunfigPath, 'utf8');
    const linkerMatch = bunfig.match(/\[install\][^[]*?linker\s*=\s*["']([^"']+)["']/s);
    if (linkerMatch) {
      report.bunfigOverride = linkerMatch[1];
    }
  }

  report.effectiveLinker = report.bunfigOverride || report.defaultLinkerForConfigVersion || null;

  return report;
}

export function formatBunConfigReport(report) {
  if (report.status === 'error') {
    return `[BUN-AUDIT ERROR] ${report.error}`;
  }

  const lines = [
    `=== Bun Linker Configuration Audit ===`,
    `Root: ${report.root}`,
    `Workspaces declared in package.json: ${report.hasWorkspaces ? 'yes' : 'no'}`,
    `Lockfile: ${report.lockfileFound ?? 'none found'}`,
  ];

  if (report.configVersion !== null) {
    lines.push(`configVersion: ${report.configVersion}${report.configVersionExplicit ? '' : ' (implicit, key absent)'}`);
    lines.push(`Bun's documented default for this configVersion + workspace state: ${report.defaultLinkerForConfigVersion}`);
  }

  if (report.bunfigOverride) {
    lines.push(`bunfig.toml [install] linker override: "${report.bunfigOverride}" (wins over configVersion default)`);
  }

  lines.push(`\nEffective Linker: ${report.effectiveLinker ?? 'unknown'}`);

  if (report.effectiveLinker === 'isolated') {
    lines.push(
      `\n[WARNING] 'isolated' mode is the setting Bun walked back to opt-in (1.3.0 -> 1.3.2) after it broke monorepos ` +
      `expecting hoisted dependencies. If a bundler config or postinstall script assumes flat node_modules, ` +
      `force hoisted explicitly in bunfig.toml or with: bun install --linker hoisted`
    );
  }

  for (const n of report.notes) {
    lines.push(`! ${n}`);
  }

  return lines.join('\n');
}
