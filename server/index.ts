import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './http/app';

const port = Number(process.env.PORT ?? 3001);
const dist = path.resolve(import.meta.dirname, '../client/dist');
const app = createApp({ staticDir: fs.existsSync(dist) ? dist : undefined });

app.listen(port, '127.0.0.1', () => {
  console.log(`[server] http://127.0.0.1:${port}`);
});
