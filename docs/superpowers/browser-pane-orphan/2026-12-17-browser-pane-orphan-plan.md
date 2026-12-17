---
title: Plan — destroy a workspace's browser panes when the workspace is removed
date: 2026-12-17
spec: docs/superpowers/browser-pane-orphan/spec-browser-pane-orphan.md
branch: bugfix/browser-pane-orphan-on-workspace-delete
plan_run_id: pr_d83728c75363
---

# Plan: destroy a workspace's browser panes when the workspace is removed

Split decision: three tasks in two waves. Two parts are separable: a pure removal tracker, and a
registry method that copies `destroy(paneId)`, each with its own files. A third task wires them
up. The split pays because the spec has 8 criteria and the registry task earns the cheap tier.

## Criterion → task mapping

| Spec criterion | Owner |
|---|---|
| 1. A test reproduces the bug and fails before the fix | Task 3 |
| 2. Every pane goes, terminals released, row unchanged | Task 3 |
| 3. Revive, early delete, archive, unarchive: (a) to (d) | Task 1 (detection and grace). Task 3 adds the archive cleanup criterion. |
| 4. No false removal: (a) to (g) | Task 1 |
| 5. The repo's test rules | Task 3 (each task also carries its own criterion) |
| 6. Existing behaviour unchanged | Task 3 |
| 7. Fork CI green | Task 3 |
| 8. Manual check on a fork build | The "Manual verification gate" below, owned by the controller with Patrick |

## Manual verification gate (spec criterion 8)

- **Owner.** The controller session, together with Patrick, who installs the fork build.
- **When.** After Task 3 is accepted and `/review-now finishup` has run, and once Patrick's
  daily fork build (branch `build/fswatch-main`) includes this branch.
- **Steps.** Create a throwaway workspace in project anti-tangent-mcp, run
  `superset browser open` on any URL, then `superset ws delete --local <id>`.
- **Evidence.** Record four items in the PR conversation and the work log:
  - the fork build version;
  - the `main.log` `[web-contents] destroyed` line for the pane, with a timestamp within 10 s
    of the delete returning;
  - `superset browser list --workspace <id>` returning `[]`;
  - the renderer pid gone.
- **Archive.** The same check with `superset ws archive` in place of the delete. The pane is
  destroyed within 10 s.

It is tracked as its own entry in the host task list and is not an implementer task.

Comments: anti-tangent-protocol implementer.md §4.4

## Constraints for every task

- **Testing.** The sandbox runs no `bun`, installs or builds. Run tests, lint and typecheck
  only in fork CI, with the spec's `ci_run` procedure (spec, "Verify"), on a branch named
  `ci/browser-pane-orphan-t<N>-<HHMM>`. Never push the workflow file to the fix branch.
- **Commits.** Commit as `p@patiently.io` with `--trailer "anti-tangent-task: <N>"`, and only
  your own Files, by pathspec: `git add -- <Files> && git commit -m "…" -- <Files>`.
- **Files you do not own.** For a file outside your Files, stop and report.
- **Test rules.** Follow the repo's test rules in `AGENTS.md`: no `mock.module` of a module
  others import for real, no real waiting (inject the clock and the timers), and one test per
  behaviour.
- **Comments.** Follow the repo's comment rule (`AGENTS.md`, "Comments"): name and type first,
  and comment only what code cannot say.

### Task 1: Pure workspace removal tracker

**Depends on:** none
**Tier:** frontier

**Goal:** A pure, injectable tracker turns host `workspace.list` answers and `workspace:changed` events, per query key, into removals (`removed` or `archived`) after the spec's removal rule, including the 5 s grace window and its cancellation.

**Acceptance criteria:**
- **API.** The tracker is a pure module with no React, no imports of query clients, event buses or registries, and an injected clock and timer.
  - It takes answers per key (organization and machine), as `queryFn` rows with `id`, `archivedAt` and `archiveReason`.
  - It takes host events per key: `created`, `updated` (with the snapshot's `archivedAt` and `archiveReason`) or `deleted`.
  - It reports to a listener as `{ workspaceId, kind: "removed" | "archived" }`, once per removal lifecycle of an id under a key.
  - A lifecycle ends with the report. A later revive or unarchive starts a new one: a `created` event, an `updated` event that is not archived, or the id confirmed again in an answer. A later deletion or archive then reports again.
  - Keys are independent: the same id under two keys is tracked separately.
  - A `dispose()` cancels every pending grace timer and drops all state.
- **Removed by an event.** A `deleted` event for an id reports `removed` after the grace window, whether or not the id was confirmed and whether or not the key has an answer yet (spec criterion 3(b)).
- **Revive.** A `created` or `updated` event (not archived) for the id inside the window cancels the report (spec 3(a)).
- **Removed by an answer.** Each id confirmed under the key that a later answer lacks reports `removed` at once. That holds whether one id or several drop, as long as at least one confirmed id remains in the answer, or exactly one id was confirmed.
  - An answer that drops every one of two or more confirmed ids reports nothing, and the ids stay confirmed (spec 4(f)).
  - Pending grace timers from events are not affected by any answer, except that an answer listing an id cancels its pending `deleted` timer as a revive.
- **Archived.** A confirmed id that turns user-archived (`archivedAt` set, `archiveReason: "user"`), through an `updated` event or an answer, reports `archived` after the window (spec 3(c), detection). An unarchive inside the window cancels it (spec 3(d)).
- **No false removal.** Tests show no report for:
  - a failed answer, which is never passed in (spec 4(a));
  - an optimistic id never confirmed, followed by an answer without it (spec 4(b));
  - a local cache removal, which is never passed in (spec 4(c));
  - a key that stops receiving input, after an org switch or host churn (spec 4(d));
  - an `updated` event that changes only name, branch or tags (spec 4(e)).
- **Sandbox targets.** The tracker documents in its type that sandbox targets are never passed in. Task 3 enforces it (spec 4(g)).
- **Tests.** The tests are co-located `bun:test` tests with an injected clock, with no `mock.module` and no real timers.
- **CI.** One fork CI run on a `ci/` branch shows "Desktop test suite", "Lint" and "Desktop typecheck" passing with this task's commits.

**Non-goals:**
- Wiring into `useHostWorkspacesSource`, subscriptions, or any cleanup (Task 3).
- Snapshot rows, merged `workspaces` output, and the `archived` query key, which are never inputs.

**Context:**
- Spec sections "Removal rule" and "Acceptance criteria" 3 and 4.
- How the source writes its cache: `apps/desktop/src/renderer/hooks/host-workspaces/useHostWorkspaces/useHostWorkspaces.ts`, the `queryFn` at `:215-238`, the listener at `:291-334`, and `upsertWorkspace`/`removeWorkspace` at `:452-475`.
- Event shape: `applyWorkspaceChangedEvent` in `useHostWorkspaces.utils.ts:262-320`.
- Archive semantics: `isTombstonedWorkspace` at `useHostWorkspaces.utils.ts:58-62`, and `packages/host-service/src/workspaces/local-workspace-store.ts:476-600`.

**Files:**
- Create: `apps/desktop/src/renderer/hooks/host-workspaces/useHostWorkspaces/utils/workspaceRemovalTracker/workspaceRemovalTracker.ts`
- Create: `apps/desktop/src/renderer/hooks/host-workspaces/useHostWorkspaces/utils/workspaceRemovalTracker/workspaceRemovalTracker.test.ts`
- Create: `apps/desktop/src/renderer/hooks/host-workspaces/useHostWorkspaces/utils/workspaceRemovalTracker/index.ts`

### Task 2: Destroy browser runtimes by workspace

**Depends on:** none
**Tier:** cheap — copies the existing `destroy(paneId)` method and the fake-IPC test setup in `browserRuntimeRegistry.test.ts`

**Goal:** `BrowserRuntimeRegistryImpl` can destroy every entry that belongs to one workspace.

**Acceptance criteria:**
- **The method.** A new public method named exactly `destroyWorkspace(workspaceId: string): void` calls the existing `destroy(paneId)` for every entry whose `workspaceId` matches. That includes entries created through `openBackground` that no layout holds.
- **Other workspaces.** Entries of other workspaces are untouched: no `unregister` IPC for them.
- **Empty case.** Calling it for a workspace with no entries, or a second time, does nothing and does not throw.
- **Tests and CI.** The tests extend `browserRuntimeRegistry.test.ts` with its existing `new BrowserRuntimeRegistryImpl({...})` fake IPC, with no `mock.module`, and all existing cases pass unmodified. One fork CI run on a `ci/` branch passes "Desktop test suite", "Lint" and "Desktop typecheck".

**Non-goals:**
- Any caller of the new method (Task 3).
- Changes to `destroy`, the hidden pool, or eviction.

**Context:**
- `.../BrowserPane/browserRuntimeRegistry.ts`: `entries`, `workspaceId` at `:78`, `openBackground` at `:856-870`, `getWorkspaceId` at `:1002`, `destroy` at `:1011-1028`.
- The test setup at `browserRuntimeRegistry.test.ts:1-60`, and the background-open test at `:249`.

**Files:**
- Modify: `apps/desktop/src/renderer/routes/_authenticated/_dashboard/workspace/$workspaceId/hooks/usePaneRegistry/components/BrowserPane/browserRuntimeRegistry.ts`
- Modify: `apps/desktop/src/renderer/routes/_authenticated/_dashboard/workspace/$workspaceId/hooks/usePaneRegistry/components/BrowserPane/browserRuntimeRegistry.test.ts`

### Task 3: Clean up removed workspaces and wire the tracker in

**Depends on:** Task 1, Task 2
**Tier:** frontier

**Goal:** The desktop destroys a removed workspace's browser runtimes and releases its terminal runtimes, and destroys an archived workspace's browser runtimes, driven by one tracker fed from the provider's host-workspaces source (spec Goal).

**Acceptance criteria:**
- **Spec criterion 1.** The first commit of this task is red. It holds the regression tests and a no-op cleanup stub, with Tasks 1 and 2 already on the branch.
  - The tests drive the real tracker and a `BrowserRuntimeRegistryImpl` with fake IPC (`p1` in `ws-a`, `p2` in `ws-b`) through the cleanup.
  - For the event case and for the answer case, they assert `unregister` for `p1` and not for `p2`.
  - A fork CI run on that commit fails in "Desktop test suite" on those assertions. Record the run URL in the report.
- **Spec criterion 2.** The pure cleanup function takes the removal, the registry, a terminal `release(terminalId)` function and a row getter `(workspaceId) => PaneLifecycleRow | undefined`.
  - The component binds the getter to `collections.workspaceLocalState.get` from `useCollections()`, which is the current organization's collection.
  - `undefined` means no terminal is released.
  - The component supplies the module singletons `browserRuntimeRegistry` and `terminalRuntimeRegistry.release`. The pure function's tests use a `BrowserRuntimeRegistryImpl` with fake IPC and a recording `release`. The component itself stays untested wiring (spec criterion 5).
  - For `removed`, it destroys all the workspace's registry entries and releases the terminal ids in that workspace's `workspaceLocalState` row, when the current organization has one.
  - The row is never modified. Tests assert all three.
- **Archive cleanup (added by this task).** For `archived`, the cleanup destroys the browser runtimes and releases no terminal runtime. A test asserts it.
- **Wiring.**
  - In `useHostWorkspacesSource`, `queryFn` answers and `workspace:changed` events feed the tracker for non-sandbox targets only (spec 4(g)). Optimistic `upsertWorkspace` and `removeWorkspace` writes do not.
  - Both ingestion points use the same key, built from the target's `organizationId` and `machineId`, as `getHostWorkspacesQueryKey(target)` does (`useHostWorkspaces.utils.ts:103-116`): the `queryFn` of that target, and the listener registered for that target. A helper shared by both sites builds the key, and a test covers the same workspace id under two different keys.
  - `UseHostWorkspacesResult` exposes `subscribeWorkspaceRemovals(listener): () => void`, which returns an unsubscribe function.
    - The tracker is created on the first subscription. Answers and events received before it are not tracked; the cleanup component subscribes when it mounts.
    - The last unsubscribe calls the tracker's `dispose()`, which cancels pending grace timers and drops its state.
    - An instance with no subscriber does no tracking work. This covers the scoped instance in `useAccessibleWorkspaces`.
  - `HostWorkspacesProvider` passes it through. `WorkspaceRemovalCleanup`, mounted inside `HostWorkspacesProvider` in `routes/_authenticated/layout.tsx`, subscribes on mount and unsubscribes on unmount, and passes each removal to the pure cleanup function. It holds no other logic.
- **Spec criteria 5 and 6.** No test uses `mock.module` on a module other files import. The existing `paneLifecycleRows.test.ts`, `browserRuntimeRegistry.test.ts` and `useHostWorkspaces.utils.test.ts` cases pass unmodified. `useGlobalBrowserLifecycle` and the sidebar delete path keep their behaviour.
- **Spec criterion 7.** A fork CI run of the branch HEAD passes "Desktop test suite", "Lint" and "Desktop typecheck". Record the run URL.

**Non-goals:** everything in the spec's Non-goals, notably cloud workspaces, pausing hidden panes, late opens, stale rows, and main-side reaping.

**Context:**
- Spec: "Removal rule", "Files", "Verify".
- Mount order: `routes/_authenticated/layout.tsx:274` (`GlobalBrowserLifecycle`, outside) and `:281` (`HostWorkspacesProvider`).
- The second, scoped caller of `useHostWorkspacesSource` that must not track: `useAccessibleWorkspaces.ts:218`.
- The injection precedent: `sidebarMutations.ts:58`.
- The terminal-id extraction to share: `getTerminalRuntimeId` and `cleanupWorkspacePaneRuntimes` in `useDashboardSidebarState.ts:269-287`, and `extractPaneIds` in `components/utils/paneLifecycleRows`.
- The tracker comes from Task 1 and `destroyWorkspace` from Task 2.

**Files:**
- Create: `apps/desktop/src/renderer/routes/_authenticated/components/WorkspaceRemovalCleanup/WorkspaceRemovalCleanup.tsx`
- Create: `apps/desktop/src/renderer/routes/_authenticated/components/WorkspaceRemovalCleanup/index.ts`
- Create: `apps/desktop/src/renderer/routes/_authenticated/components/WorkspaceRemovalCleanup/utils/cleanupRemovedWorkspace/cleanupRemovedWorkspace.ts`
- Create: `apps/desktop/src/renderer/routes/_authenticated/components/WorkspaceRemovalCleanup/utils/cleanupRemovedWorkspace/cleanupRemovedWorkspace.test.ts`
- Create: `apps/desktop/src/renderer/routes/_authenticated/components/WorkspaceRemovalCleanup/utils/cleanupRemovedWorkspace/index.ts`
- Modify: `apps/desktop/src/renderer/hooks/host-workspaces/useHostWorkspaces/useHostWorkspaces.ts`
- Modify: `apps/desktop/src/renderer/hooks/host-workspaces/useHostWorkspaces/useHostWorkspaces.utils.ts`
- Modify: `apps/desktop/src/renderer/hooks/host-workspaces/useHostWorkspaces/useHostWorkspaces.utils.test.ts`
- Modify: `apps/desktop/src/renderer/routes/_authenticated/providers/HostWorkspacesProvider/HostWorkspacesProvider.tsx`
- Modify: `apps/desktop/src/renderer/routes/_authenticated/layout.tsx`
- Modify: `apps/desktop/src/renderer/routes/_authenticated/hooks/useDashboardSidebarState/useDashboardSidebarState.ts`
- Modify: `apps/desktop/src/renderer/routes/_authenticated/components/utils/paneLifecycleRows/paneLifecycleRows.ts`
