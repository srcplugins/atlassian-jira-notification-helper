// A runner's hold on the owned site. Inside a suite (FORGE_TEST_LEASE set) a runner works under
// the suite's lease and only checks that no other run holds the site; run on its own it takes
// the lease, waiting for it like a suite, renews it while it runs (the lease lapses after 15
// minutes), and gives it back when done. It uses what the suite declares, so it shares the site
// with the same runs.
import { siteLease } from '@srcplugins/atlassian-forge-test-framework/jira';
import { leaseUses } from '../../../forge-test.mjs';
const app = 'notification-helper';

/** Holds the site for `name` and resolves a function that releases it. */
export async function holdSite(api, name) {
  const lease = siteLease(api, { holder: `${app} ${name}`, uses: leaseUses });
  const suite = process.env.FORGE_TEST_LEASE;
  if (suite) {
    const status = await lease.status(suite);
    if (status && !status.own) throw Error(`The site is in use by ${status.holder}`);
    return async () => {};
  }
  await lease.acquire();
  let renewing;
  const timer = setInterval(() => {
    renewing = lease.renew().catch((error) => {
      if (error.leaseLost) console.error('The site lease was lost while the runner ran.');
    });
  }, 5 * 60_000);
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    clearInterval(timer);
    await renewing;
    await lease.release();
  };
  // Ctrl-C gives the site back before the runner stops.
  process.once('SIGINT', () => void release().finally(() => process.exit(130)));
  return release;
}
