# Evidence Desk privacy policy

Last updated: 2026-12-06

Evidence Desk is a Forge app for Atlassian Cloud. It runs entirely on Atlassian's platform and is eligible for the Runs on Atlassian program.

## What it reads

When you run a check, Evidence Desk reads Jira issues, Jira Service Management requests and Confluence pages in the projects and space you name. It reads them as you (`asUser`), so it only sees records you can already open.

## What it stores

Evidence Desk stores the following in Forge SQL. That is storage Atlassian hosts for the app, inside your site's Atlassian environment.

- **Check runs:** your Atlassian account ID, the inputs you gave, and the results. Results include record keys, titles, statuses and exception reasons. Secrets and email addresses are masked before anything is stored.
- **Audit log:** your Atlassian account ID, the action, record keys and the outcome of each run or draft. The log is hash-chained so changes can be detected.

Your Atlassian account ID is personal data. Evidence Desk doesn't store your name, your email address, or the full text of records.

## What it writes

Evidence Desk writes one thing: a draft Confluence page containing the evidence pack, in the space you choose. You review it and decide whether to publish it.

## What leaves Atlassian

Nothing. The app declares no external network access. It sends no data to the developer or to any third party, and it uses no analytics or tracking.

## Deletion

Uninstalling the app removes its Forge storage. To ask for your stored account ID to be removed while the app stays installed, open an issue at https://github.com/ranjitha-rao/evidence-desk/issues.

## Contact

https://github.com/ranjitha-rao/evidence-desk/issues
