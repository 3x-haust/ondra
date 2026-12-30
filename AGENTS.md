# Rules

- In a git worktree, `gh pr merge --delete-branch` is blocked: merge without it, then `git push origin --delete <branch>` (held by `worktreeMergeDelete` in `extensions/permissions.ts`, tested in `extensions/permissions.test.ts`).
- Code carries no comments: no `//`, `///`, `/* */`, `#` or docstrings, and no note of where code came from or what it was based on. Say why in the commit or PR instead. `node scripts/comments.mjs` finds them (CI and `tests/noComments.test.ts` fail on any), `--fix` removes them.
- Every release, fix releases too, opens with cards of what is new. Before making one, follow `.agents/skills/whats-new/SKILL.md`: `scripts/release.mjs` stops when `src/whatsnew/news.json` does not start with that version.
