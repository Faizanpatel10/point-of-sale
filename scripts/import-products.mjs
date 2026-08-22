// npm run import-products -- path/to/products.csv
//
// First load of the catalogue. A barcode already in the shop refuses the
// whole file — this does not change prices.
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { openDatabase } from '../src/lib/db.js';
import { migrate } from '../src/lib/migrate.js';
import { importProducts } from '../src/lib/import-products.js';

const path = process.argv[2];

if (!path) {
  console.error('Usage: npm run import-products -- path/to/products.csv');
  process.exit(1);
}

const db = openDatabase(process.env.DB_PATH);
migrate(db, 'migrations');

try {
  const result = importProducts(db, readFileSync(path, 'utf8'));
  console.log(`Loaded ${result.created} products (${result.barcodes} barcodes).`);
} catch (error) {
  console.error(error.message);
  process.exit(1);
} finally {
  db.close();
}
