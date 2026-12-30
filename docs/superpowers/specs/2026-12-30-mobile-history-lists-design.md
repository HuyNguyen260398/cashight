# Phone lists for statements and invoices

**Why.** On a phone the statement and invoice history rows had ~30px buttons, 12px
grey detail text and no dividers, so they were hard to read and tap.

**Design (phone only, below 688px).** One shared `HistoryList`:

- Left: the month (16px bold) with the total below it (18px bold), main text colour.
- Right: icon-only View and Delete buttons, 44px square, on both lists.
- Only the buttons respond to taps. The "Viewing" badge and delete confirmation stay.
- Card number, bank, upload date, tax and service count are not shown. The card's last
  four digits appear only when two statements share a month.
- Dividers between rows. Statement page controls are 44px and sit below the list.

**Not changing.** Desktop tables, and the other phone lists built on `CardList`.

**Approaches.**

- Buttons on the right, month and total only: chosen by the owner.
- Tap the whole row, with a bin icon and two detail lines: more text than wanted.
- Enlarge the existing buttons: rows get taller and Delete still dominates.
- Actions in a "⋯" menu: an extra tap to delete.
