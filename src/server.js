import 'dotenv/config';
import express from 'express';
import { openDatabase } from './lib/db.js';
import { migrate } from './lib/migrate.js';

export function createApp() {
  const app = express();
  app.set('view engine', 'ejs');
  app.get('/health', (request, response) => response.json({ ok: true }));
  return app;
}

if (import.meta.main) {
  const db = openDatabase(process.env.DB_PATH);
  migrate(db, 'migrations');
  createApp().listen(process.env.PORT, () => {
    console.log(`Spaza POS listening on port ${process.env.PORT}`);
  });
}
