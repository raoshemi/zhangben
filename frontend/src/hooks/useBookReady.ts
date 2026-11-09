import { useBook } from '../context/BookContext';

/**
 * 账套是否就绪。
 *
 * 用于统一处理「没有账套 / 没选账套」时账套相关操作的可用性：
 * 未就绪时，录入凭证、新增科目、结账等操作按钮应禁用，而不是点下去报错。
 */
export function useBookReady(): boolean {
  const { status } = useBook();
  return status === 'ready';
}

/** 未就绪时给出的提示文案（供 Tooltip 使用） */
export function bookNotReadyHint(): string {
  return '请先在上方选择账套（系统设置 → 账套管理）';
}
