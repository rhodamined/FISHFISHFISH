// ------------- IMPORT & CONFIG ------------- //

// google sheets
// https://theoephraim.github.io/node-google-spreadsheet/#/
const google_auth = require('./google_oauth');
const { GoogleSpreadsheet } = require('google-spreadsheet');

// .env variables
const dotenv = require('dotenv');
dotenv.config();
const FISH_SHEETID = process.env.FISH_SHEETID;

function readFoodDatabase(sheet, worksheetIndex = 2) {
  if (!sheet) {
    throw new Error(`The configured Google spreadsheet does not contain a food worksheet at index ${worksheetIndex}.`);
  }

  if (sheet.rowCount < 1) {
    throw new Error(`The food worksheet at index ${worksheetIndex} must contain a header row.`);
  }

  const rows = [];
  for (let rowIndex = 1; rowIndex < sheet.rowCount; rowIndex += 1) {
    const values = Array.from({ length: 6 }, (_, columnIndex) => (
      sheet.getCell(rowIndex, columnIndex).value
    ));
    if (values.every((value) => value === null || value === undefined || value === '')) continue;

    const [name, foodSize, speedModifier, strengthModifier, mutationModifier, flavorText] = values;
    const rowNumber = rowIndex + 1;
    if (typeof name !== 'string' || name.trim() === '') {
      throw new Error(`Food row ${rowNumber} must have a non-empty name.`);
    }
    if (![foodSize, speedModifier, strengthModifier, mutationModifier]
      .every(Number.isInteger)) {
      throw new Error(`Food row ${rowNumber} must have integer food size and modifiers.`);
    }
    if (typeof flavorText !== 'string') {
      throw new Error(`Food row ${rowNumber} must have flavor text as a string.`);
    }

    rows.push({
      name: name.trim(),
      foodSize,
      speedModifier,
      strengthModifier,
      mutationModifier,
      flavorText,
    });
  }

  return rows;
}

function readFishPartsDatabase(sheet, worksheetIndex = 1) {
  if (!sheet) {
    throw new Error(`The configured Google spreadsheet does not contain a fish-parts worksheet at index ${worksheetIndex}.`);
  }

  if (sheet.rowCount < 1) {
    throw new Error(`The fish-parts worksheet at index ${worksheetIndex} must contain a header row.`);
  }

  const rows = [];
  const seenParts = new Set();
  for (let rowIndex = 1; rowIndex < sheet.rowCount; rowIndex += 1) {
    const values = Array.from({ length: 6 }, (_, columnIndex) => (
      sheet.getCell(rowIndex, columnIndex).value
    ));
    if (values.every((value) => value === null || value === undefined || value === '')) continue;

    const [partValue, defaultCount, minimumMutationScore, mutationWeight, minChange, maxChange] = values;
    const rowNumber = rowIndex + 1;
    if (typeof partValue !== 'string' || partValue.trim() === '') {
      throw new Error(`Fish-parts row ${rowNumber} must have a non-empty part name.`);
    }
    const part = partValue.trim();
    const partKey = part.toLowerCase();
    if (seenParts.has(partKey)) {
      throw new Error(`Fish-parts row ${rowNumber} duplicates part "${part}".`);
    }
    if (!Number.isSafeInteger(defaultCount) || defaultCount < 0) {
      throw new Error(`Fish-parts row ${rowNumber} must have a non-negative integer default count.`);
    }
    if (!Number.isSafeInteger(minimumMutationScore) || minimumMutationScore < 0) {
      throw new Error(`Fish-parts row ${rowNumber} must have a non-negative integer minimum mutation score.`);
    }
    if (typeof mutationWeight !== 'number'
      || !Number.isFinite(mutationWeight)
      || mutationWeight < 0) {
      throw new Error(`Fish-parts row ${rowNumber} must have a non-negative finite mutation weight.`);
    }
    if (!Number.isSafeInteger(minChange)
      || !Number.isSafeInteger(maxChange)
      || minChange < 0
      || maxChange < minChange
      || maxChange >= 2 ** 48) {
      throw new Error(`Fish-parts row ${rowNumber} must have valid non-negative integer change bounds.`);
    }

    seenParts.add(partKey);
    rows.push({
      part,
      defaultCount,
      minimumMutationScore,
      mutationWeight,
      minChange,
      maxChange,
    });
  }

  return rows;
}

// Load player IDs, fish parts, and both food databases from indexes 0-3.
async function readGameDataFromGSheet({ includeFishParts = true } = {}) {
  if (!FISH_SHEETID) {
    throw new Error('FISH_SHEETID must be configured before reading game data from Google Sheets.');
  }

  const serviceAccountAuth = await google_auth.getAccessTokenFromImpersonatedCredentials();
  const doc = new GoogleSpreadsheet(FISH_SHEETID, serviceAccountAuth); // pass in the access token

  await doc.loadInfo(); // loads document properties and worksheets

  // Sheet index 0 is CODES: Player IDs and associated color hex codes.
  const sheet = doc.sheetsByIndex[0];
  if (!sheet) {
    throw new Error('The configured Google spreadsheet does not contain a worksheet.');
  }

  await sheet.loadCells(`B2:C${sheet.rowCount}`);
  const players = Array.from({ length: Math.max(0, sheet.rowCount - 1) }, (_, index) => {
    const row = index + 1;
    const playerIdCell = sheet.getCell(row, 1);
    const colorCell = sheet.getCell(row, 2);
    const playerIdValue = playerIdCell.formattedValue ?? playerIdCell.value;
    const colorValue = colorCell.formattedValue ?? colorCell.value;
    const playerId = typeof playerIdValue === 'string' || typeof playerIdValue === 'number'
      ? String(playerIdValue).trim()
      : '';
    const color = typeof colorValue === 'string' ? colorValue.trim() : '';

    return playerId ? { playerId, color: color || null } : null;
  }).filter(Boolean);

  const fishPartsSheet = includeFishParts ? doc.sheetsByIndex[1] : null;
  if (includeFishParts && !fishPartsSheet) {
    throw new Error('The configured Google spreadsheet does not contain a fish-parts worksheet at index 1.');
  }
  const foodSheet = doc.sheetsByIndex[2];
  if (!foodSheet) {
    throw new Error('The configured Google spreadsheet does not contain a food worksheet at index 2.');
  }
  const feedingTwoSheet = doc.sheetsByIndex[3];
  if (!feedingTwoSheet) {
    throw new Error('The configured Google spreadsheet does not contain a food worksheet at index 3.');
  }
  if (fishPartsSheet) {
    await fishPartsSheet.loadCells(`A2:F${fishPartsSheet.rowCount}`);
  }
  await foodSheet.loadCells(`A2:F${foodSheet.rowCount}`);
  await feedingTwoSheet.loadCells(`A2:F${feedingTwoSheet.rowCount}`);

  return {
    players,
    fishPartsDatabase: fishPartsSheet ? readFishPartsDatabase(fishPartsSheet, 1) : [],
    foodDatabase: readFoodDatabase(foodSheet, 2),
    feedingTwoFoodDatabase: readFoodDatabase(feedingTwoSheet, 3),
  };
}


// Persist the current fish rows to the first worksheet in the configured sheet.
async function writeStateToGSheet(state) {
  if (!FISH_SHEETID) {
    throw new Error('FISH_SHEETID must be configured before writing game state to Google Sheets.');
  }

  const serviceAccountAuth = await google_auth.getAccessTokenFromImpersonatedCredentials();
  const doc = new GoogleSpreadsheet(FISH_SHEETID, serviceAccountAuth); // pass in the access token

  await doc.loadInfo(); // loads document properties and worksheets
  const sheet = doc.sheetsByIndex[0]; // or use `doc.sheetsById[id]` or `doc.sheetsByTitle[title]`

  await sheet.loadCells('A1:E10'); // loads range of cells into local cache - DOES NOT RETURN THE CELLS
  // console.log(sheet.cellStats); // total cells, loaded, how many non-empty
  
  // // example
  // const a1 = sheet.getCell(0, 0); // access cells using a zero-based index
  // const c6 = sheet.getCellByA1('C6'); // or A1 style notation
  
  for (let i = 0; i < state.length; i++) {
      const fish = state[i];
      const row = i + 1;

      if (!fish) continue;

      const fishCell = sheet.getCell(row, 0);
      const statusCell = sheet.getCell(row, 1);
      const sizeCell = sheet.getCell(row, 2);
      const locationCell = sheet.getCell(row, 3);

      fishCell.value = fish.fish;
      statusCell.value = fish.status;
      sizeCell.value = fish.size;
      locationCell.value = fish.location;
    }

  // // access everything about the cell
  // console.log(a1.value);
  // console.log(a1.formula);
  // console.log(a1.formattedValue);

  // // update the cell contents and formatting
  // a1.value = 123.456;
  // c6.formula = '=A1';
  // a1.textFormat = { bold: true };
  // c6.note = 'This is a note!';
  await sheet.saveUpdatedCells(); // save all updates in one call
}

module.exports = {
  readGameDataFromGSheet,
  readFoodDatabase,
  readFishPartsDatabase,
  writeStateToGSheet,
};