import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
// @ts-expect-error plain .mjs data module, no types needed
import { ICONS_BASE64 } from './extension/icons-base64.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Plugin } from 'vite'

const dir = path.dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
  version: string
}

/**
 * Assemble the loadable extension in dist-extension/: the two HTML
 * entries (side panel + full page, same React app) plus manifest,
 * icons, service worker and theme-init copied from extension/.
 * Manifest version is taken from package.json so they never drift.
 */
function extensionAssets(): Plugin {
  return {
    name: 'mcp-inspector-extension-assets',
    closeBundle() {
      const out = path.join(dir, 'dist-extension')
      mkdirSync(path.join(out, 'icons'), { recursive: true })
      for (const size of [16, 32, 48, 128]) {
        // Icons are embedded as base64 (extension/icons-base64.mjs) so the
        // repo needs no binary assets; artwork source: generate-icons.py.
        writeFileSync(
          path.join(out, 'icons', `icon-${size}.png`),
          Buffer.from(ICONS_BASE64[size as keyof typeof ICONS_BASE64], 'base64'),
        )
      }
      copyFileSync(path.join(dir, 'extension', 'service-worker.js'), path.join(out, 'service-worker.js'))
      copyFileSync(path.join(dir, 'extension', 'theme-init.js'), path.join(out, 'theme-init.js'))

      const description =
        'Postman for MCP servers: connect directly (incl. localhost), browse tools, ' +
        'resources and prompts, inspect JSON-RPC traffic.'
      if (description.length > 132) throw new Error('manifest description over 132 chars')

      const manifest = {
        manifest_version: 3,
        name: 'MCP Inspector',
        version: pkg.version,
        description,
        icons: {
          16: 'icons/icon-16.png',
          32: 'icons/icon-32.png',
          48: 'icons/icon-48.png',
          128: 'icons/icon-128.png',
        },
        action: { default_title: 'MCP Inspector' },
        side_panel: { default_path: 'sidepanel.html' },
        background: { service_worker: 'service-worker.js' },
        permissions: ['sidePanel', 'storage', 'identity'],
        // No blanket host access: permission is requested at runtime
        // for the specific MCP server origin the user connects to.
        optional_host_permissions: ['http://*/*', 'https://*/*'],
      }
      writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
    },
  }
}

export default defineConfig({
  // Relative asset paths — extension pages are served from
  // chrome-extension://<id>/, not a web root.
  base: './',
  plugins: [react(), tailwindcss(), extensionAssets()],
  build: {
    outDir: 'dist-extension',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        sidepanel: path.resolve(dir, 'sidepanel.html'),
        fullpage: path.resolve(dir, 'fullpage.html'),
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(dir, './src'),
    },
  },
})
