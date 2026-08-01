import 'dotenv/config';
import express from 'express';
import { openDatabase } from './lib/db.js';
import { migrate } from './lib/migrate.js';
import { verifyPin } from './lib/pin.js';
import { createSession } from './lib/session.js';
import { productRoutes } from './routes/products.js';

export function createApp(db) {
  const app = express();
  app.set('view engine', 'ejs');
  app.use(express.urlencoded({ extended: false }));

  app.get('/health', (request, response) => response.json({ ok: true }));

  app.use('/products', productRoutes(db));

  app.post('/login', (request, response) => {
    const user = db
      .prepare('SELECT id, pin_hash, pin_salt FROM users WHERE name = ? AND active = 1')
      .get(request.body.name);

    if (!user || !verifyPin(request.body.pin, user.pin_hash, user.pin_salt)) {
      return response.redirect('/login');
    }

    response.cookie('sid', createSession(user.id), { httpOnly: true, sameSite: 'strict' });
    return response.redirect('/products');
  });

  return app;
}

if (import.meta.main) {
  const db = openDatabase(process.env.DB_PATH);
  migrate(db, 'migrations');
  createApp(db).listen(process.env.PORT, () => {
    console.log(`Spaza POS listening on port ${process.env.PORT}`);
  });
}
