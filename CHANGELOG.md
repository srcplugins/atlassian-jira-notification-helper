# Changelog

User-facing changes in each released version of Notification Helper for Jira.

## 1.0.0 (unreleased)

- **Notification check.** In Jira settings, choose a work item, an event from its space's notification scheme and a person, optionally with who made the change, and see whether the person is **Eligible**, **Not eligible** or **Cannot determine**.
- **Each scheme entry explained.** Assignee, reporter, space lead, component leads, watchers, named users, groups, space roles and user and group fields each get Yes, No or Unknown with a reason, alongside whether the person's account is active and whether they can browse the work item.
- **Find people by name.** Search by part of a name, even when the administrator lacks Browse users and groups; deactivated accounts are marked.
- **Unknown stays unknown.** A read Jira doesn't answer leaves the entries that depend on it Unknown, with the reason.
