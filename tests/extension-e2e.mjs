/* Headless E2E for the Chrome extension build.
 * Run: npm run build:extension && node tests/extension-e2e.mjs
 *
 * Loads dist-extension/ unpacked in Chromium (persistent context),
 * drives the side panel + full page, and proves the localhost /
 * no-CORS / no-proxy connection against tests/tiny-http-mcp-server.mjs.
 *
 * Permission note: chrome.permissions.request shows a native prompt
 * that cannot be accepted headlessly. Phase A (shipped manifest)
 * verifies the contains/request path is exercised and the denial /
 * pending state is surfaced in the UI. Phase B uses a throwaway copy
 * of dist-extension with the localhost origin pre-granted via
 * host_permissions in its manifest, to complete the connection proof.
 * The shipped manifest keeps optional_host_permissions only. */
import { spawn } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'

const ROOT = new URL('..', import.meta.url).pathname
const EXT_DIR = path.join(ROOT, 'dist-extension')
const CHROME = `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`
const MCP_PORT = 8931
const MCP_URL = `http://localhost:${MCP_PORT}/mcp`

const results = []
const check = (name, ok, extra = '') => {
  results.push([name, !!ok])
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`)
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

const manifest = JSON.parse(readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8'))
check('shipped manifest: MV3, no blanket host_permissions',
  manifest.manifest_version === 3 && !('host_permissions' in manifest))
check('shipped manifest: optional host permissions only',
  JSON.stringify(manifest.optional_host_permissions) === JSON.stringify(['http://*/*', 'https://*/*']))
check('shipped manifest: permissions sidePanel/storage/identity',
  JSON.stringify(manifest.permissions) === JSON.stringify(['sidePanel', 'storage', 'identity']))

/* Tiny no-CORS MCP server */
const tiny = spawn('node', ['tests/tiny-http-mcp-server.mjs', String(MCP_PORT)], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
})
await new Promise((resolve) => {
  tiny.stdout.on('data', (d) => String(d).includes('listening') && resolve())
  setTimeout(resolve, 5000)
})
// Prove the server really sends no CORS headers.
const probe = await fetch(MCP_URL, { method: 'OPTIONS' }).catch(() => null)
check('tiny server sends no CORS headers',
  !!probe && !probe.headers.get('access-control-allow-origin'))

async function launchWithExtension(extDir) {
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'mcp-inspector-ext-'))
  const context = await chromium.launchPersistentContext(userDataDir, {
    executablePath: CHROME,
    headless: true,
    args: [
      '--no-sandbox',
      `--disable-extensions-except=${extDir}`,
      `--load-extension=${extDir}`,
    ],
  })
  let [worker] = context.serviceWorkers()
  if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 15000 })
  const extensionId = new URL(worker.url()).host
  return { context, extensionId, worker }
}

const consoleErrors = []
function watchErrors(page, label) {
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(`${label}: ${m.text()}`)
  })
  page.on('pageerror', (e) => consoleErrors.push(`${label}: pageerror: ${e.message}`))
}

const bodyText = (page) => page.evaluate(() => document.body.innerText)
const waitText = (page, text, timeout = 15000) =>
  page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout })

const clickRow = async (page, name) => {
  await page.evaluate((n) => {
    const btn = [...document.querySelectorAll('button')].find((b) =>
      [...b.querySelectorAll('span')].some((sp) => sp.textContent.trim() === n))
    if (!btn) throw new Error('row not found: ' + n)
    btn.scrollIntoView({ block: 'center' })
    btn.click()
  }, name)
  await wait(400)
}

const fillField = async (page, name, value) => {
  const id = await page.evaluate((n) => {
    const label = [...document.querySelectorAll('label')].find((l) => {
      const span = l.querySelector('span')
      return span && span.textContent.replace(' *', '').trim() === n
    })
    return label?.htmlFor || null
  }, name)
  if (!id) throw new Error('field not found: ' + name)
  await page.locator(`[id="${id}"]`).fill(value)
}

try {
  /* ---- Phase A: shipped manifest, side panel ---- */
  const a = await launchWithExtension(EXT_DIR)
  check('service worker registered', a.worker.url().endsWith('/service-worker.js'), a.worker.url())
  const panel = await a.context.newPage()
  watchErrors(panel, 'sidepanel')
  await panel.setViewportSize({ width: 420, height: 900 })
  await panel.goto(`chrome-extension://${a.extensionId}/sidepanel.html`)
  await waitText(panel, 'Postman for MCP servers')
  check('side panel hero renders', true)
  check('direct-connection note shown', (await bodyText(panel)).includes('Direct connection'))
  check('Open full page button in side panel',
    await panel.getByRole('button', { name: 'Open full page' }).count().then((n) => n === 1))

  // No proxy field in extension context.
  await panel.getByRole('button', { name: /Connection options/i }).click()
  await wait(300)
  check('proxy field hidden in extension', !(await bodyText(panel)).includes('Proxy URL'))
  await panel.getByRole('button', { name: /Connection options/i }).click()

  // Demo connect + badges + add(7,8)
  await panel.getByRole('button', { name: /Try the demo server|Demo server/i }).first().click()
  await waitText(panel, 'Demo MCP Server')
  await waitText(panel, 'create_issue')
  check('side panel demo connect + tools list', true)
  check('annotation badges shown', (await bodyText(panel)).includes('read-only'))
  await panel.setViewportSize({ width: 420, height: 800 })
  await panel.evaluate(() => {
    document.querySelector('[data-sonner-toast] button')?.click()
    const el = [...document.querySelectorAll('button')].find((b) =>
      b.textContent.includes('create_issue'))
    el?.scrollIntoView({ block: 'center' })
  })
  await wait(400)
  await panel.screenshot({ path: `${ROOT}store/raw-sidepanel.png` })
  await panel.setViewportSize({ width: 420, height: 900 })
  await clickRow(panel, 'add')
  await fillField(panel, 'a', '7')
  await fillField(panel, 'b', '8')
  await panel.getByRole('button', { name: 'Call', exact: true }).click()
  await waitText(panel, '7 + 8 = 15')
  check('side panel add(7,8) = 15', true)
  await panel.evaluate(() => window.scrollTo(0, 0))
  await wait(300)
  await panel.screenshot({ path: `${ROOT}screenshots/extension-sidepanel.png` })

  // Permission path with shipped manifest: connect to localhost.
  await panel.getByRole('button', { name: /New server/i }).click()
  await wait(300)
  await panel.getByLabel('MCP server URL').fill(MCP_URL)
  await panel.getByRole('button', { name: 'Connect', exact: true }).click()
  await wait(4000)
  const afterClick = await bodyText(panel)
  const denied = afterClick.includes('Permission to connect to')
  const pending = afterClick.includes('Waiting for site permission')
  const connectedAnyway = afterClick.includes('Tiny Local MCP')
  check('permission request path exercised on Connect (shipped manifest)',
    denied || pending || connectedAnyway,
    denied ? 'prompt auto-denied headlessly, denial explained in UI'
      : pending ? 'native prompt pending (cannot accept headlessly)'
      : 'connected')
  await panel.screenshot({ path: `${ROOT}screenshots/extension-permission.png` })
  await a.context.close()

  /* ---- Phase B: localhost proof with pre-granted origin ---- */
  const testExtDir = mkdtempSync(path.join(tmpdir(), 'mcp-inspector-ext-test-'))
  cpSync(EXT_DIR, testExtDir, { recursive: true })
  const testManifest = JSON.parse(readFileSync(path.join(testExtDir, 'manifest.json'), 'utf8'))
  testManifest.host_permissions = [`http://localhost:${MCP_PORT}/*`]
  writeFileSync(path.join(testExtDir, 'manifest.json'), JSON.stringify(testManifest, null, 2))

  const b = await launchWithExtension(testExtDir)
  const page = await b.context.newPage()
  watchErrors(page, 'localhost')
  await page.setViewportSize({ width: 420, height: 900 })
  await page.goto(`chrome-extension://${b.extensionId}/sidepanel.html`)
  await waitText(page, 'Postman for MCP servers')
  await page.getByLabel('MCP server URL').fill(MCP_URL)
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await waitText(page, 'Tiny Local MCP')
  check('localhost connect with no CORS and no proxy', true)
  await clickRow(page, 'add')
  await fillField(page, 'a', '2')
  await fillField(page, 'b', '3')
  await page.getByRole('button', { name: 'Call', exact: true }).click()
  await waitText(page, '2 + 3 = 5')
  check('localhost tool call add(2,3) = 5', true)
  await page.evaluate(() => window.scrollTo(0, 0))
  await wait(300)
  await page.screenshot({ path: `${ROOT}screenshots/extension-localhost.png` })

  /* ---- Full page entry ---- */
  const full = await b.context.newPage()
  watchErrors(full, 'fullpage')
  await full.setViewportSize({ width: 1280, height: 800 })
  await full.goto(`chrome-extension://${b.extensionId}/fullpage.html`)
  await waitText(full, 'Postman for MCP servers')
  check('full page renders', true)
  check('no Open full page button on full page',
    (await full.getByRole('button', { name: 'Open full page' }).count()) === 0)
  await full.getByRole('button', { name: /Try the demo server|Demo server/i }).first().click()
  await waitText(full, 'Demo MCP Server')
  await clickRow(full, 'add')
  await fillField(full, 'a', '7')
  await fillField(full, 'b', '8')
  await full.getByRole('button', { name: 'Call', exact: true }).click()
  await waitText(full, '7 + 8 = 15')
  check('full page demo add(7,8) = 15', true)
  await full.evaluate(() => {
    document.querySelector('[data-sonner-toast] button')?.click()
    window.scrollTo(0, 420)
  })
  await wait(400)
  await full.screenshot({ path: `${ROOT}store/screenshot-fullpage-1280x800.png` })
  await full.setViewportSize({ width: 1400, height: 950 })
  await wait(300)
  await full.screenshot({ path: `${ROOT}screenshots/extension-fullpage.png` })
  await b.context.close()
} finally {
  tiny.kill()
}

check('zero console/page errors', consoleErrors.length === 0, consoleErrors.join(' | '))
const failed = results.filter(([, ok]) => !ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
