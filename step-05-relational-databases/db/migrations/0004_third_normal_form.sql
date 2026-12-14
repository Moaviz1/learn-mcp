-- 0004_third_normal_form.sql
--
-- Rule (3NF): no non-key column depends on another non-key column. Each fact
-- lives in the one table that describes it.
--
-- What breaks it:
--   orders.customer_city depends on customer_email, not on the order. The
--   customer's city is a fact about the customer, repeated on every order.
--   order_lines.category_name depends on product_name. A product's category is
--   a fact about the product, repeated on every line.
--
-- The fix: customers, categories and products get their own tables, and orders
-- and order_items point at them by id.

CREATE SCHEMA IF NOT EXISTS sales;

-- The customer, once. The two-city row is resolved by keeping the most recent
-- spelling, which is the best the source data allows; the tools can show the
-- old disagreement from staging.flat_sales with compare_designs.
CREATE TABLE sales.customers (
  org_id      text NOT NULL,
  customer_id text NOT NULL,
  name        text NOT NULL,
  email       text NOT NULL,
  city        text NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

INSERT INTO sales.customers (org_id, customer_id, name, email, city)
SELECT DISTINCT ON (org_id, customer_email)
  org_id,
  'cust_' || substr(md5(customer_email), 1, 12),
  customer_name,
  customer_email,
  customer_city
FROM sales.orders
ORDER BY org_id, customer_email, ordered_at DESC;

-- A category is its name and an id. Nothing about a product belongs here.
CREATE TABLE sales.categories (
  org_id      text NOT NULL,
  category_id text NOT NULL,
  name        text NOT NULL,
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

INSERT INTO sales.categories (org_id, category_id, name)
SELECT DISTINCT
  org_id,
  'cat_' || substr(md5(category_name), 1, 12),
  category_name
FROM sales.order_lines;

-- The product, once, with its category by id. list_price is the catalogue
-- price today; the price actually charged is kept on each order line.
CREATE TABLE sales.products (
  org_id      text          NOT NULL,
  product_id  text          NOT NULL,
  name        text          NOT NULL,
  category_id text          NOT NULL,
  list_price  numeric(10,2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES sales.categories (org_id, category_id)
);

INSERT INTO sales.products (org_id, product_id, name, category_id, list_price)
SELECT DISTINCT ON (org_id, product_name)
  org_id,
  'prod_' || substr(md5(product_name), 1, 12),
  product_name,
  'cat_' || substr(md5(category_name), 1, 12),
  -- The most recent price the product sold at becomes today's catalogue price.
  unit_price
FROM sales.order_lines
ORDER BY org_id, product_name, order_id DESC, line_no DESC;

-- Orders keep the customer by id and drop the copied details.
ALTER TABLE sales.orders ADD COLUMN customer_id text;
UPDATE sales.orders
SET customer_id = 'cust_' || substr(md5(customer_email), 1, 12);
ALTER TABLE sales.orders ALTER COLUMN customer_id SET NOT NULL;
ALTER TABLE sales.orders
  ADD CONSTRAINT orders_customer_fk
  FOREIGN KEY (org_id, customer_id) REFERENCES sales.customers (org_id, customer_id);
ALTER TABLE sales.orders
  DROP COLUMN customer_name,
  DROP COLUMN customer_email,
  DROP COLUMN customer_city;

-- The line, with the product by id. unit_price stays here on purpose: it is
-- the price at the time of sale, and it must not change when the catalogue
-- price changes. That is the copy we keep on purpose (book lesson 19.5).
CREATE TABLE sales.order_items (
  org_id     text          NOT NULL,
  order_id   text          NOT NULL,
  line_no    integer       NOT NULL CHECK (line_no > 0),
  product_id text          NOT NULL,
  quantity   integer       NOT NULL CHECK (quantity > 0),
  unit_price numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, line_no),
  FOREIGN KEY (org_id, order_id) REFERENCES sales.orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES sales.products (org_id, product_id)
);

INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
SELECT
  org_id,
  order_id,
  line_no,
  'prod_' || substr(md5(product_name), 1, 12),
  quantity,
  unit_price
FROM sales.order_lines;

DROP TABLE sales.order_lines;

-- Indexes the reports use. Every one starts with org_id, because every query
-- is scoped to one company.
CREATE INDEX IF NOT EXISTS orders_by_date
  ON sales.orders (org_id, ordered_at);
CREATE INDEX IF NOT EXISTS order_items_by_product
  ON sales.order_items (org_id, product_id);
CREATE INDEX IF NOT EXISTS products_by_category
  ON sales.products (org_id, category_id);
