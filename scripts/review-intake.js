#!/usr/bin/env node
/* =========================================================
   Fynd — reviewing shared charts (api/_intake.js), by hand

   Run by a person against the deployed store (KV_REST_API_* or
   UPSTASH_REDIS_REST_* in the environment). It refuses the memory driver,
   which holds nothing. Not part of CI: it reads and changes live data.

     node scripts/review-intake.js list
         every queue entry of the last 92 UTC dates (today and the 91
         before it): committed and awaiting review, in progress, stale
         (left over from a submission that never committed), incomplete
         (a queue slot with no ID pointer) — and, per product page, when
         more than one chart was shared for it (a conflict to resolve
         against the brand's own page)
     node scripts/review-intake.js show <submissionId>
         the committed submission, as stored
     node scripts/review-intake.js clean-stale
         deletes the pointers of stale entries, each only if it still
         holds exactly this entry's value; never a dedup key
     node scripts/review-intake.js close <submissionId> rejected|promoted
         removes a reviewed submission: its committed value only if it is
         exactly what was just read, then its pointers

   Closing a submission as promoted does not make a sizing record. That is
   a separate, reviewed change by a person: the brand's own page checked,
   the evidence archived and listed with its sha256 in
   api/_sizing/evidence/manifest.json, the methods checked, a new record
   in api/_sizing/records/ (unverified) and, apart from it, a named
   person's approval entry beside the records. A submission is a lead,
   never evidence.
   ========================================================= */

'use strict';

const store = require('../api/_store');
const intake = require('../api/_intake');

async function entries() {
  const out = [];
  for (const day of intake.reviewDays(Date.now())) {
    const count = await store.readNumber(`intake:qcount:${day}`);
    for (let n = 1; n <= count; n += 1) {
      const entry = await intake.inspectSlot(`intake:queue:${day}:${n}`);
      if (entry.kind !== 'gone') out.push(Object.assign({ day, slot: n }, entry));
    }
  }
  return out;
}

async function find(submissionId) {
  return (await entries()).find((e) => e.submissionId === submissionId) || null;
}

const line = (e) => {
  const s = e.submission;
  const what = s ? `${s.brand || '?'} · ${s.productName || '?'} · ${s.canonicalUrl} · ${s.extracted.measures} · ${s.extracted.rows.length} sizes` : '';
  return `${e.day} #${e.slot}  ${e.kind.padEnd(11)} ${e.submissionId || ''}  ${what}`;
};

async function main() {
  if (!store.durable()) {
    console.error('Refusing to run: no Redis is configured (KV_REST_API_* or UPSTASH_REDIS_REST_*). The memory driver holds nothing to review.');
    process.exit(2);
  }
  const [command, id, outcome] = process.argv.slice(2);

  if (command === 'list') {
    const all = await entries();
    all.forEach((e) => console.log(line(e)));
    const byUrl = new Map();
    all.filter((e) => e.kind === 'committed').forEach((e) => {
      const list = byUrl.get(e.submission.canonicalUrl) || new Set();
      list.add(e.submission.chartHash);
      byUrl.set(e.submission.canonicalUrl, list);
    });
    const conflicts = [...byUrl].filter(([, hashes]) => hashes.size > 1);
    console.log(`\n${all.length} entries · ${all.filter((e) => e.kind === 'committed').length} awaiting review · ${all.filter((e) => e.kind === 'stale').length} stale · ${conflicts.length} product page(s) with conflicting charts`);
    conflicts.forEach(([url]) => console.log(`  conflict: ${url}`));
    return;
  }

  if (command === 'show') {
    const e = await find(id);
    if (!e || e.kind !== 'committed') { console.error('No committed submission with that ID in the review window.'); process.exit(1); }
    console.log(JSON.stringify(e.submission, null, 2));
    return;
  }

  if (command === 'clean-stale') {
    let cleaned = 0;
    for (const e of (await entries()).filter((x) => x.kind === 'stale')) {
      const r = await intake.cleanStale(e).catch((err) => ({ done: false, reason: err.message }));
      if (r.done) cleaned += 1;
      else console.log(`left ${e.day} #${e.slot} ${e.submissionId}: ${r.reason}${r.stoppedAt ? ` at ${r.stoppedAt}` : ''}`);
    }
    console.log(`${cleaned} stale entr${cleaned === 1 ? 'y' : 'ies'} cleaned`);
    return;
  }

  if (command === 'close') {
    if (outcome !== 'rejected' && outcome !== 'promoted') { console.error('Say how it was decided: rejected or promoted.'); process.exit(1); }
    const e = await find(id);
    if (!e || e.kind !== 'committed') { console.error('No committed submission with that ID in the review window.'); process.exit(1); }
    const r = await intake.closeCommitted(e);
    console.log(r.done ? `Closed ${id} (${outcome}).` : `Not closed: ${r.reason}${r.stoppedAt ? ` at ${r.stoppedAt}` : ''}. Nothing that wasn't this submission's was deleted.`);
    return;
  }

  console.error('Usage: review-intake.js list | show <id> | clean-stale | close <id> rejected|promoted');
  process.exit(1);
}

main().catch((err) => { console.error(err.message); process.exit(1); });
