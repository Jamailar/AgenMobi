import { writeNotices } from './bundle-notices.mjs';
import { buildRenderer } from './build-renderer.mjs';

const [desktop, browser] = await Promise.all([buildRenderer(), buildRenderer(true)]);
await writeNotices('dist/renderer/THIRD-PARTY-NOTICES.txt', browser, desktop);
