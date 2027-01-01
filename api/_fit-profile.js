/* =========================================================
   Fynd — where a shopper's fit profile is kept

   One record per account, in the same store as the account itself:

     fitprofile:<user id>     the profile, as assets/fit-profile-schema.js
                              shapes it, plus when it was made and changed

   Every function here takes the user id of the account a request was
   authenticated as, and nothing else names a profile. There is no way
   to ask for "the profile of user X": the id comes from the session, in
   api/fit-profile.js, and never from the request.

   No new storage: on a deployment with Vercel KV or Upstash this is
   durable; on the memory driver it lasts as long as the account does,
   which is to say one warm instance, and the endpoint says so.
   ========================================================= */

'use strict';

const store = require('./_store');
const Schema = require('../assets/fit-profile-schema.js');

const profileKey = (userId) => `fitprofile:${userId}`;

/* { profile, reason }. A profile that exists but was written by a later
   schema than this deployment knows is reported, not replaced: saving
   over it would throw away whatever the later version added. */
async function read(userId) {
  if (!userId) return { profile: null, reason: 'no-user' };
  const record = await store.get(profileKey(userId));
  if (!record) return { profile: null, reason: null };
  const profile = Schema.upgrade(record);
  return profile ? { profile, reason: null } : { profile: null, reason: 'unsupported-version' };
}

const NEWER = [{ field: 'schemaVersion', message: 'Your fit profile was saved by a newer version of Fynd. Reload the page and try again.' }];
const isNewer = (record) => Boolean(record) && Number.isInteger(record.schemaVersion) && record.schemaVersion > Schema.SCHEMA_VERSION;

async function write(userId, profile, existing) {
  const now = new Date().toISOString();
  const record = Object.assign(profile, {
    createdAt: (existing && typeof existing.createdAt === 'string') ? existing.createdAt : now,
    updatedAt: now
  });
  await store.set(profileKey(userId), record);
  return record;
}

/* Validates, then replaces the profile. { profile, errors }: with any
   error nothing is written.

   Replaces it all except the guide's answers when a save leaves them
   out: a fit profile page loaded before a version that added them sends
   measurements, sizes and fits and nothing else, and must not erase
   what the guide saved. Sent as null, an answer is cleared; not sent,
   it is kept. Sent, `garments` is the whole map — the fit profile
   page's editor sends every type it shows, and a type it removed is
   gone. */
async function save(userId, input) {
  if (!userId) return { profile: null, errors: [{ field: 'profile', message: 'Sign in first.' }] };

  const { profile, errors } = Schema.normalise(input);
  if (errors.length) return { profile: null, errors };

  const existing = await store.get(profileKey(userId));
  if (isNewer(existing)) return { profile: null, errors: NEWER };

  const stored = existing ? Schema.upgrade(existing) : null;
  if (stored) {
    Schema.GUIDE_FIELDS.forEach((field) => {
      if (!Object.prototype.hasOwnProperty.call(input, field)) profile[field] = stored[field];
    });
    /* A page loaded before version 4 sends each type without its sizing
       line; the line the guide saved stays. The same for version 5's
       favourite answer, and for the favourite piece's details when the
       page sends the same brand and size without them: a page that
       never showed the details cannot erase them. A different brand or
       size is a different piece, and its old details go. */
    const sent = input.garments && typeof input.garments === 'object' ? input.garments : null;
    if (sent) {
      const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
      Object.keys(profile.garments).forEach((id) => {
        const entry = sent[id];
        const before = stored.garments[id];
        if (!before || !entry || typeof entry !== 'object') return;
        const now = profile.garments[id];
        if (before.line && !has(entry, 'line')) now.line = before.line;
        /* "Not really" no longer holds once a piece is named */
        if (before.favorite && has(now, 'favorite') && !has(entry, 'favorite')) {
          now.favorite = before.favorite === 'none' && now.anchor ? null : before.favorite;
        }
        const a = now.anchor;
        const b = before.anchor;
        const sentAnchor = entry.anchor && typeof entry.anchor === 'object' ? entry.anchor : null;
        if (a && b && sentAnchor && a.brand === b.brand && a.size === b.size) {
          ['product', 'likes', 'measurements', 'notes'].forEach((k) => { if (b[k] && !has(sentAnchor, k)) a[k] = b[k]; });
          carryAlternates(a, b, sentAnchor);
        }
      });
    }
  }

  return { profile: await write(userId, profile, existing), errors: [] };
}

/* The fit guide's save: its answers for one type of clothing, merged
   into whatever is stored. Every other type, measurements, usual sizes
   and per-category fits are carried over as stored and not sent back
   and forth, so the guide cannot lose them. Within the type, an answer
   the guide did not send — a skipped step — keeps its saved value.

   A page loaded before version 3 sends version 2's answers about a top
   instead; they are kept where version 2 kept them, and no type is
   touched. { profile, errors }, as save(). */
async function saveGuide(userId, input) {
  if (!userId) return { profile: null, errors: [{ field: 'profile', message: 'Sign in first.' }] };

  const { answers, errors } = Schema.normaliseGuide(input);
  if (errors.length) return { profile: null, errors };

  const existing = await store.get(profileKey(userId));
  if (isNewer(existing)) return { profile: null, errors: NEWER };

  const profile = (existing && Schema.upgrade(existing)) || Schema.empty();
  delete profile.createdAt;
  delete profile.updatedAt;
  Schema.LEGACY_FIELDS.forEach((field) => {
    if (Object.prototype.hasOwnProperty.call(answers, field)) profile[field] = answers[field];
  });
  if (Object.prototype.hasOwnProperty.call(answers, 'garments')) {
    const before = profile.garments || {};
    profile.garments = Schema.mergeGarments(profile.garments, answers.garments);
    /* a page that re-sends a garment without its alternates (it never showed them) can't erase them */
    const sent = input && input.garments && typeof input.garments === 'object' ? input.garments : {};
    Object.keys(profile.garments).forEach((id) => {
      const raw = sent[id] && typeof sent[id] === 'object' ? sent[id].anchor : null;
      const now = profile.garments[id].anchor;
      const was = before[id] && before[id].anchor;
      if (raw && typeof raw === 'object' && now && was && now.brand === was.brand && now.size === was.size) carryAlternates(now, was, raw);
    });
  }

  return { profile: await write(userId, profile, existing), errors: [] };
}

/* Alternate measurements belong to the garment they were taken on, in
   its measurements' unit: kept when a page re-saves the same garment
   (same brand and size — checked by the caller) in the same unit without
   mentioning them; dropped when its unit changes, and replaced or
   cleared only when the page sends them. */
function carryAlternates(now, before, sentAnchor) {
  if (!before.alternates || Object.prototype.hasOwnProperty.call(sentAnchor, 'alternates')) return;
  if (now.measurements && before.measurements && now.measurements.unit === before.measurements.unit) now.alternates = before.alternates;
}

/* Alternate measurements for one saved garment, asked for when a
   product's chart measures that way (api/_sizing/select-measurements.js):
   [{ dimension, value }], merged over any it has — one per dimension —
   and the whole garment held to the fit profile's own validator again.
   Nothing else in the profile changes. { profile, errors }. */
async function addAlternates(userId, type, list) {
  if (!userId) return { profile: null, errors: [{ field: 'profile', message: 'Sign in first.' }] };
  /* any top saved as a reference (the alternates are a top's: a length, sleeve or shoulders measured another way) */
  if (!Schema.REFERENCE_TYPES.includes(type) || Schema.LOWER_TYPES.includes(type)) return { profile: null, errors: [{ field: 'type', message: 'Choose a top saved on your fit profile.' }] };
  if (!Array.isArray(list) || !list.length) return { profile: null, errors: [{ field: `garments.${type}.anchor.alternates`, message: 'Send at least one measurement.' }] };
  const existing = await store.get(profileKey(userId));
  if (isNewer(existing)) return { profile: null, errors: NEWER };
  const profile = existing && Schema.upgrade(existing);
  const entry = profile && profile.garments && profile.garments[type];
  if (!entry || !entry.anchor || !entry.anchor.measurements) {
    return { profile: null, errors: [{ field: `garments.${type}.anchor.measurements`, message: 'That garment has no saved measurements to add to.' }] };
  }
  const given = list.filter((a) => a && typeof a === 'object');
  const kept = (entry.anchor.alternates || []).filter((a) => !given.some((g) => g.dimension === a.dimension)).map((a) => ({ dimension: a.dimension, value: a.value }));
  const garment = Object.assign({}, entry, { anchor: Object.assign({}, entry.anchor, { alternates: kept.concat(given.map((a) => ({ dimension: a.dimension, method: a.method, value: a.value }))) }) });
  ['createdAt', 'updatedAt'].forEach((k) => delete garment[k]);
  const { answers, errors } = Schema.normaliseGuide({ garments: { [type]: garment } });
  if (errors.length) return { profile: null, errors };
  delete profile.createdAt;
  delete profile.updatedAt;
  profile.garments = Schema.mergeGarments(profile.garments, answers.garments);
  return { profile: await write(userId, profile, existing), errors: [] };
}

async function remove(userId) {
  if (!userId) return false;
  await store.remove(profileKey(userId));
  return true;
}

module.exports = {
  addAlternates, read, save, saveGuide, remove, profileKey };
