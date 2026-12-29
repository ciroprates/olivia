const { google } = require('googleapis');

const SCOPES = ['https://www.googleapis.com/auth/spreadsheets'];

// Coluna do Id da transação na HOM (J, índice 9) — ver getTransactionRow.
const ID_COLUMN_INDEX = 9;

async function getAuthClient() {
    const auth = new google.auth.GoogleAuth({
        scopes: SCOPES,
    });
    return auth.getClient();
}

/**
 * Aborta se houver Id repetido no lote, antes de qualquer escrita.
 * A HOM é apagada e reescrita a cada Processamento; se o lote final tem
 * Id duplicado, algo falhou no dedupe e a HOM anterior deve ficar intacta.
 */
function assertNoDuplicatedIds(values) {
    const seen = new Set();
    const duplicated = new Set();
    // Linha 0 é o cabeçalho.
    for (const row of values.slice(1)) {
        const id = row && row[ID_COLUMN_INDEX];
        if (!id) continue;
        if (seen.has(id)) duplicated.add(id);
        seen.add(id);
    }
    if (duplicated.size > 0) {
        throw new Error(`Id repetido no lote, gravação da HOM abortada: ${[...duplicated].join(', ')}`);
    }
}

/**
 * Updates a Google Sheet tab specifically "homologação" (or provided sheetName)
 * @param {string} spreadsheetId
 * @param {string} sheetName
 * @param {Array<Array<string>>} values
 *
 * A escrita é feita numa chamada só (values.batchUpdate): o conteúdo novo
 * e a limpeza das linhas/colunas excedentes do conteúdo anterior vão no
 * mesmo request. Antes eram clear + update em duas chamadas — uma falha
 * ou execução concorrente entre elas deixava a HOM vazia ou misturada.
 */
async function updateSheet(spreadsheetId, sheetName, values) {
    assertNoDuplicatedIds(values);

    try {
        const auth = await getAuthClient();
        const sheets = google.sheets({ version: 'v4', auth });

        // Lê a extensão atual só para saber o que precisa ser limpo
        // (leitura; a escrita continua sendo uma chamada só).
        const current = await sheets.spreadsheets.values.get({
            spreadsheetId,
            range: sheetName,
        });
        const currentValues = current.data.values || [];
        const currentRows = currentValues.length;
        const currentCols = currentValues.reduce((max, row) => Math.max(max, row.length), 0);

        const newRows = values.length;
        const newCols = values.reduce((max, row) => Math.max(max, row.length), 0);

        const data = [{
            range: `${sheetName}!A1`,
            values,
        }];

        // Limpa linhas que sobraram do conteúdo anterior.
        if (currentRows > newRows) {
            const blankRow = Array(Math.max(currentCols, newCols)).fill('');
            data.push({
                range: `${sheetName}!A${newRows + 1}`,
                values: Array(currentRows - newRows).fill(blankRow),
            });
        }

        // Limpa colunas excedentes nas linhas que permanecem.
        if (currentCols > newCols && newRows > 0) {
            const startCol = String.fromCharCode(65 + newCols);
            data.push({
                range: `${sheetName}!${startCol}1`,
                values: Array(newRows).fill(Array(currentCols - newCols).fill('')),
            });
        }

        const result = await sheets.spreadsheets.values.batchUpdate({
            spreadsheetId,
            resource: {
                valueInputOption: 'USER_ENTERED',
                data,
            },
        });

        console.log(`${result.data.totalUpdatedCells} cells updated in ${sheetName}.`);
    } catch (err) {
        console.error('Error updating Google Sheet:', err);
        throw err;
    }
}

module.exports = { updateSheet, assertNoDuplicatedIds };
