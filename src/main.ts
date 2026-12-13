// packages/external/php/src/main.ts
// Entry point for mscode-php — full PHP Language Server plugin via Mono Studio's LSP API.

import {
  window,
  lsp,
  commands,
  workspace,
  l10n,
  tasks,
  type Disposable,
  type ExtensionContext,
} from '@mscode/api';
import {
  INTELEPHENSE_POST_INSTALL_CMD,
  buildPhpBuiltInServerCommand,
  buildPhpLspServerConfig,
  buildPhpRunCommand,
  normalizePhpSettings,
  shellQuote,
  type PhpServerProvider,
  type PhpSettingsSnapshot,
} from './serverConfig';

const PHP_LANGS = ['php'];
const PHP_FILE_RE = /\.(php|phtml|php[345s]?)$/i;

let lspDisposable: Disposable | null = null;
let builtInServerTask: { terminate: () => void } | null = null;
let builtInServerPort: number | null = null;

function readPhpSettings(): PhpSettingsSnapshot {
  const phpCfg = workspace.getConfiguration?.('php', 'php');
  const lspCfg = workspace.getConfiguration?.('lsp', 'php');
  const keys = [
    'php.statusBar.enabled',
    'php.server',
    'php.server.mode',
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
  const lspEnabledVal: unknown = lspCfg?.get?.('php.enabled', true);
  const raw: Record<string, unknown> = {
    'lsp.php.enabled': lspEnabledVal !== false,
  };
  for (const k of keys) {
    raw[k] = phpCfg?.get?.(k.replace(/^php\./, ''));
  }
  return normalizePhpSettings(raw);
}

function getPhpEngineSettingsSig(snap: PhpSettingsSnapshot): string {
  return JSON.stringify({
    lspEnabled: snap.lspEnabled,
    server: snap.server,
    serverMode: snap.serverMode,
    executablePath: snap.executablePath,
    version: snap.version,
    licenceKey: snap.licenceKey,
    stubs: snap.stubs,
    maxSize: snap.maxSize,
    exclude: snap.exclude,
    diagnosticsEnable: snap.diagnosticsEnable,
    diagnosticsRun: snap.diagnosticsRun,
    insertUseDeclaration: snap.insertUseDeclaration,
    fullyQualifyGlobal: snap.fullyQualifyGlobal,
    suggestBasic: snap.suggestBasic,
    inlayParameterNames: snap.inlayParameterNames,
    inlayReturnTypes: snap.inlayReturnTypes,
    traceServer: snap.traceServer,
    autoRestart: snap.autoRestart,
    formatProvider: snap.formatProvider,
    customCommand: snap.customCommand,
    customArgs: snap.customArgs,
  });
}

export async function activate(context: ExtensionContext): Promise<void> {
  const output = window.createOutputChannel('PHP Language Server');

  let lastState: { languageId: string; state: string; mode?: string; detail?: string } = {
    languageId: 'php',
    state: 'ready',
    detail: '',
  };
  let activeEventIsPhp = false;
  let manuallyStopped = false;
  let pendingConfigRefresh = false;
  let suppressConfigRestart = false;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let lastEngineSig = getPhpEngineSettingsSig(readPhpSettings());

  const isPhpTabActive = (tabOverride?: any, hasTabOverride = false): boolean => {
    if (hasTabOverride && !tabOverride) return false;
    const tab = tabOverride ?? window.activeTab;
    if (tab && tab.type && tab.type !== 'code') return false;
    const ed = window.activeTextEditor;
    const docLang = ed?.document?.languageId;
    const tabLang = tab?.languageId;
    if (docLang === 'php' || tabLang === 'php') return true;
    const docPath = String(ed?.document?.fsPath || ed?.document?.fileName || ed?.document?.uri || '');
    const tabPath = String(tab?.filePath || tab?.path || tab?.title || '');
    if (PHP_FILE_RE.test(docPath) || PHP_FILE_RE.test(tabPath)) return true;
    return activeEventIsPhp && !docLang && !tabLang && !docPath && !tabPath;
  };

  const registerPhpLsp = (force = false): void => {
    const snap = readPhpSettings();
    const config = buildPhpLspServerConfig(snap);
    if (force && lspDisposable) {
      try { lspDisposable.dispose(); } catch { /* ignore */ }
      lspDisposable = null;
    }
    if (!lspDisposable || force) {
      output.appendLine(`[PHP LSP] Registering ${snap.server} (${snap.serverMode}): ${config.serverCmd}`);
      lspDisposable = lsp.registerServer(PHP_LANGS, config);
    } else {
      lspDisposable = lsp.registerServer(PHP_LANGS, config);
    }
  };

  registerPhpLsp(true);

  const statusBar = window.statusBar?.registerItem?.({
    id: 'php-lsp-status',
    alignment: 'right',
    priority: 90,
    icon: 'code',
    label: `{PHP:${readPhpSettings().server}}`,
    when: "activeTabType == 'code'",
    hidden: !readPhpSettings().statusBarEnabled || !isPhpTabActive(),
    tooltip: l10n.t('PHP Language Server Controls'),
    onClick: () => {
      void commands.executeCommand('php.lspActions');
    },
  });
  if (statusBar) context.subscriptions.push(statusBar);

  function renderStatus(
    detail: { state?: string; mode?: string; detail?: string },
    tabOverride?: any,
    hasTabOverride = false,
  ): void {
    if (!statusBar?.update) return;
    const snap = readPhpSettings();
    const visible = snap.statusBarEnabled && isPhpTabActive(tabOverride, hasTabOverride);
    if (!visible) {
      statusBar.update({ hidden: true });
      return;
    }
    const state = detail?.state || 'ready';
    if (state === 'starting') {
      statusBar.update({
        hidden: false,
        label: `{PHP} ${l10n.t('Starting…')}`,
        icon: 'sync',
        spin: true,
        color: undefined,
        tooltip: l10n.t('PHP LSP: Starting…'),
      });
    } else if (state === 'stopped') {
      statusBar.update({
        hidden: false,
        label: `{PHP} ${l10n.t('Off')}`,
        icon: 'debug-stop',
        spin: false,
        color: undefined,
        tooltip: l10n.t('PHP LSP: Stopped'),
      });
    } else if (state === 'error') {
      statusBar.update({
        hidden: false,
        label: `{PHP} ${l10n.t('Error')}`,
        icon: 'error',
        spin: false,
        color: 'var(--ms-error, #f14c4c)',
        tooltip: detail?.detail || l10n.t('PHP LSP: Error'),
      });
    } else {
      statusBar.update({
        hidden: false,
        label: `{PHP:${snap.server}}`,
        icon: 'code',
        spin: false,
        color: undefined,
        tooltip: `PHP Language Server (${snap.server}, ${snap.serverMode}) — Click for controls`,
      });
    }
  }

  const dispatchPhpRestart = (extraDetail: Record<string, unknown> = {}) => {
    registerPhpLsp(true);
    try {
      globalThis.window?.dispatchEvent?.(
        new CustomEvent('ms-lsp-restart', { detail: { langs: PHP_LANGS, ...extraDetail } }),
      );
    } catch { /* ignore */ }
  };

  const triggerPhpServerRefresh = (delayMs = 120) => {
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      const snap = readPhpSettings();
      if (!snap.lspEnabled || manuallyStopped) return;
      registerPhpLsp(true);
      const shouldRestartNow = isPhpTabActive() || lastState.languageId === 'php';
      if (shouldRestartNow) {
        pendingConfigRefresh = true;
        if (isPhpTabActive()) renderStatus({ state: 'starting' });
        try {
          globalThis.window?.dispatchEvent?.(
            new CustomEvent('ms-lsp-restart', { detail: { langs: PHP_LANGS } }),
          );
        } catch { /* ignore */ }
      } else {
        pendingConfigRefresh = true;
      }
    }, delayMs);
  };

  const onLspStatusChanged = (ev: Event) => {
    const detail = (ev as CustomEvent)?.detail;
    if (!detail) return;
    if (detail.languageId !== 'php') {
      activeEventIsPhp = false;
      renderStatus(lastState);
      return;
    }
    activeEventIsPhp = true;
    lastState = detail;

    if (detail.state === 'starting') {
      manuallyStopped = false;
      pendingConfigRefresh = false;
    } else if (detail.state === 'stopped') {
      if (readPhpSettings().lspEnabled) manuallyStopped = true;
    } else if (detail.state === 'ready') {
      manuallyStopped = false;
      if (pendingConfigRefresh && detail.mode !== 'web-worker') {
        pendingConfigRefresh = false;
        setTimeout(() => dispatchPhpRestart(), 20);
      } else {
        pendingConfigRefresh = false;
      }
    }

    renderStatus(detail);
  };

  if (typeof globalThis.window !== 'undefined' && typeof globalThis.window.addEventListener === 'function') {
    globalThis.window.addEventListener('ms-lsp-status-changed', onLspStatusChanged);
    context.subscriptions.push({
      dispose: () => globalThis.window.removeEventListener('ms-lsp-status-changed', onLspStatusChanged),
    });
  }

  const tabSub = window.onDidChangeActiveTab?.((tab) => {
    activeEventIsPhp = false;
    renderStatus(lastState, tab, true);
  });
  if (tabSub && typeof tabSub.dispose === 'function') context.subscriptions.push(tabSub);

  const editorSub = window.onDidChangeActiveTextEditor?.(() => {
    renderStatus(lastState);
  });
  if (editorSub && typeof editorSub.dispose === 'function') context.subscriptions.push(editorSub);

  // Register built-in PHP server URL resolver for Mono Browser when running
  const browserProvider = window.browser?.registerFileServerProvider?.({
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

  const openLspControls = async () => {
    const snap = readPhpSettings();
    const picked = await window.showQuickPick?.(
      [
        {
          id: 'restart',
          label: 'Restart PHP Server',
          leftIcon: 'refresh',
          description: `${snap.server} (${snap.serverMode})`,
        },
        {
          id: 'start',
          label: 'Start PHP Server',
          leftIcon: 'play',
          description: 'Start or resume PHP language server',
        },
        {
          id: 'stop',
          label: 'Stop PHP Server',
          leftIcon: 'debug-stop',
          description: 'Stop active PHP language server',
        },
        {
          id: 'switchServer',
          label: 'Switch PHP Server Backend',
          leftIcon: 'server',
          description: `Current: ${snap.server} (intelephense / phpactor / custom)`,
        },
        {
          id: 'switchMode',
          label: 'Switch Server Mode',
          leftIcon: 'arrow-swap',
          description: snap.serverMode === 'terminal' ? 'Switch to Web Worker' : 'Switch to Terminal',
        },
        {
          id: 'install',
          label: 'Install / Reinstall PHP Server',
          leftIcon: 'cloud-download',
          description: `Install ${snap.server} language server dependencies`,
        },
        {
          id: 'runFile',
          label: 'Run Active PHP File',
          leftIcon: 'terminal',
          description: 'Execute current PHP script in terminal',
        },
        {
          id: 'builtInServer',
          label: builtInServerPort ? 'Restart PHP Built-in Server' : 'Start PHP Built-in Server',
          leftIcon: 'globe',
          description: `Serve workspace via php -S on port ${snap.builtInServerPort}`,
        },
        {
          id: 'output',
          label: 'Show PHP Output',
          leftIcon: 'output',
          description: 'Open PHP Language Server logs',
        },
      ],
      { placeHolder: l10n.t('PHP Language Server Controls') },
    );
    if (!picked) return;
    const cmdMap: Record<string, string> = {
      restart: 'php.restartServer',
      start: 'php.startServer',
      stop: 'php.stopServer',
      switchServer: 'php.switchServer',
      switchMode: 'php.selectServerMode',
      install: 'php.installServer',
      runFile: 'php.runFile',
      builtInServer: 'php.startBuiltInServer',
      output: 'php.showOutput',
    };
    const targetCmd = cmdMap[picked.id];
    if (targetCmd) {
      await commands.executeCommand(targetCmd);
    }
  };

  // ── Commands ─────────────────────────────────────────────────────
  context.subscriptions.push(
    {
      dispose: () => {
        if (refreshTimer) {
          clearTimeout(refreshTimer);
          refreshTimer = null;
        }
      },
    },

    commands.registerCommand('php.showOutput', () => {
      output.show();
    }),

    commands.registerCommand('php.lspActions', async () => {
      await openLspControls();
    }),

    commands.registerCommand('php.startServer', async () => {
      manuallyStopped = false;
      pendingConfigRefresh = false;
      renderStatus({ state: 'starting' });
      registerPhpLsp(true);
      try {
        await lsp.startServer('php');
      } catch (err) {
        output.appendLine(`[PHP LSP] startServer notice: ${String(err)}`);
      }
      try {
        globalThis.window?.dispatchEvent?.(new CustomEvent('ms-lsp-start', { detail: { langs: PHP_LANGS } }));
      } catch { /* ignore */ }
      window.showInformationMessage(l10n.t('PHP LSP: Starting…'));
    }),

    commands.registerCommand('php.stopServer', () => {
      manuallyStopped = true;
      pendingConfigRefresh = false;
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
      }
      try {
        lsp.stopServer?.('php');
      } catch (err) {
        output.appendLine(`[PHP LSP] Stop warning: ${String(err)}`);
      }
      try {
        globalThis.window?.dispatchEvent?.(new CustomEvent('ms-lsp-stop', { detail: { langs: PHP_LANGS } }));
      } catch { /* ignore */ }
      lastState = { languageId: 'php', state: 'stopped' };
      renderStatus(lastState);
      window.toast?.info?.(l10n.t('PHP LSP: Stopped'));
    }),

    commands.registerCommand('php.restartServer', async () => {
      manuallyStopped = false;
      pendingConfigRefresh = false;
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
      }
      renderStatus({ state: 'starting' });
      try {
        lsp.stopServer?.('php');
        lsp.unregisterServer?.(PHP_LANGS);
      } catch { /* ignore */ }
      dispatchPhpRestart();
      window.toast?.success?.(l10n.t('PHP Language Server restarted.'));
    }),

    commands.registerCommand('php.selectServerMode', async () => {
      const phpCfg = workspace.getConfiguration?.('php');
      const current = readPhpSettings().serverMode;
      const next = current === 'terminal' ? 'web-worker' : 'terminal';
      suppressConfigRestart = true;
      try {
        await phpCfg?.update?.('server.mode', next);
      } finally {
        suppressConfigRestart = false;
      }
      lastEngineSig = getPhpEngineSettingsSig(readPhpSettings());
      manuallyStopped = false;
      pendingConfigRefresh = false;
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
      }
      renderStatus({ state: 'starting' });
      dispatchPhpRestart({ mode: next });
      window.showInformationMessage?.(`PHP LSP mode switched to ${next}.`);
    }),

    commands.registerCommand('php.installServer', async () => {
      const snap = readPhpSettings();
      const licenseNotice =
        snap.server === 'intelephense'
          ? l10n.t(
              'Intelephense is proprietary software installed directly from npm on demand (not bundled). Continue installing intelephense?',
            )
          : l10n.t(
              'Phpactor is MIT-licensed open-source software running on PHP. Continue installing phpactor?',
            );
      const installLabel = l10n.t('Install');
      const choice = await window.showModalDialog({
        title: l10n.t('Install PHP Language Server'),
        message: licenseNotice,
        iconName: 'cloud-download',
        buttons: [installLabel, l10n.t('Cancel')],
      });
      if (choice !== installLabel) return;

      const config = buildPhpLspServerConfig(snap);
      output.appendLine(`[PHP LSP] Installing prerequisites for ${snap.server}…`);
      const backend = (await import('@mscode/api')).terminalSwitch?.getDefaultBackend?.() ?? 'proot';

      let logTail = `[PHP LSP] Preparing ${snap.server} installation (${backend})…\n`;
      let currentProgress = 6;
      const prog = window.notification.withProgress(
        l10n.t('Installing PHP Server ({0})', snap.server),
        l10n.t('Installing runtime prerequisites…'),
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
          message: lastLine || l10n.t('Installing {0}…', snap.server),
          fullMessage: logTail,
        });
      };

      const { terminalSwitch } = await import('@mscode/api');
      if (backend === 'proot' && config.prootPackages?.length) {
        const apkRes = await terminalSwitch.run(
          `apk update || true; apk add --no-cache ${config.prootPackages.join(' ')}`,
          {
            preferred: 'proot',
            fallbackOnError: false,
            confirm: false,
            onData: (chunk) => pushChunk(chunk, 20),
          },
        );
        if (apkRes.exitCode !== 0) {
          prog.error(l10n.t('Failed installing PHP prerequisites. Check More.'), logTail);
          return;
        }
      }
      const installCmd =
        snap.server === 'intelephense'
          ? INTELEPHENSE_POST_INSTALL_CMD
          : (config.postInstall || []).join(' && ');
      if (installCmd) {
        prog.report({
          progress: Math.max(currentProgress, 62),
          message: l10n.t('Installing {0}…', snap.server),
          fullMessage: logTail,
        });
        const res = await terminalSwitch.run(installCmd, {
          preferred: backend,
          fallbackOnError: false,
          confirm: false,
          onData: (chunk) => pushChunk(chunk, 75),
        });
        if (res.exitCode !== 0) {
          prog.error(l10n.t('Failed to install {0}. Check More or PHP Language Server Output.', snap.server), logTail);
          return;
        }
      }

      prog.report({ progress: 95, message: l10n.t('PHP LSP: Starting…'), fullMessage: logTail });
      registerPhpLsp(true);
      try {
        await lsp.startServer?.('php');
      } catch (err) {
        output.appendLine(`[PHP LSP] startServer after install: ${String(err)}`);
      }
      try {
        globalThis.window?.dispatchEvent?.(new CustomEvent('ms-lsp-restart', { detail: { langs: PHP_LANGS } }));
      } catch { /* ignore */ }
      prog.done(l10n.t('PHP Language Server ({0}) installed & ready.', snap.server), { fullMessage: logTail });
    }),

    commands.registerCommand('php.switchServer', async () => {
      const current = readPhpSettings().server;
      const picked = await window.showQuickPick(
        [
          {
            id: 'intelephense',
            label: `Use intelephense${current === 'intelephense' ? ' (active)' : ''}`,
            leftIcon: 'server',
            description: 'Recommended · installed on demand from npm',
          },
          {
            id: 'phpactor',
            label: `Use phpactor${current === 'phpactor' ? ' (active)' : ''}`,
            leftIcon: 'server',
            description: 'MIT open source · pure PHP language server',
          },
          {
            id: 'custom',
            label: `Use custom${current === 'custom' ? ' (active)' : ''}`,
            leftIcon: 'tools',
            description: 'Use php.customServer.command',
          },
        ],
        { placeHolder: l10n.t('Select PHP Language Server') },
      );
      if (!picked) return;
      const nextProvider = picked.id as PhpServerProvider;
      suppressConfigRestart = true;
      try {
        await workspace.getConfiguration('php').update('server', nextProvider);
      } finally {
        suppressConfigRestart = false;
      }
      lastEngineSig = getPhpEngineSettingsSig(readPhpSettings());
      await commands.executeCommand('php.restartServer');
    }),

    commands.registerCommand('php.runFile', () => {
      const activeFile = window.activeTab?.filePath;
      if (!activeFile) {
        window.toast.warning(l10n.t('No active PHP file to run.'));
        return;
      }
      const snap = readPhpSettings();
      const term = window.createTerminal({ name: 'PHP Run' });
      term.show();
      term.sendText(buildPhpRunCommand(snap.executablePath, activeFile));
    }),

    commands.registerCommand('php.startBuiltInServer', async () => {
      const snap = readPhpSettings();
      const ws = workspace.workspacePath || '.';
      const activeFile = window.activeTab?.filePath;
      const port = snap.builtInServerPort;

      if (builtInServerTask) {
        builtInServerTask.terminate();
        builtInServerTask = null;
      }

      const { terminalSwitch } = await import('@mscode/api');
      const backend = terminalSwitch?.getDefaultBackend?.() ?? 'proot';
      const cmd = buildPhpBuiltInServerCommand(snap.executablePath, ws, port);
      output.appendLine(`[PHP Server] Starting on http://127.0.0.1:${port} (${ws})`);

      const task = tasks.execute(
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
            window.toast.error(
              l10n.t('PHP server failed (exit {0}). Check PHP is installed in terminal.', exitCode),
            );
          }
        }
      });

      let targetUrl = `http://127.0.0.1:${port}/`;
      if (activeFile && activeFile.startsWith(ws)) {
        const rel = activeFile.slice(ws.length).replace(/^\/+/, '');
        targetUrl = `http://127.0.0.1:${port}/${rel}`;
      }
      window.toast.success(l10n.t('Started PHP built-in server at {0}', targetUrl));
      if (window.browser) {
        await window.browser.open({
          url: targetUrl,
          title: `PHP :${port}`,
          id: 'php-builtin-preview',
          reuse: 'sameOrigin',
        });
      }
    }),

    commands.registerCommand('php.stopBuiltInServer', () => {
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
      window.toast.info(l10n.t('Stopped PHP built-in server.'));
    }),

    commands.registerCommand('php.composerInstall', () => {
      const snap = readPhpSettings();
      const ws = workspace.workspacePath;
      const term = window.createTerminal({ name: 'Composer' });
      term.show();
      const cdPrefix = ws ? `cd ${shellQuote(ws)} && ` : '';
      term.sendText(`${cdPrefix}${shellQuote(snap.composerPath)} install`);
    }),

    commands.registerCommand('php.composerDumpAutoload', () => {
      const snap = readPhpSettings();
      const ws = workspace.workspacePath;
      const term = window.createTerminal({ name: 'Composer' });
      term.show();
      const cdPrefix = ws ? `cd ${shellQuote(ws)} && ` : '';
      term.sendText(`${cdPrefix}${shellQuote(snap.composerPath)} dump-autoload -o`);
    }),

    workspace.onDidChangeConfiguration(() => {
      renderStatus(lastState);
      const snap = readPhpSettings();
      const nextSig = getPhpEngineSettingsSig(snap);
      if (nextSig === lastEngineSig) return;
      lastEngineSig = nextSig;
      if (suppressConfigRestart) return;

      if (!snap.lspEnabled) {
        pendingConfigRefresh = false;
        if (refreshTimer) {
          clearTimeout(refreshTimer);
          refreshTimer = null;
        }
        registerPhpLsp(true);
        return;
      }

      if (!manuallyStopped) {
        triggerPhpServerRefresh();
      }
    }),

    output,
  );
}

export function deactivate(): void {
  if (lspDisposable) {
    try { lspDisposable.dispose(); } catch { /* ignore */ }
    lspDisposable = null;
  }
  const task = builtInServerTask;
  builtInServerTask = null;
  builtInServerPort = null;
  if (task) {
    try { task.terminate(); } catch { /* ignore */ }
  }
}
