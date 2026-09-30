// tests/toolchain_doctor.test.mjs
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';

import {
  auditBunConfig,
  formatBunConfigReport,
  inferTargetOs,
  runVariant,
  auditCargoLinker,
  formatCargoLinkerReport,
  classifyDepSpecifier,
  walkPackageJsonFiles,
  auditDepSpecifiers,
  formatDepSpecifierReport,
  tokenizeCode,
  ASTGraphIndexer,
  BM25Retriever,
  RetrievalBenchmark,
} from '../src/index.mjs';

function createTempDir(prefix = 'test-td-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ==========================================
// 1. BUN CONFIG AUDIT TESTS
// ==========================================
test('auditBunConfig: returns error when package.json is missing', () => {
  const dir = createTempDir('bun-missing-');
  const report = auditBunConfig({ root: dir });
  assert.strictEqual(report.status, 'error');
  assert.match(report.error, /no readable package\.json/);
  const formatted = formatBunConfigReport(report);
  assert.match(formatted, /\[BUN-AUDIT ERROR\]/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('auditBunConfig: handles single-package project with bun.lock configVersion 0', () => {
  const dir = createTempDir('bun-cv0-');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'single-pkg' }));
  fs.writeFileSync(path.join(dir, 'bun.lock'), '{\n  "lockfileVersion": 1,\n  "configVersion": 0\n}');

  const report = auditBunConfig({ root: dir });
  assert.strictEqual(report.status, 'ok');
  assert.strictEqual(report.hasWorkspaces, false);
  assert.strictEqual(report.configVersion, 0);
  assert.strictEqual(report.defaultLinkerForConfigVersion, 'hoisted');
  assert.strictEqual(report.effectiveLinker, 'hoisted');

  const formatted = formatBunConfigReport(report);
  assert.match(formatted, /Effective Linker: hoisted/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('auditBunConfig: handles workspaces with configVersion 1 defaulting to isolated and warns', () => {
  const dir = createTempDir('bun-cv1-ws-');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'ws-root',
    workspaces: ['packages/*']
  }));
  fs.writeFileSync(path.join(dir, 'bun.lock'), '{\n  "lockfileVersion": 1,\n  "configVersion": 1\n}');

  const report = auditBunConfig({ root: dir });
  assert.strictEqual(report.status, 'ok');
  assert.strictEqual(report.hasWorkspaces, true);
  assert.strictEqual(report.configVersion, 1);
  assert.strictEqual(report.defaultLinkerForConfigVersion, 'isolated');
  assert.strictEqual(report.effectiveLinker, 'isolated');

  const formatted = formatBunConfigReport(report);
  assert.match(formatted, /\[WARNING\] 'isolated' mode/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('auditBunConfig: bunfig.toml override wins over configVersion default', () => {
  const dir = createTempDir('bun-override-');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'ws-root',
    workspaces: { packages: ['packages/*'] }
  }));
  fs.writeFileSync(path.join(dir, 'bun.lock'), '{\n  "lockfileVersion": 1,\n  "configVersion": 1\n}');
  fs.writeFileSync(path.join(dir, 'bunfig.toml'), '[install]\nlinker = "hoisted"\n');

  const report = auditBunConfig({ root: dir });
  assert.strictEqual(report.status, 'ok');
  assert.strictEqual(report.bunfigOverride, 'hoisted');
  assert.strictEqual(report.effectiveLinker, 'hoisted');

  const formatted = formatBunConfigReport(report);
  assert.match(formatted, /bunfig\.toml \[install\] linker override: "hoisted"/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('auditBunConfig: handles lockfile with missing configVersion key, bun.lockb, and no lockfile', () => {
  const dir1 = createTempDir('bun-nokey-');
  fs.writeFileSync(path.join(dir1, 'package.json'), JSON.stringify({ name: 'pkg' }));
  fs.writeFileSync(path.join(dir1, 'bun.lock'), '{\n  "lockfileVersion": 1\n}');
  const rep1 = auditBunConfig({ root: dir1 });
  assert.strictEqual(rep1.configVersion, 0);
  assert.strictEqual(rep1.configVersionExplicit, false);
  fs.rmSync(dir1, { recursive: true, force: true });

  const dir2 = createTempDir('bun-binlock-');
  fs.writeFileSync(path.join(dir2, 'package.json'), JSON.stringify({ name: 'pkg' }));
  fs.writeFileSync(path.join(dir2, 'bun.lockb'), 'BINARY_DATA');
  const rep2 = auditBunConfig({ root: dir2 });
  assert.strictEqual(rep2.lockfileFound, 'bun.lockb');
  assert.match(rep2.notes[0], /bun\.lockb is the old binary lockfile/);
  fs.rmSync(dir2, { recursive: true, force: true });

  const dir3 = createTempDir('bun-nolock-');
  fs.writeFileSync(path.join(dir3, 'package.json'), JSON.stringify({ name: 'pkg' }));
  const rep3 = auditBunConfig({ root: dir3 });
  assert.strictEqual(rep3.lockfileFound, null);
  assert.match(rep3.notes[0], /no bun\.lock or bun\.lockb found/);
  fs.rmSync(dir3, { recursive: true, force: true });

  const dir4 = createTempDir('bun-unknown-cv-');
  fs.writeFileSync(path.join(dir4, 'package.json'), JSON.stringify({ name: 'pkg' }));
  fs.writeFileSync(path.join(dir4, 'bun.lock'), '{\n  "configVersion": 99\n}');
  const rep4 = auditBunConfig({ root: dir4 });
  assert.strictEqual(rep4.configVersion, 99);
  assert.match(rep4.notes[0], /unrecognized configVersion value 99/);
  fs.rmSync(dir4, { recursive: true, force: true });
});

// ==========================================
// 2. CARGO LINKER AUDIT TESTS
// ==========================================
test('inferTargetOs: correctly identifies target operating systems', () => {
  assert.strictEqual(inferTargetOs('x86_64-unknown-linux-gnu'), 'linux');
  assert.strictEqual(inferTargetOs('aarch64-apple-darwin'), 'macos');
  assert.strictEqual(inferTargetOs('x86_64-pc-windows-msvc'), 'windows');
  assert.strictEqual(inferTargetOs('unknown-target-triple'), '');
  assert.strictEqual(inferTargetOs(''), '');
});

test('runVariant: exercises HONORED, IGNORED, and NO_FLAG parsing', () => {
  const scratch = createTempDir('test-variant-');

  // 1. HONORED mock
  const mockHonoredExec = () => 'running rustc -C linker=/usr/bin/true -o main';
  const resHonored = runVariant(scratch, 'v1', '# cfg', 'linux', 'x86_64-unknown-linux-gnu', mockHonoredExec);
  assert.strictEqual(resHonored.status, 'HONORED');

  // 2. IGNORED mock
  const mockIgnoredExec = () => 'running rustc -C linker=/usr/bin/gcc -o main';
  const resIgnored = runVariant(scratch, 'v2', '# cfg', 'linux', 'x86_64-unknown-linux-gnu', mockIgnoredExec);
  assert.strictEqual(resIgnored.status, 'IGNORED');

  // 3. NO_FLAG mock with error output
  const mockErrorExec = () => {
    const err = new Error('command failed');
    err.stdout = 'compiling...';
    err.stderr = 'no linker flag';
    throw err;
  };
  const resNoFlag = runVariant(scratch, 'v3', '# cfg', 'linux', 'x86_64-unknown-linux-gnu', mockErrorExec);
  assert.strictEqual(resNoFlag.status, 'NO_FLAG');

  fs.rmSync(scratch, { recursive: true, force: true });
});

test('auditCargoLinker: mock options verify honored vs ignored reporting', () => {
  const repHonored = auditCargoLinker({ mock: true, mockCfgHonored: true, mockTripleHonored: true });
  assert.strictEqual(repHonored.status, 'ok');
  assert.strictEqual(repHonored.cfgResult.status, 'HONORED');
  assert.match(repHonored.verdict, /IS honored/);
  const formattedHonored = formatCargoLinkerReport(repHonored);
  assert.match(formattedHonored, /HONORED/);

  const repIgnored = auditCargoLinker({ mock: true, mockCfgHonored: false, mockTripleHonored: false });
  assert.strictEqual(repIgnored.cfgResult.status, 'NO_FLAG');
  assert.match(repIgnored.verdict, /NOT honored/);
  assert.strictEqual(repIgnored.notes.length, 1);
  const formattedIgnored = formatCargoLinkerReport(repIgnored);
  assert.match(formattedIgnored, /NOT honored/);
});

test('auditCargoLinker: handles live toolchain detection with custom execSync mock', () => {
  // Mock live success where cargo and rustc are present and cfg is honored
  const mockExec = (cmd) => {
    if (cmd === 'cargo --version') return 'cargo 1.78.0\n';
    if (cmd === 'rustc --version') return 'rustc 1.78.0\n';
    if (cmd === 'rustc -vV') return 'host: x86_64-unknown-linux-gnu\n';
    if (cmd === 'cargo build -vv') return 'rustc -C linker=/usr/bin/true';
    return '';
  };

  const report = auditCargoLinker({ execSync: mockExec });
  assert.strictEqual(report.status, 'ok');
  assert.strictEqual(report.targetOs, 'linux');
  assert.strictEqual(report.cfgResult.status, 'HONORED');
  assert.match(report.verdict, /IS honored/);

  // Mock target os unknown error branch
  const mockUnknownTriple = (cmd) => {
    if (cmd === 'cargo --version') return 'cargo 1.78.0\n';
    if (cmd === 'rustc --version') return 'rustc 1.78.0\n';
    if (cmd === 'rustc -vV') return 'host: unknown_arch_os\n';
    return '';
  };
  const repUnknown = auditCargoLinker({ execSync: mockUnknownTriple });
  assert.strictEqual(repUnknown.status, 'error');
  const formattedUnknown = formatCargoLinkerReport(repUnknown);
  assert.match(formattedUnknown, /Status: Error/);

  // Mock default toolchain missing (skipped)
  const repSkipped = auditCargoLinker();
  assert.ok(['skipped', 'ok'].includes(repSkipped.status));
});

// ==========================================
// 3. DEPENDENCY SPECIFIER AUDIT TESTS
// ==========================================
test('classifyDepSpecifier: categorizes all modern specifier formats', () => {
  assert.deepStrictEqual(classifyDepSpecifier('foo', null), { form: 'unknown' });
  assert.deepStrictEqual(classifyDepSpecifier('foo', 123), { form: 'unknown' });
  assert.deepStrictEqual(classifyDepSpecifier('foo', 'catalog:'), { form: 'catalog-bare', ref: null });
  assert.deepStrictEqual(classifyDepSpecifier('foo', 'catalog:testing'), { form: 'catalog-named', ref: 'testing' });
  assert.deepStrictEqual(classifyDepSpecifier('foo', 'workspace:*'), { form: 'workspace-range', range: '*' });
  assert.deepStrictEqual(classifyDepSpecifier('foo', 'workspace:^1.2.3'), { form: 'workspace-range', range: '^1.2.3' });
  assert.deepStrictEqual(classifyDepSpecifier('foo', 'workspace:@org/core@*'), { form: 'workspace-alias', aliasName: '@org/core' });
  assert.deepStrictEqual(classifyDepSpecifier('foo', 'workspace:./packages/core'), { form: 'workspace-path', spec: './packages/core' });
  assert.deepStrictEqual(classifyDepSpecifier('foo', 'file:./local'), { form: 'file', spec: './local' });
  assert.deepStrictEqual(classifyDepSpecifier('foo', 'link:../external'), { form: 'link', spec: '../external' });
  assert.deepStrictEqual(classifyDepSpecifier('foo', 'npm:real-name@^1.0.0'), { form: 'npm-alias' });
  assert.deepStrictEqual(classifyDepSpecifier('foo', 'jsr:@std/fs@1'), { form: 'jsr' });
  assert.deepStrictEqual(classifyDepSpecifier('foo', 'git+https://github.com/a/b'), { form: 'git-url' });
  assert.deepStrictEqual(classifyDepSpecifier('foo', '^2.0.0'), { form: 'semver' });
});

test('walkPackageJsonFiles: gracefully handles empty or non-existent dirs', () => {
  const list = walkPackageJsonFiles('/non_existent_directory_for_testing');
  assert.deepStrictEqual(list, []);
});

test('auditDepSpecifiers: validates catalogs, workspace packages, and autofixes broken paths', () => {
  const rootDir = createTempDir('dep-audit-');

  // Root package with catalog and named catalogs
  fs.writeFileSync(
    path.join(rootDir, 'package.json'),
    JSON.stringify({
      name: 'root-monorepo',
      workspaces: ['packages/*'],
      catalog: {
        zod: '^3.23.8',
        typescript: '^5.5.0',
      },
      catalogs: {
        testing: {
          vitest: '^2.0.0',
        },
      },
      devDependencies: {
        typescript: 'catalog:',
        unlisted: 'catalog:',
        vitest: 'catalog:testing',
        jest: 'catalog:testing',
      },
    }, null, 2)
  );

  // Sub-package A: valid workspace-range, broken workspace-path, broken file:, broken link:
  const pkgADir = path.join(rootDir, 'packages', 'pkg-a');
  fs.mkdirSync(pkgADir, { recursive: true });
  fs.writeFileSync(
    path.join(pkgADir, 'package.json'),
    JSON.stringify({
      name: '@repo/pkg-a',
      version: '1.0.0',
      dependencies: {
        zod: 'catalog:',
        '@repo/pkg-b': 'workspace:../pkg-b-wrong-path',
        '@repo/missing-pkg': 'workspace:*',
        '@repo/pkg-b-file': 'file:../pkg-b-wrong-file',
        '@repo/pkg-b-link': 'link:../pkg-b-wrong-link',
      },
    }, null, 2)
  );

  // Sub-package B: target package
  const pkgBDir = path.join(rootDir, 'packages', 'pkg-b');
  fs.mkdirSync(pkgBDir, { recursive: true });
  fs.writeFileSync(
    path.join(pkgBDir, 'package.json'),
    JSON.stringify({
      name: '@repo/pkg-b',
      version: '1.0.0',
      dependencies: {
        '@repo/pkg-a': 'workspace:^',
      },
    }, null, 2)
  );

  // First audit run without apply
  const report1 = auditDepSpecifiers({ root: rootDir, apply: false });
  assert.strictEqual(report1.scanned, 3);
  assert.ok(report1.brokenCount > 0);

  // Verify missing catalog detected
  const missingCatalog = report1.broken.find((b) => b.depName === 'unlisted');
  assert.ok(missingCatalog);
  assert.match(missingCatalog.suggestedFix, /missing definition for 'unlisted' in root catalog/);

  // Verify broken workspace path identified
  const brokenPath = report1.broken.find((b) => b.depName === '@repo/pkg-b');
  assert.ok(brokenPath);
  assert.strictEqual(brokenPath.resolves, false);
  assert.match(brokenPath.suggestedFix, /workspace:\.\.\/pkg-b/);

  // Second run with apply=true
  const report2 = auditDepSpecifiers({ root: rootDir, apply: true });
  assert.ok(report2.appliedCount >= 1);

  // Check that pkg-a's package.json was updated with suggested fix
  const updatedPkgA = JSON.parse(fs.readFileSync(path.join(pkgADir, 'package.json'), 'utf8'));
  assert.strictEqual(updatedPkgA.dependencies['@repo/pkg-b'], 'workspace:../pkg-b');

  const formatted = formatDepSpecifierReport(report2);
  assert.match(formatted, /=== Monorepo Dependency Specifier Audit ===/);
  assert.match(formatted, /\[APPLIED\] Successfully auto-fixed/);

  fs.rmSync(rootDir, { recursive: true, force: true });
});

test('auditDepSpecifiers: nested workspaces.catalog and file/link specifiers', () => {
  const rootDir = createTempDir('dep-nested-');
  fs.writeFileSync(
    path.join(rootDir, 'package.json'),
    JSON.stringify({
      name: 'nested-root',
      workspaces: {
        packages: ['packages/*'],
        catalog: { lodash: '^4.17.21' },
        catalogs: { utils: { chalk: '^5.0.0' } }
      },
      dependencies: {
        lodash: 'catalog:',
        chalk: 'catalog:utils'
      }
    }, null, 2)
  );

  const report = auditDepSpecifiers({ root: rootDir });
  assert.strictEqual(report.brokenCount, 0);
  const formatted = formatDepSpecifierReport(report);
  assert.match(formatted, /\[PASS\] All local workspace/);
  fs.rmSync(rootDir, { recursive: true, force: true });
});

// ==========================================
// 4. AST GRAPH INDEXER VS BM25 RETRIEVER TESTS
// ==========================================
test('tokenizeCode: handles code identifiers, camelCase, snake_case, and stop words', () => {
  assert.deepStrictEqual(tokenizeCode(''), []);
  assert.deepStrictEqual(tokenizeCode(null), []);
  assert.deepStrictEqual(tokenizeCode(123), []);
  const tokens = tokenizeCode('function calculateTaxRate_v2(userProfileData) { return 0.15; }');
  assert.ok(tokens.includes('calculatetaxrate_v2'));
  assert.ok(tokens.includes('tax'));
  assert.ok(tokens.includes('rate'));
  assert.ok(tokens.includes('profile'));
  assert.ok(!tokens.includes('the'));
});

test('ASTGraphIndexer: indexes functions, classes, exports, and resolves call graphs', () => {
  const indexer = new ASTGraphIndexer();
  const file1 = 'src/service.mjs';
  const content1 = `
    import { formatOutput as fmt } from './format.mjs';
    import defaultLogger from './logger.mjs';
    export const CONFIG_DEFAULT = { active: true };

    export class ServiceManager {
      constructor() {}
    }

    export async function startService(config) {
      defaultLogger();
      return fmt(config);
    }
  `;

  const file2 = 'src/format.mjs';
  const content2 = `
    export function formatOutput(data) {
      return JSON.stringify(data);
    }
  `;

  const file3 = 'src/logger.mjs';
  const content3 = `
    export default function defaultLogger() {
      console.log('logger active');
    }
  `;

  indexer.indexFile(file1, content1);
  indexer.indexFile(file2, content2);
  indexer.indexFile(file3, content3);

  // 1. Symbol resolution
  const resolved = indexer.resolveSymbol('startService');
  assert.strictEqual(resolved.length, 1);
  assert.strictEqual(resolved[0].fileId, 'src/service.mjs');
  assert.strictEqual(resolved[0].kind, 'function');

  const resolvedClass = indexer.resolveSymbol('ServiceManager');
  assert.strictEqual(resolvedClass.length, 1);
  assert.strictEqual(resolvedClass[0].kind, 'class');

  const resolvedConst = indexer.resolveSymbol('CONFIG_DEFAULT');
  assert.strictEqual(resolvedConst.length, 1);
  assert.strictEqual(resolvedConst[0].kind, 'variable');

  // 2. Callers & Blast Radius (handles alias fmt -> formatOutput)
  const callers = indexer.getCallers('formatOutput');
  assert.ok(callers.includes('src/service.mjs'));

  const blast = indexer.getBlastRadius('formatOutput');
  assert.ok(blast.includes('src/service.mjs'));

  // 3. Query
  const results = indexer.query('startService');
  assert.ok(results.length >= 1);
  assert.strictEqual(results[0].symbol.name, 'startService');
});

test('BM25Retriever: scores and ranks documents by term specificity', () => {
  const bm25 = new BM25Retriever();
  bm25.addDocument('doc1', 'quantum computing qubit superposition entanglement');
  bm25.addDocument('doc2', 'classical computing processor transistor binary logic');
  bm25.addDocument('doc3', 'database indexing btree query optimization transaction');

  const q1 = bm25.query('superposition entanglement');
  assert.ok(q1.length > 0);
  assert.strictEqual(q1[0].docId, 'doc1');

  const q2 = bm25.query('btree query');
  assert.ok(q2.length > 0);
  assert.strictEqual(q2[0].docId, 'doc3');

  const qEmpty = bm25.query('unmatchedtermxyz');
  assert.strictEqual(qEmpty.length, 0);
});

test('RetrievalBenchmark: accurately demonstrates AST superiority in multi-file blast radius', () => {
  const codebase = {
    'packages/math/calc.mjs': `
      export function addNumbers(a, b) { return a + b; }
    `,
    'packages/app/processor.mjs': `
      import { addNumbers } from '../math/calc.mjs';
      export function executeMath(x, y) {
        return addNumbers(x, y);
      }
    `,
    'packages/client/main.mjs': `
      import { executeMath } from '../app/processor.mjs';
      export function run() {
        return executeMath(10, 20);
      }
    `,
  };

  const benchmark = new RetrievalBenchmark(codebase);
  const result = benchmark.runComparison({
    query: 'addNumbers',
    expectedDefFile: 'packages/math/calc.mjs',
    expectedBlastRadius: ['packages/app/processor.mjs', 'packages/client/main.mjs'],
  });

  assert.strictEqual(result.ast.defAccuracy, true);
  assert.strictEqual(result.ast.blastRecall, 1.0); // AST traversed processor.mjs and client/main.mjs
  assert.ok(result.bm25.blastRecall < 1.0); // BM25 fails to find client/main.mjs because main.mjs does NOT contain the token 'addNumbers'
  assert.strictEqual(result.mechanisticDifference.transitiveEdgeBlindness, true);
});

// ==========================================
// 5. CLI INTEGRATION TESTS
// ==========================================
test('cli: runs help and subcommands via child_process', () => {
  const cliPath = path.resolve('src/cli.mjs');

  const helpOut = execSync(`node ${cliPath} help`, { encoding: 'utf8' });
  assert.match(helpOut, /toolchain-doctor - Diagnostic CLI/);

  const bunOut = execSync(`node ${cliPath} audit-bun --json`, { encoding: 'utf8' });
  const bunJson = JSON.parse(bunOut);
  assert.strictEqual(bunJson.status, 'ok');

  const depOut = execSync(`node ${cliPath} audit-deps --json`, { encoding: 'utf8' });
  const depJson = JSON.parse(depOut);
  assert.strictEqual(typeof depJson.scanned, 'number');

  const benchOut = execSync(`node ${cliPath} benchmark-retriever --json`, { encoding: 'utf8' });
  const benchJson = JSON.parse(benchOut);
  assert.strictEqual(benchJson.query, 'formatRecord');
});

test('cli: runs human-readable commands', () => {
  const cliPath = path.resolve('src/cli.mjs');
  const bunOut = execSync(`node ${cliPath} audit-bun`, { encoding: 'utf8' });
  assert.match(bunOut, /=== Bun Linker Configuration Audit ===/);

  const cargoOut = execSync(`node ${cliPath} audit-cargo`, { encoding: 'utf8' });
  assert.match(cargoOut, /=== Cargo Linker Configuration Audit ===/);

  const depOut = execSync(`node ${cliPath} audit-deps`, { encoding: 'utf8' });
  assert.match(depOut, /=== Monorepo Dependency Specifier Audit ===/);

  const benchOut = execSync(`node ${cliPath} benchmark-retriever`, { encoding: 'utf8' });
  assert.match(benchOut, /=== AST Graph Indexer vs Lexical BM25 Benchmark ===/);

  const allOut = execSync(`node ${cliPath} audit-all`, { encoding: 'utf8' });
  assert.match(allOut, /Bun Linker Configuration Audit/);
  assert.match(allOut, /Cargo Linker Configuration Audit/);
  assert.match(allOut, /Monorepo Dependency Specifier Audit/);
});
