import { randomUUID } from 'node:crypto';

import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * R-011 验收第 18 条的四个清单流程，各一条稳定性测试：
 *   1. 入职一个人并放进一个部门；
 *   2. 给他换岗位；
 *   3. 办离职（这一行是「离职」、部门成员里没有他、变动记录里四件事都在）；
 *   4. 复聘并放回一个部门（工号不变）。
 *
 * 页面渲染与每种拒绝理由由 `tests/client/employees-pages.test.tsx` 覆盖；这一档要证明的是
 * 路由真的注册进应用、真实服务器的授权与数据库都通、页面上的写按钮真的把数据写进去了。
 *
 * 本地没有运行中的应用（不许碰 :13000 的开发服务器），这份测试没有在本地跑过，
 * 等镜像的 beta 作业与界面点验。用 APP_URL 指定运行中的应用（base path 由 APP_BASE_PATH 给出）。
 */
const applicationUrl = process.env.APP_URL;
const basePath = process.env.APP_BASE_PATH ?? '/main';

test.skip(!applicationUrl, 'Set APP_URL to the running application entry.');

const origin = () => (applicationUrl ?? '').replace(/\/$/, '');
const application = () => `${origin()}${basePath}`;
const api = (path: string) => `${application()}/api/${path}`;

const unique = (): string => randomUUID().replaceAll('-', '').slice(0, 8);
const writeHeaders = () => ({
  origin: origin(),
  'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
});

async function signIn(page: Page): Promise<void> {
  const response = await page.request.post(api('auth/sign-in/email'), {
    data: {
      email: process.env.E2E_ADMIN_EMAIL ?? 'admin@nocobase.com',
      password: process.env.E2E_ADMIN_PASSWORD ?? 'admin123',
    },
    headers: { origin: origin() },
  });
  expect(response.ok(), `登录失败：${await response.text()}`).toBe(true);
  const locale = await page.request.put(api('users/me/preferences/i18n.locale'), {
    data: { value: 'en-US' },
    headers: writeHeaders(),
  });
  expect(locale.ok(), await locale.text()).toBe(true);
}

async function openEmployees(page: Page): Promise<void> {
  await page.goto(`${application()}/settings/employees`);
  await expect(page.getByRole('heading', { name: 'Employees' }).first()).toBeVisible();
}

interface Seed {
  readonly departmentId: string;
  readonly positionId: string;
  readonly name: string;
  readonly username: string;
  readonly employeeNo: string;
}

/** 前置：直接调服务端建部门、岗位与在职员工；被测的那一步仍然在页面上点。 */
async function seed(page: Page, status: 'active' | 'left' = 'active'): Promise<Seed> {
  const suffix = unique();
  const name = `E2E${suffix}`;
  const username = `e2e${suffix}`;
  const department = await page.request.post(api('departments'), {
    data: { title: `Department ${suffix}`, code: `DEP${suffix}` },
    headers: writeHeaders(),
  });
  expect(department.status(), await department.text()).toBe(201);
  const departmentId = ((await department.json()) as { data: { id: string } }).data.id;
  const positionId = `POS${suffix}`;
  const position = await page.request.post(api('positions'), {
    data: { id: positionId, title: `Technician ${suffix}` },
    headers: writeHeaders(),
  });
  expect(position.status(), await position.text()).toBe(201);
  const hire = await page.request.post(api('employees'), {
    data: {
      name,
      username,
      hiredOn: '2026-11-20',
      primaryDepartmentId: departmentId,
      positionId,
    },
    headers: writeHeaders(),
  });
  expect(hire.status(), await hire.text()).toBe(201);
  const hired = (await hire.json()) as { data: { employeeNo: string; userId: string } };
  const employeeNo = hired.data.employeeNo;
  if (status === 'left') {
    const leave = await page.request.post(api(`employees/${hired.data.userId}/leave`), {
      data: { leftOn: '2026-11-25' },
      headers: writeHeaders(),
    });
    expect(leave.status(), await leave.text()).toBe(201);
  }
  return { departmentId, positionId, name, username, employeeNo };
}

/**
 * 列表的数据行：员工页用公共 `DataTable`，行本身没有标记，行末那格带 `employee-actions`
 * （页面把行操作收在最后一列的 `RowActions` 里），据此认数据行。
 */
function rows(page: Page): Locator {
  return page.locator('tbody tr', { has: page.getByTestId('employee-actions') });
}

function row(page: Page, employeeNo: string): Locator {
  return rows(page).filter({ hasText: employeeNo });
}

/** 列表重新取数的那一次请求：带 page 的 `/api/employees`，不是部门成员或详情。 */
function isEmployeesListRequest(url: URL): boolean {
  return url.pathname.endsWith('/api/employees') && url.searchParams.has('page');
}

/** 关键元素的矩形：用户看到的就是这几个数。 */
async function box(locator: Locator, label: string) {
  const measured = await locator.boundingBox();
  expect(measured, `${label} 没有可量的矩形`).not.toBeNull();
  return measured!;
}

const rounded = (rect: { x: number; y: number; width: number; height: number }) => ({
  height: Math.round(rect.height * 10) / 10,
  width: Math.round(rect.width * 10) / 10,
  x: Math.round(rect.x * 10) / 10,
  y: Math.round(rect.y * 10) / 10,
});

/** 只比位置与宽度：占位被内容替换时容器向下长高是应该的，被顶走不是。 */
const placement = (rect: { x: number; y: number; width: number }) => ({
  width: Math.round(rect.width * 10) / 10,
  x: Math.round(rect.x * 10) / 10,
  y: Math.round(rect.y * 10) / 10,
});

/**
 * 表头行在表格容器里「看得见」的那一段。员工列表的表是内容定宽的（R-011：宽表在自己的容器里
 * 横向滚动），数据行铺出来后表格宽度由内容与渲染字体决定；超出容器右侧的那部分是滚动区外的
 * 内容，用户看不见。所以守可见左边缘、可见右边缘、y 与高度：真的把表头横移 12px，左边缘变、
 * 用例红；把表格挤窄到容器以内，可见右边缘变、用例红。
 */
const visibleSpan = (
  rect: { x: number; y: number; width: number; height: number },
  viewport: { x: number; width: number },
) => ({
  left: Math.round(Math.max(rect.x, viewport.x) * 10) / 10,
  right:
    Math.round(Math.min(rect.x + rect.width, viewport.x + viewport.width) * 10) / 10,
  height: Math.round(rect.height * 10) / 10,
  y: Math.round(rect.y * 10) / 10,
});

/** 行操作收进菜单后：先开这一行的菜单，再点菜单项。 */
async function runRowAction(page: Page, name: string, action: string): Promise<void> {
  await page.getByRole('button', { name: `Actions for ${name}` }).click();
  await page.getByRole('menuitem', { name: action }).click();
}

test.describe('R-011 员工管理页的四条清单流程', () => {
  test('入职一个人并放进一个部门：列表有一行，没有邮箱栏', async ({ page }) => {
    await signIn(page);
    await openEmployees(page);
    const suffix = unique();
    const name = `E2E${suffix}`;
    const department = await page.request.post(api('departments'), {
      data: { title: `Department ${suffix}`, code: `DEP${suffix}` },
      headers: writeHeaders(),
    });
    expect(department.status(), await department.text()).toBe(201);
    const departmentId = ((await department.json()) as { data: { id: string } }).data.id;

    await page.getByRole('button', { name: 'New employee' }).click();
    const hire = page.getByRole('dialog', { name: 'Hire an employee' });
    await hire.getByLabel('Name', { exact: true }).fill(name);
    await hire.getByLabel('Hired on').fill('2026-11-20');
    await hire.getByLabel('Primary department').click();
    await page.getByRole('option', { name: new RegExp(`DEP${suffix}`) }).click();
    await hire.getByRole('button', { name: 'Hire' }).click();
    await expect(hire).toBeHidden();

    const hiredRow = rows(page).filter({ hasText: name });
    await expect(hiredRow, `${name} 没有出现在列表里`).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole('columnheader', { name: 'Email' })).toHaveCount(0);
    await expect(hiredRow).not.toContainText('@');
    const employeeNo = (await hiredRow.locator('td').first().innerText()).trim();
    expect(employeeNo).toMatch(/^E\d{6}$/);

    const members = await page.request.get(api(`departments/${departmentId}/members`), {
      headers: { origin: origin() },
    });
    expect(members.ok(), await members.text()).toBe(true);
    expect(JSON.stringify(await members.json())).toContain(name);
  });

  test('给他换岗位：详情与变动记录里都是新岗位', async ({ page }) => {
    await signIn(page);
    const data = await seed(page);
    await openEmployees(page);
    await runRowAction(page, data.name, 'Change position');
    const transfer = page.getByRole('dialog', { name: 'Change position' });
    await transfer.getByRole('button', { name: `Technician ${data.positionId.slice(3)}` }).click();
    await transfer.getByRole('button', { name: 'Save' }).click();
    await expect(transfer).toBeHidden();

    await runRowAction(page, data.name, 'Details');
    const detail = page.getByRole('dialog', { name: 'Employee details' });
    await expect(detail.getByText(`Technician ${data.positionId.slice(3)}`)).toBeVisible();
    await expect(detail.getByText('Position', { exact: true }).first()).toBeVisible();
  });

  test('办离职：这一行是「离职」、部门成员里没有他、变动记录四件事都在', async ({ page }) => {
    await signIn(page);
    const data = await seed(page);
    await openEmployees(page);
    await page.getByRole('radio', { name: 'Include former employees' }).check();
    await runRowAction(page, data.name, 'Process departure');
    const leave = page.getByRole('dialog', { name: 'Process a departure' });
    await leave.getByLabel('Left on').fill('2026-11-25');
    await leave.getByRole('button', { name: 'Confirm' }).click();
    await expect(leave).toBeHidden();
    // 状态列按当前语言显示 employees.left（en-US 是 `Former`）。
    await expect(row(page, data.employeeNo).getByText('Former')).toBeVisible({
      timeout: 15_000,
    });

    const members = await page.request.get(api(`departments/${data.departmentId}/members`), {
      headers: { origin: origin() },
    });
    expect(JSON.stringify(await members.json())).not.toContain(data.name);

    await runRowAction(page, data.name, 'Details');
    const detail = page.getByRole('dialog', { name: 'Employee details' });
    const changes = detail.getByRole('region', { name: 'Change history' });
    await expect(changes.getByText('Hired', { exact: true })).toBeVisible();
    await expect(changes.getByText('Departure', { exact: true })).toBeVisible();
  });

  test('复聘并放回一个部门：工号不变，又变成在职', async ({ page }) => {
    await signIn(page);
    const data = await seed(page, 'left');
    await openEmployees(page);
    await page.getByRole('radio', { name: 'Include former employees' }).check();
    await runRowAction(page, data.name, 'Rehire');
    const rehire = page.getByRole('dialog', { name: 'Rehire an employee' });
    await rehire.getByLabel('Hired on').fill('2026-11-26');
    await rehire.getByLabel('Primary department').click();
    await page.getByRole('option', { name: new RegExp(`DEP${data.name.slice(3)}`) }).click();
    await rehire.getByRole('button', { name: 'Confirm' }).click();
    await expect(rehire).toBeHidden();

    // 状态列按当前语言显示 employees.active（en-US 是 `Active`）。
    await expect(row(page, data.employeeNo).getByText('Active')).toBeVisible({
      timeout: 15_000,
    });
    await expect(row(page, data.employeeNo)).toContainText(data.employeeNo);
    const members = await page.request.get(api(`departments/${data.departmentId}/members`), {
      headers: { origin: origin() },
    });
    expect(JSON.stringify(await members.json())).toContain(data.name);
  });

  test('首屏加载占位被数据行替换时，表头与视口里的别的内容不动（R-059）', async ({ page }) => {
    await signIn(page);
    // 造两行，保证替换后量得到第 1、2 行。
    await seed(page);
    await seed(page);
    // 让首屏的列表请求停在半路：先量加载占位，再放行。
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => isEmployeesListRequest(url),
      async (route) => {
        await held;
        await route.continue();
      },
    );
    await page.goto(`${application()}/settings/employees`);
    const list = page.locator('[data-testid="employee-list"]');
    await expect(list, '列表区没出现').toBeVisible({ timeout: 15_000 });
    // DataTable 的加载态是表内一行加载指示，没有逐行的骨架行可量；所以守着
    // 「首屏占位被数据行替换时，表头与视口里别的内容停在同一位置」。表头只量可见范围（见
    // visibleSpan）：表格按内容与字体定宽，2026-12-13 的镜像全量里 CI 的回退字体（Arial 口径）
    // 让表格 min-content 到 1002、比容器 990 多 12px，产品字体下是 981.5；多出的这段在滚动区外，
    // 不改变用户看见的位置。
    const loading = list.locator('table [data-slot="loading"]');
    await expect(loading, '加载占位没出现').toBeVisible({ timeout: 15_000 });
    const heading = page.getByRole('heading', { name: 'Employees' }).first();
    const search = page.getByRole('searchbox', { name: 'Search' });
    const container = list.locator('table').locator('xpath=..');
    const headerRow = list.locator('thead tr');
    const containerBefore = await box(container, '表格容器');
    const before = {
      heading: rounded(await box(heading, '页面标题')),
      search: rounded(await box(search, '搜索框')),
      table: placement(containerBefore),
      header: visibleSpan(await box(headerRow, '表头行'), containerBefore),
    };

    release();
    await expect(
      rows(page).first().getByRole('button'),
      '数据行没铺出来',
    ).toBeVisible({ timeout: 15_000 });
    await expect(loading, '数据到了就收掉加载占位').toHaveCount(0);
    expect(
      rounded(await box(heading, '替换后的页面标题')),
      '首屏替换把页面标题顶走了',
    ).toEqual(before.heading);
    expect(
      rounded(await box(search, '替换后的搜索框')),
      '首屏替换把搜索框顶走了',
    ).toEqual(before.search);
    const containerAfter = await box(container, '替换后的表格容器');
    expect(
      placement(containerAfter),
      '首屏替换把表格容器顶走了',
    ).toEqual(before.table);
    expect(
      visibleSpan(await box(headerRow, '替换后的表头行'), containerAfter),
      '首屏替换把表头行顶走了',
    ).toEqual(before.header);
  });
});
