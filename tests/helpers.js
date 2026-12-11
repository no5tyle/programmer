// Shared helpers for the tests.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

/** Load js/data.js outside the browser (term dates, holiday rules). */
function loadData() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'data.js'), 'utf8').replace("'use strict';", '');
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(`${src}\n;Object.assign(this, { TERM_DATES, PUBLIC_HOLIDAYS, REGIONS, saPublicHolidays, auPublicHolidays, SECTIONS });`, ctx);
  return ctx;
}

/** Open the app and wait until it has rendered. */
async function openApp(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  // Past the first-visit wizard (tests/welcome.spec.js covers it)
  await page.addInitScript(() => { if (!localStorage.getItem('scoutProgramBuilder.welcome')) localStorage.setItem('scoutProgramBuilder.welcome', 'done'); });
  await page.goto('/');
  await page.waitForFunction(() => typeof state === 'object' && document.querySelector('#fitStatus')?.textContent !== '—');
  await fontsLoaded(page);
  return errors;
}

/** Load every style of the page fonts first, so layout doesn't depend on download speed. */
async function fontsLoaded(page) {
  await page.evaluate(async () => {
    const faces = ['400', '600', '700', '800'].flatMap((w) => [`${w} 12px Nunito`, `italic ${w} 12px Nunito`, `${w} 12px Inter`]);
    await Promise.all(faces.map((f) => document.fonts.load(f).catch(() => null)));
    await document.fonts.ready;
    fit();
  });
}

/** Fill a program much like a real Cubs term. */
async function fillCubs(page) {
  await page.evaluate(() => {
    const acts = ['Night Walk', 'Knots and Pioneering', 'OAS Catchup and Investing', 'Acting Games and Skits',
      'Learning to Draw from Life', 'Compasses and Navigation', 'Navigation Around Town', 'Games at the Block', 'Gingerbread Camps'];
    state.branding.groupName = '1st Example Scout Group';
    state.branding.leaders = [{ name: 'Plover', phone: '0400 000 001' }, { name: 'Baloo', phone: '0400 000 002' }, { name: 'Misia', phone: '0400 000 003' }];
    state.rows.forEach((r, i) => {
      r.activity = acts[i] || 'Activity';
      r.description = 'Walk with Baloo to a nearby park and back again.';
      r.challenge = ['outdoors', 'creative', 'community', 'personal'][i % 4];
      r.category = i % 2 ? 'hall' : 'out';
    });
    renderAll();
  });
}

/** Number of pages in a PDF buffer. */
function pdfPages(buf) {
  return (buf.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) || []).length;
}

/** Width and height (points) of the first page of a PDF buffer. */
function pdfPageSize(buf) {
  const m = /\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(buf.toString('latin1'));
  return m ? [+m[3] - +m[1], +m[4] - +m[2]] : null;
}

/**
 * Types a date into a date field as a person does: day first, in the DD/MM/YYYY box that js/qs-date.js stands in for
 * the browser's own date field (which it hides). `iso` is the date as it's kept, '2027-02-27', or '' to clear it.
 */
async function fillDate(page, selector, iso) {
  const box = page.locator(selector).locator('xpath=preceding-sibling::span[contains(@class,"qs-date")][1]//input[contains(@class,"qs-date-text")]');
  await box.fill(iso ? iso.split('-').reverse().join('/') : '');
}

module.exports = { loadData, openApp, fontsLoaded, fillCubs, pdfPages, pdfPageSize, fillDate };
