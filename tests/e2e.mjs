/* Headless E2E: drives the production build in Chromium.
 * Run: npm run build && node tests/e2e.mjs
 * Starts vite preview + two proxy instances (stdio on/off) itself. */
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

const ROOT = new URL('..', import.meta.url).pathname;
const BASE = 'http://localhost:4173/mcp-inspector/';
const results = [];
const check = (name, ok, extra = '') => {
  results.push([name, !!ok]);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function start(cmd, args, env, readyText) {
  const proc = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve) => {
    const onData = (d) => { if (String(d).includes(readyText)) resolve(proc); };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    setTimeout(() => resolve(proc), 15000);
  });
}

const preview = await start('npx', ['vite', 'preview', '--port', '4173', '--strictPort'], {}, 'Local:');
const proxyStdio = await start('node', ['server/proxy.js'], { PORT: '3215', ALLOW_STDIO: '1' }, 'listening');
const proxyPlain = await start('node', ['server/proxy.js'], { PORT: '3216' }, 'listening');

const browser = await chromium.launch({
  executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
  args: ['--no-sandbox', '--ignore-certificate-errors'],
});
const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));

const bodyText = () => page.evaluate(() => document.body.innerText);
const waitText = async (text, timeout = 10000) => {
  await page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout });
};


const clickRow = async (pg, name) => {
  await pg.evaluate((n) => {
    const btn = [...document.querySelectorAll('button')].find((b) =>
      [...b.querySelectorAll('span')].some((sp) => sp.textContent.trim() === n));
    if (!btn) throw new Error('row not found: ' + n);
    btn.scrollIntoView({ block: 'center' });
    btn.click();
  }, name);
  await wait(400);
};


const fillField = async (pg, name, value) => {
  const id = await pg.evaluate((n) => {
    const label = [...document.querySelectorAll('label')].find((l) => {
      const span = l.querySelector('span');
      return span && span.textContent.replace(' *', '').trim() === n;
    });
    return label?.htmlFor || null;
  }, name);
  if (!id) throw new Error('field not found: ' + name);
  await pg.locator(`[id="${id}"]`).fill(value);
};

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await waitText('Postman for MCP servers');
  check('first-run hero renders', true);
  await page.screenshot({ path: `${ROOT}screenshots/desktop-hero.png` });

  // Demo connect
  await page.getByRole('button', { name: /Try the demo server/i }).first().click();
  await waitText('Demo MCP Server');
  await waitText('create_issue');
  check('demo connect + tools list', true);
  check('annotation badges shown', (await bodyText()).includes('read-only'));

  // add(7,8) = 15 + structured output valid
  await clickRow(page, 'add');
  await fillField(page, 'a', '7');
  await fillField(page, 'b', '8');
  await page.getByRole('button', { name: 'Call', exact: true }).click();
  await waitText('7 + 8 = 15');
  check('add(7,8) = 15', true);
  check('structured output valid badge', (await bodyText()).includes('structured output valid'));

  // create_issue nested/array form
  await clickRow(page, 'create_issue');
  await fillField(page, 'title', 'Ship v2');
  await fillField(page, 'name', 'Parth');
  await page.getByRole('button', { name: /Add item/i }).click();
  await fillField(page, 'name', 'Parth'); // reporter (first) stays; assignee filled below
  await page.evaluate(() => {
    const labels = [...document.querySelectorAll('label')].filter((l) => l.querySelector('span')?.textContent.replace(' *','').trim() === 'name');
    const last = labels[labels.length - 1];
    const input = document.getElementById(last.htmlFor);
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'Asha');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.getByRole('button', { name: 'Call', exact: true }).click();
  await waitText('Issue created');
  check('create_issue nested/array form call', true);

  // free-form tool: chips + empty {} call
  await clickRow(page, 'list_repositories');
  await waitText('Add parameter');
  check('free-form editor + suggestion chips', (await bodyText()).includes('type'));
  await page.getByRole('button', { name: 'Call', exact: true }).click();
  await waitText('repositories');
  check('free-form empty {} call works', true);

  // destructive confirmation
  await clickRow(page, 'save_note');
  await fillField(page, 'title', 'hello');
  await fillField(page, 'body', 'hello note');
  await page.getByRole('button', { name: 'Call', exact: true }).click();
  await waitText('Saved note');
  await clickRow(page, 'delete_note');
  await fillField(page, 'id', 'note-2');
  await page.getByRole('button', { name: 'Call', exact: true }).click();
  await waitText('destructive');
  check('destructive confirmation dialog', true);
  await page.getByRole('button', { name: /Call anyway/i }).click();
  await waitText('Deleted note');
  check('destructive call after confirm', true);

  // sampling dialog approve
  await clickRow(page, 'summarize_with_sampling');
  await fillField(page, 'text', 'MCP connects models to tools.');
  await page.getByRole('button', { name: 'Call', exact: true }).click();
  await waitText('Sampling request');
  check('sampling dialog shows prompt', (await bodyText()).includes('Summarize this in one sentence'));
  await page.getByLabel(/Assistant response/i).fill('MCP links models and tools.');
  await page.getByRole('button', { name: /Approve/i }).click();
  await waitText('MCP links models and tools.');
  check('sampling approve round trip', true);

  // elicitation accept
  await clickRow(page, 'book_table');
  await page.getByRole('button', { name: 'Call', exact: true }).click();
  await waitText('Elicitation request');
  await fillField(page, 'name', 'Parth');
  await fillField(page, 'partySize', '2');
  await fillField(page, 'date', '2026-12-25');
  await page.getByRole('button', { name: /^Accept$/i }).click();
  await waitText('Table booked for Parth');
  check('elicitation accept round trip', true);

  // roots
  await clickRow(page, 'list_roots');
  await page.getByRole('button', { name: 'Call', exact: true }).click();
  await waitText('roots');
  check('roots/list answered', true);

  // resources + template
  await page.getByRole('tab', { name: /Resources/i }).click();
  await page.getByRole('button', { name: /hello/i }).first().click();
  await waitText('Hello from the demo MCP server');
  check('resource read', true);
  await page.locator('[id="tpl-demo://greeting/{name}-name"]').fill('world');
  await waitText('demo://greeting/world');
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Read' && !b.disabled);
    btns[btns.length - 1].click();
  });
  await waitText('Hello, world!');
  check('resource template read', true);

  // prompts
  await page.getByRole('tab', { name: /Prompts/i }).click();
  await page.getByRole('button', { name: /review-code/i }).first().click();
  await fillField(page, 'language', 'TypeScript');
  await fillField(page, 'focus', 'bugs');
  await page.getByRole('button', { name: /Get prompt/i }).click();
  await waitText('Please review this TypeScript code');
  check('prompt get with arguments', true);

  // console
  await page.getByRole('tab', { name: /Console/i }).click();
  await page.getByRole('button', { name: /Send request/i }).click();
  await waitText('ms');
  check('raw console ping', true);

  // history + log
  await page.getByRole('tab', { name: /History/i }).click();
  await waitText('add');
  check('history entries created', (await bodyText()).includes('create_issue'));
  await page.getByRole('tab', { name: /Log/i }).click();
  await waitText('tools/call');
  check('JSON-RPC log populated', true);

  // capabilities dialog
  await page.getByRole('button', { name: /Capabilities/i }).first().click();
  await waitText('SERVER CAPABILITIES');
  check('capability inspector', (await bodyText()).includes('sampling'));
  await page.keyboard.press('Escape');

  // command palette
  await page.keyboard.press('Control+k');
  await waitText('Connect to demo server');
  check('command palette opens', true);
  await page.getByPlaceholder(/Type a tool/i).click();
  await page.keyboard.press('Escape');
  await wait(500);
  if ((await bodyText()).includes('Type a tool, resource')) {
    await page.locator('[data-slot="dialog-close"]').first().click();
    await wait(500);
  }
  check('command palette closes', !(await bodyText()).includes('Type a tool, resource'));

  // theme toggle
  await page.getByRole('button', { name: /light theme/i }).click();
  await wait(300);
  check('light theme applied', await page.evaluate(() => !document.documentElement.classList.contains('dark')));
  await page.getByRole('button', { name: /dark theme/i }).click();

  await page.screenshot({ path: `${ROOT}screenshots/desktop-connected.png` });

  // multi-server tab + stdio via local proxy (enabled)
  await page.getByRole('button', { name: /New server/i }).click();
  await page.getByRole('button', { name: /Connection options/i }).click();
  // transport select -> stdio
  await page.getByLabel(/Transport/i).click();
  await page.getByRole('option', { name: /stdio/i }).click();
  await page.getByLabel(/Proxy URL/).fill('http://localhost:3215');
  await page.getByLabel('stdio command').fill('node');
  await page.getByLabel('stdio arguments').fill('tests/tiny-stdio-server.cjs');
  await page.getByRole('button', { name: /^Connect$/i }).first().click();
  await waitText('Tiny Stdio Server', 15000);
  check('stdio connect through UI (local proxy)', true);
  check('multi-server tabs present', (await bodyText()).includes('Demo MCP Server'));

  // stdio disabled message (plain proxy)
  await page.getByRole('button', { name: /New server/i }).click();
  if (!(await page.getByLabel(/Transport/i).isVisible().catch(() => false))) {
    await page.getByRole('button', { name: /Connection options/i }).click();
  }
  await page.getByLabel(/Transport/i).click();
  await page.getByRole('option', { name: /stdio/i }).click();
  await page.getByLabel(/Proxy URL/).fill('http://localhost:3216');
  await page.getByRole('button', { name: /^Connect$/i }).first().click();
  await waitText('ALLOW_STDIO=1', 15000);
  check('stdio disabled explains self-hosting', true);

  // mobile viewport: inline detail expand/collapse
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
  mobile.on('pageerror', (e) => consoleErrors.push('mobile pageerror: ' + e.message));
  await mobile.goto(BASE, { waitUntil: 'networkidle' });
  // auto-reconnect to demo may restore; otherwise connect manually
  await wait(1500);
  let text = await mobile.evaluate(() => document.body.innerText);
  if (!text.includes('create_issue')) {
    await mobile.getByRole('button', { name: /Try the demo server|Demo/i }).first().click();
    await mobile.waitForFunction(() => document.body.innerText.includes('create_issue'), null, { timeout: 10000 });
  }
  await clickRow(mobile, 'add');
  await mobile.waitForFunction(() => document.body.innerText.includes('Raw JSON'), null, { timeout: 10000 });
  check('mobile inline tool detail expands', true);
  await mobile.screenshot({ path: `${ROOT}screenshots/mobile.png` });
  await mobile.close();
} catch (e) {
  check('E2E completed without exception', false, e.message.split('\n')[0]);
  await page.screenshot({ path: `${ROOT}screenshots/e2e-failure.png` }).catch(() => {});
}

check('zero console/page errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

await browser.close();
preview.kill(); proxyStdio.kill(); proxyPlain.kill();
const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
