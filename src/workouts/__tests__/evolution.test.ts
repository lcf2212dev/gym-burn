import {
  inWindow,
  lastBefore,
  periodChange,
  periodWindow,
  PERIODS,
  seedWeights,
  weightEntry,
  withTypedWeight,
  withWeight,
  type WeightEntry,
} from '../evolution';
import type { Profile, Workout } from '../model';

/** 28/11/2026, 9 h da manhã, no fuso do aparelho. */
const NOW = new Date(2026, 10, 28, 9, 0).getTime();
const daysAgo = (days: number, hour = 8) => new Date(2026, 10, 28 - days, hour, 0).getTime();
const DAY = 86_400_000;

const profile: Profile = { age: 45, weightKg: 90, heightCm: 178 };

/** Um treino só com o que a semente lê: origem, início e o perfil do dia. */
function workout(started: number, weightKg: number, source: Workout['source'] = 'ble'): Workout {
  return { id: String(started), started, source, profile: { ...profile, weightKg } } as Workout;
}

describe('seedWeights', () => {
  it('pega o primeiro treino e cada treino em que o peso mudou', () => {
    // O histórico chega do mais novo ao mais antigo, como o da sessão.
    const history = [
      workout(daysAgo(1), 88.5),
      workout(daysAgo(3), 89),
      workout(daysAgo(5), 89),
      workout(daysAgo(8), 90),
      workout(daysAgo(10), 90),
    ];
    expect(seedWeights(history)).toEqual([
      { day: '2026-11-18', kg: 90, at: daysAgo(10) },
      { day: '2026-11-23', kg: 89, at: daysAgo(5) },
      { day: '2026-11-27', kg: 88.5, at: daysAgo(1) },
    ]);
  });

  it('um peso que volta a um valor antigo é uma pesagem nova', () => {
    const history = [workout(daysAgo(1), 90), workout(daysAgo(2), 89), workout(daysAgo(3), 90)];
    expect(seedWeights(history).map((w) => w.kg)).toEqual([90, 89, 90]);
  });

  it('duas mudanças no mesmo dia ficam como a última', () => {
    const history = [workout(daysAgo(2, 19), 89.4), workout(daysAgo(2, 7), 94.9), workout(daysAgo(6), 89)];
    expect(seedWeights(history)).toEqual([
      { day: '2026-11-22', kg: 89, at: daysAgo(6) },
      { day: '2026-11-26', kg: 89.4, at: daysAgo(2, 19) },
    ]);
  });

  it('ignora as demonstrações', () => {
    const history = [workout(daysAgo(1), 70, 'demo'), workout(daysAgo(4), 90)];
    expect(seedWeights(history)).toEqual([{ day: '2026-11-24', kg: 90, at: daysAgo(4) }]);
  });

  it('sem treinos nem perfil, nada', () => {
    expect(seedWeights([])).toEqual([]);
  });

  it('o peso do perfil fecha a lista quando mudou depois do último treino', () => {
    const history = [workout(daysAgo(3), 90), workout(daysAgo(9), 91)];
    expect(seedWeights(history, { ...profile, weightKg: 88 }, NOW)).toEqual([
      { day: '2026-11-19', kg: 91, at: daysAgo(9) },
      { day: '2026-11-25', kg: 90, at: daysAgo(3) },
      { day: '2026-11-28', kg: 88, at: NOW },
    ]);
  });

  it('o peso do perfil igual ao do último treino não é pesagem nova', () => {
    expect(seedWeights([workout(daysAgo(3), 90)], profile, NOW)).toEqual([
      { day: '2026-11-25', kg: 90, at: daysAgo(3) },
    ]);
  });

  it('sem treinos, o peso do perfil é a primeira pesagem', () => {
    expect(seedWeights([], profile, NOW)).toEqual([{ day: '2026-11-28', kg: 90, at: NOW }]);
  });
});

describe('withWeight', () => {
  const list: WeightEntry[] = [weightEntry(90, daysAgo(10)), weightEntry(89, daysAgo(3))];

  it('acrescenta a pesagem de um dia novo, na ordem dos dias', () => {
    expect(withWeight(list, weightEntry(88, NOW)).map((w) => w.day)).toEqual([
      '2026-11-18',
      '2026-11-25',
      '2026-11-28',
    ]);
  });

  it('registrar de novo no mesmo dia substitui a pesagem dele', () => {
    const next = withWeight(list, weightEntry(88.7, daysAgo(3, 20)));
    expect(next).toEqual([list[0], { day: '2026-11-25', kg: 88.7, at: daysAgo(3, 20) }]);
  });
});

describe('períodos', () => {
  it('o padrão é 7 dias, com 1, 2 e 3 meses de opção', () => {
    expect(PERIODS.map((p) => p.days)).toEqual([7, 30, 60, 90]);
    expect(PERIODS[0].label).toBe('7 dias');
  });

  it('a janela termina agora e começa tantos dias antes', () => {
    expect(periodWindow(7, NOW)).toEqual({ from: NOW - 7 * DAY, to: NOW });
  });

  it('recorta pela janela, com as pontas dentro', () => {
    const items = [{ at: NOW - 8 * DAY }, { at: NOW - 7 * DAY }, { at: NOW - DAY }, { at: NOW }, { at: NOW + 1 }];
    const { from, to } = periodWindow(7, NOW);
    expect(inWindow(items, from, to)).toEqual([items[1], items[2], items[3]]);
  });

  it('acha o último registro de antes da janela', () => {
    const items = [{ at: NOW - 40 * DAY }, { at: NOW - 9 * DAY }, { at: NOW - DAY }];
    expect(lastBefore(items, NOW - 7 * DAY)).toBe(items[1]);
    expect(lastBefore(items, NOW - 50 * DAY)).toBeNull();
  });

  it('a variação vai do primeiro ao último valor', () => {
    expect(periodChange([90, 91, 88.6])).toBeCloseTo(-1.4);
    expect(periodChange([30])).toBeNull();
    expect(periodChange([])).toBeNull();
  });
});

describe('withTypedWeight', () => {
  it('aceita vírgula ou ponto decimal', () => {
    expect(withTypedWeight(profile, '88,4')).toEqual({ ...profile, weightKg: 88.4 });
    expect(withTypedWeight(profile, ' 88.4 ')).toEqual({ ...profile, weightKg: 88.4 });
  });

  it('mantém o resto do perfil, sexo incluído', () => {
    expect(withTypedWeight({ ...profile, sex: 'F' }, '61')).toEqual({ ...profile, sex: 'F', weightKg: 61 });
  });

  it('recusa o que está fora da faixa do perfil (10 a 500 kg) ou não é número', () => {
    for (const text of ['', '9,9', '500,1', 'abc', '88,4,1']) expect(withTypedWeight(profile, text)).toBeNull();
    expect(withTypedWeight(profile, '10')).not.toBeNull();
    expect(withTypedWeight(profile, '500')).not.toBeNull();
  });
});
