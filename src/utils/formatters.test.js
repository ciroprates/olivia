const { formatDate } = require('./formatters');

function tx(date, installmentNumber, totalInstallments = 12) {
  return {
    date,
    creditCardMetadata: { installmentNumber, totalInstallments }
  };
}

describe('formatDate', () => {
  test('sem parcela, mantém a data', () => {
    expect(formatDate({ date: '2026-07-31T12:00:00' })).toBe('2026/7/31');
  });

  test('parcela 1 mantém a data original', () => {
    expect(formatDate(tx('2026-07-31T12:00:00', 1))).toBe('2026/7/31');
  });

  test('clamp: 31/07 + 2 meses vira 30/09, não 31/09', () => {
    expect(formatDate(tx('2026-07-31T12:00:00', 3))).toBe('2026/9/30');
  });

  test('clamp: 31/08/2026 + 6 meses vira 28/02/2027, não 29/02/2027', () => {
    expect(formatDate(tx('2026-08-31T12:00:00', 7))).toBe('2027/2/28');
  });

  test('ano bissexto: 31/08/2027 + 6 meses vira 29/02/2028', () => {
    expect(formatDate(tx('2027-08-31T12:00:00', 7))).toBe('2028/2/29');
  });

  test('31/01 + 1 mês vira 28/02 em ano não bissexto', () => {
    expect(formatDate(tx('2026-01-31T12:00:00', 2))).toBe('2026/2/28');
  });

  test('dia válido no mês de destino é preservado', () => {
    expect(formatDate(tx('2026-07-15T12:00:00', 3))).toBe('2026/9/15');
    expect(formatDate(tx('2026-07-30T12:00:00', 2))).toBe('2026/8/30');
  });

  test('parcelamento com mais de 12 meses avança mais de um ano', () => {
    expect(formatDate(tx('2026-07-31T12:00:00', 15, 24))).toBe('2027/9/30');
    expect(formatDate(tx('2026-01-31T12:00:00', 25, 36))).toBe('2028/1/31');
  });

  test('virada de ano simples', () => {
    expect(formatDate(tx('2026-12-15T12:00:00', 2))).toBe('2027/1/15');
  });
});
