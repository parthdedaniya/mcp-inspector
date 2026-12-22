// Apply the saved theme before first paint (no flash of wrong theme).
// External file because Manifest V3 CSP forbids inline scripts.
try {
  var t = localStorage.getItem('mcp-inspector-theme');
  if (t === 'light') document.documentElement.classList.remove('dark');
} catch (e) {}
