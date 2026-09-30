// src/ast-vs-bm25-retriever.mjs
// Comparative code intelligence engine: AST Directed Graph Indexer vs Lexical BM25 Retriever
// for multi-file repository navigation, blast-radius analysis, and semantic symbol discovery.

export function tokenizeCode(text = '') {
  if (!text || typeof text !== 'string') return [];
  // Split on delimiters, preserving code identifiers
  const rawTokens = text.split(/[^a-zA-Z0-9_$]+/);
  const result = [];

  for (const token of rawTokens) {
    if (!token) continue;
    result.push(token.toLowerCase());

    // Split camelCase and snake_case sub-words
    const subWords = token
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/_/g, ' ')
      .split(/\s+/)
      .map((s) => s.toLowerCase())
      .filter((s) => s.length > 1);

    for (const sub of subWords) {
      if (sub !== token.toLowerCase()) {
        result.push(sub);
      }
    }
  }

  // Filter basic noise
  const stopWords = new Set(['the', 'is', 'at', 'which', 'on', 'a', 'an', 'and', 'or', 'in', 'to', 'for']);
  return result.filter((t) => t.length > 1 && !stopWords.has(t));
}

export class ASTGraphIndexer {
  constructor() {
    this.files = new Map(); // fileId -> { path, content, lines }
    this.symbols = new Map(); // symbolId -> { id, name, fileId, line, kind, signature }
    this.fileExports = new Map(); // fileId -> Set<symbolId>
    this.edges = []; // { from, to, type: 'defines' | 'imports' | 'calls' | 'reexports' }
  }

  indexFile(filePath, content) {
    const lines = content.split('\n');
    const fileId = filePath;
    this.files.set(fileId, { path: filePath, content, lines, lineCount: lines.length });
    this.fileExports.set(fileId, new Set());

    for (let i = 0; i < lines.length; i++) {
      const lineNum = i + 1;
      const line = lines[i];

      // 1. Function declarations: (export) function name(...)
      const fnMatch = line.match(/(?:export\s+)?(?:async\s+)?function\s+([a-zA-Z0-9_$]+)\s*\(([^)]*)\)/);
      if (fnMatch) {
        const name = fnMatch[1];
        const isExport = line.includes('export');
        const symbolId = `${fileId}:${name}`;
        const symbol = {
          id: symbolId,
          name,
          fileId,
          line: lineNum,
          kind: 'function',
          signature: `${name}(${fnMatch[2].trim()})`,
          isExport,
        };
        this.symbols.set(symbolId, symbol);
        this.edges.push({ from: fileId, to: symbolId, type: 'defines' });
        if (isExport) this.fileExports.get(fileId).add(symbolId);
      }

      // 2. Class declarations: (export) class Name
      const classMatch = line.match(/(?:export\s+)?class\s+([a-zA-Z0-9_$]+)/);
      if (classMatch) {
        const name = classMatch[1];
        const isExport = line.includes('export');
        const symbolId = `${fileId}:${name}`;
        const symbol = {
          id: symbolId,
          name,
          fileId,
          line: lineNum,
          kind: 'class',
          signature: `class ${name}`,
          isExport,
        };
        this.symbols.set(symbolId, symbol);
        this.edges.push({ from: fileId, to: symbolId, type: 'defines' });
        if (isExport) this.fileExports.get(fileId).add(symbolId);
      }

      // 3. Export const / let variables: export const name = ...
      const constMatch = line.match(/export\s+(?:const|let|var)\s+([a-zA-Z0-9_$]+)/);
      if (constMatch) {
        const name = constMatch[1];
        const symbolId = `${fileId}:${name}`;
        const symbol = {
          id: symbolId,
          name,
          fileId,
          line: lineNum,
          kind: 'variable',
          signature: `const ${name}`,
          isExport: true,
        };
        this.symbols.set(symbolId, symbol);
        this.edges.push({ from: fileId, to: symbolId, type: 'defines' });
        this.fileExports.get(fileId).add(symbolId);
      }

      // 4. Imports: import { X, Y as Z } from './path'
      const importNamedMatch = line.match(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/);
      if (importNamedMatch) {
        const rawItems = importNamedMatch[1].split(',');
        const importTarget = importNamedMatch[2];
        for (const item of rawItems) {
          const trimmed = item.trim();
          if (!trimmed) continue;
          const [orig, alias] = trimmed.split(/\s+as\s+/);
          this.edges.push({
            from: fileId,
            to: importTarget,
            type: 'imports',
            importedSymbol: orig.trim(),
            localAlias: (alias || orig).trim(),
            line: lineNum,
          });
        }
      }

      // 5. Default import: import Foo from './path'
      const defaultImportMatch = line.match(/import\s+([a-zA-Z0-9_$]+)\s+from\s*['"]([^'"]+)['"]/);
      if (defaultImportMatch && !line.includes('{')) {
        this.edges.push({
          from: fileId,
          to: defaultImportMatch[2],
          type: 'imports',
          importedSymbol: 'default',
          localAlias: defaultImportMatch[1].trim(),
          line: lineNum,
        });
      }

      // 6. Function calls / usage: name(...)
      const callMatches = line.matchAll(/([a-zA-Z0-9_$]+)\s*\(/g);
      for (const cm of callMatches) {
        const calledName = cm[1];
        if (['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'import'].includes(calledName)) continue;
        this.edges.push({ from: fileId, to: calledName, type: 'calls', line: lineNum });
      }
    }
  }

  resolveSymbol(symbolName) {
    const matches = [];
    for (const [, sym] of this.symbols) {
      if (sym.name === symbolName) matches.push(sym);
    }
    return matches;
  }

  getCallers(symbolName) {
    const callerFiles = new Set();
    const fileAliases = new Map(); // fileId -> aliasName for symbolName
    for (const edge of this.edges) {
      if (edge.type === 'imports' && edge.importedSymbol === symbolName) {
        fileAliases.set(edge.from, edge.localAlias);
      }
    }

    for (const edge of this.edges) {
      if (edge.type === 'calls') {
        if (edge.to === symbolName) {
          callerFiles.add(edge.from);
        } else if (fileAliases.get(edge.from) === edge.to) {
          callerFiles.add(edge.from);
        }
      }
    }
    return Array.from(callerFiles);
  }

  getBlastRadius(symbolName) {
    const visited = new Set();
    const queue = [symbolName];

    while (queue.length > 0) {
      const current = queue.shift();
      if (visited.has(current)) continue;
      visited.add(current);

      const fileAliases = new Map();
      for (const edge of this.edges) {
        if (edge.type === 'imports' && edge.importedSymbol === current) {
          fileAliases.set(edge.from, edge.localAlias);
        }
      }

      for (const edge of this.edges) {
        if (edge.type === 'calls') {
          if (edge.to === current || fileAliases.get(edge.from) === edge.to) {
            if (!visited.has(edge.from)) {
              visited.add(edge.from);
              for (const [, sym] of this.symbols) {
                if (sym.fileId === edge.from && !visited.has(sym.name)) {
                  queue.push(sym.name);
                }
              }
            }
          }
        }
        if (edge.type === 'imports' && (edge.importedSymbol === current || edge.localAlias === current)) {
          if (!visited.has(edge.from)) {
            visited.add(edge.from);
            for (const [, sym] of this.symbols) {
              if (sym.fileId === edge.from && !visited.has(sym.name)) {
                queue.push(sym.name);
              }
            }
          }
        }
      }
    }

    return Array.from(visited).filter((v) => this.files.has(v));
  }

  query(queryStr) {
    const tokens = tokenizeCode(queryStr);
    const matchedSymbols = [];

    for (const [, sym] of this.symbols) {
      let score = 0;
      const symNameLower = sym.name.toLowerCase();
      for (const t of tokens) {
        if (symNameLower === t) score += 10.0;
        else if (symNameLower.includes(t)) score += 3.0;
      }
      if (score > 0) {
        const callers = this.getCallers(sym.name);
        const blastRadius = this.getBlastRadius(sym.name);
        matchedSymbols.push({
          symbol: sym,
          score,
          callers,
          blastRadiusCount: blastRadius.length,
          blastRadius,
        });
      }
    }

    return matchedSymbols.sort((a, b) => b.score - a.score);
  }
}

export class BM25Retriever {
  constructor(k1 = 1.2, b = 0.75) {
    this.k1 = k1;
    this.b = b;
    this.documents = new Map();
    this.docFreqs = new Map();
    this.termFreqs = new Map();
    this.avgDocLength = 0;
  }

  addDocument(docId, text) {
    const tokens = tokenizeCode(text);
    const tf = new Map();

    for (const t of tokens) {
      tf.set(t, (tf.get(t) || 0) + 1);
    }

    this.documents.set(docId, { text, tokens, length: tokens.length });
    this.termFreqs.set(docId, tf);

    for (const t of tf.keys()) {
      this.docFreqs.set(t, (this.docFreqs.get(t) || 0) + 1);
    }

    let totalLength = 0;
    for (const [, doc] of this.documents) {
      totalLength += doc.length;
    }
    this.avgDocLength = this.documents.size > 0 ? totalLength / this.documents.size : 0;
  }

  computeIDF(term) {
    const N = this.documents.size;
    const df = this.docFreqs.get(term) || 0;
    return Math.log(1 + (N - df + 0.5) / (df + 0.5));
  }

  query(queryText, topK = 10) {
    const queryTokens = tokenizeCode(queryText);
    const scores = [];

    for (const [docId, doc] of this.documents) {
      let score = 0;
      const tfMap = this.termFreqs.get(docId) || new Map();
      const docLen = doc.length;

      for (const t of queryTokens) {
        if (!tfMap.has(t)) continue;
        const idf = this.computeIDF(t);
        const freq = tfMap.get(t);
        const numerator = freq * (this.k1 + 1);
        const denominator = freq + this.k1 * (1 - this.b + this.b * (docLen / (this.avgDocLength || 1)));
        score += idf * (numerator / denominator);
      }

      if (score > 0) {
        scores.push({ docId, score: Number(score.toFixed(4)) });
      }
    }

    return scores.sort((a, b) => b.score - a.score).slice(0, topK);
  }
}

export class RetrievalBenchmark {
  constructor(codebaseFixture = {}) {
    this.fixture = codebaseFixture;
    this.astIndexer = new ASTGraphIndexer();
    this.bm25Retriever = new BM25Retriever();

    for (const [filePath, content] of Object.entries(this.fixture)) {
      this.astIndexer.indexFile(filePath, content);
      this.bm25Retriever.addDocument(filePath, content);
    }
  }

  runComparison(querySpec) {
    const { query, expectedDefFile, expectedBlastRadius } = querySpec;

    // 1. Run AST Graph Indexer
    const t0 = process.hrtime.bigint();
    const astResults = this.astIndexer.query(query);
    const t1 = process.hrtime.bigint();
    const astDurationMs = Number(t1 - t0) / 1e6;

    // 2. Run BM25 Retriever
    const t2 = process.hrtime.bigint();
    const bm25Results = this.bm25Retriever.query(query);
    const t3 = process.hrtime.bigint();
    const bm25DurationMs = Number(t3 - t2) / 1e6;

    // Evaluate definition precision
    const astTopDoc = astResults[0]?.symbol.fileId || null;
    const bm25TopDoc = bm25Results[0]?.docId || null;

    const astDefAccuracy = astTopDoc === expectedDefFile;
    const bm25DefAccuracy = bm25TopDoc === expectedDefFile;

    // Evaluate blast-radius retrieval (transitive callers across multi-file boundaries)
    const astDiscoveredBlast = astResults[0]?.blastRadius || [];
    const bm25Docs = new Set(bm25Results.map((r) => r.docId));

    const expectedSet = new Set(expectedBlastRadius || []);
    let astCorrectBlast = 0;
    for (const f of astDiscoveredBlast) {
      if (expectedSet.has(f)) astCorrectBlast++;
    }

    let bm25CorrectBlast = 0;
    for (const f of bm25Docs) {
      if (expectedSet.has(f)) bm25CorrectBlast++;
    }

    const astBlastRecall = expectedSet.size > 0 ? astCorrectBlast / expectedSet.size : 1.0;
    const bm25BlastRecall = expectedSet.size > 0 ? bm25CorrectBlast / expectedSet.size : 0.0;

    return {
      query,
      expectedDefFile,
      expectedBlastRadius,
      ast: {
        topDoc: astTopDoc,
        defAccuracy: astDefAccuracy,
        blastDiscovered: astDiscoveredBlast,
        blastRecall: Number(astBlastRecall.toFixed(3)),
        durationMs: Number(astDurationMs.toFixed(3)),
        resultCount: astResults.length,
      },
      bm25: {
        topDoc: bm25TopDoc,
        defAccuracy: bm25DefAccuracy,
        topScores: bm25Results.slice(0, 3),
        blastRecall: Number(bm25BlastRecall.toFixed(3)),
        durationMs: Number(bm25DurationMs.toFixed(3)),
        resultCount: bm25Results.length,
      },
      mechanisticDifference: {
        transitiveEdgeBlindness: !bm25DefAccuracy || bm25BlastRecall < astBlastRecall,
        explanation:
          'BM25 computes token frequency per isolated document. When symbol calls traverse import boundaries ' +
          'without repeating the exact symbol name, BM25 assigns score 0 to dependent files. ' +
          'AST Graph Indexer follows directed graph edges (import -> call) to determine full transitive blast radius.',
      },
    };
  }
}
