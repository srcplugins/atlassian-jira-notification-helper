import { JiraHttpError, UserError, requireSoftwareSpace } from './shared/jira.mjs';
import { needsConsent } from './shared/resolver.mjs';
import { isRecord } from './shared/response.mjs';
import type { Jira } from './integration';
export { UserError };

type Reads = Pick<
  Jira,
  | 'administrator'
  | 'browse'
  | 'issue'
  | 'project'
  | 'scheme'
  | 'role'
  | 'component'
  | 'watchers'
  | 'user'
  | 'groups'
  | 'searchUsers'
>;

/** Yes, no, or unknown: whether one scheme entry names the person, or one condition holds. */
export type Answer = 'yes' | 'no' | 'unknown';
type Outcome = 'eligible' | 'not-eligible' | 'unknown';

const issueKeyPattern = /^[A-Z][A-Z0-9_]{1,49}-[1-9]\d{0,14}$/;
const accountIdPattern = /^[A-Za-z0-9:_-]{1,128}$/;
const eventIdPattern = /^[1-9]\d{0,9}$/;
const fieldIdPattern = /^customfield_\d{1,10}$/;
// Bounds on reads one check makes: an event past maxEntries is refused, and an entry past the
// other bounds is Unknown, never guessed.
const maxEntries = 100;
const maxRoles = 20;
const maxComponents = 20;
const maxFields = 20;
const maxPeople = 20;
// One page of the people search (integration.ts asks for 50).
const searchPage = 50;
const enterKey = 'Enter a work item key.';
const tooShort = 'Type at least two characters of a name.';

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const list = (value: unknown) => (Array.isArray(value) ? (value as unknown[]) : []);
const accountOf = (value: unknown) => (isRecord(value) ? text(value.accountId) : '');
const unreadable = () => new UserError('Jira returned unreadable data.');
// A name as shown: the page accepts names up to 255 characters, recipients 300 and reasons 500.
const shown = (value: unknown) => text(value).slice(0, 255);
/** A user value: null is no one, a user is their account, and anything else is unreadable. */
const userOf = (value: unknown) => {
  if (value === null) return '';
  const id = accountOf(value);
  if (!id) throw unreadable();
  return id;
};

interface Group {
  name: string;
  groupId: string;
}
const groupOf = (value: unknown): Group | null =>
  isRecord(value) && (text(value.name) || text(value.groupId))
    ? { name: text(value.name), groupId: text(value.groupId) }
    : null;
const sameGroup = (a: Group, b: Group) =>
  a.groupId && b.groupId ? a.groupId === b.groupId : Boolean(a.name) && a.name === b.name;

/** The invoking user from the admin page's context. Identity never comes from the payload. */
function adminContext(context: unknown) {
  if (!isRecord(context) || !text(context.accountId).trim())
    throw new UserError('Open this app from Jira settings.');
}

/** The payload with exactly the allowed keys; `missing` is the refusal when there is none. */
function fields(payload: unknown, missing: string, required: string[], optional: string[] = []) {
  if (!isRecord(payload)) throw new UserError(missing);
  const allowed = new Set([...required, ...optional]);
  if (Object.keys(payload).some((key) => !allowed.has(key)))
    throw new UserError('This check does not accept those inputs.');
  return payload;
}

function issueKey(value: unknown) {
  const key = text(value).trim().toUpperCase();
  if (!issueKeyPattern.test(key)) throw new UserError('Enter a work item key, such as ABC-123.');
  return key;
}

function accountId(value: unknown, what: string) {
  if (typeof value !== 'string' || !accountIdPattern.test(value))
    throw new UserError(`Choose ${what}.`);
  return value;
}

/** A refusal for one read becomes the given message; anything else stands. */
async function orRefused<T>(read: () => Promise<T>, statuses: number[], message: string) {
  try {
    return await read();
  } catch (error) {
    if (error instanceof JiraHttpError && statuses.includes(error.status))
      throw new UserError(message);
    throw error;
  }
}

/** The reason a read failed, safe to show: the public message, or a generic one. */
const failure = (error: unknown) =>
  error instanceof UserError ? error.message : 'Jira did not answer.';

/** What a scheme entry is called on the page, known before any read it needs can fail. */
function recipientOf(n: Record<string, unknown>) {
  const parameter = text(n.parameter);
  const type = text(n.notificationType);
  switch (type) {
    case 'CurrentAssignee':
      return 'Assignee';
    case 'Reporter':
      return 'Reporter';
    case 'CurrentUser':
      return 'Person who made the change';
    case 'ProjectLead':
      return 'Space lead';
    case 'ComponentLead':
      return 'Component lead';
    case 'AllWatchers':
      return 'Watchers';
    case 'User':
      return `User: ${(isRecord(n.user) && shown(n.user.displayName)) || 'a named user'}`;
    case 'Group':
      return `Group: ${shown(groupOf(n.group)?.name || parameter) || 'a group'}`;
    case 'ProjectRole':
      return `Role: ${(isRecord(n.projectRole) && shown(n.projectRole.name)) || 'a space role'}`;
    case 'UserCustomField':
    case 'GroupCustomField':
      return `${type === 'UserCustomField' ? 'User' : 'Group'} field: ${
        shown(isRecord(n.field) && text(n.field.name)) || shown(parameter)
      }`;
    case 'EmailAddress':
      return 'Email address';
    default:
      return shown(type) || 'Unknown recipient';
  }
}

/**
 * The check's time budget: Forge ends a resolver at 25 seconds, so reads still out after this
 * many milliseconds leave their answers Unknown and the rest are still shown.
 */
const checkBudgetMs = 18_000;
type InTime = <T>(read: Promise<T>) => Promise<T>;
const lateReason = "Jira didn't answer in time.";
class LateError extends UserError {
  constructor() {
    super(lateReason);
  }
}

export function createService({
  jira,
  budgetMs = checkBudgetMs,
}: {
  jira: Reads;
  budgetMs?: number;
}) {
  /** Every call: the invoking user must have Administer Jira, read as themselves. */
  async function requireAdministrator(context: unknown) {
    adminContext(context);
    const answer = await jira.administrator();
    if (!isRecord(answer) || !Array.isArray(answer.globalPermissions)) throw unreadable();
    if (!answer.globalPermissions.includes('ADMINISTER'))
      throw new UserError('Only Jira administrators can use Notification Helper.');
  }

  /** The work item with the given fields, read as the user. */
  async function workItem(key: string, names: string[]) {
    const issue = await orRefused(
      () => jira.issue(key, names),
      [403, 404],
      `You can't see ${key}, or it doesn't exist.`,
    );
    if (!isRecord(issue) || !isRecord(issue.fields)) throw unreadable();
    return issue as Record<string, unknown> & { fields: Record<string, unknown> };
  }

  /** Whether the person can browse the work item, issue security included; unknown on failure. */
  async function canBrowse(person: string, issueId: string, inTime: InTime): Promise<Answer> {
    try {
      const body = await inTime(jira.browse(person, issueId));
      if (!isRecord(body) || !Array.isArray(body.projectPermissions)) throw unreadable();
      const granted = body.projectPermissions
        .filter(isRecord)
        .find((p) => p.permission === 'BROWSE_PROJECTS');
      // No entry for the permission asked about is a malformed answer, not a no.
      if (!granted || !Array.isArray(granted.issues)) throw unreadable();
      return granted.issues.map(String).includes(issueId) ? 'yes' : 'no';
    } catch (error) {
      if (needsConsent(error)) throw error;
      return 'unknown';
    }
  }

  /** The work item, its space and the space's notification scheme, all read as the user. */
  async function space(key: string) {
    const issue = await workItem(key, ['project', 'assignee', 'reporter', 'components']);
    if (!isRecord(issue.fields.project) || !/^[1-9]\d*$/.test(text(issue.id))) throw unreadable();
    const projectId = text(issue.fields.project.id) || String(issue.fields.project.id ?? '');
    if (!/^[1-9]\d*$/.test(projectId)) throw unreadable();
    const project = await jira.project(projectId);
    const style = requireSoftwareSpace(project, projectId);
    const scheme = await orRefused(
      () => jira.scheme(projectId),
      [404],
      'This space has no notification scheme.',
    );
    if (!isRecord(scheme) || !Array.isArray(scheme.notificationSchemeEvents)) throw unreadable();
    return {
      issue: { id: text(issue.id), key, fields: issue.fields },
      project: project as Record<string, unknown>,
      projectId,
      style,
      events: scheme.notificationSchemeEvents.filter(isRecord).flatMap((e) => {
        const event = isRecord(e.event) ? e.event : {};
        const id = String(event.id ?? '');
        return eventIdPattern.test(id)
          ? [{ id, name: shown(event.name) || `Event ${id}`, notifications: list(e.notifications) }]
          : [];
      }),
    };
  }

  /** The check itself, every read raced against the budget. */
  async function checkWithin(payload: unknown, inTime: InTime) {
    const input = fields(payload, enterKey, ['issueKey', 'eventId', 'accountId'], ['changedBy']);
    const key = issueKey(input.issueKey);
    const person = accountId(input.accountId, 'the person to check');
    const changedBy =
      input.changedBy === undefined || input.changedBy === null || input.changedBy === ''
        ? null
        : accountId(input.changedBy, 'who made the change, or leave it empty');
    const eventId = text(input.eventId);
    if (!eventIdPattern.test(eventId)) throw new UserError('Choose an event.');

    const first = await inTime(space(key));
    const event = first.events.find((e) => e.id === eventId);
    if (!event) throw new UserError("That event isn't in this space's notification scheme.");
    if (event.notifications.length > maxEntries)
      throw new UserError(`This event has more than ${maxEntries} recipients to check.`);
    const notifications = event.notifications.map((n) => (isRecord(n) ? n : {}));

    // The user and group fields the event names, read on a second pass of the work item.
    const fieldIds = [
      ...new Set(
        notifications
          .filter((n) => ['UserCustomField', 'GroupCustomField'].includes(text(n.notificationType)))
          .map((n) => text(n.parameter))
          .filter((id) => fieldIdPattern.test(id)),
      ),
    ].slice(0, maxFields);
    // The field values, the account and the browse check don't wait on each other.
    const [fieldRead, account, browse] = await Promise.all([
      fieldIds.length
        ? inTime(workItem(key, fieldIds)).then(
            (item) => ({ values: item.fields, failure: null }),
            (error: unknown) => {
              if (needsConsent(error)) throw error;
              return { values: {}, failure: failure(error) };
            },
          )
        : { values: {}, failure: null },
      inTime(jira.user(person)).catch((error: unknown) => {
        if (error instanceof JiraHttpError && error.status === 404)
          throw new UserError('No Jira user has that account.');
        if (needsConsent(error)) throw error;
        // Any other failure leaves the account's state unknown, like an unreadable answer.
        return null;
      }),
      canBrowse(person, first.issue.id, inTime),
    ]);
    const values: Record<string, unknown> = fieldRead.values;
    const fieldFailure: string | null = fieldRead.failure;
    // Jira notifies people, never app or customer accounts; the search doesn't offer them.
    if (isRecord(account) && ['app', 'customer'].includes(text(account.accountType)))
      throw new UserError('Choose a person, not an app or customer account.');
    // Only a resolved person's record is trusted: an answer about someone else, none, or a
    // placeholder Jira gives when it couldn't resolve the account leaves its state unknown.
    const known: Record<string, unknown> =
      isRecord(account) &&
      accountOf(account) === person &&
      (account.accountType === undefined || account.accountType === 'atlassian')
        ? account
        : {};

    // Reads made once, only when an entry needs them.
    const once = <T>(read: () => Promise<T>) => {
      let pending: Promise<T> | undefined;
      return () => (pending ??= read());
    };
    const groups = once(async () => {
      const body = await jira.groups(person);
      if (!Array.isArray(body)) throw unreadable();
      return body.map(groupOf).filter((g): g is Group => g !== null);
    });
    const inGroup = async (group: Group) => (await groups()).some((g) => sameGroup(g, group));
    const watchers = once(async () => {
      const body = await jira.watchers(key);
      if (!isRecord(body) || !Array.isArray(body.watchers)) throw unreadable();
      const listed = body.watchers.map(accountOf);
      // Jira counts every watcher but lists only those the reader may see; a list it can't be
      // shown complete against (no count, or an entry without an account) is incomplete.
      const complete =
        typeof body.watchCount === 'number' && body.watchCount <= listed.filter(Boolean).length;
      return { listed, complete };
    });
    const roles = new Map<string, () => Promise<Record<string, unknown>>>();
    const role = (id: string) => {
      if (!roles.has(id)) {
        if (roles.size >= maxRoles) throw new UserError('Too many roles to check.');
        roles.set(
          id,
          once(async () => {
            const body = await jira.role(first.projectId, id);
            if (!isRecord(body) || !Array.isArray(body.actors)) throw unreadable();
            return body;
          }),
        );
      }
      return roles.get(id)!();
    };

    const components = new Map<string, () => Promise<string>>();
    const componentLead = (id: string) => {
      if (!components.has(id))
        components.set(
          id,
          once(async () => {
            const body = await jira.component(id);
            if (!isRecord(body)) throw unreadable();
            // No lead is no one; a lead that isn't a readable user can't be ruled out.
            return body.lead == null ? '' : userOf(body.lead);
          }),
        );
      return components.get(id)!();
    };

    const fixed = first.issue.fields;
    // A field the read didn't return is unknown; null means empty or unassigned.
    const notRead = (recipient: string) => ({
      recipient,
      answer: 'unknown' as Answer,
      reason: 'This field was not read.',
    });
    const is = (who: string) => (who === person ? 'yes' : 'no');

    async function entry(n: Record<string, unknown>): Promise<{
      recipient: string;
      answer: Answer;
      reason: string;
    }> {
      const type = text(n.notificationType);
      const parameter = text(n.parameter);
      const recipient = recipientOf(n);
      switch (type) {
        case 'CurrentAssignee': {
          if (!('assignee' in fixed)) return notRead(recipient);
          const who = userOf(fixed.assignee);
          return {
            recipient,
            answer: is(who),
            reason: who
              ? who === person
                ? 'They are the assignee.'
                : 'Someone else is the assignee.'
              : 'The work item is unassigned.',
          };
        }
        case 'Reporter': {
          if (!('reporter' in fixed)) return notRead(recipient);
          const who = userOf(fixed.reporter);
          return {
            recipient,
            answer: is(who),
            reason: who
              ? who === person
                ? 'They are the reporter.'
                : 'Someone else is the reporter.'
              : 'The work item has no reporter.',
          };
        }
        case 'CurrentUser':
          return changedBy
            ? {
                recipient,
                answer: is(changedBy),
                reason:
                  changedBy === person ? 'They made the change.' : 'Someone else made the change.',
              }
            : {
                recipient,
                answer: 'unknown',
                reason: 'Choose who made the change to check this entry.',
              };
        case 'ProjectLead': {
          const who = accountOf(first.project.lead);
          if (!who) throw unreadable();
          return {
            recipient,
            answer: is(who),
            reason: who === person ? 'They lead the space.' : 'Someone else leads the space.',
          };
        }
        case 'ComponentLead': {
          if (!('components' in fixed)) return notRead(recipient);
          if (fixed.components !== null && !Array.isArray(fixed.components)) throw unreadable();
          const itemComponents = list(fixed.components);
          if (!itemComponents.every(isRecord)) throw unreadable();
          if (!itemComponents.length)
            return {
              recipient,
              answer: 'no',
              reason: 'The work item has no components.',
            };
          if (itemComponents.length > maxComponents)
            return {
              recipient,
              answer: 'unknown',
              reason: 'The work item has too many components to check.',
            };
          // Every component is read; one that fails doesn't hide another one they lead.
          const leads = await Promise.allSettled(
            itemComponents.map(async (c) => {
              const id = String(c.id ?? '');
              if (!/^[1-9]\d*$/.test(id)) throw unreadable();
              return componentLead(id);
            }),
          );
          const led = itemComponents
            .filter((_, i) => {
              const lead = leads[i];
              return lead?.status === 'fulfilled' && lead.value === person;
            })
            .map((c) => shown(c.name) || 'a component');
          if (led.length) {
            const named = `They lead ${led.join(', ')}.`;
            return {
              recipient,
              answer: 'yes',
              reason:
                named.length <= 500
                  ? named
                  : `They lead ${led.length} of the work item's components.`,
            };
          }
          const failed = leads.find((l) => l.status === 'rejected');
          if (failed) throw failed.reason;
          return {
            recipient,
            answer: 'no',
            reason: "They don't lead any of the work item's components.",
          };
        }
        case 'AllWatchers': {
          const { listed, complete } = await watchers();
          if (listed.includes(person))
            return { recipient, answer: 'yes', reason: 'They watch the work item.' };
          return complete
            ? { recipient, answer: 'no', reason: "They don't watch the work item." }
            : {
                recipient,
                answer: 'unknown',
                reason:
                  'Jira listed only some watchers. To see them all, you need View voters and watchers in this space.',
              };
        }
        case 'User': {
          const user = isRecord(n.user) ? n.user : {};
          const who = accountOf(user) || parameter;
          if (!who) throw unreadable();
          return {
            recipient,
            answer: is(who),
            reason: who === person ? 'The scheme names them.' : 'The scheme names someone else.',
          };
        }
        case 'Group': {
          const group = groupOf(n.group) ?? { name: parameter, groupId: '' };
          if (!group.name && !group.groupId) throw unreadable();
          const member = await inGroup(group);
          return {
            recipient,
            answer: member ? 'yes' : 'no',
            reason: member ? 'They are in the group.' : "They aren't in the group.",
          };
        }
        case 'ProjectRole': {
          const named = isRecord(n.projectRole) ? n.projectRole : {};
          const roleId = String(named.id ?? parameter);
          if (!/^[1-9]\d*$/.test(roleId)) throw unreadable();
          const actors = list((await role(roleId)).actors);
          if (actors.some((a) => isRecord(a) && accountOf(a.actorUser) === person))
            return { recipient, answer: 'yes', reason: 'They are in the role.' };
          const roleGroups = actors
            .map((a) => (isRecord(a) ? groupOf(a.actorGroup) : null))
            .filter((g): g is Group => g !== null);
          for (const group of roleGroups)
            if (await inGroup(group))
              return {
                recipient,
                answer: 'yes',
                reason: `They are in the role through ${shown(group.name) || 'a group'}.`,
              };
          // An actor that is neither a user nor a group can't be ruled out.
          if (
            actors.some((a) => !isRecord(a) || (!accountOf(a.actorUser) && !groupOf(a.actorGroup)))
          )
            throw unreadable();
          return { recipient, answer: 'no', reason: "They aren't in the role." };
        }
        case 'UserCustomField':
        case 'GroupCustomField': {
          const users = type === 'UserCustomField';
          if (fieldFailure)
            return { recipient, answer: 'unknown', reason: `Couldn't check: ${fieldFailure}` };
          if (!fieldIds.includes(parameter) || !(parameter in values)) return notRead(recipient);
          const value = values[parameter];
          const entries = Array.isArray(value) ? value : value == null ? [] : [value];
          if (!entries.length) return { recipient, answer: 'no', reason: 'The field is empty.' };
          if (users) {
            const named = entries.map(userOf).includes(person);
            return {
              recipient,
              answer: named ? 'yes' : 'no',
              reason: named ? 'The field names them.' : "The field doesn't name them.",
            };
          }
          const fieldGroups = entries.map((e) => {
            const group = groupOf(e);
            if (!group) throw unreadable();
            return group;
          });
          for (const group of fieldGroups)
            if (await inGroup(group))
              return {
                recipient,
                answer: 'yes',
                reason: `They are in ${shown(group.name) || 'a group'} the field names.`,
              };
          return { recipient, answer: 'no', reason: "They aren't in a group the field names." };
        }
        case 'EmailAddress':
          return {
            recipient,
            answer: 'unknown',
            reason: "An email address: the check can't tell whose it is.",
          };
        default:
          return {
            recipient,
            answer: 'unknown',
            reason: "This kind of recipient isn't checked.",
          };
      }
    }

    // Every entry at once: the shared reads above are each made once, whatever asks first.
    const entries = await Promise.all(
      notifications.map((n) =>
        inTime(entry(n)).catch((error: unknown) => {
          if (needsConsent(error)) throw error;
          return {
            recipient: recipientOf(n),
            answer: 'unknown' as Answer,
            reason: `Couldn't check: ${failure(error)}`,
          };
        }),
      ),
    );

    const active: Answer =
      known.active === true ? 'yes' : known.active === false ? 'no' : 'unknown';

    const named = entries.some((e) => e.answer === 'yes');
    const open = entries.some((e) => e.answer === 'unknown');
    const own = changedBy === person;
    const [outcome, summary]: [Outcome, string] =
      active === 'no'
        ? ['not-eligible', 'Their account is inactive.']
        : browse === 'no'
          ? ['not-eligible', "They can't browse this work item."]
          : !entries.length
            ? ['not-eligible', 'No one is notified of this event in this space.']
            : !named && !open
              ? ['not-eligible', "No recipient of this event's scheme entries includes them."]
              : named && own
                ? [
                    'unknown',
                    'They made the change: Jira notifies people of their own changes only if their personal settings say so.',
                  ]
                : named && active === 'yes' && browse === 'yes'
                  ? ['eligible', 'A scheme entry includes them, and they can browse the work item.']
                  : ['unknown', 'Part of the check could not be completed.'];

    return {
      outcome,
      summary,
      issueKey: key,
      event: event.name,
      person: shown(known.displayName),
      conditions: [
        { condition: 'Active account', answer: active },
        { condition: 'Can browse the work item', answer: browse },
      ],
      entries,
    };
  }

  return {
    /** The events of the work item's space, for the event list. */
    async events(context: unknown, payload: unknown) {
      await requireAdministrator(context);
      const key = issueKey(fields(payload, enterKey, ['issueKey']).issueKey);
      const { events } = await space(key);
      return { events: events.map(({ id, name }) => ({ id, name })) };
    },

    /** People to choose from: active or not, never apps or customers. */
    async people(context: unknown, payload: unknown) {
      await requireAdministrator(context);
      const query = text(fields(payload, tooShort, ['query']).query).trim();
      if (query.length < 2) throw new UserError(tooShort);
      if (query.length > 100) throw new UserError('Type at most 100 characters of a name.');
      const body = await jira.searchUsers(query);
      if (!Array.isArray(body)) throw unreadable();
      const people = body
        .filter(isRecord)
        .filter((u) => u.accountType === 'atlassian' && accountIdPattern.test(accountOf(u)));
      return {
        people: people.slice(0, maxPeople).map((u) => ({
          accountId: accountOf(u),
          displayName: shown(u.displayName) || 'Unnamed person',
          active: u.active !== false,
        })),
        // More people than shown, or a full page that may hide people past it.
        more: people.length > maxPeople || body.length >= searchPage,
      };
    },

    /** Whether the person would be notified of the event on the work item, entry by entry. */
    async check(context: unknown, payload: unknown) {
      // Started before any read, so the whole check, the administrator check included, fits.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new LateError()), budgetMs);
      });
      late.catch(() => {});
      const inTime: InTime = (read) => Promise.race([read, late]);
      try {
        await inTime(requireAdministrator(context));
        return await checkWithin(payload, inTime);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
