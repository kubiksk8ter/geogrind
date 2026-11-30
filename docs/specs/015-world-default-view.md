# 015 – World view as the default map view

- **Status:** Draft
- **Date:** 2026-11-30
- **Next agent:** developer

## Original request

The user's request (translated from Czech; branch feature/world-default-view):

> Let's start with the default view of the whole world.

Clarifications (translated from Czech):

- "It is not necessary to have the whole world in the view at any cost; it can happily be a bit
  closer."
- "For a phone in portrait orientation it may be complicated, so I would not deal with it much;
  simply however it displays, it displays."
- "It should be a simple change, so keep the spec short."

## Goal

The app searches places all over the world, so the map should open on a world overview instead of
the Czech Republic.

## Scope

### In scope

- The view the map shows when the page is opened.

### Out of scope

- Special tuning of the view for portrait phones or other narrow screens.
- How commands move the map, map style, panning or zooming limits, a "reset view" action.
- SEO and any other UI or text changes.

## User stories

- As a visitor, I want the map to open on a world overview so that I see at once that I can go to
  any place in the world.

## Functional requirements

- FR-1: On load, the map shows a world overview instead of the Czech Republic, the same for both
  languages.
- FR-2: On landscape desktop screens, the overview is centred approximately on Europe and Africa,
  both fully visible, with at least parts of the Americas and Asia. The whole world does not have
  to fit, and no continent appears twice.
- FR-3: On other screen shapes, including portrait phones, any world-scale view that results is
  acceptable; the map still fills the whole viewport.
- FR-4: All other map behaviour is unchanged, including panning, zooming and moving to a place by
  command from the opening view.

## Non-functional requirements

- NFR-1 (cost): No new external service; everything stays free of charge.
- NFR-2 (localisation): No new user-visible text; the UI stays complete in Czech and English.
- NFR-3 (performance): On a typical broadband connection, the map is visible within 3 seconds of
  opening the page.
- NFR-4 (browsers): Latest version of Chrome, Firefox, Safari and Edge only.

## Acceptance criteria

- [ ] AC-1: Given a 1920 x 1080 or 1366 x 768 window, when `/cs` or `/en` is opened or reloaded,
  then Europe and Africa are fully visible near the middle, parts of the Americas and Asia are
  visible, and no continent appears twice. (FR-1, FR-2)
- [ ] AC-2: Given a phone in portrait orientation, when the page is opened, then the map shows a
  world-scale view (not the Czech Republic) with no gaps around it and no scrollbars. (FR-1, FR-3)
- [ ] AC-3: Given the opening view, when the user pans, zooms or enters "Zoom to Prague", then the
  map reacts as it did before this change. (FR-4)
- [ ] AC-4: Given a typical broadband connection and an empty cache, when the page is opened, then
  the map is visible within 3 seconds. (NFR-3)
- [ ] AC-5: Given the latest Chrome, Firefox, Safari and Edge, then AC-1 to AC-3 pass. (NFR-4)

## Assumptions

- This supersedes the opening view on the Czech Republic in spec 002 (FR-2, AC-2, the related
  scope, goal and assumption texts) and in spec 005 ("The map still opens on the Czech
  Republic"). Those specs are not edited.
- Czech Republic scope: by earlier user decisions (spec 005), places worldwide can be searched.
  This change affects only the opening view; requests outside the Czech Republic are handled as
  before.
- The exact centre and zoom are chosen during implementation within FR-2; no further framing is
  required for larger, ultra-wide or resized windows.
- Resizing or rotating after load does not have to re-frame the view.
- The accessible map name ("Mapa" / "Map") and the terms text do not mention the opening view and
  stay unchanged.
- The README sentence saying the map opens on the Czech Republic is updated with the change.

## Open questions / risks

- None.
