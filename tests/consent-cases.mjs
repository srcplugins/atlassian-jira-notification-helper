// Inputs for the shared needs-consent contract (tests/consent.test.mjs): what reaches each request
// the plugin makes as the user. Give every new resolver and exported function its inputs here, or
// an exemption with the reason.
export const context = { extension: { type: 'jira:projectPage', project: { id: '10000' } } };
export const resolvers = { load: {} };
export const functions = {
  rovoRead: { args: [{ projectKey: 'TEST' }, { principal: { accountId: 'consent-user' } }] },
};
