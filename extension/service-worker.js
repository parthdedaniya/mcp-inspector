/* MCP Inspector — MV3 service worker.
 * Deliberately minimal: clicking the toolbar icon opens the side
 * panel. All app logic lives in the panel/full-page React app; no
 * remote code, no background network activity. */

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((err) => console.error('sidePanel behavior failed:', err));
});

// Also set it on every service-worker start, in case the behavior was
// reset (e.g. extension reload during development).
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error('sidePanel behavior failed:', err));
