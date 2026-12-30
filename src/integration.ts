import type { FetchAPI } from '@forge/api';
import { jiraReader } from './shared/jira.mjs';

export interface JiraDeps {
  api: Pick<FetchAPI, 'asUser' | 'asApp'>;
  route: typeof import('@forge/api').route;
}

const json = { 'Content-Type': 'application/json' };

// Tests substitute the SDK below this boundary, so these exact requests are verified.
export function createJira({ api, route }: JiraDeps) {
  const read = jiraReader(api);
  // The app's own reads: finding people, and the chosen person's account and groups. Jira administrators can lack
  // Browse users and groups (the primary site's do), so these go as the app (owner's decision,
  // 2026-12-12), and only after the service has confirmed, as the invoking user, that they are a
  // Jira administrator.
  const readAsApp = jiraReader({
    asUser: () => ({
      requestJira: (path, options) =>
        // eslint-disable-next-line no-restricted-properties -- Only the people search and the chosen person's account and groups are read as the app, after the invoking user is confirmed as a Jira administrator (service.ts, tested in tests/boundary.test.mjs); everything else is read as the user.
        api.asApp().requestJira(path, options),
    }),
  } as Pick<FetchAPI, 'asUser'>);
  return {
    /** The invoking user's global permissions among those asked (Administer Jira). */
    administrator: () =>
      read(route`/rest/api/3/permissions/check`, {
        method: 'POST',
        headers: json,
        body: JSON.stringify({ globalPermissions: ['ADMINISTER'] }),
      }),
    /** Whether another person can browse the work item, issue security included. */
    browse: (accountId: string, issueId: string) =>
      read(route`/rest/api/3/permissions/check`, {
        method: 'POST',
        headers: json,
        body: JSON.stringify({
          accountId,
          projectPermissions: [{ permissions: ['BROWSE_PROJECTS'], issues: [Number(issueId)] }],
        }),
      }),
    issue: (key: string, fields: string[]) =>
      read(route`/rest/api/3/issue/${key}?${new URLSearchParams({ fields: fields.join(',') })}`),
    project: (id: string) =>
      read(route`/rest/api/3/project/${id}?${new URLSearchParams({ expand: 'lead' })}`),
    scheme: (projectId: string) =>
      read(
        route`/rest/api/3/project/${projectId}/notificationscheme?${new URLSearchParams({ expand: 'all' })}`,
      ),
    role: (projectId: string, roleId: string) =>
      read(route`/rest/api/3/project/${projectId}/role/${roleId}`),
    component: (id: string) => read(route`/rest/api/3/component/${id}`),
    watchers: (key: string) => read(route`/rest/api/3/issue/${key}/watchers`),
    user: (accountId: string) =>
      readAsApp(route`/rest/api/3/user?${new URLSearchParams({ accountId })}`),
    /** People whose name or email matches, as the app (administrators may not browse users). */
    searchUsers: (query: string) =>
      readAsApp(route`/rest/api/3/user/search?${new URLSearchParams({ query, maxResults: '50' })}`),
    groups: (accountId: string) =>
      readAsApp(route`/rest/api/3/user/groups?${new URLSearchParams({ accountId })}`),
  };
}

export type Jira = ReturnType<typeof createJira>;
