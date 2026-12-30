// The eligibility rules over a small fake site: each scenario's expected outcome and entry
// answers are worked out by hand from the site below, not from the implementation.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const { createService } = await import('../src/service.ts');
const { JiraHttpError } = await import('../src/shared/jira.mjs');

const PERSON = 'person-1';
const admin = { accountId: 'admin-1' };
const user = (accountId) => ({ accountId });
const devs = { name: 'devs', groupId: 'g-devs' };

/** One space, PLS (10000), and work item PLS-1 (10001); `change` overrides any part. */
function site(change = {}) {
  return {
    administrator: { globalPermissions: ['ADMINISTER'] },
    issue: {
      id: '10001',
      key: 'PLS-1',
      fields: {
        project: { id: '10000', key: 'PLS' },
        assignee: user('assignee-1'),
        reporter: user('reporter-1'),
        components: [{ id: '501', name: 'Backend' }],
      },
    },
    fieldValues: {
      customfield_1: [user('approver-1'), user('approver-2')],
      customfield_2: { name: 'reviewers', groupId: 'g-reviewers' },
    },
    project: {
      id: '10000',
      key: 'PLS',
      projectTypeKey: 'software',
      style: 'classic',
      lead: user('lead-1'),
    },
    events: [{ event: { id: '1', name: 'Issue Created' }, notifications: [] }],
    roles: { 10002: { actors: [{ actorUser: user('member-1') }, { actorGroup: devs }] } },
    components: { 501: { id: '501', lead: user('component-lead-1') } },
    watchers: { watchCount: 1, watchers: [user('watcher-1')] },
    account: { accountId: PERSON, active: true, displayName: 'Pat' },
    groups: [{ name: 'everyone', groupId: 'g-everyone' }],
    browse: true,
    ...change,
  };
}

/** A fake Jira over the site. An Error answer is thrown; a function answers per call. */
function jiraFor(world) {
  const calls = [];
  const answer = async (name, value, ...args) => {
    calls.push([name, ...args]);
    const v = typeof value === 'function' ? value(...args) : value;
    if (v instanceof Error) throw v;
    return structuredClone(v);
  };
  // Like Jira, a field the work item doesn't have is left out of the answer, not null.
  const issue = (fields) =>
    world.issue instanceof Error
      ? world.issue
      : world.fieldRead && fields.some((f) => f.startsWith('customfield_'))
        ? world.fieldRead
        : {
            ...world.issue,
            fields: Object.fromEntries(
              fields
                .filter((f) => f in world.issue.fields || f in world.fieldValues)
                .map((f) => [f, world.issue.fields[f] ?? world.fieldValues[f] ?? null]),
            ),
          };
  return {
    calls,
    jira: {
      administrator: () => answer('administrator', world.administrator),
      issue: (key, fields) => answer('issue', () => issue(fields), key, fields.join(',')),
      project: (id) => answer('project', world.project, id),
      scheme: (id) =>
        answer(
          'scheme',
          world.events instanceof Error
            ? world.events
            : { id: 1, notificationSchemeEvents: world.events },
          id,
        ),
      role: (projectId, id) => answer('role', world.roles[id] ?? new JiraHttpError(404), id),
      component: (id) => answer('component', world.components[id], id),
      watchers: (key) => answer('watchers', world.watchers, key),
      user: (id) => answer('user', world.account, id),
      groups: (id) => answer('groups', world.groups, id),
      searchUsers: (query) => answer('searchUsers', world.people ?? [], query),
      browse: (accountId, issueId) =>
        answer(
          'browse',
          world.browse instanceof Error
            ? world.browse
            : world.browse === 'none'
              ? { projectPermissions: [] }
              : {
                  projectPermissions: [
                    { permission: 'BROWSE_PROJECTS', issues: world.browse ? [10001] : [] },
                  ],
                },
          accountId,
          issueId,
        ),
    },
  };
}

const notifying = (...notifications) => [
  { event: { id: '1', name: 'Issue Created' }, notifications },
];
const n = (notificationType, more = {}) => ({ notificationType, ...more });
const withFields = (fields) => ({ ...site().issue, fields: { ...site().issue.fields, ...fields } });
const check = async (world, input = {}) => {
  const { jira, calls } = jiraFor(world);
  const result = await createService({ jira }).check(admin, {
    issueKey: 'PLS-1',
    eventId: '1',
    accountId: PERSON,
    ...input,
  });
  return { result, calls };
};
const answers = (result) => result.entries.map((e) => [e.recipient, e.answer]);
const role = n('ProjectRole', {
  parameter: '10002',
  projectRole: { id: 10002, name: 'Developers' },
});

test('the assignee who can browse the work item is eligible', async () => {
  const { result } = await check(
    site({
      issue: withFields({ assignee: user(PERSON) }),
      events: notifying(n('CurrentAssignee'), n('Reporter')),
    }),
  );
  assert.equal(result.outcome, 'eligible');
  assert.deepEqual(answers(result), [
    ['Assignee', 'yes'],
    ['Reporter', 'no'],
  ]);
  assert.deepEqual(result.conditions, [
    { condition: 'Active account', answer: 'yes' },
    { condition: 'Can browse the work item', answer: 'yes' },
  ]);
  assert.equal(result.person, 'Pat');
  assert.equal(result.event, 'Issue Created');
});

test('a role reaches the person through a group in it', async () => {
  const { result } = await check(site({ groups: [devs], events: notifying(role) }));
  assert.equal(result.outcome, 'eligible');
  assert.deepEqual(result.entries, [
    { recipient: 'Role: Developers', answer: 'yes', reason: 'They are in the role through devs.' },
  ]);
});

test('every recipient type answers no for someone none of them names', async () => {
  const { result, calls } = await check(
    site({
      events: notifying(
        n('CurrentAssignee'),
        n('Reporter'),
        n('CurrentUser'),
        n('ProjectLead'),
        n('ComponentLead'),
        n('AllWatchers'),
        n('User', { parameter: 'other-1', user: { accountId: 'other-1', displayName: 'Ola' } }),
        n('Group', { parameter: 'devs', group: devs }),
        role,
        n('UserCustomField', { parameter: 'customfield_1', field: { name: 'Approvers' } }),
        n('GroupCustomField', { parameter: 'customfield_2', field: { name: 'Review group' } }),
      ),
    }),
    { changedBy: 'changer-1' },
  );
  assert.equal(result.outcome, 'not-eligible');
  assert.equal(result.summary, "No recipient of this event's scheme entries includes them.");
  assert.deepEqual(answers(result), [
    ['Assignee', 'no'],
    ['Reporter', 'no'],
    ['Person who made the change', 'no'],
    ['Space lead', 'no'],
    ['Component lead', 'no'],
    ['Watchers', 'no'],
    ['User: Ola', 'no'],
    ['Group: devs', 'no'],
    ['Role: Developers', 'no'],
    ['User field: Approvers', 'no'],
    ['Group field: Review group', 'no'],
  ]);
  // Each shared read once; the field values on a second, narrow read of the work item.
  assert.deepEqual(
    calls.map(([name]) => name),
    [
      'administrator',
      'issue',
      'project',
      'scheme',
      'issue',
      'user',
      'browse',
      'component',
      'watchers',
      'groups',
      'role',
    ],
  );
  assert.deepEqual(calls[4], ['issue', 'PLS-1', 'customfield_1,customfield_2']);
});

test('each recipient type answers yes for the person it names', async () => {
  const fieldValue = (id, value) => ({ fieldValues: { ...site().fieldValues, [id]: value } });
  for (const [world, notification, recipient, reason] of [
    [
      { project: { ...site().project, lead: user(PERSON) } },
      n('ProjectLead'),
      'Space lead',
      'They lead the space.',
    ],
    [
      { issue: withFields({ reporter: user(PERSON) }) },
      n('Reporter'),
      'Reporter',
      'They are the reporter.',
    ],
    [
      { components: { 501: { lead: user(PERSON) } } },
      n('ComponentLead'),
      'Component lead',
      'They lead Backend.',
    ],
    [
      { watchers: { watchCount: 2, watchers: [user('watcher-1'), user(PERSON)] } },
      n('AllWatchers'),
      'Watchers',
      'They watch the work item.',
    ],
    [
      {},
      n('User', { parameter: PERSON, user: { accountId: PERSON, displayName: 'Pat' } }),
      'User: Pat',
      'The scheme names them.',
    ],
    [
      { groups: [devs] },
      n('Group', { parameter: 'devs', group: devs }),
      'Group: devs',
      'They are in the group.',
    ],
    [
      { roles: { 10002: { actors: [{ actorUser: user(PERSON) }] } } },
      n('ProjectRole', { parameter: '10002' }),
      'Role: a space role',
      'They are in the role.',
    ],
    [
      fieldValue('customfield_1', [user('approver-1'), user(PERSON)]),
      n('UserCustomField', { parameter: 'customfield_1', field: { name: 'Approvers' } }),
      'User field: Approvers',
      'The field names them.',
    ],
    [
      { ...fieldValue('customfield_2', devs), groups: [devs] },
      n('GroupCustomField', { parameter: 'customfield_2', field: { name: 'Team' } }),
      'Group field: Team',
      'They are in devs the field names.',
    ],
  ]) {
    const { result } = await check(site({ ...world, events: notifying(notification) }));
    assert.deepEqual(result.entries, [{ recipient, answer: 'yes', reason }], recipient);
    assert.equal(result.outcome, 'eligible', recipient);
  }
  const changed = await check(site({ events: notifying(n('CurrentUser')) }), {
    changedBy: 'changer-1',
  });
  assert.deepEqual(changed.result.entries, [
    {
      recipient: 'Person who made the change',
      answer: 'no',
      reason: 'Someone else made the change.',
    },
  ]);
});

test("a group entry whose group has no name is labeled with the scheme's parameter, the group's name", async () => {
  const { result } = await check(
    site({
      groups: [devs],
      events: notifying(n('Group', { parameter: 'devs', group: { groupId: 'g-devs' } })),
    }),
  );
  assert.deepEqual(answers(result), [['Group: devs', 'yes']]);
});

test('a group is matched by its ID, so a renamed group still matches', async () => {
  const { result } = await check(
    site({
      groups: [{ name: 'devs-renamed', groupId: 'g-devs' }],
      events: notifying(n('Group', { parameter: 'devs', group: devs })),
    }),
  );
  assert.equal(result.entries[0].answer, 'yes');
});

test('named but unable to browse, or inactive, is not eligible', async () => {
  const assigned = withFields({ assignee: user(PERSON) });
  const browse = await check(
    site({ issue: assigned, browse: false, events: notifying(n('CurrentAssignee')) }),
  );
  assert.equal(browse.result.outcome, 'not-eligible');
  assert.equal(browse.result.summary, "They can't browse this work item.");
  const inactive = await check(
    site({
      issue: assigned,
      account: { ...site().account, active: false },
      events: notifying(n('CurrentAssignee')),
    }),
  );
  assert.equal(inactive.result.outcome, 'not-eligible');
  assert.equal(inactive.result.summary, 'Their account is inactive.');
});

test('the person who made the change: unknown without it, and their own change is never Eligible', async () => {
  const without = await check(site({ events: notifying(n('CurrentUser'), n('Reporter')) }));
  assert.equal(without.result.outcome, 'unknown');
  assert.deepEqual(without.result.entries[0], {
    recipient: 'Person who made the change',
    answer: 'unknown',
    reason: 'Choose who made the change to check this entry.',
  });
  const own = await check(site({ events: notifying(n('CurrentUser')) }), { changedBy: PERSON });
  assert.equal(own.result.outcome, 'unknown');
  assert.match(own.result.summary, /own changes only if their personal settings say so/);
});

test('a failed read makes its entries unknown, never no, and the rest still answer', async () => {
  const { result } = await check(
    site({
      groups: () => new JiraHttpError(503),
      events: notifying(n('Group', { parameter: 'devs', group: devs }), n('Reporter')),
    }),
  );
  assert.equal(result.outcome, 'unknown');
  assert.deepEqual(answers(result), [
    ['Group: devs', 'unknown'],
    ['Reporter', 'no'],
  ]);
  assert.match(result.entries[0].reason, /^Couldn't check: Jira request failed \(HTTP 503\)/);

  const browse = await check(
    site({
      browse: new JiraHttpError(500),
      issue: withFields({ assignee: user(PERSON) }),
      events: notifying(n('CurrentAssignee')),
    }),
  );
  assert.equal(browse.result.outcome, 'unknown');
  assert.equal(browse.result.conditions[1].answer, 'unknown');

  const account = await check(
    site({
      account: {},
      issue: withFields({ assignee: user(PERSON) }),
      events: notifying(n('CurrentAssignee')),
    }),
  );
  assert.equal(account.result.outcome, 'unknown');
  assert.equal(account.result.conditions[0].answer, 'unknown');
});

test("a failed entry keeps its recipient's name: the group, role or field it names, never Jira's type", async () => {
  const { result } = await check(
    site({
      groups: () => new JiraHttpError(503),
      roles: {},
      watchers: () => new JiraHttpError(503),
      components: { 501: new JiraHttpError(503) },
      events: notifying(
        n('Group', { parameter: 'devs', group: devs }),
        role,
        n('ProjectRole', { parameter: '10009' }),
        n('AllWatchers'),
        n('ComponentLead'),
      ),
    }),
  );
  assert.deepEqual(answers(result), [
    ['Group: devs', 'unknown'],
    ['Role: Developers', 'unknown'],
    ['Role: a space role', 'unknown'],
    ['Watchers', 'unknown'],
    ['Component lead', 'unknown'],
  ]);
  assert.ok(result.entries.every((e) => e.reason.startsWith("Couldn't check: ")));
});

test('watchers Jira leaves out of the list make "not listed" unknown, never no', async () => {
  const watching = (watchers) => site({ watchers, events: notifying(n('AllWatchers')) });
  // Without View voters and watchers, Jira counts every watcher but lists only some.
  const hidden = await check(watching({ watchCount: 3, watchers: [user('watcher-1')] }));
  assert.deepEqual(hidden.result.entries, [
    {
      recipient: 'Watchers',
      answer: 'unknown',
      reason:
        'Jira listed only some watchers. To see them all, you need View voters and watchers in this space.',
    },
  ]);
  assert.equal(hidden.result.outcome, 'unknown');
  const listed = await check(watching({ watchCount: 3, watchers: [user(PERSON)] }));
  assert.deepEqual(answers(listed.result), [['Watchers', 'yes']]);
  const complete = await check(watching({ watchCount: 1, watchers: [user('watcher-1')] }));
  assert.deepEqual(answers(complete.result), [['Watchers', 'no']]);
  // A list that can't be shown complete is unknown too: no count, a count that isn't a number,
  // or an entry without an account.
  for (const answer of [
    { watchers: [user('watcher-1')] },
    { watchCount: '1', watchers: [user('watcher-1')] },
    { watchCount: 2, watchers: [user('watcher-1'), { displayName: 'Hidden' }] },
  ]) {
    const { result } = await check(watching(answer));
    assert.deepEqual(answers(result), [['Watchers', 'unknown']], JSON.stringify(answer));
  }
});

test('a field the work item read leaves out is unknown, never no; null still means empty', async () => {
  const { reporter, components, ...rest } = site().issue.fields;
  const omitted = await check(
    site({
      issue: { ...site().issue, fields: rest },
      fieldValues: {},
      events: notifying(
        n('Reporter'),
        n('ComponentLead'),
        n('UserCustomField', { parameter: 'customfield_1', field: { name: 'Approvers' } }),
      ),
    }),
  );
  assert.deepEqual(answers(omitted.result), [
    ['Reporter', 'unknown'],
    ['Component lead', 'unknown'],
    ['User field: Approvers', 'unknown'],
  ]);
  assert.ok(omitted.result.entries.every((e) => e.reason === 'This field was not read.'));
  assert.equal(omitted.result.outcome, 'unknown');
  assert.ok(reporter && components);

  const empty = await check(
    site({ issue: withFields({ reporter: null }), events: notifying(n('Reporter')) }),
  );
  assert.deepEqual(empty.result.entries, [
    { recipient: 'Reporter', answer: 'no', reason: 'The work item has no reporter.' },
  ]);
  assert.equal(empty.result.outcome, 'not-eligible');
});

test('a failed field read makes only the field entries unknown; a failed account read leaves active unknown', async () => {
  const { result } = await check(
    site({
      fieldRead: new JiraHttpError(503),
      account: () => new JiraHttpError(502),
      issue: withFields({ assignee: user(PERSON) }),
      events: notifying(
        n('UserCustomField', { parameter: 'customfield_1', field: { name: 'Approvers' } }),
        n('CurrentAssignee'),
      ),
    }),
  );
  assert.deepEqual(answers(result), [
    ['User field: Approvers', 'unknown'],
    ['Assignee', 'yes'],
  ]);
  assert.match(result.entries[0].reason, /^Couldn't check: Jira request failed \(HTTP 503\)/);
  assert.equal(result.conditions[0].answer, 'unknown');
  assert.equal(result.outcome, 'unknown');
});

test('a browse answer without the permission asked about is unknown, not "can\'t browse"', async () => {
  const { result } = await check(
    site({
      browse: 'none',
      issue: withFields({ assignee: user(PERSON) }),
      events: notifying(n('CurrentAssignee')),
    }),
  );
  assert.equal(result.conditions[1].answer, 'unknown');
  assert.equal(result.outcome, 'unknown');
});

test('malformed scheme entries are unknown: a user or group with no identifier, a non-object entry', async () => {
  const { result } = await check(
    site({
      events: [
        {
          event: { id: '1', name: 'Issue Created' },
          notifications: [n('User'), n('Group'), 'junk'],
        },
      ],
    }),
  );
  assert.deepEqual(
    result.entries.map((e) => e.answer),
    ['unknown', 'unknown', 'unknown'],
  );
  assert.equal(result.outcome, 'unknown');
});

test('values Jira returns missing or in an unexpected shape are unknown, never no', async () => {
  for (const [change, entry] of [
    [{ project: { ...site().project, lead: undefined } }, n('ProjectLead')],
    [{ issue: withFields({ assignee: {} }) }, n('CurrentAssignee')],
    [{ issue: withFields({ reporter: 'junk' }) }, n('Reporter')],
    [{ issue: withFields({ components: ['x'] }) }, n('ComponentLead')],
    [
      {
        issue: withFields({ components: [{ id: '501', name: 'Backend' }] }),
        components: { 501: { lead: { displayName: 'Pat' } } },
      },
      n('ComponentLead'),
    ],
    [
      {
        roles: {
          10002: { actors: [{ actorUser: user('member-1') }, { actorTeam: { id: 't1' } }] },
        },
      },
      role,
    ],
    [
      { fieldValues: { customfield_1: [{ displayName: 'No account' }] } },
      n('UserCustomField', { parameter: 'customfield_1', field: { name: 'Approvers' } }),
    ],
    [
      { fieldValues: { customfield_2: { self: 'no name or ID' } } },
      n('GroupCustomField', { parameter: 'customfield_2', field: { name: 'Reviewers' } }),
    ],
  ]) {
    const { result } = await check(site({ ...change, events: notifying(entry) }));
    assert.deepEqual(
      result.entries.map((e) => e.answer),
      ['unknown'],
      JSON.stringify(change),
    );
    assert.equal(result.outcome, 'unknown');
  }
  // An actor of an unknown kind doesn't hide a match through another actor.
  const matched = await check(
    site({
      roles: { 10002: { actors: [{ actorTeam: { id: 't1' } }, { actorUser: user(PERSON) }] } },
      events: notifying(role),
    }),
  );
  assert.deepEqual(answers(matched.result), [['Role: Developers', 'yes']]);
});

test('an unknown recipient type with a long name is cut to what the page accepts', async () => {
  const { result } = await check(site({ events: notifying(n('X'.repeat(400))) }));
  assert.equal(result.entries[0].answer, 'unknown');
  assert.equal(result.entries[0].recipient, 'X'.repeat(255));
});

test("an email address entry is unknown: the check can't tell whose address it is", async () => {
  const { result } = await check(
    site({ events: notifying(n('EmailAddress', { parameter: 'team@example.com' })) }),
  );
  assert.deepEqual(result.entries, [
    {
      recipient: 'Email address',
      answer: 'unknown',
      reason: "An email address: the check can't tell whose it is.",
    },
  ]);
  assert.equal(result.outcome, 'unknown');
});

test('an app or customer account is refused, as the people search never offers one', async () => {
  for (const accountType of ['app', 'customer']) {
    await assert.rejects(
      check(site({ account: { ...site().account, accountType }, events: notifying(role) })),
      { message: 'Choose a person, not an app or customer account.' },
    );
  }
  const person = await check(
    site({ account: { ...site().account, accountType: 'atlassian' }, events: notifying(role) }),
  );
  assert.equal(person.result.outcome, 'not-eligible');
});

test("a failed component read leaves the others to answer: another component's lead is still yes", async () => {
  const two = withFields({
    components: [
      { id: '501', name: 'Backend' },
      { id: '502', name: 'Web' },
    ],
  });
  const led = await check(
    site({
      issue: two,
      components: { 501: { lead: user(PERSON) }, 502: new JiraHttpError(503) },
      events: notifying(n('ComponentLead')),
    }),
  );
  assert.deepEqual(led.result.entries, [
    { recipient: 'Component lead', answer: 'yes', reason: 'They lead Backend.' },
  ]);
  const notLed = await check(
    site({
      issue: two,
      components: { 501: { lead: user('someone') }, 502: new JiraHttpError(503) },
      events: notifying(n('ComponentLead')),
    }),
  );
  assert.deepEqual(answers(notLed.result), [['Component lead', 'unknown']]);
  assert.match(notLed.result.entries[0].reason, /^Couldn't check: /);
});

test('long names stay within what the page accepts: 255 per name, 500 per reason', async () => {
  const long = (c) => c.repeat(400);
  const components = ['a', 'b', 'c'].map((c, i) => ({ id: `50${i + 1}`, name: long(c) }));
  const { result } = await check(
    site({
      issue: withFields({ components }),
      components: Object.fromEntries(components.map((c) => [c.id, { lead: user(PERSON) }])),
      account: { ...site().account, displayName: long('P') },
      events: [
        {
          event: { id: '1', name: long('E') },
          notifications: [
            n('ComponentLead'),
            n('ProjectRole', { parameter: '10002', projectRole: { id: 10002, name: long('R') } }),
            n('User', { parameter: PERSON, user: { accountId: PERSON, displayName: long('U') } }),
            n('Group', { parameter: 'devs', group: { name: long('G'), groupId: 'g-devs' } }),
            n('UserCustomField', { parameter: 'customfield_1', field: { name: long('F') } }),
          ],
        },
      ],
    }),
  );
  assert.equal(result.entries[0].answer, 'yes');
  assert.equal(result.entries[0].reason, "They lead 3 of the work item's components.");
  assert.ok(result.person.length <= 255 && result.event.length <= 255);
  for (const e of result.entries) assert.ok(e.recipient.length <= 300 && e.reason.length <= 500);
  const { jira } = jiraFor(
    site({ people: [{ accountId: 'p-1', accountType: 'atlassian', displayName: long('N') }] }),
  );
  const { people } = await createService({ jira }).people(admin, { query: 'pat' });
  assert.equal(people[0].displayName.length, 255);
  const { jira: eventsJira } = jiraFor(
    site({ events: [{ event: { id: '1', name: long('E') }, notifications: [] }] }),
  );
  const listed = await createService({ jira: eventsJira }).events(admin, { issueKey: 'PLS-1' });
  assert.equal(listed.events[0].name.length, 255);
});

test("an account record Jira couldn't resolve leaves Active account unknown, never inactive", async () => {
  const { result } = await check(
    site({
      account: { accountId: PERSON, accountType: 'unknown', active: false },
      issue: withFields({ assignee: user(PERSON) }),
      events: notifying(n('CurrentAssignee')),
    }),
  );
  assert.equal(result.conditions[0].answer, 'unknown');
  assert.equal(result.outcome, 'unknown');
});

test('independent reads run together: the reads after the scheme, then every entry at once', async () => {
  // Each read waits until the test releases the whole wave in flight, so the waves show which
  // reads waited on which.
  let waiting = [];
  const world = site({
    roles: {
      10002: { actors: [{ actorUser: user('member-1') }] },
      10003: { actors: [{ actorUser: user('member-2') }] },
    },
    events: notifying(
      role,
      n('ProjectRole', { parameter: '10003', projectRole: { id: 10003, name: 'Testers' } }),
      n('AllWatchers'),
      n('Group', { parameter: 'devs', group: devs }),
      n('ComponentLead'),
      n('UserCustomField', { parameter: 'customfield_1', field: { name: 'Approvers' } }),
    ),
  });
  const { jira } = jiraFor(world);
  const gated = Object.fromEntries(
    Object.entries(jira).map(([name, read]) => [
      name,
      (...args) =>
        new Promise((resolve, reject) =>
          waiting.push({ name, go: () => read(...args).then(resolve, reject) }),
        ),
    ]),
  );
  const pending = createService({ jira: gated }).check(admin, {
    issueKey: 'PLS-1',
    eventId: '1',
    accountId: PERSON,
  });
  let settled = false;
  pending.finally(() => (settled = true)).catch(() => {});
  const waves = [];
  while (!settled) {
    await new Promise((r) => setTimeout(r, 1));
    if (!waiting.length) continue;
    const wave = waiting;
    waiting = [];
    waves.push(wave.map((w) => w.name).sort());
    wave.forEach((w) => w.go());
  }
  await pending;
  assert.deepEqual(waves, [
    ['administrator'],
    ['issue'],
    ['project'],
    ['scheme'],
    ['browse', 'issue', 'user'],
    ['component', 'groups', 'role', 'role', 'watchers'],
  ]);
});

test(
  'reads still out when the time budget runs out are unknown; the rest still answer',
  { timeout: 2000 },
  async () => {
    const world = site({
      issue: withFields({ assignee: user(PERSON) }),
      events: notifying(n('CurrentAssignee'), role),
    });
    const { jira } = jiraFor(world);
    const never = () => new Promise(() => {});
    const started = Date.now();
    const result = await createService({
      jira: { ...jira, role: never, browse: never },
      budgetMs: 30,
    }).check(admin, { issueKey: 'PLS-1', eventId: '1', accountId: PERSON });
    assert.ok(Date.now() - started < 1000);
    assert.deepEqual(result.entries, [
      { recipient: 'Assignee', answer: 'yes', reason: 'They are the assignee.' },
      {
        recipient: 'Role: Developers',
        answer: 'unknown',
        reason: "Couldn't check: Jira didn't answer in time.",
      },
    ]);
    assert.equal(result.conditions[1].answer, 'unknown');
    assert.equal(result.outcome, 'unknown');
  },
);

test(
  'the budget covers every read: the field values, the account, the space and the administrator check',
  { timeout: 3000 },
  async () => {
    const never = () => new Promise(() => {});
    const run = (world, reads, budgetMs = 30) => {
      const { jira } = jiraFor(world);
      return createService({ jira: { ...jira, ...reads }, budgetMs }).check(admin, {
        issueKey: 'PLS-1',
        eventId: '1',
        accountId: PERSON,
      });
    };
    const fieldWorld = site({
      issue: withFields({ assignee: user(PERSON) }),
      events: notifying(
        n('CurrentAssignee'),
        n('UserCustomField', { parameter: 'customfield_1', field: { name: 'Approvers' } }),
      ),
    });
    const { jira } = jiraFor(fieldWorld);
    let issueReads = 0;
    const fields = await run(fieldWorld, {
      issue: (...args) => (++issueReads === 2 ? never() : jira.issue(...args)),
    });
    assert.deepEqual(answers(fields), [
      ['Assignee', 'yes'],
      ['User field: Approvers', 'unknown'],
    ]);
    assert.equal(fields.entries[1].reason, "Couldn't check: Jira didn't answer in time.");

    const account = await run(fieldWorld, { user: never });
    assert.equal(account.conditions[0].answer, 'unknown');

    await assert.rejects(run(fieldWorld, { scheme: never }), {
      message: "Jira didn't answer in time.",
    });
    const started = Date.now();
    await assert.rejects(run(fieldWorld, { administrator: never }, 50), {
      message: "Jira didn't answer in time.",
    });
    assert.ok(Date.now() - started < 1000);
  },
);

test('the people search says when more people match than it shows', async () => {
  const many = (count, accountType = 'atlassian') =>
    Array.from({ length: count }, (_, i) => ({
      accountId: `p-${i}`,
      accountType,
      displayName: `Pat ${i}`,
    }));
  const search = async (people) => {
    const { jira } = jiraFor(site({ people }));
    return createService({ jira }).people(admin, { query: 'pat' });
  };
  const few = await search(many(3));
  assert.equal(few.people.length, 3);
  assert.equal(few.more, false);
  const over = await search(many(21));
  assert.equal(over.people.length, 20);
  assert.equal(over.more, true);
  // A full page of apps and customers may hide people past it.
  const hidden = await search(many(50, 'customer'));
  assert.deepEqual(hidden, { people: [], more: true });
});

test('bounds: over 100 entries is refused; the 21st role and over 20 components are unknown; each component is read once', async () => {
  await assert.rejects(
    check(site({ events: notifying(...Array.from({ length: 101 }, () => n('Reporter'))) })),
    /more than 100 recipients/,
  );
  const roles = Array.from({ length: 21 }, (_, i) =>
    n('ProjectRole', {
      parameter: String(20001 + i),
      projectRole: { id: 20001 + i, name: `R${i}` },
    }),
  );
  const many = await check(
    site({
      roles: Object.fromEntries(roles.map((r) => [r.parameter, { actors: [] }])),
      events: notifying(...roles),
    }),
  );
  assert.deepEqual(
    many.result.entries.map((e) => e.answer),
    [...Array(20).fill('no'), 'unknown'],
  );
  const lots = Array.from({ length: 21 }, (_, i) => ({ id: String(600 + i), name: `C${i}` }));
  const wide = await check(
    site({ issue: withFields({ components: lots }), events: notifying(n('ComponentLead')) }),
  );
  assert.deepEqual(answers(wide.result), [['Component lead', 'unknown']]);
  const twice = await check(site({ events: notifying(n('ComponentLead'), n('ComponentLead')) }));
  assert.equal(twice.calls.filter(([name]) => name === 'component').length, 1);
});

test('an event with no recipients notifies no one', async () => {
  const { result } = await check(site());
  assert.equal(result.outcome, 'not-eligible');
  assert.equal(result.summary, 'No one is notified of this event in this space.');
  assert.deepEqual(result.entries, []);
});

test('a team-managed Software space is checked; other space types are refused', async () => {
  const team = await check(
    site({ project: { ...site().project, style: 'next-gen' }, events: notifying(n('Reporter')) }),
  );
  assert.equal(team.result.outcome, 'not-eligible');
  assert.deepEqual(answers(team.result), [['Reporter', 'no']]);
  for (const projectTypeKey of ['business', 'service_desk'])
    await assert.rejects(
      check(site({ project: { ...site().project, projectTypeKey } })),
      /Jira software spaces only/,
    );
});

test('only a Jira administrator gets past the first read', async () => {
  const { jira, calls } = jiraFor(site({ administrator: { globalPermissions: [] } }));
  const service = createService({ jira });
  await assert.rejects(
    service.check(admin, { issueKey: 'PLS-1', eventId: '1', accountId: PERSON }),
    /Only Jira administrators/,
  );
  await assert.rejects(service.events(admin, { issueKey: 'PLS-1' }), /Only Jira administrators/);
  assert.deepEqual(calls, [['administrator'], ['administrator']]);
});

test('malformed inputs are refused after the administrator check and before any other read', async () => {
  for (const [payload, error] of [
    [null, /Enter a work item key/],
    [{ issueKey: 'not a key', eventId: '1', accountId: PERSON }, /such as ABC-123/],
    [{ issueKey: 'PLS-1', eventId: '1', accountId: PERSON, extra: 1 }, /does not accept/],
    [{ issueKey: 'PLS-1', eventId: '1', accountId: 'a b' }, /Choose the person/],
    [
      { issueKey: 'PLS-1', eventId: '1', accountId: PERSON, changedBy: 'x/y' },
      /who made the change/,
    ],
    [{ issueKey: 'PLS-1', eventId: 'x', accountId: PERSON }, /Choose an event/],
    [{ issueKey: 'PLS-1', accountId: PERSON }, /Choose an event/],
  ]) {
    const { jira, calls } = jiraFor(site());
    await assert.rejects(createService({ jira }).check(admin, payload), error);
    assert.deepEqual(calls, [['administrator']], JSON.stringify(payload));
  }
  const { jira, calls } = jiraFor(site());
  await assert.rejects(createService({ jira }).check({}, {}), /Open this app from Jira settings/);
  assert.deepEqual(calls, []);
});

test('a people search takes 2 to 100 characters, says which limit was missed, and reads nothing else', async () => {
  for (const [query, error] of [
    ['a', 'Type at least two characters of a name.'],
    ['x'.repeat(101), 'Type at most 100 characters of a name.'],
  ]) {
    const { jira, calls } = jiraFor(site());
    await assert.rejects(createService({ jira }).people(admin, { query }), { message: error });
    assert.deepEqual(calls, [['administrator']]);
  }
  const { jira, calls } = jiraFor(site());
  await createService({ jira }).people(admin, { query: 'x'.repeat(100) });
  assert.deepEqual(calls.at(-1), ['searchUsers', 'x'.repeat(100)]);
});

test('a lowercase key is read as the work item it names', async () => {
  const { calls } = await check(site({ events: notifying(n('Reporter')) }), {
    issueKey: ' pls-1 ',
  });
  assert.equal(calls[1][1], 'PLS-1');
});

test("refusals name what the administrator can't see or what is missing", async () => {
  await assert.rejects(
    check(site({ issue: new JiraHttpError(404) })),
    /You can't see PLS-1, or it doesn't exist/,
  );
  await assert.rejects(check(site({ events: new JiraHttpError(404) })), /no notification scheme/);
  await assert.rejects(
    check(site(), { eventId: '2' }),
    /isn't in this space's notification scheme/,
  );
  await assert.rejects(
    check(site({ account: () => new JiraHttpError(404), events: notifying(n('Reporter')) })),
    /No Jira user has that account/,
  );
});

test('the events list names the space and its events', async () => {
  const { jira } = jiraFor(
    site({
      events: [
        { event: { id: '1', name: 'Issue Created' }, notifications: [] },
        { event: { id: '2', name: 'Issue Updated' }, notifications: [] },
      ],
    }),
  );
  assert.deepEqual(await createService({ jira }).events(admin, { issueKey: 'PLS-1' }), {
    events: [
      { id: '1', name: 'Issue Created' },
      { id: '2', name: 'Issue Updated' },
    ],
  });
});
