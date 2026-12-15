import { test, expect } from '@playwright/test';

async function fixtures(page, { role = 'student', status = 'approved', enabled = true } = {}) {
  const state = { role, status, enabled, unavailable: false, accountUnavailable: false, workspaceRequests: 0, profileComplete: status !== 'banned', application: null };
  await page.addInitScript(() => localStorage.setItem('thesis_vault_token', 'access-gate-fixture'));
  await page.route('**/socket.io/**', route => route.abort());
  await page.route('https://accounts.google.com/**', route => route.abort());
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/system/status') {
      return route.fulfill(state.unavailable
        ? { status: 503, json: { code: 'STATUS_UNAVAILABLE' } }
        : { json: { maintenance: state.enabled, enabled: state.enabled, message: 'Scheduled maintenance fixture' } });
    }
    if (path === '/api/auth/me' || path === '/api/auth/complete-profile') {
      if (path === '/api/auth/complete-profile') {
        state.application = {
          ...route.request().postDataJSON(),
          _id: 'fixture-student',
          role: 'student',
          status: 'pending',
          isProfileComplete: true,
        };
        state.profileComplete = true;
      } else if (state.accountUnavailable) {
        return route.fulfill({ status: 503, json: { message: 'Starting up' } });
      }
      return route.fulfill({ json: { user: {
        id: 'fixture-student', role: state.role, status: state.status, name: 'Example Student',
        ...state.application, isProfileComplete: state.profileComplete,
      } } });
    }
    if (path === '/api/feedback/mine') return route.fulfill({ json: { feedback: [] } });
    if (path === '/api/feedback') {
      const body = route.request().postDataJSON();
      expect(body.pageContext).toBe('account-suspension');
      return route.fulfill({ status: 201, json: { feedback: {
        ...body, _id: 'appeal-fixture', status: 'new', createdAt: new Date().toISOString(),
      } } });
    }
    if (path === '/api/thesis' || path.startsWith('/api/research/shared/')) state.workspaceRequests++;
    return route.fulfill({ json: path === '/api/thesis' ? { records: [], pagination: {} } : [] });
  });
  return state;
}

test('maintenance survives hard refresh and reopening a shared link', async ({ page }) => {
  const state = await fixtures(page);
  await page.goto('/?q=coastal');
  await expect(page.getByRole('heading', { name: 'Back soon' })).toBeVisible();
  await expect(page.getByText('Scheduled maintenance fixture')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Back soon' })).toBeVisible();
  await page.goto('/?collection=fixture-shared-token');
  await expect(page.getByRole('heading', { name: 'Back soon' })).toBeVisible();
  expect(state.workspaceRequests).toBe(0);
  state.enabled = false;
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).filter({ visible: true })).toBeVisible();
});

test('an editor remains blocked if maintenance status cannot be verified', async ({ page }) => {
  const state = await fixtures(page, { role: 'editor' });
  state.unavailable = true;
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Reconnecting to the archive' })).toBeVisible();
  expect(state.workspaceRequests).toBe(0);
});

test('the archive and existing session recover automatically after a slow backend startup', async ({ page }) => {
  const state = await fixtures(page, { enabled: false });
  state.unavailable = true;
  state.accountUnavailable = true;
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Reconnecting to the archive' })).toBeVisible();
  expect(state.workspaceRequests).toBe(0);

  state.unavailable = false;
  state.accountUnavailable = false;
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).filter({ visible: true }))
    .toBeVisible({ timeout: 12000 });
});

test('an administrator retains Admin Desk while a visitor sees the maintenance notice', async ({ page, browser }) => {
  await fixtures(page, { role: 'admin' });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Open the student site' })).toBeVisible();
  await page.getByRole('button', { name: 'Open the student site' }).click();
  await expect(page.getByText('Maintenance mode is ON.', { exact: false })).toBeVisible();

  const visitor = await browser.newPage();
  try {
    await visitor.route('**/socket.io/**', route => route.abort());
    await visitor.route('**/api/system/status', route => route.fulfill({
      json: { maintenance: true, enabled: true, message: 'Scheduled maintenance fixture' },
    }));
    await visitor.goto(page.url());
    await expect(visitor.getByRole('heading', { name: 'Back soon' })).toBeVisible();
    await expect(visitor.getByRole('button', { name: 'Sign in for staff or support' })).toBeVisible();
  } finally {
    await visitor.close();
  }
});

test('a suspended student can appeal during maintenance without opening the workspace', async ({ page }) => {
  const state = await fixtures(page, { status: 'banned' });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Your account is suspended' })).toBeVisible();
  await page.getByRole('button', { name: 'Contact the archive team' }).click();
  const inbox = page.getByRole('dialog', { name: 'Support Inbox' });
  await inbox.getByRole('button', { name: 'New message' }).filter({ visible: true }).first().click();
  await expect(inbox.getByRole('heading', { name: 'Request a suspension review' })).toBeVisible();
  await inbox.getByLabel('Your message').fill('Please review my suspension.');
  await inbox.getByRole('button', { name: 'Send message' }).click();
  await expect(inbox.getByText('Message sent.')).toBeVisible();
  expect(state.workspaceRequests).toBe(0);
});

test('a submitted application appears in an open Admin Desk when the roster and socket are unavailable', async ({ page, browser, baseURL }) => {
  const studentPage = await browser.newPage({ baseURL });
  try {
    const registration = await fixtures(studentPage, { status: 'pending', enabled: false });
    registration.profileComplete = false;
    await fixtures(page, { role: 'admin', enabled: false });
    await page.route('**/api/admin/students', route => route.fulfill({ status: 503, json: { message: 'Roster unavailable' } }));
    await page.route('**/api/admin/pending-students', route => route.fulfill({
      json: registration.application ? [registration.application] : [],
    }));
    await page.clock.install();
    await page.goto('/');
    await expect(page.getByText('No student registrations are currently awaiting administrative review.')).toBeVisible();

    await studentPage.goto('/');
    await studentPage.getByPlaceholder('e.g. University of Dhaka').fill('Fixture University');
    await studentPage.getByPlaceholder('e.g. 2020-832-114').fill('Fixture-123');
    await studentPage.getByPlaceholder('Describe your thesis inquiry or datasets you need...').fill('Research on coastal flooding');
    await studentPage.getByRole('button', { name: 'Submit Academic Registration' }).click();
    await expect(studentPage.getByRole('heading', { name: 'Your details are being checked' })).toBeVisible();

    await page.clock.fastForward(15000);
    await expect(page.getByRole('heading', { name: 'Example Student' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
  } finally {
    await studentPage.close();
  }
});
