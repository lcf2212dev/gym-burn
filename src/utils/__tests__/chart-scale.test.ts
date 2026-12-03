import { chartScale } from '../chart-scale';

describe('chartScale', () => {
  it('cobre os valores com folga, justa neles, com as linhas de grade em passos redondos', () => {
    // 2,7 kg de variação: folga de 12% de cada lado, e as linhas nos quilos inteiros de dentro.
    const scale = chartScale([84.2, 86.9], 2);
    expect(scale).toEqual({ lo: 83.876, hi: 87.224, ticks: [84, 85, 86, 87] });
    // A faixa não estica até um múltiplo redondo: 2,1 kg de variação não viram um eixo de 10 kg.
    const month = chartScale([70.2, 72.3], 2);
    expect(month.hi - month.lo).toBeLessThan(3);
    expect(month.ticks).toEqual([70, 71, 72]);
  });

  it('um ruído pequeno não ocupa a altura toda: a faixa tem a amplitude mínima', () => {
    const scale = chartScale([70.1, 70.3, 70.2], 2);
    expect(scale.hi - scale.lo).toBeGreaterThanOrEqual(2);
    expect(scale.lo).toBeLessThan(70.1);
    expect(scale.hi).toBeGreaterThan(70.3);
  });

  it('um valor só fica no meio de uma faixa de amplitude mínima', () => {
    const scale = chartScale([31.4], 5);
    expect(scale.hi - scale.lo).toBeGreaterThanOrEqual(5);
    expect(scale.lo).toBeLessThan(31.4);
    expect(scale.hi).toBeGreaterThan(31.4);
  });

  it('não sai de uma escala fechada, como a nota de 0 a 100', () => {
    const low = chartScale([2, 4], 10, [0, 100]);
    expect(low.lo).toBe(0);
    expect(low.hi).toBeGreaterThanOrEqual(10);
    const high = chartScale([97, 99], 10, [0, 100]);
    expect(high.hi).toBe(100);
    expect(high.lo).toBeLessThanOrEqual(89);
    for (const t of [...low.ticks, ...high.ticks]) {
      expect(t).toBeGreaterThanOrEqual(0);
      expect(t).toBeLessThanOrEqual(100);
    }
  });

  it('as linhas não carregam resíduo de ponto flutuante', () => {
    for (const values of [[0.31, 0.37], [27.3, 28.1], [1203, 1260]]) {
      const { ticks } = chartScale(values, Math.max(0.05, (values[1] - values[0]) / 2));
      for (const t of ticks) expect(String(t)).toMatch(/^-?\d+(\.\d{1,2})?$/);
    }
  });

  it('em qualquer faixa, de 2 a 4 linhas, todas dentro dela', () => {
    for (let low = 0; low < 120; low += 3.7)
      for (const spread of [0, 1, 4.4, 9, 13, 27])
        for (const minSpan of [2, 5, 10]) {
          const { ticks, lo, hi } = chartScale([low, low + spread], minSpan);
          expect(ticks.length).toBeGreaterThanOrEqual(2);
          expect(ticks.length).toBeLessThanOrEqual(4);
          expect(lo).toBeLessThanOrEqual(low);
          expect(hi).toBeGreaterThanOrEqual(low + spread);
          for (const t of ticks) {
            expect(t).toBeGreaterThanOrEqual(lo);
            expect(t).toBeLessThanOrEqual(hi);
          }
        }
  });

  it('sem valores, uma faixa em volta do zero', () => {
    const { ticks } = chartScale([], 2);
    expect(ticks.length).toBeGreaterThanOrEqual(2);
  });
});
