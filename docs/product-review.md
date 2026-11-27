# Product review: what a designer needs from Monstruito

A product designer who uses Orca every day answered ten product questions. This review checks each answer against Monstruito 0.6.0 (the code in `src/` and the panel as Orca draws it).

<p align="center">
  <img src="assets/panel-last-run.png" width="360" alt="The Monstruito panel after a run: profile, Run now, commits not applied, and the last run per project">
</p>

## The verdict

Monstruito covers the **mechanical start**: it opens the agents, pulls the repos and reports what happened. It does not cover what matters most to this user: **Claude leaves each project ready to continue working.** It also has no close routine.

Against the brief this user sends Claude by hand today, Monstruito does about 40%.

## The user

| Question | Answer |
|---|---|
| Who uses it? | A product designer, on their own projects. |
| When? | First thing in the morning, and last thing after the work day. |
| How do they start it? | By hand, every time. It is a start and close tool, not an automatic one. |
| What do they do today? | They open a Claude chat and type a brief (below). |
| What does "done" look like? | Their terminals are ready to work. |
| Can they work while it runs? | No. They wait until it is ready. |
| What must it never do? | Delete things, push, or anything similar without asking. |
| When do failures surface? | At the end. If Claude can fix a failure, Claude fixes it. |
| How much setup? | As little as possible. Claude chooses the commands, because a designer does not know them. |
| Must-have steps | Everything in the brief below. Being ready to continue is the most important one. |

### The brief they type today

> - open a claude terminal for project A, project B, project C and project C dev
> - the project C dev one leave it on develop, this will be mostly read only
> - the others, what you'll do is update from the repos, update all dependencies, update all the plugins, do necessary clean up
> - if you have to restart a terminal, do it yourself
> - leave each project ready for me to pick up the next item

For a designer, "dependencies" also means design systems, fonts and other libraries. They want a summary of what changed when something updated.

## Coverage

| Need | Status | How Monstruito 0.6.0 behaves |
|---|---|---|
| Open a Claude terminal per project | ✅ Covered | A profile holds the projects. **Run now** opens the agents. |
| Keep one project read-only | 🟡 Partly | The project's gear sets git to "Don't touch git" or "Fetch only". It never switches branches. |
| Update from the repos | ✅ Covered | Fetch and fast-forward. Rebase is off by default. |
| Update all dependencies | 🟡 Partly | It installs when a pull changes a lockfile, or when dependencies are missing. It never upgrades versions. |
| Update all the plugins | ❌ Missing | Nothing updates Orca or Claude plugins. |
| Necessary cleanup | ❌ Missing | Only `git fetch --prune`, and it is off by default. |
| Restart a terminal when needed | 🟡 Partly | It restarts only command tabs it opened. An open Claude session stays as it is ("Claude already open"). |
| Summary of what updated | 🟡 Partly | "Summarize the new commits" covers commits. Dependency upgrades are not summarized. |
| Wait until ready | ✅ Mostly | Agents open after git and dependencies. A notification marks the end. |
| Never delete or push | ✅ Covered | The code has no push, reset, clean or stash. A rebase conflict aborts the rebase. |
| Failures at the end | ✅ Covered | The end notification and the panel's last run list them. |
| Claude fixes failures | ❌ Missing | Monstruito only reports them. |
| Claude chooses the commands | ❌ Missing | Suggestions come from fixed rules over project files. The user still picks them. |
| Ready to pick up the next item | ❌ Missing | It resumes the last session or sends a fixed prompt. Nothing finds the next item. |
| Close routine | ❌ Missing | **Close tabs** closes Monstruito's command tabs. Nothing checks uncommitted or unpushed work, or saves where the user stopped. |

## Proposal

The gap is not one more toggle. Today the user writes a brief for Claude. Monstruito runs a fixed routine instead. The proposal keeps the routine for what it does reliably and gives Claude the rest.

### 1. Start: routine, then a brief for Claude

1. Monstruito runs the mechanical steps it already does: git, dependency installs, setup commands.
2. Monstruito sends each project's Claude one built-in brief:
   - Upgrade dependencies, including design systems and fonts, and summarize what changed.
   - Update plugins.
   - Clean up.
   - Fix what failed in step 1.
   - Read where the user stopped, and state the next item.
3. The user sees one summary at the end: what updated, what Claude fixed, what is left, and the next item per project.

### 2. Close: a new routine

1. Each project's Claude writes a short note: where the user stopped and what comes next.
2. Monstruito reports uncommitted and unpushed work per project. It never pushes.
3. Monstruito closes the agents and the command tabs.

The next start reads that note. The close and the start make one loop.

### 3. Defaults for a manual user

- Turn "Run when Orca opens" off by default, or ask on first use. This user starts it by hand.
- Claude proposes the project's commands on first run. The user approves them. Today's rule-based suggestions remain as a fallback.

## Open decision

**Where does "the next item" come from?** The options are the close note, the Requests list, Claude's last session, or open PRs and branches. Recommendation: the close note first, the Requests list as a fallback.

## Small bugs found during the review

- The panel mixes languages. Orca's `RelativeTime` follows Orca's locale, so a Spanish Orca shows "Checked hace 5 min" in the English panel. The panel must word the sentence around the time so it reads well in any locale.
- The `conEjecucion` scenario in `src/panel.check.ts` uses `finishedAt: 2`, so the panel shows "20.784 d" (about 57 years). The scenario needs a recent timestamp, like `Date.now() - 2 * 60 * 60 * 1000`.
