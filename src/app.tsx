import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Box,
  Heading,
  Inline,
  Label,
  List,
  ListItem,
  LoadingButton,
  Lozenge,
  SectionMessage,
  Select,
  Stack,
  Text,
  Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { PublicResponseError, isRecord, isText, unwrapResponse } from './shared/response.mjs';

type Answer = 'yes' | 'no' | 'unknown';
type Outcome = 'eligible' | 'not-eligible' | 'unknown';
interface Event {
  id: string;
  name: string;
}
interface Result {
  outcome: Outcome;
  summary: string;
  issueKey: string;
  event: string;
  person: string;
  conditions: { condition: string; answer: Answer }[];
  entries: { recipient: string; answer: Answer; reason: string }[];
}

const answers: Answer[] = ['yes', 'no', 'unknown'];
const outcomes: Outcome[] = ['eligible', 'not-eligible', 'unknown'];
const isAnswer = (v: unknown): v is Answer => answers.includes(v as Answer);

function readEvents(value: unknown): Event[] {
  if (!isRecord(value) || !Array.isArray(value.events)) throw Error('Invalid response');
  return value.events.map((e) => {
    if (!isRecord(e) || !isText(e.id, 20) || !isText(e.name, 255)) throw Error('Invalid response');
    return { id: e.id, name: e.name };
  });
}

function readResult(value: unknown): Result {
  const bad = () => Error('Invalid response');
  if (
    !isRecord(value) ||
    !outcomes.includes(value.outcome as Outcome) ||
    !isText(value.summary, 500) ||
    !isText(value.issueKey, 80) ||
    !isText(value.event, 255) ||
    !isText(value.person, 255) ||
    !Array.isArray(value.conditions) ||
    !Array.isArray(value.entries)
  )
    throw bad();
  return {
    outcome: value.outcome as Outcome,
    summary: value.summary,
    issueKey: value.issueKey,
    event: value.event,
    person: value.person,
    conditions: value.conditions.map((c) => {
      if (!isRecord(c) || !isText(c.condition, 100) || !isAnswer(c.answer)) throw bad();
      return { condition: c.condition, answer: c.answer };
    }),
    entries: value.entries.map((e) => {
      if (
        !isRecord(e) ||
        !isText(e.recipient, 300) ||
        !isAnswer(e.answer) ||
        !isText(e.reason, 500)
      )
        throw bad();
      return { recipient: e.recipient, answer: e.answer, reason: e.reason };
    }),
  };
}

interface Person {
  accountId: string;
  displayName: string;
  active: boolean;
}

function readPeople(value: unknown): { people: Person[]; more: boolean } {
  if (!isRecord(value) || !Array.isArray(value.people) || typeof value.more !== 'boolean')
    throw Error('Invalid response');
  const people = value.people.map((p) => {
    if (
      !isRecord(p) ||
      !isText(p.accountId, 128) ||
      !isText(p.displayName, 255) ||
      typeof p.active !== 'boolean'
    )
      throw Error('Invalid response');
    return { accountId: p.accountId, displayName: p.displayName, active: p.active };
  });
  return { people, more: value.more };
}

const message = (error: unknown) =>
  error instanceof PublicResponseError ? error.message : 'Connection failed. Try again.';

const outcomeText: Record<
  Outcome,
  { title: string; appearance: 'success' | 'information' | 'warning' }
> = {
  eligible: { title: 'Eligible', appearance: 'success' },
  'not-eligible': { title: 'Not eligible', appearance: 'information' },
  unknown: { title: 'Cannot determine', appearance: 'warning' },
};
const answerText: Record<Answer, { text: string; appearance: 'success' | 'default' | 'moved' }> = {
  yes: { text: 'Yes', appearance: 'success' },
  no: { text: 'No', appearance: 'default' },
  unknown: { text: 'Unknown', appearance: 'moved' },
};

/**
 * Finds people through the app, then lets the administrator choose one. Jira's own user picker
 * searches as the administrator, who may lack Browse users and groups and would find no one.
 */
function PersonField({
  id,
  label,
  choosePrompt,
  description,
  onChange,
}: {
  id: string;
  label: string;
  choosePrompt: string;
  description?: string;
  onChange: (accountId: string | null) => void;
}) {
  // The name as the field shows it, read by Find even when the last key hasn't been rendered yet.
  const query = useRef('');
  const [people, setPeople] = useState<Person[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // An answer that arrives after the field closed (Load events, a new work item) chooses no one.
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  function choose(accountId: string | null) {
    setChosen(accountId);
    onChange(accountId);
  }

  async function find() {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNote(null);
    setPeople(null);
    choose(null);
    const asked = query.current;
    // An answer for a name the field no longer shows is dropped too: its people aren't who was typed.
    const wanted = () => alive.current && asked === query.current;
    try {
      const answer = readPeople(unwrapResponse(await invoke<unknown>('people', { query: asked })));
      if (!wanted()) return;
      const found = answer.people;
      setPeople(found);
      if (!found.length)
        setError(
          answer.more
            ? 'Only apps or customers matched first. Type more of their name.'
            : 'No one matches. Try part of their name.',
        );
      else {
        // A cut-off page may hide the right person, so its only match isn't chosen for them.
        if (answer.more) setNote('More people match. Type more of their name.');
        else if (found.length === 1) {
          choose(found[0]?.accountId ?? null);
          setNote(`Chose ${found[0]?.displayName ?? 'them'}.`);
        }
      }
    } catch (e) {
      if (wanted()) setError(message(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  const options = (people ?? []).map((p) => ({
    label: p.active ? p.displayName : `${p.displayName} (deactivated)`,
    value: p.accountId,
  }));
  return (
    <Stack space="space.050">
      <Label labelFor={`${id}-name`}>{label}</Label>
      <Inline space="space.100" alignBlock="center">
        {/*
          No text field here has a `value`: UI Kit puts one that does back to its last rendered text
          after each key, until the next render crosses the bridge, so a key pressed meanwhile would
          lose letters. The page never changes the text itself; new person fields start empty.
        */}
        <Textfield
          id={`${id}-name`}
          placeholder="Part of their name"
          onChange={(e) => {
            query.current = e.target.value;
          }}
        />
        <LoadingButton onClick={() => void find()} isLoading={busy}>
          {`Find ${id === 'person' ? 'person' : 'who made the change'}`}
        </LoadingButton>
      </Inline>
      {people && people.length > 0 && (
        <Stack space="space.050">
          <Label labelFor={id}>{choosePrompt}</Label>
          <Select
            inputId={id}
            placeholder="Choose from the people found"
            options={options}
            value={options.find((o) => o.value === chosen) ?? null}
            onChange={(o: unknown) => {
              const value = isRecord(o) && typeof o.value === 'string' ? o.value : null;
              choose(value);
              const person = people.find((p) => p.accountId === value);
              setNote(person ? `Chose ${person.displayName}.` : null);
            }}
          />
        </Stack>
      )}
      {description && <Text>{description}</Text>}
      <Box role="status">
        {error && <Text color="color.text.danger">{error}</Text>}
        {note && <Text>{note}</Text>}
      </Box>
    </Stack>
  );
}

function App() {
  const [issueKey, setIssueKey] = useState('');
  // The work item as its field shows it. A press can come before the last key's render reaches the
  // page, whose buttons then still hold the render before it: Load events and Check read this.
  const workItem = useRef('');
  const [events, setEvents] = useState<Event[] | null>(null);
  const [eventId, setEventId] = useState<string | null>(null);
  const [person, setPerson] = useState<string | null>(null);
  const [changedBy, setChangedBy] = useState<string | null>(null);
  const [busy, setBusy] = useState<'events' | 'check' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  // Bumped whenever an input changes: an answer asked for before then is about other inputs.
  const generation = useRef(0);

  /** Clears what the inputs led to; returns the new generation. */
  function inputsChanged() {
    setError(null);
    setResult(null);
    return ++generation.current;
  }

  async function loadEvents() {
    if (busy) return;
    setBusy('events');
    const mine = inputsChanged();
    setEvents(null);
    setEventId(null);
    // The person fields close with the events, so their choices go too.
    setPerson(null);
    setChangedBy(null);
    try {
      const loaded = readEvents(
        unwrapResponse(await invoke<unknown>('events', { issueKey: workItem.current })),
      );
      if (mine === generation.current) setEvents(loaded);
    } catch (e) {
      if (mine === generation.current) setError(message(e));
    } finally {
      setBusy(null);
    }
  }

  async function check() {
    // The event and the people chosen are for the work item rendered, not one typed since.
    if (busy || issueKey !== workItem.current) return;
    if (!person || !eventId) {
      setError('Choose the person to check and an event.');
      return;
    }
    setBusy('check');
    const mine = inputsChanged();
    try {
      const payload = { issueKey, eventId, accountId: person, ...(changedBy ? { changedBy } : {}) };
      const checked = readResult(unwrapResponse(await invoke<unknown>('check', payload)));
      if (mine === generation.current) setResult(checked);
    } catch (e) {
      if (mine === generation.current) setError(message(e));
    } finally {
      setBusy(null);
    }
  }

  const options = (events ?? []).map((e) => ({ label: e.name, value: e.id }));
  return (
    <Stack space="space.200">
      <Text>
        Check whether a person would be notified of an event on a work item, and why, from the
        space&apos;s notification scheme.
      </Text>
      <Stack space="space.050">
        <Label labelFor="work-item">Work item</Label>
        <Textfield
          id="work-item"
          placeholder="ABC-123"
          onChange={(e) => {
            workItem.current = e.target.value;
            setIssueKey(e.target.value);
            inputsChanged();
            setEvents(null);
            setEventId(null);
            setPerson(null);
            setChangedBy(null);
          }}
        />
      </Stack>
      <Inline>
        <LoadingButton
          onClick={() => void loadEvents()}
          isLoading={busy === 'events'}
          isDisabled={busy === 'check'}
        >
          Load events
        </LoadingButton>
      </Inline>
      {events && (
        <Stack space="space.200">
          <Stack space="space.050">
            <Label labelFor="event">Event</Label>
            <Select
              inputId="event"
              placeholder="Choose an event"
              options={options}
              value={options.find((o) => o.value === eventId) ?? null}
              onChange={(o: unknown) => {
                if (isRecord(o) && typeof o.value === 'string') setEventId(o.value);
                inputsChanged();
              }}
            />
          </Stack>
          <PersonField
            id="person"
            label="Person to check"
            choosePrompt="Choose the person to check"
            onChange={(accountId) => {
              setPerson(accountId);
              inputsChanged();
            }}
          />
          <PersonField
            id="changed-by"
            label="Who made the change (optional)"
            choosePrompt="Choose who made the change"
            description="Needed for scheme entries that notify the person who made the change."
            onChange={(accountId) => {
              setChangedBy(accountId);
              inputsChanged();
            }}
          />
          <Inline>
            <LoadingButton
              appearance="primary"
              onClick={() => void check()}
              isLoading={busy === 'check'}
            >
              Check
            </LoadingButton>
          </Inline>
        </Stack>
      )}
      {/* Announced when it changes: the error, or the outcome. */}
      <Box role="status">
        {error && <SectionMessage appearance="error">{error}</SectionMessage>}
        {result && (
          <SectionMessage
            appearance={outcomeText[result.outcome].appearance}
            title={outcomeText[result.outcome].title}
          >
            <Text>{`${result.person || 'This person'}, ${result.event}, ${result.issueKey}: ${result.summary}`}</Text>
          </SectionMessage>
        )}
      </Box>
      {result && (
        <Stack space="space.200">
          <Heading as="h2">Conditions</Heading>
          <List type="unordered">
            {result.conditions.map((c) => (
              <ListItem key={c.condition}>
                <Inline space="space.100">
                  <Lozenge appearance={answerText[c.answer].appearance}>
                    {answerText[c.answer].text}
                  </Lozenge>
                  <Text>{c.condition}</Text>
                </Inline>
              </ListItem>
            ))}
          </List>
          <Heading as="h2">Scheme entries for this event</Heading>
          {result.entries.length ? (
            <List type="unordered">
              {result.entries.map((e, i) => (
                <ListItem key={`${i}`}>
                  <Inline space="space.100">
                    <Lozenge appearance={answerText[e.answer].appearance}>
                      {answerText[e.answer].text}
                    </Lozenge>
                    <Text>{`${e.recipient}: ${e.reason}`}</Text>
                  </Inline>
                </ListItem>
              ))}
            </List>
          ) : (
            <Text>No one is notified of this event in this space.</Text>
          )}
          <Heading as="h2">Not visible to this check</Heading>
          <List type="unordered">
            <ListItem>
              <Text>The person&apos;s personal notification settings.</Text>
            </ListItem>
            <ListItem>
              <Text>
                Whether they made the change themselves, unless you chose who did: Jira notifies
                people of their own changes only if their settings say so.
              </Text>
            </ListItem>
            <ListItem>
              <Text>Whether an email was sent, batched or delivered.</Text>
            </ListItem>
            <ListItem>
              <Text>
                What the configuration was when a past event happened: this is today&apos;s
                configuration.
              </Text>
            </ListItem>
          </List>
        </Stack>
      )}
    </Stack>
  );
}
ForgeReconciler.render(<App />);
