// The real resolvers over the SDK double: the administrator check comes first, as the user;
// every space read goes as the user; only the chosen person's account and groups go as the app.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sdkWithApp } from './support/app-sdk.mjs';
import { assertResolversCalled } from './support/contracts.mjs';
const { registerResolvers: register } = await import('../src/resolvers.ts');
// A development installation without a license object; tests/license.test.mjs covers every state.
const development = { environmentType: 'DEVELOPMENT' };
const handlers = (sdk) => register({ ...sdk, appContext: () => development });

const context = { accountId: 'admin-1', extension: { type: 'jira:adminPage' } };
const headers = { Accept: 'application/json' };
const post = { ...headers, 'Content-Type': 'application/json' };
const administrator = (yes = true) => ({
  expect: { method: 'POST', path: '/rest/api/3/permissions/check' },
  body: { globalPermissions: yes ? ['ADMINISTER'] : [], projectPermissions: [] },
});
const issue = {
  expect: { path: /^\/rest\/api\/3\/issue\/PLS-1\?fields=project/ },
  body: {
    id: '10001',
    key: 'PLS-1',
    fields: {
      project: { id: '10000' },
      assignee: { accountId: 'person-1' },
      reporter: null,
      components: [],
    },
  },
};
const project = {
  expect: { path: '/rest/api/3/project/10000?expand=lead' },
  body: {
    id: '10000',
    key: 'PLS',
    projectTypeKey: 'software',
    style: 'classic',
    lead: { accountId: 'lead-1' },
  },
};
const scheme = {
  expect: { path: '/rest/api/3/project/10000/notificationscheme?expand=all' },
  body: {
    id: 10144,
    notificationSchemeEvents: [
      {
        event: { id: 1, name: 'Issue Created' },
        notifications: [
          { notificationType: 'CurrentAssignee' },
          { notificationType: 'Group', parameter: 'devs', group: { name: 'devs', groupId: 'g1' } },
        ],
      },
    ],
  },
};
const account = {
  expect: { path: '/rest/api/3/user?accountId=person-1' },
  body: { accountId: 'person-1', active: true, displayName: 'Pat' },
};
const groups = {
  expect: { path: '/rest/api/3/user/groups?accountId=person-1' },
  body: [{ name: 'devs', groupId: 'g1' }],
};
const browse = {
  expect: { method: 'POST', path: '/rest/api/3/permissions/check' },
  body: { projectPermissions: [{ permission: 'BROWSE_PROJECTS', issues: [10001] }] },
};
const payload = { issueKey: 'PLS-1', eventId: '1', accountId: 'person-1' };

test('a check: administrator, space and browse as the user; account and groups as the app', async () => {
  const sdk = sdkWithApp(administrator(), issue, project, scheme, account, browse, groups);
  const result = await handlers(sdk).check({ context, payload });
  assert.equal(result.ok, true);
  assert.equal(result.value.outcome, 'eligible');
  assert.deepEqual(
    sdk.calls.map(({ actor, method, path }) => [actor, method, path]),
    [
      ['asUser', 'POST', '/rest/api/3/permissions/check'],
      [
        'asUser',
        'GET',
        '/rest/api/3/issue/PLS-1?fields=project%2Cassignee%2Creporter%2Ccomponents',
      ],
      ['asUser', 'GET', '/rest/api/3/project/10000?expand=lead'],
      ['asUser', 'GET', '/rest/api/3/project/10000/notificationscheme?expand=all'],
      ['asApp', 'GET', '/rest/api/3/user?accountId=person-1'],
      ['asUser', 'POST', '/rest/api/3/permissions/check'],
      ['asApp', 'GET', '/rest/api/3/user/groups?accountId=person-1'],
    ],
  );
  assert.deepEqual(sdk.calls[0].headers, post);
  assert.deepEqual(JSON.parse(sdk.calls[0].body), { globalPermissions: ['ADMINISTER'] });
  assert.deepEqual(JSON.parse(sdk.calls[5].body), {
    accountId: 'person-1',
    projectPermissions: [{ permissions: ['BROWSE_PROJECTS'], issues: [10001] }],
  });
  assert.deepEqual(sdk.calls[4].headers, headers);
  sdk.assertDrained();
});

test('a non-administrator gets a refusal and the app reads nothing', async () => {
  for (const name of ['events', 'people', 'check']) {
    const sdk = sdkWithApp(administrator(false));
    const result = await handlers(sdk)[name]({ context, payload: { ...payload, query: 'pat' } });
    assert.deepEqual(result, {
      ok: false,
      error: 'Only Jira administrators can use Notification Helper.',
    });
    assert.deepEqual(
      sdk.calls.map(({ actor }) => actor),
      ['asUser'],
      name,
    );
  }
});

test('a request without an invoking user reaches no SDK call', async () => {
  for (const request of [
    null,
    {},
    { context: {}, payload },
    { context: { accountId: '' }, payload },
  ]) {
    const sdk = sdkWithApp();
    assert.equal((await handlers(sdk).check(request)).ok, false);
    assert.equal(sdk.calls.length, 0);
  }
});

test('the events resolver reads the space as the user and lists its events', async () => {
  const sdk = sdkWithApp(administrator(), issue, project, scheme);
  assert.deepEqual(await handlers(sdk).events({ context, payload: { issueKey: 'pls-1' } }), {
    ok: true,
    value: { events: [{ id: '1', name: 'Issue Created' }] },
  });
  assert.ok(sdk.calls.every(({ actor }) => actor === 'asUser'));
  sdk.assertDrained();
});

test('finding people: as the app, after the administrator check; apps and customers left out', async () => {
  const sdk = sdkWithApp(administrator(), {
    expect: { path: '/rest/api/3/user/search?query=pa+t%26x&maxResults=50' },
    body: [
      { accountId: 'person-1', accountType: 'atlassian', displayName: 'Pat', active: true },
      { accountId: 'old-1', accountType: 'atlassian', displayName: 'Pat Old', active: false },
      { accountId: 'bot-1', accountType: 'app', displayName: 'Pat Bot', active: true },
      { accountId: 'qm:1', accountType: 'customer', displayName: 'Pat Customer', active: true },
    ],
  });
  assert.deepEqual(await handlers(sdk).people({ context, payload: { query: ' pa t&x ' } }), {
    ok: true,
    value: {
      people: [
        { accountId: 'person-1', displayName: 'Pat', active: true },
        { accountId: 'old-1', displayName: 'Pat Old', active: false },
      ],
      more: false,
    },
  });
  assert.deepEqual(
    sdk.calls.map(({ actor }) => actor),
    ['asUser', 'asApp'],
  );
  sdk.assertDrained();
  for (const [query, error] of [
    ['p', 'Type at least two characters of a name.'],
    [7, 'Type at least two characters of a name.'],
    ['x'.repeat(101), 'Type at most 100 characters of a name.'],
  ]) {
    const refused = sdkWithApp(administrator());
    const result = await handlers(refused).people({ context, payload: { query } });
    assert.deepEqual(result, { ok: false, error });
    assert.equal(refused.calls.length, 1, String(query));
  }
});

test('an unexpected failure shows a fixed message, never the detail', async () => {
  const sdk = sdkWithApp(administrator(), { body: 'not an issue' });
  const result = await handlers(sdk).check({ context, payload });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'Jira returned unreadable data.');
  const outage = sdkWithApp(Error('PRIVATE'), Error('PRIVATE'), Error('PRIVATE'));
  const failed = await handlers(outage).check({ context, payload });
  assert.equal(failed.ok, false);
  assert.doesNotMatch(failed.error, /PRIVATE/);
  assert.equal(outage.calls.length, 3);
});

test('the UI calls every registered resolver', () => {
  assertResolversCalled(Object.keys(handlers(sdkWithApp())), [
    readFileSync(new URL('../src/app.tsx', import.meta.url), 'utf8'),
  ]);
});

test('role, component, watcher and field reads go as the user, like every space read', async () => {
  const sdk = sdkWithApp(
    administrator(),
    {
      body: {
        id: '10001',
        fields: {
          project: { id: '10000' },
          assignee: null,
          reporter: null,
          components: [{ id: '501', name: 'Backend' }],
        },
      },
    },
    { body: { id: '10000', key: 'PLS', projectTypeKey: 'software', style: 'classic' } },
    {
      body: {
        notificationSchemeEvents: [
          {
            event: { id: 1, name: 'Issue Created' },
            notifications: [
              { notificationType: 'UserCustomField', parameter: 'customfield_1' },
              { notificationType: 'ComponentLead' },
              { notificationType: 'AllWatchers' },
              { notificationType: 'ProjectRole', parameter: '10002' },
            ],
          },
        ],
      },
    },
    { body: { id: '10001', fields: { customfield_1: null } } },
    { body: { accountId: 'person-1', active: true, accountType: 'atlassian' } },
    { body: { projectPermissions: [{ permission: 'BROWSE_PROJECTS', issues: [] }] } },
    { body: { lead: { accountId: 'someone' } } },
    { body: { watchCount: 0, watchers: [] } },
    { body: { actors: [] } },
  );
  const result = await handlers(sdk).check({
    context,
    payload: { issueKey: 'PLS-1', eventId: '1', accountId: 'person-1' },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(
    sdk.calls.map((c) => `${c.actor} ${c.path.split('?')[0]}`),
    [
      'asUser /rest/api/3/permissions/check',
      'asUser /rest/api/3/issue/PLS-1',
      'asUser /rest/api/3/project/10000',
      'asUser /rest/api/3/project/10000/notificationscheme',
      'asUser /rest/api/3/issue/PLS-1',
      'asApp /rest/api/3/user',
      'asUser /rest/api/3/permissions/check',
      'asUser /rest/api/3/component/501',
      'asUser /rest/api/3/issue/PLS-1/watchers',
      'asUser /rest/api/3/project/10000/role/10002',
    ],
  );
  sdk.assertDrained();
});
