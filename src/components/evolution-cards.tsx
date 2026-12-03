import { useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { Card } from '@/components/card';
import { IconKicker } from '@/components/kit';
import { TimeChart } from '@/components/time-chart';
import { UiButton } from '@/components/ui-button';
import { Colors, Neon, NumeralType, neonGlow, withAlpha } from '@/constants/theme';
import { formatDayMonth, formatDecimal, formatSigned, formatTrimmed } from '@/utils/format';
import { inWindow, periodChange, type WeightEntry } from '@/workouts/evolution';
import type { Fitness } from '@/workouts/fitness';
import type { Sex } from '@/workouts/model';

/** A cor de cada cartão é a da sua linha no gráfico. */
export const FitnessColor = Neon.mint;
export const WeightColor = Neon.amber;

const VO2_UNIT = ' ml/kg/min';
const vo2Text = (value: number) => formatDecimal(value, 1);

/**
 * A condição aeróbica: a nota de 0 a 100 (ou o VO₂máx, sem o sexo no perfil)
 * em destaque, o gráfico dela no período e com quem ela compara. O destaque
 * não depende do período: é a mediana dos últimos treinos firmes.
 */
export function FitnessCard({
  fit,
  sex,
  from,
  to,
  onProfile,
}: {
  fit: Fitness;
  sex: Sex | undefined;
  from: number;
  to: number;
  /** Abre o Perfil, para informar o sexo. */
  onProfile: () => void;
}) {
  const kicker = (
    <IconKicker icon="activity" color={FitnessColor}>
      Condição aeróbica
    </IconKicker>
  );
  if (fit.missingRest)
    return (
      <Card accent={FitnessColor} style={local.card}>
        {kicker}
        <Text style={local.note}>
          A estimativa aparece depois do primeiro treino com a FC de repouso medida.
        </Text>
      </Card>
    );
  const scored = !!sex;
  const { current } = fit;
  // Sem o sexo não há nota: o gráfico e o destaque ficam no VO₂máx.
  const points = fit.points.map((p) => ({ at: p.at, value: p.score ?? p.vo2max, hollow: p.approximate }));
  const shown = inWindow(points, from, to);
  const change = periodChange(shown.filter((p) => !p.hollow).map((p) => p.value));
  const article = sex === 'F' ? 'das' : 'dos';
  // A data vai junto: sem treino firme recente, o número em destaque é de semanas atrás.
  const basis = !current
    ? ''
    : current.sessions === 1
      ? (current.approximate ? 'Estimativa do último treino' : 'Estimativa do último treino firme') +
        ', de ' +
        formatDayMonth(current.at)
      : 'Mediana dos últimos ' + current.sessions + ' treinos, até ' + formatDayMonth(current.at);
  return (
    <Card accent={FitnessColor} style={local.card}>
      {kicker}
      {current ? (
        <View style={local.head}>
          <View
            style={local.big}
            accessible
            accessibilityLabel={
              scored && current.score !== null
                ? 'Nota ' + current.score + ' de 100'
                : 'VO₂máx ' + vo2Text(current.vo2max) + VO2_UNIT
            }>
            <Text style={[local.number, { color: FitnessColor }, neonGlow(FitnessColor, 18, 0.35)]}>
              {scored && current.score !== null ? String(current.score) : vo2Text(current.vo2max)}
            </Text>
            <Text style={local.unit}>{scored && current.score !== null ? '/100' : VO2_UNIT.trim()}</Text>
          </View>
          <View style={local.side}>
            {scored && <Text style={local.sideText}>VO₂máx ~{vo2Text(current.vo2max) + VO2_UNIT}</Text>}
            {change !== null && (
              <Text style={local.sideText}>
                {Math.abs(change) < (scored ? 0.5 : 0.05)
                  ? 'Sem variação'
                  : scored
                    ? formatSigned(change, 0) + (Math.abs(change) === 1 ? ' ponto' : ' pontos')
                    : formatSigned(change, 1) + VO2_UNIT}{' '}
                no período
              </Text>
            )}
          </View>
        </View>
      ) : (
        <Text style={local.note}>
          Ainda sem estimativa: ela sai de um treino com esforço que tire a FC bem acima do repouso,
          com leitura de BPM.
        </Text>
      )}
      {!!current && (
        <TimeChart
          points={points}
          from={from}
          to={to}
          color={FitnessColor}
          format={(v) => formatTrimmed(v, 1)}
          minSpan={scored ? 10 : 5}
          bounds={scored ? [0, 100] : undefined}
          label={scored ? 'Nota de condição aeróbica' : 'VO₂máx estimado'}
          unit={scored ? '' : VO2_UNIT}
          empty="Nenhum treino com estimativa neste período."
        />
      )}
      {shown.some((p) => p.hollow) && (
        <View style={local.legend}>
          <View style={[local.hollow, { borderColor: FitnessColor }]} />
          <Text style={local.legendText}>
            Estimativa aproximada: tiros, trote leve, esforço leve, treino livre ou leitura pelo sensor de mão.
          </Text>
        </View>
      )}
      {!!current && (
        <Text style={local.note}>
          {basis}
          {scored && fit.reference ? ' · 50 = mediana ' + article + ' ' + fit.reference : ''}
          {current.approximate ? '. Por enquanto, aproximada: nenhum treino ainda deu uma conta firme.' : ''}
        </Text>
      )}
      {!scored && (
        <Pressable accessibilityRole="link" onPress={onProfile} hitSlop={6} style={local.link}>
          <Text style={local.linkText}>Informe o sexo no Perfil para ver a nota de 0 a 100 ›</Text>
        </Pressable>
      )}
    </Card>
  );
}

/**
 * O peso: a última pesagem em destaque, a variação no período, o gráfico e o
 * campo para registrar o peso de hoje. `onSave` devolve o erro a mostrar, ou
 * `null` quando gravou.
 */
export function WeightCard({
  weights,
  profileKg,
  from,
  to,
  onSave,
}: {
  weights: readonly WeightEntry[];
  /** O peso do perfil: o destaque antes da primeira pesagem. */
  profileKg: number;
  from: number;
  to: number;
  onSave: (text: string) => string | null;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const last = weights.at(-1);
  const kg = last?.kg ?? profileKg;
  const change = periodChange(inWindow(weights, from, to).map((w) => w.kg));
  function save() {
    const problem = onSave(text);
    if (problem) {
      setError(problem);
      return;
    }
    setOpen(false);
    setText('');
    setError('');
    Keyboard.dismiss();
  }
  function cancel() {
    setOpen(false);
    setText('');
    setError('');
    Keyboard.dismiss();
  }
  return (
    <Card accent={WeightColor} style={local.card}>
      <IconKicker icon="scale" color={WeightColor}>
        Peso
      </IconKicker>
      <View style={local.head}>
        <View style={local.big} accessible accessibilityLabel={'Peso: ' + formatDecimal(kg, 1) + ' kg'}>
          <Text style={[local.number, { color: WeightColor }, neonGlow(WeightColor, 18, 0.35)]}>
            {formatDecimal(kg, 1)}
          </Text>
          <Text style={local.unit}>kg</Text>
        </View>
        <View style={local.side}>
          <Text style={local.sideText}>{last ? 'em ' + formatDayMonth(last.at) : 'do perfil'}</Text>
          {change !== null && (
            <Text style={local.sideText}>
              {Math.abs(change) < 0.05 ? 'Sem variação' : formatSigned(change, 1) + ' kg'} no período
            </Text>
          )}
        </View>
      </View>
      <TimeChart
        points={weights.map((w) => ({ at: w.at, value: w.kg }))}
        from={from}
        to={to}
        color={WeightColor}
        format={(v) => formatTrimmed(v, 1)}
        minSpan={2}
        label="Peso"
        unit=" kg"
        empty="Nenhuma pesagem neste período."
      />
      {open ? (
        <View style={local.form}>
          <View style={local.field}>
            <TextInput
              accessibilityLabel="Peso de hoje em kg"
              autoFocus
              keyboardType="decimal-pad"
              maxLength={6}
              placeholder={formatDecimal(kg, 1)}
              placeholderTextColor={Colors.dark.textMuted}
              value={text}
              onChangeText={setText}
              onSubmitEditing={save}
              style={local.input}
            />
            <Text style={local.unit}>kg</Text>
          </View>
          {!!error && (
            <Text accessibilityRole="alert" style={local.error}>
              {error}
            </Text>
          )}
          <View style={local.actions}>
            <UiButton variant="ghost" label="Cancelar" onPress={cancel} style={local.grow} />
            <UiButton
              variant="outline"
              color={WeightColor}
              icon="check"
              label="Salvar"
              onPress={save}
              disabled={!text.trim()}
              style={local.grow}
            />
          </View>
        </View>
      ) : (
        <UiButton
          variant="outline"
          color={WeightColor}
          icon="plus"
          label="Registrar peso"
          onPress={() => setOpen(true)}
        />
      )}
    </Card>
  );
}

const local = StyleSheet.create({
  card: { gap: 12 },
  head: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12 },
  big: { flexDirection: 'row', alignItems: 'baseline', gap: 5 },
  number: { ...NumeralType, fontSize: 44, lineHeight: 46 },
  unit: { ...NumeralType, fontSize: 16, color: Colors.dark.textSecondary },
  side: { flexShrink: 1, alignItems: 'flex-end', gap: 2, paddingBottom: 4 },
  sideText: { fontSize: 12, lineHeight: 16, color: Colors.dark.textSecondary, textAlign: 'right' },
  note: { fontSize: 13, lineHeight: 19, color: Colors.dark.textSecondary },
  legend: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  hollow: { width: 9, height: 9, borderRadius: 5, borderWidth: 1.5 },
  legendText: { flex: 1, fontSize: 12, lineHeight: 16, color: Colors.dark.textSecondary },
  link: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  linkText: { fontSize: 14, lineHeight: 20, color: Neon.cyan },
  form: { gap: 10 },
  field: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: withAlpha(WeightColor, 0.4),
    backgroundColor: Colors.dark.surfaceSunken,
  },
  input: { ...NumeralType, flex: 1, minHeight: 44, padding: 0, fontSize: 28, color: Colors.dark.text },
  error: { color: Colors.dark.noticeWarning, fontSize: 14, lineHeight: 20 },
  actions: { flexDirection: 'row', gap: 10 },
  grow: { flex: 1 },
});
