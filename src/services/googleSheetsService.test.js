const mockGet = jest.fn();
const mockBatchUpdate = jest.fn();
const mockClear = jest.fn();
const mockUpdate = jest.fn();

jest.mock('googleapis', () => ({
  google: {
    auth: {
      GoogleAuth: jest.fn().mockImplementation(() => ({
        getClient: jest.fn().mockResolvedValue({})
      }))
    },
    sheets: jest.fn(() => ({
      spreadsheets: {
        values: {
          get: mockGet,
          batchUpdate: mockBatchUpdate,
          clear: mockClear,
          update: mockUpdate
        }
      }
    }))
  }
}));

const { updateSheet, assertNoDuplicatedIds } = require('./googleSheetsService');

const header = ['Classificação', 'Data', 'Descrição', 'Valor', 'Categoria', 'Dono', 'Banco', 'Conta', 'Recorrente', 'IdParcela'];
const row = (id) => ['Saída', '2026/8/23', 'LOJAS RIACHUELO', '63.04', 'Vestuário', 'Ciro', 'Nubank', 'Crédito', 'Não', id];

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockBatchUpdate.mockResolvedValue({ data: { totalUpdatedCells: 20 } });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('assertNoDuplicatedIds', () => {
  test('aceita lote com IDs únicos (compra repetida com IDs distintos)', () => {
    expect(() => assertNoDuplicatedIds([header, row('tx-1'), row('tx-2')])).not.toThrow();
  });

  test('aborta com Id repetido no lote', () => {
    expect(() => assertNoDuplicatedIds([header, row('tx-1'), row('tx-1')]))
      .toThrow(/Id repetido no lote/);
  });
});

describe('updateSheet', () => {
  test('escreve a HOM numa chamada só (batchUpdate), sem clear/update separados', async () => {
    mockGet.mockResolvedValue({ data: { values: [header, row('old-1'), row('old-2'), row('old-3')] } });

    await updateSheet('sheet-id', 'Homologação', [header, row('tx-1')]);

    expect(mockClear).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockBatchUpdate).toHaveBeenCalledTimes(1);

    const { resource } = mockBatchUpdate.mock.calls[0][0];
    expect(resource.valueInputOption).toBe('USER_ENTERED');
    // Conteúdo novo em A1 + limpeza das 2 linhas excedentes, no mesmo request.
    expect(resource.data).toHaveLength(2);
    expect(resource.data[0].range).toBe('Homologação!A1');
    expect(resource.data[0].values).toEqual([header, row('tx-1')]);
    expect(resource.data[1].range).toBe('Homologação!A3');
    expect(resource.data[1].values).toHaveLength(2);
    expect(resource.data[1].values[0].every(v => v === '')).toBe(true);
  });

  test('sem linhas excedentes, manda só o conteúdo novo', async () => {
    mockGet.mockResolvedValue({ data: { values: [header] } });

    await updateSheet('sheet-id', 'Homologação', [header, row('tx-1'), row('tx-2')]);

    const { resource } = mockBatchUpdate.mock.calls[0][0];
    expect(resource.data).toHaveLength(1);
  });

  test('Id repetido aborta antes de qualquer chamada de escrita', async () => {
    await expect(updateSheet('sheet-id', 'Homologação', [header, row('tx-1'), row('tx-1')]))
      .rejects.toThrow(/Id repetido no lote/);
    expect(mockGet).not.toHaveBeenCalled();
    expect(mockBatchUpdate).not.toHaveBeenCalled();
  });
});
