import { t } from './strings.js';

// A refusal a screen expects and has words for, like a name already taken,
// as opposed to a failure nobody planned for. Screens catch only these, so a
// disk error or a bug reaches the error page instead of posing as a typo.
export class Refusal extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const isRefusal = (error, code) => error instanceof Refusal && (code === undefined || error.code === code);

// The schema's own CHECK and NOT NULL rules also turn away a bad form post,
// and the product, stock and shift forms have always shown those as a 400.
// A read-only or failing disk has a different code and is not one of these.
export const isRefusalOrConstraint = (error) =>
  isRefusal(error) || String(error?.code ?? '').startsWith('SQLITE_CONSTRAINT');

// What a screen shows for one of those. A constraint's own text names tables
// and columns, which means nothing at the counter.
export const refusalMessage = (error) => (isRefusal(error) ? error.message : t('errors.notSaved'));
