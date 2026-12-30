// A preparation runner's journal: intent is recorded before every write, and a write whose
// outcome wasn't recorded stops the next run for a read-only inspection instead of being sent
// again. The journal lives in the target's private state directory.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { activeTarget } from '@srcplugins/atlassian-forge-test-framework/core';

/** Opens (or starts) the journal `name` with `initial` state; refuses an unresolved write. */
export function openJournal(name, initial) {
  const target = activeTarget();
  const path = `${target.directory}/${name}.json`;
  mkdirSync(target.directory, { recursive: true });
  const state = existsSync(path)
    ? JSON.parse(readFileSync(path, 'utf8'))
    : { ...initial, site: target.host, steps: [] };
  const save = () => writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  const pending = state.steps.find((entry) => entry.status === 'sending');
  if (pending)
    throw Error(
      `Unresolved "${pending.name}" in ${name} from an earlier run; inspect Jira, then mark the journal step`,
    );
  /** Journals the intent, sends the write once, and records the outcome. */
  async function step(stepName, write) {
    const entry = { name: stepName, status: 'sending', at: new Date().toISOString() };
    state.steps.push(entry);
    save();
    try {
      const result = await write();
      entry.status = 'done';
      save();
      return result;
    } catch (error) {
      // A definitive rejection changed nothing; anything else stays 'sending' for inspection.
      if (error.definitiveRejection) {
        entry.status = 'rejected';
        save();
      }
      throw error;
    }
  }
  return { state, save, step, path };
}
