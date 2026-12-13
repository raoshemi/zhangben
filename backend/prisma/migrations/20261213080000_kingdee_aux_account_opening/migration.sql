-- 对齐金蝶精斗云：辅助核算类别（含自定义）、辅助项扩展字段、科目编码规则/数量/外币/助记码、
-- 期初「年初 + 本年累计」、期初辅助按多维组合录入、币别、凭证分录数量/外币字段。
-- 迁移保留全部历史数据：旧 opening_balance_aux 逐行转为单维组合的 opening_balance_line。

-- ---------- 结构：新增列 ----------
ALTER TABLE "account_book" ADD COLUMN "code_rule" VARCHAR(30) NOT NULL DEFAULT '4-2-2-2';

ALTER TABLE "account" ADD COLUMN "currency_code" VARCHAR(3),
ADD COLUMN "initial_orig" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN "initial_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
ADD COLUMN "mnemonic" VARCHAR(50),
ADD COLUMN "unit" VARCHAR(20),
ADD COLUMN "year_credit" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN "year_debit" DECIMAL(18,2) NOT NULL DEFAULT 0;

ALTER TABLE "auxiliary_item" ADD COLUMN "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN "extra" JSONB,
ADD COLUMN "remark" VARCHAR(200),
ALTER COLUMN "aux_type" SET DATA TYPE VARCHAR(30);

ALTER TABLE "voucher_entry" ADD COLUMN "currency_code" VARCHAR(3),
ADD COLUMN "quantity" DECIMAL(18,4),
ADD COLUMN "unit_price" DECIMAL(18,6);

ALTER TABLE "voucher_entry_aux" ALTER COLUMN "aux_type" SET DATA TYPE VARCHAR(30);

-- ---------- 结构：新表 ----------
CREATE TABLE "aux_category" (
    "id" SERIAL NOT NULL,
    "book_id" INTEGER NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(50) NOT NULL,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "fields" JSONB,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "aux_category_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "opening_balance_line" (
    "id" SERIAL NOT NULL,
    "book_id" INTEGER NOT NULL,
    "account_id" INTEGER NOT NULL,
    "aux_key" VARCHAR(300) NOT NULL,
    "debit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "credit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "year_debit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "year_credit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "orig_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "opening_balance_line_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "opening_balance_line_aux" (
    "id" SERIAL NOT NULL,
    "line_id" INTEGER NOT NULL,
    "aux_type" VARCHAR(30) NOT NULL,
    "aux_item_id" INTEGER NOT NULL,

    CONSTRAINT "opening_balance_line_aux_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "currency" (
    "id" SERIAL NOT NULL,
    "book_id" INTEGER NOT NULL,
    "code" VARCHAR(3) NOT NULL,
    "name" VARCHAR(30) NOT NULL,
    "rate" DECIMAL(12,6) NOT NULL DEFAULT 1,
    "is_base" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "currency_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "aux_category_book_id_code_key" ON "aux_category"("book_id", "code");
CREATE INDEX "opening_balance_line_book_id_idx" ON "opening_balance_line"("book_id");
CREATE UNIQUE INDEX "opening_balance_line_account_id_aux_key_key" ON "opening_balance_line"("account_id", "aux_key");
CREATE UNIQUE INDEX "opening_balance_line_aux_line_id_aux_type_key" ON "opening_balance_line_aux"("line_id", "aux_type");
CREATE UNIQUE INDEX "currency_book_id_code_key" ON "currency"("book_id", "code");

ALTER TABLE "aux_category" ADD CONSTRAINT "aux_category_book_id_fkey" FOREIGN KEY ("book_id") REFERENCES "account_book"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "opening_balance_line" ADD CONSTRAINT "opening_balance_line_book_id_fkey" FOREIGN KEY ("book_id") REFERENCES "account_book"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "opening_balance_line" ADD CONSTRAINT "opening_balance_line_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "opening_balance_line_aux" ADD CONSTRAINT "opening_balance_line_aux_line_id_fkey" FOREIGN KEY ("line_id") REFERENCES "opening_balance_line"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "opening_balance_line_aux" ADD CONSTRAINT "opening_balance_line_aux_aux_item_id_fkey" FOREIGN KEY ("aux_item_id") REFERENCES "auxiliary_item"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "currency" ADD CONSTRAINT "currency_book_id_fkey" FOREIGN KEY ("book_id") REFERENCES "account_book"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------- 数据：系统预置辅助核算类别（金蝶顺序） ----------
INSERT INTO "aux_category" ("book_id", "code", "name", "is_system", "sort_order")
SELECT b."id", c.code, c.name, true, c.ord
FROM "account_book" b
CROSS JOIN (VALUES
  ('customer', '客户', 1),
  ('supplier', '供应商', 2),
  ('employee', '职员', 3),
  ('department', '部门', 4),
  ('project', '项目', 5),
  ('inventory', '存货', 6),
  ('bank', '银行账户', 7)
) AS c(code, name, ord)
ON CONFLICT ("book_id", "code") DO NOTHING;

-- 历史上用过但不在预置里的类别（如旧的 asset），转为自定义类别，保证数据仍可见可管理
INSERT INTO "aux_category" ("book_id", "code", "name", "is_system", "sort_order")
SELECT DISTINCT i."book_id", i."aux_type",
  CASE WHEN i."aux_type" = 'asset' THEN '固定资产' ELSE i."aux_type" END,
  false, 100
FROM "auxiliary_item" i
ON CONFLICT ("book_id", "code") DO NOTHING;

-- 科目上残留的固定资产辅助标记清除（固定资产由卡片管理）
UPDATE "account"
SET "aux_flags" = "aux_flags" - 'asset'
WHERE "aux_flags" IS NOT NULL AND "aux_flags" @> '["asset"]'::jsonb;

-- ---------- 数据：本位币 ----------
INSERT INTO "currency" ("book_id", "code", "name", "rate", "is_base")
SELECT b."id", b."base_currency",
  CASE b."base_currency" WHEN 'CNY' THEN '人民币' ELSE b."base_currency" END,
  1, true
FROM "account_book" b
ON CONFLICT ("book_id", "code") DO NOTHING;

-- ---------- 数据：期初辅助明细 → 组合行 ----------
INSERT INTO "opening_balance_line" ("book_id", "account_id", "aux_key", "debit", "credit", "created_at")
SELECT o."book_id", o."account_id", o."aux_type" || ':' || o."aux_item_id", o."debit", o."credit", o."created_at"
FROM "opening_balance_aux" o;

INSERT INTO "opening_balance_line_aux" ("line_id", "aux_type", "aux_item_id")
SELECT l."id", o."aux_type", o."aux_item_id"
FROM "opening_balance_line" l
JOIN "opening_balance_aux" o
  ON o."account_id" = l."account_id"
 AND l."aux_key" = o."aux_type" || ':' || o."aux_item_id";

-- ---------- 结构：移除旧表 ----------
ALTER TABLE "opening_balance_aux" DROP CONSTRAINT "opening_balance_aux_book_id_fkey";
ALTER TABLE "opening_balance_aux" DROP CONSTRAINT "opening_balance_aux_account_id_fkey";
ALTER TABLE "opening_balance_aux" DROP CONSTRAINT "opening_balance_aux_aux_item_id_fkey";
DROP TABLE "opening_balance_aux";
