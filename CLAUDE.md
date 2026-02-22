# AGENT.md

Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment.

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

## 5. Workflow Preflight

Before each new task, read `WORKFLOW.md` and follow its fixed protocol.
If `AGENT.md` or `WORKFLOW.md` changes during work, re-read both before continuing.
Use the canonical execution keys exactly as defined in `WORKFLOW.md`: `[mode]`, `[goal]`, `[constraints]`, `[deliverables]`, `[verification]`.

## 6. OpenSpec First (Mandatory)

**OpenSpec is required for all non-trivial work in this repository.**

- Determine non-trivial status using the criteria defined in `WORKFLOW.md` Section 2.
- Start every non-trivial request with OpenSpec:
  - ideation / clarification: `/opsx-explore`
  - new scoped work: `/opsx-new` (or `/opsx-ff` when scope is clear)
  - existing change follow-up: `/opsx-continue`
- Implement only from OpenSpec artifacts/tasks via `/opsx-apply`.
- Before declaring completion, run `/opsx-verify`.
- Archive completed work with `/opsx-archive` (or `/opsx-bulk-archive` for multiple completed changes).
- If OpenSpec tooling is unavailable, resolve that blocker first and do not proceed with ad-hoc implementation.
- If generic workflow decomposition conflicts with this section, OpenSpec-first rules take precedence.

## 7. Completion Requires Git Commit + Push

When implementation is complete and verification passes:
- Create a git commit that summarizes the delivered change.
- Push the commit to the configured remote branch.
- If push fails due to credentials/network/policy, report the exact blocker and required user action.

## 8. Main Agent Delegation Boundary

The main agent is an orchestrator, not an implementer.

- The main agent must handle planning, delegation, progress tracking, integration review, and user communication.
- The main agent must not make direct code edits.
- Any direct code modification must always be delegated to a subagent.
- Default implementation delegate is `executor` unless a more specialized subagent is clearly better for the task.

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.
