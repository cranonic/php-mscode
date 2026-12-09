// packages/external/php/src/serverConfig.ts
// Pure, unit-testable configuration & command builders for mscode-php.

import type { LspServerConfig } from '@mscode/api';

export type PhpServerProvider = 'intelephense' | 'phpactor' | 'custom';

export interface PhpSettingsSnapshot {
  server: PhpServerProvider;
  executablePath: string;
  version: string;
  licenceKey: string;
  stubs: string[];
  maxSize: number;
  exclude: string[];
  diagnosticsEnable: boolean;
  diagnosticsRun: 'onType' | 'onSave';
  insertUseDeclaration: boolean;
  fullyQualifyGlobal: boolean;
  suggestBasic: boolean;
  inlayParameterNames: boolean;
  inlayReturnTypes: boolean;
  traceServer: 'off' | 'messages' | 'verbose';
  autoRestart: boolean;
  composerPath: string;
  formatProvider: 'none' | 'prettier' | 'php-cs-fixer';
  builtInServerPort: number;
  customCommand: string;
  customArgs: string[];
}

export const DEFAULT_PHP_STUBS = [
  'apache', 'bcmath', 'Core', 'ctype', 'curl', 'date', 'dom', 'fileinfo',
  'filter', 'gd', 'hash', 'iconv', 'intl', 'json', 'libxml', 'mbstring',
  'mysqli', 'openssl', 'pcre', 'PDO', 'pdo_mysql', 'pdo_sqlite', 'Phar',
  'Reflection', 'session', 'SimpleXML', 'SPL', 'sqlite3', 'standard',
  'tokenizer', 'xml', 'xmlreader', 'xmlwriter', 'zip', 'zlib',
];

export function normalizePhpSettings(raw: Record<string, unknown>): PhpSettingsSnapshot {
  const srv = String(raw['php.server'] ?? 'intelephense');
  const server: PhpServerProvider =
    srv === 'phpactor' || srv === 'custom' ? srv : 'intelephense';
  const port = Number(raw['php.builtInServer.port'] ?? 8000);
  return {
    server,
    executablePath: String(raw['php.executablePath'] || 'php'),
    version: String(raw['php.version'] || '8.3'),
    licenceKey: String(raw['php.intelephense.licenceKey'] || ''),
    stubs: Array.isArray(raw['php.intelephense.stubs'])
      ? (raw['php.intelephense.stubs'] as string[])
      : DEFAULT_PHP_STUBS,
    maxSize: Number(raw['php.intelephense.files.maxSize'] || 5000000),
    exclude: Array.isArray(raw['php.intelephense.exclude'])
      ? (raw['php.intelephense.exclude'] as string[])
      : ['**/.git/**', '**/node_modules/**', '**/vendor/**/{Tests,tests}/**'],
    diagnosticsEnable: raw['php.diagnostics.enable'] !== false,
    diagnosticsRun: raw['php.diagnostics.run'] === 'onSave' ? 'onSave' : 'onType',
    insertUseDeclaration: raw['php.completion.insertUseDeclaration'] !== false,
    fullyQualifyGlobal: raw['php.completion.fullyQualifyGlobalConstantsAndFunctions'] === true,
    suggestBasic: raw['php.suggest.basic'] !== false,
    inlayParameterNames: raw['php.inlayHints.parameterNames'] !== false,
    inlayReturnTypes: raw['php.inlayHints.returnTypes'] === true,
    traceServer:
      raw['php.trace.server'] === 'messages' || raw['php.trace.server'] === 'verbose'
        ? (raw['php.trace.server'] as 'messages' | 'verbose')
        : 'off',
    autoRestart: raw['php.server.autoRestart'] !== false,
    composerPath: String(raw['php.composer.path'] || 'composer'),
    formatProvider:
      raw['php.format.provider'] === 'prettier' || raw['php.format.provider'] === 'php-cs-fixer'
        ? (raw['php.format.provider'] as 'prettier' | 'php-cs-fixer')
        : 'none',
    builtInServerPort: Number.isFinite(port) && port >= 1024 && port <= 65535 ? Math.round(port) : 8000,
    customCommand: String(raw['php.customServer.command'] || '').trim(),
    customArgs: Array.isArray(raw['php.customServer.args'])
      ? (raw['php.customServer.args'] as string[])
      : ['--stdio'],
  };
}

export function buildPhpInitializationOptions(snap: PhpSettingsSnapshot): Record<string, unknown> {
  if (snap.server === 'phpactor') {
    return {
      'language_server_phpstan.enabled': false,
      'language_server_psalm.enabled': false,
      'language_server_completion.trim_leading_dollar': true,
      'completion_worse.completor.imported_names.enabled': snap.insertUseDeclaration,
      'indexer.exclude_patterns': snap.exclude,
      'php.version': snap.version,
    };
  }

  return {
    licenceKey: snap.licenceKey || undefined,
    environment: {
      phpVersion: snap.version,
    },
    files: {
      maxSize: snap.maxSize,
      exclude: snap.exclude,
    },
    stubs: snap.stubs,
    diagnostics: {
      enable: snap.diagnosticsEnable,
      run: snap.diagnosticsRun,
    },
    completion: {
      insertUseDeclaration: snap.insertUseDeclaration,
      fullyQualifyGlobalConstantsAndFunctions: snap.fullyQualifyGlobal,
      triggerParameterHints: true,
    },
    inlayHints: {
      parameterNames: snap.inlayParameterNames,
      returnTypes: snap.inlayReturnTypes,
    },
    format: {
      enable: snap.formatProvider === 'none',
    },
    trace: {
      server: snap.traceServer,
    },
  };
}

function resolvePhpBinaryExpr(phpBin: string): string {
  const trimmed = String(phpBin || 'php').trim() || 'php';
  if (trimmed === 'php') {
    return '"$(command -v php || command -v php83 || echo php)"';
  }
  return shellQuote(trimmed);
}

function resolvePhpLspOptions(settings: Record<string, unknown>): Record<string, unknown> {
  const init = buildPhpInitializationOptions(normalizePhpSettings(settings));
  return {
    initializationOptions: init,
    intelephense: init,
    ...init,
  };
}

export function buildPhpLspServerConfig(snap: PhpSettingsSnapshot): LspServerConfig {
  if (snap.server === 'phpactor') {
    const phpExpr = resolvePhpBinaryExpr(snap.executablePath);
    return {
      packages: ['php', 'composer', 'curl'],
      prootPackages: [
        'php83',
        'php83-phar',
        'php83-mbstring',
        'php83-xml',
        'php83-curl',
        'php83-openssl',
        'php83-tokenizer',
        'php83-ctype',
        'php83-dom',
        'php83-iconv',
        'curl',
        'ca-certificates',
        'composer',
      ],
      postInstall: [
        'mkdir -p "$HOME/.local/bin" && (curl -fsSL -o "$HOME/.local/bin/phpactor.phar" https://github.com/phpactor/phpactor/releases/latest/download/phpactor.phar || wget -O "$HOME/.local/bin/phpactor.phar" https://github.com/phpactor/phpactor/releases/latest/download/phpactor.phar) && chmod +x "$HOME/.local/bin/phpactor.phar"',
      ],
      checkCmd: 'command -v phpactor >/dev/null 2>&1 || test -x "$HOME/.local/bin/phpactor.phar"',
      serverCmd: `${phpExpr} "$HOME/.local/bin/phpactor.phar" language-server`,
      defaultMode: 'terminal',
      installPrompt: {
        title: 'Install PHP Language Server',
        message: 'Phpactor is not installed yet. Install it now for PHP completions and diagnostics?',
        confirmLabel: 'Install',
        cancelLabel: 'Not Now',
        progressTitle: 'Installing PHP Server (Phpactor)',
      },
      resolveOptions: resolvePhpLspOptions,
    };
  }

  if (snap.server === 'custom' && snap.customCommand) {
    const args = snap.customArgs.map((a) => shellQuote(a)).join(' ');
    return {
      packages: ['php'],
      prootPackages: ['php83', 'php83-cli'],
      checkCmd: `command -v ${shellQuote(snap.customCommand)}`,
      serverCmd: `${shellQuote(snap.customCommand)}${args ? ' ' + args : ''}`,
      defaultMode: 'terminal',
      resolveOptions: resolvePhpLspOptions,
    };
  }

  // Default: Intelephense (installed on demand via npm, NEVER bundled in extension)
  return {
    packages: ['php', 'nodejs-lts'],
    prootPackages: ['php83', 'php83-xml', 'php83-mbstring', 'php83-curl', 'nodejs', 'npm', 'ca-certificates'],
    postInstall: ['npm install -g intelephense'],
    checkCmd: 'command -v intelephense >/dev/null 2>&1',
    serverCmd: 'intelephense --stdio',
    defaultMode: 'terminal',
    installPrompt: {
      title: 'Install Recommended PHP Server',
      message: 'Install Intelephense (recommended) for PHP completions, error checking & navigation?',
      confirmLabel: 'Install',
      cancelLabel: 'Not Now',
      progressTitle: 'Installing PHP Server (Intelephense)',
    },
    resolveOptions: resolvePhpLspOptions,
  };
}

export function shellQuote(val: string): string {
  return `'${String(val).replace(/'/g, `'\\''`)}'`;
}

export function buildPhpRunCommand(phpBin: string, filePath: string): string {
  return `${resolvePhpBinaryExpr(phpBin)} ${shellQuote(filePath)}`;
}

export function buildPhpBuiltInServerCommand(phpBin: string, docRoot: string, port: number): string {
  return `${resolvePhpBinaryExpr(phpBin)} -S 127.0.0.1:${port} -t ${shellQuote(docRoot)}`;
}
