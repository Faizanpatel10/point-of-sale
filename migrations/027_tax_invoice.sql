-- A sale over R5,000 needs a full tax invoice naming the buyer. The details
-- are kept on the sale, as typed at the till, rather than on a customer
-- account: most such buyers pay cash and have no account, and a later edit to
-- an account must not change what an issued invoice said.
ALTER TABLE sales ADD COLUMN invoice_name TEXT;
ALTER TABLE sales ADD COLUMN invoice_address TEXT;
ALTER TABLE sales ADD COLUMN invoice_vat_number TEXT;
