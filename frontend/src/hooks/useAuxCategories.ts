import { useCallback, useEffect, useMemo, useState } from 'react';
import api from '../api/client';
import { AUX_TYPE_LABEL, errorMessage, toArray } from '../lib/format';

export interface AuxField {
  key: string;
  label: string;
  /** text 或 aux:<类别编码>（引用另一类别的辅助项，如职员所属部门） */
  type?: string;
}

export interface AuxCategory {
  id: number;
  code: string;
  name: string;
  isSystem: boolean;
  isActive: boolean;
  sortOrder: number;
  fields: AuxField[];
  itemCount: number;
}

export interface AuxItem {
  id: number;
  bookId: number;
  auxType: string;
  code: string;
  name: string;
  extra?: Record<string, string> | null;
  remark?: string | null;
  isActive: boolean;
}

/**
 * 辅助核算类别（系统预置 + 自定义）：GET /aux-categories?bookId=
 * labelOf(code) 返回类别名称，自定义类别也能正确显示。
 */
export function useAuxCategories(bookId?: number | null) {
  const [categories, setCategories] = useState<AuxCategory[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!bookId) {
      setCategories([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api
      .get('/aux-categories', { params: { bookId } })
      .then(({ data }) => {
        if (!cancelled) {
          setCategories(toArray(data) as AuxCategory[]);
          setError(null);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setCategories([]);
          setError(errorMessage(e, '辅助核算类别加载失败'));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bookId, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const byCode = useMemo(() => new Map(categories.map((c) => [c.code, c])), [categories]);
  const labelOf = useCallback(
    (code: string) => byCode.get(code)?.name ?? AUX_TYPE_LABEL[code] ?? code,
    [byCode],
  );
  /** 科目可挂的辅助类别（启用中的） */
  const options = useMemo(
    () => categories.filter((c) => c.isActive).map((c) => ({ value: c.code, label: c.name })),
    [categories],
  );

  return { categories, byCode, labelOf, options, loading, error, reload };
}

/** 账套全部辅助核算项：GET /auxiliary?bookId= */
export function useAuxItems(bookId?: number | null) {
  const [items, setItems] = useState<AuxItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!bookId) {
      setItems([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api
      .get('/auxiliary', { params: { bookId } })
      .then(({ data }) => {
        if (!cancelled) setItems(toArray(data) as AuxItem[]);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bookId, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  return { items, byId, loading, reload };
}
