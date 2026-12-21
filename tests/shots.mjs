import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
const ROOT = '/home/hatch/workspace/mcp-inspector-react/';
const preview = spawn('npx', ['vite', 'preview', '--port', '4174', '--strictPort'], { cwd: ROOT, stdio: ['ignore','pipe','pipe'] });
for (let i = 0; i < 40; i++) { try { const r = await fetch('http://localhost:4174/mcp-inspector/'); if (r.ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
const browser = await chromium.launch({ executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
await page.goto('http://localhost:4174/mcp-inspector/', { waitUntil: 'networkidle' });
await page.screenshot({ path: ROOT + 'screenshots/desktop-hero.png' });
await page.getByRole('button', { name: /Try the demo server/i }).first().click();
await page.waitForFunction(() => document.body.innerText.includes('create_issue'));
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => [...b.querySelectorAll('span')].some((s) => s.textContent.trim() === 'add'));
  btn.click();
});
await page.waitForTimeout(600);
await page.screenshot({ path: ROOT + 'screenshots/desktop-connected.png' });
await browser.close(); preview.kill();
console.log('shots done');
