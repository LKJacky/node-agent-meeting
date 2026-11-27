import { copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
copyFileSync(join(root, 'src', 'ui.html'), join(root, 'dist', 'ui.html'));
copyFileSync(join(root, 'src', 'icon.svg'), join(root, 'dist', 'icon.svg'));
