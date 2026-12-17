---
title: Destroy a workspace's browser panes when the workspace is removed
status: proposed (reviewed; decisions taken 2026-12-17; awaiting Patrick's approval)
date: 2026-12-17
branch: bugfix/browser-pane-orphan-on-workspace-delete (from upstream ParadevAI/Paradev main 5ad5c4b369)
kind: bug-fix brief (anti-tangent investigate)
---

# Destroy a workspace's browser panes when the workspace is removed

## Symptom

Paradev desktop on Linux (Electron 44.10.0, fork builds 2.0.19-fswatch.2/.3) crashes a few
times a day. It crashed five times on 2026-12-17: the window renderer exited with code 133
(SIGTRAP) at 11:19, 13:45 and 18:34 UTC, and the main process crashed with
`CommandBufferHelper::AllocateRingBuffer() failed` at 16:19 and 19:14. At every monitored
crash, `/dev/shm` (1 GB) was full: 1023–1024 MB.

`/dev/shm` fills because browser panes of deleted workspaces are never destroyed.
- The `/review-now` flow opens its review console in a browser pane, in a workspace that a
  poller later deletes with `superset ws delete --local <id>`. The pane is still open then.
- The pane's renderer survives the delete. Main still holds it as `registered`, and
  `main.log` never logs `[web-contents] destroyed` for it.
- The console page keeps polling a round that no longer exists, and each poll leaves one
  2 MB shared-memory segment behind (see Cause).
- In the `/dev/shm`-full snapshot `precrash-20261217T1617Z/shm-fds-per-pid.txt`, two such
  renderers hold 483 segments, about 966 of 1024 MB.
- Destroying the pane frees its memory at once. On each app restart, `/dev/shm` fell from
  1023 MB to 21–38 MB.

## Cause

### 1. Paradev: a workspace removed outside the sidebar leaves its browser panes alive (the bug fixed here)

- **Where the layout lives.** Browser panes live in the layout stored in the renderer's
  `workspaceLocalState` row. That collection is per-organization localStorage and no server
  syncs it (`apps/desktop/src/renderer/routes/_authenticated/providers/CollectionsProvider/collections.ts:155-168`).
- **The only lifecycle sweep.** `useGlobalBrowserLifecycle` destroys a browser runtime only
  when the pane leaves that layout
  (`.../components/GlobalBrowserLifecycle/hooks/useGlobalBrowserLifecycle/useGlobalBrowserLifecycle.ts:84-118`,
  `.../components/utils/paneLifecycleRows/paneLifecycleRows.ts:71-93`).
- **The only paths that clean up.** Just three renderer paths clean a workspace's pane
  runtimes before the workspace goes away, all through `cleanupWorkspacePaneRuntimes`
  (`.../hooks/useDashboardSidebarState/useDashboardSidebarState.ts:280-287`):
  - the UI single delete (`DeleteWorkspaceMount.tsx:55`);
  - the UI bulk delete (`useBulkWorkspaceDelete.ts:239`);
  - hide-in-sidebar (`sidebarMutations.ts:76`).
- **What a CLI delete does.** `superset ws delete` goes to host-service
  (`packages/host-service/src/trpc/router/workspace/workspace.ts:261-275` → `destroyWorkspace`,
  `teardownMode: "best-effort"`). `destroyWorkspace` first tombstones the row, which
  broadcasts `workspace:changed` with `eventType: "deleted"`
  (`.../workspace-cleanup/workspace-cleanup.ts:375`,
  `packages/host-service/src/workspaces/local-workspace-store.ts:476-507`). Only then does it
  kill the PTYs and close the chats (`workspace-cleanup.ts:601,613-616`).
- **A failed destroy revives the workspace.** It restores the row and broadcasts `created`
  (`workspace-cleanup.ts:530`, `local-workspace-store.ts:530-551`).
- **Who hears the event.** Only the host-workspaces query listens to it, and it only filters
  the row out of its cached list
  (`apps/desktop/src/renderer/hooks/host-workspaces/useHostWorkspaces/useHostWorkspaces.ts:291-334`,
  in `useHostWorkspacesSource`,
  `useHostWorkspaces.utils.ts:273-277`). Nothing passes it on to the pane runtimes.
- **The result.** The `workspaceLocalState` row keeps its layout with the browser pane in it.
  The pane never counts as removed: `getRemovedPaneLocations` skips it at
  `paneLifecycleRows.ts:83`, because the pane is still present. No destroy is ever
  scheduled.
- **No other reaper.**
  - Main has no workspace-deletion signal. It reaps panes only when the window closes, or
    when the window's main frame navigates or reloads
    (`apps/desktop/src/main/lib/browser/pane-views.ts:207-223`).
  - The renderer's hidden-pane pool never evicts such a pane in practice: 6 % of RAM
    budget, the 3 newest always kept, `idleMs: Infinity`, and memory measured as
    `workingSetSize`, which does not include `/dev/shm`
    (`.../BrowserPane/browserRuntimeRegistry.ts:88-94`,
    `apps/desktop/src/main/lib/browser/browser-manager.ts:846-851`).
- **Every path with the gap.** Every path that removes a workspace outside the sidebar's own
  delete has it. Each local or remote host path below reaches the renderer only as a
  `deleted` event, or as a row missing from that host's `workspace.list` answer:
  - CLI `ws delete`;
  - MCP/agent `workspaces_delete`;
  - project removal (`packages/host-service/src/projects/project-deletion.ts:91`);
  - retention expiry and the startup reconcile of archived workspaces
    (`.../runtime/archived-workspace-cleanup/archived-workspace-cleanup.ts:131`,
    `.../runtime/archived-workspace-reconcile.ts:64`);
  - move-to-another-computer, which gives the workspace a new id;
  - a delete made on another device, for a host this desktop lists.

  Cloud workspace delete has the gap too, but by another route. A sandbox is a host target
  only while its workspace is open, it skips the event bus
  (`useHostWorkspaces.ts:141-168,295`), and a cloud delete is an archive on the cloud list
  (`DeleteWorkspaceMount.tsx:31-42`, `useArchiveCloudWorkspace.ts`). It is left to a
  follow-up.

Live repro on 2.0.19-fswatch.3 (19:52 UTC): a throwaway workspace, `superset browser open`
on `https://example.com`, then `superset ws delete --local`:

```
[2026-12-17 19:52:25.267] [web-contents] created { id: 4, type: 'browserView', pid: 232816, url: 'https://example.com/', paneId: 'pane-0fcb5f3d-…' }
superset ws delete --local ae7bee57-…        → {"deleted":["ae7bee57-…"],"failed":[]}   (19:53:12)
resources.jsonl 19:57:05  {"id":4,…,"ageS":281,"paneId":"pane-0fcb5f3d-…","registered":true}
superset panes list --workspace ae7bee57-…   → still returns the layout, activePaneId = the orphan
superset panes close --workspace ae7bee57-… --pane pane-0fcb5f3d-…   (20:03:39)
[2026-12-17 20:03:41.301] [web-contents] destroyed { id: 4, … paneId: 'pane-0fcb5f3d-…' }
```

The pane lived for 10.5 minutes with no destroy, until it was closed by hand. Closing it took
it out of the layout, and the existing 500 ms sweep destroyed it, which shows the destroy path
itself works.

### 2. claude-sandbox review console: each poll of a closed round leaks 2 MB (the amplifier, another repo)

- **The poll never stops.** `/opt/review-console/template.html:2470` runs
  `setInterval(poll, 2000)` and never clears it. Once `/review-now` removes the round,
  `/state` answers 404 with a `text/plain` body (`/usr/local/bin/review-console:244-247`).
- **The body is never read.** `poll()` returns without reading that body on both 404
  branches (`template.html:1600-1609`): through `roundClosed()` when a post was under way, or
  through the non-JSON banner branch. Chromium keeps each unread response's 2 MB data pipe
  until the page's garbage collector runs, and a near-idle page seldom collects.

Controlled repro on 2.0.19-fswatch.3, 20:05–20:19 UTC.
- **Setup.** A throwaway round, a copy of an old `overview-*` round, served by the running
  console (404 body: `/usr/local/bin/review-console:244-247`). It was opened with
  `superset browser open` in a throwaway workspace that still existed. The pane was hidden
  throughout. The renderer was pid 339631.
- **Live round.** `/state` 200 for 3.5 min: 0 shm segments added.
- **Round files removed.** `/state` 404: one 2 MB segment a minute, the throttled rate for
  hidden timers.
  ```
  20:09:17 404 state
  20:09:17 maps=12  20:10:17 maps=13  20:11:17 maps=14  20:12:17 maps=15  20:13:02 maps=15
  ```
- **Poll swapped for one that reads the body.** Through `superset browser eval`: 9 polls,
  0 segments added (`maps` 16 → 16).
- **The same poll without reading the body.** 9 polls, 9 segments added (`maps` 4 → 13
  shm fds).
- **Pane closed with `superset panes close`.** `[web-contents] destroyed` logged, the
  renderer exited, and `/dev/shm` fell from 63 MB to 36 MB.

The fast leak rate in the monitor log, one segment every 2 s (about 60 MB/min, pids 455319
and 2475158), is the same poll without timer throttling. The slow rate, one segment a minute
per renderer (pids 1072147, 1090492, 1240428 and 1476405), is the throttled one.

### What this rules out

- **The handover's leading hypothesis.** It was that the destroy waits for an owner row that
  never comes back. That guard (`paneLifecycleRows.ts:84-88`,
  `useGlobalBrowserLifecycle.ts:76-82,105-114`) is not reached after a CLI delete, because
  the row is never deleted. It only affects the two create-rollback deletes
  (`useWorkspaceCreates.ts:269`, `useCreateCloudWorkspace.ts:88`). It is still a latent gap
  there: see Follow-ups.
- **Hidden panes compositing off screen.**
  - A hidden pane is set with `setVisible(false)` (`pane-views.ts:105-129`), and background
    throttling is on unless an agent holds the pane (`browser-manager.ts:397-402`).
  - Only agent-driven panes are parked visible at `PARKED_X`.
  - A static page orphaned by `ws delete` stayed flat at 5 shm fds / 1 MB for over 20 min
    (pid 114405).
  - A busy page (CSS animation, rAF loop, 100 ms timer), hidden in a workspace that still
    existed, also stayed flat.
- **Page activity in general.** Only unread HTTP response bodies leaked in these tests.
- **The renderer fd limit** (soft 1024): no process went above about 420 fds.
- **The instrumentation.** The 15:10–16:19 leak ran before the instrumented build existed.

## Goal

When a host-service that this desktop lists (the local host, or a remote host, not a cloud
sandbox) reports that a workspace is gone (deleted or tombstoned, by any path), the desktop
destroys every browser pane runtime of that workspace within 10 s, and releases its terminal
runtimes. When such a host reports that a workspace was archived by the user, the desktop
destroys that workspace's browser pane runtimes too (Patrick, 2026-12-17). The page's renderer
and its shared memory are freed whether or not the page is
active. The guards against transient absence stay in force: sleep and wake, an org switch, a
host that does not answer, a workspace created but not yet listed, and a delete that fails
and revives the workspace within the grace window, and an archive undone within it.

## Removal rule

The rule is per host target, keyed by the `workspace.list` query key (organization, machine).

- **Confirmed.** A workspace id is confirmed for a key when either of these lists it:
  - an answer from that key's `queryFn` (`useHostWorkspaces.ts:215-238`);
  - a host `created` or `updated` `workspace:changed` event.

  Local cache writes never confirm an id: `cache.upsertWorkspace` (optimistic creates,
  `useWorkspaceCreates.ts:310-346`) and `cache.removeWorkspace` (create rollback and id
  adoption, `useWorkspaceCreates.ts:413-414,444-445`).
- **Removed by an event.** A host `deleted` event removes the id, whether or not it was
  confirmed and whether or not the query has data yet. Only host-service sends it, so it is
  not a transient absence. The destroy waits a 5 s grace window. A `created` or `updated`
  event for the same id inside the window cancels it, which covers a destroy whose preflight
  fails and revives the row.
- **Removed by an answer.** A later successful `queryFn` answer for the same key that lacks a
  confirmed id removes it at once. That answer is the 30 s fallback refetch, which repairs
  missed events.
  - **Guard:** an answer that drops every confirmed id while two or more were confirmed is
    ignored for removal. Deleted events still apply. This covers a different host-service
    instance answering under the same key, which `useWorkspaceMissVerdict.ts:78-86` treats
    as real.
- **Archived by the user.**
  - **The signal.** A confirmed id becomes user-archived (`archivedAt` set,
    `archiveReason: "user"`) through a host `updated` event or a `queryFn` answer. Host
    archive broadcasts `updated` (`local-workspace-store.ts:589`). The event payload carries
    `archivedAt` and `archiveReason`, and an unarchive sends `archivedAt: null`
    (`useHostWorkspaces.utils.ts:307-317`).
  - **What happens.** After the same 5 s grace, the workspace's browser runtimes are
    destroyed. An unarchive inside the window cancels the destroy.
  - **What is kept.** Terminal runtimes are not released, because host-service suspends and
    restores the sessions itself. The layout is kept, so pages reload from their persisted
    URLs on unarchive. In-page state, such as scroll position or form input, is lost.
- **Never removal.**
  - a failed or errored refetch;
  - a target that stops being queried (org switch, host churn): its key's confirmed set is
    kept, not diffed;
  - snapshot rows (`useHostWorkspaces.ts:176-211`);
  - the merged `workspaces` and `archivedWorkspaces` output;
  - the `archived` query key;
  - sandbox targets (`isSandbox`), which this rule skips completely.
- **One detector.** Detection runs once per window. `useHostWorkspacesSource` also runs scoped
  in `useAccessibleWorkspaces.ts:218`, so detection only feeds subscribers, and only the
  provider's instance has one: the cleanup hook mounted inside `HostWorkspacesProvider`. An
  instance with no subscriber does no removal work.
- **Cleanup.** For each removed id:
  - destroy every browser registry entry whose `workspaceId` is that id, whether or not it
    is in a layout;
  - release the terminal runtimes in that id's `workspaceLocalState` row of the current
    organization, if the row exists. The host has already killed the PTYs, so a row in
    another organization only leaves renderer memory behind;
  - do not modify or delete the `workspaceLocalState` row.
- **Not changed.** The 500 ms grace and owner-row guard in `useGlobalBrowserLifecycle`, the
  sidebar delete path, and the hidden-pane pool. A double cleanup with the sidebar path is
  safe: `destroy` returns early for an unknown pane (`browserRuntimeRegistry.ts:1011-1013`),
  and `release` never kills a PTY (`terminal-runtime-registry.ts:468-473`).
- **Accepted risk: a mounted pane.**
  - **When it happens.** A workspace whose route is open is tombstoned by another path,
    after which its destroy fails and it is revived more than 5 s later. The UI delete
    navigates away first, and the CLI delete is best-effort, so this needs a failing
    non-best-effort destroy from elsewhere.
  - **What happens.** The open `BrowserPane` is blank until the user leaves the workspace
    and comes back, when the pane reloads from its persisted URL.

## Acceptance criteria

1. **A test reproduces the bug and fails before the fix.**
   - **The red commit.** It contains the regression tests and no-op stubs of the new seams:
     the removal tracker, the cleanup function, and the registry's by-workspace destroy.
     The tests compile, and fail on their assertions.
   - **What the tests assert.**
     - **Setup.** The cleanup is given a `BrowserRuntimeRegistryImpl` built with a fake IPC,
       as in `browserRuntimeRegistry.test.ts:46`. The registry holds pane `p1` in `ws-a`
       and `p2` in `ws-b`.
     - **The event case.** A host `deleted` event for `ws-a`, then the grace window passing
       on an injected clock. The browser `unregister` IPC is called for `p1` and not for
       `p2`.
     - **The answer case.** An answered list `[ws-a, ws-b]`, then an answered list `[ws-b]`.
       The same outcome.
   - **On the red commit** fork CI's "Desktop test suite" fails on these assertions.
2. **Every pane goes, and terminals are released.**
   - All registry entries of the removed workspace are destroyed, including one that is in
     no layout.
   - The terminal runtimes in the removed workspace's row are released, through an injected
     `release`.
   - The row is unchanged.
3. **Revive and late delete.** Tests show that:
   - (a) `deleted` followed by `created` for the same id inside the grace window destroys
     nothing;
   - (b) a `deleted` event that arrives before the query's first answer still removes the
     id;
   - (c) a user archive, by event or by answer, destroys the browser runtimes after the grace
     window, releases no terminal runtime, and leaves the row unchanged;
   - (d) an archive followed by an unarchive inside the grace window destroys nothing.
4. **No false removal.** Tests show that nothing is destroyed when:
   - (a) a refetch fails and the prior rows are kept;
   - (b) an optimistic `cache.upsertWorkspace` row is followed by an answer without it (a
     create in flight);
   - (c) `cache.removeWorkspace` removes a row;
   - (d) a target stops being queried, or the organization changes;
   - (e) a workspace's `updated` event changes only its name, branch or tags;
   - (f) an answer drops every one of two or more confirmed ids;
   - (g) the target is a sandbox.
5. **The repo's test rules.**
   - Tests use injected dependencies and an injected clock. There is no `mock.module` of a
     module other files import, and no real waiting.
   - The hook that wires the tracker to the query and the event bus stays a thin wrapper.
     Its logic lives in pure, tested units.
6. **Existing behaviour is unchanged.**
   - The current `paneLifecycleRows.test.ts`, `browserRuntimeRegistry.test.ts` and
     `useHostWorkspaces.utils.test.ts` cases pass unmodified.
   - The sidebar delete path and `useGlobalBrowserLifecycle` are not edited.
7. **Fork CI is green** on a throwaway `ci/` branch with the fix: "Desktop test suite",
   "Lint" and "Desktop typecheck" (see Verify).
8. **Manual check, done by Patrick or the controller after the fix is in a fork build.**
   - **Steps.** Create a throwaway workspace in project anti-tangent-mcp, run
     `superset browser open` on any URL, then `superset ws delete --local <id>`.
   - **Expected.** `main.log` logs `[web-contents] destroyed` for that pane within 10 s,
     and `superset browser list --workspace <id>` returns `[]`.

## Non-goals

- Pausing or freezing hidden browser panes. It was investigated: see Follow-ups. Patrick
  dropped it on 2026-12-17.
- The review console's leaking `poll()`. It lives in the claude-sandbox repo and is being
  fixed on its own branch: see Follow-ups.
- Cloud workspace delete or archive: see the Cause section and Follow-ups.
- A `superset browser open` into a workspace after it was removed. Removal is
  edge-triggered, so such a pane lives on. Its layout write lands in a row nothing shows.
- A workspace deleted while the app was closed, whose route mounts from a snapshot before
  the first live answer.
- An older remote host that ignores `includeUserArchived`. There, user-archived rows drop
  out of the answer and read as removed. That also releases terminal runtimes, which are
  renderer-only, and destroys browser runtimes, as an archive does.
- Removing or emptying stale `workspaceLocalState` rows of deleted workspaces.
- Changing the hidden-pane pool's budget, its metric, or eviction.
- Main-side reaping by workspace id, and any new host-service → main signal.
- The create-rollback `workspaceLocalState.delete` calls that skip cleanup
  (`useWorkspaceCreates.ts:269`, `useCreateCloudWorkspace.ts:88`).
- Orphans already alive in a running app. They go away on restart, or with
  `superset panes close`.
- Any fork-only instrumentation (resource journal, `[web-contents]` log lines).

## Files

All under `apps/desktop/src/renderer/`. The implementer may choose different names for new
files; the structure follows the repo's one-folder-per-unit rule.

- **`hooks/host-workspaces/useHostWorkspaces/`**:
  - `useHostWorkspaces.ts`: in `useHostWorkspacesSource`, feed the tracker from the
    `queryFn` answer and the `workspace:changed` listener, and add a removal subscription to
    `UseHostWorkspacesResult`;
  - `useHostWorkspaces.utils.ts` and its test, or a new `utils/workspaceRemovalTracker/`
    folder: the pure tracker, per query key, with an injected clock.
- **`routes/_authenticated/providers/HostWorkspacesProvider/HostWorkspacesProvider.tsx`**:
  pass the subscription through.
- **`routes/_authenticated/_dashboard/workspace/$workspaceId/hooks/usePaneRegistry/components/BrowserPane/`**:
  `browserRuntimeRegistry.ts` and `browserRuntimeRegistry.test.ts`. Add destroy, or list,
  by `workspaceId`.
- **A new cleanup component with a hook and a pure cleanup function, with tests**, for
  example `routes/_authenticated/components/WorkspaceRemovalCleanup/`. The cleanup function
  takes the removed ids, the browser registry, the terminal release function and a row
  getter, after the injection precedent at `sidebarMutations.ts:58`.
- **`routes/_authenticated/layout.tsx`**: mount the cleanup inside `HostWorkspacesProvider`.
  `GlobalBrowserLifecycle` sits outside it (`:274` vs `:281`).
- **`routes/_authenticated/hooks/useDashboardSidebarState/useDashboardSidebarState.ts`**:
  touch it only to move the terminal-id extraction of `cleanupWorkspacePaneRuntimes` into a
  shared util under `routes/_authenticated/components/utils/`, if the cleanup reuses it.

No change in `packages/host-service`, `apps/desktop/src/main`, `packages/cli` or the
database.

## Verify

The sandbox runs no bun, installs or builds. Tests, lint and typecheck run in fork CI on
`patiently/superset`, from a throwaway branch that adds the fork CI workflow. That workflow
never goes on the fix branch.

```bash
cd /home/pgilmore/Development/YC/superset-worktrees/superset/bugfix/browser-pane-orphan-on-workspace-delete
ci_run() {  # $1 = commit to test, $2 = ci branch name
  git switch -c "$2" "$1"
  mkdir -p .github/workflows
  cp /home/pgilmore/SandboxShare/superset-evidence/fork-ci-tests.yml .github/workflows/fork-ci-tests.yml
  git add .github/workflows/fork-ci-tests.yml
  git -c user.email=p@patiently.io -c user.name="Patrick Gilmore" commit -m "ci: fork test run"
  git push -u origin HEAD
  sleep 20
  run=$(gh run list -R patiently/superset -b "$2" -L 1 --json databaseId -q '.[0].databaseId')
  gh run watch -R patiently/superset "$run" --exit-status; rc=$?
  gh run view -R patiently/superset "$run" --log-failed | tail -100
  git switch bugfix/browser-pane-orphan-on-workspace-delete
  return $rc
}
ci_run <red-commit-sha> ci/browser-pane-orphan-red    # must FAIL in "Desktop test suite" on the new assertions
ci_run HEAD             ci/browser-pane-orphan-green  # must PASS: Desktop test suite, Lint, Desktop typecheck
```

The manual check (criterion 8) is in the criterion itself. It needs a fork build with the fix,
and the resource journal from 2.0.19-fswatch.3 or later.

## Follow-ups (not this spec)

1. **claude-sandbox review console** (separate PR in claude-sandbox; in progress on 2026-12-17
   in workspace "review console poll leak", branch `bugfix/review-console-poll-leak`, run by a
   claude-alt agent):
   - read or cancel the `/state` and `/comments` response body on every path in `poll()` and
     `pollComments()`;
   - stop the interval once `/state` answers 404, after `roundClosed()` or when no round
     exists.

   Without this, even a console in a workspace that still exists leaks 2 MB a minute while
   hidden, or 2 MB every 2 s while shown or held by an agent.
2. **Pause hidden browser panes: dropped** by Patrick on 2026-12-17, as not worth the risk. The
   findings are kept for the record:
   - hidden panes already get `setVisible(false)` and throttled timers, and they keep
     running JS at a throttled rate plus network;
   - the only full pause in Electron 44 is CDP `Page.setWebLifecycleState({state:"frozen"})`;
   - it needs `webContents.debugger`, which `attachCdp` already uses for agents
     (`browser-manager.ts:595+`);
   - it drops websockets and can break in-flight sign-ins;
   - agent-held panes (`agentWakes`) and audible panes (`isCurrentlyAudible`,
     `audio-state-changed`) must be excluded;
   - the decision point is `applyThrottling` and placement changes in main, and
     `browser-manager.test.ts` already fakes `webContents`.
3. **The owner-row guard and create rollbacks.** Run `cleanupWorkspacePaneRuntimes` before the
   two create-rollback `workspaceLocalState.delete` calls.
4. **Cloud workspaces.** Destroy browser runtimes when a cloud workspace is deleted or
   archived. The signal is the cloud list from `useCloudWorkspaces`, with the same rules for
   answered lists and org switch, guarding `dropCloudQueries` (`CollectionsProvider.tsx:194-199`).
5. **Late opens.** Refuse `browser open` into a workspace the host no longer lists, or
   destroy what it creates (`useBrowserOpenRequests.ts:32-55`).
6. **An absolute per-pane shared-memory alarm.** A log line or Sentry event when one renderer
   holds more than N MB of `/dev/shm`, using the journal's `shmMb`.

## Decisions (Patrick, 2026-12-17)

1. **User-archived workspaces: destroy their browser runtimes on archive.** This is now in
   scope: see the Goal, the Removal rule, and criteria 3(c) and 3(d). Terminal runtimes are
   kept on archive.
2. **The spec commit stays on this branch during the anti-tangent cycle,** so the implementer
   and `/review-now` can read it. It is dropped from the branch just before the upstream PR
   opens, because upstream `AGENTS.md` keeps specs out of the public repo. Until then the
   daily fork build carries the doc.
3. **The mounted-pane revive risk is accepted.** A blank pane until remount, after a revive
   that comes more than 5 s after its tombstone.
4. **Pausing hidden panes is dropped.** Follow-up 2 keeps the findings for the record.

## Review log

Both reviewers got this spec and the list of code paths, not the investigation's conclusions.
Both read the code read-only.

**Round 1 — Fable 5.2 (subagent): APPROVE WITH CHANGES. Gemini 4 Neon (gemini CLI,
`-m gemini-4-neon --approval-mode plan`): REJECT.** Findings, and what changed:

| # | Finding | Who | Outcome |
|---|---|---|---|
| 1 | Diffing cached query data treats an optimistic `upsertWorkspace` row, overwritten by a refetch, as removed; `removeWorkspace` would trigger cleanup | both (Gemini: blocker) | **Addressed.** Removal rule: only `queryFn` answers and host events confirm or remove; cache writes never count. Criteria 4(b), 4(c). |
| 2 | Cloud delete is claimed covered, but sandboxes are targets only while open, skip the event bus, and cloud delete is an archive on another list | both (Gemini: blocker) | **Addressed.** Cause corrected, sandbox targets excluded (4(g)), cloud moved to Non-goals and Follow-up 4. |
| 3 | Criterion 1 can only fail on missing symbols; hook tests would need `mock.module` | both (Gemini: blocker) | **Addressed.** The red commit carries no-op stubs so the failure is the assertion. Pure tracker and cleanup units with injected registry, release, row getter and clock; the hook stays a thin wrapper (criterion 5). Verify runs red and green. |
| 4 | A tombstone broadcasts `deleted` before the destroy, and a failed destroy revives it with `created`. Destroying at once kills panes of a workspace that survives | both | **Addressed in part.** 5 s grace window cancelled by `created`/`updated` (criterion 3(a)). A revive after the window, with the route open, leaves a blank pane until it remounts: recorded as an accepted risk. |
| 5 | A `deleted` event before the first answer is dropped (`rows` undefined) | Gemini | **Addressed.** Events remove an id even when it was never confirmed and the query has no data (criterion 3(b)). |
| 6 | `useHostWorkspacesSource` runs twice (provider and `useAccessibleWorkspaces`); merged output, snapshots and archived key must not be diffed | both | **Addressed.** One detector feeding subscribers, keyed by the `list` query key, never merged output, snapshots or the archived key. Files lists `HostWorkspacesProvider.tsx`. |
| 7 | A late `browser open` after removal recreates an orphan | Fable | **Non-goal**, Follow-up 5. The fix is edge-triggered. |
| 8 | A workspace deleted while the app was closed and mounted from a snapshot | both | **Non-goal.** After a restart no runtime exists until its route mounts. |
| 9 | A different host-service instance answering under the same key reads as mass removal | Fable | **Addressed.** Answer-based removal is ignored when an answer drops every one of two or more confirmed ids (criterion 4(f)). |
| 10 | Terminal release reads the current organization's row only | both | **Addressed.** Stated in the rule. The host already killed the PTYs, so only renderer memory remains. |
| 11 | An older remote host ignoring `includeUserArchived` makes user-archived rows read as removed | Fable | **Non-goal, accepted.** Only browser runtimes are destroyed, and they reload. |
| 12 | Wrong order (PTY kill before broadcast) and citations: project deletion, archived cleanup, restore, review-console 404, template lines, listener lines, `useHostWorkspacesSource` name, main also reaps on window navigation | both | **Fixed.** `layout.tsx:274/281` was rechecked and is correct; Fable's `273/280` is off by one. |
| 13 | The core cause (row persists, `paneLifecycleRows.ts:83`, only `useHostWorkspaces` hears the event), user archive sends `updated`, move-to-computer gives a new id, double cleanup is safe | Fable | Confirmed; no change. |

No finding was rebutted outright. The one judgement call is finding 4: a full fix for a revive
after the grace window would need the mounted `BrowserPane` to re-create its runtime, and that
change is larger than this bug.
