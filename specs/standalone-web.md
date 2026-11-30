---
repo: avoozl
category: Planning
---

# A standalone web view

## Requirements

### Introduction

A person with an agent CLI and no Kiro Crew uses the Avoozl page in a
browser on the same machine, served on `127.0.0.1` behind a one-time owner
link. The page is the same React views built with Kiro Crew's parts at a pin
(SW12), under a thin Avoozl header in place of Kiro Crew's sidebar, top bar,
chat and toasts. It adds no operation for agents. A machine may run both
pages on one workspace database. There is one owner and no remote access:
no tunnel, relay, share link, reverse proxy support or TLS.

#### Requirement SW1: One host seam, with Kiro Crew's own parts

1. The standalone build SHALL alias `@kirocrew/app-sdk` and
   `@kirocrew/app-sdk/ui` to Kiro Crew's source at the pin, unmodified.
   Avoozl SHALL write no component, hook or style rule in place of theirs.
2. No view file SHALL change, import a Kiro Crew file by path, or test which
   host it runs in; only `host.ts`, the build config and the entry MAY know.
3. Avoozl SHALL write only the host shim. The entry SHALL mount the page in
   Kiro Crew's `AppApiProvider` with the app's name and version, the allowed
   API paths from `app.json`, a navigate function and a notify function.
4. The entry SHALL add the CSRF header (SW4.6) to requests for the server
   origin, `http://127.0.0.1:<port>`, and change nothing else, so a non-2xx
   reply reaches a view as in Kiro Crew.
5. Navigate SHALL move between paths under `/apps/avoozl` with the History
   API, open the Start a session dialog (SW7) for a path under `/chat`, and
   otherwise do nothing and log one line.
6. The notify function SHALL show the notice in the standalone header.
7. A build test SHALL fail when a file under
   `hosts/kirocrew/ui/src/standalone/` exports a name either SDK module
   exports, and a source test SHALL fail when a view imports a Kiro Crew
   file by path.

#### Requirement SW2: A second bundle

1. `npm run build` SHALL also build `hosts/kirocrew/ui/dist/standalone/`:
   one `index.html`, its script, one stylesheet and its fonts, with React,
   the `lucide-react` icons the page uses and the Kiro Crew modules it
   reaches bundled in. React SHALL be one copy, at the version the pin's
   lockfile resolves.
2. The Kiro Crew bundle (`dist/index.mjs`) SHALL keep its externals and hold
   none of the standalone entry's code. A build test SHALL require its
   import specifiers to equal a recorded fixture.
3. The standalone stylesheet SHALL be built from Kiro Crew's stylesheet
   source at the pin, scanning the Avoozl page's sources too, with no rule
   of Avoozl's own. `hosts/kirocrew/ui/test/host-classes.test.ts` SHALL run
   against it on every test run, with no skip, and fail on a missing class.
4. The standalone files SHALL hold no absolute machine path, user name or
   host name. A build test SHALL scan them for the build machine's home
   folder and the worktree path.
5. The script SHALL load as same-origin files with no inline script. Each
   `<style>` element the page renders SHALL be one SW4.8 allows by hash.
6. The script SHALL hold only the Kiro Crew modules the page needs, not the
   dashboard, left out by build configuration alone (SW12.3). The build
   SHALL fail past a size budget written in the build config.

#### Requirement SW3: The page's server on loopback only

1. The server (`src/app/serve/serve-main.ts`) SHALL listen on `127.0.0.1`
   only, with no host or bind option and no environment variable for one.
2. With no `serve.port`, or 0, it SHALL take a random free port; with N
   (1024 to 65535) it SHALL take N or exit with "port N is in use".
3. It SHALL serve the files at `/apps/avoozl` and below, redirect `/` there,
   and answer `POST /apps/avoozl/api/command` with the app backend's
   dispatch for an `owner-session` (SW5); any other path SHALL get 404.
4. Static files SHALL come from a fixed list of built files, by name. No
   request path SHALL be joined to a folder.
5. On start it SHALL print its origin and write origin, port and pid to
   `serve.json` in the machine state folder, mode `0600`, with no link or
   token in that file or any log.
6. A test on Linux, macOS and Windows SHALL check the listening address is
   `127.0.0.1` and no other.
7. `avoozl link` SHALL be refused in a `process` child (`AVOOZL_CHILD=1`).

#### Requirement SW4: The owner signs in with a one-time link

1. An owner link (`/login?token=...`) SHALL carry 32 bytes from the
   operating system's secure random source, base64url encoded, work once,
   and expire after 10 minutes. The server SHALL keep only its SHA-256 hash
   and compare hashes in constant time.
2. `avoozl link` SHALL make a new owner link for the running server and
   print it to its own terminal.
3. `GET /login` with a valid, unused, unexpired token SHALL mark it used,
   start a browser session, set the session cookie and redirect 303 to
   `/apps/avoozl`. Any other token SHALL get 403 with one fixed message and
   no cookie, never saying why.
4. The session cookie SHALL be `HttpOnly`, `SameSite=Strict`, `Path=/`, with
   no `Domain` and the port in its name. Its value SHALL be 32 random bytes,
   kept only as a hash. A session SHALL end after 12 idle hours, 7 days
   after it began, and when the server stops.
5. Every request but `/login` SHALL need a live session cookie, else 401: a
   page that says to run `avoozl link`, or JSON for the API.
6. Every `POST` SHALL also need `X-Avoozl-CSRF` equal to the session's CSRF
   token: 32 random bytes made with the session, sent only in the HTML of a
   page request that carried the cookie, never as a cookie.
7. The server SHALL refuse with 403, before any other work: a `Host` other
   than `127.0.0.1:<port>` or `localhost:<port>`; a `POST` whose `Origin` is
   missing or not the server origin (`localhost:<port>` counts); a `POST`
   whose `Sec-Fetch-Site`, when present, is not `same-origin`; a `POST`
   whose `Content-Type` is not `application/json`; any `OPTIONS` request.
8. The server SHALL send no `Access-Control-Allow-*` header. Every response
   SHALL carry `Content-Security-Policy: default-src 'none';
   script-src 'self'; style-src 'self' <hashes>; img-src 'self' data:; font-src
   'self'; connect-src 'self'; base-uri 'none'; form-action 'self';
   frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`,
   `Referrer-Policy: no-referrer` and, for API and login replies,
   `Cache-Control: no-store`. `<hashes>` is one `'sha256-...'` per style
   text the build lists (SW2.5); `'unsafe-inline'` SHALL NOT appear.
9. `POST /logout` with a valid CSRF header SHALL end the session and clear
   the cookie.
10. No token, cookie value or CSRF token SHALL appear in a log, an error,
    `serve.json`, the workspace database, or any GitHub write.
11. A body over the app backend's limit SHALL get 413, as it does there.

#### Requirement SW5: The local owner is the owner

1. A request with a valid session and CSRF token SHALL run as
   `{ kind: "owner-session", ownerId: "local" }` through the app backend's
   `principalAllows` and dispatch function. A test SHALL run one write and
   one observe operation through each server and require equal results.
2. An operation the app backend does not offer SHALL get its same 403.
4. The server SHALL offer no `app-token` or `agent-tool` principal and
   accept no bearer token or other credential header; the CLI takes no
   `--url`. A test SHALL send each app backend principal header, a bearer
   header and a made-up credential header, with no cookie, and require 401.
5. The process sandbox SHALL keep the machine state folder, with
   `serve.json` and the link records, outside every `process` child's read
   and write roots, checked by a sandbox test.

#### Requirement SW6: Kiro Crew's themes

1. Colors, type, spacing and every CSS variable SHALL come from Kiro Crew's
   stylesheet at the pin. Avoozl SHALL define no theme variable or font.
2. The entry SHALL set `data-theme` (palette and mode) and `data-mode` on
   `<html>` as Kiro Crew does, with its default palette, following
   `prefers-color-scheme`. A header control MAY set light, dark or system
   and other palettes, kept in local storage.
3. A test SHALL fail when the built stylesheet lacks, for the default
   palette in either mode, a `var(--...)` used under `hosts/kirocrew/ui/src`.
4. The server SHALL serve the stylesheet's fonts from the bundle, and the
   page SHALL request no other font.

#### Requirement SW7: Open chat becomes a process session

1. `useChatLauncher().openChat({ message, agent, autoSend })` SHALL open a
   Start a session dialog with the message editable, its role, and the
   role's harness from Settings › Models. Start SHALL run the person-only
   `session.open`: a `process` session in the workspace root with the
   message as its brief, then its process view.
2. Such a session SHALL be read-only unless its role is a write role. Its
   role SHALL default to `assist`, read-only, prompt `prompts/assist.md`.
3. `openChat({ slotKey })` SHALL show a `process` session's process view,
   and otherwise say "This is a Kiro Crew chat; open it in Kiro Crew".
4. The process view SHALL show status, log tail, cost when known, Send
   message and the copyable attach command.
5. With no approved harness definition, the dialog SHALL say so, link to
   Settings › Models, offer Copy message, and start nothing.
6. `autoSend: true` SHALL NOT start a session without a click.

#### Requirement SW8: Needs you in the browser (optional)

1. Notices SHALL be off by default, turned on in Settings › Notifications;
   only a click SHALL ask the browser for permission.
2. When on, the page SHALL show one notice per new Needs you item in
   `conflicts.view`, title only and no path, once per browser, opening the
   item on a click.
3. The page SHALL read Needs you no more often than the Kiro Crew page,
   only while open, with no server push, service worker or background sync.
4. With permission denied, the setting SHALL say so and the page SHALL work.

#### Requirement SW9: Each tick keeps the page up

1. Unless the machine configuration sets `serve.enabled: false`, each tick
   SHALL start the server detached when it is not running, restart it after
   it exits, stop it when the setting is `false` or the port changed, and
   record its pid, start time and port (machine-server MS3.4). No machine
   file or `serve` block gets the page; a file that does not parse or a bad
   `serve` value starts none. `.avoozl.json` SHALL refuse the keys.
2. The server SHALL print no link; the owner runs `avoozl link`.
3. `avoozl status` SHALL show whether the page is on and running, its
   origin, and `avoozl link`. A server that cannot start, such as on a taken
   port, SHALL record why in `serve.json` and exit; status and **Settings ›
   Workspaces › Browser page** SHALL show why, and the tick SHALL go on and
   retry. In Kiro Crew that box SHALL show the origin and `avoozl link` from
   the `observe` operation `page.status`, which has no MCP route.
4. The tick process SHALL listen on no socket.

#### Requirement SW10: Say what needs Kiro Crew

1. The standalone page SHALL show each of these as unavailable with "Needs
   Kiro Crew", never as an error: the Kiro Crew chat harness in Settings ›
   Models, opening a Kiro Crew chat, Kiro Crew's model list, Reveal in the
   file manager, and Stop all agents for Kiro Crew chats.
2. The Kiro Crew readers (`notifier`, `slotReader`, `rowReader`,
   `sessionStopper`) SHALL be absent in the standalone server, and every
   operation that uses one SHALL return "Needs Kiro Crew", not throw. A test
   SHALL run each with the readers absent.
3. `workspaces.list` SHALL report the host as `standalone` or `kirocrew`,
   and the page SHALL read SW10.1's states from it, not from the build.
4. A `kirocrew` role on a machine with no Kiro Crew SHALL wait with one
   Needs you item, never falling back to another executor by itself.

#### Requirement SW12: Kiro Crew's parts as a pinned, unmodified dependency

1. One file SHALL name the pin: release tag, commit, and a digest of the
   source tree the build uses. No Kiro Crew source file SHALL be committed.
2. The build SHALL fetch that source from Kiro Crew's public repository to
   a cache outside git, or MAY read a folder a machine names, and check the
   digest before reading a file. Without the source the standalone build
   SHALL fail saying so, and the Kiro Crew bundle SHALL still build.
3. The build SHALL NOT edit a fetched file. What the page does not need
   SHALL be left out by an alias or an empty module, each listed in one
   place with the reason.
4. A contract test SHALL list every Kiro Crew path and export the build
   depends on, and fail naming the missing one.
5. A test SHALL check that the packages Kiro Crew's parts import are at the
   versions the pin's lockfile resolves.
6. The standalone bundle, and every package that ships it, SHALL carry Kiro
   Crew's `LICENSE` and `NOTICE`, the bundled third-party notices and the
   font licenses, listed in `THIRD_PARTY_NOTICES.md`;
   `scripts/check/release-scan.ts` SHALL fail when one is missing.
7. Moving the pin SHALL be one change, the pin file and package versions,
   passing the contract, class and variable tests, with SW12.10's shots.
8. The pin SHALL be no older than `minKiroCrewVersion` in
   `hosts/kirocrew/app.json`. `docs/workspaces.md` SHALL name both, and say
   the pages match when the installed Kiro Crew is the pinned release.
9. The class check SHALL also run against the stylesheet built from the
   pin's source with only Kiro Crew's sources scanned, as inside Kiro Crew,
   and fail on a page class it lacks, naming the files that use it.
   [ui-components](ui-components.md) (UC4) runs it in CI.
10. Each pin move SHALL give the owner, before it lands, screenshots of the
    standalone page beside a running Kiro Crew at the new pin, for Home,
    Specs, a task drawer and Settings › Models, at 390 and 1280 px, light
    and dark, never committed.

## Design

### D1. Shape

The page is built twice: against the host SDK as externals for Kiro Crew,
and with Kiro Crew's parts, React and the icons bundled for the page server
(`src/app/serve/serve-server.ts`). Both servers hand each request to one
dispatch (D4).

### D2. The host shim

The shim is `hosts/kirocrew/ui/src/standalone/`: `main.tsx`, `host.ts` and
`app.css`. The provider brings its own query client and identity context;
Kiro Crew's i18n starts once, as in its Storybook. Its client calls `fetch`
with a relative path and has no base address or fetch setting, so the entry
wraps `fetch`, reading the token from `<meta name="avoozl-csrf">`.
`shareReads` wraps the client as in Kiro Crew. The chat launcher sets a
launch record and navigates to `/chat...`, which the shim reads (D7). The
page server answers the Kiro Crew routes the page calls (models, reveal,
chat slots, usage turns) empty or with "Needs Kiro Crew".

### D3. The second bundle

`vite build --mode standalone` (`hosts/kirocrew/ui/vite.config.ts`, run by
`scripts/bundle/build-standalone.ts`) aliases the two SDK specifiers, and
Kiro Crew's own `@/` alias, into the fetched source. Kiro Crew's SDK entry
re-exports its chat panel, which reaches the whole dashboard, so the config
answers those re-exports with an empty module, takes UI parts from their
defining files, and loads English only. The budget grows only in a change
that says why. `app.css` imports Kiro Crew's stylesheet entry and adds one
scan folder, so Kiro Crew's Tailwind generates every page class. The SW2.2
fixture is `hosts/kirocrew/ui/test/bundle-imports.json`.

### D4. One dispatch

`dispatchCommand({ claim, request, context })` in
`src/app/api/command-dispatch.ts` checks method and path, parses JSON, runs
`principalAllows` and the input shape check, then `Operations`. `context`
holds the registry and the optional Kiro Crew readers. Database writes from
both servers go through the store's locking and `expectedRevision`.

### D5. Sign-in and request checks

`src/app/serve/serve-auth.ts` owns every check, in this order:

```text
Host ok? --no--> 403
OPTIONS? --yes-> 403
/login?  --yes-> token check -ok-> new session, Set-Cookie, 303 /apps/avoozl
   |                          +bad-> 403 "This link is not valid. Run avoozl link."
cookie -> live session? --no--> 401
POST?    --yes-> Origin, Sec-Fetch-Site, Content-Type, X-Avoozl-CSRF --bad-> 403
dispatch (D4) or static file (fixed list)
```

Link hashes and times go in a `serve_links` table in `serve.sqlite` in the
machine state folder (folder `0700`, file `0600`). The server reads it at
`/login`, so `avoozl link` needs no channel to the server, and deletes used
and expired rows on each login. Sessions live in memory only, which keeps
cookie hashes off disk and makes stopping the server a full sign-out.

Browsers scope cookies by host, not port (RFC 6265 §8.5), so another server
on `127.0.0.1` gets the cookie but cannot read the page's CSRF token. A
cross-site page cannot send JSON or `X-Avoozl-CSRF` without a preflight,
which gets 403. The `Host` check stops DNS rebinding. React sets `style`
through the DOM, which `style-src 'self'` allows; a view that builds a
`<style>` text at run time fails the build. The server logs method, path
without query, status and time.

### D6. Themes

`applyTheme` in `host.ts` sets the theme. The header, drawn with Kiro Crew's
parts, holds the Avoozl name, the workspace picker, Sign out, the notice
area and the theme switch; the page's tabs are its navigation.

### D7. Open chat on the standalone page

`roleFor` in `src/app/sessions/session-open.ts` strips the `avoozl-` prefix
from a Kiro Crew agent name such as `avoozl-reviewer` and falls back to
`assist`. The `assist` prompt says to answer and propose, never to edit or
save.

### D8. The tick keeps the page up

`serve.*` is validated in `src/app/settings/serve-config.ts`. The tick's
page step (`src/app/executors/page-child.ts`) records the server in
`supervisor/page.json` (machine-server D8). A fixed port keeps the origin,
so a tab needs only a new link. `serveStatus` reports a failed start's
`{"pid": ..., "error": ...}` as `problem`, and a tick with the page off
removes it. The test runner sets `NO_AVOOZL_PAGE`.

### D9. What needs Kiro Crew

Without Kiro Crew, notices go to the browser (SW8), chat links open process
sessions (D7), and per-turn usage comes from the harness output only.

### D10. Security review

This follows the repository owner's exposure policy for a listening socket.
The listener is loopback only (SW3); other local callers lack the cookie
and the link, printed only on the owner's terminal and out of a child's
reach (SW5.5); browser callers are stopped as D5 says; the signed-in browser
is the gateway's `owner-session` (SW5). Local paths on the page
(Requirement 92.10) never leave the machine through this server.

The owner link is the loopback token pattern of Jupyter Server and VS
Code's server, acceptable only because the listener is loopback-only and
serves one person. Any spec that widens the bind SHALL replace it with an
identity provider native to where Avoozl is deployed, and SHALL NOT reuse
the owner link for remote callers.

Before landing each build task, search the repository for `0.0.0.0`, `::`,
`listen(`, `--host` and `Access-Control-Allow`; every hit is loopback, a
test, or explained in the pull request.

### D11. The pin

Kiro Crew publishes no package for these parts, so their paths are not a
promised interface; when a release moves one, the SW12.4 test fails and the
pin waits for the build config. `hosts/kirocrew/ui/kirocrew-pin.json` names
the repository, tag, commit and digest. `scripts/bundle/fetch-kirocrew-ui.ts`
sparse-checks-out `website/src`, the fonts under `website/public/fonts` with
their licenses, the lockfile, `LICENSE` and `NOTICE`. Their imports are dev
dependencies of `hosts/kirocrew/ui`, so Kiro Crew's whole front end is not
installed.

## Tasks

Before landing a task that touches the server, run the D10 search.

### Phase 1: The page without Kiro Crew

- [x] `sw-1.1` One command dispatch for both servers [SW5.1, SW5.2, SW10.2, SW10.3] (§D4, §D9)
  - The app backend's tests pass; tests cover each criterion, running `dispatchCommand` with an `owner-session` claim; `workspaces.list` returns `host: "kirocrew"` from the app backend.
- [x] `sw-1.2` Kiro Crew's own parts at a pin, the host shim and the second bundle [SW1, SW2, SW6, SW12] (§D2, §D3, §D6, §D11)
  - The fetch refuses a wrong digest, the Kiro Crew bundle builds with no source, and a compare of the cache with the release is clean.
  - The tests of SW1.7, SW2.2 to SW2.6, SW6.3, SW12.4 to SW12.6 and SW12.9 pass, and each fails on a planted fault; `docs/workspaces.md` names the pin.
  - Screenshots of Home, Specs and Settings at 390 and 1280 px, light and dark, beside a running Kiro Crew at the pin, go to the owner.
- [x] `sw-1.3` The page server on loopback with the owner link, after sw-1.1, sw-1.2 [SW3, SW4, SW5.4, SW5.5] (§D5, §D10)
  - Tests on Linux, macOS and Windows cover each criterion; `--host` and `--bind` refuse to start; `Host: evil.example:<port>` and `Sec-Fetch-Site: cross-site` get 403.
  - After the run, the log, `serve.json` and the database hold no token, cookie or CSRF value; `avoozl link` is in `src/app/commands/machine.ts`.
- [x] `sw-1.4` Open chat as a process session, Kiro Crew-only states and browser notices, after sw-1.3 [SW7, SW8, SW10.1, SW10.4] (§D7, §D9)
  - UI tests: Ask for help opens the dialog with `assist`, and Start with a fake `process` executor records one read-only request in the workspace root and shows its view; SW7.5 and SW7.6 hold; `session.open` from MCP and an `agent-tool` principal is refused.
  - Every SW10.1 feature shows "Needs Kiro Crew"; a `kirocrew` role with no Kiro Crew opens one Needs you item across three ticks.
  - With a fake `Notification`, two new items give two notices and a reload none; screenshots go to the owner.
- [x] `sw-1.5` Each tick keeps the page up, after sw-1.3 [SW9] (§D8)
  - With no `serve` block a tick starts the page on `127.0.0.1` only, routes without a session get 401 and a bad `/login` 403.
  - `serve.enabled: false` starts none and status says so; a taken port shows its reason; a killed child restarts on the same port; the child prints no link; `serve.*` in `.avoozl.json` is refused naming the key; the tick has no listening socket.

- [x] `sw-p1` Proof: Avoozl runs a task end to end with no Kiro Crew, from its own page, after sw-1.1, sw-1.2, sw-1.3, sw-1.4, sw-1.5 [SW1 to SW10] (§D1, §D5, §D7)
  - Setup: an isolated scratch workspace and repository with a bare remote, a machine user with no Kiro Crew running and an approved Claude Code harness definition; `serve.enabled: true` with a fixed port.
  - Action: (1) run `avoozl link` and open it in headless Chrome; (2) approve a one-task spec and let the `process` worker run it, watching its log tail and sending one message; (3) use Ask for help; (4) from a page on another `127.0.0.1` port, try a cross-origin `fetch` and a form POST to the command route, and replay the cookie with `curl` and no CSRF header; (5) stop the server and run a tick.
  - Expected: (1) the page loads with no console error or CSP report, light and dark, with Kiro Crew's own buttons, cards, inputs, badges, fonts and colors; (2) the task lands and the message reaches the child; (3) a read-only `assist` session starts and shows its log; (4) every attempt is refused and changes nothing; (5) the server returns on the same port, the old session is gone and a new link signs in; `lsof` or `ss` shows only `127.0.0.1:<port>` listening.
  - Expected result observed; receipt under `docs/evidence/`.
  - Failure means: a person without Kiro Crew still needs the CLI for a step, or the server accepts a caller other than the signed-in owner.
