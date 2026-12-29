// An explicit list keeps host settings, certificates, test captures and old
// web builds out of both desktop packages. Packager prunes dev dependencies.
const files = [
  'LICENSE', 'package.json', 'assets/icon/icon-512.png', 'src/preload.cjs',
  'src/main/ios/bridge.py', 'src/main/app-pages/xhs-compose.json',
  'dist/renderer/THIRD-PARTY-NOTICES.txt', 'dist/renderer/index.html', 'dist/renderer/index.css', 'dist/renderer/index.js',
  ...['index.html', 'icon.png', 'app.css', 'app.js'].map(name => 'dist/web/public/' + name),
];
const runtime = new Set([...files, 'src/shared', 'src/network', 'src/web', 'src/mcp', 'src/main',
  'src/main/media', 'src/main/ios', 'src/main/app-pages']);
for (const file of files) {
  const segments = file.split('/');
  while (segments.pop() && segments.length) runtime.add(segments.join('/'));
}

export function desktopIgnore(file) {
  const name = file.replaceAll('\\', '/').replace(/^\/+/, '');
  if (!name || name === '.' || runtime.has(name)) return false;
  if (name.split('/').some(part => part.startsWith('.') || part.includes('.local.'))) return true;
  if (name === 'node_modules' || name.startsWith('node_modules/')) return false;
  return !/^src\/(?:main(?:\/(?:media|ios))?|network|shared|web|mcp)\/[\w-]+\.mjs$/.test(name);
}
