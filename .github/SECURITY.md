# Security policy

## Reporting a vulnerability

Please report it privately, not in an issue, a pull request or a discussion:
[**Report a vulnerability**](https://github.com/u-nik/nacho-chat/security/advisories/new), the button under Security →
Advisories. Only you and the maintainer see the report. If the button is missing, open an issue that asks for a private
contact and says nothing about the vulnerability.

What helps:

- the version or commit, and how it is installed (values of the chart that matter, without credentials);
- the steps that lead to it, best in the local cluster (`task up`, [README](../README.md));
- what somebody gains by it, for example reading another Space.

The server, the web client, the desktop client, the Helm chart and what a release publishes all count. The development
values under `dev/` are no finding: they are public on purpose and apply only in the local cluster. Please test only
against an installation of your own, never against somebody else's or with other people's data.

## Which versions get fixes

A fix goes into `main` and the next release. Only the newest release gets fixes; there are none for earlier ones, so
updating is the way to get one ([Operations](../docs/operations.md) describes how). There is no release yet: until the
first one, only `main` counts.

## What to expect

- The answer comes in the report itself: whether it is a vulnerability, and what happens next. One person maintains
  Nacho, so there is no promised time.
- The fix is prepared in private and published with a release and a GitHub security advisory. The advisory names you if
  you want that.
- Please keep the details to yourself until then.
- There is no bounty.
