# Notification Helper for Jira

[![Check](https://github.com/srcplugins/atlassian-jira-notification-helper/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/srcplugins/atlassian-jira-notification-helper/actions/workflows/check.yml?query=branch%3Amain)

**See why a person would or wouldn't be notified.**

Stop tracing notification schemes by hand to answer "why didn't I get the email?". Choose a work item, an event and a person, and Notification Helper reads the space's notification scheme and checks every entry for that event. The result is **Eligible**, **Not eligible** or **Cannot determine**, with a reason for each entry.

[Website](https://srcplugins.com/plugins/atlassian/notification-helper-for-jira/)

## Features

- **Check one person against one event.** In **Jira settings → Apps → Notification Helper**, enter a work item key and select **Load events**, choose the event, then find the person by 2 to 100 characters of their name (up to 20 people are shown). **Check** answers for that person, that work item and that event.
- **See each scheme entry explained.** Every entry for the event gets **Yes**, **No** or **Unknown** and a reason: the assignee, reporter, space lead, component leads, watchers, named users, groups, user and group fields and space roles, including through a group. An event with more than 100 entries isn't checked, and a check reads up to 20 space roles, 20 components and 20 user or group fields; entries past those are Unknown. An entry that sends to an email address is Unknown, since the check can't tell whose address it is.
- **Check who made the change.** Some entries notify the person who made the change. Find them under **Who made the change (optional)**; without them those entries are Unknown. When a scheme entry includes the person and they made the change themselves, the result is **Cannot determine**: Jira notifies people of their own changes only if their personal settings say so.
- **See the conditions.** The result also says whether the person's account is active and whether they can browse the work item. An inactive account, or one that can't browse the work item, is Not eligible whatever the scheme says.
- **See what couldn't be checked.** When Jira doesn't answer a read, the entries that depend on it are Unknown with the reason, never guessed. Each result lists what the check can't see: the person's personal notification settings, whether they made the change themselves (unless you chose who did), whether an email was sent, batched or delivered, and the configuration at the time of a past event.

Notification Helper works in company-managed and team-managed Jira Software spaces. Other spaces, such as Business, Jira Service Management or Product Discovery, are refused: service management notifies customers through its own customer notifications, which the scheme doesn't describe.

For setup, usage and troubleshooting, see the [website documentation](https://srcplugins.com/plugins/atlassian/notification-helper-for-jira/).

## Changes to Jira

- **On install:** adds the **Notification Helper** page under **Apps** in Jira settings. Nothing else changes.
- **In everyday use:** nothing. Every check only reads Jira.
- **Uninstalling** removes the page and leaves nothing behind.

## Permissions

| Scope                  | Purpose                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------- |
| `read:jira-work`       | Read the work item, its space, the space's notification scheme, roles, components and watchers.   |
| `read:jira-user`       | Find people by name, and read the chosen person's account and groups.                             |
| `read:permission:jira` | Check that you are a Jira administrator, and whether the chosen person can browse the work item. |

Only Jira administrators can use the app: every request first checks, as you, that you have **Administer Jira**. The work item, its space, the notification scheme, roles, components, watchers and the chosen person's access to the work item are read as you, so you need **Browse spaces** in the work item's space, and **View voters and watchers** for the Watchers entry: without it, Jira lists only some watchers, and someone it doesn't list is **Unknown**, not **No**. Finding people and reading the chosen person's account and groups go as the app, since administrators may not have **Browse users and groups**, and only after the administrator check.

## Data

Each check reads Jira and shows the result to you. The app stores nothing, sends nothing outside Atlassian and logs no names, account IDs, groups or work item content.

## Support

For questions, bug reports, or feature requests, email **support@srcplugins.com** or open an issue on [**GitHub**](https://github.com/srcplugins/atlassian-jira-notification-helper/issues).

## License

[Apache License 2.0](LICENSE.md). Third-party production dependencies are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
