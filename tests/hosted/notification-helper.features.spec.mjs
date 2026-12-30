// Feature journeys on the prepared fixture (prepare-fixture.mjs): the admin page checks a test
// identity against the marked notification scheme in the company-managed fixture space and the
// simplified scheme of the marked team-managed space. Each expected answer is worked out from
// Jira's own REST answers, read here as the API account, not from the app.
import { fixtureProject } from '@srcplugins/atlassian-forge-test-framework/core';
import {
  client,
  expect,
  identityFixture,
  installation,
  site,
  test,
  tokenRequest,
} from '@srcplugins/atlassian-forge-test-framework/jira';

const app = 'notification-helper';
test.use({ fixtureApp: app });
test.describe.configure({ mode: 'serial' });

/** @type {ReturnType<typeof client>} */
let api;
/** @type {Awaited<ReturnType<typeof tokenRequest>>} */
let request;
const { actors } = identityFixture();
const names = {};
test.beforeAll(async () => {
  request = await tokenRequest();
  api = client(request);
  // Display names from the prepared work item (its assignee and watchers): the API account
  // can't read other people's profiles, which is why the app reads them as itself.
  const item = await workItem(fixtureProject(app));
  const people = [item.fields.assignee, ...(await api(`/issue/${item.key}/watchers`)).watchers];
  for (const [role, accountId] of Object.entries(actors))
    names[role] = people.find((p) => p.accountId === accountId)?.displayName;
  if (Object.values(names).some((n) => !n)) throw Error('Run prepare-fixture.mjs first');
});
test.afterAll(() => request?.dispose());

/** The prepared work item in a space: the only one carrying its marker summary. */
async function workItem(key) {
  const found = await api('/search/jql', 'POST', {
    jql: `project = ${key} ORDER BY created ASC`,
    maxResults: 1,
    fields: ['assignee', 'reporter', 'components'],
  });
  return found.issues[0];
}

async function openPage(page) {
  const t = installation(app);
  await page.goto(`${site()}/jira/settings/apps/${t.appId}/${t.environmentId}`);
  await expect(page.getByRole('textbox', { name: 'Work item', exact: true })).toBeVisible({
    timeout: 60_000,
  });
}

/** Finds a test identity by part of its display name, through the app, and chooses it. */
async function choosePerson(page, field, button, prompt, role) {
  await page.getByRole('textbox', { name: field, exact: true }).fill(names[role].slice(0, 12));
  await page.getByRole('button', { name: button, exact: true }).click();
  const picker = page.getByRole('combobox', { name: prompt, exact: true });
  await expect(picker).toBeVisible({ timeout: 30_000 });
  // Choosing again is harmless when the only match was already chosen.
  await picker.click();
  await page.getByRole('option', { name: names[role], exact: true }).click();
}

/**
 * Loads the work item's events, picks one, a person and optionally who made the change.
 * @param {import('@playwright/test').Page} page
 * @param {{ key: string, event: string, person: string, changedBy?: string }} input
 */
async function check(page, { key, event, person, changedBy }) {
  await page.getByRole('textbox', { name: 'Work item', exact: true }).fill(key);
  await page.getByRole('button', { name: 'Load events', exact: true }).click();
  const events = page.getByRole('combobox', { name: 'Event', exact: true });
  await expect(events).toBeVisible({ timeout: 30_000 });
  await events.click();
  await page.getByRole('option', { name: event, exact: true }).click();
  await choosePerson(page, 'Person to check', 'Find person', 'Choose the person to check', person);
  if (changedBy)
    await choosePerson(
      page,
      'Who made the change (optional)',
      'Find who made the change',
      'Choose who made the change',
      changedBy,
    );
  await page.getByRole('button', { name: 'Check', exact: true }).click();
}

/** The answer shown for a scheme entry: the lozenge before its "<recipient>: reason" line. */
const row = (page, recipient) =>
  page.getByRole('listitem').filter({ hasText: new RegExp(`^(Yes|No|Unknown)${recipient}: `) });
const outcome = (page, title) => page.getByText(title, { exact: true }).first();

test('NH-01 the assignee, role member and component lead is eligible for "Issue Created"', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const key = fixtureProject(app);
  const item = await workItem(key);
  // Independently: the member is the assignee, leads the work item's component and is in the
  // Member role.
  expect(item.fields.assignee.accountId).toBe(actors.member);
  const component = await api(`/component/${item.fields.components[0].id}`);
  expect(component.lead.accountId).toBe(actors.member);
  const roles = await api(`/project/${key}/role`);
  const memberRole = await api(new URL(roles.Member).pathname.replace('/rest/api/3', ''));
  expect(memberRole.actors.some((a) => a.actorUser?.accountId === actors.member)).toBe(true);

  await openPage(page);
  await check(page, { key: item.key, event: 'Issue Created', person: 'member' });
  await expect(outcome(page, 'Eligible')).toBeVisible({ timeout: 60_000 });
  await expect(row(page, 'Assignee')).toContainText('YesAssignee: They are the assignee.');
  await expect(row(page, 'Component lead')).toContainText(`They lead ${component.name}.`);
  await expect(row(page, 'Role: Member')).toContainText('YesRole: Member: They are in the role.');
  await expect(row(page, 'Reporter')).toContainText('NoReporter');
  await expect(row(page, 'Person who made the change')).toContainText('Unknown');
  await expect(page.getByText('personal notification settings', { exact: false })).toBeVisible();
});

test('NH-02 a watcher named by the user field is eligible for "Issue Updated" when someone else changed it', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const key = fixtureProject(app);
  const item = await workItem(key);
  const watchers = await api(`/issue/${item.key}/watchers`);
  expect(watchers.watchers.some((w) => w.accountId === actors.restricted)).toBe(true);
  expect(item.fields.assignee.accountId).not.toBe(actors.restricted);
  expect(item.fields.reporter.accountId).not.toBe(actors.restricted);

  await openPage(page);
  await check(page, {
    key: item.key,
    event: 'Issue Updated',
    person: 'restricted',
    changedBy: 'owner',
  });
  await expect(outcome(page, 'Eligible')).toBeVisible({ timeout: 60_000 });
  await expect(row(page, 'Watchers')).toContainText('YesWatchers: They watch the work item.');
  await expect(row(page, 'Assignee')).toContainText('NoAssignee');
  await expect(row(page, 'Person who made the change')).toContainText(
    'NoPerson who made the change: Someone else made the change.',
  );
});

test("NH-03 a person's own change is Cannot determine", async ({ page }) => {
  test.setTimeout(240_000);
  const item = await workItem(fixtureProject(app));
  expect(item.fields.assignee.accountId).toBe(actors.member);
  await openPage(page);
  await check(page, {
    key: item.key,
    event: 'Issue Updated',
    person: 'member',
    changedBy: 'member',
  });
  await expect(outcome(page, 'Cannot determine')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/own changes only if their personal settings say so/)).toBeVisible();
});

test('NH-04 team-managed: someone neither assignee, reporter nor watcher is not eligible', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const key = fixtureProject('notification-helper-team');
  const project = await api(`/project/${key}`);
  expect(project.style).toBe('next-gen');
  const item = await workItem(key);
  const watchers = await api(`/issue/${item.key}/watchers`);
  // Independently: the restricted identity has none of the three roles the scheme notifies.
  expect(item.fields.assignee?.accountId).not.toBe(actors.restricted);
  expect(item.fields.reporter?.accountId).not.toBe(actors.restricted);
  expect(watchers.watchers.some((w) => w.accountId === actors.restricted)).toBe(false);

  await openPage(page);
  await check(page, { key: item.key, event: 'Issue Created', person: 'restricted' });
  await expect(outcome(page, 'Not eligible')).toBeVisible({ timeout: 60_000 });
  await expect(
    page.getByText("No recipient of this event's scheme entries includes them.", { exact: false }),
  ).toBeVisible();
  for (const recipient of ['Assignee', 'Reporter', 'Watchers'])
    await expect(row(page, recipient)).toContainText(`No${recipient}`);
});

/**
 * Types into an empty field with the keyboard, as a person does, and checks that it holds every key
 * and the focus. Typed once, with a 40 ms key delay on a page slowed 40 times: when the fields had a
 * `value`, both lost letters there in 12 of 12 tries.
 */
async function typeFast(page, name, text) {
  const input = page.getByRole('textbox', { name, exact: true });
  await input.click();
  await expect(input).toHaveValue('');
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Emulation.setCPUThrottlingRate', { rate: 40 });
  try {
    // On a slow runner a whole name takes longer than the default 15 seconds for one action.
    await input.pressSequentially(text, { delay: 40, timeout: 60_000 });
  } finally {
    await devtools.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await devtools.detach();
  }
  // Read once the last key's round trip has settled: right after typing, a late write isn't in yet.
  await page.waitForTimeout(500);
  expect(await input.inputValue(), `${name} holds every key typed`).toBe(text);
  await expect(input).toBeFocused();
}

test('NH-05 the work item and person fields keep every key typed fast on a slow page, and the lookups use it', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const item = await workItem(fixtureProject(app));
  expect(item.fields.assignee.accountId).toBe(actors.member);
  // What the page asks the app for, by resolver.
  const asked = [];
  page.on('request', (sent) => {
    if (sent.method() !== 'POST' || !sent.url().includes('/graphql')) return;
    let input;
    try {
      input = sent.postDataJSON()?.variables?.input;
    } catch {
      return;
    }
    if (!input?.extensionId?.includes(installation(app).appId)) return;
    const { functionKey, payload } = input.payload?.call ?? {};
    if (functionKey) asked.push({ functionKey, payload });
  });

  await openPage(page);
  await typeFast(page, 'Work item', item.key);
  await page.getByRole('button', { name: 'Load events', exact: true }).click();
  const events = page.getByRole('combobox', { name: 'Event', exact: true });
  await expect(events).toBeVisible({ timeout: 30_000 });
  await events.click();
  await page.getByRole('option', { name: 'Issue Created', exact: true }).click();
  for (const [field, button, prompt, role] of [
    ['Person to check', 'Find person', 'Choose the person to check', 'member'],
    [
      'Who made the change (optional)',
      'Find who made the change',
      'Choose who made the change',
      'owner',
    ],
  ]) {
    await typeFast(page, field, names[role]);
    await page.getByRole('button', { name: button, exact: true }).click();
    const picker = page.getByRole('combobox', { name: prompt, exact: true });
    await expect(picker).toBeVisible({ timeout: 30_000 });
    await picker.click();
    await page.getByRole('option', { name: names[role], exact: true }).click();
  }
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(outcome(page, 'Eligible')).toBeVisible({ timeout: 60_000 });
  // Each lookup and the check were asked for once, with exactly the text typed.
  expect(asked).toEqual([
    { functionKey: 'events', payload: { issueKey: item.key } },
    { functionKey: 'people', payload: { query: names.member } },
    { functionKey: 'people', payload: { query: names.owner } },
    {
      functionKey: 'check',
      payload: {
        issueKey: item.key,
        eventId: expect.any(String),
        accountId: actors.member,
        changedBy: actors.owner,
      },
    },
  ]);
});
