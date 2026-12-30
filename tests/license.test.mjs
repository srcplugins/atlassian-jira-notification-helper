import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { forgeContract } from './support/forge-contract.mjs';
import { licenseStates } from './support/license-states.mjs';
const { registerResolvers } = await import('../src/resolvers.ts');

const context = { accountId: 'synthetic-user', extension: { type: 'jira:adminPage' } };
const refusal = /has no active subscription on this site\. A site administrator can subscribe/;
const administrator = { body: { globalPermissions: [] } };

// Every entry point checks the license before it reads anything.
const entryPoints = {
  events: (sdk, appContext) =>
    registerResolvers({ ...sdk, appContext }).events({ context, payload: { issueKey: 'PLS-1' } }),
  check: (sdk, appContext) =>
    registerResolvers({ ...sdk, appContext }).check({
      context,
      payload: { issueKey: 'PLS-1', eventId: '1', accountId: 'p-1' },
    }),
};

for (const [name, call] of Object.entries(entryPoints))
  test(`${name} runs only for a licensed installation`, async () => {
    for (const [state, app, allowed] of licenseStates) {
      const sdk = forgeContract(administrator);
      const result = await call(sdk, () => structuredClone(app));
      if (allowed) {
        assert.deepEqual(result, {
          ok: false,
          error: 'Only Jira administrators can use Notification Helper.',
        });
        assert.equal(sdk.calls.length, 1, state);
      } else {
        assert.equal(result.ok, false, state);
        assert.match(result.error, refusal, state);
        assert.equal(sdk.calls.length, 0, state);
      }
    }
  });
