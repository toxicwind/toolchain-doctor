#!/usr/bin/env node
// src/cli.mjs
// Command-line entrypoint for toolchain-doctor

import path from 'node:path';
import {
  auditBunConfig,
  formatBunConfigReport,
  auditCargoLinker,
  formatCargoLinkerReport,
  auditDepSpecifiers,
  formatDepSpecifierReport,
  RetrievalBenchmark,
} from './index.mjs';

const args = process.argv.slice(2);
const command = args[0] || 'help';

const isJson = args.includes('--json');
const isApply = args.includes('--apply');
const rootIdx = args.indexOf('--root');
const rootDir = rootIdx !== -1 && args[rootIdx + 1] ? path.resolve(args[rootIdx + 1]) : process.cwd();

function showHelp() {
  console.log(`
toolchain-doctor - Diagnostic CLI for modern polyglot monorepos and AST code intelligence

Commands:
  audit-bun           Audit bun.lock configVersion, isolated vs hoisted mode, and bunfig.toml
  audit-cargo         Audit Cargo target OS cfg linker behavior (cargo#12472)
  audit-deps          Audit catalog: and workspace: dependency specifier resolution
  benchmark-retriever Compare AST Graph Indexer vs Lexical BM25 on multi-file repos
  audit-all           Run full diagnostic suite across Bun, Cargo, and Monorepo dependencies
  help                Show this message

Options:
  --root <dir>        Target repository root directory (default: current directory)
  --apply             Automatically rewrite fixable broken dependency specifiers (audit-deps)
  --json              Output raw structured JSON
`);
}

function runBenchmark() {
  const sampleFixture = {
    'packages/core/src/index.mjs': `
      import { formatRecord } from './formatter.mjs';
      export function processMetrics(data) {
        return formatRecord(data);
      }
    `,
    'packages/core/src/formatter.mjs': `
      export function formatRecord(record) {
        return JSON.stringify(record);
      }
    `,
    'packages/server/src/handler.mjs': `
      import { processMetrics } from 'core';
      export function handleRequest(req) {
        return processMetrics(req.body);
      }
    `,
    'packages/utils/src/helpers.mjs': `
      export function sanitizeInput(str) {
        return str.trim();
      }
    `,
  };

  const benchmark = new RetrievalBenchmark(sampleFixture);
  const result = benchmark.runComparison({
    query: 'formatRecord',
    expectedDefFile: 'packages/core/src/formatter.mjs',
    expectedBlastRadius: ['packages/core/src/index.mjs', 'packages/server/src/handler.mjs'],
  });

  if (isJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`=== AST Graph Indexer vs Lexical BM25 Benchmark ===`);
    console.log(`Query: "${result.query}"`);
    console.log(`Expected Definition: ${result.expectedDefFile}`);
    console.log(`\nAST Graph Indexer:`);
    console.log(`  Top match: ${result.ast.topDoc} (Def Accuracy: ${result.ast.defAccuracy})`);
    console.log(`  Transitive Blast Radius Discovered: ${result.ast.blastDiscovered.join(', ')}`);
    console.log(`  Blast Radius Recall: ${(result.ast.blastRecall * 100).toFixed(1)}%`);
    console.log(`  Query Latency: ${result.ast.durationMs}ms`);
    console.log(`\nLexical BM25 Retriever:`);
    console.log(`  Top match: ${result.bm25.topDoc} (Def Accuracy: ${result.bm25.defAccuracy})`);
    console.log(`  Blast Radius Recall: ${(result.bm25.blastRecall * 100).toFixed(1)}%`);
    console.log(`  Query Latency: ${result.bm25.durationMs}ms`);
    console.log(`\nMechanistic Distinction:`);
    console.log(`  ${result.mechanisticDifference.explanation}`);
  }
}

switch (command) {
  case 'audit-bun': {
    const report = auditBunConfig({ root: rootDir });
    if (isJson) console.log(JSON.stringify(report, null, 2));
    else console.log(formatBunConfigReport(report));
    break;
  }
  case 'audit-cargo': {
    const report = auditCargoLinker();
    if (isJson) console.log(JSON.stringify(report, null, 2));
    else console.log(formatCargoLinkerReport(report));
    break;
  }
  case 'audit-deps': {
    const report = auditDepSpecifiers({ root: rootDir, apply: isApply });
    if (isJson) console.log(JSON.stringify(report, null, 2));
    else console.log(formatDepSpecifierReport(report));
    break;
  }
  case 'benchmark-retriever': {
    runBenchmark();
    break;
  }
  case 'audit-all': {
    const bunReport = auditBunConfig({ root: rootDir });
    const cargoReport = auditCargoLinker();
    const depReport = auditDepSpecifiers({ root: rootDir, apply: isApply });

    if (isJson) {
      console.log(JSON.stringify({ bun: bunReport, cargo: cargoReport, deps: depReport }, null, 2));
    } else {
      console.log(formatBunConfigReport(bunReport));
      console.log('\n----------------------------------------\n');
      console.log(formatCargoLinkerReport(cargoReport));
      console.log('\n----------------------------------------\n');
      console.log(formatDepSpecifierReport(depReport));
    }
    break;
  }
  case 'help':
  case '--help':
  case '-h':
  default:
    showHelp();
    break;
}
