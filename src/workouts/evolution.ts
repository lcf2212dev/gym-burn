// O que a tela "Minha evolução" precisa além da conta da condição aeróbica: o
// registro de peso (uma pesagem por dia) e o recorte dos dois gráficos por
// período. Tudo aqui é puro; o SQLite fica em `storage.ts` e o estado, em
// `session.ts`.

import { validProfile, type Profile, type Workout } from './model';
import { dayKey } from './rest';

const DAY_MS = 86_400_000;

/** Uma pesagem: o dia local (`AAAA-MM-DD`), o peso e quando foi registrada. */
export type WeightEntry = { day: string; kg: number; at: number };

/** Os períodos dos gráficos; o primeiro é o padrão. */
export const PERIODS = [
  { days: 7, label: '7 dias' },
  { days: 30, label: '1 mês' },
  { days: 60, label: '2 meses' },
  { days: 90, label: '3 meses' },
] as const;
export type PeriodDays = (typeof PERIODS)[number]['days'];

/** A janela de um período que termina agora: `[agora − dias, agora]`. */
export function periodWindow(days: number, now: number) {
  return { from: now - days * DAY_MS, to: now };
}

/** O que cai dentro da janela, na ordem em que veio. */
export function inWindow<T extends { at: number }>(items: readonly T[], from: number, to: number) {
  return items.filter((item) => item.at >= from && item.at <= to);
}

/** O mais recente de antes da janela: o que a tela diz quando a janela está vazia. */
export function lastBefore<T extends { at: number }>(items: readonly T[], from: number) {
  return items.reduce<T | null>(
    (last, item) => (item.at < from && (!last || item.at > last.at) ? item : last),
    null,
  );
}

/** Do primeiro ao último valor (na ordem do tempo); `null` com menos de dois. */
export function periodChange(values: readonly number[]) {
  return values.length >= 2 ? values[values.length - 1] - values[0] : null;
}

/** A pesagem do peso `kg` feita em `at`. */
export function weightEntry(kg: number, at: number): WeightEntry {
  return { day: dayKey(at), kg, at };
}

/** O registro com a pesagem nova: ela substitui a do mesmo dia. Do dia mais antigo ao mais novo. */
export function withWeight(list: readonly WeightEntry[], entry: WeightEntry): WeightEntry[] {
  return [...list.filter((w) => w.day !== entry.day), entry].sort((a, b) => a.day.localeCompare(b.day));
}

/**
 * O registro inicial, para quem já treinava antes de ele existir: cada treino
 * da esteira real guarda o perfil do dia, e o peso dele é uma pesagem. Só as
 * mudanças contam: o primeiro treino e, depois, cada treino em que o peso é
 * outro que o do treino anterior. Repetir o peso não é pesar de novo, e
 * contar a repetição faria uma linha reta de semanas com um peso que talvez
 * ninguém tenha conferido. Duas mudanças no mesmo dia ficam como a última.
 *
 * O peso do perfil (`profile`) fecha a lista se for outro que o do último
 * treino, ou se não houver treino: ele pode ter mudado depois, e é o que as
 * kcal usam. Sem saber quando a mudança foi feita, ela fica com a data `now`.
 */
export function seedWeights(
  history: readonly Workout[],
  profile: Profile | null = null,
  now = Date.now(),
): WeightEntry[] {
  const workouts = history
    .filter((w) => w.source === 'ble' && Number.isFinite(w.profile?.weightKg))
    .sort((a, b) => a.started - b.started);
  let list: WeightEntry[] = [];
  let previous: number | null = null;
  for (const w of workouts) {
    const kg = w.profile.weightKg;
    if (kg !== previous) list = withWeight(list, weightEntry(kg, w.started));
    previous = kg;
  }
  if (profile && Number.isFinite(profile.weightKg) && profile.weightKg !== previous)
    list = withWeight(list, weightEntry(profile.weightKg, now));
  return list;
}

/**
 * O perfil com o peso digitado (vírgula ou ponto decimal), ou `null` se o peso
 * não passa em `validProfile`: a faixa é a mesma do Perfil.
 */
export function withTypedWeight(profile: Profile, text: string): Profile | null {
  const typed = text.trim().replace(',', '.');
  const next = { ...profile, weightKg: typed ? Number(typed) : Number.NaN };
  return validProfile(next) ? next : null;
}
