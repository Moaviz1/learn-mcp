-- 0002_first_normal_form.sql
--
-- Rule (1NF): every cell holds a single value, and there are no repeating
-- groups such as "product1, product2" in one column.
--
-- What breaks it: staging.flat_sales.extra_products holds lists like
-- 'Portable Lamp, Desk Mat'. A query that groups by product_name treats that
-- whole string as one product, so the report is wrong before anyone reads it.
--
-- The fix: one row per product line. A row may repeat the order and customer
-- details, but no cell repeats a value.

CREATE SCHEMA IF NOT EXISTS sales;

CREATE TABLE sales.sales_1nf (
  org_id         text          NOT NULL,
  order_id       text          NOT NULL,
  line_no        integer       NOT NULL CHECK (line_no > 0),
  order_date     date          NOT NULL,
  customer_name  text          NOT NULL,
  customer_email text          NOT NULL,
  customer_city  text          NOT NULL,
  product_name   text          NOT NULL,
  category_name  text          NOT NULL,
  unit_price     numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  quantity       integer       NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_id, line_no)
);

-- Every clean row already has one value per cell.
INSERT INTO sales.sales_1nf (
  org_id, order_id, line_no, order_date,
  customer_name, customer_email, customer_city,
  product_name, category_name, unit_price, quantity
)
SELECT
  org_id, order_id, line_no, order_date,
  customer_name, customer_email, customer_city,
  product_name, category_name, unit_price, quantity
FROM staging.flat_sales;

-- Expand the cells that hold several products: one new line per product. The
-- spreadsheet never recorded a price for these, which is part of the mess; they
-- are kept at 0.00 so they do not invent revenue.
INSERT INTO sales.sales_1nf (
  org_id, order_id, line_no, order_date,
  customer_name, customer_email, customer_city,
  product_name, category_name, unit_price, quantity
)
SELECT
  f.org_id,
  f.order_id,
  100 + row_number() OVER (PARTITION BY f.org_id, f.order_id ORDER BY extra),
  f.order_date,
  f.customer_name,
  f.customer_email,
  f.customer_city,
  btrim(extra),
  'Uncategorised',
  0.00,
  1
FROM staging.flat_sales f
CROSS JOIN LATERAL regexp_split_to_table(f.extra_products, ',') AS extra
WHERE f.extra_products IS NOT NULL;
