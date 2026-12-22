export const rendererFontFiles = [
  'fonts/Inter-400.ttf', 'fonts/Inter-500.ttf', 'fonts/Inter-600.ttf', 'fonts/GeistMono-400.ttf',
];

// Share the same offline entry points between the desktop service and its UI fixtures.
export const rendererAssets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  ...Object.fromEntries([
    'mcp-clients.js', 'conversion-status.js', 'queue-view.js', 'text-booklist.js', 'themed-booklists.js', 'library-tools.js', 'webdav-plan.js',
    'theme-init.js', 'confirm-dialog.js', 'reader.js', 'pdf-reader.js', 'tts.js', 'floating.js', 'app.js', 'ui-controls.js', 'library.js', 'library-watch.js', 'library-health.js', 'library-fulltext.js', 'notes.js', 'stats.js', 'backup.js', 'opds.js', 'transfer.js', 'conversion.js', 'corpus.js', 'ai.js', 'ai-local.js', 'calibreno-handoff.js', 'webdav.js',
  ].map(file => ['/' + file, [file, 'text/javascript; charset=utf-8']])),
  ...Object.fromEntries(rendererFontFiles.map(file => ['/' + file, [file, 'font/ttf']])),
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/theme.css': ['theme.css', 'text/css; charset=utf-8'],
  '/motion.css': ['motion.css', 'text/css; charset=utf-8'],
  '/shell.css': ['shell.css', 'text/css; charset=utf-8'],
  '/booklists.css': ['booklists.css', 'text/css; charset=utf-8'],
  '/settings.css': ['settings.css', 'text/css; charset=utf-8'],
  '/reader.css': ['reader.css', 'text/css; charset=utf-8'],
  '/float.css': ['float.css', 'text/css; charset=utf-8'],
  '/icons.svg': ['icons.svg', 'image/svg+xml'],
  '/icons-LICENSE.txt': ['icons-LICENSE.txt', 'text/plain; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
  '/brand-logo.svg': ['brand-logo.svg', 'image/svg+xml'],
};
