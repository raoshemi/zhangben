/**
 * Excel 导入导出（按需加载 exceljs，不增加首屏体积）。
 * - exportExcel：按列定义导出 .xlsx 并触发下载
 * - readExcel：读取首个工作表，第一行为表头，返回以表头为键的对象数组
 */

export interface ExcelColumn<T> {
  header: string;
  /** 取值函数或字段名 */
  value: keyof T | ((row: T) => string | number | null | undefined);
  width?: number;
}

export async function exportExcel<T>(
  filename: string,
  sheetName: string,
  columns: ExcelColumn<T>[],
  rows: T[],
): Promise<void> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName);
  ws.columns = columns.map((c) => ({ header: c.header, width: c.width ?? 16 }));
  ws.getRow(1).font = { bold: true };
  for (const r of rows) {
    ws.addRow(
      columns.map((c) => {
        const v = typeof c.value === 'function' ? c.value(r) : (r[c.value] as unknown);
        return v == null ? '' : (v as string | number);
      }),
    );
  }
  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 单元格值统一转字符串（公式取结果、日期转 YYYY-MM-DD、富文本拼接） */
function cellText(v: unknown): string {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    const o = v as { result?: unknown; text?: string; richText?: { text: string }[] };
    if (o.richText) return o.richText.map((t) => t.text).join('');
    if (o.text != null) return String(o.text);
    if (o.result != null) return cellText(o.result);
    return '';
  }
  return String(v).trim();
}

export async function readExcel(file: File): Promise<Record<string, string>[]> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());
  const ws = wb.worksheets[0];
  if (!ws) return [];
  const headers: string[] = [];
  ws.getRow(1).eachCell({ includeEmpty: true }, (cell, col) => {
    headers[col] = cellText(cell.value);
  });
  const out: Record<string, string>[] = [];
  for (let i = 2; i <= ws.rowCount; i += 1) {
    const row = ws.getRow(i);
    const obj: Record<string, string> = {};
    let any = false;
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      const h = headers[col];
      if (!h) return;
      const t = cellText(cell.value);
      obj[h] = t;
      if (t) any = true;
    });
    if (any) out.push(obj);
  }
  return out;
}
