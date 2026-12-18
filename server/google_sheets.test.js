const test = require('node:test');
const assert = require('node:assert/strict');
const { readFoodDatabase, readFishPartsDatabase } = require('./google_sheets');

const makeSheet = (rows) => ({
  rowCount: rows.length,
  getCell: (rowIndex, columnIndex) => ({
    value: rows[rowIndex]?.[columnIndex] ?? null,
  }),
});

test('reads food rows after the header and skips completely blank rows', () => {
  const sheet = makeSheet([
    ['Name', 'Size', 'Speed Modifier', 'Strength Modifier', 'Mutation Modifier', 'Flavor Text'],
    ['Seaweed', 2, 1, 0, -1, 'A crisp bite.'],
    [null, null, null, null, null, null],
    ['Pearl', 1, 0, 2, 1, 'Sweet and rare.'],
  ]);

  assert.deepEqual(readFoodDatabase(sheet), [
    {
      name: 'Seaweed',
      foodSize: 2,
      speedModifier: 1,
      strengthModifier: 0,
      mutationModifier: -1,
      flavorText: 'A crisp bite.',
    },
    {
      name: 'Pearl',
      foodSize: 1,
      speedModifier: 0,
      strengthModifier: 2,
      mutationModifier: 1,
      flavorText: 'Sweet and rare.',
    },
  ]);
});

test('validates Feeding 2 rows with the same schema and worksheet-specific errors', () => {
  const rows = [
    ['Name', 'Size', 'Speed Modifier', 'Strength Modifier', 'Mutation Modifier', 'Flavor Text'],
    ['Pearl', 1, 0, 2, 1, 'Sweet and rare.'],
  ];

  assert.deepEqual(readFoodDatabase(makeSheet(rows), 3), [{
    name: 'Pearl',
    foodSize: 1,
    speedModifier: 0,
    strengthModifier: 2,
    mutationModifier: 1,
    flavorText: 'Sweet and rare.',
  }]);
  assert.throws(() => readFoodDatabase(null, 3), /food worksheet at index 3/);
  assert.throws(() => readFoodDatabase(makeSheet([]), 3), /index 3 must contain a header row/);
});

test('rejects food rows that do not match the worksheet schema', () => {
  assert.throws(() => readFoodDatabase(makeSheet([
    ['Name', 'Size', 'Speed', 'Strength', 'Mutation', 'Flavor'],
    ['Seaweed', 2, 1.5, 0, 0, 'A crisp bite.'],
  ])), /Food row 2 must have integer food size and modifiers/);

  assert.throws(() => readFoodDatabase(makeSheet([
    ['Name', 'Size', 'Speed', 'Strength', 'Mutation', 'Flavor'],
    ['Seaweed', 2, 1, 0, 0, 42],
  ])), /Food row 2 must have flavor text as a string/);
});

test('requires a food worksheet and its header row', () => {
  assert.throws(() => readFoodDatabase(null), /food worksheet at index 2/);
  assert.throws(() => readFoodDatabase(makeSheet([])), /must contain a header row/);
});

test('reads fish-parts rows, trims names, and skips fully blank rows', () => {
  const sheet = makeSheet([
    ['Part', 'Default', 'Minimum Mutation Score', 'Mutation Weight', 'Min Change', 'Max Change'],
    [' fin ', 2, 5, 1.5, 1, 3],
    [null, null, null, null, null, null],
    ['gill', 4, 10, 0, 0, 2],
  ]);

  assert.deepEqual(readFishPartsDatabase(sheet), [
    {
      part: 'fin',
      defaultCount: 2,
      minimumMutationScore: 5,
      mutationWeight: 1.5,
      minChange: 1,
      maxChange: 3,
    },
    {
      part: 'gill',
      defaultCount: 4,
      minimumMutationScore: 10,
      mutationWeight: 0,
      minChange: 0,
      maxChange: 2,
    },
  ]);
});

test('validates fish-parts worksheet presence, header, and unique part names', () => {
  assert.throws(() => readFishPartsDatabase(null), /fish-parts worksheet at index 1/);
  assert.throws(() => readFishPartsDatabase(makeSheet([])), /index 1 must contain a header row/);
  assert.throws(() => readFishPartsDatabase(makeSheet([
    ['Part', 'Default', 'Minimum Mutation Score', 'Mutation Weight', 'Min Change', 'Max Change'],
    ['Fin', 1, 0, 1, 1, 2],
    [' fin ', 2, 0, 1, 1, 2],
  ])), /row 3 duplicates part "fin"/);
});

test('rejects invalid fish-parts counts, thresholds, weights, and change bounds', () => {
  const headers = ['Part', 'Default', 'Minimum Mutation Score', 'Mutation Weight', 'Min Change', 'Max Change'];
  for (const invalidRow of [
    ['Fin', -1, 0, 1, 1, 2],
    ['Fin', 1, -1, 1, 1, 2],
    ['Fin', 1, 0, -0.5, 1, 2],
    ['Fin', 1, 0, Number.NaN, 1, 2],
    ['Fin', 1, 0, 1, 2, 1],
    ['Fin', 1, 0, 1, 0, 2 ** 48],
  ]) {
    assert.throws(
      () => readFishPartsDatabase(makeSheet([headers, invalidRow])),
      /Fish-parts row 2/,
    );
  }
});
