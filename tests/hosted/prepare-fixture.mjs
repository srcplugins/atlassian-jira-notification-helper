// Creates once, or verifies, the marked notification fixture in the app's own fixture space:
// a marked notification scheme assigned to that space only, a marked user picker and group
// picker field with a context limited to the space and placed on its own screens, a marked
// component led by the member identity, the member in the space's Member role, and one marked
// work item that uses all of them; and a marked team-managed Software space with one marked work
// item assigned to the member. Each step first checks Jira and writes only what is missing;
// intent is journaled before every write, and a write whose outcome wasn't recorded stops the
// next run for a read-only inspection instead of being sent again. Nothing here is deleted.
//   NOTIFICATION_HELPER_PREPARE=1 node tests/hosted/prepare-fixture.mjs
import assert from 'node:assert/strict';
import {
  client,
  identityFixture,
  site,
  tokenRequest,
} from '@srcplugins/atlassian-forge-test-framework/jira';
import { fixtureProject, isMarker, markers } from '@srcplugins/atlassian-forge-test-framework/core';
import { openJournal } from './support/journal.mjs';
import { holdSite } from './support/lease.mjs';

const app = 'notification-helper';
// The marked team-managed Software space (a fixture profile in the catalog's projects).
const TEAM = 'notification-helper-team';
const mark = (detail) => markers.acceptance(app, detail);
const MEMBER_ROLE = 'Member';
const EVENTS = { created: 1, updated: 2 };

assert.equal(process.env.NOTIFICATION_HELPER_PREPARE, '1', 'Explicit fixture preparation required');
const key = fixtureProject(app);
const { state, save, step } = openJournal(`notification-helper-${key}`, { app, key });
const request = await tokenRequest();
const api = client(request);
const release = await holdSite(api, 'prepare fixture');
const { actors } = identityFixture();

/** A raw request's outcome: a 4xx refusal changed nothing; anything else unsuccessful is uncertain. */
async function checked(pending) {
  const response = await pending;
  if (response.ok()) return null;
  throw Object.assign(Error(`Jira refused the request (HTTP ${response.status()})`), {
    definitiveRejection: response.status() >= 400 && response.status() < 500,
  });
}

async function markedField(name, type, searcherKey) {
  const found = await api(`/field/search?type=custom&query=${encodeURIComponent(name)}`);
  assert.ok(Array.isArray(found?.values) && found.isLast !== false, 'Invalid field search');
  const matches = found.values.filter((f) => f.name === name);
  assert.ok(matches.length <= 1, `More than one field named ${name}; inspect`);
  if (matches[0]) return matches[0];
  await step(`create field ${name}`, () =>
    api('/field', 'POST', {
      name,
      description: `${name}. Synthetic data only.`,
      type,
      searcherKey,
    }),
  );
  return markedField(name, type, searcherKey);
}

async function limitToSpace(field, project) {
  const contexts = await api(`/field/${field.id}/context?maxResults=50`);
  const name = mark('space context');
  if (contexts.values.some((c) => c.name === name)) return;
  await step(`create space context for ${field.id}`, () =>
    api(`/field/${field.id}/context`, 'POST', { name, projectIds: [project.id], issueTypeIds: [] }),
  );
  // Jira keeps the global context REST created with the field: it can't be deleted (CHANGE-3019).
}

async function placeOnScreens(project, fieldIds) {
  const schemes = await api(`/issuetypescreenscheme/project?projectId=${project.id}`);
  assert.equal(schemes?.values?.length, 1, 'Expected one work type screen scheme');
  const schemeId = schemes.values[0].issueTypeScreenScheme.id;
  const mappings = (await api(`/issuetypescreenscheme/mapping?issueTypeScreenSchemeId=${schemeId}`))
    .values;
  const screenIds = new Set();
  for (const m of mappings) {
    const screenScheme = (await api(`/screenscheme?id=${m.screenSchemeId}`)).values[0];
    for (const id of Object.values(screenScheme.screens)) screenIds.add(id);
  }
  for (const screenId of screenIds) {
    const screen = (await api(`/screens?id=${screenId}`)).values[0];
    assert.ok(
      screen?.name?.startsWith(`${project.key}:`),
      `Screen ${screenId} isn't ${project.key}'s own`,
    );
    const tabs = await api(`/screens/${screenId}/tabs`);
    const present = new Set();
    for (const tab of tabs)
      for (const f of await api(`/screens/${screenId}/tabs/${tab.id}/fields`)) present.add(f.id);
    for (const fieldId of fieldIds)
      if (!present.has(fieldId))
        await step(`add ${fieldId} to screen ${screenId}`, () =>
          api(`/screens/${screenId}/tabs/${tabs[0].id}/fields`, 'POST', { fieldId }),
        );
  }
  return [...screenIds];
}

try {
  const project = await api(`/project/${key}?expand=lead`);
  assert.ok(
    isMarker(project?.description, markers.browserProject(app)) && project.style === 'classic',
    `Marked fixture space ${key} required; run forge-test prepare`,
  );
  const task = project.issueTypes.find((t) => t.name === 'Task' && !t.subtask);
  assert.ok(task, 'The fixture space has no Task work type');
  const roles = await api(`/project/${key}/role`);
  const roleId = (name) => String(roles[name]).split('/').pop();

  // The member in the space's Member role.
  const member = await api(`/project/${key}/role/${roleId(MEMBER_ROLE)}`);
  if (!member.actors.some((a) => a.actorUser?.accountId === actors.member))
    await step('add member to Member role', () =>
      api(`/project/${key}/role/${roleId(MEMBER_ROLE)}`, 'POST', { user: [actors.member] }),
    );

  // User and group custom fields, limited to the space and on its screens.
  const userField = await markedField(
    mark('user field'),
    'com.atlassian.jira.plugin.system.customfieldtypes:userpicker',
    'com.atlassian.jira.plugin.system.customfieldtypes:userpickergroupsearcher',
  );
  const groupField = await markedField(
    mark('group field'),
    'com.atlassian.jira.plugin.system.customfieldtypes:grouppicker',
    'com.atlassian.jira.plugin.system.customfieldtypes:grouppickersearcher',
  );
  await limitToSpace(userField, project);
  await limitToSpace(groupField, project);
  state.fields = { user: userField.id, group: groupField.id };
  state.screens = await placeOnScreens(project, [userField.id, groupField.id]);
  save();

  // A component led by the member.
  const componentName = mark('component');
  let component = (await api(`/project/${key}/components`)).find((c) => c.name === componentName);
  if (!component) {
    await step('create component', () =>
      api('/component', 'POST', {
        name: componentName,
        description: `${componentName}. Synthetic data only.`,
        project: key,
        leadAccountId: actors.member,
        assigneeType: 'UNASSIGNED',
      }),
    );
    component = (await api(`/project/${key}/components`)).find((c) => c.name === componentName);
  }
  state.componentId = component.id;
  save();

  // The notification scheme, one entry per recipient type for Issue created and Issue updated.
  const schemeName = mark('notification scheme');
  // Jira's product access group (`jira-users-<site>`), from the administrator's own groups, since
  // the account may not browse users and groups.
  const group = (await api('/myself?expand=groups')).groups.items.find((g) =>
    g.name.startsWith('jira-users-'),
  );
  assert.ok(group?.groupId, 'No jira-users group found');
  const recipients = [
    { notificationType: 'CurrentAssignee' },
    { notificationType: 'Reporter' },
    { notificationType: 'CurrentUser' },
    { notificationType: 'ProjectLead' },
    { notificationType: 'ComponentLead' },
    { notificationType: 'AllWatchers' },
    { notificationType: 'User', parameter: actors.restricted },
    // Create takes a group's name here, not its ID (a group ID is refused as "not a valid parameter").
    { notificationType: 'Group', parameter: group.name },
    { notificationType: 'ProjectRole', parameter: roleId(MEMBER_ROLE) },
    { notificationType: 'UserCustomField', parameter: userField.id },
    { notificationType: 'GroupCustomField', parameter: groupField.id },
  ];
  const listed = await api(`/notificationscheme?maxResults=50&expand=all`);
  let scheme = listed.values.find((s) => s.name === schemeName);
  if (!scheme && listed.isLast === false)
    throw Error('More than 50 notification schemes; page them');
  if (!scheme) {
    const created = await step('create notification scheme', () =>
      api('/notificationscheme', 'POST', {
        name: schemeName,
        description: `${schemeName}. Synthetic data only.`,
        notificationSchemeEvents: [
          { event: { id: String(EVENTS.created) }, notifications: recipients },
          { event: { id: String(EVENTS.updated) }, notifications: recipients.slice(0, 6) },
        ],
      }),
    );
    scheme = { id: created.id };
  }
  state.schemeId = String(scheme.id);
  save();
  const assigned = await api(`/notificationscheme?projectId=${project.id}`);
  if (!assigned.values.some((s) => String(s.id) === state.schemeId))
    await step('assign notification scheme to the space', () =>
      api(`/project/${project.id}`, 'PUT', { notificationScheme: Number(state.schemeId) }),
    );

  // One work item using all of them.
  const summary = mark('notification work item');
  const found = await api('/search/jql', 'POST', {
    jql: `project = ${key} AND summary ~ "\\"${summary}\\""`,
    maxResults: 5,
    fields: ['summary'],
  });
  let issue = found.issues.find((i) => i.fields.summary === summary);
  if (!issue && state.issueKey) issue = await api(`/issue/${state.issueKey}?fields=summary`);
  if (!issue) {
    issue = await step('create work item', () =>
      api('/issue', 'POST', {
        fields: {
          project: { id: project.id },
          issuetype: { id: task.id },
          summary,
          assignee: { accountId: actors.member },
          components: [{ id: component.id }],
          [userField.id]: { accountId: actors.restricted },
          [groupField.id]: { groupId: group.groupId },
        },
      }),
    );
  }
  state.issueKey = issue.key;
  save();
  const watchers = await api(`/issue/${issue.key}/watchers`);
  if (!watchers.watchers.some((w) => w.accountId === actors.restricted))
    await step('add restricted as watcher', () =>
      // The body is a bare JSON string, which the shared client can't send as JSON (HTTP 415).
      checked(
        request.post(`${site()}/rest/api/3/issue/${issue.key}/watchers`, {
          data: JSON.stringify(actors.restricted),
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
  // A marked team-managed Software space with one marked work item: assigned to the member and
  // reported by the API account. Its notification scheme is the space's own simplified one.
  const teamKey = fixtureProject(TEAM);
  const teamMarker = markers.browserProject(TEAM);
  let team = await api(`/project/${teamKey}`);
  if (!team) {
    await step('create team-managed space', () =>
      api('/project', 'POST', {
        key: teamKey,
        name: markers.browserProjectName(TEAM),
        description: teamMarker,
        projectTypeKey: 'software',
        projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-agility-kanban',
        leadAccountId: actors.owner,
        assigneeType: 'UNASSIGNED',
      }),
    );
    team = await api(`/project/${teamKey}`);
  }
  assert.ok(
    isMarker(team?.description, teamMarker) &&
      team.key === teamKey &&
      team.style === 'next-gen' &&
      team.projectTypeKey === 'software',
    `Space ownership mismatch ${teamKey}`,
  );
  state.teamId = team.id;
  save();
  const teamSummary = mark('team-managed work item');
  const teamFound = await api('/search/jql', 'POST', {
    jql: `project = ${teamKey} AND summary ~ "\\"${teamSummary}\\""`,
    maxResults: 5,
    fields: ['summary'],
  });
  let teamIssue = teamFound.issues.find((i) => i.fields.summary === teamSummary);
  if (!teamIssue && state.teamIssueKey)
    teamIssue = await api(`/issue/${state.teamIssueKey}?fields=summary`);
  if (!teamIssue) {
    const types = await api(`/issue/createmeta/${team.id}/issuetypes`);
    const teamTask = types?.issueTypes?.find((t) => t.name === 'Task');
    assert.ok(teamTask, `No Task work type in ${teamKey}`);
    teamIssue = await step('create team-managed work item', () =>
      api('/issue', 'POST', {
        fields: {
          project: { id: team.id },
          issuetype: { id: teamTask.id },
          summary: teamSummary,
          assignee: { accountId: actors.member },
        },
      }),
    );
  }
  state.teamIssueKey = teamIssue.key;
  save();

  state.verified = new Date().toISOString();
  save();
  console.log(
    `Prepared ${key}: scheme ${state.schemeId}, fields ${userField.id} ${groupField.id}, component ${component.id}, work item ${issue.key}; ${teamKey}: work item ${teamIssue.key}`,
  );
} finally {
  await release();
  await request.dispose();
}
