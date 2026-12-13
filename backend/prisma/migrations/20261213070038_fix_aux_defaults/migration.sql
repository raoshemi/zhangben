-- 老账套补齐辅助核算默认值（概念分离：现金流量不再是辅助核算维度）
-- 说明：现金流量由「现金科目」标记（aux_flags 中的 cashflow）+ 凭证分录级流量项目负责，
--       这里只补余额型辅助（银行账户、存货），并清理误挂的固定资产辅助。

-- 1) 银行存款 / 其他货币资金 → 银行账户
UPDATE "account"
SET "aux_flags" = COALESCE("aux_flags", '[]'::jsonb) || '["bank"]'::jsonb
WHERE "code" IN ('1002', '1012')
  AND NOT (COALESCE("aux_flags", '[]'::jsonb) @> '["bank"]'::jsonb);

-- 2) 原材料 / 库存商品 → 存货
UPDATE "account"
SET "aux_flags" = COALESCE("aux_flags", '[]'::jsonb) || '["inventory"]'::jsonb
WHERE "code" IN ('1403', '1405')
  AND NOT (COALESCE("aux_flags", '[]'::jsonb) @> '["inventory"]'::jsonb);

-- 3) 固定资产不再作为辅助核算（由固定资产模块按卡片管理）
UPDATE "account"
SET "aux_flags" = "aux_flags" - 'asset'
WHERE "code" = '1601' AND "aux_flags" @> '["asset"]'::jsonb;
