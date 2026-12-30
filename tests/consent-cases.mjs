// Inputs for the shared needs-consent contract (tests/consent.test.mjs): what reaches each request
// the plugin makes as the user. Give every new resolver and exported function its inputs here, or
// an exemption with the reason.
const administrator = { body: { globalPermissions: ['ADMINISTER'] } };
const issue = {
  body: {
    id: '10001',
    fields: { project: { id: '10000' }, components: [{ id: '501', name: 'Backend' }] },
  },
};
const project = { body: { id: '10000', key: 'PLS', projectTypeKey: 'software', style: 'classic' } };
const scheme = {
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
};
export const context = { extension: { type: 'jira:adminPage' } };
export const resolvers = {
  events: { payload: { issueKey: 'PLS-1' }, answers: [administrator, issue, project, scheme] },
  // The administrator check is its only request as the user; the search goes as the app.
  people: { payload: { query: 'pat' }, answers: [administrator] },
  // Walks every request as the user: the field read, the component, watchers and role reads, and
  // the browse check (the app's own reads answer 200 with an empty object).
  check: {
    payload: { issueKey: 'PLS-1', eventId: '1', accountId: 'p-1' },
    answers: [
      administrator,
      issue,
      project,
      scheme,
      { body: { id: '10001', fields: {} } },
      { body: { lead: {} } },
      { body: { watchers: [] } },
      { body: { actors: [] } },
    ],
  },
};
