// src/cfg-linker-audit.mjs
// Audits Cargo linker behavior: evaluates whether [target.'cfg(target_os = "...")'].linker
// is honored on the host toolchain or silently dropped per cargo#12472 / cargo#12535.

import { execSync as defaultExecSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export function inferTargetOs(hostTriple = '') {
  const triple = hostTriple.toLowerCase();
  if (triple.includes('linux')) return 'linux';
  if (triple.includes('darwin') || triple.includes('macos')) return 'macos';
  if (triple.includes('windows')) return 'windows';
  return '';
}

export function runVariant(workDir, name, configBody, targetOs, hostTriple, execSync = defaultExecSync) {
  const dir = path.join(workDir, name);
  fs.mkdirSync(path.join(dir, '.cargo'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });

  fs.writeFileSync(
    path.join(dir, 'Cargo.toml'),
    `[package]\nname = "harness"\nversion = "0.0.0"\nedition = "2021"\n`
  );
  fs.writeFileSync(path.join(dir, 'src', 'main.rs'), `fn main() {}\n`);
  fs.writeFileSync(path.join(dir, '.cargo', 'config.toml'), configBody);

  let log = '';
  try {
    log = execSync('cargo build -vv', { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    log = (err.stdout || '') + '\n' + (err.stderr || '');
  }

  const match = log.match(/-C\s+linker=([^\s]+)/);
  if (match) {
    const binary = path.basename(match[1]);
    if (binary === 'true') {
      return { status: 'HONORED', flag: match[0], output: log };
    }
    return { status: 'IGNORED', flag: match[0], output: log };
  }
  return { status: 'NO_FLAG', flag: null, output: log };
}

export function auditCargoLinker(options = {}) {
  const execSync = options.execSync || defaultExecSync;
  const isMock = options.mock !== undefined ? options.mock : false;
  
  if (isMock) {
    const mockCfgHonored = options.mockCfgHonored ?? true;
    const mockTripleHonored = options.mockTripleHonored ?? true;
    const notes = [];
    if (!mockTripleHonored) {
      notes.push('Triple-based baseline also failed to honor linker= directive.');
    }
    return {
      status: 'ok',
      hasCargo: true,
      hasRustc: true,
      cargoVersion: 'cargo 1.78.0',
      rustcVersion: 'rustc 1.78.0',
      hostTriple: 'x86_64-unknown-linux-gnu',
      targetOs: 'linux',
      cfgResult: mockCfgHonored
        ? { status: 'HONORED', flag: '-C linker=true' }
        : { status: 'NO_FLAG', flag: null },
      tripleResult: mockTripleHonored
        ? { status: 'HONORED', flag: '-C linker=true' }
        : { status: 'NO_FLAG', flag: null },
      verdict: mockCfgHonored
        ? 'cfg()-based linker IS honored on this toolchain (rustc 1.78.0). The cargo#12472 gap does not affect you.'
        : 'cfg()-based linker is NOT honored on this toolchain. Use an explicit [target.x86_64-unknown-linux-gnu] section instead.',
      notes,
    };
  }

  let cargoVersion = '';
  let rustcVersion = '';
  let hostTriple = '';

  try {
    cargoVersion = execSync('cargo --version', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    cargoVersion = '';
  }

  try {
    rustcVersion = execSync('rustc --version', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const verbose = execSync('rustc -vV', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const match = verbose.match(/^host:\s*(.+)$/m);
    if (match) hostTriple = match[1].trim();
  } catch {
    rustcVersion = '';
  }

  if (!cargoVersion || !rustcVersion) {
    return {
      status: 'skipped',
      hasCargo: Boolean(cargoVersion),
      hasRustc: Boolean(rustcVersion),
      cargoVersion: cargoVersion || null,
      rustcVersion: rustcVersion || null,
      hostTriple: hostTriple || null,
      targetOs: inferTargetOs(hostTriple),
      cfgResult: null,
      tripleResult: null,
      verdict: 'Cargo or rustc not found on PATH -- skipping live linker verification.',
      notes: ['Install cargo and rustc to evaluate target linker behavior.'],
    };
  }

  const targetOs = inferTargetOs(hostTriple);
  if (!targetOs) {
    return {
      status: 'error',
      hasCargo: true,
      hasRustc: true,
      cargoVersion,
      rustcVersion,
      hostTriple,
      targetOs: '',
      cfgResult: null,
      tripleResult: null,
      verdict: `Could not infer target_os from host triple '${hostTriple}'.`,
      notes: [],
    };
  }

  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cargo-linker-audit-'));
  const cfgConfig = `[target.'cfg(target_os = "${targetOs}")']\nlinker = "true"\n`;
  const tripleConfig = `[target.${hostTriple}]\nlinker = "true"\n`;

  const cfgResult = runVariant(scratchDir, 'cfg-based', cfgConfig, targetOs, hostTriple, execSync);
  const tripleResult = runVariant(scratchDir, 'triple-based', tripleConfig, targetOs, hostTriple, execSync);

  const cfgHonored = cfgResult.status === 'HONORED';
  const tripleHonored = tripleResult.status === 'HONORED';

  let verdict = '';
  const notes = [];

  if (cfgHonored) {
    verdict = `cfg()-based linker IS honored on this toolchain (${rustcVersion}). The cargo#12472 gap does not affect you.`;
  } else {
    verdict = `cfg()-based linker is NOT honored on this toolchain. Use an explicit [target.${hostTriple}] section instead.`;
  }

  if (!tripleHonored) {
    notes.push(
      'Triple-based baseline also failed to honor linker= directive. Check CARGO_TARGET_*_LINKER environment variables or local wrapper overrides.'
    );
  }

  try {
    fs.rmSync(scratchDir, { recursive: true, force: true });
  } catch {
    // ignore
  }

  return {
    status: 'ok',
    hasCargo: true,
    hasRustc: true,
    cargoVersion,
    rustcVersion,
    hostTriple,
    targetOs,
    cfgResult: { status: cfgResult.status, flag: cfgResult.flag },
    tripleResult: { status: tripleResult.status, flag: tripleResult.flag },
    verdict,
    notes,
  };
}

export function formatCargoLinkerReport(report) {
  const lines = [`=== Cargo Linker Configuration Audit ===`];
  if (report.status === 'skipped') {
    lines.push(`Status: Skipped (${report.verdict})`);
    return lines.join('\n');
  }
  if (report.status === 'error') {
    lines.push(`Status: Error (${report.verdict})`);
    return lines.join('\n');
  }

  lines.push(`Cargo: ${report.cargoVersion}`);
  lines.push(`Rustc: ${report.rustcVersion}`);
  lines.push(`Host Triple: ${report.hostTriple}`);
  lines.push(`Inferred Target OS: ${report.targetOs}`);

  if (report.cfgResult) {
    lines.push(`Variant A (cfg-based linker): ${report.cfgResult.status} (${report.cfgResult.flag || 'no flag'})`);
  }
  if (report.tripleResult) {
    lines.push(`Variant B (triple-based linker): ${report.tripleResult.status} (${report.tripleResult.flag || 'no flag'})`);
  }

  lines.push(`\nVerdict: ${report.verdict}`);
  for (const n of report.notes) {
    lines.push(`! ${n}`);
  }
  return lines.join('\n');
}
