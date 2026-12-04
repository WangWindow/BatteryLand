---
name: project-docs
description: Use when creating, updating, reviewing, or organizing repository documentation such as a README, quickstart, user guide, reference, or contributor guide. Choose what readers need, put it in the right document, and verify it against the project.
---

# Project Docs

Write for the reader's next decision or action. Follow the request and the repository's established language, terminology, and document layout. Do not invent project policies, capabilities, or preferences to fill a template. Use `codestyle` for source comments and `dev-with-git` for development and Git delivery.

## Choose the document

| Reader's need | Appropriate home |
| --- | --- |
| Understand what the project does and take the first step | `README.md`; use the [README guide](references/readme.md). |
| Learn by completing a guided example or accomplish a specific task | A tutorial for learning, a how-to for a task, or a troubleshooting guide for common failures. |
| Look up inputs, configuration, flags, or API behavior | Reference or generated documentation; link to its canonical location. |
| Understand design choices and trade-offs | Architecture or design documentation; use a decision record if the project already tracks them. |
| Make changes or operate the project | Contributor guide for development and test setup; maintainer docs or a runbook for release, deployment, and operational work. |
| Find user-visible changes or upgrade safely | Release notes, changelog, or migration guide, as appropriate. |

The reader's goal matters more than the file name. Use the project's existing location. [Diátaxis](https://diataxis.fr/) offers useful distinctions between learning, doing, looking up facts, and understanding why; it does not require a folder for each kind of document. Keep one authoritative home for information and link to it rather than maintaining parallel copies.

## Write and verify

1. Identify the audience and the task. Inspect the relevant implementation, package metadata, configuration, release artifacts, or official docs before describing the current state.
2. Put the answer or shortest path first. For procedures, give prerequisites, where to run commands, steps in order, and an observable result. Name the platform, version, or permissions where they affect the steps. Show placeholders or safe sample data instead of real secrets.
3. Use descriptive headings, link text, and image alt text. Keep background separate from the instructions it supports. Update existing pages instead of creating a new page for every change.
4. Check paths, links, and examples against the documented version. Run new or changed safe examples when practical, and use the project's existing documentation checks if available. If a step needs an unavailable environment or would change real data or infrastructure, do not execute it without authorization; report what was checked and what was not.
