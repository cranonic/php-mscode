// packages/external/php/src/workerEntry.ts
// Self-contained JSON-RPC 2.0 PHP Language Server for Mono Studio Web Worker mode
// (enables PHP diagnostics, completions, hover, definitions, symbols, and formatting
// even in browser preview or when terminal servers are unavailable).

export interface PhpWorkerBridge {
  post: (msg: unknown) => void;
  bind: (onMsg: (msg: unknown) => void) => void;
  close?: () => void;
}

export function phpLspWorkerBootstrap(hostBridge?: PhpWorkerBridge): void {
  'use strict';

  const bridge: PhpWorkerBridge = hostBridge || {
    post: (msg) => {
      if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
        self.postMessage(msg);
      }
    },
    bind: (onMsg) => {
      if (typeof self !== 'undefined') {
        self.onmessage = (ev: MessageEvent) => onMsg(ev && ev.data);
      }
    },
    close: () => {
      try {
        if (typeof self !== 'undefined' && typeof self.close === 'function') {
          self.close();
        }
      } catch (_) {}
    },
  };

  interface DocEntry {
    uri: string;
    text: string;
    version: number;
    analysis: Analysis | null;
  }

  interface SymbolDef {
    name: string;
    kind: 'class' | 'interface' | 'trait' | 'enum' | 'function' | 'method' | 'constant' | 'variable';
    uri: string;
    line: number;
    character: number;
    endLine: number;
    endCharacter: number;
    signature?: string;
    doc?: string;
    container?: string;
  }

  interface DiagnosticItem {
    range: { start: { line: number; character: number }; end: { line: number; character: number } };
    severity: number;
    source: string;
    message: string;
    code?: string;
  }

  interface Analysis {
    diagnostics: DiagnosticItem[];
    symbols: SymbolDef[];
    lineStarts: number[];
  }

  const docs = new Map<string, DocEntry>();
  const workspaceDocs = new Map<string, string>();
  const workspaceSymbols = new Map<string, SymbolDef[]>();

  let settings = {
    diagnosticsEnable: true,
    hover: true,
    completion: true,
    phpVersion: '8.3',
    tabSize: 4,
    insertSpaces: true,
  };

  const PHP_KEYWORDS = [
    'abstract', 'and', 'array', 'as', 'break', 'callable', 'case', 'catch', 'class', 'clone',
    'const', 'continue', 'declare', 'default', 'do', 'echo', 'else', 'elseif', 'empty', 'enddeclare',
    'endfor', 'endforeach', 'endif', 'endswitch', 'endwhile', 'enum', 'eval', 'exit', 'extends',
    'final', 'finally', 'fn', 'for', 'foreach', 'function', 'global', 'goto', 'if', 'implements',
    'include', 'include_once', 'instanceof', 'insteadof', 'interface', 'isset', 'list', 'match',
    'namespace', 'new', 'or', 'print', 'private', 'protected', 'public', 'readonly', 'require',
    'require_once', 'return', 'static', 'switch', 'throw', 'trait', 'try', 'unset', 'use', 'var',
    'while', 'xor', 'yield', 'true', 'false', 'null', 'self', 'parent', 'int', 'float', 'string',
    'bool', 'void', 'never', 'mixed', 'object', 'iterable',
  ];

  const PHP_SUPERGLOBALS: Array<[string, string]> = [
    ['$_GET', 'array — HTTP GET query parameters'],
    ['$_POST', 'array — HTTP POST body parameters'],
    ['$_REQUEST', 'array — Combined HTTP GET/POST/COOKIE parameters'],
    ['$_SERVER', 'array — Server and execution environment information'],
    ['$_SESSION', 'array — Session variables'],
    ['$_COOKIE', 'array — HTTP Cookies'],
    ['$_FILES', 'array — HTTP File Upload variables'],
    ['$_ENV', 'array — Environment variables'],
    ['$GLOBALS', 'array — References all variables available in global scope'],
  ];

  const PHP_STDLIB: Record<string, { sig: string; doc: string }> = {
    echo: { sig: 'echo(string ...$expressions): void', doc: 'Output one or more strings.' },
    print: { sig: 'print(string $expression): int', doc: 'Output a string (always returns 1).' },
    var_dump: { sig: 'var_dump(mixed $value, mixed ...$values): void', doc: 'Dump structured information about one or more variables.' },
    print_r: { sig: 'print_r(mixed $value, bool $return = false): string|bool', doc: 'Prints human-readable information about a variable.' },
    strlen: { sig: 'strlen(string $string): int', doc: 'Get byte length of a string.' },
    substr: { sig: 'substr(string $string, int $offset, ?int $length = null): string', doc: 'Return part of a string.' },
    str_contains: { sig: 'str_contains(string $haystack, string $needle): bool', doc: 'Checks if $needle is found in $haystack (PHP 8.0+).' },
    str_starts_with: { sig: 'str_starts_with(string $haystack, string $needle): bool', doc: 'Checks if $haystack starts with $needle (PHP 8.0+).' },
    str_ends_with: { sig: 'str_ends_with(string $haystack, string $needle): bool', doc: 'Checks if $haystack ends with $needle (PHP 8.0+).' },
    str_replace: { sig: 'str_replace(array|string $search, array|string $replace, string|array $subject, int &$count = null): string|array', doc: 'Replace all occurrences of the search string with the replacement string.' },
    trim: { sig: 'trim(string $string, string $characters = " \\n\\r\\t\\v\\x00"): string', doc: 'Strip whitespace from the beginning and end of a string.' },
    explode: { sig: 'explode(string $separator, string $string, int $limit = PHP_INT_MAX): array', doc: 'Split a string by a string separator.' },
    implode: { sig: 'implode(string $separator, array $array): string', doc: 'Join array elements with a string.' },
    sprintf: { sig: 'sprintf(string $format, mixed ...$values): string', doc: 'Return a formatted string.' },
    preg_match: { sig: 'preg_match(string $pattern, string $subject, array &$matches = null, int $flags = 0, int $offset = 0): int|false', doc: 'Perform a regular expression match.' },
    preg_replace: { sig: 'preg_replace(string|array $pattern, string|array $replacement, string|array $subject, int $limit = -1, int &$count = null): string|array|null', doc: 'Perform a regular expression search and replace.' },
    count: { sig: 'count(Countable|array $value, int $mode = COUNT_NORMAL): int', doc: 'Counts all elements in an array or Countable object.' },
    in_array: { sig: 'in_array(mixed $needle, array $haystack, bool $strict = false): bool', doc: 'Checks if a value exists in an array.' },
    array_map: { sig: 'array_map(?callable $callback, array $array, array ...$arrays): array', doc: 'Applies the callback to the elements of the given arrays.' },
    array_filter: { sig: 'array_filter(array $array, ?callable $callback = null, int $mode = 0): array', doc: 'Filters elements of an array using a callback function.' },
    array_reduce: { sig: 'array_reduce(array $array, callable $callback, mixed $initial = null): mixed', doc: 'Iteratively reduce the array to a single value using a callback function.' },
    array_merge: { sig: 'array_merge(array ...$arrays): array', doc: 'Merge one or more arrays.' },
    array_keys: { sig: 'array_keys(array $array, mixed $filter_value = null, bool $strict = false): array', doc: 'Return all the keys or a subset of the keys of an array.' },
    array_values: { sig: 'array_values(array $array): array', doc: 'Return all the values of an array.' },
    array_key_exists: { sig: 'array_key_exists(string|int $key, array $array): bool', doc: 'Checks if the given key or index exists in the array.' },
    json_encode: { sig: 'json_encode(mixed $value, int $flags = 0, int $depth = 512): string|false', doc: 'Returns the JSON representation of a value.' },
    json_decode: { sig: 'json_decode(string $json, ?bool $associative = null, int $depth = 512, int $flags = 0): mixed', doc: 'Decodes a JSON string.' },
    htmlspecialchars: { sig: 'htmlspecialchars(string $string, int $flags = ENT_QUOTES | ENT_SUBSTITUTE, ?string $encoding = null, bool $double_encode = true): string', doc: 'Convert special characters to HTML entities.' },
    header: { sig: 'header(string $header, bool $replace = true, int $response_code = 0): void', doc: 'Send a raw HTTP header.' },
    http_response_code: { sig: 'http_response_code(int $response_code = 0): int|bool', doc: 'Get or set the HTTP response status code.' },
    session_start: { sig: 'session_start(array $options = []): bool', doc: 'Start new or resume existing session.' },
    password_hash: { sig: 'password_hash(string $password, string|int|null $algo, array $options = []): string', doc: 'Creates a password hash.' },
    password_verify: { sig: 'password_verify(string $password, string $hash): bool', doc: 'Verifies that a password matches a hash.' },
    file_get_contents: { sig: 'file_get_contents(string $filename, bool $use_include_path = false, ?resource $context = null, int $offset = 0, ?int $length = null): string|false', doc: 'Reads entire file into a string.' },
    file_put_contents: { sig: 'file_put_contents(string $filename, mixed $data, int $flags = 0, ?resource $context = null): int|false', doc: 'Write data to a file.' },
    file_exists: { sig: 'file_exists(string $filename): bool', doc: 'Checks whether a file or directory exists.' },
    date: { sig: 'date(string $format, ?int $timestamp = null): string', doc: 'Format a Unix timestamp.' },
    time: { sig: 'time(): int', doc: 'Return current Unix timestamp.' },
    define: { sig: 'define(string $constant_name, mixed $value): bool', doc: 'Defines a named constant.' },
    defined: { sig: 'defined(string $constant_name): bool', doc: 'Checks whether a given named constant exists.' },
    isset: { sig: 'isset(mixed $var, mixed ...$vars): bool', doc: 'Determine if a variable is declared and is different than null.' },
    empty: { sig: 'empty(mixed $var): bool', doc: 'Determine whether a variable is empty.' },
    unset: { sig: 'unset(mixed $var, mixed ...$vars): void', doc: 'Unset a given variable.' },
    die: { sig: 'die(string|int $status = 0): never', doc: 'Equivalent to exit(). Outputs a message and terminates execution.' },
    PDO: { sig: 'class PDO', doc: 'Represents a connection between PHP and a database server.' },
    PDOException: { sig: 'class PDOException extends RuntimeException', doc: 'Represents an error raised by PDO.' },
    DateTime: { sig: 'class DateTime implements DateTimeInterface', doc: 'Representation of date and time.' },
    DateTimeImmutable: { sig: 'class DateTimeImmutable implements DateTimeInterface', doc: 'Immutable representation of date and time.' },
    Exception: { sig: 'class Exception implements Throwable', doc: 'Base class for all user exceptions.' },
    Throwable: { sig: 'interface Throwable', doc: 'Base interface for any object thrown via throw statement.' },
  };

  function post(msg: unknown): void {
    bridge.post(msg);
  }
  function sendNotification(method: string, params: unknown): void {
    post({ jsonrpc: '2.0', method, params });
  }
  function sendResult(id: unknown, result: unknown): void {
    post({ jsonrpc: '2.0', id, result });
  }
  function sendError(id: unknown, code: number, message: string): void {
    post({ jsonrpc: '2.0', id, error: { code, message } });
  }

  function computeLineStarts(text: string): number[] {
    const starts = [0];
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) starts.push(i + 1);
    }
    return starts;
  }

  function offsetToPos(lineStarts: number[], offset: number): { line: number; character: number } {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lineStarts[mid] <= offset) lo = mid + 1;
      else hi = mid - 1;
    }
    const line = Math.max(0, hi);
    return { line, character: Math.max(0, offset - lineStarts[line]) };
  }

  function posToOffset(lineStarts: number[], textLength: number, pos: { line?: number; character?: number }): number {
    const line = Math.max(0, Math.min(lineStarts.length - 1, pos?.line ?? 0));
    const start = lineStarts[line] ?? 0;
    return Math.min(textLength, start + Math.max(0, pos?.character ?? 0));
  }

  function analyzePhpText(uri: string, text: string): Analysis {
    const lineStarts = computeLineStarts(text);
    const diagnostics: DiagnosticItem[] = [];
    const symbols: SymbolDef[] = [];
    const seenVars = new Set<string>();

    // Track structural brackets inside PHP tags (ignoring comments & strings)
    const stack: Array<{ ch: string; offset: number }> = [];
    const n = text.length;
    let i = 0;
    let inPhp = text.indexOf('<?') === -1 ? false : false;
    let codeChars = '';
    const codeOffsets: number[] = [];

    // Strip non-PHP regions and strings/comments while recording diagnostics
    while (i < n) {
      if (!inPhp) {
        if (text[i] === '<' && text[i + 1] === '?' &&
          (text.slice(i, i + 5).toLowerCase() === '<?php' || text[i + 2] === '=' || /\s/.test(text[i + 2] || ''))) {
          inPhp = true;
          const adv = text.slice(i, i + 5).toLowerCase() === '<?php' ? 5 : text[i + 2] === '=' ? 3 : 2;
          i += adv;
          continue;
        }
        i++;
        continue;
      }

      if (text[i] === '?' && text[i + 1] === '>') {
        inPhp = false;
        i += 2;
        continue;
      }

      const ch = text[i];

      // Single-line comments // or #
      if ((ch === '/' && text[i + 1] === '/') || (ch === '#' && text[i + 1] !== '[')) {
        while (i < n && text[i] !== '\n') {
          if (text[i] === '?' && text[i + 1] === '>') break;
          i++;
        }
        continue;
      }

      // Block comment /* ... */
      if (ch === '/' && text[i + 1] === '*') {
        const start = i;
        i += 2;
        while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++;
        if (i >= n) {
          const s = offsetToPos(lineStarts, start);
          const e = offsetToPos(lineStarts, Math.min(n, start + 2));
          diagnostics.push({
            range: { start: s, end: e },
            severity: 1,
            source: 'php-worker',
            code: 'unterminated-comment',
            message: 'Unterminated block comment /* ... */',
          });
          break;
        }
        i += 2;
        continue;
      }

      // Single or double quoted string
      if (ch === '\'' || ch === '"') {
        const quote = ch;
        const start = i;
        i++;
        let closed = false;
        while (i < n) {
          if (text[i] === '\\') {
            i += 2;
            continue;
          }
          if (text[i] === quote) {
            closed = true;
            i++;
            break;
          }
          i++;
        }
        if (!closed) {
          const s = offsetToPos(lineStarts, start);
          const e = offsetToPos(lineStarts, Math.min(n, start + 1));
          diagnostics.push({
            range: { start: s, end: e },
            severity: 1,
            source: 'php-worker',
            code: 'unterminated-string',
            message: `Unterminated ${quote === '"' ? 'double-quoted' : 'single-quoted'} string literal.`,
          });
          break;
        }
        continue;
      }

      if (ch === '{' || ch === '(' || ch === '[') {
        stack.push({ ch, offset: i });
      } else if (ch === '}' || ch === ')' || ch === ']') {
        const expectedOpen = ch === '}' ? '{' : ch === ')' ? '(' : '[';
        const top = stack[stack.length - 1];
        if (!top || top.ch !== expectedOpen) {
          const s = offsetToPos(lineStarts, i);
          const e = offsetToPos(lineStarts, i + 1);
          diagnostics.push({
            range: { start: s, end: e },
            severity: 1,
            source: 'php-worker',
            code: 'unexpected-bracket',
            message: `Unexpected closing '${ch}' without matching '${expectedOpen}'.`,
          });
        } else {
          stack.pop();
        }
      }

      codeChars += ch;
      codeOffsets.push(i);
      i++;
    }

    for (const unclosed of stack) {
      const s = offsetToPos(lineStarts, unclosed.offset);
      const e = offsetToPos(lineStarts, unclosed.offset + 1);
      diagnostics.push({
        range: { start: s, end: e },
        severity: 1,
        source: 'php-worker',
        code: 'unclosed-bracket',
        message: `Unclosed '${unclosed.ch}'.`,
      });
    }

    // Extract symbol declarations from PHP code text
    const declRe = /(?:^|[\s{};])((?:abstract\s+|final\s+|readonly\s+)*(class|interface|trait|enum)\s+([A-Za-z_][A-Za-z0-9_]*))/gm;
    let m: RegExpExecArray | null;
    while ((m = declRe.exec(text))) {
      const name = m[3];
      const kind = m[2] as SymbolDef['kind'];
      const nameIdx = m.index + m[0].lastIndexOf(name);
      const start = offsetToPos(lineStarts, nameIdx);
      const end = offsetToPos(lineStarts, nameIdx + name.length);
      symbols.push({
        name,
        kind,
        uri,
        line: start.line,
        character: start.character,
        endLine: end.line,
        endCharacter: end.character,
        signature: m[1].trim(),
      });
    }

    const fnRe = /(?:^|[\s{};])(?:(?:public|protected|private|static|final|abstract)\s+)*function\s+&?\s*([A-Za-z_][A-Za-z0-9_]*)\s*(\([^)]*\))(?:\s*:\s*([^\s{;]+))?/gm;
    while ((m = fnRe.exec(text))) {
      const name = m[1];
      const paramsStr = m[2] || '()';
      const retStr = m[3] ? `: ${m[3]}` : '';
      const nameIdx = m.index + m[0].indexOf(name);
      const start = offsetToPos(lineStarts, nameIdx);
      const end = offsetToPos(lineStarts, nameIdx + name.length);
      symbols.push({
        name,
        kind: 'function',
        uri,
        line: start.line,
        character: start.character,
        endLine: end.line,
        endCharacter: end.character,
        signature: `function ${name}${paramsStr}${retStr}`,
      });
    }

    const constRe = /(?:^|[\s;])const\s+([A-Z_][A-Z0-9_]*)\s*=/gm;
    while ((m = constRe.exec(text))) {
      const name = m[1];
      const nameIdx = m.index + m[0].indexOf(name);
      const start = offsetToPos(lineStarts, nameIdx);
      const end = offsetToPos(lineStarts, nameIdx + name.length);
      symbols.push({
        name,
        kind: 'constant',
        uri,
        line: start.line,
        character: start.character,
        endLine: end.line,
        endCharacter: end.character,
        signature: `const ${name}`,
      });
    }

    const defineRe = /\bdefine\s*\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g;
    while ((m = defineRe.exec(text))) {
      const name = m[1];
      const nameIdx = m.index + m[0].indexOf(name);
      const start = offsetToPos(lineStarts, nameIdx);
      const end = offsetToPos(lineStarts, nameIdx + name.length);
      symbols.push({
        name,
        kind: 'constant',
        uri,
        line: start.line,
        character: start.character,
        endLine: end.line,
        endCharacter: end.character,
        signature: `define('${name}', ...)`,
      });
    }

    const varRe = /(\$[A-Za-z_][A-Za-z0-9_]*)\b/g;
    while ((m = varRe.exec(text))) {
      const vName = m[1];
      if (vName === '$this' || seenVars.has(vName)) continue;
      seenVars.add(vName);
      const start = offsetToPos(lineStarts, m.index);
      const end = offsetToPos(lineStarts, m.index + vName.length);
      symbols.push({
        name: vName,
        kind: 'variable',
        uri,
        line: start.line,
        character: start.character,
        endLine: end.line,
        endCharacter: end.character,
        signature: `variable ${vName}`,
      });
    }

    return { diagnostics, symbols, lineStarts };
  }

  function getAnalysis(uri: string): Analysis | null {
    const doc = docs.get(uri);
    if (!doc) return null;
    if (!doc.analysis) {
      doc.analysis = analyzePhpText(uri, doc.text);
      workspaceSymbols.set(uri, doc.analysis.symbols);
    }
    return doc.analysis;
  }

  function publishDiagnostics(uri: string): void {
    const an = getAnalysis(uri);
    if (!an) return;
    sendNotification('textDocument/publishDiagnostics', {
      uri,
      diagnostics: settings.diagnosticsEnable ? an.diagnostics : [],
    });
  }

  function applyConfig(cfg: any): void {
    if (!cfg || typeof cfg !== 'object') return;
    const init = cfg.initializationOptions && typeof cfg.initializationOptions === 'object' ? cfg.initializationOptions : {};
    const diag = cfg.diagnostics ?? init.diagnostics;
    const env = cfg.environment ?? init.environment;
    const lintFlag = cfg.linting ?? init.linting;
    const diagEnable = cfg['php.diagnostics.enable'] ?? diag?.enable;
    settings = {
      diagnosticsEnable: lintFlag !== false && diagEnable !== false,
      hover: cfg.hover !== false,
      completion: cfg.completion !== false,
      phpVersion: String(env?.phpVersion || cfg['php.version'] || settings.phpVersion),
      tabSize: Number(cfg.tabSize ?? cfg['editor.tabSize'] ?? settings.tabSize) || 4,
      insertSpaces: cfg.insertSpaces !== false,
    };
  }

  function wordAt(text: string, offset: number): { word: string; start: number; end: number } {
    let s = offset;
    let e = offset;
    while (s > 0 && /[A-Za-z0-9_$]/.test(text[s - 1])) s--;
    while (e < text.length && /[A-Za-z0-9_$]/.test(text[e])) e++;
    return { word: text.slice(s, e), start: s, end: e };
  }

  function allSymbolsForLookup(primaryUri?: string): SymbolDef[] {
    const out: SymbolDef[] = [];
    if (primaryUri) {
      const primary = getAnalysis(primaryUri)?.symbols;
      if (primary) out.push(...primary);
    }
    for (const [u, syms] of workspaceSymbols.entries()) {
      if (u !== primaryUri) out.push(...syms);
    }
    return out;
  }

  function toLspSymbolKind(kind: SymbolDef['kind']): number {
    switch (kind) {
      case 'class': return 5;
      case 'interface': return 11;
      case 'trait': return 23;
      case 'enum': return 10;
      case 'function': return 12;
      case 'method': return 6;
      case 'constant': return 14;
      case 'variable': return 13;
      default: return 13;
    }
  }

  function toCompletionKind(kind: SymbolDef['kind']): number {
    switch (kind) {
      case 'class': return 7;
      case 'interface': return 8;
      case 'trait': return 22;
      case 'enum': return 13;
      case 'function': return 3;
      case 'method': return 2;
      case 'constant': return 21;
      case 'variable': return 6;
      default: return 6;
    }
  }

  function formatPhpCode(text: string, tabSize: number, insertSpaces: boolean): string {
    const indentUnit = insertSpaces ? ' '.repeat(Math.max(2, tabSize)) : '\t';
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    let depth = 0;
    const formatted = lines.map((raw) => {
      const trimmed = raw.trim();
      if (!trimmed) return '';
      if (/^[}\])]/.test(trimmed)) {
        depth = Math.max(0, depth - 1);
      }
      const line = `${indentUnit.repeat(depth)}${trimmed}`;
      const stripped = trimmed.replace(/(['"])(?:\\.|(?!\1).)*\1/g, '').replace(/\/\/.*$/, '');
      const opens = (stripped.match(/[{([]/g) || []).length;
      const closes = (stripped.match(/[})\]]/g) || []).length;
      const startsClose = /^[}\])]/.test(trimmed) ? 1 : 0;
      depth = Math.max(0, depth + opens - Math.max(0, closes - startsClose));
      return line;
    });
    return formatted.join('\n');
  }

  bridge.bind((rawMsg: unknown) => {
    const msg = rawMsg as { id?: unknown; method?: string; params?: any } | null;
    if (!msg || typeof msg !== 'object') return;
    const { id, method, params } = msg;

    try {
      if (method === 'initialize') {
        applyConfig(params?.initializationOptions);
        sendResult(id, {
          capabilities: {
            textDocumentSync: 1,
            completionProvider: { triggerCharacters: ['$', '>', ':', '\\'] },
            hoverProvider: true,
            signatureHelpProvider: { triggerCharacters: ['(', ','] },
            definitionProvider: true,
            referencesProvider: true,
            documentSymbolProvider: true,
            documentFormattingProvider: true,
          },
        });
        return;
      }

      if (method === 'initialized') return;
      if (method === 'shutdown') {
        if (id != null) sendResult(id, null);
        return;
      }
      if (method === 'exit') {
        bridge.close?.();
        return;
      }

      if (method === 'mscode/syncFiles' || method === 'mscode/syncWorkspaceFiles') {
        for (const f of params?.files || []) {
          if (f?.uri && typeof f.text === 'string') {
            workspaceDocs.set(f.uri, f.text);
            if (!docs.has(f.uri)) {
              workspaceSymbols.set(f.uri, analyzePhpText(f.uri, f.text).symbols);
            }
          }
        }
        for (const u of params?.removeUris || []) {
          workspaceDocs.delete(u);
          if (!docs.has(u)) workspaceSymbols.delete(u);
        }
        return;
      }

      if (method === 'workspace/didChangeConfiguration') {
        applyConfig(params?.settings);
        for (const [u, d] of docs.entries()) {
          d.analysis = null;
          publishDiagnostics(u);
        }
        return;
      }

      if (method === 'textDocument/didOpen') {
        const td = params?.textDocument;
        if (td?.uri) {
          docs.set(td.uri, { uri: td.uri, text: td.text || '', version: td.version || 1, analysis: null });
          workspaceDocs.set(td.uri, td.text || '');
          publishDiagnostics(td.uri);
        }
        return;
      }

      if (method === 'textDocument/didChange') {
        const uri = params?.textDocument?.uri;
        const changes = params?.contentChanges;
        if (uri && Array.isArray(changes) && changes.length) {
          const prev = docs.get(uri) || { uri, text: '', version: 1, analysis: null };
          prev.text = changes[changes.length - 1].text ?? '';
          prev.version = params.textDocument?.version ?? prev.version + 1;
          prev.analysis = null;
          docs.set(uri, prev);
          workspaceDocs.set(uri, prev.text);
          publishDiagnostics(uri);
        }
        return;
      }

      if (method === 'textDocument/didSave') {
        const uri = params?.textDocument?.uri;
        if (uri) {
          if (typeof params.text === 'string') {
            const prev = docs.get(uri) || { uri, text: params.text, version: 1, analysis: null };
            prev.text = params.text;
            prev.analysis = null;
            docs.set(uri, prev);
            workspaceDocs.set(uri, prev.text);
          }
          publishDiagnostics(uri);
        }
        return;
      }

      if (method === 'textDocument/didClose') {
        if (params?.textDocument?.uri) {
          docs.delete(params.textDocument.uri);
        }
        return;
      }

      if (id == null) return;
      const docUri: string | undefined = params?.textDocument?.uri;
      const doc = docUri ? docs.get(docUri) : undefined;
      const an = docUri ? getAnalysis(docUri) : null;

      if (method === 'textDocument/completion') {
        if (!settings.completion) {
          sendResult(id, { isIncomplete: false, items: [] });
          return;
        }
        const offset = an && doc ? posToOffset(an.lineStarts, doc.text.length, params.position) : 0;
        const prefix = doc ? wordAt(doc.text, offset).word : '';
        const wantVar = prefix.startsWith('$');
        const items: any[] = [];
        const seen = new Set<string>();

        for (const sym of allSymbolsForLookup(docUri)) {
          if (wantVar && !sym.name.startsWith('$')) continue;
          if (seen.has(sym.name)) continue;
          seen.add(sym.name);
          items.push({
            label: sym.name,
            kind: toCompletionKind(sym.kind),
            detail: sym.signature || sym.kind,
            documentation: sym.doc,
          });
        }

        for (const [sgName, sgDoc] of PHP_SUPERGLOBALS) {
          if (!seen.has(sgName)) {
            seen.add(sgName);
            items.push({ label: sgName, kind: 6, detail: 'superglobal', documentation: sgDoc });
          }
        }

        if (!wantVar) {
          for (const [fnName, info] of Object.entries(PHP_STDLIB)) {
            if (seen.has(fnName)) continue;
            seen.add(fnName);
            items.push({
              label: fnName,
              kind: /^[A-Z]/.test(fnName) ? 7 : 3,
              detail: info.sig,
              documentation: info.doc,
            });
          }
          for (const kw of PHP_KEYWORDS) {
            if (seen.has(kw)) continue;
            seen.add(kw);
            items.push({ label: kw, kind: 14, detail: 'PHP keyword' });
          }
        }

        sendResult(id, { isIncomplete: false, items });
        return;
      }

      if (method === 'textDocument/hover') {
        if (!settings.hover || !doc || !an) {
          sendResult(id, null);
          return;
        }
        const offset = posToOffset(an.lineStarts, doc.text.length, params.position);
        const { word } = wordAt(doc.text, offset);
        if (!word) {
          sendResult(id, null);
          return;
        }
        const std = PHP_STDLIB[word];
        if (std) {
          sendResult(id, {
            contents: { kind: 'markdown', value: `\`\`\`php\n${std.sig}\n\`\`\`\n\n${std.doc}` },
          });
          return;
        }
        const sg = PHP_SUPERGLOBALS.find(([n]) => n === word);
        if (sg) {
          sendResult(id, {
            contents: { kind: 'markdown', value: `\`\`\`php\n${sg[0]}\n\`\`\`\n\n${sg[1]}` },
          });
          return;
        }
        const match = allSymbolsForLookup(docUri).find((s) => s.name === word);
        if (match) {
          sendResult(id, {
            contents: { kind: 'markdown', value: `\`\`\`php\n${match.signature || match.name}\n\`\`\`` },
          });
          return;
        }
        sendResult(id, null);
        return;
      }

      if (method === 'textDocument/signatureHelp') {
        if (!doc || !an) {
          sendResult(id, null);
          return;
        }
        const offset = posToOffset(an.lineStarts, doc.text.length, params.position);
        const before = doc.text.slice(Math.max(0, offset - 120), offset);
        const openIdx = before.lastIndexOf('(');
        if (openIdx < 0) {
          sendResult(id, null);
          return;
        }
        const fnMatch = /([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(before.slice(0, openIdx));
        const fnName = fnMatch?.[1];
        if (!fnName) {
          sendResult(id, null);
          return;
        }
        const argList = before.slice(openIdx + 1);
        const activeParam = argList.split(',').length - 1;
        const std = PHP_STDLIB[fnName];
        const sym = !std ? allSymbolsForLookup(docUri).find((s) => s.name === fnName && s.kind === 'function') : undefined;
        const label = std?.sig || sym?.signature;
        if (!label) {
          sendResult(id, null);
          return;
        }
        sendResult(id, {
          signatures: [{ label, documentation: std?.doc }],
          activeSignature: 0,
          activeParameter: Math.max(0, activeParam),
        });
        return;
      }

      if (method === 'textDocument/definition') {
        if (!doc || !an) {
          sendResult(id, []);
          return;
        }
        const offset = posToOffset(an.lineStarts, doc.text.length, params.position);
        const { word } = wordAt(doc.text, offset);
        if (!word) {
          sendResult(id, []);
          return;
        }
        const matches = allSymbolsForLookup(docUri)
          .filter((s) => s.name === word && s.kind !== 'variable')
          .map((s) => ({
            uri: s.uri,
            range: {
              start: { line: s.line, character: s.character },
              end: { line: s.endLine, character: s.endCharacter },
            },
          }));
        if (matches.length) {
          sendResult(id, matches);
          return;
        }
        const varMatch = (an.symbols || []).find((s) => s.name === word);
        sendResult(
          id,
          varMatch
            ? [{
                uri: varMatch.uri,
                range: {
                  start: { line: varMatch.line, character: varMatch.character },
                  end: { line: varMatch.endLine, character: varMatch.endCharacter },
                },
              }]
            : [],
        );
        return;
      }

      if (method === 'textDocument/references') {
        if (!doc || !an) {
          sendResult(id, []);
          return;
        }
        const offset = posToOffset(an.lineStarts, doc.text.length, params.position);
        const { word } = wordAt(doc.text, offset);
        if (!word) {
          sendResult(id, []);
          return;
        }
        const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const refRe = new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_])`, 'g');
        const refs: any[] = [];
        const candidates: Array<[string, string, number[]]> = [[doc.uri, doc.text, an.lineStarts]];
        for (const [u, txt] of workspaceDocs.entries()) {
          if (u !== doc.uri) candidates.push([u, txt, computeLineStarts(txt)]);
        }
        for (const [u, txt, ls] of candidates) {
          let rm: RegExpExecArray | null;
          refRe.lastIndex = 0;
          while ((rm = refRe.exec(txt))) {
            refs.push({
              uri: u,
              range: {
                start: offsetToPos(ls, rm.index),
                end: offsetToPos(ls, rm.index + word.length),
              },
            });
          }
        }
        sendResult(id, refs);
        return;
      }

      if (method === 'textDocument/documentSymbol') {
        const syms = (an?.symbols || [])
          .filter((s) => s.kind !== 'variable')
          .map((s) => ({
            name: s.name,
            detail: s.signature,
            kind: toLspSymbolKind(s.kind),
            range: {
              start: { line: s.line, character: s.character },
              end: { line: s.endLine, character: s.endCharacter },
            },
            selectionRange: {
              start: { line: s.line, character: s.character },
              end: { line: s.endLine, character: s.endCharacter },
            },
          }));
        sendResult(id, syms);
        return;
      }

      if (method === 'textDocument/formatting') {
        if (!doc || !an) {
          sendResult(id, []);
          return;
        }
        const tabSize = Number(params?.options?.tabSize ?? settings.tabSize) || 4;
        const insertSpaces = params?.options?.insertSpaces !== undefined ? Boolean(params.options.insertSpaces) : settings.insertSpaces;
        const formatted = formatPhpCode(doc.text, tabSize, insertSpaces);
        if (formatted === doc.text) {
          sendResult(id, []);
          return;
        }
        const lastLine = Math.max(0, an.lineStarts.length - 1);
        const lastChar = Math.max(0, doc.text.length - an.lineStarts[lastLine]);
        sendResult(id, [
          {
            range: { start: { line: 0, character: 0 }, end: { line: lastLine, character: lastChar } },
            newText: formatted,
          },
        ]);
        return;
      }

      sendResult(id, null);
    } catch (err) {
      sendError(id, -32603, String(err));
    }
  });
}

export const PHP_WORKER_CODE = `(${phpLspWorkerBootstrap.toString()})();`;
