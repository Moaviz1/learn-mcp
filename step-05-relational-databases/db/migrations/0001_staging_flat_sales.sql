-- 0001_staging_flat_sales.sql
--
-- The spreadsheet Stockroom's first customer sent us: a year of sales, one row
-- per order line. The customer's details and the product's details are repeated
-- on every row, a few cells hold more than one product, and one customer shows
-- up with two different cities. That is what a real export looks like.
--
-- The next three migrations take this table through 1NF, 2NF and 3NF. This file
-- creates the raw copy and loads the demo company's data. The demo company is
-- org_id = 'demo'; scripts/seed-company.mjs copies it into a signed-in
-- company's org_id so the tools have data to answer from.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
  org_id          text          NOT NULL,
  order_id        text          NOT NULL,
  line_no         integer       NOT NULL CHECK (line_no > 0),
  order_date      date          NOT NULL,
  customer_name   text          NOT NULL,
  customer_email  text          NOT NULL,
  customer_city   text          NOT NULL,
  product_name    text          NOT NULL,
  category_name   text          NOT NULL,
  unit_price      numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  quantity        integer       NOT NULL CHECK (quantity > 0),
  -- Several products in one cell, the classic 1NF violation. NULL when clean.
  extra_products  text,
  PRIMARY KEY (org_id, order_id, line_no)
);

COMMENT ON TABLE staging.flat_sales IS
  'Raw spreadsheet import. Deliberately unnormalized: see migrations 0002-0004.';

-- One year of orders for the demo company. 12 orders a month, one to two lines
-- each, eight customers and ten products, so every report has something to
-- show. The arithmetic is deterministic: the same database gets the same rows.
WITH month_list AS (
  SELECT (date '2025-12-01' + make_interval(months => i))::date AS month_start,
         i
  FROM generate_series(0, 11) AS i
),
customer_list(name, email, city) AS (
  VALUES
    ('Ayesha Khan',    'ayesha.khan@northwind.pk',     'Karachi'),
    ('Bilal Ahmed',    'bilal.ahmed@harbourmart.pk',   'Lahore'),
    ('Chen Wei',       'chen.wei@eastwind.cn',         'Shanghai'),
    ('Daniel Okafor',  'daniel.okafor@lagosmart.ng',   'Lagos'),
    ('Elif Yilmaz',    'elif.yilmaz@bosphorus.tr',     'Istanbul'),
    ('Farah Siddiqui', 'farah.siddiqui@dubaitrade.ae', 'Dubai'),
    ('Gita Sharma',    'gita.sharma@delhibazaar.in',   'Delhi'),
    ('Hassan Ali',     'hassan.ali@karachifoods.pk',   'Karachi')
),
product_list(name, category, price) AS (
  VALUES
    ('A4 Notebook',    'Stationery',  4.50),
    ('Gel Pen Pack',   'Stationery',  6.00),
    ('Desk Lamp',      'Lighting',   24.00),
    ('Portable Lamp',  'Lighting',   18.00),
    ('Desk Mat',       'Office',     15.00),
    ('Monitor Stand',  'Office',     32.00),
    ('Wireless Mouse', 'Electronics', 21.00),
    ('USB-C Cable',    'Electronics', 9.50),
    ('Coffee Mug',     'Kitchen',     7.25),
    ('Water Bottle',   'Kitchen',    12.00)
)
INSERT INTO staging.flat_sales (
  org_id, order_id, line_no, order_date,
  customer_name, customer_email, customer_city,
  product_name, category_name, unit_price, quantity, extra_products
)
SELECT
  'demo',
  'ORD-' || to_char(m.month_start, 'YYYYMM') || '-' || lpad(o::text, 3, '0'),
  l.line_no,
  m.month_start + ((o * 2 + l.line_no) % 25),
  c.name,
  c.email,
  c.city,
  p.name,
  p.category,
  p.price,
  CASE WHEN l.line_no = 1 THEN 1 + (o % 4) ELSE 1 END,
  NULL
FROM month_list m
CROSS JOIN generate_series(1, 12) AS o
CROSS JOIN LATERAL (VALUES (1), (2)) AS l(line_no)
CROSS JOIN LATERAL (
  SELECT * FROM customer_list OFFSET ((o + m.i) % 8) LIMIT 1
) c
CROSS JOIN LATERAL (
  SELECT * FROM product_list OFFSET ((o * 3 + m.i * 2 + l.line_no) % 10) LIMIT 1
) p
-- Most orders have one line; every third order has a second one.
WHERE l.line_no = 1 OR o % 3 = 0;

-- Now the three things the spreadsheet gets wrong, planted where the migration
-- can point at them. In the normalized schema each fact has exactly one home.

-- 1. The same person, two cities. Which one is true? The sheet cannot say.
UPDATE staging.flat_sales
SET customer_city = 'Lahore'
WHERE org_id = 'demo'
  AND customer_email = 'ayesha.khan@northwind.pk'
  AND order_id = (
    SELECT min(order_id) FROM staging.flat_sales
    WHERE org_id = 'demo' AND customer_email = 'ayesha.khan@northwind.pk'
  );

-- 2. The same product, two prices. The catalogue price went up in June, but the
--    older rows still carry the old one. Both are correct per row, which is
--    exactly why the rules of normalization matter.
UPDATE staging.flat_sales
SET unit_price = 5.25
WHERE org_id = 'demo'
  AND product_name = 'A4 Notebook'
  AND order_date >= date '2026-06-01';

-- 3. Several products in one cell. A report that groups by product_name will
--    see "Portable Lamp, Desk Mat" as a product of its own.
UPDATE staging.flat_sales
SET extra_products = 'Portable Lamp, Desk Mat'
WHERE org_id = 'demo'
  AND order_id = (SELECT min(order_id) FROM staging.flat_sales WHERE org_id = 'demo')
  AND line_no = 1;

CREATE INDEX IF NOT EXISTS flat_sales_org_date
  ON staging.flat_sales (org_id, order_date);
CREATE INDEX IF NOT EXISTS flat_sales_org_customer
  ON staging.flat_sales (org_id, customer_email);
