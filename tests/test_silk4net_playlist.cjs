const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

const window = {};
vm.runInNewContext(readFileSync('frontend/silk4net-playlist.js', 'utf8'), { window });
const { validateSelection, buildPlaylist } = window.Silk4NetPlaylist;
const validate = (entries) => JSON.parse(JSON.stringify(validateSelection(
  entries.map(([testCaseId, automationScriptName]) => ({ testCaseId, automationScriptName })),
)));

test('valid Silk4Net methods are trimmed, deduplicated and kept in selection order', () => {
  assert.deepEqual(validate([[32055, ' VSTS32055 '], [32054, 'VSTS32054'], [32055, 'VSTS32055'],
    [32056, 'VSTS32056']]), {
    methods: ['VSTS32055', 'VSTS32054', 'VSTS32056'], exclusions: [],
  });
});

test('a missing, malformed or mismatched Silk4Net script name has its own exclusion reason', () => {
  assert.deepEqual(validate([[32055, 'VSTS32055'], [32054, ' '], [32053, 'VSTSABC'],
    [32052, 'VSTS32054'], [32052, 'VSTS32054']]), {
    methods: ['VSTS32055'],
    exclusions: [
      ['32054', 'Automation Script Name is missing.'],
      ['32053', 'Automation Script Name must use VSTS followed by digits.'],
      ['32052', 'Automation Script Name does not match the Test Case ID.'],
    ],
  });
  for (const script of ['vsts32055', 'VSTS３２０５５', 'VSTS 32055', 'ProductTest32055']) {
    assert.deepEqual(validate([[32055, script]]).methods, []);
  }
});

test('empty and all-invalid selections cannot produce an empty playlist', () => {
  for (const rows of [[], [[32055, undefined], [32054, 'VSTS32055']]]) {
    const { methods } = validate(rows);
    assert.deepEqual(methods, []);
    assert.throws(() => buildPlaylist(methods), /No valid Silk4Net test cases selected/);
  }
});
