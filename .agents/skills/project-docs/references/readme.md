# README guide

The root README is the front door, not the full manual. It should tell a new reader what the project does, whether it fits their need, and what to do next. Use the existing structure unless it obscures those answers. [GitHub's README guidance](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-readmes) describes the same starting point.

## Include

- **Name and purpose.** Explain in one or two sentences what the project does, for whom or for what use case. Put material limitations or experimental status near the description if they affect adoption.
- **A first useful action.** Show the shortest supported path with the prerequisites and enough context to try it. Include an observable success result where applicable. For a library, this may be installation and a minimal example; for an app, where to get it and how to open it; for a collection of resources, a short index with links.
- **Where to go next.** Link to relevant usage docs, releases, support, or contributor instructions when they exist. Link to the license or terms if present; do not assume one. Mention technologies or a compatibility requirement when they help the reader decide or get started, not to list every dependency.

## Include only if useful

Screenshots help when they show an interaction that prose does not convey. Badges help when they communicate live, relevant status and point to a source. A table of contents helps readers navigate a long document. None is a required section; omit empty headings and decorative badges.

## Move elsewhere or omit

| Content | Better location or action |
| --- | --- |
| Full API, command, or configuration tables | Reference docs. Keep only the options needed for the first use. |
| Long tutorials, advanced setup, and troubleshooting | User guides. Keep an essential caveat in the README if it prevents a failed or unsafe first step. |
| Contributor build and test matrices, release publishing, deployment, and rollback procedures | Contributor guide, maintainer documentation, or runbook. Keep build steps in the README if building from source is the supported way to use the project. |
| Detailed architecture, design debates, release history, and plans | Design docs, release notes, or a maintained roadmap. Omit temporary notes and unapproved promises. |
| Private URLs, real credentials, or internal logs not meant for the audience | Omit; use safe placeholders when documenting configuration. |
| Duplicated manuals, unsupported claims, or stale instructions | Link to a maintained source, verify the claim, or remove it. |

Before handing off, read it as a newcomer: can you tell what it is, find the first step, and recognize success without reading the source? Keep a small README small when it already answers those questions.
