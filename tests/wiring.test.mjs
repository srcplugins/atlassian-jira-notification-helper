// The deployed entry point, src/index.ts, with the real @forge/resolver dispatch and the real
// @forge/api over a fake Forge runtime. It pins what the other tests cannot, because they inject
// `appContext` and the SDK double: that each manifest handler exists, that the license checked is
// the one Forge reports for the invocation, and that the read leaves as the user with the exact
// path. Keep it when the plugin grows: add each new handler and resolver here.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { licenseStates } from './support/license-states.mjs';
import { runtime } from './support/forge-entry.mjs';

const manifest = parse(readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8'));
const licensed = { environmentType: 'PRODUCTION', license: { active: true } };
const refusal = /has no active subscription on this site/;
// What Forge hands the function for the UI's `invoke('events', { issueKey: 'PLS-1' })`.
const invocation = {
  call: { functionKey: 'events', payload: { issueKey: 'PLS-1' } },
  context: { extension: { type: 'jira:adminPage' } },
};
const signedIn = { principal: { accountId: 'synthetic-user' } };
const answers = [
  { body: { globalPermissions: ['ADMINISTER'] } },
  { body: { id: '10001', fields: { project: { id: '10000' }, components: [] } } },
  { body: { id: '10000', key: 'PLS', projectTypeKey: 'software', style: 'next-gen' } },
  { body: { notificationSchemeEvents: [{ event: { id: 1, name: 'Issue Created' } }] } },
];

// The runtime exists before the module loads, as in Forge.
runtime(licensed);
const entry = await import('../src/index.ts');

test('every manifest function names an export of src/index.ts', () => {
  for (const fn of manifest.modules.function) {
    const [file, name] = fn.handler.split('.');
    assert.equal(file, 'index', fn.key);
    assert.equal(typeof entry[name], 'function', `src/index.ts exports no ${name}`);
  }
});

test('the resolver reads as the user, under the license Forge reports', async () => {
  for (const [state, app, allowed] of licenseStates) {
    const requests = runtime(app, ...structuredClone(answers));
    const result = await entry.handler(structuredClone(invocation), signedIn);
    if (allowed) {
      assert.deepEqual(result, {
        ok: true,
        value: {
          events: [{ id: '1', name: 'Issue Created' }],
        },
      });
      assert.deepEqual(
        requests.map((r) => `${r.provider} ${r.method} ${r.path}`),
        [
          'user POST /rest/api/3/permissions/check',
          'user GET /rest/api/3/issue/PLS-1?fields=project%2Cassignee%2Creporter%2Ccomponents',
          'user GET /rest/api/3/project/10000?expand=lead',
          'user GET /rest/api/3/project/10000/notificationscheme?expand=all',
        ],
        state,
      );
    } else {
      assert.equal(result.ok, false, state);
      assert.match(result.error, refusal, state);
      assert.deepEqual(requests, [], state);
    }
  }
});

test("the person's account is read as the app, through the deployed transport", async () => {
  const requests = runtime(
    licensed,
    ...structuredClone(answers),
    { body: { accountId: 'p-1', active: true, displayName: 'Pat' } },
    { body: { projectPermissions: [] } },
  );
  const result = await entry.handler(
    {
      call: {
        functionKey: 'check',
        payload: { issueKey: 'PLS-1', eventId: '1', accountId: 'p-1' },
      },
      context: invocation.context,
    },
    signedIn,
  );
  assert.equal(result.ok, true);
  assert.deepEqual(requests.map((r) => `${r.provider} ${r.method} ${r.path}`).slice(4), [
    'app GET /rest/api/3/user?accountId=p-1',
    'user POST /rest/api/3/permissions/check',
  ]);
});
