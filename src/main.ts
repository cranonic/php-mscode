// packages/external/php/src/main.ts
// Entry point for mscode-php — full PHP Language Server plugin via Mono Studio's LSP API.

import mscode, { type Disposable, type ExtensionContext } from '@mscode/api';
import {
  buildPhpBuiltInServerCommand,
  buildPhpLspServerConfig,
  buildPhpRunCommand,
  normalizePhpSettings,
  shellQuote,
  type PhpServerProvider,
  type PhpSettingsSnapshot,
} from './serverConfig';

let lspDisposable: Disposable | null = null;
let lastRegisteredSignature = '';
let builtInServerTask: { terminate: () => void } | null = null;
let builtInServerPort: number | null = null;

function readPhpSettings(): PhpSettingsSnapshot {
  const cfg = mscode.workspace.getConfiguration('php');
  const keys = [
    'php.server',
    'php.executablePath',
    'php.version',
    'php.intelephense.licenceKey',
    'php.intelephense.stubs',
    'php.intelephense.files.maxSize',
    'php.intelephense.exclude',
    'php.diagnostics.enable',
    'php.diagnostics.run',
    'php.completion.insertUseDeclaration',
    'php.completion.fullyQualifyGlobalConstantsAndFunctions',
    'php.suggest.basic',
    'php.inlayHints.parameterNames',
    'php.inlayHints.returnTypes',
    'php.trace.server',
    'php.server.autoRestart',
    'php.composer.path',
    'php.format.provider',
    'php.builtInServer.port',
    'php.customServer.command',
    'php.customServer.args',
  ];
  const raw: Record<string, unknown> = {};
  for (const k of keys) {
    raw[k] = cfg.get(k.replace(/^php\./, ''));
  }
  return normalizePhpSettings(raw);
}

export async function activate(context: ExtensionContext): Promise<void> {
  const output = mscode.window.createOutputChannel('PHP Language Server');
  const statusBar = mscode.window.statusBar.registerItem({
    id: 'php-lsp-status',
    alignment: 'right',
    priority: 90,
    icon: 'code',
    label: 'PHP',
    when: "activeTabType == 'code' && editorLangId == 'php'",
    tooltip: mscode.l10n.t('PHP Language Server Controls'),
    onClick: () => {
      void mscode.commands.executeCommand('php.switchServer');
    },
  });

  const updateStatus = (label: string, options?: { icon?: string; spin?: boolean; color?: string }) => {
    const snap = readPhpSettings();
    statusBar.update({
      label: `PHP (${snap.server}) · ${label}`,
      icon: options?.icon ?? 'code',
      spin: options?.spin ?? false,
      color: options?.color,
    });
  };

  const registerPhpLsp = (force = false): boolean => {
    const snap = readPhpSettings();
    const config = buildPhpLspServerConfig(snap);
    const signature = JSON.stringify({
      server: snap.server,
      executablePath: snap.executablePath,
      customCommand: snap.customCommand,
      customArgs: snap.customArgs,
      serverCmd: config.serverCmd,
    });

    if (!force && lspDisposable && signature === lastRegisteredSignature) {
      return false;
    }

    if (lspDisposable) {
      lspDisposable.dispose();
      lspDisposable = null;
    }

    output.appendLine(`[PHP LSP] Registering ${snap.server}: ${config.serverCmd}`);
    lspDisposable = mscode.lsp.registerServer(['php'], config);
    lastRegisteredSignature = signature;
    updateStatus(mscode.l10n.t('Ready'));
    return true;
  };

  registerPhpLsp();

  const onLspStatusChanged = (ev: Event) => {
    const detail = (ev as CustomEvent)?.detail;
    if (!detail || detail.languageId !== 'php') return;
    if (detail.state === 'starting') {
      updateStatus(mscode.l10n.t('Starting…'), { icon: 'sync', spin: true });
    } else if (detail.state === 'stopped') {
      updateStatus(mscode.l10n.t('Off'), { icon: 'debug-stop', spin: false });
    } else if (detail.state === 'error') {
      updateStatus(mscode.l10n.t('Error'), { icon: 'error', spin: false, color: 'var(--ms-error, #f14c4c)' });
    } else {
      updateStatus(mscode.l10n.t('Ready'), { icon: 'code', spin: false });
    }
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('ms-lsp-status-changed', onLspStatusChanged);
    context.subscriptions.push({
      dispose: () => window.removeEventListener('ms-lsp-status-changed', onLspStatusChanged),
    });
  }

  // Register built-in PHP server URL resolver for Mono Browser when running
  const browserProvider = mscode.window.browser?.registerFileServerProvider?.({
    id: 'php-builtin-server',
    priority: 40,
    resolveUrl: (filePath, workspacePath) => {
      if (!builtInServerPort || !workspacePath) return null;
      if (!filePath.toLowerCase().endsWith('.php') && !filePath.toLowerCase().endsWith('.html')) {
        return null;
      }
      if (!filePath.startsWith(workspacePath)) return null;
      const rel = filePath.slice(workspacePath.length).replace(/^\/+/, '');
      return `http://127.0.0.1:${builtInServerPort}/${rel}`;
    },
  });
  if (browserProvider) context.subscriptions.push(browserProvider);

  // ── Commands ─────────────────────────────────────────────────────
  context.subscriptions.push(
    mscode.commands.registerCommand('php.showOutput', () => {
      output.show();
    }),

    mscode.commands.registerCommand('php.startServer', async () => {
      updateStatus(mscode.l10n.t('Starting…'), { icon: 'sync', spin: true });
      registerPhpLsp();
      await mscode.lsp.startServer('php');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ms-lsp-start', { detail: { langs: ['php'] } }));
      }
      updateStatus(mscode.l10n.t('Ready'));
      mscode.window.toast.success(mscode.l10n.t('PHP Language Server started.'));
    }),

    mscode.commands.registerCommand('php.stopServer', () => {
      try {
        mscode.lsp.stopServer('php');
      } catch (err) {
        output.appendLine(`[PHP LSP] Stop warning: ${String(err)}`);
      }
      if (typeof window !== 'undefined') {
        try {
          window.dispatchEvent(new CustomEvent('ms-lsp-stop', { detail: { langs: ['php'] } }));
        } catch { /* ignore */ }
      }
      updateStatus(mscode.l10n.t('Off'), { icon: 'debug-stop', spin: false });
      mscode.window.toast.info(mscode.l10n.t('PHP Language Server stopped.'));
    }),

    mscode.commands.registerCommand('php.restartServer', async () => {
      updateStatus(mscode.l10n.t('Starting…'), { icon: 'sync', spin: true });
      mscode.lsp.stopServer('php');
      registerPhpLsp(true);
      await mscode.lsp.startServer('php');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ms-lsp-restart', { detail: { langs: ['php'] } }));
      }
      updateStatus(mscode.l10n.t('Ready'));
      mscode.window.toast.success(mscode.l10n.t('PHP Language Server restarted.'));
    }),

    mscode.commands.registerCommand('php.installServer', async () => {
      const snap = readPhpSettings();
      const licenseNotice =
        snap.server === 'intelephense'
          ? mscode.l10n.t(
              'Intelephense is proprietary software installed directly from npm on demand (not bundled). Continue installing intelephense?',
            )
          : mscode.l10n.t(
              'Phpactor is MIT-licensed open-source software running on PHP. Continue installing phpactor?',
            );
      const installLabel = mscode.l10n.t('Install');
      const choice = await mscode.window.showModalDialog({
        title: mscode.l10n.t('Install PHP Language Server'),
        message: licenseNotice,
        iconName: 'cloud-download',
        buttons: [installLabel, mscode.l10n.t('Cancel')],
      });
      if (choice !== installLabel) return;

      const config = buildPhpLspServerConfig(snap);
      output.appendLine(`[PHP LSP] Installing prerequisites for ${snap.server}…`);
      const backend = mscode.terminalSwitch.getDefaultBackend?.() ?? 'proot';

      let logTail = `[PHP LSP] Preparing ${snap.server} installation (${backend})…\n`;
      let currentProgress = 6;
      const prog = mscode.window.notification.withProgress(
        mscode.l10n.t('Installing PHP Server ({0})', snap.server),
        mscode.l10n.t('Installing runtime prerequisites…'),
        { progress: currentProgress, fullMessage: logTail },
      );

      let lastReport = 0;
      const pushChunk = (chunk: string, basePct: number) => {
        output.append(chunk);
        const clean = chunk
          .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
          .replace(/\x1b\][^\x07]*\x07/g, '')
          .replace(/\r/g, '');
        if (!clean) return;
        logTail = (logTail + clean).slice(-3600);
        const apkMatch = /\((\d+)\s*\/\s*(\d+)\)/.exec(clean);
        if (apkMatch) {
          const cur = Number(apkMatch[1]);
          const total = Math.max(1, Number(apkMatch[2]));
          currentProgress = Math.max(currentProgress, Math.min(60, 10 + Math.round((cur / total) * 48)));
        } else {
          currentProgress = Math.max(currentProgress, Math.min(92, Math.max(basePct, currentProgress + 2)));
        }
        const now = Date.now();
        if (now - lastReport < 180) return;
        lastReport = now;
        const lines = logTail.trim().split('\n');
        const lastLine = (lines[lines.length - 1] || '').trim().slice(0, 72);
        prog.report({
          progress: currentProgress,
          message: lastLine || mscode.l10n.t('Installing {0}…', snap.server),
          fullMessage: logTail,
        });
      };

      if (backend === 'proot' && config.prootPackages?.length) {
        const apkRes = await mscode.terminalSwitch.run(
          `apk update || true; apk add --no-cache ${config.prootPackages.join(' ')}`,
          {
            preferred: 'proot',
            fallbackOnError: false,
            confirm: false,
            onData: (chunk) => pushChunk(chunk, 20),
          },
        );
        if (apkRes.exitCode !== 0) {
          prog.error(mscode.l10n.t('Failed installing PHP prerequisites. Check More.'), logTail);
          return;
        }
      }
      const installCmd =
        snap.server === 'intelephense'
          ? 'npm install -g intelephense'
          : (config.postInstall || []).join(' && ');
      if (installCmd) {
        prog.report({
          progress: Math.max(currentProgress, 62),
          message: mscode.l10n.t('Installing {0}…', snap.server),
          fullMessage: logTail,
        });
        const res = await mscode.terminalSwitch.run(installCmd, {
          preferred: backend,
          fallbackOnError: false,
          confirm: false,
          onData: (chunk) => pushChunk(chunk, 75),
        });
        if (res.exitCode !== 0) {
          prog.error(mscode.l10n.t('Failed to install {0}. Check More or PHP Language Server Output.', snap.server), logTail);
          return;
        }
      }
      prog.report({ progress: 95, message: mscode.l10n.t('Starting PHP Language Server…'), fullMessage: logTail });
      await mscode.lsp.startServer('php');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ms-lsp-restart', { detail: { langs: ['php'] } }));
      }
      prog.done(mscode.l10n.t('PHP Language Server ({0}) installed & ready.', snap.server), { fullMessage: logTail });
      updateStatus(mscode.l10n.t('Ready'));
    }),

    mscode.commands.registerCommand('php.switchServer', async () => {
      const picked = await mscode.window.showQuickPick(
        [
          { id: 'restart', label: 'Restart Server', leftIcon: 'refresh', description: 'Restart active PHP LSP session' },
          { id: 'start', label: 'Start Server', leftIcon: 'play', description: 'Start or resume PHP language server' },
          { id: 'stop', label: 'Stop Server', leftIcon: 'debug-stop', description: 'Stop active PHP language server' },
          { id: 'install', label: 'Install Server', leftIcon: 'cloud-download', description: 'Install selected PHP language server' },
          { id: 'output', label: 'Show Output', leftIcon: 'output', description: 'Open PHP Language Server logs' },
          { id: 'intelephense', label: 'Use intelephense', description: 'Recommended · installed on demand from npm' },
          { id: 'phpactor', label: 'Use phpactor', description: 'MIT open source · pure PHP language server' },
          { id: 'custom', label: 'Use custom', description: 'Use php.customServer.command' },
        ],
        { placeHolder: mscode.l10n.t('PHP Language Server') },
      );
      if (!picked) return;
      if (picked.id === 'restart') {
        await mscode.commands.executeCommand('php.restartServer');
        return;
      }
      if (picked.id === 'start') {
        await mscode.commands.executeCommand('php.startServer');
        return;
      }
      if (picked.id === 'stop') {
        await mscode.commands.executeCommand('php.stopServer');
        return;
      }
      if (picked.id === 'install') {
        await mscode.commands.executeCommand('php.installServer');
        return;
      }
      if (picked.id === 'output') {
        output.show();
        return;
      }
      const nextProvider = picked.id as PhpServerProvider;
      await mscode.workspace.getConfiguration('php').update('server', nextProvider);
      await mscode.commands.executeCommand('php.restartServer');
    }),

    mscode.commands.registerCommand('php.runFile', () => {
      const activeFile = mscode.window.activeTab?.filePath;
      if (!activeFile) {
        mscode.window.toast.warning(mscode.l10n.t('No active PHP file to run.'));
        return;
      }
      const snap = readPhpSettings();
      const term = mscode.window.createTerminal({ name: 'PHP Run' });
      term.show();
      term.sendText(buildPhpRunCommand(snap.executablePath, activeFile));
    }),

    mscode.commands.registerCommand('php.startBuiltInServer', async () => {
      const snap = readPhpSettings();
      const ws = mscode.workspace.workspacePath || '.';
      const activeFile = mscode.window.activeTab?.filePath;
      const port = snap.builtInServerPort;

      if (builtInServerTask) {
        builtInServerTask.terminate();
        builtInServerTask = null;
      }

      const backend = mscode.terminalSwitch.getDefaultBackend?.() ?? 'proot';
      const cmd = buildPhpBuiltInServerCommand(snap.executablePath, ws, port);
      output.appendLine(`[PHP Server] Starting on http://127.0.0.1:${port} (${ws})`);

      const task = mscode.tasks.execute(
        cmd,
        (chunk) => output.append(chunk),
        {
          cwd: ws,
          channel: 'PHP Server',
          execType: backend,
        },
      );
      builtInServerTask = task;
      builtInServerPort = port;

      void task.result.then(({ exitCode }) => {
        if (builtInServerTask === task) {
          builtInServerTask = null;
          builtInServerPort = null;
          output.appendLine(`[PHP Server] Exited (code ${exitCode}).`);
          if (exitCode !== 0 && exitCode !== 130 && exitCode !== 137 && exitCode !== 143) {
            mscode.window.toast.error(
              mscode.l10n.t('PHP server failed (exit {0}). Check PHP is installed in terminal.', exitCode),
            );
          }
        }
      });

      let targetUrl = `http://127.0.0.1:${port}/`;
      if (activeFile && activeFile.startsWith(ws)) {
        const rel = activeFile.slice(ws.length).replace(/^\/+/, '');
        targetUrl = `http://127.0.0.1:${port}/${rel}`;
      }
      mscode.window.toast.success(mscode.l10n.t('Started PHP built-in server at {0}', targetUrl));
      if (mscode.window.browser) {
        await mscode.window.browser.open({
          url: targetUrl,
          title: `PHP :${port}`,
          id: 'php-builtin-preview',
          reuse: 'sameOrigin',
        });
      }
    }),

    mscode.commands.registerCommand('php.stopBuiltInServer', () => {
      const task = builtInServerTask;
      builtInServerTask = null;
      builtInServerPort = null;
      if (task) {
        try {
          task.terminate();
        } catch (err) {
          output.appendLine(`[PHP Server] Stop warning: ${String(err)}`);
        }
      }
      mscode.window.toast.info(mscode.l10n.t('Stopped PHP built-in server.'));
    }),

    mscode.commands.registerCommand('php.composerInstall', () => {
      const snap = readPhpSettings();
      const ws = mscode.workspace.workspacePath;
      const term = mscode.window.createTerminal({ name: 'Composer' });
      term.show();
      const cdPrefix = ws ? `cd ${shellQuote(ws)} && ` : '';
      term.sendText(`${cdPrefix}${shellQuote(snap.composerPath)} install`);
    }),

    mscode.commands.registerCommand('php.composerDumpAutoload', () => {
      const snap = readPhpSettings();
      const ws = mscode.workspace.workspacePath;
      const term = mscode.window.createTerminal({ name: 'Composer' });
      term.show();
      const cdPrefix = ws ? `cd ${shellQuote(ws)} && ` : '';
      term.sendText(`${cdPrefix}${shellQuote(snap.composerPath)} dump-autoload -o`);
    }),

    mscode.workspace.onDidChangeConfiguration((ev) => {
      if (ev.affectsConfiguration('php')) {
        registerPhpLsp();
      }
    }),

    statusBar,
    output,
  );
}

export function deactivate(): void {
  if (lspDisposable) {
    try { lspDisposable.dispose(); } catch { /* ignore */ }
    lspDisposable = null;
  }
  lastRegisteredSignature = '';
  const task = builtInServerTask;
  builtInServerTask = null;
  builtInServerPort = null;
  if (task) {
    try { task.terminate(); } catch { /* ignore */ }
  }
}
