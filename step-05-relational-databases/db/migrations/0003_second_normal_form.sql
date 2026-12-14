-- 0003_second_normal_form.sql
--
-- Rule (2NF): in a table with a composite key, every other column depends on
-- the whole key, not just part of it.
--
-- What breaks it: sales_1nf's key is (org_id, order_id, line_no), but
-- customer_name, customer_email and customer_city depend only on the order.
-- They are repeated on every line of the same order, and the second copy is a
-- place for the two to disagree.
--
-- The fix: split order facts from line facts.
--   sales.orders      one row per order, with the customer's details
--   sales.order_lines one row per product line, pointing at its order

CREATE TABLE sales.orders (
  org_id         text NOT NULL,
  order_id       text NOT NULL,
  ordered_at     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

-- One order has one customer. DISTINCT ON keeps one row per order; ordering by
-- date descending picks the most recent copy when the spreadsheet disagreed
-- with itself (the two-city customer). Migration 0004 stores the customer once.
INSERT INTO sales.orders (org_id, order_id, ordered_at, customer_name, customer_email, customer_city)
SELECT DISTINCT ON (org_id, order_id)
  org_id, order_id, order_date, customer_name, customer_email, customer_city
FROM sales.sales_1nf
ORDER BY org_id, order_id, order_date DESC;

CREATE TABLE sales.order_lines (
  org_id        text          NOT NULL,
  order_id      text          NOT NULL,
  line_no       integer       NOT NULL CHECK (line_no > 0),
  product_name  text          NOT NULL,
  category_name text          NOT NULL,
  unit_price    numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  quantity      integer       NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_id, line_no),
  -- The company is part of the key on both sides, so a line can never point at
  -- another company's order (book lesson 19.7).
  FOREIGN KEY (org_id, order_id) REFERENCES sales.orders (org_id, order_id)
);

INSERT INTO sales.order_lines (
  org_id, order_id, line_no, product_name, category_name, unit_price, quantity
)
SELECT org_id, order_id, line_no, product_name, category_name, unit_price, quantity
FROM sales.sales_1nf;

-- The 1NF table has done its job; keeping it would leave two copies of the
-- same facts to drift apart.
DROP TABLE sales.sales_1nf;
