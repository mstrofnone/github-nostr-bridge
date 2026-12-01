// Test suite for github-nostr-bridge. Runs bridge.mjs --dry-run against
// fixtures, asserts kinds/tags/signatures, and unit-tests discovery against
// an in-memory fake pool. NO live relays are contacted.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { verifyEvent, getPublicKey } from 'nostr-tools/pure';
import { hexToBytes } from 'nostr-tools/utils';
import { findMatchingEvent, discoverTargetEvent } from '../src/discovery.mjs';

const execFileP = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIX = (n) => path.join(ROOT, 'test', 'fixtures', n);

// TEST-ONLY throwaway key. Never used anywhere else, never a real identity.
const TEST_SK = '11'.repeat(32);
const OUR_PK = getPublicKey(hexToBytes(TEST_SK));
const OWNER_HEX = '43185edecb675892824b1a37a57f3e407fbde2eda7201a3829b8cf4ba7c5b4f0';
const REPO_ID = 'nmc-rpc-explorer';
const EUC = 'd8cdc9302a10a71056bfe18419bb3858c4d7195a';
const RELAYS = 'wss://relay1.example.com,wss://relay2.example.com';
const RELAY_HINT = 'wss://relay1.example.com';
const MAP_MSTROFNONE = 'aa'.repeat(32);
const MAP_V0LTR0X = 'bb'.repeat(32);
const ADDRESS = `30617:${OWNER_HEX}:${REPO_ID}`;

const PR_URL = 'https://github.com/mstrofnone/nmc-rpc-explorer/pull/7';
const ISSUE_URL = 'https://github.com/mstrofnone/nmc-rpc-explorer/issues/4';
const COMMENT_URL = 'https://github.com/mstrofnone/nmc-rpc-explorer/pull/7#issuecomment-3918273645';

const BASE_ENV = {
  ...process.env,
  NOSTR_PRIVATE_KEY_HEX: TEST_SK,
  NOSTR_REPO_OWNER_HEX: OWNER_HEX,
  NOSTR_REPO_ID: REPO_ID,
  NOSTR_REPO_EUC: EUC,
  NOSTR_RELAYS: RELAYS,
  NOSTR_USER_MAP: JSON.stringify({ mstrofnone: MAP_MSTROFNONE, v0ltr0x: MAP_V0LTR0X }),
};

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) {
    passed++;
    console.log(`ok   - ${name}`);
  } else {
    failed++;
    console.error(`FAIL - ${name}${extra ? ' :: ' + extra : ''}`);
  }
}

const hasTag = (ev, ...tag) =>
  ev.tags.some((t) => tag.every((v, i) => t[i] === v));
const tagCount = (ev, name, value) =>
  ev.tags.filter((t) => t[0] === name && (value === undefined || t[1] === value)).length;

async function runBridge(args, env = BASE_ENV) {
  try {
    const { stdout, stderr } = await execFileP(
      process.execPath,
      [path.join(ROOT, 'bridge.mjs'), ...args],
      { env },
    );
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

async function dryRunEvent(args, env) {
  const r = await runBridge(['--dry-run', ...args], env);
  if (r.code !== 0) throw new Error(`bridge exited ${r.code}: ${r.stderr}`);
  const events = JSON.parse(r.stdout);
  if (!Array.isArray(events) || events.length !== 1) {
    throw new Error(`expected exactly 1 event, got ${r.stdout.slice(0, 200)}`);
  }
  return events[0];
}

// ---- pull_request.opened -> 1618 -----------------------------------------
{
  const ev = await dryRunEvent(['--event', 'pull_request', '--payload', FIX('pr-opened.json')]);
  check('pr.opened kind 1618', ev.kind === 1618, `got ${ev.kind}`);
  check('pr.opened signature valid', verifyEvent(ev));
  check('pr.opened pubkey is test key', ev.pubkey === OUR_PK);
  check('pr.opened a tag', hasTag(ev, 'a', ADDRESS));
  check('pr.opened r tag (euc)', hasTag(ev, 'r', EUC));
  check('pr.opened owner p tag', hasTag(ev, 'p', OWNER_HEX));
  check('pr.opened user-map p tag (author)', hasTag(ev, 'p', MAP_MSTROFNONE));
  check('pr.opened user-map p tag (reviewer)', hasTag(ev, 'p', MAP_V0LTR0X));
  check('pr.opened subject tag', hasTag(ev, 'subject', 'Add name_show -stream flag for live updates'));
  check('pr.opened c tag', hasTag(ev, 'c', 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4'));
  check('pr.opened clone deduped to 1', tagCount(ev, 'clone') === 1,
    `clone tags: ${JSON.stringify(ev.tags.filter((t) => t[0] === 'clone'))}`);
  check('pr.opened clone url', hasTag(ev, 'clone', 'https://github.com/mstrofnone/nmc-rpc-explorer.git'));
  check('pr.opened branch-name', hasTag(ev, 'branch-name', 'stream-name-show'));
  check('pr.opened merge-base', hasTag(ev, 'merge-base', 'd8cdc9302a10a71056bfe18419bb3858c4d7195a'));
  check('pr.opened source tag', hasTag(ev, 'source', 'github', PR_URL));
  check('pr.opened content is PR body', ev.content.includes('Adds a `-stream` flag'));
}

// ---- pull_request.synchronize -> 1619 -------------------------------------
{
  const target = 'ab'.repeat(32);
  const ev = await dryRunEvent([
    '--event', 'pull_request', '--payload', FIX('pr-synchronize.json'), '--target', target,
  ]);
  check('pr.synchronize kind 1619', ev.kind === 1619, `got ${ev.kind}`);
  check('pr.synchronize signature valid', verifyEvent(ev));
  check('pr.synchronize a tag', hasTag(ev, 'a', ADDRESS));
  check('pr.synchronize r tag (euc)', hasTag(ev, 'r', EUC));
  check('pr.synchronize owner p tag', hasTag(ev, 'p', OWNER_HEX));
  check('pr.synchronize E tag = target', hasTag(ev, 'E', target));
  check('pr.synchronize P tag = target author (us)', hasTag(ev, 'P', OUR_PK));
  check('pr.synchronize c tag = new head', hasTag(ev, 'c', 'b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5'));
  check('pr.synchronize merge-base', hasTag(ev, 'merge-base', 'd8cdc9302a10a71056bfe18419bb3858c4d7195a'));
  check('pr.synchronize clone tag', tagCount(ev, 'clone') === 1);
  check('pr.synchronize source tag', hasTag(ev, 'source', 'github', PR_URL));
}

// ---- pull_request.closed (merged) -> 1631 ---------------------------------
{
  const target = 'cd'.repeat(32);
  const ev = await dryRunEvent([
    '--event', 'pull_request', '--payload', FIX('pr-closed-merged.json'), '--target', target,
  ]);
  check('pr.closed merged kind 1631', ev.kind === 1631, `got ${ev.kind}`);
  check('pr.closed merged signature valid', verifyEvent(ev));
  check('pr.closed merged e root tag', hasTag(ev, 'e', target, '', 'root'));
  check('pr.closed merged owner p tag', hasTag(ev, 'p', OWNER_HEX));
  check('pr.closed merged target-author p tag', hasTag(ev, 'p', OUR_PK));
  check('pr.closed merged a tag + relay hint', hasTag(ev, 'a', ADDRESS, RELAY_HINT));
  check('pr.closed merged r tag (euc)', hasTag(ev, 'r', EUC));
  check('pr.closed merged merge-commit tag',
    hasTag(ev, 'merge-commit', 'f0e1d2c3b4a5968778695a4b3c2d1e0f09876543'));
  check('pr.closed merged r tag (merge commit)',
    hasTag(ev, 'r', 'f0e1d2c3b4a5968778695a4b3c2d1e0f09876543'));
  check('pr.closed merged source tag', hasTag(ev, 'source', 'github', PR_URL));
  check('pr.closed merged content links PR',
    ev.content.includes(`](${PR_URL})`));
}

// ---- pull_request.closed (unmerged) -> 1632 -------------------------------
{
  const target = 'ef'.repeat(32);
  const ev = await dryRunEvent([
    '--event', 'pull_request', '--payload', FIX('pr-closed-unmerged.json'), '--target', target,
  ]);
  check('pr.closed unmerged kind 1632', ev.kind === 1632, `got ${ev.kind}`);
  check('pr.closed unmerged signature valid', verifyEvent(ev));
  check('pr.closed unmerged e root tag', hasTag(ev, 'e', target, '', 'root'));
  check('pr.closed unmerged NO merge-commit tag', tagCount(ev, 'merge-commit') === 0);
  check('pr.closed unmerged source tag', hasTag(ev, 'source', 'github', PR_URL));
}

// ---- status event without target: e-tag omitted, URL still linked ---------
{
  const ev = await dryRunEvent([
    '--event', 'pull_request', '--payload', FIX('pr-closed-merged.json'),
  ]);
  check('pr.closed no-target kind 1631', ev.kind === 1631, `got ${ev.kind}`);
  check('pr.closed no-target has no e tag', tagCount(ev, 'e') === 0);
  check('pr.closed no-target still links PR URL', ev.content.includes(PR_URL));
  check('pr.closed no-target signature valid', verifyEvent(ev));
}

// ---- issues.opened -> 1621 -------------------------------------------------
{
  const ev = await dryRunEvent(['--event', 'issues', '--payload', FIX('issue-opened.json')]);
  check('issue.opened kind 1621', ev.kind === 1621, `got ${ev.kind}`);
  check('issue.opened signature valid', verifyEvent(ev));
  check('issue.opened a tag', hasTag(ev, 'a', ADDRESS));
  check('issue.opened owner p tag', hasTag(ev, 'p', OWNER_HEX));
  check('issue.opened subject tag',
    hasTag(ev, 'subject', 'name_history returns stale data after update'));
  check('issue.opened source tag', hasTag(ev, 'source', 'github', ISSUE_URL));
  check('issue.opened content is issue body', ev.content.includes('name_history'));
}

// ---- issue_comment.created on PR -> 1111 (NIP-22) --------------------------
{
  const target = '01'.repeat(32);
  const ev = await dryRunEvent([
    '--event', 'issue_comment', '--payload', FIX('issue-comment-on-pr.json'), '--target', target,
  ]);
  check('comment kind 1111', ev.kind === 1111, `got ${ev.kind}`);
  check('comment signature valid', verifyEvent(ev));
  check('comment A tag', hasTag(ev, 'A', ADDRESS, RELAY_HINT));
  check('comment E tag', hasTag(ev, 'E', target, RELAY_HINT, OUR_PK));
  check('comment P tag', hasTag(ev, 'P', OUR_PK));
  check('comment a mirror', hasTag(ev, 'a', ADDRESS, RELAY_HINT));
  check('comment e mirror', hasTag(ev, 'e', target, RELAY_HINT, OUR_PK));
  check('comment p mirror', hasTag(ev, 'p', OUR_PK));
  check('comment content keeps body', ev.content.includes('ZMQ reconnect logic'));
  check('comment content attributes GitHub commenter',
    ev.content.includes('commented by @v0ltr0x') && ev.content.includes(COMMENT_URL));
}

// ---- graceful no-op without a signer ---------------------------------------
{
  const env = { ...BASE_ENV };
  delete env.NOSTR_PRIVATE_KEY_HEX;
  const r = await runBridge(['--event', 'pull_request', '--payload', FIX('pr-opened.json')], env);
  check('no signer exits 0', r.code === 0, `code ${r.code}: ${r.stderr}`);
  check('no signer prints skip message', r.stdout.includes('no signer configured, skipping'),
    `stdout: ${r.stdout}`);
}

// ---- unsupported events are ignored ----------------------------------------
{
  const r = await runBridge(['--dry-run', '--event', 'push', '--payload', FIX('pr-opened.json')]);
  check('unsupported event exits 0', r.code === 0);
  check('unsupported event logs ignore', r.stderr.includes('ignoring unsupported event'));
}

// ---- comment without target is skipped (exit 0, nothing published) ---------
{
  const r = await runBridge(['--dry-run', '--event', 'issue_comment', '--payload', FIX('issue-comment-on-pr.json')]);
  check('comment without target exits 0', r.code === 0);
  check('comment without target prints nothing to stdout', r.stdout.trim() === '');
}

// ---- discovery unit tests (in-memory fake pool, no network) ----------------
{
  const mk = (id, url, created_at, pubkey = OUR_PK) => ({
    id, pubkey, created_at, kind: 1618,
    tags: [['a', ADDRESS], ['source', 'github', url]],
  });
  const older = mk('aa'.repeat(32), PR_URL, 1000);
  const newer = mk('bb'.repeat(32), PR_URL, 2000);
  const other = mk('cc'.repeat(32), ISSUE_URL, 3000);

  check('findMatchingEvent picks most recent match',
    findMatchingEvent([older, newer, other], PR_URL)?.id === newer.id);
  check('findMatchingEvent returns null without match',
    findMatchingEvent([other], PR_URL) === null);

  let seenFilter = null;
  const fakePool = {
    async querySync(relays, filter) {
      seenFilter = filter;
      return [older, other];
    },
  };
  const found = await discoverTargetEvent(PR_URL, {
    pool: fakePool,
    relays: ['wss://fake'],
    address: ADDRESS,
    authors: [OUR_PK],
  });
  check('discoverTargetEvent returns id+pubkey', found?.id === older.id && found?.pubkey === OUR_PK);
  check('discoverTargetEvent filter shape',
    JSON.stringify(seenFilter?.kinds) === '[1618,1621]' &&
    JSON.stringify(seenFilter?.authors) === JSON.stringify([OUR_PK]) &&
    seenFilter?.['#a']?.[0] === ADDRESS,
    JSON.stringify(seenFilter));
  const missing = await discoverTargetEvent('https://example.com/nope', {
    pool: fakePool, relays: ['wss://fake'], address: ADDRESS, authors: [OUR_PK],
  });
  check('discoverTargetEvent returns null when no match', missing === null);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
