-- 取消默认预置的辅助核算项目绑定，由用户按需自行启用；
-- 仅保留现金科目标记（cashflow）。已有凭证、期初或余额数据的科目保持原样，不破坏历史账务。
UPDATE "account" a
SET "aux_flags" = CASE
  WHEN COALESCE(a."aux_flags", '[]'::jsonb) @> '["cashflow"]'::jsonb THEN '["cashflow"]'::jsonb
  ELSE '[]'::jsonb
END
WHERE a."code" IN ('1002', '1012', '1122', '1123', '1221', '1403', '1405', '2202', '2203', '2241')
  AND a."initial_debit" = 0
  AND a."initial_credit" = 0
  AND a."year_debit" = 0
  AND a."year_credit" = 0
  AND NOT EXISTS (SELECT 1 FROM "voucher_entry" ve WHERE ve."account_id" = a."id")
  AND NOT EXISTS (SELECT 1 FROM "opening_balance_line" obl WHERE obl."account_id" = a."id")
  AND NOT EXISTS (SELECT 1 FROM "account_balance" ab WHERE ab."account_id" = a."id");
