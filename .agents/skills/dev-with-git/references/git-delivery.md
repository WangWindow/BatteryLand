# Git delivery

These are defaults for authorized work. Follow the repository's contributor rules, branch protections, and review requirements. Do not infer permission to commit, merge, open a pull request, push, or rewrite history from permission to edit files.

## Branches and the working tree

- Keep work visible in the current checkout by default. Reuse a suitable task branch, or create a short-lived branch before editing when the agreed workflow calls for one. Confirm the actual base branch; do not assume it is called `main`. Use a worktree only when isolation is needed or requested.
- Inspect staged and unstaged changes before editing and before staging. Stage only the authorized change, not the whole tree. Do not include unrelated changes that were already staged. If the commit cannot be isolated safely, stop and ask how to proceed. Do not discard, unstage, or stash unrelated work to manufacture a clean state.

## Commits and review

- Keep a small fix in one coherent commit. Split larger changes only at meaningful boundaries; keep dependent parts together when splitting would produce a broken intermediate state. Review the staged diff before committing.
- Default to English [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/), matching the repository's established types and scopes. Add a body after a blank line for substantial changes: explain the problem, what changed, and its impact rather than restating the diff, a principle shared by the Git project's [SubmittingPatches](https://git-scm.com/docs/SubmittingPatches). A clear one-line header is enough for a small correction unless the project requires more.
- For an authorized pull request, describe the outcome and relevant trade-offs or compatibility implications. Include only checks actually run and call out anything a reviewer still needs to verify. [GitHub flow](https://docs.github.com/en/get-started/using-github/github-flow) is one example of branch-based review, not a requirement to use GitHub or open a PR.

Example of a substantial commit:

```text
fix(import): preserve the last successful checkpoint

Write the checkpoint only after a batch is persisted. A failed batch can
then retry without skipping records from its last successful checkpoint.
```

## Integrate only as authorized

- When local integration is authorized, prefer a fast-forward into the confirmed target branch if the repository permits it. Otherwise follow the documented merge or pull request process. Do not force a merge, bypass protections, or rewrite history to make integration succeed.
- Verify the result before deleting the task branch; delete it only as part of the agreed cleanup. Push or publish only when explicitly authorized. Report the actual commit and integration status.
