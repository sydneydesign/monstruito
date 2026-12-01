<p align="center">
  <img src="assets/logo.png" width="180" alt="Monstruito, a black cat looking up">
</p>

<h1 align="center">Monstruito</h1>

An [Orca](https://github.com/stablyai/orca) plugin that starts and ends your day in the projects you choose.

**Start my day** does this in each project:

1. **Git:** pulls the current branch. If the branch has diverged, it rebases. On a conflict, it aborts the rebase and leaves the branch as it was.
2. **Dependencies:** installs them when a lockfile changed or when they are missing.
3. **Review:** shows each project's brief in its card. You read it, change it if you want, and press **Send to Claude** or **Send all**.
4. **Claude:** opens Claude in a visible tab with that brief. The brief tells Claude to upgrade dependencies and plugins, clean up, fix what failed, and find the next item.

**End my day** shows the uncommitted and unpushed work in each project. Then it closes each Claude that is not working.

Monstruito writes nothing into your projects. The brief goes in the command that opens Claude, and each card in the panel shows that exact text.

## Install

```sh
orca plugin install SergioHyliacom/monstruito
```

Orca asks you to approve the plugin's permissions. The command prints the exact command to approve them. Then the **Monstruito** panel shows up in the sidebar (cat icon).

Requires Orca 1.4.274 or later.

## Usage

In the **Monstruito** panel:

- **Choose projects:** tick the projects you work on. **Select all N** ticks a whole folder. **Done** goes back to the cards.
- **Start my day** and **End my day:** see above. **Stop** stops what is running. Finished steps stay done. Steps that have not started do not start.
- **A project's card:** shows its status (*Review the brief*, *Claude is getting it ready*, *Ready*, *Needs you*, *Day ended*) and each step. Before Start my day, **What Claude will get** shows the brief. After git, the brief is in an editable box until you send it. After that, **What Claude got** shows the exact text sent.
- **Read-only:** a switch on each card. A read-only project gets its branch pulled and Claude opened, with no brief and no installs. It needs no review.
- **Settings** (gear): **Start my day when Orca opens**, and **Extra instructions for every brief**.

A project is *Ready* when Claude goes back to waiting after it worked on the brief. Claude reports what it did in its own tab. The status bar shows how many projects are ready. You get one notification when all of them are ready, or after 90 minutes.

## The brief

The brief tells Claude to:

1. Upgrade the dependencies within their declared ranges, design systems, fonts and UI libraries included. Then run the project's checks and roll back any upgrade that breaks something.
2. Update the plugins the project uses.
3. Clean up only what tools regenerate, such as caches and build output.
4. Fix what failed in the routine.
5. Find the next item: from the open requests of the [Requests](https://github.com/sydneydesign/requests) plugin for that project, or from branches, TODOs and recent commits.

The brief tells Claude never to delete your files, commit, push, reset or stash without asking. It also tells Claude not to write reports or notes to files. If Claude is already open and idle, the brief goes to it. If Claude is working, Monstruito leaves it alone.

## What it never does

- It never commits or pushes. The brief tells Claude to ask before it commits, pushes, deletes, resets or stashes.
- It never merges. Git only fast-forwards, or rebases a diverged branch and aborts on a conflict.
- It never asks for credentials. If git needs them, the fetch fails and the card says so.
- It never opens a second Claude in a project that already has one open.
- It does not repeat Start my day if the plugin restarts while Orca is open.

## How it works

Orca starts the plugin's worker when Orca opens, because the manifest declares a status bar item. Claude opens through Orca's CLI (`orca terminal create`). The plugin API opens agents without a visible tab, and it can only type into the workspace on screen.

| File | What it does |
| --- | --- |
| `orca-plugin.json` | Manifest: panel, commands, status bar, events, settings and permissions |
| `src/worker.ts` | Start and end of the day, progress and Stop, ready detection, status bar and panel requests |
| `src/run.ts` | Start my day: git, dependencies and Claude, project by project |
| `src/brief.ts` | The brief, as one line that is safe in any shell |
| `src/cli.ts` | Orca's CLI: open, type into and close Claude tabs |
| `src/git.ts` | Fetch, fast-forward or rebase, and unsaved and unpushed work |
| `src/deps.ts` | What to install, and running it |
| `src/requests.ts` | The open requests of each project, read from the Requests plugin |
| `src/describe.ts` | The texts of the panel, the status bar and the notifications |
| `src/tree.ts` | The project picker's folder tree |
| `src/panel.tsx` | The panel |
| `src/protocol.ts` | The contract between panel and worker |

| Permission | What for |
| --- | --- |
| `workspace:read` | See your projects and workspaces |
| `agent:read` | See whether Claude is open, working or waiting |
| `notifications:show` | The notification when every project is ready |
| `storage:own` and `settings:own` | Save the selection, the read-only projects, the last run and the settings |

The worker runs as a Node process under your user (`trusted-worker`), so it can run `git`, the installs and Orca's CLI.

## Development

```sh
orca plugin validate .     # checks the manifest, without running code
orca plugin test .         # tests in src/*.test.ts(x) with orca/testing
orca plugin check .        # renders the panel in each scenario of src/panel.check.ts
```

## Credits

- The panel icon is the cat from [Lucide](https://lucide.dev), under the ISC license (© Lucide Icons and Contributors).
