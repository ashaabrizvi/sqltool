/* Built-in samples, one set per dialect family. Synthetic names only
   (orders, customers, accounts, order_items, payments). Each pair mixes
   cosmetic edits with, where stated, real logic changes. */
var SAMPLES = {
  postgres: [
    { name: 'Query: formatting only', a:
"-- monthly revenue per customer\nselect c.customer_id, sum(o.amount) as revenue\nfrom customers c inner join orders o on o.customer_id = c.customer_id\nwhere o.status = 'shipped' and o.amount > 0\ngroup by c.customer_id\norder by revenue desc;",
      b:
"SELECT C.CUSTOMER_ID,\n       SUM(O.AMOUNT) AS REVENUE   /* total */\n  FROM CUSTOMERS C\n  JOIN ORDERS O ON O.CUSTOMER_ID = C.CUSTOMER_ID\n WHERE O.AMOUNT > 0\n   AND O.STATUS = 'shipped'\n GROUP BY C.CUSTOMER_ID\n ORDER BY REVENUE DESC" },
    { name: 'View: logic change', a:
"CREATE OR REPLACE VIEW active_accounts AS\nSELECT a.account_id, a.owner_name, a.balance\nFROM accounts a\nLEFT JOIN customers c ON c.customer_id = a.customer_id\nWHERE a.closed_at IS NULL\nUNION\nSELECT account_id, owner_name, balance FROM archived_accounts WHERE reopened;",
      b:
"CREATE OR REPLACE VIEW active_accounts AS\nSELECT a.account_id, UPPER(a.owner_name) AS owner_name, a.balance\nFROM accounts a\nINNER JOIN customers c ON c.customer_id = a.customer_id\nWHERE a.closed_at IS NULL AND a.balance >= 0\nUNION ALL\nSELECT account_id, owner_name, balance FROM archived_accounts WHERE reopened;" },
    { name: 'DDL: table and index', a:
"CREATE TABLE orders (\n  order_id    bigint PRIMARY KEY,\n  customer_id bigint NOT NULL REFERENCES customers (customer_id),\n  amount      numeric(12,2) NOT NULL DEFAULT 0,\n  note        varchar(200),\n  created_at  timestamptz NOT NULL DEFAULT now()\n);\nCREATE INDEX orders_customer_idx ON orders (customer_id);",
      b:
"create table orders (\n  order_id    bigint primary key,\n  customer_id bigint references customers (customer_id),\n  amount      numeric(10,2) not null default 0,\n  note        varchar(100),\n  created_at  timestamp not null default now()\n);\ncreate index orders_customer_idx on orders (customer_id, created_at);" },
    { name: 'Function: PL/pgSQL', a:
"CREATE OR REPLACE FUNCTION order_total(p_order_id bigint)\nRETURNS numeric\nLANGUAGE plpgsql\nAS $$\nDECLARE\n  v_total numeric := 0;\nBEGIN\n  SELECT COALESCE(SUM(quantity * unit_price), 0) INTO v_total\n  FROM order_items WHERE order_id = p_order_id;\n  IF v_total > 1000 THEN\n    v_total := v_total * 0.95;\n  END IF;\n  RETURN v_total;\nEND;\n$$;",
      b:
"CREATE OR REPLACE FUNCTION order_total(p_order_id bigint)\nRETURNS numeric\nLANGUAGE plpgsql\nAS $$\nDECLARE\n  v_total numeric := 0;\nBEGIN\n  select coalesce(sum(quantity * unit_price), 0) into v_total\n    from order_items\n   where order_id = p_order_id;\n  IF v_total >= 1000 THEN\n    v_total := round(v_total * 0.95, 2);\n  END IF;\n  RETURN v_total;\nEND;\n$$;" },
    { name: 'Procedure: transaction and exception', a:
"CREATE PROCEDURE close_account(p_account_id bigint)\nLANGUAGE plpgsql\nAS $$\nBEGIN\n  UPDATE accounts SET closed_at = now() WHERE account_id = p_account_id;\n  DELETE FROM payments WHERE account_id = p_account_id AND status = 'pending';\n  COMMIT;\nEXCEPTION\n  WHEN others THEN\n    RAISE NOTICE 'close failed for %', p_account_id;\nEND;\n$$;",
      b:
"CREATE PROCEDURE close_account(p_account_id bigint)\nLANGUAGE plpgsql\nAS $$\nBEGIN\n  UPDATE accounts SET closed_at = now() WHERE account_id = p_account_id;\n  DELETE FROM payments WHERE account_id = p_account_id;\n  COMMIT;\nEXCEPTION\n  WHEN others THEN\n    RAISE;\nEND;\n$$;" }
  ],
  oracle: [
    { name: 'Query: formatting only', a:
"select c.customer_id, sum(o.amount) revenue\nfrom customers c\ninner join orders o on o.customer_id = c.customer_id\nwhere o.status = 'SHIPPED' and o.amount > 0\ngroup by c.customer_id",
      b:
"SELECT C.CUSTOMER_ID, SUM(O.AMOUNT) REVENUE -- per customer\nFROM CUSTOMERS C\nJOIN ORDERS O ON O.CUSTOMER_ID = C.CUSTOMER_ID\nWHERE O.AMOUNT > 0 AND O.STATUS = 'SHIPPED'\nGROUP BY C.CUSTOMER_ID" },
    { name: 'View: logic change', a:
"CREATE OR REPLACE VIEW recent_orders AS\nSELECT o.order_id, o.customer_id, NVL(o.discount, 0) AS discount\nFROM orders o\nWHERE o.created_at > SYSDATE - 30\nAND ROWNUM <= 100",
      b:
"CREATE OR REPLACE VIEW recent_orders AS\nSELECT /*+ INDEX(o orders_created_idx) */ o.order_id, o.customer_id, NVL(o.discount, 1) AS discount\nFROM orders o\nWHERE o.created_at >= TRUNC(SYSDATE) - 30\nAND ROWNUM <= 50" },
    { name: 'DDL: table and grant', a:
"CREATE TABLE accounts (\n  account_id NUMBER(10) PRIMARY KEY,\n  owner_name VARCHAR2(100) NOT NULL,\n  balance NUMBER(12,2) DEFAULT 0,\n  CONSTRAINT accounts_balance_ck CHECK (balance >= 0)\n);\nGRANT SELECT ON accounts TO reporting_role;",
      b:
"CREATE TABLE accounts (\n  account_id NUMBER(10) PRIMARY KEY,\n  owner_name VARCHAR2(100) NOT NULL,\n  balance NUMBER(12,2) DEFAULT 0,\n  CONSTRAINT accounts_balance_ck CHECK (balance > 0)\n);\nGRANT SELECT, UPDATE ON accounts TO reporting_role;" },
    { name: 'Function: PL/SQL', a:
"CREATE OR REPLACE FUNCTION customer_tier(p_customer_id IN NUMBER) RETURN VARCHAR2 IS\n  v_total NUMBER := 0;\nBEGIN\n  SELECT NVL(SUM(amount), 0) INTO v_total FROM orders WHERE customer_id = p_customer_id;\n  IF v_total > 10000 THEN\n    RETURN 'GOLD';\n  ELSIF v_total > 1000 THEN\n    RETURN 'SILVER';\n  END IF;\n  RETURN 'BRONZE';\nEND customer_tier;\n/",
      b:
"create or replace function customer_tier(p_customer_id in number) return varchar2 is\n  v_total number := 0;\nbegin\n  select nvl(sum(amount), 0) into v_total from orders where customer_id = p_customer_id;\n  if v_total > 10000 then\n    return 'GOLD';\n  elsif v_total > 1000 then\n    return 'Silver';\n  end if;\n  return 'BRONZE';\nend customer_tier;\n/" },
    { name: 'Procedure: exception and dynamic SQL', a:
"CREATE OR REPLACE PROCEDURE archive_orders(p_days IN NUMBER) IS\nBEGIN\n  INSERT INTO orders_archive SELECT * FROM orders WHERE created_at < SYSDATE - p_days;\n  DELETE FROM orders WHERE created_at < SYSDATE - p_days;\n  COMMIT;\nEXCEPTION\n  WHEN OTHERS THEN\n    ROLLBACK;\n    RAISE;\nEND archive_orders;\n/",
      b:
"CREATE OR REPLACE PROCEDURE archive_orders(p_days IN NUMBER) AUTHID CURRENT_USER IS\nBEGIN\n  EXECUTE IMMEDIATE 'INSERT INTO orders_archive SELECT * FROM orders WHERE created_at < SYSDATE - :1' USING p_days;\n  DELETE FROM orders WHERE created_at < SYSDATE - p_days;\n  COMMIT;\nEXCEPTION\n  WHEN OTHERS THEN\n    ROLLBACK;\nEND archive_orders;\n/" }
  ],
  mysql: [
    { name: 'Query: formatting only', a:
"select c.customer_id, sum(o.amount) as revenue\nfrom customers c inner join orders o on o.customer_id = c.customer_id\nwhere o.status = 'shipped' and o.amount > 0\ngroup by c.customer_id",
      b:
"SELECT c.customer_id,\n       SUM(o.amount) AS revenue  # per customer\nFROM customers c\nJOIN orders o ON o.customer_id = c.customer_id\nWHERE o.amount > 0\n  AND o.status = 'shipped'\nGROUP BY c.customer_id;" },
    { name: 'View: logic change', a:
"CREATE OR REPLACE VIEW customer_orders AS\nSELECT c.customer_id, c.email, COUNT(o.order_id) AS order_count\nFROM customers c LEFT JOIN orders o ON o.customer_id = c.customer_id\nGROUP BY c.customer_id, c.email\nORDER BY order_count DESC\nLIMIT 100;",
      b:
"CREATE OR REPLACE VIEW customer_orders AS\nSELECT c.customer_id, LOWER(c.email) AS email, COUNT(DISTINCT o.order_id) AS order_count\nFROM customers c LEFT JOIN orders o ON o.customer_id = c.customer_id\nGROUP BY c.email, c.customer_id\nORDER BY order_count DESC\nLIMIT 10;" },
    { name: 'DDL: table and index', a:
"CREATE TABLE `orders` (\n  `order_id` BIGINT NOT NULL AUTO_INCREMENT,\n  `customer_id` BIGINT NOT NULL,\n  `amount` DECIMAL(12,2) NOT NULL DEFAULT 0.00,\n  `status` VARCHAR(20) NOT NULL DEFAULT 'new',\n  PRIMARY KEY (`order_id`),\n  KEY `idx_customer` (`customer_id`)\n) ENGINE=InnoDB;",
      b:
"CREATE TABLE `orders` (\n  `order_id` BIGINT NOT NULL AUTO_INCREMENT,\n  `customer_id` BIGINT NOT NULL,\n  `amount` DECIMAL(12,2) NOT NULL DEFAULT 0.00,\n  `status` VARCHAR(10) NULL DEFAULT 'NEW',\n  PRIMARY KEY (`order_id`),\n  UNIQUE KEY `idx_customer` (`customer_id`)\n) ENGINE=InnoDB;" },
    { name: 'Function: stored function', a:
"DELIMITER //\nCREATE FUNCTION order_tax(p_amount DECIMAL(12,2)) RETURNS DECIMAL(12,2)\nDETERMINISTIC\nBEGIN\n  DECLARE v_tax DECIMAL(12,2);\n  SET v_tax = ROUND(p_amount * 0.2, 2);\n  RETURN v_tax;\nEND //\nDELIMITER ;",
      b:
"DELIMITER //\nCREATE FUNCTION order_tax(p_amount DECIMAL(12,2)) RETURNS DECIMAL(12,2)\nDETERMINISTIC\nBEGIN\n  DECLARE v_tax DECIMAL(12,2);\n  SET v_tax = TRUNCATE(p_amount * 0.2, 2);\n  RETURN v_tax;\nEND //\nDELIMITER ;" },
    { name: 'Procedure: handler and transaction', a:
"DELIMITER $$\nCREATE PROCEDURE close_account(IN p_account_id BIGINT)\nBEGIN\n  DECLARE EXIT HANDLER FOR SQLEXCEPTION\n  BEGIN\n    ROLLBACK;\n  END;\n  START TRANSACTION;\n  UPDATE accounts SET closed_at = NOW() WHERE account_id = p_account_id;\n  DELETE FROM payments WHERE account_id = p_account_id AND status = 'pending';\n  COMMIT;\nEND $$\nDELIMITER ;",
      b:
"DELIMITER $$\nCREATE PROCEDURE close_account(IN p_account_id BIGINT)\nBEGIN\n  START TRANSACTION;\n  UPDATE accounts SET closed_at = NOW() WHERE account_id = p_account_id;\n  DELETE FROM payments WHERE account_id = p_account_id AND status = 'pending';\n  COMMIT;\nEND $$\nDELIMITER ;" }
  ],
  snowflake: [
    { name: 'Query: formatting only', a:
"select c.customer_id, sum(o.amount) as revenue\nfrom customers c inner join orders o on o.customer_id = c.customer_id\nwhere o.status = 'shipped' and o.amount > 0\ngroup by c.customer_id",
      b:
"SELECT C.CUSTOMER_ID, SUM(O.AMOUNT) AS REVENUE\nFROM CUSTOMERS C\nJOIN ORDERS O ON O.CUSTOMER_ID = C.CUSTOMER_ID // join\nWHERE O.AMOUNT > 0 AND O.STATUS = 'shipped'\nGROUP BY C.CUSTOMER_ID;" },
    { name: 'View: logic change', a:
"CREATE OR REPLACE VIEW latest_orders AS\nSELECT order_id, customer_id, amount, created_at\nFROM orders\nQUALIFY ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY created_at DESC) = 1;",
      b:
"CREATE OR REPLACE SECURE VIEW latest_orders AS\nSELECT order_id, customer_id, amount::NUMBER(10,0) AS amount, created_at\nFROM orders\nQUALIFY ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY created_at ASC) = 1;" },
    { name: 'DDL: table', a:
"CREATE TABLE accounts (\n  account_id NUMBER(38,0) NOT NULL,\n  owner_name VARCHAR(100),\n  balance NUMBER(12,2) DEFAULT 0,\n  opened_at TIMESTAMP_NTZ\n);",
      b:
"create table accounts (\n  account_id number(38,0) not null,\n  owner_name varchar(100) not null,\n  balance number(12,2) default 0,\n  opened_at timestamp_ltz\n);" },
    { name: 'Function: SQL UDF', a:
"CREATE OR REPLACE FUNCTION net_amount(amount NUMBER, discount NUMBER)\nRETURNS NUMBER\nAS\n$$\n  amount - COALESCE(discount, 0)\n$$;",
      b:
"CREATE OR REPLACE FUNCTION net_amount(amount NUMBER, discount NUMBER)\nRETURNS NUMBER\nAS\n$$\n  amount - discount\n$$;" },
    { name: 'Procedure: Snowflake Scripting', a:
"CREATE OR REPLACE PROCEDURE purge_payments(days NUMBER)\nRETURNS VARCHAR\nLANGUAGE SQL\nAS\n$$\nBEGIN\n  DELETE FROM payments WHERE created_at < DATEADD(day, -days, CURRENT_DATE());\n  RETURN 'done';\nEXCEPTION\n  WHEN OTHER THEN\n    RETURN 'failed';\nEND;\n$$;",
      b:
"CREATE OR REPLACE PROCEDURE purge_payments(days NUMBER)\nRETURNS VARCHAR\nLANGUAGE SQL\nEXECUTE AS CALLER\nAS\n$$\nBEGIN\n  DELETE FROM payments WHERE created_at <= DATEADD(day, -days, CURRENT_DATE());\n  RETURN 'done';\nEND;\n$$;" }
  ],
  tsql: [
    { name: 'Query: formatting only', a:
"select c.customer_id, sum(o.amount) as revenue\nfrom dbo.customers c inner join dbo.orders o on o.customer_id = c.customer_id\nwhere o.status = 'shipped' and o.amount > 0\ngroup by c.customer_id",
      b:
"SELECT [c].[customer_id], SUM(o.amount) AS revenue\nFROM dbo.customers AS c\nJOIN dbo.orders AS o ON o.customer_id = c.customer_id\nWHERE o.amount > 0 AND o.status = 'shipped'\nGROUP BY c.customer_id;" },
    { name: 'View: logic change', a:
"CREATE VIEW dbo.top_customers AS\nSELECT TOP (100) c.customer_id, c.email, ISNULL(SUM(o.amount), 0) AS revenue\nFROM dbo.customers c\nLEFT JOIN dbo.orders o ON o.customer_id = c.customer_id\nGROUP BY c.customer_id, c.email\nGO",
      b:
"CREATE VIEW dbo.top_customers WITH SCHEMABINDING AS\nSELECT TOP (10) c.customer_id, c.email, ISNULL(SUM(o.amount), 0) AS revenue\nFROM dbo.customers c WITH (NOLOCK)\nLEFT JOIN dbo.orders o ON o.customer_id = c.customer_id\nGROUP BY c.customer_id, c.email\nGO" },
    { name: 'DDL: table and index', a:
"CREATE TABLE dbo.payments (\n  payment_id INT IDENTITY(1,1) PRIMARY KEY,\n  account_id INT NOT NULL,\n  amount DECIMAL(12,2) NOT NULL,\n  memo NVARCHAR(200) NULL\n);\nGO\nCREATE NONCLUSTERED INDEX ix_payments_account ON dbo.payments (account_id);\nGO",
      b:
"CREATE TABLE dbo.payments (\n  payment_id INT IDENTITY(1,1) PRIMARY KEY,\n  account_id INT NOT NULL,\n  amount DECIMAL(12,2) NOT NULL,\n  memo VARCHAR(200) NULL\n);\nGO\nCREATE NONCLUSTERED INDEX ix_payments_account ON dbo.payments (account_id) INCLUDE (amount);\nGO" },
    { name: 'Function: scalar function', a:
"CREATE FUNCTION dbo.order_total (@order_id INT)\nRETURNS DECIMAL(12,2)\nAS\nBEGIN\n  DECLARE @total DECIMAL(12,2);\n  SELECT @total = SUM(quantity * unit_price) FROM dbo.order_items WHERE order_id = @order_id;\n  RETURN ISNULL(@total, 0);\nEND\nGO",
      b:
"CREATE FUNCTION dbo.order_total (@order_id INT)\nRETURNS DECIMAL(12,2)\nAS\nBEGIN\n  DECLARE @total DECIMAL(12,2);\n  SELECT @total = SUM(quantity * unit_price) FROM dbo.order_items WHERE order_id = @order_id;\n  RETURN @total;\nEND\nGO" },
    { name: 'Procedure: TRY CATCH and transaction', a:
"CREATE PROCEDURE dbo.close_account @account_id INT\nAS\nBEGIN\n  SET NOCOUNT ON;\n  BEGIN TRY\n    BEGIN TRANSACTION;\n    UPDATE dbo.accounts SET closed_at = SYSUTCDATETIME() WHERE account_id = @account_id;\n    DELETE FROM dbo.payments WHERE account_id = @account_id AND status = 'pending';\n    COMMIT TRANSACTION;\n  END TRY\n  BEGIN CATCH\n    ROLLBACK TRANSACTION;\n    THROW;\n  END CATCH\nEND\nGO",
      b:
"CREATE PROCEDURE dbo.close_account @account_id INT\nWITH EXECUTE AS OWNER\nAS\nBEGIN\n  SET NOCOUNT ON;\n  BEGIN TRY\n    BEGIN TRANSACTION;\n    UPDATE dbo.accounts SET closed_at = GETDATE() WHERE account_id = @account_id;\n    DELETE FROM dbo.payments WHERE account_id = @account_id AND status = 'pending';\n    COMMIT TRANSACTION;\n  END TRY\n  BEGIN CATCH\n    ROLLBACK TRANSACTION;\n  END CATCH\nEND\nGO" }
  ],
  bigquery: [
    { name: 'Query: formatting only', a:
"select c.customer_id, sum(o.amount) as revenue\nfrom `shop.customers` c inner join `shop.orders` o on o.customer_id = c.customer_id\nwhere o.status = 'shipped' and o.amount > 0\ngroup by c.customer_id",
      b:
"SELECT c.customer_id, SUM(o.amount) AS revenue  # per customer\nFROM `shop.customers` AS c\nJOIN `shop.orders` AS o ON o.customer_id = c.customer_id\nWHERE o.amount > 0\n  AND o.status = 'shipped'\nGROUP BY c.customer_id" },
    { name: 'View: logic change', a:
"CREATE OR REPLACE VIEW shop.daily_revenue AS\nSELECT DATE(created_at) AS day, SUM(amount) AS revenue\nFROM shop.orders\nWHERE status != 'cancelled'\nGROUP BY day",
      b:
"CREATE OR REPLACE VIEW shop.daily_revenue AS\nSELECT DATE(created_at, 'Europe/London') AS day, SUM(SAFE_CAST(amount AS NUMERIC)) AS revenue\nFROM shop.orders\nWHERE status != 'cancelled'\nGROUP BY day" },
    { name: 'DDL: table', a:
"CREATE TABLE shop.accounts (\n  account_id INT64 NOT NULL,\n  owner_name STRING,\n  balance NUMERIC,\n  opened_at TIMESTAMP\n)\nPARTITION BY DATE(opened_at);",
      b:
"CREATE TABLE shop.accounts (\n  account_id INT64 NOT NULL,\n  owner_name STRING,\n  balance FLOAT64,\n  opened_at TIMESTAMP\n)\nPARTITION BY DATE(opened_at)\nCLUSTER BY account_id;" },
    { name: 'Function: SQL UDF', a:
"CREATE TEMP FUNCTION net_amount(amount NUMERIC, discount NUMERIC) AS (\n  amount - IFNULL(discount, 0)\n);",
      b:
"create temp function net_amount(amount NUMERIC, discount NUMERIC) as (\n  amount - ifnull(discount, 0)\n);" },
    { name: 'Procedure: scripting', a:
"CREATE OR REPLACE PROCEDURE shop.purge_orders(days INT64)\nBEGIN\n  DECLARE cutoff DATE DEFAULT DATE_SUB(CURRENT_DATE(), INTERVAL days DAY);\n  DELETE FROM shop.orders WHERE DATE(created_at) < cutoff;\nEND;",
      b:
"CREATE OR REPLACE PROCEDURE shop.purge_orders(days INT64)\nBEGIN\n  DECLARE cutoff DATE DEFAULT DATE_SUB(CURRENT_DATE(), INTERVAL days DAY);\n  BEGIN\n    DELETE FROM shop.orders WHERE DATE(created_at) < cutoff;\n  EXCEPTION WHEN ERROR THEN\n    SELECT @@error.message;\n  END;\nEND;" }
  ],
  databricks: [
    { name: 'Query: formatting only', a:
"select c.customer_id, sum(o.amount) as revenue\nfrom customers c inner join orders o on o.customer_id = c.customer_id\nwhere o.status = 'shipped' and o.amount > 0\ngroup by c.customer_id",
      b:
"SELECT C.Customer_Id, SUM(O.Amount) AS Revenue /* per /* nested */ customer */\nFROM Customers C\nJOIN Orders O ON O.Customer_Id = C.Customer_Id\nWHERE O.Amount > 0 AND O.Status = 'shipped'\nGROUP BY C.Customer_Id" },
    { name: 'View: logic change', a:
"CREATE OR REPLACE VIEW order_stats AS\nSELECT customer_id, COUNT(*) AS orders, AVG(amount) AS avg_amount\nFROM orders\nGROUP BY customer_id\nHAVING COUNT(*) > 1",
      b:
"CREATE OR REPLACE VIEW order_stats AS\nSELECT customer_id, COUNT(*) AS orders, CAST(AVG(amount) AS INT) AS avg_amount\nFROM orders\nGROUP BY customer_id\nHAVING COUNT(*) > 5" },
    { name: 'DDL: Delta table', a:
"CREATE TABLE accounts (\n  account_id BIGINT NOT NULL,\n  owner_name STRING,\n  balance DECIMAL(12,2),\n  opened_date DATE\n) USING DELTA\nPARTITIONED BY (opened_date);",
      b:
"CREATE TABLE accounts (\n  account_id BIGINT NOT NULL,\n  owner_name STRING NOT NULL,\n  balance DECIMAL(12,2),\n  opened_date DATE\n) USING DELTA;" },
    { name: 'Function: SQL UDF', a:
"CREATE OR REPLACE FUNCTION net_amount(amount DECIMAL(12,2), discount DECIMAL(12,2))\nRETURNS DECIMAL(12,2)\nRETURN amount - coalesce(discount, 0);",
      b:
"CREATE OR REPLACE FUNCTION net_amount(amount DECIMAL(12,2), discount DECIMAL(12,2))\nRETURNS DECIMAL(12,2)\nRETURN amount - coalesce(discount, 0) * 2;" }
  ],
  trino: [
    { name: 'Query: formatting only', a:
"select c.customer_id, sum(o.amount) as revenue\nfrom customers c inner join orders o on o.customer_id = c.customer_id\nwhere o.status = 'shipped' and o.amount > 0\ngroup by c.customer_id",
      b:
"SELECT C.CUSTOMER_ID, SUM(O.AMOUNT) AS REVENUE\nFROM CUSTOMERS C\nJOIN ORDERS O ON O.CUSTOMER_ID = C.CUSTOMER_ID\nWHERE O.AMOUNT > 0\n  AND O.STATUS = 'shipped'\nGROUP BY C.CUSTOMER_ID" },
    { name: 'View: logic change', a:
"CREATE OR REPLACE VIEW hive.shop.order_summary AS\nSELECT customer_id, approx_distinct(order_id) AS orders, sum(amount) AS revenue\nFROM hive.shop.orders\nWHERE created_at >= date '2026-01-01'\nGROUP BY customer_id",
      b:
"CREATE OR REPLACE VIEW hive.shop.order_summary AS\nSELECT customer_id, count(DISTINCT order_id) AS orders, sum(amount) AS revenue\nFROM hive.shop.orders\nWHERE created_at >= date '2026-06-01'\nGROUP BY customer_id" },
    { name: 'DDL: table', a:
"CREATE TABLE hive.shop.accounts (\n  account_id bigint,\n  owner_name varchar,\n  balance decimal(12,2),\n  opened_date date\n)\nWITH (format = 'PARQUET', partitioned_by = ARRAY['opened_date']);",
      b:
"CREATE TABLE hive.shop.accounts (\n  account_id bigint,\n  owner_name varchar,\n  balance double,\n  opened_date date\n)\nWITH (format = 'ORC', partitioned_by = ARRAY['opened_date']);" },
    { name: 'Function: SQL routine', a:
"CREATE FUNCTION net_amount(amount decimal(12,2), discount decimal(12,2))\nRETURNS decimal(12,2)\nRETURN amount - coalesce(discount, 0)",
      b:
"CREATE FUNCTION net_amount(amount decimal(12,2), discount decimal(12,2))\nRETURNS decimal(12,2)\nRETURN amount - coalesce(discount, 0.5)" }
  ],
  sqlite: [
    { name: 'Query: formatting only', a:
"select c.customer_id, sum(o.amount) as revenue\nfrom customers c inner join orders o on o.customer_id = c.customer_id\nwhere o.status = 'shipped' and o.amount > 0\ngroup by c.customer_id;",
      b:
"SELECT C.Customer_Id, SUM(O.Amount) AS Revenue\n  FROM Customers C\n  JOIN Orders O ON O.Customer_Id = C.Customer_Id\n WHERE O.Amount > 0 AND O.Status = 'shipped'\n GROUP BY C.Customer_Id;" },
    { name: 'View: logic change', a:
"CREATE VIEW open_orders AS\nSELECT order_id, customer_id, amount FROM orders WHERE status IN ('new', 'paid')\nUNION\nSELECT order_id, customer_id, amount FROM orders_backlog;",
      b:
"CREATE VIEW open_orders AS\nSELECT order_id, customer_id, amount FROM orders WHERE status IN ('new', 'paid', 'held')\nUNION ALL\nSELECT order_id, customer_id, amount FROM orders_backlog;" },
    { name: 'DDL: table and index', a:
"CREATE TABLE accounts (\n  account_id INTEGER PRIMARY KEY,\n  owner_name TEXT NOT NULL,\n  balance REAL DEFAULT 0\n);\nCREATE INDEX accounts_owner ON accounts (owner_name);",
      b:
"CREATE TABLE accounts (\n  account_id INTEGER PRIMARY KEY,\n  owner_name TEXT NOT NULL COLLATE NOCASE,\n  balance REAL DEFAULT 0\n);\nCREATE UNIQUE INDEX accounts_owner ON accounts (owner_name);" },
    { name: 'Trigger: routine body', a:
"CREATE TRIGGER orders_audit AFTER UPDATE ON orders\nBEGIN\n  INSERT INTO order_audit (order_id, old_amount, new_amount) VALUES (old.order_id, old.amount, new.amount);\nEND;",
      b:
"CREATE TRIGGER orders_audit AFTER UPDATE OF amount ON orders\nBEGIN\n  INSERT INTO order_audit (order_id, old_amount, new_amount) VALUES (old.order_id, old.amount, new.amount);\nEND;" }
  ]
};
