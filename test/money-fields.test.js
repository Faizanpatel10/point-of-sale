import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const VIEWS = join(import.meta.dirname, '..', 'views');

function everyView(directory = VIEWS) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? everyView(join(directory, entry.name))
      : entry.name.endsWith('.ejs')
        ? [join(directory, entry.name)]
        : []
  );
}

// Fields that hold an amount of money. Quantities, weights, barcodes, names
// and PINs are deliberately not in this list.
const MONEY_NAMES = ['price', 'cost', 'amount'];

function moneyInputs(source) {
  return (source.match(/<input[\s\S]*?\/?>/g) ?? []).filter((tag) => {
    const name = tag.match(/name="([^"]+)"/);
    return name !== null && MONEY_NAMES.includes(name[1]);
  });
}

test('every field that takes money is styled as a money field', () => {
  const offenders = [];

  for (const view of everyView()) {
    const source = readFileSync(view, 'utf8');
    for (const tag of moneyInputs(source)) {
      if (!tag.includes('money-box')) {
        offenders.push(`${view.split('views')[1]}: ${tag.replace(/\s+/g, ' ').slice(0, 90)}`);
      }
    }
  }

  assert.deepEqual(offenders, [], `money fields without the money styling:\n${offenders.join('\n')}`);
});

test('every money field carries the R that marks it', () => {
  // The class alone is not enough: the R is what is seen before anything is
  // read, and it lives in the wrapper rather than the input.
  const offenders = [];

  for (const view of everyView()) {
    const source = readFileSync(view, 'utf8');
    const prefixes = (source.match(/class="money-prefix"/g) ?? []).length;
    // One match per class attribute containing money-box, however many
    // modifiers sit alongside it.
    const boxes = (source.match(/class="[^"]*money-box[^"]*"/g) ?? []).length;
    if (boxes !== prefixes) {
      offenders.push(`${view.split('views')[1]}: ${boxes} money boxes but ${prefixes} R prefixes`);
    }
  }

  assert.deepEqual(offenders, [], offenders.join('\n'));
});

test('a quantity or a weight is not dressed up as money', () => {
  // The cart's quantity box and the scale prompt sit right beside money
  // fields. Giving them an R would undo the whole point.
  for (const view of everyView()) {
    const source = readFileSync(view, 'utf8');
    for (const tag of source.match(/<input[\s\S]*?\/?>/g) ?? []) {
      const name = tag.match(/name="([^"]+)"/)?.[1];
      if (name === 'qty' || name === 'weight' || name === 'entry' || name === 'barcode') {
        assert.ok(!tag.includes('money-box'), `${name} must not look like money: ${tag.slice(0, 70)}`);
      }
    }
  }
});
