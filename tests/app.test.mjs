// The real src/app.tsx through the real @forge/react reconciler against a fake host bridge: what
// the page sends and shows for each answer.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { deferred, mount, ok, refused, tick } from './support/ui-render.mjs';

const found = (list, more = false) => ok({ people: list, more });

const events = {
  events: [
    { id: '1', name: 'Issue Created' },
    { id: '2', name: 'Issue Updated' },
  ],
};
const result = {
  outcome: 'eligible',
  summary: 'A scheme entry includes them, and they can browse the work item.',
  issueKey: 'PLS-1',
  event: 'Issue Created',
  person: 'Pat',
  conditions: [
    { condition: 'Active account', answer: 'yes' },
    { condition: 'Can browse the work item', answer: 'yes' },
  ],
  entries: [
    { recipient: 'Assignee', answer: 'yes', reason: 'They are the assignee.' },
    { recipient: 'Group: devs', answer: 'unknown', reason: "Couldn't check: Jira did not answer." },
  ],
};
const people = {
  pat: [{ accountId: 'person-1', displayName: 'Pat', active: true }],
  sam: [{ accountId: 'changer-1', displayName: 'Sam', active: true }],
  al: [
    { accountId: 'al-1', displayName: 'Al One', active: true },
    { accountId: 'al-2', displayName: 'Al Two', active: false },
  ],
};
const answer = (name, payload) =>
  name === 'events'
    ? ok(events)
    : name === 'people'
      ? ok({ people: people[payload.query] ?? [], more: false })
      : ok(result);

/** The page's own people searches answer from `people`; everything else from `rest`. */
const withPeople = (rest) => (name, payload, n) =>
  name === 'people'
    ? ok({ people: people[payload.query] ?? [], more: false })
    : rest(name, payload, n);
const lastCheck = (ui) => ui.invokes.filter((i) => i.name === 'check').at(-1);

async function ready(ui, { changedBy } = {}) {
  await ui.type('work-item', 'PLS-1');
  await ui.press('Load events');
  ui.all('Select')[0].props.onChange({ label: 'Issue Created', value: '1' });
  await ui.type('person-name', 'pat');
  await ui.press('Find person');
  if (changedBy) {
    await ui.type('changed-by-name', 'sam');
    await ui.press('Find who made the change');
  }
  await tick();
}

test('people are found through the app: one match is chosen, several are offered, none is said', async () => {
  const ui = await mount('app.tsx', { answer });
  await ui.type('work-item', 'PLS-1');
  await ui.press('Load events');
  await ui.type('person-name', 'al');
  await ui.press('Find person');
  assert.deepEqual(ui.invokes.at(-1), { name: 'people', payload: { query: 'al' } });
  const picker = ui.all('Select').find((s) => String(s.props.inputId).endsWith('person'));
  assert.deepEqual(picker.props.options, [
    { label: 'Al One', value: 'al-1' },
    { label: 'Al Two (deactivated)', value: 'al-2' },
  ]);
  assert.equal(picker.props.value, null);
  ui.all('Select')[0].props.onChange({ label: 'Issue Created', value: '1' });
  picker.props.onChange({ label: 'Al Two (deactivated)', value: 'al-2' });
  await tick();
  await ui.press('Check');
  assert.equal(lastCheck(ui).payload.accountId, 'al-2');

  await ui.type('person-name', 'nobody');
  await ui.press('Find person');
  assert.equal(
    ui.all('Select').filter((s) => String(s.props.inputId).endsWith('person')).length,
    0,
  );
  assert.match(ui.text(), /No one matches\. Try part of their name\./);
  await ui.press('Check');
  assert.equal(ui.count('check'), 1, 'a cleared choice sends no check');
});

test('nothing is read until asked; then the events of the work item are listed', async () => {
  const ui = await mount('app.tsx', { answer });
  assert.equal(ui.invokes.length, 0);
  assert.equal(ui.all('Select').length, 0);
  await ui.type('work-item', 'pls-1');
  await ui.press('Load events');
  assert.deepEqual(ui.invokes, [{ name: 'events', payload: { issueKey: 'pls-1' } }]);
  assert.deepEqual(ui.all('Select')[0].props.options, [
    { label: 'Issue Created', value: '1' },
    { label: 'Issue Updated', value: '2' },
  ]);
});

test('a check sends the inputs and shows the outcome, each entry and what the check cannot see', async () => {
  const ui = await mount('app.tsx', { answer });
  await ready(ui, { changedBy: 'changer-1' });
  await ui.press('Check');
  assert.deepEqual(lastCheck(ui), {
    name: 'check',
    payload: { issueKey: 'PLS-1', eventId: '1', accountId: 'person-1', changedBy: 'changer-1' },
  });
  assert.deepEqual(ui.messages(), [
    {
      appearance: 'success',
      title: 'Eligible',
      text: 'Pat, Issue Created, PLS-1: A scheme entry includes them, and they can browse the work item.',
    },
  ]);
  const text = ui.text();
  assert.match(text, /YesAssignee: They are the assignee\./);
  assert.match(text, /UnknownGroup: devs: Couldn't check: Jira did not answer\./);
  assert.match(text, /YesCan browse the work item/);
  assert.match(text, /personal notification settings/);
  assert.match(text, /today's configuration/);
});

test('without "changed by" the payload leaves it out', async () => {
  const ui = await mount('app.tsx', { answer });
  await ready(ui);
  await ui.press('Check');
  assert.deepEqual(lastCheck(ui).payload, {
    issueKey: 'PLS-1',
    eventId: '1',
    accountId: 'person-1',
  });
});

test('each outcome has its own title', async () => {
  for (const [outcome, appearance, title] of [
    ['not-eligible', 'information', 'Not eligible'],
    ['unknown', 'warning', 'Cannot determine'],
  ]) {
    const ui = await mount('app.tsx', {
      answer: withPeople((name) => (name === 'events' ? ok(events) : ok({ ...result, outcome }))),
    });
    await ready(ui);
    await ui.press('Check');
    assert.deepEqual(
      ui.messages().map((m) => [m.appearance, m.title]),
      [[appearance, title]],
    );
  }
});

test('checking without a person asks for one and sends nothing', async () => {
  const ui = await mount('app.tsx', { answer });
  await ui.type('work-item', 'PLS-1');
  await ui.press('Load events');
  await ui.press('Check');
  assert.equal(ui.count('check'), 0);
  assert.deepEqual(ui.messages(), [
    { appearance: 'error', title: null, text: 'Choose the person to check and an event.' },
  ]);
});

test("a refusal shows the resolver's message; a failure or a malformed answer a fixed one", async () => {
  const refusal = await mount('app.tsx', {
    answer: () => refused('Only Jira administrators can use Notification Helper.'),
  });
  await refusal.press('Load events');
  assert.equal(refusal.messages()[0].text, 'Only Jira administrators can use Notification Helper.');

  for (const bad of [
    () => {
      throw Error('socket hang up');
    },
    (name) => (name === 'events' ? ok(events) : ok({ ...result, outcome: 'maybe' })),
    (name) => (name === 'events' ? ok(events) : ok({ ...result, entries: [{ recipient: 1 }] })),
  ]) {
    const ui = await mount('app.tsx', { answer: withPeople(bad) });
    await ui.type('work-item', 'PLS-1');
    await ui.press('Load events');
    if (ui.all('Select').length) {
      await ready(ui);
      await ui.press('Check');
    }
    assert.equal(ui.messages().at(-1).text, 'Connection failed. Try again.');
    assert.doesNotMatch(ui.text(), /socket/);
  }
});

test('a malformed people answer shows the fixed message and offers no one', async () => {
  const ui = await mount('app.tsx', {
    answer: (name) =>
      name === 'events' ? ok(events) : ok({ people: [{ accountId: 'x', displayName: 2 }] }),
  });
  await ui.type('work-item', 'PLS-1');
  await ui.press('Load events');
  await ui.type('person-name', 'pat');
  await ui.press('Find person');
  assert.match(ui.text(), /Connection failed\. Try again\./);
  assert.equal(ui.all('Select').length, 1);
});

/**
 * One of the page's text fields as Jira shows it: a field given a `value` is put back to the last
 * one the page received after each key, until the render that key caused arrives. Here that render
 * always arrives one key late, as on a slow machine. A field without a `value` keeps what was
 * typed, unless the page replaces it with a new field (another key), which starts with its
 * `defaultValue`. A real browser proves the same in the hosted journey NH-05.
 */
function hostField(ui, id) {
  const bridge = ui.bridge;
  const field = () => ui.all('Textfield').find((t) => String(t.props.id).endsWith(id));
  // A field the page doesn't show has no text: null.
  const rendered = () => {
    const { key = null, props = null } = field() ?? {};
    return { key, props: props && { ...props } };
  };
  const initial = ({ props }) => props && (props.value ?? props.defaultValue ?? '');
  const onItsWay = [];
  let received = rendered();
  let shown = initial(received);
  ui.bridge = async (cmd, data) => {
    const answered = await bridge(cmd, data);
    if (cmd === 'reconcile') onItsWay.push(rendered());
    return answered;
  };
  const show = () => {
    if (received.props && 'value' in received.props) shown = received.props.value;
  };
  const arrive = (count) => {
    for (const next of onItsWay.splice(0, count)) {
      if (next.key !== received.key) shown = initial(next);
      received = next;
      show();
    }
  };
  return {
    shown: () => shown,
    /** One key: a character, or Backspace. The renders of the keys before it arrive after it. */
    async press(key) {
      const late = onItsWay.length;
      const typed = key === 'Backspace' ? shown.slice(0, -1) : shown + key;
      shown = typed;
      show();
      field().props.onChange({ target: { value: typed } });
      await tick();
      arrive(late);
    },
    settle: () => arrive(onItsWay.length),
  };
}

test('a work item typed faster than the page renders is shown and loaded whole', async () => {
  const ui = await mount('app.tsx', { answer });
  const field = hostField(ui, 'work-item');
  assert.equal(field.shown(), '');
  for (const key of 'PLS-1234') await field.press(key);
  field.settle();
  assert.equal(field.shown(), 'PLS-1234');
  await ui.press('Load events');
  field.settle();
  assert.deepEqual(ui.invokes, [{ name: 'events', payload: { issueKey: 'PLS-1234' } }]);
  // Loading, and choosing an event and a person, leave the text as typed.
  ui.all('Select')[0].props.onChange({ label: 'Issue Created', value: '1' });
  await ui.type('person-name', 'pat');
  await ui.press('Find person');
  field.settle();
  assert.equal(field.shown(), 'PLS-1234');
  await ui.press('Check');
  assert.equal(lastCheck(ui).payload.issueKey, 'PLS-1234');
  // Deleted key by key, it is empty, and Load events sends that.
  for (let i = 0; i < 8; i++) await field.press('Backspace');
  field.settle();
  assert.equal(field.shown(), '');
  await ui.press('Load events');
  assert.deepEqual(ui.invokes.at(-1), { name: 'events', payload: { issueKey: '' } });
});

test('a name typed faster than the page renders is shown and searched whole, in both person fields', async () => {
  const several = { ...people, 'pat smith': people.al };
  const ui = await mount('app.tsx', {
    answer: (name, payload) => (name === 'people' ? found(several[payload.query]) : ok(events)),
  });
  await ui.type('work-item', 'PLS-1');
  await ui.press('Load events');
  for (const [id, button] of [
    ['person', 'Find person'],
    ['changed-by', 'Find who made the change'],
  ]) {
    const field = hostField(ui, `${id}-name`);
    for (const key of 'pat smith') await field.press(key);
    field.settle();
    assert.equal(field.shown(), 'pat smith');
    await ui.press(button);
    assert.deepEqual(ui.invokes.at(-1), { name: 'people', payload: { query: 'pat smith' } });
    // Choosing someone leaves the name as typed.
    const picker = ui.all('Select').find((s) => String(s.props.inputId).endsWith(id));
    picker.props.onChange({ label: 'Al One', value: 'al-1' });
    await tick();
    field.settle();
    assert.equal(field.shown(), 'pat smith');
    // Searching again without typing sends the name still shown.
    await ui.press(button);
    assert.equal(ui.count('people'), id === 'person' ? 2 : 4);
    assert.deepEqual(ui.invokes.at(-1), { name: 'people', payload: { query: 'pat smith' } });
  }
  // Loading events again starts both person fields again, empty, and a search sends that.
  const person = hostField(ui, 'person-name');
  const changer = hostField(ui, 'changed-by-name');
  await person.press('x');
  await ui.press('Load events');
  person.settle();
  changer.settle();
  assert.deepEqual([person.shown(), changer.shown()], ['', '']);
  await ui.press('Find person');
  assert.deepEqual(ui.invokes.at(-1), { name: 'people', payload: { query: '' } });
});

test('a button pressed before the last key is rendered uses what the fields show', async () => {
  const ui = await mount('app.tsx', { answer });
  const typeInto = (id, value) =>
    ui
      .all('Textfield')
      .find((t) => String(t.props.id).endsWith(id))
      .props.onChange({ target: { value } });
  // The buttons the page still holds: the ones rendered before the last keys.
  const load = ui.button('Load events').node.props.onClick;
  typeInto('work-item', 'PLS-1');
  load();
  await tick();
  assert.deepEqual(ui.invokes, [{ name: 'events', payload: { issueKey: 'PLS-1' } }]);
  const find = ui.button('Find person').node.props.onClick;
  typeInto('person-name', 'pat');
  find();
  await tick();
  assert.deepEqual(ui.invokes.at(-1), { name: 'people', payload: { query: 'pat' } });
  ui.all('Select')[0].props.onChange({ label: 'Issue Created', value: '1' });
  await tick();
  // The event and the person were chosen for PLS-1: nothing is checked once the field says PLS-12.
  const check = ui.button('Check').node.props.onClick;
  typeInto('work-item', 'PLS-12');
  check();
  await tick();
  assert.equal(ui.count('check'), 0);
  assert.deepEqual(ui.messages(), []);
  assert.equal(ui.all('Select').length, 0);
});

test('changing the work item clears its events and the result', async () => {
  const ui = await mount('app.tsx', { answer });
  await ready(ui);
  await ui.press('Check');
  await ui.type('work-item', 'PLS-2');
  assert.equal(ui.all('Select').length, 0);
  assert.deepEqual(ui.messages(), []);
});

test('a new work item forgets the people chosen for the last one', async () => {
  const ui = await mount('app.tsx', { answer });
  await ready(ui, { changedBy: 'changer-1' });
  await ui.press('Check');
  await ui.type('work-item', 'PLS-2');
  await ui.press('Load events');
  ui.all('Select')[0].props.onChange({ label: 'Issue Created', value: '1' });
  await tick();
  await ui.press('Check');
  assert.equal(ui.count('check'), 1, 'no check with people the page no longer shows');
  assert.equal(ui.messages().at(-1).text, 'Choose the person to check and an event.');
});

test('the check button shows loading while it runs, and a second press sends nothing', async () => {
  const late = deferred();
  const ui = await mount('app.tsx', {
    answer: withPeople((name) => (name === 'events' ? ok(events) : late.promise)),
  });
  await ready(ui);
  await ui.pressTwice('Check');
  assert.equal(ui.count('check'), 1);
  assert.equal(ui.button('Check').loading, true);
  late.resolve(ok(result));
  await tick();
  assert.equal(ui.button('Check').loading, false);
  assert.equal(ui.messages()[0].title, 'Eligible');
});

/** The text of the page's live regions, which screen readers announce when it changes. */
const announced = (ui) =>
  ui
    .all('Box')
    .filter((b) => b.props.role === 'status')
    .map((b) => ui.textOf(b));

test('a person search answered after the fields closed chooses no one', async () => {
  const late = deferred();
  const ui = await mount('app.tsx', {
    answer: (name) =>
      name === 'events' ? ok(events) : name === 'people' ? late.promise : ok(result),
  });
  await ui.type('work-item', 'PLS-1');
  await ui.press('Load events');
  await ui.type('person-name', 'pat');
  ui.button('Find person').node.props.onClick();
  await tick();
  await ui.press('Load events');
  late.resolve(found(people.pat));
  await tick();
  ui.all('Select')[0].props.onChange({ label: 'Issue Created', value: '1' });
  await ui.press('Check');
  assert.equal(ui.count('check'), 0, 'no hidden person is checked');
  assert.equal(ui.messages().at(-1).text, 'Choose the person to check and an event.');
});

test('a person search answered after its name was changed is dropped, in both person fields', async () => {
  for (const [id, button] of [
    ['person', 'Find person'],
    ['changed-by', 'Find who made the change'],
  ])
    for (const [kind, settle] of [
      ['one match', (late) => late.resolve(found(people.pat))],
      ['several', (late) => late.resolve(found(people.al))],
      ['more than shown', (late) => late.resolve(found(people.pat, true))],
      ['no one', (late) => late.resolve(found([]))],
      ['a refusal', (late) => late.resolve(refused('Type at least two characters of a name.'))],
      ['a failure', (late) => late.reject(Error('socket hang up'))],
    ]) {
      const late = deferred();
      const ui = await mount('app.tsx', {
        answer: (name, payload) =>
          name === 'events'
            ? ok(events)
            : payload.query === 'pat'
              ? late.promise
              : found(people.sam),
      });
      await ui.type('work-item', 'PLS-1');
      await ui.press('Load events');
      await ui.type(`${id}-name`, 'pat');
      await ui.press(button);
      assert.equal(ui.button(button).loading, true);
      await ui.type(`${id}-name`, 'sam');
      settle(late);
      await tick();
      const label = `${id}, ${kind}`;
      assert.deepEqual(announced(ui), ['', '', ''], `${label}: nothing is announced`);
      assert.equal(ui.all('Select').length, 1, `${label}: only the event can be chosen`);
      assert.equal(ui.button(button).loading, false, `${label}: the search is over`);
      // The name now shown can be searched, and its answer is used.
      await ui.press(button);
      assert.deepEqual(ui.invokes.at(-1), { name: 'people', payload: { query: 'sam' } });
      assert.ok(announced(ui).includes('Chose Sam.'), label);
    }
});

test('a dropped person search leaves no one to check', async () => {
  const late = deferred();
  const ui = await mount('app.tsx', {
    answer: (name) =>
      name === 'events' ? ok(events) : name === 'people' ? late.promise : ok(result),
  });
  await ui.type('work-item', 'PLS-1');
  await ui.press('Load events');
  ui.all('Select')[0].props.onChange({ label: 'Issue Created', value: '1' });
  await ui.type('person-name', 'pat');
  await ui.press('Find person');
  await ui.type('person-name', 'sam');
  late.resolve(found(people.pat));
  await tick();
  await ui.press('Check');
  assert.equal(ui.count('check'), 0);
  assert.equal(ui.messages().at(-1).text, 'Choose the person to check and an event.');
});

test('a person search is used when its name is shown again by the time it answers', async () => {
  const late = deferred();
  const ui = await mount('app.tsx', {
    answer: (name) => (name === 'events' ? ok(events) : late.promise),
  });
  await ui.type('work-item', 'PLS-1');
  await ui.press('Load events');
  await ui.type('person-name', 'pat');
  await ui.press('Find person');
  await ui.type('person-name', 'patr');
  await ui.type('person-name', 'pat');
  late.resolve(found(people.pat));
  await tick();
  assert.ok(announced(ui).includes('Chose Pat.'));
});

test('events answered after the work item changed are not shown for the new one', async () => {
  for (const settle of [
    (late) => late.resolve(ok(events)),
    (late) => late.resolve(refused("You can't see PLS-1, or it doesn't exist.")),
    (late) => late.reject(Error('socket hang up')),
  ]) {
    const late = deferred();
    const ui = await mount('app.tsx', {
      answer: (name, payload) => (payload.issueKey === 'PLS-1' ? late.promise : ok(events)),
    });
    await ui.type('work-item', 'PLS-1');
    ui.button('Load events').node.props.onClick();
    await tick();
    await ui.type('work-item', 'OTHER-9');
    settle(late);
    await tick();
    assert.equal(ui.all('Select').length, 0);
    assert.deepEqual(announced(ui), ['']);
    assert.equal(ui.button('Load events').loading, false);
    await ui.press('Load events');
    assert.equal(ui.all('Select').length, 1);
  }
});

test('a check answered after an input changed is not shown', async () => {
  for (const change of [
    (ui) => ui.type('work-item', 'PLS-2'),
    async (ui) => {
      ui.all('Select')[0].props.onChange({ label: 'Issue Updated', value: '2' });
      await tick();
    },
    async (ui) => {
      await ui.type('person-name', 'al');
      await ui.press('Find person');
    },
  ]) {
    const late = deferred();
    const ui = await mount('app.tsx', {
      answer: withPeople((name) => (name === 'events' ? ok(events) : late.promise)),
    });
    await ready(ui);
    ui.button('Check').node.props.onClick();
    await tick();
    await change(ui);
    late.resolve(ok(result));
    await tick();
    assert.deepEqual(ui.messages(), []);
  }
});

test('an error goes when the work item it was about changes', async () => {
  const ui = await mount('app.tsx', {
    answer: () => refused("You can't see PLS-1, or it doesn't exist."),
  });
  await ui.type('work-item', 'PLS-1');
  await ui.press('Load events');
  assert.equal(ui.messages().length, 1);
  await ui.type('work-item', 'PLS-2');
  assert.deepEqual(ui.messages(), []);
});

test('Load events waits while a check runs', async () => {
  const late = deferred();
  const ui = await mount('app.tsx', {
    answer: withPeople((name) => (name === 'events' ? ok(events) : late.promise)),
  });
  await ready(ui);
  ui.button('Check').node.props.onClick();
  await tick();
  assert.equal(ui.button('Load events').disabled, true);
  late.resolve(ok(result));
  await tick();
  assert.equal(ui.button('Load events').disabled, false);
});

test('outcomes, errors and search results are announced', async () => {
  const ui = await mount('app.tsx', { answer });
  assert.ok(announced(ui).length >= 1, 'a live region is on the page from the start');
  await ui.type('work-item', 'PLS-1');
  await ui.press('Load events');
  await ui.type('person-name', 'nobody');
  await ui.press('Find person');
  assert.ok(announced(ui).some((t) => /No one matches/.test(t)));
  await ui.type('person-name', 'pat');
  await ui.press('Find person');
  assert.ok(announced(ui).some((t) => /Chose Pat/.test(t)));
  ui.all('Select')[0].props.onChange({ label: 'Issue Created', value: '1' });
  await ui.press('Check');
  assert.ok(announced(ui).some((t) => /^Pat, Issue Created, PLS-1: A scheme entry/.test(t)));

  const failing = await mount('app.tsx', {
    answer: () => refused('Only Jira administrators can use Notification Helper.'),
  });
  await failing.press('Load events');
  assert.ok(announced(failing).some((t) => /Only Jira administrators/.test(t)));
});

test('a person search error reads as an error', async () => {
  const ui = await mount('app.tsx', {
    answer: (name) =>
      name === 'events' ? ok(events) : refused('Type at least two characters of a name.'),
  });
  await ui.type('work-item', 'PLS-1');
  await ui.press('Load events');
  await ui.press('Find person');
  const error = ui
    .all('Text')
    .find((t) => ui.textOf(t) === 'Type at least two characters of a name.');
  assert.equal(error?.props.color, 'color.text.danger');
});

test('when more people match than are shown, the page says to type more', async () => {
  for (const [list, expected] of [
    [people.al, /More people match\. Type more of their name\./],
    [[], /Only apps or customers matched first\. Type more of their name\./],
  ]) {
    const ui = await mount('app.tsx', {
      answer: (name) => (name === 'events' ? ok(events) : found(list, true)),
    });
    await ui.type('work-item', 'PLS-1');
    await ui.press('Load events');
    await ui.type('person-name', 'al');
    await ui.press('Find person');
    assert.match(ui.text(), expected);
  }
});

test('one person on a cut-off page is offered, not chosen: the right one may be past the page', async () => {
  // Jira's page was full, and every row but Pat was an app or a customer.
  const ui = await mount('app.tsx', {
    answer: (name) =>
      name === 'events' ? ok(events) : name === 'people' ? found(people.pat, true) : ok(result),
  });
  await ui.type('work-item', 'PLS-1');
  await ui.press('Load events');
  ui.all('Select')[0].props.onChange({ label: 'Issue Created', value: '1' });
  await ui.type('person-name', 'pat');
  await ui.press('Find person');
  assert.ok(
    announced(ui).some((t) => t === 'More people match. Type more of their name.'),
    `the hint is announced alone, not: ${JSON.stringify(announced(ui))}`,
  );
  assert.doesNotMatch(ui.text(), /Chose/);
  const picker = () => ui.all('Select').find((s) => String(s.props.inputId).endsWith('person'));
  assert.deepEqual(picker().props.options, [{ label: 'Pat', value: 'person-1' }]);
  assert.equal(picker().props.value, null);
  await ui.press('Check');
  assert.equal(ui.count('check'), 0, 'no one was chosen, so nothing is checked');
  assert.equal(ui.messages().at(-1).text, 'Choose the person to check and an event.');

  // The administrator can still choose the one offered.
  picker().props.onChange({ label: 'Pat', value: 'person-1' });
  await tick();
  await ui.press('Check');
  assert.equal(lastCheck(ui).payload.accountId, 'person-1');
});

test("the not-visible list includes the person's own changes", async () => {
  const ui = await mount('app.tsx', { answer });
  await ready(ui);
  await ui.press('Check');
  assert.match(
    ui.text(),
    /Whether they made the change themselves, unless you chose who did: Jira notifies people of their own changes only if their settings say so\./,
  );
});
