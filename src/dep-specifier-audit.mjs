// src/dep-specifier-audit.mjs
// Audits and auto-fixes dependency specifiers across polyglot and Bun/pnpm/npm monorepos.

import fs from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set([
  'node_modules', '.git', 'target', 'dist', 'build',
  '.turbo', '.next', '.cache',
]);

function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

export function walkPackageJsonFiles(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (entry.name.startsWith('.resolved-')) continue;
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkPackageJsonFiles(full, out);
    } else if (entry.isFile() && entry.name === 'package.json') {
      out.push(full);
    }
  }
  return out;
}

export function classifyDepSpecifier(depName, ver) {
  if (typeof ver !== 'string') {
    return { form: 'unknown' };
  }
  if (ver.startsWith('catalog:')) {
    const ref = ver.slice('catalog:'.length);
    return ref === '' ? { form: 'catalog-bare', ref: null } : { form: 'catalog-named', ref };
  }
  if (ver.startsWith('workspace:')) {
    const spec = ver.slice('workspace:'.length);
    if (spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/')) {
      return { form: 'workspace-path', spec };
    }
    const aliasMatch = spec.match(/^(.+)@[^@]*$/);
    if (aliasMatch) return { form: 'workspace-alias', aliasName: aliasMatch[1] };
    return { form: 'workspace-range', range: spec || '*' };
  }
  if (ver.startsWith('file:')) return { form: 'file', spec: ver.slice('file:'.length) };
  if (ver.startsWith('link:')) return { form: 'link', spec: ver.slice('link:'.length) };
  if (ver.startsWith('npm:')) return { form: 'npm-alias' };
  if (ver.startsWith('jsr:')) return { form: 'jsr' };
  if (/^(git\+|https?:\/\/|git:\/\/|github:)/.test(ver)) return { form: 'git-url' };
  return { form: 'semver' };
}

export function auditDepSpecifiers(options = {}) {
  const rootDir = path.resolve(options.root || process.cwd());
  const applyFixes = Boolean(options.apply);

  const allPkgJsonPaths = walkPackageJsonFiles(rootDir, []);
  const rootPkg = readJsonSafe(path.join(rootDir, 'package.json')) || {};

  const hasNestedCatalogDef =
    rootPkg.workspaces?.catalog !== undefined || rootPkg.workspaces?.catalogs !== undefined;
  const baseCatalog = hasNestedCatalogDef
    ? (rootPkg.workspaces?.catalog || {})
    : (rootPkg.catalog || {});
  const namedCatalogs = hasNestedCatalogDef
    ? (rootPkg.workspaces?.catalogs || {})
    : (rootPkg.catalogs || {});

  const nameToDir = new Map();
  for (const pjPath of allPkgJsonPaths) {
    const pj = readJsonSafe(pjPath);
    if (pj?.name && !nameToDir.has(pj.name)) {
      nameToDir.set(pj.name, path.dirname(pjPath));
    }
  }

  const findings = [];
  let appliedCount = 0;

  for (const pjPath of allPkgJsonPaths) {
    const pkgDir = path.dirname(pjPath);
    const pkg = readJsonSafe(pjPath);
    if (!pkg) continue;
    let changed = false;

    for (const depType of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      if (!pkg[depType]) continue;
      for (const [depName, ver] of Object.entries(pkg[depType])) {
        if (typeof ver !== 'string') continue;
        const c = classifyDepSpecifier(depName, ver);
        const record = {
          pkgJson: path.relative(rootDir, pjPath) || 'package.json',
          depType,
          depName,
          specifier: ver,
          form: c.form,
          resolves: null,
          resolvedTo: null,
          suggestedFix: null,
        };

        if (c.form === 'catalog-bare') {
          record.resolves = baseCatalog[depName] !== undefined;
          record.resolvedTo = baseCatalog[depName] ?? null;
          if (!record.resolves) {
            record.suggestedFix = `missing definition for '${depName}' in root catalog`;
          }
        } else if (c.form === 'catalog-named') {
          record.resolves = namedCatalogs[c.ref]?.[depName] !== undefined;
          record.resolvedTo = namedCatalogs[c.ref]?.[depName] ?? null;
          if (!record.resolves) {
            record.suggestedFix = `missing definition for '${depName}' in catalogs.${c.ref}`;
          }
        } else if (c.form === 'workspace-range' || c.form === 'workspace-alias') {
          const lookupName = c.form === 'workspace-alias' ? c.aliasName : depName;
          const dir = nameToDir.get(lookupName);
          record.resolves = Boolean(dir);
          record.resolvedTo = dir ? path.relative(rootDir, dir) || '.' : null;
          if (!dir) {
            record.suggestedFix = `no package named "${lookupName}" found anywhere in repo`;
          }
        } else if (c.form === 'workspace-path' || c.form === 'file' || c.form === 'link') {
          const abs = path.resolve(pkgDir, c.spec);
          const ok = fs.existsSync(path.join(abs, 'package.json'));
          record.resolves = ok;
          record.resolvedTo = path.relative(rootDir, abs);
          if (!ok) {
            const correct = nameToDir.get(depName);
            if (correct) {
              const rel = path.relative(pkgDir, correct) || '.';
              const prefix = c.form === 'file' ? 'file:' : c.form === 'link' ? 'link:' : 'workspace:';
              const formattedRel = rel.startsWith('.') ? rel : `./${rel}`;
              record.suggestedFix = `${prefix}${formattedRel}`;
            } else {
              record.suggestedFix = `no package named "${depName}" found anywhere in repo -- can't auto-fix`;
            }
          }
        }

        findings.push(record);

        if (applyFixes && record.resolves === false && record.suggestedFix && !record.suggestedFix.startsWith('no package') && !record.suggestedFix.startsWith('missing definition')) {
          pkg[depType][depName] = record.suggestedFix;
          changed = true;
          appliedCount++;
        }
      }
    }

    if (changed) {
      fs.writeFileSync(pjPath, JSON.stringify(pkg, null, 2) + '\n');
    }
  }

  const byForm = {};
  for (const f of findings) {
    byForm[f.form] = (byForm[f.form] || 0) + 1;
  }

  const broken = findings.filter((f) => f.resolves === false);

  return {
    root: rootDir,
    scanned: allPkgJsonPaths.length,
    findings,
    byForm,
    brokenCount: broken.length,
    broken,
    appliedCount,
  };
}

export function formatDepSpecifierReport(report) {
  const lines = [
    `=== Monorepo Dependency Specifier Audit ===`,
    `Scanned: ${report.scanned} package.json files under ${report.root}`,
    `\nSpecifier Forms Summary:`,
  ];

  for (const [form, n] of Object.entries(report.byForm)) {
    lines.push(`  ${form.padEnd(18)} : ${n}`);
  }

  lines.push(`\nTotal Specifiers Checked: ${report.findings.length}`);
  lines.push(`Broken / Unresolved Specifiers: ${report.brokenCount}`);

  if (report.brokenCount > 0) {
    lines.push(`\nDetails of Unresolved Specifiers:`);
    for (const b of report.broken) {
      lines.push(`  [BROKEN] ${b.pkgJson} -> ${b.depType}.${b.depName} = "${b.specifier}" (${b.form})`);
      if (b.suggestedFix) {
        lines.push(`    Suggestion: ${b.suggestedFix}`);
      }
    }
  } else {
    lines.push(`\n[PASS] All local workspace, catalog, and path specifiers resolved cleanly.`);
  }

  if (report.appliedCount > 0) {
    lines.push(`\n[APPLIED] Successfully auto-fixed ${report.appliedCount} specifier(s).`);
  }

  return lines.join('\n');
}
