# Working on this repository

## Major changes update qstored.org

Any major change here (a feature added, changed or removed, a new plan limit or badge, a redesigned screen) also
updates the Program Builder's page on qstored.org, in the same piece of work:

1. Update its features on qstored.org's product page (/program-builder): in no5tyle/qstored, change `scripts/product-pages.py` (each feature's heading, plan badges with any limit, and a few words) and run `python3 scripts/product-pages.py`.
2. If a screen it shows has changed, retake the pictures: `node scripts/product-shots.js ../qstored/shots/program-builder --family` from this repository (see the script's first lines for what must be running), then `python3 scripts/product-images.py` in no5tyle/qstored.
3. Demo data in screenshots uses short, clean names and emails (Akela, `akela@example.com`): never real people, and never long generated addresses.

See no5tyle/qstored's README, "Keeping the product pages up to date".

## Keep the tour up to date

The in-app tour (`js/welcome.js`: `TOUR_DESKTOP` and `TOUR_MOBILE`) explains the builder's screens in words. Any change
that makes something the tour says out of date (a button renamed or moved, a feature added, changed or removed, a step
that works differently, such as on a touch screen) updates the tour's text and targets in the same piece of work.
Before finishing a change, read the tour's steps against it. The welcome questions and the Help answers
(`js/app.js`: `openHelp`) are kept up to date the same way.

