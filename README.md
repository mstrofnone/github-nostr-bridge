# github-nostr-bridge

A small Node.js tool that translates GitHub webhook events into signed
[NIP-34](https://github.com/nostr-protocol/nips/blob/master/34.md) (nostr git)
events and publishes them to nostr relays. Designed to run inside GitHub
Actions: it reads `GITHUB_EVENT_NAME` / `GITHUB_EVENT_PATH` by default, and
no-ops gracefully until you configure a signer.

This is **Phase 1**: `pull_request`, `issues`, and `issue_comment` events.
`push` → kind 30618 repo-state announcements and review-thread mirroring are
deferred to a later phase.

## Status

The bridge is dogfooded live on
[mstrofnone/nmc-rpc-explorer](https://github.com/mstrofnone/nmc-rpc-explorer).
Receipts:

- PR open → kind 1618 event `3c45cdbb1f265f1b9024bb9ba762bdf493ab6d4465007350d10ab9fbf80cf1eb` ([Actions run](https://github.com/mstrofnone/nmc-rpc-explorer/actions/runs/46611935917)).
- PR merge → kind 1631 event `c3df80c41c5b727950fdae57c8fe9d7e987e5b9bdfc46991261f208f344fbf84` ([Actions run](https://github.com/mstrofnone/nmc-rpc-explorer/actions/runs/46612061808)).
- PR close → kind 1632 event `0d3f3f8726b6c93214aede293dc98631bae4c161e7949d510dc256dc962421a1` ([Actions run](https://github.com/mstrofnone/nmc-rpc-explorer/actions/runs/46611746457)).

## How it works

```
GitHub webhook (Actions run)
  → bridge.mjs maps the payload to a NIP-34 event template
  → for status/comment events it re-discovers its own earlier events on the
    relays (stateless; see "Target discovery" below)
  → signs with NOSTR_PRIVATE_KEY_HEX
  → publishes to every relay in NOSTR_RELAYS, tolerating individual failures
```

Exit codes: `0` on success or graceful skip (no signer, unsupported event,
duplicate, missing comment target); `1` if configuration/payload is broken or
**all** relays rejected the event. A hard timeout
(`NOSTR_BRIDGE_TIMEOUT_MS`, default 60s) guarantees CI never hangs.

## Event mapping

Repo address `A` = `30617:<NOSTR_REPO_OWNER_HEX>:<NOSTR_REPO_ID>`.

| GitHub event | NIP-34 kind | Notes |
|---|---|---|
| `pull_request.opened` | **1618** (PR) | content = PR body. Tags: `a`, `r` (EUC), `p` owner, `p` per mapped GitHub login (author + requested reviewers), `subject`, `c` head sha, `clone` × head/base (deduped), `branch-name`, `merge-base`, `source`. Deduped: skipped if a 1618 for this PR URL already exists on the relays. |
| `pull_request.synchronize` | **1619** (PR update) | Tags: `a`, `r`, `p` owner, `E`/`P` of the bridge's 1618, `c` new head sha, `clone`, `merge-base`, `source`. |
| `pull_request.closed` (merged) | **1631** (status: merged) | Status tags (below) + `merge-commit` and `r` = merge commit sha. |
| `pull_request.closed` (unmerged) | **1632** (status: closed) | Status tags. |
| `pull_request.reopened` / `ready_for_review` | **1630** (status: open) | Status tags. |
| `pull_request.converted_to_draft` | **1633** (status: draft) | Status tags. |
| `issues.opened` | **1621** (issue) | content = issue body. Tags: `a`, `p` owner, `subject`, `source`. Deduped like 1618. |
| `issues.closed` | **1631** if `state_reason == "completed"`, else **1632** | Status tags targeting the bridge's 1621. |
| `issues.reopened` | **1630** | Status tags targeting the bridge's 1621. |
| `issue_comment.created` | **1111** (NIP-22 comment) | Targets the bridge's 1618 (PR comments) or 1621 (issue comments). Uppercase root tags `A`/`E`/`P` plus lowercase mirrors `a`/`e`/`p` per NIP-22. Content = comment body + a trailing line attributing the GitHub commenter and linking the comment. If the target can't be found, the comment is skipped (log line, exit 0). |

**Status tag shape** (1630–1633):
`["e", <target id>, "", "root"]`, `["p", owner]`, `["p", target author]`,
`["a", A, <first relay url>]`, `["r", EUC]`, `["source","github",url]`.
If the target event cannot be discovered (e.g. the PR predates the bridge),
the event is still emitted **without** the `e` tag and the content links the
GitHub URL directly.

## The `["source","github",<url>]` reconciliation tag (nonstandard)

Every event the bridge emits carries a nonstandard tag:

```json
["source", "github", "https://github.com/<owner>/<repo>/pull/7"]
```

This is **not** part of NIP-34. It exists because GitHub Actions runs are
stateless: when a `pull_request.closed` webhook arrives days after
`pull_request.opened`, the bridge must find the 1618 event it published
earlier to fill the `e`/`E` tags. It queries its relays for
`{kinds: [1618, 1621], authors: [<bridge pubkey>], "#a": [A]}` and picks the
most recent event whose `source` tag matches this PR/issue URL. The same
lookup dedupes 1618/1621 opens. Clients may ignore the tag; bridge operators
should be aware it makes the GitHub ↔ nostr linkage public and explicit.

## Install (repo owner)

1. Copy this tool into your repo at `.github/nostr-bridge/`
   (`bridge.mjs`, `src/`, `package.json`, `package-lock.json`).
2. Copy `.github/workflows/nostr-bridge.yml` into your repo's
   `.github/workflows/`.
3. Generate a **dedicated bot key** and add it as a GitHub Actions secret
   named `NOSTR_PRIVATE_KEY_HEX` (64 hex chars).
4. Add repository variables (Settings → Secrets and variables → Actions →
   Variables):
   - `NOSTR_REPO_OWNER_HEX` — hex pubkey of the repo's nostr identity
   - `NOSTR_REPO_ID` — the `d` tag of your kind-30617 announcement
   - `NOSTR_REPO_EUC` — earliest unique commit of the repo
   - `NOSTR_RELAYS` — comma-separated `wss://` relay URLs
   - `NOSTR_USER_MAP` — optional JSON object, e.g.
     `{"octocat": "abcd…64hex"}`, adding `p` tags for mapped GitHub logins
5. Until the secret exists the workflow prints `no signer configured, skipping`
   and exits 0 — safe to install early.

Live publishing needs Node ≥ 22 (global `WebSocket`); the workflow template
uses Node 22. `--dry-run` and the test suite work on Node ≥ 18.

## Security guidance

- **Never put your main-identity nsec into GitHub secrets.** GitHub secrets
  are visible to anyone who can trigger workflow runs on your repo (via PR
  workflows, depending on settings) and to GitHub itself.
- Use a **dedicated bot key** per repo, and list that pubkey in the
  `maintainers` tag of your kind-30617 repository announcement so clients
  treat its PR/issue events as authoritative for the repo.
- A future phase may support **NIP-46 bunker** signing so no private key
  material touches CI at all.
- The private key is read only from `NOSTR_PRIVATE_KEY_HEX`; it is never
  logged or included in events.

## Identity model

The event **signature is the proof**: every bridged event is signed by the
bridge key, and clients can verify it against the 30617 `maintainers` list.
Optionally, link the bot key to a human-readable identity via a `.bit` name
or NIP-05 identifier published in its kind-0 profile; that is presentation
metadata, not part of the trust chain.

## Development

```sh
npm ci
npm test        # dry-runs all fixtures, verifies signatures, tests discovery
node bridge.mjs --dry-run --event pull_request --payload test/fixtures/pr-opened.json
```

The test suite uses a **throwaway test-only key** (`"11"×32`) and never
touches live relays; discovery is unit-tested against an in-memory fake pool.
`--target <event-id>` bypasses relay discovery for status/comment events.

### Runtime pitfall (fixed): Node native WebSocket
nostr-tools' relay pool + Node 22's built-in (undici) WebSocket can crash with
`RangeError: Maximum call stack size exceeded` when a relay connection fails
(ws.onerror → close() → error recursion). The bridge therefore forces the `ws`
package via `useWebSocketImplementation` — this is why `ws` is a hard
dependency even though Node >= 22 has a global WebSocket.

## Limitations (Phase 1)

- Covers `pull_request` (opened, synchronize, closed, reopened,
  converted_to_draft, ready_for_review), `issues` (opened, closed, reopened),
  `issue_comment` (created) only.
- No `push` → kind 30618 repo-state events, no review-thread mirroring, no
  deletion handling.
- Discovery is only as good as your relay set: if no configured relay holds
  the bridge's earlier 1618/1621, status events go out without an `e` tag
  and comments are skipped.
- One direction only: GitHub → nostr. Nothing is written back to GitHub.

## License

MIT
