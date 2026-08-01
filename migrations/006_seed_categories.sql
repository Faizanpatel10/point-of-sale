-- The shop's category list. Seeded as a migration rather than typed in by
-- hand so that a rebuilt or restored database comes back with the same
-- categories, and products keep pointing at the ids they were given.
--
-- default_markup_pct is left at the table default of 25. Per-category markups
-- are a pricing decision for the owner, not a guess to be made here.
INSERT INTO categories (name) VALUES
  ('Bread'),
  ('Milk & Dairy'),
  ('Cooldrinks'),
  ('Cigarettes'),
  ('Maize & Rice'),
  ('Tinned'),
  ('Sweets & Snacks'),
  ('Fruit & Veg'),
  ('Spices'),
  ('Household');
