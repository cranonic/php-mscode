# PHP Language Server (`cranonic.mscode-php`)

Full PHP Language Server support for Mono Studio via the built-in LSP layer.

## Supported Servers (`php.server`)
- **`intelephense`** *(recommended)*: Installed on demand via `npm install -g intelephense` (proprietary license; never bundled or redistributed with this plugin). Optional premium features use your personal `php.intelephense.licenceKey`.
- **`phpactor`**: MIT-licensed open-source PHP language server (`phpactor.phar`).
- **`custom`**: Run any stdio-compatible PHP language server via `php.customServer.command`.

## Features
- Diagnostics, completions with auto `use` imports, hover, signature help, go-to-definition into `vendor/`, references, workspace symbols, rename, code actions, inlay hints, and Composer PSR-4 indexing.
- Built-in PHP & HTML-in-PHP snippets.
- `PHP: Start PHP Built-in Server in Mono Browser` (`php -S 127.0.0.1:<port>`) opens directly in Mono Browser via `mscode.window.browser.open`.
- Composer shortcuts (`install`, `dump-autoload`) and single-file execution (`php file.php`).
