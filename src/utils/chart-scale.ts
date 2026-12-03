/**
 * A faixa do eixo vertical de um gráfico de linha e as linhas de grade dela.
 *
 * A faixa cobre os valores com uma folga de cada lado e nunca é menor que
 * `minSpan`: sem isso, um ruído de meio quilo ou de 2 pontos de nota ocupa a
 * altura toda e parece uma montanha. Ela fica justa nos valores: as linhas de
 * grade é que caem em múltiplos de um passo "redondo" (1, 2, 2,5 ou 5 vezes
 * uma potência de 10) dentro dela, de 2 a 4 linhas. Esticar a faixa até os
 * múltiplos das pontas achatava a curva: 2 kg de variação num mês viravam um
 * risco num eixo de 10 kg.
 */
export type ChartScale = { lo: number; hi: number; ticks: number[] };

/** Folga acima e abaixo dos valores, como fração da faixa. */
const PADDING = 0.12;
const MAX_TICKS = 4;

/**
 * Os passos redondos a tentar, do menor ao maior. Cada um é no máximo o dobro
 * do anterior: quando um passo dá linhas demais (5 ou mais, a faixa tem 4
 * passos ou mais), o seguinte ainda cabe 2 vezes nela e dá pelo menos 2 linhas.
 */
function steps(span: number) {
  const power = 10 ** Math.floor(Math.log10(span / MAX_TICKS));
  return [1, 2, 2.5, 5, 10, 20, 25, 50].map((m) => m * power);
}

/** Tira o resíduo de ponto flutuante dos múltiplos de um passo como 0,1 ou 2,5. */
const clean = (n: number) => Math.round(n * 1e6) / 1e6;

export function chartScale(
  values: readonly number[],
  minSpan: number,
  bounds: readonly [number, number] = [-Infinity, Infinity],
): ChartScale {
  const finite = values.filter(Number.isFinite);
  const low = finite.length ? Math.min(...finite) : 0;
  const high = finite.length ? Math.max(...finite) : 0;
  const span = Math.max(high - low, minSpan);
  const middle = (low + high) / 2;
  const padded = span * (1 + 2 * PADDING);
  let lo = middle - padded / 2;
  let hi = middle + padded / 2;
  // Na borda de uma escala fechada (a nota vai de 0 a 100), a faixa escorrega para dentro.
  if (lo < bounds[0]) [lo, hi] = [bounds[0], Math.min(bounds[1], bounds[0] + padded)];
  if (hi > bounds[1]) [lo, hi] = [Math.max(bounds[0], bounds[1] - padded), bounds[1]];
  for (const step of steps(hi - lo)) {
    const first = Math.ceil(clean(lo / step)) * step;
    const last = Math.floor(clean(hi / step)) * step;
    const count = Math.round((last - first) / step) + 1;
    if (count <= MAX_TICKS) {
      const ticks = Array.from({ length: count }, (_, i) => clean(first + i * step));
      return { lo: clean(lo), hi: clean(hi), ticks };
    }
  }
  // Não chega aqui: o maior passo é mais que a faixa inteira.
  return { lo, hi, ticks: [lo, hi] };
}
