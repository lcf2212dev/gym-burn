import type { TreadmillSample } from '@/treadmill/types';
import { estimateVo2max, fitness, fitnessScore, referenceLabel } from '../fitness';
import {
  accumulate,
  currentCue,
  logStage,
  newWorkout,
  type MinuteBeats,
  type MinuteLoad,
  type Plan,
  type Profile,
  type Stage,
  type StageLog,
  type Workout,
} from '../model';
import { dailyTarget } from '../physiology';
import { sessionPlan, sessions, type Session } from '../week';

// Os números da tabela FRIEND (2022) que os testes leem, os mesmos de `REFERENCE` em fitness.ts.
// Se a tabela mudar, a correção é aqui.
const MEN_40 = { p10: 22.1, p20: 26.7, p30: 29.7, p50: 35.3, p80: 45.2, p90: 50.8 };
const MEN_20_P50 = 46.5;
const MEN_70_P50 = 20.6;
const MEN_80_P50 = 17.6;
const WOMEN_40_P50 = 25.7;

// Pessoa fictícia de 40 anos. Os treinos são gravados com este perfil.
const profile: Profile = { age: 40, weightKg: 78, heightCm: 175, sex: 'M' };
const DAY = 86400000;
const NOW = 1_800_000_000_000;

// Passa um plano inteiro pelas mesmas funções que a sessão usa, um segundo por amostra (como em prompts.test.ts).
function simulate(
  plan: Plan | null,
  bpmAt: (stage: Stage | null, into: number) => number | null,
  seconds: number,
  started = NOW,
): Workout {
  let w = newWorkout(profile, 'ble', plan, { rest: null, max: 180, maxSource: 'idade' });
  const zone = dailyTarget(plan, profile, w.hr);
  const log: StageLog[] = [];
  let previous: TreadmillSample | null = null;
  for (let t = 0; t <= seconds; t++) {
    const elapsed = Math.floor(w.totals.movingMs / 1000);
    const cue = plan && currentCue(plan, elapsed);
    if (plan && !cue) break;
    const sample: TreadmillSample = {
      at: t * 1000,
      speedAt: t * 1000,
      inclineAt: t * 1000,
      speedKmh: cue ? cue.stage.speed : 5,
      inclinationPercent: cue ? cue.stage.incline : 1,
      heartRateBpm: bpmAt(cue?.stage ?? null, cue?.into ?? elapsed),
      energyKcal: null,
      distanceM: null,
    };
    w = { ...w, totals: accumulate(w.totals, sample, previous) };
    const index = cue?.index ?? 0;
    log[index] = logStage(log[index], sample, previous, zone, cue?.into ?? elapsed);
    previous = sample;
  }
  return { ...w, started, log, ended: started + w.totals.movingMs, reason: 'Duração concluída' };
}

// Lê o BPM só nos últimos 30 s de cada bloco de esforço (e o tempo todo no treino livre).
const tail = (bpm: number) => (stage: Stage | null, into: number) =>
  !stage || (!stage.measure && into >= stage.seconds - 30) ? bpm : null;

// Base aeróbica contínua de 45 min (5 aquecendo, 35 de esforço, 5 desaquecendo), gravada minuto a minuto,
// com o bloco todo a 5,2 km/h e `grade`% e o BPM em `bpm`: o patamar de referência é o bloco inteiro.
function continuous(grade: number, bpm: number, daysAgo = 2): Workout {
  const plan = sessionPlan(sessions.base, 5.2, grade);
  const w = simulate(plan, tail(bpm), 2800, NOW - daysAgo * DAY);
  const loads: MinuteLoad[] = [];
  const beats: MinuteBeats[] = [];
  const minute = (kmh: number, incline: number, b: number) => {
    loads.push([kmh * 60000, incline * 60000, 60000]);
    beats.push([b * 60, 60]);
  };
  for (let m = 0; m < 5; m++) minute(4, 0, 95);
  for (let m = 0; m < 35; m++) minute(5.2, grade, bpm);
  for (let m = 0; m < 5; m++) minute(4, 0, 110);
  return { ...w, loads, beats };
}

// Uma sessão de blocos gravada minuto a minuto, com todos os blocos na carga de partida e `bpm` no fim de cada um.
function blocks(session: Session, [kmh, grade]: [number, number], bpm: number, daysAgo = 2): Workout {
  const plan = sessionPlan(session, kmh, grade);
  const w = simulate(plan, tail(bpm), 4000, NOW - daysAgo * DAY);
  const loads: MinuteLoad[] = plan.stages.flatMap((s) =>
    Array.from({ length: s.seconds / 60 }, (): MinuteLoad => [s.speed * 60000, s.incline * 60000, 60000]),
  );
  return { ...w, loads, beats: loads.map((): MinuteBeats => [130 * 60, 60]) };
}

// Toda leitura de BPM veio da cinta.
const strap = (w: Workout): Workout => ({ ...w, totals: { ...w.totals, strapCount: w.totals.bpmCount } });
// Repouso de 60 medido parado e máxima de 176 prevista pela IA (valores fictícios): com isso em todos os treinos,
// `heartProfile` dá repouso 60 (a mediana das paradas, ou a menor delas) e máxima 176 (mediana de 176, 176 e 176).
// A máxima não é 180 de propósito: 180 é a da idade (220 − 40), e o teste da máxima pela idade não a distinguiria.
const heart = (w: Workout): Workout => ({
  ...w,
  restBpm: 60,
  restSource: 'parado',
  estimate: { level: 'Base em formação', summary: '', maxBpm: 176 },
});
const firm = (w: Workout) => heart(strap(w));

describe('estimateVo2max', () => {
  // W/kg por ml/kg/min de oxigênio: 5 kcal por litro, 20,92 J por ml, por minuto.
  const W = 20.92 / 60;

  it('leva a carga até a máxima pela fração da reserva de FC usada nela, somando o repouso da pessoa', () => {
    // Reserva de 176 − 60 = 116, carga a 133 − 60 = 73 dela: (1 + 6 × 116 ÷ 73) ÷ 0,34867 = 10,5342 ÷ 0,34867 = 30,213.
    expect(estimateVo2max(6, 1, 133, 60, 176)).toBeCloseTo(30.213, 3);
    // O repouso entra por fora da fração: 0,2 W/kg a mais no repouso são 0,2 ÷ 0,34867 = 0,574 a mais no VO₂máx.
    expect(estimateVo2max(6, 1.2, 133, 60, 176)! - estimateVo2max(6, 1, 133, 60, 176)!).toBeCloseTo(0.2 / W, 9);
  });

  it('com a FC na máxima ou acima dela devolve a carga mais o repouso', () => {
    // Fração 1: (9,46 + 1) ÷ (20,92 ÷ 60) = 10,46 × 60 ÷ 20,92 = 30.
    expect(estimateVo2max(9.46, 1, 180, 60, 180)).toBeCloseTo(30, 9);
    expect(estimateVo2max(9.46, 1, 195, 60, 180)).toBeCloseTo(30, 9);
  });

  it('não estima com esforço abaixo de 30% da reserva', () => {
    // Reserva de 120: 30% são 36 bpm acima do repouso, 96 bpm. Em 96 a conta vale: (1 + 2 ÷ 0,3) ÷ 0,34867 = 21,989.
    expect(estimateVo2max(2, 1, 96, 60, 180)).toBeCloseTo(21.989, 3);
    expect(estimateVo2max(2, 1, 95, 60, 180)).toBeNull();
    expect(estimateVo2max(2, 1, 50, 60, 180)).toBeNull();
  });

  it('não estima com a máxima até o repouso, sem carga acima do repouso ou sem gasto de repouso', () => {
    expect(estimateVo2max(5, 1, 150, 180, 180)).toBeNull();
    expect(estimateVo2max(5, 1, 150, 190, 180)).toBeNull();
    expect(estimateVo2max(0, 1, 150, 60, 180)).toBeNull();
    expect(estimateVo2max(-1, 1, 150, 60, 180)).toBeNull();
    expect(estimateVo2max(5, 0, 150, 60, 180)).toBeNull();
    expect(estimateVo2max(5, -0.5, 150, 60, 180)).toBeNull();
    expect(estimateVo2max(Number.NaN, 1, 150, 60, 180)).toBeNull();
    expect(estimateVo2max(5, Number.NaN, 150, 60, 180)).toBeNull();
  });

  it('descarta um resultado fora de 8 a 90 ml/kg/min', () => {
    // Fração 1: (40 + 1) ÷ 0,34867 = 117,6, e (1 + 1) ÷ 0,34867 = 5,7.
    expect(estimateVo2max(40, 1, 180, 60, 180)).toBeNull();
    expect(estimateVo2max(1, 1, 180, 60, 180)).toBeNull();
    // Logo dentro das pontas: 8,5 e 89 ml/kg/min, com 1 W/kg de repouso e o resto de carga.
    expect(estimateVo2max(8.5 * W - 1, 1, 180, 60, 180)).toBeCloseTo(8.5, 9);
    expect(estimateVo2max(89 * W - 1, 1, 180, 60, 180)).toBeCloseTo(89, 9);
  });
});

describe('fitnessScore', () => {
  it('um valor da tabela vale o próprio percentil', () => {
    expect(fitnessScore(MEN_40.p10, 45, 'M')).toBe(10);
    expect(fitnessScore(MEN_40.p50, 45, 'M')).toBe(50);
    expect(fitnessScore(MEN_40.p90, 45, 'M')).toBe(90);
  });

  it('entre dois percentis segue a reta entre eles', () => {
    // 28,7 cai entre o P20 e o P30: 20 + 10 × (28,7 − 26,7) ÷ 3,0 = 26,7, nota 27.
    expect(fitnessScore(28.7, 45, 'M')).toBe(27);
    // A 40% do caminho entre o P20 e o P30, nota 24.
    expect(fitnessScore(MEN_40.p20 + 0.4 * (MEN_40.p30 - MEN_40.p20), 45, 'M')).toBe(24);
  });

  it('abaixo do P10 e acima do P90 continua a reta da ponta, entre 1 e 99', () => {
    // 60% de um trecho P10–P20 abaixo do P10: 10 − 6 = 4. Bem abaixo, preso em 1.
    expect(fitnessScore(MEN_40.p10 - 0.6 * (MEN_40.p20 - MEN_40.p10), 45, 'M')).toBe(4);
    expect(fitnessScore(5, 45, 'M')).toBe(1);
    // 60% de um trecho P80–P90 acima do P90: 90 + 6 = 96. Bem acima, preso em 99.
    expect(fitnessScore(MEN_40.p90 + 0.6 * (MEN_40.p90 - MEN_40.p80), 45, 'M')).toBe(96);
    expect(fitnessScore(80, 45, 'M')).toBe(99);
  });

  it('abaixo dos 20 anos usa a década dos 20, e dos 80 em diante a dos 80', () => {
    expect(fitnessScore(MEN_20_P50, 15, 'M')).toBe(50);
    expect(fitnessScore(MEN_20_P50, 29, 'M')).toBe(50);
    expect(fitnessScore(MEN_70_P50, 79, 'M')).toBe(50);
    expect(fitnessScore(MEN_80_P50, 80, 'M')).toBe(50);
    expect(fitnessScore(MEN_80_P50, 95, 'M')).toBe(50);
  });

  it('homens e mulheres têm tabelas diferentes', () => {
    expect(fitnessScore(WOMEN_40_P50, 45, 'F')).toBe(50);
    // Para um homem da mesma idade, o mesmo valor fica entre o P10 e o P20: 10 + 10 × 3,6 ÷ 4,6 = 17,8.
    expect(fitnessScore(WOMEN_40_P50, 45, 'M')).toBe(18);
  });
});

describe('referenceLabel', () => {
  const who = (age: number, sex?: 'M' | 'F') => referenceLabel({ ...profile, age, sex });

  it('diz o sexo e a década da comparação', () => {
    expect(who(45, 'M')).toBe('homens de 40 a 49 anos');
    expect(who(75, 'F')).toBe('mulheres de 70 a 79 anos');
  });

  it('a última década fica aberta, e abaixo dos 20 vale a dos 20', () => {
    expect(who(80, 'F')).toBe('mulheres de 80 anos ou mais');
    expect(who(92, 'M')).toBe('homens de 80 anos ou mais');
    // Comportamento atual: um adolescente é comparado (e rotulado) com a faixa de 20 a 29 anos.
    expect(who(16, 'M')).toBe('homens de 20 a 29 anos');
  });

  it('sem o sexo no perfil não há referência', () => {
    expect(who(45)).toBeNull();
  });
});

// As contas de `fitness` abaixo, feitas à mão (VO₂máx = (repouso + carga ÷ fração da reserva) ÷ 0,34867):
// - repouso do perfil (Mifflin-St Jeor, homem de 40 anos, 78 kg, 175 cm): 10 × 78 + 6,25 × 175 − 5 × 40 + 5 =
//   1678,75 kcal/dia, × 4184 J ÷ 86400 s ÷ 78 kg = 1,0422 W/kg;
// - carga andando (LCDA, S em m/s, G em fração): 0,19 + 1,78·S^0,58 + 0,27·S⁴ + 34·S·G·(1 − 1,05^(1 − 1,1^(100G + 32)));
//   a 5,2 km/h (1,444 m/s) e 4% são 5,0765 W/kg;
// - carga correndo (ACSM sem o repouso, v em m/min): (0,2·v + 0,9·v·G) × 0,34867.
describe('fitness', () => {
  it('sem FC de repouso no histórico não há ponto, e diz o que falta', () => {
    const w = strap(continuous(4, 133));
    expect(fitness(profile, [w])).toEqual({
      points: [],
      current: null,
      reference: 'homens de 40 a 49 anos',
      missingRest: true,
    });
  });

  it('a base contínua com patamar e leitura pela cinta dá ponto firme', () => {
    // Patamar de 35 min a 5,2 km/h e 4% (5,0765 W/kg) com 133 bpm, repouso 60 e máxima 176:
    // (1,0422 + 5,0765 × 116 ÷ 73) ÷ 0,34867 = 26,13. Nota: entre o P10 (22,1) e o P20 (26,7), 10 + 10 × 4,0 ÷ 4,6 = 18,7.
    const w = firm(continuous(4, 133));
    expect(fitness(profile, [w])).toEqual({
      points: [{ id: w.id, at: w.started, vo2max: 26.1, score: 19, approximate: false }],
      current: { vo2max: 26.1, score: 19, sessions: 1, at: w.started, approximate: false },
      reference: 'homens de 40 a 49 anos',
      missingRest: false,
    });
  });

  it('o repouso e a máxima vêm de heartProfile: repouso andando com desconto, mediana das 3 últimas previsões', () => {
    const at = (daysAgo: number, maxBpm: number, restBpm: number | null = null): Workout => ({
      ...strap(continuous(4, 133, daysAgo)),
      restBpm,
      restSource: restBpm === null ? undefined : 'andando',
      estimate: { level: 'Base em formação', summary: '', maxBpm },
    });
    // Repouso: 75 lido andando, menos 15 = 60. Máxima: mediana de 180, 176 e 174 = 176 (o 150, quarto, fica
    // de fora). Os mesmos 60 e 176 do treino anterior: 26,1 em todos.
    const history = [at(1, 180), at(2, 176, 75), at(3, 174), at(4, 150)];
    expect(fitness(profile, history).points.map((p) => p.vo2max)).toEqual([26.1, 26.1, 26.1, 26.1]);
    // Sem previsão da IA a máxima é a da idade, 220 − 40 = 180: (1,0422 + 5,0765 × 120 ÷ 73) ÷ 0,34867 = 26,92.
    const byAge = { ...strap(continuous(4, 133)), restBpm: 60, restSource: 'parado' as const };
    expect(fitness(profile, [byAge]).points[0].vo2max).toBe(26.9);
  });

  it('o limiar em blocos longos com fim de blocos dá ponto firme', () => {
    // 3 × 8 min a 5,2 km/h e 7% (LCDA: 6,5214 W/kg) com 159 bpm no fim: (1,0422 + 6,5214 × 116 ÷ 99) ÷ 0,34867 = 24,90.
    // Nota: entre o P10 (22,1) e o P20 (26,7): 10 + 10 × 2,8 ÷ 4,6 = 16,1.
    const w = firm(blocks(sessions.threshold, [5.2, 7], 159));
    expect(fitness(profile, [w]).points).toEqual([
      { id: w.id, at: w.started, vo2max: 24.9, score: 16, approximate: false },
    ]);
  });

  it('a corrida conta como firme a partir de 8 km/h', () => {
    // A 8 km/h (133,3 m/min) e 1%: (0,2 + 0,009) × 133,3 × 0,34867 = 9,7162 W/kg. Com 165 bpm:
    // (1,0422 + 9,7162 × 116 ÷ 105) ÷ 0,34867 = 33,78.
    const w = firm(blocks(sessions.threshold, [8, 1], 165));
    expect(fitness(profile, [w]).points).toMatchObject([{ vo2max: 33.8, approximate: false }]);
  });

  describe('ficam aproximados', () => {
    const only = (w: Workout) => fitness(profile, [w]).points;

    it('o treino livre, sem plano', () => {
      // 5 km/h e 1% (LCDA: 3,6609 W/kg) com 140 bpm: (1,0422 + 3,6609 × 116 ÷ 80) ÷ 0,34867 = 18,21.
      expect(only(firm(simulate(null, () => 140, 600)))).toMatchObject([{ vo2max: 18.2, approximate: true }]);
    });

    it('a sessão sem patamar de referência nem fim de blocos', () => {
      // A mesma base, sem a carga por minuto: o work é a carga média dos blocos.
      const w = { ...firm(continuous(4, 133)), loads: undefined, beats: undefined };
      expect(only(w)).toMatchObject([{ vo2max: 26.1, approximate: true }]);
    });

    it('os tiros, com blocos de esforço de até 5 minutos', () => {
      // 4 × 4 min a 5,2 km/h e 10% (LCDA: 8,1232 W/kg), com 165 bpm e fim de blocos:
      // (1,0422 + 8,1232 × 116 ÷ 105) ÷ 0,34867 = 28,73.
      const w = firm(blocks(sessions.vo2Long, [5.2, 10], 165));
      expect(only(w)).toMatchObject([{ vo2max: 28.7, approximate: true }]);
    });

    it('o trote entre 6 e 8 km/h', () => {
      // 7 km/h (116,7 m/min) e 1%: 0,209 × 116,7 × 0,34867 = 8,5017 W/kg. Com 165 bpm:
      // (1,0422 + 8,5017 × 116 ÷ 105) ÷ 0,34867 = 29,93.
      const w = firm(blocks(sessions.threshold, [7, 1], 165));
      expect(only(w)).toMatchObject([{ vo2max: 29.9, approximate: true }]);
    });

    it('a leitura pelo sensor de mão', () => {
      // Metade das leituras pela cinta ainda não basta: tem de ser mais que a metade.
      const hand = heart(continuous(4, 133));
      const half = { ...hand, totals: { ...hand.totals, strapCount: hand.totals.bpmCount / 2 } };
      expect(hand.totals.bpmCount % 2).toBe(0);
      expect(only(hand)).toMatchObject([{ vo2max: 26.1, approximate: true }]);
      expect(only(half)).toMatchObject([{ vo2max: 26.1, approximate: true }]);
    });

    it('o esforço abaixo de 50% da reserva', () => {
      // 105 bpm são 45 de 116 da reserva (39%): (1,0422 + 5,0765 × 116 ÷ 45) ÷ 0,34867 = 40,52.
      expect(only(firm(continuous(4, 105)))).toMatchObject([{ vo2max: 40.5, approximate: true }]);
      // 117 bpm ainda são 57 de 116 (49,1%): (1,0422 + 5,0765 × 116 ÷ 57) ÷ 0,34867 = 32,62.
      expect(only(firm(continuous(4, 117)))).toMatchObject([{ vo2max: 32.6, approximate: true }]);
      // 118 bpm são 58 de 116, a metade exata, que já é firme: (1,0422 + 5,0765 × 2) ÷ 0,34867 = 32,11.
      expect(only(firm(continuous(4, 118)))).toMatchObject([{ vo2max: 32.1, approximate: false }]);
      // 119 bpm são 59 de 116 (50,9%): (1,0422 + 5,0765 × 116 ÷ 59) ÷ 0,34867 = 31,62.
      expect(only(firm(continuous(4, 119)))).toMatchObject([{ vo2max: 31.6, approximate: false }]);
    });

    it('a FC acima da máxima em uso: a conta fica presa na máxima e devolve só um piso', () => {
      // 190 bpm contra a máxima de 176: a fração da reserva é limitada a 1, e sobra a carga mais o repouso:
      // (1,0422 + 5,0765) ÷ 0,34867 = 17,55.
      const [point] = only(firm(continuous(4, 190)));
      expect(point).toMatchObject({ approximate: true, vo2max: 17.5 });
    });
  });

  it('ficam sem ponto os treinos insuficientes e os de carga que o app não sabe medir', () => {
    const good = firm(continuous(4, 133, 1));
    // 2 minutos de treino livre: menos de 3 de movimento.
    const short = firm(simulate(null, () => 140, 120, NOW - 2 * DAY));
    // Uma base inteira com só 9 leituras de BPM.
    const blind = firm(
      simulate(sessionPlan(sessions.base, 5.2, 4), (s, into) => (s && !s.measure && into >= s.seconds - 9 ? 133 : null), 2800, NOW - 3 * DAY),
    );
    expect(blind.totals.bpmCount).toBeLessThan(10);
    // Um limiar a 5,6 km/h: entre a caminhada e a corrida, o custo sai subestimado.
    const brisk = firm(blocks(sessions.threshold, [5.6, 3.5], 150, 4));
    // Um registro antigo, sem dados por etapa.
    const old = { ...firm(continuous(4, 133, 5)), log: undefined };
    expect(fitness(profile, [good, short, blind, brisk, old]).points.map((p) => p.id)).toEqual([good.id]);
  });

  it('os pontos vão do mais antigo ao mais novo, com o histórico do mais novo ao mais antigo', () => {
    const history = [3, 5, 9].map((days) => firm(continuous(4, 133, days)));
    const { points } = fitness(profile, history);
    expect(points.map((p) => p.id)).toEqual([history[2].id, history[1].id, history[0].id]);
    expect(points.map((p) => p.at)).toEqual([NOW - 9 * DAY, NOW - 5 * DAY, NOW - 3 * DAY]);
  });

  describe('o número em destaque', () => {
    // A 5,2 km/h e 4% com repouso 60 e máxima 176: 125 bpm dá 29,0; 128, 27,8; 133, 26,1; 138, 24,6
    // (a mesma conta do patamar acima, com a fração de 65, 68, 73 e 78 em 116).
    it('é a mediana dos 3 últimos firmes, sem os aproximados', () => {
      const history = [
        firm(continuous(4, 105, 1)), // aproximado (40,5): fica de fora
        firm(continuous(4, 125, 2)),
        firm(continuous(4, 138, 3)),
        firm(continuous(4, 128, 4)),
        firm(continuous(4, 133, 5)), // o quarto firme: fica de fora
      ];
      const { points, current } = fitness(profile, history);
      expect(points.map((p) => p.vo2max)).toEqual([26.1, 27.8, 24.6, 29, 40.5]);
      // Mediana de 27,8, 24,6 e 29,0. Nota: entre o P20 (26,7) e o P30 (29,7), 20 + 10 × 1,1 ÷ 3,0 = 23,7.
      // `at` é o treino mais novo que entrou na conta: o de 2 dias atrás, não o aproximado de ontem.
      expect(current).toEqual({ vo2max: 27.8, score: 24, sessions: 3, at: history[1].started, approximate: false });
    });

    it('com 2 firmes é a média deles', () => {
      // 125 e 138 bpm, e não 125 e 133: a média de 29,0 e 26,1 cairia em 27,55, bem no meio do arredondamento.
      const history = [firm(continuous(4, 125, 2)), firm(continuous(4, 138, 3))];
      // (29,0 + 24,6) ÷ 2 = 26,8.
      expect(fitness(profile, history).current).toMatchObject({ vo2max: 26.8, sessions: 2, approximate: false });
    });

    it('sem nenhum firme usa os aproximados e diz isso', () => {
      // Os mesmos dois treinos lidos pelo sensor de mão.
      const history = [heart(continuous(4, 125, 2)), heart(continuous(4, 138, 3))];
      expect(fitness(profile, history).current).toMatchObject({ vo2max: 26.8, sessions: 2, approximate: true });
    });
  });

  it('sem o sexo no perfil há VO₂máx, mas não nota nem referência', () => {
    const { sex: _, ...unknown } = profile;
    const result = fitness(unknown, [firm(continuous(4, 133))]);
    // Sem o sexo, o repouso é o do meio (− 78 em vez de + 5): 1595,75 kcal/dia, 0,9907 W/kg.
    // (0,9907 + 5,0765 × 116 ÷ 73) ÷ 0,34867 = 25,98, um décimo abaixo do 26,1 do homem.
    expect(result.points).toMatchObject([{ vo2max: 26, score: null }]);
    expect(result.current).toMatchObject({ vo2max: 26, score: null });
    expect(result.reference).toBeNull();
  });

  it('usa a idade, o sexo e o repouso do perfil passado, e não o gravado em cada treino', () => {
    // Os treinos foram gravados com o perfil de um homem de 40 anos.
    const w = firm(continuous(4, 133));
    expect(w.profile).toMatchObject({ age: 40, sex: 'M' });
    const today: Profile = { ...profile, age: 65, sex: 'F' };
    const result = fitness(today, [w]);
    expect(result.reference).toBe('mulheres de 60 a 69 anos');
    // O repouso também é o de hoje: mulher de 65 anos, 10 × 78 + 6,25 × 175 − 5 × 65 − 161 = 1387,75 kcal/dia,
    // 0,8616 W/kg. (0,8616 + 5,0765 × 116 ÷ 73) ÷ 0,34867 = 25,61. Nota pela tabela das mulheres de 60 a 69: entre
    // o P80 (24,3) e o P90 (27,3), 80 + 10 × 1,3 ÷ 3,0 = 84,3. Para um homem de 40, o mesmo 25,6 daria 18.
    expect(result.points[0]).toMatchObject({ vo2max: 25.6, score: 84 });
    // Sem previsão da IA, a máxima também sai da idade de hoje: 220 − 65 = 155.
    // (0,8616 + 5,0765 × 95 ÷ 73) ÷ 0,34867 = 21,42.
    const byAge = { ...strap(continuous(4, 133)), restBpm: 60, restSource: 'parado' as const };
    expect(fitness(today, [byAge]).points[0].vo2max).toBe(21.4);
  });
});
