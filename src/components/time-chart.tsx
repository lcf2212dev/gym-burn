import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Path } from 'react-native-svg';

import { Colors, NumeralType, withAlpha } from '@/constants/theme';
import { chartScale } from '@/utils/chart-scale';
import { formatDayMonth } from '@/utils/format';
import { inWindow, lastBefore } from '@/workouts/evolution';

/** Um ponto do gráfico. `hollow` é uma medida fraca: aparece vazada e fica fora da linha. */
export type ChartPoint = { at: number; value: number; hollow?: boolean };

const HEIGHT = 150;
/** Faixa à esquerda para os rótulos das linhas de grade. */
const GUTTER = 36;
/** Folga à direita: o ponto de hoje cai na borda e precisa caber inteiro, com o halo. */
const RIGHT = 9;
/** Folga em cima para o rótulo do último ponto, e embaixo para as datas das pontas. */
const TOP = 28;
/** Onde começa o fio que liga o valor escrito ao último ponto: logo abaixo do texto. */
const LEADER_TOP = 20;
const BOTTOM = 20;
const DOT = 3.5;
const LABEL_WIDTH = 64;

/**
 * Uma grandeza ao longo do tempo, numa janela `[from, to]`: o eixo horizontal
 * é proporcional ao tempo, com as datas das pontas, e o vertical tem faixa
 * automática (veja `chartScale`). A linha liga os pontos cheios na ordem; os
 * vazados ficam soltos. O último ponto cheio leva o valor escrito, em cima. Sem ponto
 * na janela, vai uma frase no lugar, com o último valor de antes dela, se
 * houver. A largura é a do espaço que o gráfico recebe.
 */
export function TimeChart({
  points,
  from,
  to,
  color,
  format,
  minSpan,
  bounds,
  label,
  unit = '',
  empty,
}: {
  /** Todos os pontos, de qualquer data: o gráfico recorta a janela. */
  points: readonly ChartPoint[];
  from: number;
  to: number;
  color: string;
  /** O valor como texto, sem a unidade: rótulos da grade e do último ponto. */
  format: (value: number) => string;
  /** A menor amplitude do eixo vertical, para ruído pequeno não parecer montanha. */
  minSpan: number;
  /** Os limites da escala, se ela for fechada (a nota vai de 0 a 100). */
  bounds?: readonly [number, number];
  /** O nome do gráfico, para o leitor de tela. */
  label: string;
  /** A unidade, com o espaço na frente, para a frase sem pontos e o leitor de tela. */
  unit?: string;
  /** A frase quando não há ponto na janela. */
  empty: string;
}) {
  const [width, setWidth] = useState(0);
  const shown = [...inWindow(points, from, to)].sort((a, b) => a.at - b.at);
  if (!shown.length) {
    const before = lastBefore(points, from);
    return (
      <Text style={styles.empty}>
        {empty}
        {before
          ? ' Último registro: ' + format(before.value) + unit + ', em ' + formatDayMonth(before.at) + '.'
          : ''}
      </Text>
    );
  }
  const values = shown.map((p) => p.value);
  const scale = chartScale(values, minSpan, bounds);
  const plotWidth = Math.max(width - GUTTER - RIGHT, 1);
  const plotHeight = HEIGHT - TOP - BOTTOM;
  const x = (at: number) => GUTTER + ((Math.min(Math.max(at, from), to) - from) / (to - from)) * plotWidth;
  const y = (value: number) => TOP + (1 - (value - scale.lo) / (scale.hi - scale.lo)) * plotHeight;
  const filled = shown.filter((p) => !p.hollow);
  const hollow = shown.filter((p) => p.hollow);
  const line = filled.map((p, i) => `${i ? 'L' : 'M'} ${x(p.at).toFixed(1)} ${y(p.value).toFixed(1)}`).join(' ');
  const last = filled.at(-1);
  const foot = (TOP + plotHeight).toFixed(1);
  // A área sob a linha, até o pé do gráfico: um tom só da cor, para a linha ler de longe.
  const area =
    filled.length > 1
      ? `${line} L ${x(filled[filled.length - 1].at).toFixed(1)} ${foot} L ${x(filled[0].at).toFixed(1)} ${foot} Z`
      : '';
  const summary =
    label +
    ', de ' +
    formatDayMonth(from) +
    ' a ' +
    formatDayMonth(to) +
    ': ' +
    (shown.length === 1 ? '1 registro' : shown.length + ' registros') +
    ', de ' +
    format(Math.min(...values)) +
    ' a ' +
    format(Math.max(...values)) +
    unit +
    (last ? '; o último, ' + format(last.value) + unit + ', em ' + formatDayMonth(last.at) : '') +
    (hollow.length ? '; ' + hollow.length + ' aproximado' + (hollow.length > 1 ? 's' : '') : '') +
    '.';
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={summary}
      style={styles.box}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {width > 0 && (
        <>
          <Svg width={width} height={HEIGHT}>
            {scale.ticks.map((tick) => (
              <Line
                key={tick}
                x1={GUTTER}
                x2={width - RIGHT}
                y1={y(tick)}
                y2={y(tick)}
                stroke={Colors.dark.border}
                strokeWidth={1}
                strokeDasharray="3 4"
              />
            ))}
            {!!area && <Path d={area} fill={withAlpha(color, 0.08)} />}
            {filled.length > 1 && (
              <Path d={line} stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" fill="none" />
            )}
            {hollow.map((p, i) => (
              <Circle
                key={'h' + i}
                cx={x(p.at)}
                cy={y(p.value)}
                r={DOT}
                fill={Colors.dark.surfaceSunken}
                stroke={color}
                strokeOpacity={0.75}
                strokeWidth={1.5}
              />
            ))}
            {filled.map((p, i) => (
              <Circle key={'f' + i} cx={x(p.at)} cy={y(p.value)} r={DOT} fill={color} />
            ))}
            {last && <Circle cx={x(last.at)} cy={y(last.value)} r={DOT + 4} fill={withAlpha(color, 0.22)} />}
            {last && y(last.value) - DOT - 6 > LEADER_TOP && (
              <Line
                x1={x(last.at)}
                x2={x(last.at)}
                y1={LEADER_TOP}
                y2={y(last.value) - DOT - 6}
                stroke={withAlpha(color, 0.45)}
                strokeWidth={1}
                strokeDasharray="2 3"
              />
            )}
          </Svg>
          {scale.ticks.map((tick) => (
            <Text key={tick} style={[styles.tick, { top: y(tick) - 8 }]} numberOfLines={1}>
              {format(tick)}
            </Text>
          ))}
          {last && (
            // O valor fica na faixa de cima, fora da área dos pontos, ligado ao
            // ponto por um fio: junto dele, com os treinos da semana amontoados na
            // borda direita, o número caía em cima da linha e dos pontos vizinhos.
            <View
              pointerEvents="none"
              style={[
                styles.valueBox,
                { left: Math.min(Math.max(x(last.at) - LABEL_WIDTH / 2, GUTTER), width - LABEL_WIDTH) },
              ]}>
              <Text style={[styles.value, { color }]} numberOfLines={1}>
                {format(last.value)}
              </Text>
            </View>
          )}
          <Text style={[styles.date, { left: GUTTER }]}>{formatDayMonth(from)}</Text>
          <Text style={[styles.date, styles.dateEnd, { right: RIGHT }]}>{formatDayMonth(to)}</Text>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignSelf: 'stretch', height: HEIGHT },
  empty: { fontSize: 13, lineHeight: 19, color: Colors.dark.textSecondary },
  tick: {
    ...NumeralType,
    position: 'absolute',
    left: 0,
    width: GUTTER - 6,
    textAlign: 'right',
    fontSize: 12,
    lineHeight: 16,
    color: Colors.dark.textSecondary,
  },
  valueBox: { position: 'absolute', top: 0, width: LABEL_WIDTH, alignItems: 'center' },
  value: { ...NumeralType, fontSize: 15, lineHeight: 18 },
  date: {
    ...NumeralType,
    position: 'absolute',
    bottom: 0,
    fontSize: 12,
    lineHeight: 16,
    color: Colors.dark.textSecondary,
  },
  dateEnd: { textAlign: 'right' },
});
