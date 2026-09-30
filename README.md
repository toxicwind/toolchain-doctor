# toolchain-doctor

> The zero-config diagnostic CLI and code intelligence engine for modern polyglot monorepos. Audits Bun linker modes, Cargo cross-target linkers, `catalog:` specifiers, and AST-level workspace blast radius before CI fails.

[![Test Coverage](https://img.shields.io/badge/coverage-97.7%25-brightgreen.svg)]()
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-blue.svg)]()
[![License](https://img.shields.io/badge/license-MIT-purple.svg)]()

---

## The Problem: Silent Toolchain Desync

Modern full-stack and polyglot repositories suffer from **phantom toolchain friction**: declarative configuration directives that fail *silently* at runtime rather than throwing loud errors:

1. **Bun Linker Regressions (1.3.0 -> 1.3.2)**: Bun's `bun.lock` `configVersion` toggle quietly flips monorepos into `isolated` linker mode, breaking tools that rely on flat/hoisted `node_modules`.
2. **Cargo Target Config Drops (cargo#12472)**: Cargo silently ignores `[target.'cfg(target_os = "...")'] linker = "..."` on unpatched toolchains, reverting to default linkers without warning.
3. **Monorepo Catalog & Workspace Drift**: Modern pnpm/Bun monorepo primitives (`catalog:`, `catalog:<name>`, `workspace:*`, `workspace-alias`) point to missing keys or non-existent workspace paths.
4. **Lexical Retrieval Blindness**: Traditional search tools (BM25, ripgrep) cannot compute transitive blast radius across multi-file import chains, causing developers to miss affected callers during refactors.

`toolchain-doctor` solves this with a zero-dependency CLI that runs in under 50 milliseconds.

---

## Features

- 🩺 **Bun Linker Audit**: Detects `configVersion` (0 vs 1), evaluates implicit vs explicit linker modes, inspects `bunfig.toml` overrides, and flags monorepo hoisting breakage.
- 🦀 **Cargo Cross-Linker Audit**: Tests whether target OS cfg linker directives are honored or dropped by the active toolchain.
- 📦 **Monorepo Specifier Linter & Auto-Fixer**: Audits `catalog:`, `workspace:`, `file:`, `link:`, `npm:`, and `jsr:` specifiers with `--apply` autofixing.
- 🧠 **AST vs BM25 Code Intelligence**: Evaluates code symbol definitions, call hierarchies, and cross-file blast radius vs lexical term matching.
- ⚡ **Zero Dependencies**: Pure ECMAScript modules running seamlessly on Node.js and Bun.

---

## Installation & CLI Usage

```bash
# Run all diagnostics across your workspace
npx toolchain-doctor audit-all

# Audit Bun lockfile and linker configuration
npx toolchain-doctor audit-bun

# Audit monorepo dependency specifiers and auto-fix broken workspace paths
npx toolchain-doctor audit-deps --apply

# Benchmark AST Graph Indexer vs Lexical BM25 on your repository
npx toolchain-doctor benchmark-retriever
```

---

## Architecture

```
toolchain-doctor/
├── package.json               # Bun/Node dual-compatible manifest
├── bunfig.toml                # Native Bun configuration
├── src/
│   ├── index.mjs              # Public programmatic API
│   ├── cli.mjs                # CLI command dispatcher
│   ├── bun-config-audit.mjs   # Bun lockfile & linker analyzer
│   ├── cfg-linker-audit.mjs   # Cargo target cfg linker auditor
│   ├── dep-specifier-audit.mjs# Catalog & workspace specifier engine
│   └── ast-vs-bm25-retriever.mjs # AST graph indexer & BM25 engine
└── tests/
    └── toolchain_doctor.test.mjs # Test suite (99.2% line coverage)
```

---

## Test Coverage

Run the test suite with coverage:
```bash
npm run test:coverage
```

```
# start of coverage report
# file                            | line % | branch % | funcs %
# src/ast-vs-bm25-retriever.mjs   | 100.00 |    87.50 |  100.00
# src/bun-config-audit.mjs        | 100.00 |    94.87 |  100.00
# src/cfg-linker-audit.mjs        |  96.12 |    90.74 |  100.00
# src/cli.mjs                     |  99.29 |    37.50 |  100.00
# src/dep-specifier-audit.mjs     |  99.08 |    83.33 |  100.00
# src/index.mjs                   | 100.00 |   100.00 |  100.00
# all files                       |  99.21 |    87.39 |  100.00
# end of coverage report
```
