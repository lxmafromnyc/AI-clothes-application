/* =========================================================
   Fynd extension — the toolbar button

   A press on Fynd's toolbar button opens the Fit panel beside the page
   and asks it to read that page. The press is what gives Fynd access to
   the tab (activeTab): nothing is read before it, and only that tab.

   sidePanel.open() must be called in the click itself, before anything
   is awaited, or Chrome refuses it as not coming from the shopper.

   The panel may not be loaded yet when the press arrives (the first
   press opens it), so the tab is also kept in session storage, which
   the panel reads as it starts. Session storage is memory only: cleared
   when the browser closes, never written to disk or synced. The same
   store keeps which tab opened which, for Send to Find Fit (below).
   ========================================================= */

'use strict';

/* Each press has its own random id. The panel compares on its own at most once per press id
   (sidepanel.js autoCompare), and only for the press it was given — never for a panel reopened, a
   page read again or a redraw. The id is kept with the press, before the panel is told of it. */
chrome.action.onClicked.addListener((tab) => {
  const opening = chrome.sidePanel.open({ windowId: tab.windowId });
  const pressed = { tabId: tab.id, windowId: tab.windowId, at: Date.now(), id: crypto.randomUUID() };
  const kept = chrome.storage.session.set({ fyndPressed: pressed }).catch((err) => console.warn('[Fynd] could not keep the pressed tab', err));
  opening
    .then(() => kept)
    /* every open panel hears this; only the panel of the window it was made in reads it (sidepanel.js inThisWindow) */
    .then(() => chrome.runtime.sendMessage({ type: 'fynd:read', tabId: tab.id, windowId: tab.windowId, pressId: pressed.id }))
    /* no panel listening yet: it reads fyndPressed as it starts */
    .catch((err) => { if (!/Receiving end does not exist/.test(String(err && err.message))) console.warn('[Fynd] opening the Fit panel failed', err); });
});

/* Which tab opened which, as Chrome says it the moment a tab is made: for Send to Find Fit
   (handoff.js), which follows a shop's page back to the Find Fit tab it came from. Chrome lets a
   tab's openerTabId go later, as tabs are opened and switched, so it is kept here: one entry per
   tab, `opener:<id>` → the opener's id — tab ids only, never an address — in session storage
   (memory only, cleared when the browser closes), and dropped as the tab closes. */
chrome.tabs.onCreated.addListener((tab) => {
  if (!tab || typeof tab.id !== 'number' || typeof tab.openerTabId !== 'number') return;
  chrome.storage.session.set({ [`opener:${tab.id}`]: tab.openerTabId }).catch(() => {});
});
chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove(`opener:${tabId}`).catch(() => {});
});
