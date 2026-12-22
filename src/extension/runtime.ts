/* ============================================================================
 * Chrome extension runtime helpers.
 *
 * The same React app ships as a web page and as a Manifest V3 extension
 * (side panel + full page). Everything extension-specific lives behind
 * these helpers so the shared UI stays identical: in the extension,
 * fetches go directly to the MCP server (host permission instead of
 * CORS + proxy), localhost servers work, and OAuth runs through
 * chrome.identity.launchWebAuthFlow instead of a page redirect.
 * ========================================================================== */

/** True when running inside the Chrome extension (side panel or tab). */
export const isExtension: boolean =
  typeof chrome !== 'undefined' && typeof chrome.runtime?.id === 'string'

/** True in the side panel entry, false in the full-page entry / web. */
export const isSidePanel: boolean =
  isExtension && window.location.pathname.endsWith('/sidepanel.html')

/** Public web version — share links from the extension point here. */
export const WEB_APP_URL = 'https://parthdedaniya.github.io/mcp-inspector/'

/** Match pattern for one origin, e.g. https://example.com/* */
export function originPattern(url: string): string | null {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    return `${u.protocol}//${u.host}/*`
  } catch {
    return null
  }
}

/** Whether host permission for this URL's origin is already granted. */
export async function hasHostPermission(url: string): Promise<boolean> {
  if (!isExtension) return true
  const pattern = originPattern(url)
  if (!pattern) return false
  try {
    return await chrome.permissions.contains({ origins: [pattern] })
  } catch {
    return false
  }
}

/**
 * Ensure host permission for this URL's origin, prompting the user if
 * needed. Must be reached from a user gesture (Connect click) for the
 * prompt to appear. Resolves false when the user declines.
 */
export async function ensureHostPermission(url: string): Promise<boolean> {
  if (!isExtension) return true
  const pattern = originPattern(url)
  if (!pattern) return false
  try {
    if (await chrome.permissions.contains({ origins: [pattern] })) return true
    return await chrome.permissions.request({ origins: [pattern] })
  } catch {
    return false
  }
}

/** OAuth redirect URI registered with authorization servers. */
export function extensionRedirectUri(): string {
  return chrome.identity.getRedirectURL()
}

/**
 * Run the authorization page in Chrome's auth window and resolve with
 * the final redirect URL (carrying ?code&state). Rejects when the user
 * closes the window — callers treat that as a cancelled sign-in.
 */
export function launchAuthFlow(authorizeUrl: string): Promise<string> {
  return new Promise((resolve, reject) => {
    chrome.identity.launchWebAuthFlow({ url: authorizeUrl, interactive: true }, (responseUrl) => {
      const err = chrome.runtime.lastError
      if (err || !responseUrl) {
        reject(new Error(err?.message || 'Sign-in window was closed'))
        return
      }
      resolve(responseUrl)
    })
  })
}

/** Open the full-page UI in a new tab (from the side panel). */
export function openFullPage(): void {
  void chrome.tabs.create({ url: chrome.runtime.getURL('fullpage.html') })
}
