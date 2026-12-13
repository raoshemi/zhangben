import { test, expect } from '@playwright/test';
import { login, gotoMenu } from './helpers';

test.describe('回归验证', () => {
  test('报表页用「起止期间」且是区间选择器', async ({ page }) => {
    await login(page, 'admin', 'admin123');
    await gotoMenu(page, '财务报表');
    await expect(page.getByText('起止期间')).toBeVisible();
    // RangePicker 渲染两个输入框
    const inputs = page.locator('.ant-picker-range input');
    expect(await inputs.count()).toBe(2);
  });

  test('头部账套切换：弹二次确认并真正切换', async ({ page }) => {
    await login(page, 'admin', 'admin123');
    const headerSelect = page.locator('header .ant-select').first();
    await expect(headerSelect).toBeVisible();
    const before = (await headerSelect.innerText()).trim();

    await headerSelect.click();
    const options = page.locator(
      '.ant-select-dropdown:visible .ant-select-item-option',
    );
    const optionCount = await options.count();
    if (optionCount < 2) {
      test.skip(true, '仅一个账套，无法测试切换');
      return;
    }
    // 选一个当前未选中的（按 antd 的选中态判断，不比较文案，避免选项渲染格式差异）
    const unselected = page
      .locator(
        '.ant-select-dropdown:visible .ant-select-item-option:not(.ant-select-item-option-selected)',
      )
      .first();
    await unselected.click();

    // 应弹出二次确认
    const modal = page.locator('.ant-modal').filter({ hasText: '切换账套' });
    await expect(modal).toBeVisible({ timeout: 5000 });
    await modal.getByRole('button', { name: /切\s*换/ }).click();
    await expect(modal).toBeHidden({ timeout: 5000 });

    // 头部显示应变为新账套
    await expect(headerSelect).not.toHaveText(before, { timeout: 5000 });
  });

  test('各页面不再有「选择账套」入口', async ({ page }) => {
    await login(page, 'admin', 'admin123');
    for (const menu of ['凭证管理', '账簿查询', '期末处理']) {
      await gotoMenu(page, menu);
      await expect(page.locator('main').getByText('选择账套', { exact: true })).toHaveCount(0);
    }
  });

  test('报表批量打印一页输出三张表', async ({ page }) => {
    await login(page, 'admin', 'admin123');
    await page.goto(
      '/print/report?bookId=1&period=2026-10&startPeriod=2026-01&endPeriod=2026-10&type=all',
    );
    await expect(page.getByText('资 产 负 债 表')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('利 润 表')).toBeVisible();
    await expect(page.getByText('现 金 流 量 表')).toBeVisible();
    expect(await page.locator('.sheet').count()).toBe(3);
  });

  test('凭证打印页内容不横向溢出', async ({ page }) => {
    await login(page, 'admin', 'admin123');
    await gotoMenu(page, '凭证管理');
    const [printPage] = await Promise.all([
      page.context().waitForEvent('page'),
      page.getByRole('button', { name: /^打\s*印$/ }).first().click(),
    ]);
    await printPage.waitForLoadState('networkidle');
    const overflow = await printPage.evaluate(() => {
      const sheet = document.querySelector('.sheet') as HTMLElement | null;
      if (!sheet) return -1;
      return sheet.scrollWidth - sheet.clientWidth;
    });
    expect(overflow).toBeGreaterThanOrEqual(0);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('日期面板月份为中文（老会计看得懂）', async ({ page }) => {
    await login(page, 'admin', 'admin123');
    await gotoMenu(page, '财务报表');
    await page.locator('.ant-picker-range').click();
    // 月份格应显示「1月」「2月」而不是 Jan/Feb
    await expect(page.getByText('1月', { exact: true }).first()).toBeVisible({
      timeout: 5000,
    });
    await expect(page.getByText('12月', { exact: true }).first()).toBeVisible();
  });

  test('账簿查询用起止期间（两个输入框）', async ({ page }) => {
    await login(page, 'admin', 'admin123');
    await gotoMenu(page, '账簿查询');
    await expect(page.getByText('起止期间').first()).toBeVisible();
    expect(await page.locator('.ant-picker-range input').count()).toBe(2);
  });

  test('凭证管理用起止期间筛选', async ({ page }) => {
    await login(page, 'admin', 'admin123');
    await gotoMenu(page, '凭证管理');
    expect(await page.locator('.ant-picker-range input').count()).toBe(2);
  });

  test('账套归档与重新启用（API 全链路）', async ({ request }) => {
    const loginRes = await request.post('/api/auth/login', {
      data: { username: 'admin', password: 'admin123' },
    });
    const token = (await loginRes.json()).access_token as string;
    const headers = { Authorization: `Bearer ${token}` };

    // 新建一个临时账套
    const created = await request.post('/api/books', {
      headers,
      data: {
        name: `归档验证${Date.now()}`,
        accountingStandard: 'small',
        startDate: '2026-01-01',
        endDate: '2026-12-31',
      },
    });
    expect(created.ok()).toBeTruthy();
    const bookId = (await created.json()).id as number;

    // 归档
    const archived = await request.post(`/api/books/${bookId}/archive`, { headers });
    expect(archived.ok()).toBeTruthy();

    // 默认列表（只含启用）不应包含
    const activeList = await request.get('/api/books', { headers });
    const activeIds = ((await activeList.json()) as { id: number }[]).map((b) => b.id);
    expect(activeIds).not.toContain(bookId);

    // includeArchived 应包含
    const allList = await request.get('/api/books?includeArchived=true', { headers });
    const allIds = ((await allList.json()) as { id: number }[]).map((b) => b.id);
    expect(allIds).toContain(bookId);

    // 重新启用
    const restored = await request.post(`/api/books/${bookId}/restore`, { headers });
    expect(restored.ok()).toBeTruthy();
    const list2 = await request.get('/api/books', { headers });
    const ids2 = ((await list2.json()) as { id: number }[]).map((b) => b.id);
    expect(ids2).toContain(bookId);

    // 清理：该临时账套无凭证，可彻底删除，避免污染开发库
    const deleted = await request.delete(`/api/books/${bookId}`, { headers });
    expect(deleted.ok()).toBeTruthy();
  });

  test('viewer 角色不能创建凭证（403，越权修复）', async ({ request }) => {
    const loginRes = await request.post('/api/auth/login', {
      data: { username: 'viewer', password: 'viewer123' },
    });
    expect(loginRes.ok()).toBeTruthy();
    const token = (await loginRes.json()).access_token as string;
    const res = await request.post('/api/vouchers', {
      headers: { Authorization: `Bearer ${token}` },
      data: {},
    });
    expect(res.status()).toBe(403);
  });

  test('token 失效时自动跳回登录页（不是显示空账套）', async ({ page }) => {
    await login(page, 'admin', 'admin123');
    // 模拟会话失效（密钥轮换 / token 过期）
    await page.evaluate(() => localStorage.setItem('token', 'invalid-token'));
    await page.goto('/books');
    await expect(page).toHaveURL(/\/login/, { timeout: 10000 });
    // 本地登录态应被清空
    const token = await page.evaluate(() => localStorage.getItem('token'));
    expect(token).toBeNull();
  });

  test('账套管理有「启用中/已归档/全部」三段筛选', async ({ page }) => {
    await login(page, 'admin', 'admin123');
    await gotoMenu(page, '账套管理');
    await expect(page.getByText('启用中', { exact: true })).toBeVisible();
    await expect(page.getByText('已归档', { exact: true })).toBeVisible();
    await expect(page.getByText('全部', { exact: true })).toBeVisible();
    // 选中即筛选，无「确定」按钮
    await page.getByText('全部', { exact: true }).click();
    await expect(
      page.locator('.ant-segmented-item-selected', { hasText: '全部' }),
    ).toBeVisible();
  });

  test('期初余额页面：明细科目表 + 借贷合计 + 方向', async ({ page }) => {
    await login(page, 'admin', 'admin123');
    await gotoMenu(page, '期初余额');
    await expect(page.getByRole('heading', { name: '期初余额' })).toBeVisible();
    await expect(page.getByText(/借方合计/).first()).toBeVisible();
    await expect(page.getByText(/贷方合计/).first()).toBeVisible();
    await expect(
      page.getByRole('columnheader', { name: '科目编码' }).first(),
    ).toBeVisible();
    // 明细科目行存在
    expect(await page.locator('tbody tr[data-row-key]').count()).toBeGreaterThan(10);
  });

  test('期初余额：辅助核算科目可录入明细（弹窗）', async ({ page, request }) => {
    await login(page, 'admin', 'admin123');
    const token = await page.evaluate(() => localStorage.getItem('token'));
    const booksRes = await request.get('/api/books', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const books = (await booksRes.json()) as { id: number }[];
    const bookId = books[0].id;

    // 默认不绑定辅助核算项目，这里创建一个临时测试科目启用「客户」辅助后验证弹窗再清理
    const tempCode = '1199';
    const accRes = await request.post('/api/accounts', {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        bookId,
        code: tempCode,
        name: 'E2E辅助测试应收',
        category: 'asset',
        balanceSide: 'debit',
        auxFlags: ['customer'],
      },
    });
    expect(accRes.ok()).toBeTruthy();
    const tempAcc = (await accRes.json()) as { id: number };

    try {
      await gotoMenu(page, '期初余额');
      const arRow = page
        .locator('tbody tr[data-row-key]')
        .filter({ hasText: 'E2E辅助测试应收' })
        .first();
      await arRow.getByRole('button', { name: /辅助核算/ }).click();
      await expect(
        page.getByText(/辅助维度/).first(),
      ).toBeVisible({ timeout: 8000 });
      await page.getByRole('button', { name: /取\s*消/ }).click();
    } finally {
      await request.delete(`/api/accounts/${tempAcc.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    }
  });

  test('无账套时：不弹遮罩、页面可访问、菜单自动展开并高亮', async ({ page }) => {
    // 模拟"一个账套都没有"的初始状态
    await page.route('**/api/books', (route) => {
      if (route.request().method() === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: '[]',
        });
      }
      return route.continue();
    });
    await login(page, 'admin', 'admin123');

    // 1) 没有强制选择弹窗
    await expect(
      page.locator('.ant-modal').filter({ hasText: '请选择账套' }),
    ).toHaveCount(0);
    // 2) 有非阻塞引导
    await expect(page.getByText('尚未创建账套').first()).toBeVisible();
    // 3) 其它页面仍可访问，且"尚未创建账套"只出现一次（全局引导条），不重复
    await gotoMenu(page, '期初余额');
    await expect(page.getByRole('heading', { name: '期初余额' })).toBeVisible();
    expect(await page.getByText('尚未创建账套').count()).toBeLessThanOrEqual(1);
    await expect(page.locator('main').getByText('暂无明细科目')).toBeVisible();
    // 3.5) 账套相关操作按钮应禁用，而不是点下去报错
    await gotoMenu(page, '凭证管理');
    await expect(
      page.getByRole('button', { name: /新增凭证/ }),
    ).toBeDisabled();
    // 4) 跳到账套管理后，系统设置自动展开且账套管理高亮
    await gotoMenu(page, '账套管理');
    await expect(
      page.locator('.ant-menu-submenu-open').filter({ hasText: '系统设置' }),
    ).toHaveCount(1);
    await expect(
      page.locator('.ant-menu-item-selected').filter({ hasText: '账套管理' }),
    ).toHaveCount(1);
    // 5) 账套管理页去掉全局引导条（页面自带主按钮），顶栏改为中性灰表达
    await expect(page.getByText('没有可用账套')).toBeVisible();
    await expect(page.locator('main').getByText('尚未创建账套')).toHaveCount(0);
  });

  test('账簿打印页：独立页面、无 UI 元素、宽表用横向纸张', async ({ page, request }) => {
    await login(page, 'admin', 'admin123');
    const token = await page.evaluate(() => localStorage.getItem('token'));
    const res = await request.get('/api/books', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const books = (await res.json()) as { id: number }[];
    const bookId = books[0].id;

    await page.goto(
      `/print/ledger?type=general&bookId=${bookId}&startPeriod=2026-11&endPeriod=2026-11`,
    );
    await expect(page.locator('.sheet')).toBeVisible({ timeout: 15000 });
    // 打印页不含查询页的 UI 控件
    await expect(page.locator('.ant-select')).toHaveCount(0);
    await expect(page.locator('.ant-picker')).toHaveCount(0);
    await expect(page.locator('.ant-card')).toHaveCount(0);
    // 宽表（总账 8 列）走横向纸张
    await expect(page.locator('.sheet.landscape')).toHaveCount(1);
    // 账头账尾齐全：账套/期间/签章/打印日期
    await expect(page.getByText(/编制单位/)).toBeVisible();
    await expect(page.getByText(/会计期间/)).toBeVisible();
    await expect(page.getByText(/会计主管/)).toBeVisible();
    await expect(page.getByText(/打印日期/)).toBeVisible();
  });

  test('会计科目可设置辅助核算（含银行账户）', async ({ page }) => {
    await login(page, 'admin', 'admin123');
    await gotoMenu(page, '会计科目');
    const row = page.locator('tbody tr[data-row-key]').first();
    await row.getByRole('button', { name: /编\s*辑/ }).click();
    const modal = page.locator('.ant-modal').filter({ hasText: '编辑科目' });
    await expect(modal).toBeVisible();
    await expect(modal.getByText('银行账户')).toBeVisible();
    await modal.getByRole('button', { name: /取\s*消/ }).click();
  });

  test('新建账套只需起始期间（无固定结束时间）', async ({ page }) => {
    await login(page, 'admin', 'admin123');
    await gotoMenu(page, '账套管理');
    await page.getByRole('button', { name: /新建账套/ }).click();
    await expect(page.getByText('启用起始期间')).toBeVisible();
    // 表头列名为「启用期间」，内容显示"起（归档时结束）"
    await expect(page.getByRole('columnheader', { name: '启用期间' })).toBeVisible();
    await page.getByRole('button', { name: /取\s*消/ }).last().click();
  });
});
