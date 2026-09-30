// src/index.mjs
// Public API for toolchain-doctor

export { auditBunConfig, formatBunConfigReport } from './bun-config-audit.mjs';
export { inferTargetOs, runVariant, auditCargoLinker, formatCargoLinkerReport } from './cfg-linker-audit.mjs';
export {
  classifyDepSpecifier,
  walkPackageJsonFiles,
  auditDepSpecifiers,
  formatDepSpecifierReport,
} from './dep-specifier-audit.mjs';
export {
  tokenizeCode,
  ASTGraphIndexer,
  BM25Retriever,
  RetrievalBenchmark,
} from './ast-vs-bm25-retriever.mjs';
