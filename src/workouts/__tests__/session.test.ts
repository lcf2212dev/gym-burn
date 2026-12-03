import type { TreadmillStore } from '@/treadmill/treadmill-context';
import type { TreadmillSample, TreadmillSnapshot } from '@/treadmill/types';
import { WorkoutSession } from '../session';
import { cueKey, pendingAction } from '../guidance';
import { FATIGUE_TIP } from '../gait';
import { currentCue, makePlan, metabolicCost, type Plan, type Profile, type Stage, type Workout } from '../model';
import type { WeightEntry } from '../evolution';
import { dailyTarget } from '../physiology';
import { parseReview, plateaus } from '../prompts';
import { assess, reviewLoad } from '../ai';
import {
  clearData,
  clearSource,
  deleteWorkout,
  readProfile,
  readWeights,
  readWorkouts,
  saveProfile,
  saveProfileWeighed,
  saveTrackChunk,
  saveWeights,
  saveWorkout,
} from '../storage';
import { dayKey } from '../rest';
import { TRACK_FLAGS, type TrackChunk } from '../track';

jest.mock('../ai', () => ({ assess: jest.fn(), reviewLoad: jest.fn() }));
jest.mock('../storage', () => ({
  clearData: jest.fn(),
  clearSource: jest.fn(),
  deleteWorkout: jest.fn(),
  readProfile: jest.fn(),
  readWorkouts: jest.fn(),
  saveWorkout: jest.fn(),
  saveProfile: jest.fn(),
  // O perfil e a pesagem do dia, gravados juntos.
  saveProfileWeighed: jest.fn(),
  // O registro de peso: o que `setup` mandar ler e a semente gravada quando ele vem vazio.
  readWeights: jest.fn(() => []),
  saveWeights: jest.fn(),
  // A prontidão do dia, medida parado.
  readReadiness: jest.fn(() => []),
  saveReadiness: jest.fn(),
  // A trilha por segundo: fora do registro do treino, gravada no checkpoint.
  pruneTracks: jest.fn(),
  saveTrackChunk: jest.fn(),
  readTrackChunks: jest.fn(() => []),
}));

type Reply = Awaited<ReturnType<typeof reviewLoad>>;

const T0 = 1_800_000_000_000;

// 36 anos: máxima estimada de 184. Em "Base aeróbica", faixa de 101 a 120 BPM.
// `history` são os treinos e `weights` o registro de peso que a abertura lê do banco.
function setup(
  profile: Profile = { age: 36, weightKg: 75, heightCm: 175 },
  { history = [], weights = [] }: { history?: Workout[]; weights?: WeightEntry[] } = {},
) {
  jest.useFakeTimers({ now: T0 });
  jest.mocked(readProfile).mockReturnValue(profile);
  jest.mocked(readWorkouts).mockReturnValue(history);
  jest.mocked(readWeights).mockReturnValue(weights);
  // Sem rede ou sem chave: a revisão segue com a conta do app.
  jest.mocked(reviewLoad).mockRejectedValue(new Error('Configure a chave DeepSeek em Perfil.'));
  const snapshot = {
    phase: 'connected',
    mode: 'ble',
    status: { consoleEvents: [], stoppedBySafetyKey: false },
    samples: [] as TreadmillSample[],
  } as unknown as TreadmillSnapshot;
  let notify = () => {};
  const store: TreadmillStore = {
    getSnapshot: () => snapshot,
    subscribe: (fn) => {
      notify = fn;
      return () => {};
    },
    actions: {} as TreadmillStore['actions'],
  };
  const session = new WorkoutSession(store);
  session.connect();
  let now = T0;
  // Horário fixo da última leitura de inclinação, para simular a telemetria velha; `undefined` = a de agora.
  let inclineAt: number | null | undefined;
  /**
   * Um segundo de esteira: avança o relógio, entrega uma amostra e deixa correr
   * o que ela disparou, como a resposta da IA. No aparelho cada notificação
   * chega numa tarefa própria. `extra` leva o que a cinta manda além do BPM:
   * os RR daquele segundo e a cadência da X2 Pro.
   */
  async function packet(
    speedKmh: number,
    bpm: number | null = null,
    incline = 0,
    strap = false,
    extra: Extra = {},
  ) {
    now += 1000;
    jest.advanceTimersByTime(1000);
    snapshot.samples = [
      ...snapshot.samples.slice(-299),
      {
        speedAt: now,
        inclineAt: inclineAt === undefined ? now : inclineAt,
        at: now,
        speedKmh,
        inclinationPercent: incline,
        heartRateBpm: bpm,
        ...(strap ? { heartRateSource: 'strap' as const } : {}),
        ...extra,
        energyKcal: null,
        distanceM: null,
      },
    ];
    notify();
    await flush();
  }
  const walk = async (seconds: number, speedKmh: number, bpm: number | null = null, incline = 0) => {
    for (let i = 0; i < seconds; i++) await packet(speedKmh, bpm, incline);
  };
  /**
   * Segundos de esteira com a leitura contínua da cinta em cada amostra. `bpm`
   * pode variar com o segundo (a partir de 0). `each` roda depois de cada um;
   * `extra`, se houver, dá os RR e a cadência de cada segundo.
   */
  const strap = async (
    seconds: number,
    speedKmh: number,
    bpm: number | ((second: number) => number),
    incline = 0,
    each = () => {},
    extra?: (second: number) => Extra,
  ) => {
    for (let i = 0; i < seconds; i++) {
      await packet(speedKmh, typeof bpm === 'number' ? bpm : bpm(i), incline, true, extra?.(i));
      each();
    }
  };
  /** Uma pegada no sensor com as leituras dadas, uma por segundo. */
  const hold = async (speedKmh: number, values: number[], incline = 0) => {
    for (const bpm of values) await packet(speedKmh, bpm, incline);
  };
  /** A partir daqui a inclinação para de chegar: a última leitura dela fica neste segundo. */
  const freezeIncline = () => {
    inclineAt = now;
  };
  return { session, snapshot, notify: () => notify(), walk, hold, strap, packet, freezeIncline };
}

/** O que a cinta manda numa amostra além do BPM. */
type Extra = Pick<TreadmillSample, 'rrMs' | 'cadenceSpm'>;

/**
 * Segundos de treino em que a pessoa segue o guia: a esteira nos alvos da etapa
 * em que a amostra vai cair, com a cinta (ou, com `strap` falso, o sensor de mão
 * lendo a cada segundo). `bpm` recebe a etapa, os segundos já feitos nela e o
 * índice dela.
 */
async function follow(
  t: ReturnType<typeof setup>,
  seconds: number,
  bpm: (stage: Stage, into: number, index: number) => number,
  each = () => {},
  strap = true,
) {
  for (let i = 0; i < seconds; i++) {
    const active = t.session.snapshot().active;
    if (!active?.plan) return;
    // A primeira amostra do treino não soma tempo: a seguinte cai no segundo de agora mais um.
    const elapsed = t.snapshot.samples.length ? Math.floor(active.totals.movingMs / 1000) + 1 : 0;
    const last = active.plan.stages.length - 1;
    const cue = currentCue(active.plan, elapsed) ?? { stage: active.plan.stages[last], into: 0, index: last };
    await t.packet(cue.stage.speed, bpm(cue.stage, cue.into, cue.index), cue.stage.incline, strap);
    each();
  }
}

/**
 * Os RR de um coração na FC dada, segundo a segundo: cada chamada devolve os
 * batimentos que caem naquele segundo, como a cinta os manda.
 */
function heart() {
  let phase = 0;
  return (bpm: number) => {
    const rr = Math.round(60000 / bpm);
    const out: number[] = [];
    phase += 1000;
    while (phase >= rr) {
      out.push(rr);
      phase -= rr;
    }
    return out;
  };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
/** Uma resposta da IA que só chega quando o teste quiser. */
function pendingReviews() {
  const pending: ((v: Reply) => void)[] = [];
  jest.mocked(reviewLoad).mockImplementation(
    () =>
      new Promise((r) => {
        pending.push(r);
      }),
  );
  return pending;
}
const coach = (session: WorkoutSession) => session.snapshot().coach;
const changes = (session: WorkoutSession) => session.snapshot().active?.changes;
// Planos curtos, a 5 km/h e 1%, com a faixa em 55–65% da FC máxima (101 a 120 BPM aos 36 anos).
const short = (warmup: number, reps: number, work: number, recovery: number): Plan => ({
  ...makePlan('Base aeróbica', { warmup, reps, work, recovery, cooldown: warmup }, 5, 1),
  objective: 'Base aeróbica',
  zone: [55, 65],
});
// Aquecimento de 120 s, um bloco de esforço de 6 min e volta à calma.
const continuous = () => short(2, 1, 6, 0);
// Aquecimento de 120 s, dois blocos de esforço de 120 s, cada um com 60 s de recuperação.
const intervals = () => short(2, 2, 2, 1);
// Aquecimento de 120 s e um bloco de esforço de 20 min: dá tempo de a carga estabilizar.
const long = () => short(2, 1, 20, 0);
const loads = (plan: Plan | null | undefined) => plan?.stages.map((s) => [s.speed, s.incline]);

// 41 anos: FC máxima de 179 e, no VO₂máx (90–95%), faixa de 161 a 170.
const vo2Profile: Profile = { age: 41, weightKg: 80, heightCm: 178 };
// Aquecimento de 120 s e tiros de 4 min a 6,6 km/h e 1%, com 3 min leves entre eles.
const vo2 = (reps: number): Plan => ({
  ...makePlan('VO₂máx', { warmup: 2, reps, work: 4, recovery: 3, cooldown: 2 }, 6.6, 1),
  objective: 'VO₂máx',
  zone: [90, 95],
});
// O 3º tiro de 22/11 como a cinta leu: médias de 132, 158, 171 e 177 por minuto, até 179 no fim.
const knots = [115, 149, 167, 175, 179];
const shot = (t: number) => {
  const i = Math.min(3, Math.floor(t / 60));
  return Math.round(knots[i] + ((knots[i + 1] - knots[i]) * (t - 60 * i)) / 60);
};
/** O primeiro segundo do tiro com a leitura acima de 170. */
const firstOver = Array.from({ length: 240 }, (_, t) => t).find((t) => shot(t) > 170)!;

/**
 * Os avisos que o app reabre sem ajuste novo, quando pede de novo uma redução
 * que não chegou ao painel. Depois de cada um a pessoa minimiza o aviso, como
 * quem o ignora: o seguinte tem de reabrir e tocar de novo, com outra chave.
 */
function realerts(session: WorkoutSession) {
  const seen: { at: number; stage: number; coach: string; key: string | null; reopened: boolean }[] = [];
  let since: number | null = null;
  let index = -1;
  let count = 0;
  const each = () => {
    const { guidance, active, minimizedCue } = session.snapshot();
    if (!guidance || !active) return;
    const n = active.changes?.length ?? 0;
    if (guidance.targetsSince !== since) {
      if (since !== null && guidance.index === index && n === count) {
        const key = cueKey(active.id, guidance, active.plan?.stages[guidance.index]);
        seen.push({ at: guidance.targetsSince, stage: guidance.index, coach: session.snapshot().coach, key, reopened: minimizedCue === null });
        session.minimizeCue(key);
      }
      since = guidance.targetsSince;
    }
    index = guidance.index;
    count = n;
  };
  return { seen, each };
}

beforeEach(() => {
  jest.clearAllMocks();
});
afterEach(() => {
  jest.useRealTimers();
});

it('encerra o guia uma vez, guarda o treino e não consulta a IA sem leituras', async () => {
  const { session, walk } = setup();
  session.start(makePlan('Base aeróbica', { warmup: 1, reps: 1, work: 3, recovery: 0, cooldown: 1 }, 4, 1));
  await walk(302, 5);
  expect(session.snapshot().active).toBeNull();
  expect(session.snapshot().history).toHaveLength(1);
  expect(session.snapshot().history[0]).toMatchObject({
    reason: 'Duração concluída',
    totals: { movingMs: 300000 },
  });
  expect(saveWorkout).toHaveBeenCalledWith(
    expect.objectContaining({ estimate: null, reason: 'Duração concluída' }),
  );
  // 5 min a 5 km/h no plano custam 3,3483 W/kg acima do repouso (LCDA): × 300 s × 75 kg ÷ 4184 = 18,0 kcal.
  // O repouso (Mifflin-St Jeor sem o sexo, 36 anos, 75 kg, 175 cm: 1585,75 kcal/dia) em 5 min: × 300 ÷ 86400 = 5,5.
  expect(coach(session)).toBe('Treino encerrado · cerca de 24 kcal, 18 acima do repouso');
  await flush();
  expect(assess).not.toHaveBeenCalled();
  expect(reviewLoad).not.toHaveBeenCalled();
  expect(session.snapshot().history[0].estimate?.level).toBe('Dados insuficientes');
});

it('registra o treino livre por etapa, preserva a sessão se a IA falhar e guarda a FC máxima ao reavaliar', async () => {
  const { session, walk, snapshot, notify } = setup();
  jest
    .mocked(assess)
    .mockRejectedValueOnce(new Error('sem rede'))
    .mockResolvedValue({ level: 'Em adaptação', summary: 'Primeira sessão.', maxBpm: 183 });
  await walk(200, 4, 105);
  snapshot.phase = 'idle';
  notify();
  await flush();
  const saved = session.snapshot().history[0];
  expect(saved).toMatchObject({ reason: 'Esteira desconectada', estimate: null, restBpm: 105 });
  expect(saved.log).toHaveLength(1);
  expect(saved.log![0]).toMatchObject({ ms: 199000, bpmCount: 200, top: 105 });
  // Os batimentos ficam também minuto a minuto, para a linha do tempo do painel.
  expect(saved.beats).toEqual([[6300, 60], [6300, 60], [6300, 60], [2100, 20]]);
  // E a carga medida: km/h × ms, % × ms e os ms de cada minuto em movimento.
  expect(saved.loads).toEqual([[236000, 0, 59000], [240000, 0, 60000], [240000, 0, 60000], [80000, 0, 20000]]);
  expect(session.snapshot().error).toBe('sem rede');
  // O treino livre não tem carga a rever: a IA não é consultada durante ele.
  expect(reviewLoad).not.toHaveBeenCalled();
  await session.evaluate(saved);
  expect(assess).toHaveBeenCalledTimes(2);
  expect(session.snapshot().history[0].estimate).toMatchObject({ level: 'Em adaptação', maxBpm: 183 });
});

it('lê a FC de repouso nas primeiras leituras do treino', async () => {
  const { session, walk } = setup();
  session.start(continuous());
  expect(session.snapshot().guidance?.bpmRequestedAt).not.toBeNull();
  await walk(3, 1);
  await walk(6, 1, 90);
  expect(session.snapshot().active?.restBpm).toBeNull();
  await walk(1, 1, 90);
  const active = session.snapshot().active!;
  // Sem cinta não há medida parado: vale o primeiro minuto andando, com os 15 bpm de desconto.
  expect(active).toMatchObject({ restBpm: 90, restSource: 'andando' });
  expect(active.hr).toEqual({ rest: 75, restSource: 'andando', max: 184, maxSource: 'idade' });
  expect(session.snapshot().stillSeconds).toBeNull();
  // O repouso entra no perfil do dia, mas a faixa continua nos percentuais da FC máxima.
  expect(dailyTarget(active.plan, active.profile, active.hr)).toMatchObject({ low: 101, high: 120 });
  // O aviso de batimentos fecha depois das 6 leituras.
  expect(session.snapshot().guidance?.bpmReceived).toBe(true);
});

it('com a cinta no peito o treino corre sem pedido de batimentos, mede o repouso e ajusta a carga', async () => {
  const { session, strap } = setup();
  // Aquecimento de 120 s a 4 km/h e um bloco de esforço de 6 min a 5 km/h e 1%.
  session.start(continuous());
  let asked = 0;
  const count = () => {
    if (pendingAction(session.snapshot().guidance) === 'bpm') asked++;
  };
  await strap(120, 4, 80, 0, count);
  // A FC de repouso sai das primeiras leituras, sem ninguém segurar o sensor.
  expect(session.snapshot().active?.restBpm).toBe(80);
  // Sem a IA, a revisão de 30 em 30 s segue com a conta do app e avisa no painel.
  expect(coach(session)).toBe('Etapa leve · 80 BPM');
  // No bloco de esforço, 10 bpm abaixo do teto. As revisões ainda pegam menos de 90 s na carga.
  await strap(70, 5, 110, 1, count);
  expect(coach(session)).toBe('10 bpm abaixo do teto · 110 BPM · menos de 90 s nesta carga');
  expect(changes(session)).toEqual([]);
  // Na revisão seguinte a carga sobe. Com repouso de 65, são 16 bpm por MET: os 6 bpm que cabem
  // (3 ficam reservados, a carga é nova) valem 0,37 MET.
  await strap(60, 5, 110, 1, count);
  expect(asked).toBe(0);
  expect(coach(session)).toBe('Sem IA · 10 bpm abaixo do teto · 110 BPM · carga aumentada');
  expect(session.snapshot().active?.plan?.stages[1]).toMatchObject({ speed: 5.2, incline: 1.5 });
  expect(changes(session)).toEqual([
    expect.objectContaining({ stage: 1, decision: 'aumentar inclinação', bpm: 110, from: [5, 1], to: [5.2, 1.5], by: 'app' }),
  ]);
  // As leituras da cinta ficam contadas à parte no registro.
  const totals = session.snapshot().active!.totals;
  expect(totals.bpmCount).toBe(250);
  expect(totals.strapCount).toBe(250);
});

it('com a cinta, a trava alivia o bloco de esforço nos primeiros segundos acima do teto', async () => {
  const { session, strap } = setup();
  session.start(continuous());
  await strap(120, 4, 80);
  // 119 BPM, a 1 do teto de 120: no alvo.
  await strap(100, 5, 119, 1);
  expect(coach(session)).toBe('No alvo · 119 BPM');
  // Dois segundos em 123 ainda não tiram a mediana dos últimos 5 s do teto.
  await strap(2, 5, 123, 1);
  expect(changes(session)).toEqual([]);
  // No terceiro, sim: a trava age sem esperar a mediana do minuto, a IA nem o minuto entre ajustes.
  // 6 bpm até 3 abaixo do teto e mais os 4 que o BPM subiu em 30 s: 10 bpm, a 20,6 bpm por MET.
  await strap(1, 5, 123, 1);
  expect(coach(session)).toBe('Acima do teto · 123 BPM · carga reduzida');
  expect(changes(session)).toEqual([
    expect.objectContaining({ stage: 1, decision: 'reduzir velocidade', bpm: 123, from: [5, 1], by: 'trava' }),
  ]);
  const [eased] = changes(session)!;
  const cut = metabolicCost(5, 1) - metabolicCost(...eased.to!);
  expect(cut).toBeGreaterThanOrEqual(10 / 20.6 - 0.03);
  expect(cut).toBeLessThan(10 / 20.6 + 0.1);
});

it('junto do teto a trava tem folga: 1 ou 2 bpm de excesso só contam depois de 15 s seguidos', async () => {
  const { session, strap } = setup();
  session.start(continuous());
  await strap(120, 4, 80);
  await strap(100, 5, 119, 1);
  // Em 27/11 o BPM do momento foi a 162 por 5 s, num teto de 161, e voltou sozinho a 158 na mesma
  // carga; a trava cortou a carga do bloco, que terminou abaixo do alvo. Aqui, 9 s em 121 (teto + 1)
  // e de volta: nada muda.
  await strap(9, 5, 121, 1);
  await strap(20, 5, 119, 1);
  expect(changes(session)).toEqual([]);
  // 2 bpm acima: a leitura do momento passa do teto no 3º segundo, e a trava espera 15 s seguidos dali.
  await strap(17, 5, 122, 1);
  expect(changes(session)).toEqual([]);
  await strap(1, 5, 122, 1);
  expect(changes(session)).toEqual([expect.objectContaining({ stage: 1, bpm: 122, from: [5, 1], by: 'trava' })]);
  expect(coach(session)).toBe('Acima do teto · 122 BPM · carga reduzida');
});

it('a folga da trava recomeça quando o BPM volta ao teto, e 3 bpm de excesso não esperam', async () => {
  const { session, strap } = setup();
  session.start(continuous());
  await strap(120, 4, 80);
  await strap(100, 5, 119, 1);
  // 14 s acima do teto, 6 s nele, mais 8 s acima: nenhum trecho chegou aos 15 s seguidos.
  await strap(14, 5, 122, 1);
  await strap(6, 5, 120, 1);
  await strap(8, 5, 122, 1);
  expect(changes(session)).toEqual([]);
  // A FC dispara: com 3 bpm de excesso a trava age nos primeiros segundos, como antes.
  await strap(3, 5, 124, 1);
  expect(changes(session)).toEqual([expect.objectContaining({ stage: 1, bpm: 124, by: 'trava' })]);
});

it('nas etapas leves a trava não age, e segundos acima do teto não mudam a mediana do minuto', async () => {
  const { session, strap } = setup();
  // Aquecimento de 300 s: a FC passa do teto da faixa sem que o aquecimento seja um bloco de esforço.
  session.start(short(5, 1, 6, 0));
  await strap(60, 4, 119);
  // 9 segundos em 123 e de volta a 119: a trava não age no aquecimento, e a mediana não sai da faixa.
  await strap(9, 4, 123);
  await strap(60, 4, 119);
  expect(changes(session)).toEqual([]);
  expect(coach(session)).toBe('Na faixa · 119 BPM');
  // 123 de verdade, por mais de meio minuto: aí a regra local alivia, como em qualquer etapa.
  await strap(70, 4, 123);
  expect(coach(session)).toBe('Acima da faixa · 123 BPM · carga reduzida');
  expect(changes(session)).toEqual([expect.objectContaining({ stage: 0, bpm: 123, by: 'app' })]);
});

it('depois de um alívio a trava espera 1 minuto, e até 3 minutos só age com 3 bpm de excesso e o BPM sem cair', async () => {
  const { session, strap } = setup();
  session.start(continuous());
  await strap(120, 4, 80);
  await strap(60, 5, 118, 1);
  await strap(3, 5, 123, 1);
  expect(changes(session)).toHaveLength(1);
  const [{ to }] = changes(session)!;
  const [speed, incline] = to!;
  // Nos 30 s seguintes nada dispara, nem 7 bpm acima do teto.
  await strap(20, speed, 127, incline);
  expect(changes(session)).toHaveLength(1);
  // Passados os 30 s, 1 bpm acima do teto é o alívio ainda fazendo efeito.
  await strap(15, speed, 121, incline);
  expect(changes(session)).toHaveLength(1);
  // 4 bpm acima, mas caindo em relação a 30 s atrás (127): também espera.
  await strap(5, speed, 124, incline);
  expect(changes(session)).toHaveLength(1);
  // Quando o BPM de 30 s atrás já é o 121, os mesmos 124 são subida, mas o coração ainda está
  // respondendo ao corte: a trava só corta de novo 1 minuto depois dele.
  await strap(15, speed, 124, incline);
  expect(changes(session)).toHaveLength(1);
  await strap(6, speed, 124, incline);
  expect(changes(session)).toHaveLength(2);
  expect(changes(session)![1].second - changes(session)![0].second).toBe(60);
  expect(changes(session)![1]).toMatchObject({ bpm: 124, by: 'trava', from: to });
  expect(coach(session)).toBe('Acima do teto · 124 BPM · carga reduzida');
});

it('depois de um aumento a trava age na hora, sem esperar o minuto entre ajustes', async () => {
  const { session, strap } = setup();
  session.start(continuous());
  await strap(120, 4, 80);
  await strap(130, 5, 110, 1);
  expect(changes(session)).toEqual([expect.objectContaining({ decision: 'aumentar inclinação', by: 'app' })]);
  // Dez segundos depois do aumento o BPM passa do teto: a trava não espera.
  await strap(7, 5.2, 110, 1.5);
  await strap(3, 5.2, 125, 1.5);
  expect(changes(session)).toHaveLength(2);
  expect(changes(session)![1]).toMatchObject({ bpm: 125, by: 'trava', from: [5.2, 1.5] });
});

it('com a carga já no mínimo a trava só avisa no painel', async () => {
  const { session, strap } = setup();
  // Um bloco de esforço a 1 km/h e plano: não há velocidade nem rampa para tirar.
  const plan = continuous();
  plan.stages[1] = { ...plan.stages[1], speed: 1, incline: 0 };
  session.start(plan);
  await strap(120, 4, 80);
  await strap(3, 1, 130, 0);
  expect(coach(session)).toBe('Acima do teto · 130 BPM · carga já no mínimo');
  expect(changes(session)).toEqual([]);
});

it('um alívio de etapa leve não segura a trava do bloco seguinte', async () => {
  const { session, strap } = setup();
  session.start(intervals());
  await strap(120, 4, 80);
  // 112 no fim do tiro: com a pausa curta a previsão é 117, e a decisão entre tiros não mexe na carga.
  await strap(120, 5, 112, 1);
  // A recuperação, ainda acima do teto, é aliviada pela regra do app pouco antes do 2º tiro.
  await strap(58, 4, 126);
  expect(changes(session)).toEqual([expect.objectContaining({ stage: 2, by: 'app' })]);
  // No 2º tiro, 1 bpm acima do teto já basta: o alívio da recuperação não conta para ele.
  await strap(5, 5, 121, 1);
  expect(changes(session)![1]).toMatchObject({ stage: 3, bpm: 121, by: 'trava' });
});

it('a trava cancela a revisão da IA que ainda não voltou', async () => {
  const { session, strap } = setup();
  const pending = pendingReviews();
  session.start(continuous());
  // No aquecimento, abaixo da faixa, a IA nem é consultada. No bloco, 10 bpm abaixo do teto e com a
  // FC estável, ela é consultada quando a carga pode subir (90 s nos alvos), e a revisão fica esperando.
  await strap(120, 4, 80);
  expect(pending).toHaveLength(0);
  for (let i = 0; i < 150 && !pending.length; i++) await strap(1, 5, 110, 1);
  const asked = jest.mocked(reviewLoad).mock.calls.length;
  expect(asked).toBe(1);
  expect(jest.mocked(reviewLoad).mock.calls[0][0].allowed).toEqual(['manter', 'aumentar']);
  expect(coach(session)).toBe('IA analisando 110 BPM…');
  await strap(3, 5, 125, 1);
  expect(jest.mocked(reviewLoad).mock.calls[asked - 1][1]?.signal?.aborted).toBe(true);
  expect(coach(session)).toBe('Acima do teto · 125 BPM · carga reduzida');
  const corrected = session.snapshot().active?.plan?.stages[1];
  // A resposta pedida para a carga antiga chega depois e não muda nada.
  pending[asked - 1]({ decision: 'aumentar', bpm: 6, reason: '10 bpm abaixo do teto' });
  await flush();
  expect(session.snapshot().active?.plan?.stages[1]).toEqual(corrected);
  expect(coach(session)).toBe('Acima do teto · 125 BPM · carga reduzida');
  expect(changes(session)).toEqual([expect.objectContaining({ by: 'trava' })]);
});

it('a IA revê a carga a cada 30 s: aumenta, mantém e reduz com o motivo dela, dentro dos limites do app', async () => {
  const { session, walk, strap } = setup();
  session.start(continuous());
  await walk(121, 4);
  await walk(100, 5, null, 1);
  // Com 90 s nos alvos e 10 bpm abaixo do teto, a regra local subiria 6 bpm: é o limite da IA. Pelo
  // sensor de mão não há BPM do momento nem projeção, e na faixa, sem passar do teto, reduzir não entra.
  jest
    .mocked(reviewLoad)
    .mockResolvedValueOnce({ decision: 'aumentar', bpm: 20, reason: '10 bpm abaixo do teto, BPM estável' });
  await walk(6, 5, 110, 1);
  expect(jest.mocked(reviewLoad).mock.calls[0][0]).toMatchObject({
    index: 1,
    allowed: ['manter', 'aumentar'],
    maxRaiseBpm: 6,
    live: null,
    features: { median: 110 },
  });
  // Os 20 bpm pedidos ficam nos 6 que cabem: a mesma carga que a regra local daria.
  expect(coach(session)).toBe('IA · carga aumentada · 10 bpm abaixo do teto, BPM estável');
  expect(session.snapshot().active?.plan?.stages[1]).toMatchObject({ speed: 5.2, incline: 1.5 });
  expect(changes(session)).toEqual([
    expect.objectContaining({ decision: 'aumentar inclinação', bpm: 110, from: [5, 1], to: [5.2, 1.5], by: 'ia' }),
  ]);
  // Com a cinta, na carga nova: a FC sobe de 108 a 115, a 5 do teto, e a projeção do fim do bloco
  // passa dele. Um minuto depois do ajuste a IA pode reduzir, e mantém.
  jest.mocked(reviewLoad).mockResolvedValueOnce({ decision: 'manter', bpm: 0, reason: 'BPM no alvo' });
  await strap(36, 5.2, 108, 1.5);
  await strap(24, 5.2, 115, 1.5);
  expect(jest.mocked(reviewLoad).mock.calls[1][0]).toMatchObject({ allowed: ['manter', 'reduzir'], maxRaiseBpm: 0 });
  expect(coach(session)).toBe('IA · BPM no alvo');
  expect(changes(session)).toHaveLength(1);
  // Na revisão seguinte, com a FC ainda subindo, a IA antecipa o teto e reduz. Os 40 bpm pedidos
  // ficam em 15, a 15 bpm por MET.
  jest.mocked(reviewLoad).mockResolvedValueOnce({ decision: 'reduzir', bpm: 40, reason: 'vai passar do teto' });
  await strap(30, 5.2, 118, 1.5);
  expect(jest.mocked(reviewLoad).mock.calls[2][0].allowed).toEqual(['manter', 'reduzir']);
  expect(coach(session)).toBe('IA · carga reduzida · vai passar do teto');
  expect(changes(session)).toHaveLength(2);
  const reduced = changes(session)![1];
  expect(reduced).toMatchObject({ decision: expect.stringMatching(/^reduzir/), bpm: 118, from: [5.2, 1.5], by: 'ia' });
  const cut = metabolicCost(5.2, 1.5) - metabolicCost(...reduced.to!);
  expect(cut).toBeGreaterThanOrEqual(1 - 0.03);
  expect(cut).toBeLessThan(1 + 0.1);
});

it('a IA não é consultada quando só poderia manter: etapa leve ou bloco abaixo da faixa sem aumento possível', async () => {
  const { session, strap } = setup();
  jest.mocked(reviewLoad).mockClear();
  jest.mocked(reviewLoad).mockResolvedValue({ decision: 'manter', bpm: 0, reason: 'nada a fazer' });
  session.start(continuous());
  // Aquecimento de 120 s com o BPM abaixo da faixa (101 a 120): reduzir não é aceito, aumentar também
  // não. Em 27/11 foram 59 consultas assim, de 71, e todas voltaram "manter".
  await strap(120, 4, 90);
  expect(reviewLoad).not.toHaveBeenCalled();
  expect(coach(session)).toBe('Etapa leve · 90 BPM');
  // No bloco, abaixo da faixa e com menos de 90 s na carga: ainda não há o que decidir.
  await strap(60, 5, 95, 1);
  expect(reviewLoad).not.toHaveBeenCalled();
  expect(coach(session)).toBe('25 bpm abaixo do teto · 95 BPM · menos de 90 s nesta carga');
  // Com a carga podendo subir, a IA volta a ser consultada.
  await strap(60, 5, 95, 1);
  expect(reviewLoad).toHaveBeenCalledTimes(1);
  expect(jest.mocked(reviewLoad).mock.calls[0][0]).toMatchObject({ allowed: ['manter', 'aumentar'] });
});

it('sem resposta da IA em 28 s, ou com erro, vale a decisão do app', async () => {
  const { session, walk } = setup();
  // A chamada estoura o tempo: a IA desiste depois de 28 s, sem nova tentativa.
  jest.mocked(reviewLoad).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error('Falha de conexão com a DeepSeek. Tente novamente.')), 28_000);
      }),
  );
  session.start(continuous());
  await walk(121, 4);
  await walk(100, 5, null, 1);
  await walk(6, 5, 110, 1);
  expect(coach(session)).toBe('IA analisando 110 BPM…');
  await walk(27, 5, null, 1);
  expect(changes(session)).toEqual([]);
  await walk(1, 5, null, 1);
  expect(coach(session)).toBe('Sem IA · 10 bpm abaixo do teto · 110 BPM · carga aumentada');
  expect(changes(session)).toEqual([expect.objectContaining({ decision: 'aumentar inclinação', by: 'app' })]);
  expect(reviewLoad).toHaveBeenCalledTimes(1);
});

it('uma revisão não começa com outra ainda sem resposta, e a de outra etapa é descartada', async () => {
  const { session, strap } = setup();
  const pending = pendingReviews();
  session.start(continuous());
  // 110 BPM no aquecimento, dentro da faixa (101 a 120): numa etapa leve a IA não é consultada.
  await strap(45, 4, 110);
  expect(reviewLoad).not.toHaveBeenCalled();
  // O BPM do momento passa do teto, com a mediana do minuto ainda na faixa: a IA pode reduzir, e é consultada.
  for (let i = 0; i < 30 && !pending.length; i++) await strap(1, 4, 122);
  expect(reviewLoad).toHaveBeenCalledTimes(1);
  expect(jest.mocked(reviewLoad).mock.calls[0][0].allowed).toEqual(['manter', 'reduzir']);
  // 40 s depois a primeira ainda não voltou: nenhuma outra é pedida.
  await strap(35, 4, 110);
  await strap(5, 4, 122);
  expect(reviewLoad).toHaveBeenCalledTimes(1);
  // Com a resposta, a revisão seguinte sai na amostra seguinte.
  pending[0]({ decision: 'manter', bpm: 0, reason: 'etapa leve' });
  await flush();
  expect(coach(session)).toBe('IA · etapa leve');
  await strap(1, 4, 122);
  expect(reviewLoad).toHaveBeenCalledTimes(2);
  // A etapa muda antes da resposta: a chamada é cancelada e a resposta, ignorada.
  await strap(20, 5, 110, 1);
  expect(session.snapshot().guidance?.index).toBe(1);
  expect(jest.mocked(reviewLoad).mock.calls[1][1]?.signal?.aborted).toBe(true);
  expect(coach(session)).toBe('');
  pending[1]({ decision: 'reduzir', bpm: 10, reason: 'acima do teto' });
  await flush();
  expect(changes(session)).toEqual([]);
  expect(session.snapshot().active?.plan?.stages[1]).toMatchObject({ speed: 5, incline: 1 });
});

it('o treino de 24/11: quem não segue o corte não leva outro por cima, e a carga que mantém na faixa vira o alvo', async () => {
  // Dois blocos de 6 min a 5,2 km/h e 2,5%. A IA pede 15 bpm a menos em toda revisão de bloco
  // até a adoção, como em 24/11 (todos os cortes daquele dia foram dela).
  const run = async (incline: number) => {
    const t = setup();
    let adopted = false;
    jest.mocked(reviewLoad).mockImplementation(async (input) =>
      input.load.stage.measure || adopted
        ? { decision: 'manter', bpm: 0, reason: 'no alvo' }
        : { decision: 'reduzir', bpm: 15, reason: 'vai passar do teto' },
    );
    const plan = short(2, 2, 6, 1);
    plan.stages = plan.stages.map((s) => (s.measure ? s : { ...s, speed: 5.2, incline: 2.5 }));
    t.session.start(plan);
    await t.strap(120, 4, 80);
    // A FC sobe do aquecimento até o alvo (117 a 120 BPM), e a projeção do fim do bloco passa do teto:
    // a IA corta. A pessoa fica no alvo e ignora os cortes.
    for (let i = 0; i < 120 && !changes(t.session)!.length; i++)
      await t.strap(1, 5.2, Math.min(118, 100 + Math.floor(i / 2)), 2.5);
    const [cut] = changes(t.session)!;
    expect(cut).toMatchObject({ stage: 1, by: 'ia', from: [5.2, 2.5] });
    const first = cut.to!;
    // O corte vale também para o 2º bloco, que custava mais.
    expect(loads(t.session.snapshot().active?.plan)![3]).toEqual(first);
    // A pessoa segue na carga de antes (ou sobe a rampa): os pedidos seguintes partem da carga
    // medida, o alvo já é mais leve que eles e nada muda. O alvo nunca desce do primeiro corte.
    const speeds: number[] = [];
    const watch = () => {
      const stage = t.session.snapshot().active!.plan!.stages[1];
      speeds.push(stage.speed);
      adopted ||= !!changes(t.session)!.find((c) => c.by === 'pessoa');
    };
    const asked = jest.mocked(reviewLoad).mock.calls.length;
    // O BPM oscila: cai a 112 por 20 s e volta a 118. A volta conta como subida, a carga medida mudou há
    // menos de 4 minutos, e a projeção passa do teto: a IA pede outro corte.
    await t.strap(110, 5.2, (s) => (s >= 50 && s < 70 ? 112 : 118), incline, watch);
    expect(jest.mocked(reviewLoad).mock.calls.length).toBeGreaterThan(asked);
    expect(changes(t.session)).toHaveLength(1);
    expect(coach(t.session)).toBe('IA · ajuste a esteira aos alvos · vai passar do teto');
    expect(Math.min(...speeds)).toBe(first[0]);
    // 120 s seguidos acima do alvo, com o BPM na faixa: a carga dela vira o alvo, sem aviso de ajuste.
    for (let i = 0; i < 30 && !adopted; i++) await t.strap(1, 5.2, 118, incline, watch);
    const [, adoption] = changes(t.session)!;
    expect(adoption).toMatchObject({ stage: 1, decision: 'adotar carga', bpm: 118, from: first, to: [5.2, incline], by: 'pessoa' });
    expect(adoption.second - cut.second).toBeGreaterThanOrEqual(120);
    expect(adoption.second - cut.second).toBeLessThanOrEqual(122);
    const { active, guidance } = t.session.snapshot();
    expect(guidance).toMatchObject({ speedReached: true, inclineReached: true });
    expect(pendingAction(guidance)).toBeNull();
    expect(coach(t.session)).toMatch(/^Alvo ajustado à esteira · 5,2 km\/h e /);
    // Só a etapa em curso: o 2º bloco segue no corte, como depois de um aumento.
    expect(loads(active?.plan)).toEqual([[4, 0], [5.2, incline], [4, 0], first, [4, 0], [4, 0]]);
    return t;
  };
  await run(2.5);
  const t = await run(5);
  // Nos alvos de novo, as regras voltam a valer: a revisão seguinte que consulta a IA (o BPM oscila
  // outra vez, e a volta dele projeta o fim acima do teto) já vê a esteira nos alvos, e o tempo na
  // carga conta desde que a pessoa chegou a ela.
  const asked = jest.mocked(reviewLoad).mock.calls.length;
  await t.strap(60, 5.2, (s) => (s >= 20 && s < 40 ? 112 : 118), 5);
  expect(jest.mocked(reviewLoad).mock.calls.length).toBeGreaterThan(asked);
  const last = jest.mocked(reviewLoad).mock.calls.at(-1)![0];
  expect(last.load).toMatchObject({ reached: true, stage: { speed: 5.2, incline: 5 } });
  expect(last.load.secondsAtLoad).toBeGreaterThanOrEqual(120);
});

it('a carga só é adotada com o BPM no teto ou abaixo dele os 120 s inteiros, na lona, e fora dos tiros', async () => {
  const start = async (plan: Plan) => {
    const t = setup();
    jest.mocked(reviewLoad).mockImplementation(async () => ({ decision: 'manter', bpm: 0, reason: 'no alvo' }));
    t.session.start(plan);
    await t.strap(120, 4, 80);
    return t;
  };
  // Acima do alvo de 5 km/h e 1%, com 4 s acima do teto no meio: a conta recomeça dali.
  const above = await start(long());
  await above.strap(100, 5.2, 116, 2);
  await above.strap(4, 5.2, 126, 2);
  await above.strap(100, 5.2, 116, 2);
  expect(changes(above.session)!.filter((c) => c.by === 'pessoa')).toEqual([]);
  // Numa carga mais leve que o alvo, nada é adotado: é o corte que a pessoa ainda não fez.
  const lighter = await start(long());
  await lighter.strap(150, 4.6, 110, 0);
  expect(changes(lighter.session)).toEqual([]);
  // Num tiro a carga não sobe no meio, nem pela adoção.
  const shots = await start(short(2, 2, 4, 1));
  await shots.strap(150, 5.2, 110, 2);
  expect(changes(shots.session)).toEqual([]);
  // Correr num bloco de caminhada não vira alvo: as equações das duas não se comparam.
  const jog = await start(long());
  await jog.strap(150, 6.5, 112, 0);
  expect(changes(jog.session)).toEqual([]);
  // Sem leitura de BPM não se sabe se ela passou do teto: com o sensor de mão, entre as pegadas, a
  // conta recomeça, e uma pegada depois de 150 s não basta.
  const blind = await start(long());
  await blind.walk(150, 5.2, null, 2);
  await blind.hold(5.2, [110, 110, 110, 110, 110, 110, 110, 110], 2);
  expect(changes(blind.session)).toEqual([]);
  // Entre 5,2 e 6 km/h não há alvo: vale 5,2 km/h com a mesma rampa. A esteira não está nele, mas a
  // carga foi escolha da pessoa: o aviso de ajuste não abre nem toca. Os aumentos esperam a esteira
  // num alvo válido.
  const between = await start(long());
  for (let i = 0; i < 160 && !changes(between.session)!.length; i++) await between.strap(1, 5.6, 112, 1.5);
  expect(changes(between.session)).toEqual([expect.objectContaining({ from: [5, 1], to: [5.2, 1.5], by: 'pessoa' })]);
  const { guidance } = between.session.snapshot();
  expect(guidance).toMatchObject({ speedReached: false, inclineReached: true });
  expect(pendingAction(guidance)).toBeNull();
  await between.strap(60, 5.6, 112, 1.5);
  expect(changes(between.session)).toHaveLength(1);
  expect(pendingAction(between.session.snapshot().guidance)).toBeNull();
});

it('com a esteira já abaixo de 3 km/h a trava não corta, e os blocos seguintes não herdam essa carga', async () => {
  const { session, strap } = setup();
  const plan = short(2, 3, 6, 1);
  session.start(plan);
  await strap(120, 4, 80);
  await strap(60, 5, 110, 1);
  // A pessoa baixa a esteira a 2 km/h por conta própria, e o BPM ainda está acima do teto.
  await strap(10, 2, 125, 0);
  expect(changes(session)).toEqual([]);
  // A carga não está "no mínimo": a esteira é que já está abaixo do piso.
  expect(coach(session)).toBe('Acima do teto · 125 BPM · carga já abaixo do piso de 3 km/h');
  expect(loads(session.snapshot().active?.plan)).toEqual(loads(plan));
});

it('abaixo de 3 km/h e com rampa, a trava corta a rampa, e o corte abaixo do piso fica no bloco', async () => {
  const { session, strap } = setup();
  const plan = short(2, 3, 6, 1);
  plan.stages = plan.stages.map((s) => (s.measure ? s : { ...s, speed: 5.2, incline: 5 }));
  session.start(plan);
  await strap(120, 4, 80);
  await strap(60, 5.2, 110, 5);
  // A pessoa baixa a velocidade a 2,8 km/h e deixa a rampa em 5%, com o BPM acima do teto.
  await strap(10, 2.8, 125, 5);
  const [cut] = changes(session)!;
  expect(cut).toMatchObject({ stage: 1, by: 'trava', from: [5.2, 5] });
  expect(cut.to![0]).toBe(2.8);
  expect(cut.to![1]).toBeLessThan(5);
  expect(coach(session)).toBe('Acima do teto · 125 BPM · carga reduzida');
  // Os blocos seguintes não herdam um alvo abaixo de 3 km/h: ficam como estavam.
  expect(loads(session.snapshot().active?.plan)!.slice(3)).toEqual(loads(plan)!.slice(3));
});

it('uma pausa no meio zera a conta da carga mantida', async () => {
  const { session, strap } = setup();
  jest.mocked(reviewLoad).mockImplementation(async () => ({ decision: 'manter', bpm: 0, reason: 'no alvo' }));
  session.start(long());
  await strap(120, 4, 80);
  // 100 s acima do alvo, 3 min de lona parada, e a volta na mesma carga.
  await strap(100, 5.2, 112, 2);
  await strap(180, 0, 100, 2);
  await strap(60, 5.2, 112, 2);
  expect(changes(session)).toEqual([]);
  // Os 120 s contam de novo desde a volta.
  for (let i = 0; i < 90 && !changes(session)!.length; i++) await strap(1, 5.2, 112, 2);
  expect(changes(session)).toEqual([expect.objectContaining({ by: 'pessoa', to: [5.2, 2] })]);
});

it('uma carga adotada não entra no piso da corrida que os blocos seguintes herdam', async () => {
  const { session, strap } = setup();
  let adopted = false;
  jest.mocked(reviewLoad).mockImplementation(async (input) =>
    input.load.stage.measure || !adopted
      ? { decision: 'manter', bpm: 0, reason: 'no alvo' }
      : { decision: 'reduzir', bpm: 15, reason: 'vai passar do teto' },
  );
  // Dois blocos de corrida de 6 min a 6,6 km/h e 1%.
  const plan = short(2, 2, 6, 1);
  plan.stages = plan.stages.map((s) => (s.measure ? s : { ...s, speed: 6.6, incline: 1 }));
  session.start(plan);
  await strap(120, 4, 80);
  // A pessoa corre a 7 km/h plano, com o BPM na faixa, e essa carga vira o alvo do 1º bloco.
  for (let i = 0; i < 200 && !adopted; i++) {
    await strap(1, 7, 112, 0);
    adopted = !!changes(session)!.find((c) => c.by === 'pessoa');
  }
  expect(changes(session)).toEqual([expect.objectContaining({ by: 'pessoa', from: [6.6, 1], to: [7, 0] })]);
  // Um corte grande da IA tira a pessoa da corrida. O 2º bloco herda o piso da corrida pelas cargas
  // que o app decidiu (6 km/h com 1%), e não pela rampa que a pessoa escolheu (0%).
  for (let i = 0; i < 60 && changes(session)!.length < 2; i++) await strap(1, 7, 112, 0);
  const [, cut] = changes(session)!;
  expect(cut).toMatchObject({ by: 'ia', from: [7, 0] });
  expect(cut.to![0]).toBeLessThan(6);
  expect(loads(session.snapshot().active?.plan)![3]).toEqual([6, 1]);
});

it('com o BPM do momento abaixo da faixa a IA não pode reduzir, e uma resposta "reduzir" fica com a regra do app', async () => {
  const { session, strap } = setup();
  // A resposta passa pela mesma validação da chamada real: fora de `allowed`, é recusada.
  jest.mocked(reviewLoad).mockImplementation(async (input) =>
    parseReview(input.allowed)({ decision: 'reduzir', bpm: 15, reason: 'vai passar do teto' }),
  );
  session.start(long());
  await strap(120, 4, 80);
  // 95 BPM no bloco, abaixo do piso de 101, nos primeiros 80 s da carga: nem reduzir nem aumentar são
  // aceitos, e a IA não é consultada.
  await strap(80, 5, 95, 1);
  expect(jest.mocked(reviewLoad).mock.calls.filter(([input]) => !input.load.stage.measure)).toEqual([]);
  expect(changes(session)).toEqual([]);
  expect(coach(session)).toBe('25 bpm abaixo do teto · 95 BPM · menos de 90 s nesta carga');
  // Com 90 s nos alvos a regra do app sobe a carga; a IA pode aumentar, mas não reduzir.
  await strap(40, 5, 95, 1);
  expect(jest.mocked(reviewLoad).mock.calls.at(-1)![0].allowed).toEqual(['manter', 'aumentar']);
  expect(changes(session)).toEqual([expect.objectContaining({ decision: expect.stringMatching(/^aumentar/), by: 'app' })]);
});

it('a resposta da IA que chega depois de a pessoa mexer na esteira não é aplicada', async () => {
  const { session, strap } = setup();
  const pending = pendingReviews();
  session.start(long());
  await strap(120, 4, 80);
  // O aquecimento, abaixo da faixa, não tem consulta: a primeira é a do bloco. A FC sobe 1 bpm a cada
  // 3 s, até 118, e a projeção do fim do bloco passa do teto.
  let second = 0;
  const climb = () => Math.min(118, 100 + Math.floor(second++ / 3));
  for (let i = 0; i < 60 && pending.length < 1; i++) await strap(1, 5, climb(), 1);
  expect(pending).toHaveLength(1);
  // Em 20 s, ainda dentro dos 28 s da revisão, a pessoa baixa a rampa por conta própria.
  await strap(20, 5, climb, 0);
  pending[0]({ decision: 'reduzir', bpm: 10, reason: 'vai passar do teto' });
  await flush();
  expect(changes(session)).toEqual([]);
  expect(coach(session)).toBe('A esteira mudou durante a análise · a próxima revisão decide');
  // Na mesma carga do pedido, com a FC ainda subindo, a resposta vale.
  await strap(15, 5, climb, 0);
  expect(pending).toHaveLength(2);
  pending[1]({ decision: 'reduzir', bpm: 5, reason: 'vai passar do teto' });
  await flush();
  expect(changes(session)).toEqual([expect.objectContaining({ by: 'ia', from: [5, 1] })]);
});

it('num tiro curto a carga não sobe no meio, nem pela regra local nem pela IA', async () => {
  const { session, strap } = setup();
  // Tiros de 4 min a 5 km/h e 1%, com 1 min leve entre eles.
  session.start(short(2, 2, 4, 1));
  await strap(120, 4, 80);
  // Abaixo do piso, nos alvos há mais de 90 s: num bloco longo a carga subiria.
  await strap(150, 5, 95, 1);
  expect(coach(session)).toBe('25 bpm abaixo do teto · 95 BPM · tiro curto: a carga não sobe no meio');
  expect(changes(session)).toEqual([]);
  // A IA também não pode aumentar, nem reduzir com o BPM abaixo da faixa: sem nada a decidir, ela nem
  // é consultada no tiro.
  expect(jest.mocked(reviewLoad).mock.calls.filter(([input]) => input.index === 1)).toEqual([]);
  // Com o BPM na faixa e subindo depressa, a projeção do fim do tiro passa do teto: ela é consultada, e
  // a lista do que pode decidir não traz o aumento.
  await strap(40, 5, 112, 1);
  const calls = jest.mocked(reviewLoad).mock.calls;
  expect(calls[calls.length - 1][0]).toMatchObject({
    load: { short: true, secondsAtLoad: expect.any(Number) },
    allowed: ['manter', 'reduzir'],
    maxRaiseBpm: 0,
  });
  expect(calls[calls.length - 1][0].load.secondsAtLoad).toBeGreaterThanOrEqual(90);
});

it('só uma redução passa aos blocos seguintes, aos que custam mais que a carga nova; um aumento fica no bloco', async () => {
  const { session, walk, hold } = setup();
  const plan = short(2, 3, 6, 1);
  // Três blocos de 6 min: os dois primeiros a 5 km/h e 1% e o terceiro mais leve.
  plan.stages[5] = { ...plan.stages[5], speed: 4.5, incline: 0 };
  session.start(plan);
  await walk(121, 4);
  await walk(100, 5, null, 1);
  await walk(6, 5, 110, 1);
  // O aumento do primeiro bloco não passa aos outros, nem ao bloco igual a ele.
  expect(changes(session)).toEqual([expect.objectContaining({ stage: 1, decision: 'aumentar inclinação', by: 'app' })]);
  expect(loads(session.snapshot().active?.plan)).toEqual([[4, 0], [5.2, 1.5], [4, 0], [5, 1], [4, 0], [4.5, 0], [4, 0], [4, 0]]);
  // Um minuto depois o BPM passa do teto: a redução vale para o segundo bloco, que custa mais
  // que a carga nova, e não para o terceiro, que custa menos.
  await walk(54, 5.2, null, 1.5);
  await hold(5.2, [125, 125, 125, 125, 125, 125], 1.5);
  const [, eased] = changes(session)!;
  expect(eased).toMatchObject({ stage: 1, decision: expect.stringMatching(/^reduzir/), by: 'app' });
  const [speed, incline] = eased.to!;
  expect(metabolicCost(speed, incline)).toBeGreaterThan(metabolicCost(4.5, 0));
  expect(metabolicCost(speed, incline)).toBeLessThan(metabolicCost(5, 1));
  expect(loads(session.snapshot().active?.plan)).toEqual([[4, 0], [speed, incline], [4, 0], [speed, incline], [4, 0], [4.5, 0], [4, 0], [4, 0]]);
});

it('o aumento de uma corrida com rampa antiga acima de 2% baixa a rampa, mas continua sendo aumento', async () => {
  const { session, strap } = setup();
  const plan = short(2, 2, 6, 1);
  plan.stages = plan.stages.map((s) => (s.measure ? s : { ...s, speed: 8, incline: 3 }));
  session.start(plan);
  await strap(120, 4, 80);
  for (let i = 0; i < 200 && !changes(session)!.length; i++) await strap(1, 8, 110, 3);
  // A rampa volta a 2% e a velocidade compensa: o registro diz "reduzir inclinação", mas a carga subiu.
  const [raised] = changes(session)!;
  expect(raised).toMatchObject({ stage: 1, decision: 'reduzir inclinação', from: [8, 3], by: 'app' });
  expect(metabolicCost(...raised.to!)).toBeGreaterThan(metabolicCost(8, 3));
  expect(loads(session.snapshot().active?.plan)![3]).toEqual([8, 3]);
  // Como aumento, ele não segura a trava: na carga nova, o BPM acima do teto é aliviado na hora.
  await strap(3, raised.to![0], 125, raised.to![1]);
  expect(changes(session)).toHaveLength(2);
  expect(changes(session)![1]).toMatchObject({ bpm: 125, by: 'trava' });
});

it('no começo de um tiro a trava espera a lona chegar aos alvos por até 30 s', async () => {
  // Tiros de 2 min a 5 km/h e 1%, com 1 min a 4 km/h entre eles.
  const begin = async () => {
    const t = setup();
    t.session.start(intervals());
    await t.strap(120, 4, 80);
    // 112 no fim do tiro: a decisão entre tiros não mexe na carga do seguinte.
    await t.strap(120, 5, 112, 1);
    await t.strap(61, 4, 118);
    expect(t.session.snapshot().guidance?.index).toBe(3);
    return t;
  };
  // O 2º tiro começa com o BPM acima do teto e a lona ainda a 4 km/h, acelerando.
  const reaching = await begin();
  await reaching.strap(10, 4, 125);
  expect(changes(reaching.session)).toEqual([]);
  expect(loads(reaching.session.snapshot().active?.plan)![3]).toEqual([5, 1]);
  // Nos alvos do tiro, ela age, a partir da carga dele.
  await reaching.strap(1, 5, 125, 1);
  expect(changes(reaching.session)![0]).toMatchObject({ stage: 3, from: [5, 1], bpm: 125, by: 'trava' });
  expect(changes(reaching.session)![0].to![0]).toBeGreaterThan(4);
  // Quem não chega aos alvos em 30 s não fica sem trava: ela corta a partir da carga medida.
  const slow = await begin();
  await slow.strap(29, 4, 125);
  expect(changes(slow.session)).toEqual([]);
  await slow.strap(2, 4, 125);
  const [cut] = changes(slow.session)!;
  expect(cut).toMatchObject({ stage: 3, from: [5, 1], bpm: 125, by: 'trava' });
  expect(cut.to![0]).toBeLessThan(4);
  expect(coach(slow.session)).toBe('Acima do teto · 125 BPM · carga reduzida');
});

it('com um aumento ainda não feito no painel, a trava age na hora, a partir da carga medida', async () => {
  const { session, strap } = setup();
  session.start(long());
  await strap(120, 4, 80);
  for (let i = 0; i < 300 && !changes(session)!.length; i++) await strap(1, 5, 110, 1);
  expect(changes(session)).toEqual([
    expect.objectContaining({ decision: 'aumentar inclinação', from: [5, 1], to: [5.2, 1.5], by: 'app' }),
  ]);
  // A pessoa segue a 5 km/h e 1%, e o BPM passa do teto.
  await strap(2, 5, 110, 1);
  await strap(3, 5, 125, 1);
  const [, cut] = changes(session)!;
  expect(cut).toMatchObject({ from: [5.2, 1.5], bpm: 125, by: 'trava' });
  expect(cut.to![0]).toBeLessThanOrEqual(5);
  expect(cut.to![1]).toBeLessThanOrEqual(1);
});

it('uma redução antecipada da IA, com o BPM ainda no teto, não segura a trava', async () => {
  const { session, strap } = setup();
  jest.mocked(reviewLoad).mockImplementation(async (input) =>
    input.load.stage.measure
      ? { decision: 'manter', bpm: 0, reason: 'etapa leve' }
      : { decision: 'reduzir', bpm: 1, reason: 'a subida chega ao teto' },
  );
  session.start(continuous());
  await strap(120, 4, 80);
  // A FC sobe até 118, a 2 do teto, e a projeção do fim do bloco passa dele: a IA antecipa e reduz.
  for (let i = 0; i < 120 && !changes(session)!.length; i++) await strap(1, 5, Math.min(118, 100 + Math.floor(i / 2)), 1);
  const [early] = changes(session)!;
  expect(early).toMatchObject({ stage: 1, bpm: 118, from: [5, 1], by: 'ia' });
  const [speed, incline] = early.to!;
  // 8 s depois, já na carga nova, o BPM passa do teto: a trava age na hora.
  await strap(5, speed, 118, incline);
  await strap(3, speed, 125, incline);
  const [, cut] = changes(session)!;
  expect(cut).toMatchObject({ bpm: 125, by: 'trava', from: [speed, incline] });
  expect(cut.second - early.second).toBeLessThanOrEqual(8);
});

it('o tiro de 22/11: a trava alivia nos primeiros segundos acima do teto, uma vez, e depois reabre o aviso a cada 30 s', async () => {
  const { session, strap } = setup(vo2Profile);
  const plan = vo2(1);
  session.start(plan);
  await strap(120, 4, 100);
  expect(dailyTarget(plan, session.snapshot().active!.profile, session.snapshot().active!.hr)).toMatchObject({
    low: 161,
    high: 170,
  });
  const minute = (m: number) =>
    Math.round(Array.from({ length: 60 }, (_, i) => shot(m * 60 + i)).reduce((a, b) => a + b) / 60);
  expect([0, 1, 2, 3].map(minute)).toEqual([132, 158, 171, 177]);
  // A pessoa não mexe no painel: a esteira segue a 6,6 km/h e 1% o tiro inteiro.
  const alerts = realerts(session);
  await strap(240, 6.6, shot, 1, alerts.each);
  const [cut, ...more] = changes(session)!;
  expect(cut).toMatchObject({ stage: 1, decision: expect.stringMatching(/^reduzir/), from: [6.6, 1], by: 'trava' });
  // O bloco começou aos 120 s de treino: a trava agiu até 3 s depois da primeira leitura acima de 170,
  // e não aos 3:35 do bloco, como a mediana do minuto em 22/11.
  expect(cut.second - 120).toBeLessThanOrEqual(firstOver + 3);
  expect(cut.second - 120).toBeLessThan(215);
  expect(cut.bpm).toBeGreaterThan(170);
  // Nenhum corte por cima do que não chegou ao painel, nem da trava nem da regra do app.
  expect(more).toEqual([]);
  // O aviso reabre a cada 30 s, com outra chave (e bipes), mesmo depois de minimizado.
  const at = alerts.seen.map((a) => a.at);
  expect(at.length).toBeGreaterThanOrEqual(2);
  expect(at[0] - (T0 + cut.second * 1000)).toBeGreaterThanOrEqual(30_000);
  at.slice(1).forEach((t, i) => expect(t - at[i]).toBeGreaterThanOrEqual(30_000));
  expect(alerts.seen.every((a) => a.reopened && a.stage === 1)).toBe(true);
  expect(new Set(alerts.seen.map((a) => a.key)).size).toBe(alerts.seen.length);
  expect(alerts.seen[0].coach).toMatch(/^Acima do teto · \d+ BPM · reduza para 6,0 km\/h$/);
  // O plano termina com um corte só, ainda correndo: a 6 km/h o corte fica dentro da folga de 0,03 MET,
  // e a rampa não sobe (antes o alvo virava 5,2 km/h com 7,5%, mais pesado que a corrida lenta).
  expect(cut.to).toEqual([6, 1]);
  expect(loads(session.snapshot().active?.plan)).toEqual([[4, 0], [6, 1], [4, 0], [4, 0]]);
});

it('quando a esteira difere do alvo na velocidade e na rampa, o aviso reaberto diz as duas', async () => {
  const { session, strap } = setup(vo2Profile);
  session.start(vo2(1));
  await strap(120, 4, 100);
  const alerts = realerts(session);
  // Até o corte, a 6,6 km/h e 1%; depois a pessoa tira a rampa e segue a 6,6 km/h, acima do alvo de 6 km/h.
  await strap(firstOver + 3, 6.6, shot, 1, alerts.each);
  expect(changes(session)).toEqual([expect.objectContaining({ by: 'trava', to: [6, 1] })]);
  await strap(240 - firstOver - 3, 6.6, (t) => shot(t + firstOver + 3), 0, alerts.each);
  // O alvo pede 6 km/h e 1%, e a esteira está a 6,6 km/h e 0%: o painel não esconde a rampa.
  expect(alerts.seen.length).toBeGreaterThan(0);
  // A rampa precisa subir de 0 para 1%: o painel diz "ajuste", e não "reduza".
  expect(alerts.seen.at(-1)!.coach).toMatch(/· ajuste para 6,0 km\/h e 1%$/);
});

it('o tiro de 22/11 a 6,5 km/h num alvo de 6,6: abaixo do alvo a trava também age, a partir da carga medida', async () => {
  const { session, strap } = setup(vo2Profile);
  session.start(vo2(1));
  await strap(120, 4, 100);
  await strap(240, 6.5, shot, 1);
  const [cut] = changes(session)!;
  expect(cut).toMatchObject({ stage: 1, from: [6.6, 1], by: 'trava' });
  expect(cut.second - 120).toBeLessThanOrEqual(firstOver + 3);
  expect(cut.to![0]).toBeLessThanOrEqual(6.5);
});

it('com os RR da cinta a trava age antes do BPM suavizado, e um RR em cada dois sendo artefato não a dispara', async () => {
  // A cinta manda o BPM suavizado, 6 s atrás da FC; os RR são os batimentos de cada segundo.
  const lag = 6;
  const cutAt = async (withRr: boolean) => {
    const { session, strap } = setup(vo2Profile);
    session.start(vo2(1));
    await strap(120, 4, 100);
    const beat = heart();
    const rr = withRr ? (t: number) => ({ rrMs: beat(shot(t)) }) : undefined;
    await strap(240, 6.6, (t) => shot(Math.max(0, t - lag)), 1, () => {}, rr);
    const [cut] = changes(session)!;
    expect(cut).toMatchObject({ stage: 1, from: [6.6, 1], by: 'trava' });
    return cut.second - 120;
  };
  const smooth = await cutAt(false);
  const beats = await cutAt(true);
  // Só com a cinta, a trava espera o atraso dela; com os RR, age até 3 s depois da FC passar de 170.
  expect(smooth).toBeGreaterThan(firstOver + lag);
  expect(beats).toBeLessThanOrEqual(firstOver + 3);
  // A FC parada em 166, 4 abaixo do teto, com um artefato (280 ms, 214 bpm) depois de cada RR bom.
  const { session, strap } = setup(vo2Profile);
  session.start(vo2(1));
  await strap(120, 4, 100);
  const beat = heart();
  await strap(240, 6.6, 166, 1, () => {}, () => ({ rrMs: beat(166).flatMap((rr) => [rr, 280]) }));
  expect(changes(session)).toEqual([]);
});

it('as kcal seguem o passo que a cadência mede, na mesma velocidade; sem cadência, a regra por velocidade', async () => {
  const perMs = async (cadenceSpm?: number) => {
    const { session, strap } = setup();
    // Treino livre a 6,5 km/h e 1%: começa sozinho com a lona andando.
    await strap(121, 6.5, 120, 1, () => {}, cadenceSpm === undefined ? undefined : () => ({ cadenceSpm }));
    const { totals } = session.snapshot().active!;
    // J/kg por segundo em movimento: o gasto médio acima do repouso, em W/kg.
    return (totals.netJoules! * 1000) / totals.movingMs;
  };
  // 6,5 km/h a 1% correndo: 0,209 × 108,33 m/min × 20,92 ÷ 60 = 7,8944 W/kg.
  expect(await perMs(160)).toBeCloseTo(7.8944, 4);
  // A mesma lona, andando: a LCDA, bem abaixo.
  expect(await perMs(125)).toBeCloseTo(5.9734, 4);
  // Sem cadência, 6,5 km/h é corrida.
  expect(await perMs()).toBeCloseTo(7.8944, 4);
});

it('fora da lona: liga com 10 s de cadência em zero, segura só os aumentos e tira o BPM das contas', async () => {
  const { session, strap } = setup();
  session.start(continuous());
  const steps = (cadenceSpm: number | null) => () => ({ cadenceSpm });
  await strap(120, 4, 80, 0, () => {}, steps(120));
  await strap(70, 5, 110, 1, () => {}, steps(130));
  // A pessoa sai para o lado com a lona a 5 km/h: a cadência zera e a FC cai.
  await strap(9, 5, 100, 1, () => {}, steps(0));
  expect(session.snapshot().gait).toMatchObject({ cadenceSpm: 0, offBelt: false });
  await strap(21, 5, 100, 1, () => {}, steps(0));
  expect(session.snapshot().gait).toMatchObject({ offBelt: true, cadenceSpm: 0, strideM: null });
  // Volta à lona, e a FC sobe de volta dos 100. Num bloco longo a carga já subiria aqui (veja o teste
  // da cinta), mas o minuto de leituras ainda tem o BPM de quem estava parado: nem a regra local nem a
  // IA podem subir. A subida projeta o fim acima do teto, e a IA ainda pode reduzir.
  await strap(60, 5, (s) => Math.min(116, 100 + Math.floor(s / 2)), 1, () => {}, steps(130));
  expect(session.snapshot().gait).toMatchObject({ offBelt: false, cadenceSpm: 130, strideM: 0.64 });
  expect(changes(session)).toEqual([]);
  expect(coach(session)).toMatch(/· fora da lona: a carga não sobe$/);
  // As revisões com 90 s ou mais na carga, em que o aumento já seria possível, saíram todas sem ele.
  const calls = jest.mocked(reviewLoad).mock.calls.filter(([input]) => input.index === 1 && input.load.secondsAtLoad >= 90);
  expect(calls.length).toBeGreaterThanOrEqual(1);
  expect(calls.every(([input]) => input.load.offBelt && input.maxRaiseBpm === 0 && !input.allowed.includes('aumentar'))).toBe(true);
  // Um minuto depois de voltar, a carga sobe como sempre.
  for (let i = 0; i < 60 && !changes(session)!.length; i++) await strap(1, 5, 110, 1, () => {}, steps(130));
  expect(changes(session)).toEqual([expect.objectContaining({ decision: 'aumentar inclinação', by: 'app' })]);
  // As 20 leituras fora da lona não entram na etapa nem nos minutos; o tempo entra, marcado na trilha.
  const active = session.snapshot().active!;
  const block = active.log![1];
  expect(block.offBeltMs).toBe(20000);
  expect(block.bpmCount).toBe(block.ms / 1000 - 20);
  // Nem nos totais do treino: as leituras que sobram são as das etapas, e as dos minutos.
  const minutes = active.beats!.reduce((n, [, count]) => n + count, 0);
  const stages = active.log!.reduce((n, l) => n + l.bpmCount, 0);
  expect([minutes, active.totals.bpmCount, active.totals.strapCount]).toEqual([stages, stages, stages]);
  expect(active.totals.bpmSum).toBe(active.log!.reduce((n, l) => n + l.bpmSum, 0));
  const chunks = new Map<number, TrackChunk>();
  for (const [, minute, chunk] of jest.mocked(saveTrackChunk).mock.calls) chunks.set(minute, chunk as TrackChunk);
  const marked = [...chunks.values()].flatMap((c) => c.f).filter((f) => f & TRACK_FLAGS.offBelt);
  expect(marked).toHaveLength(20);
});

it('fora da lona a trava segue valendo, e a cadência sem valor nunca conta como zero', async () => {
  const { session, strap } = setup();
  session.start(continuous());
  const steps = (cadenceSpm: number | null) => () => ({ cadenceSpm });
  await strap(120, 4, 80, 0, () => {}, steps(120));
  await strap(60, 5, 118, 1, () => {}, steps(130));
  // Consulta de passos atrasada por 30 s: a cadência fica sem valor, e a pessoa segue na lona.
  // Sem cadência nos últimos 10 s o painel não tem passo a mostrar.
  await strap(30, 5, 118, 1, () => {}, steps(null));
  expect(session.snapshot().gait).toBeNull();
  expect(session.snapshot().active!.log![1].offBeltMs).toBeUndefined();
  // Fora da lona com o BPM acima do teto: a trava corta como sempre.
  await strap(12, 5, 118, 1, () => {}, steps(0));
  expect(session.snapshot().gait?.offBelt).toBe(true);
  await strap(3, 5, 124, 1, () => {}, steps(0));
  expect(changes(session)).toEqual([expect.objectContaining({ bpm: 124, by: 'trava' })]);
});

it('a cadência caindo na mesma velocidade dá um aviso por bloco, à parte do painel da carga', async () => {
  const { session, strap } = setup(vo2Profile);
  session.start(vo2(2));
  await strap(120, 4, 100, 0, () => {}, () => ({ cadenceSpm: 120 }));
  const tips: { stage: number; tip: string }[] = [];
  const watch = () => {
    const { tip, guidance } = session.snapshot();
    if (tip !== (tips.at(-1)?.tip ?? '')) tips.push({ stage: guidance!.index, tip });
  };
  // Cada tiro: 1 min a 165 passos/min e depois 150, 9% a menos, na mesma velocidade.
  const cadence = (t: number) => ({ cadenceSpm: t < 60 ? 165 : 150 });
  await strap(240, 6.6, 160, 1, watch, cadence);
  await strap(180, 4, 130, 0, watch, () => ({ cadenceSpm: 120 }));
  await strap(240, 6.6, 160, 1, watch, cadence);
  expect(tips).toEqual([
    { stage: 1, tip: FATIGUE_TIP },
    { stage: 2, tip: '' },
    { stage: 3, tip: FATIGUE_TIP },
  ]);
  // O aviso não ocupa o lugar do que a revisão diz da carga.
  expect(coach(session)).not.toBe(FATIGUE_TIP);
});

it('quem ignora o corte recebe o aviso de novo em cada tiro, e os tiros seguintes ficam com um corte só', async () => {
  const { session, strap } = setup(vo2Profile);
  session.start(vo2(4));
  await strap(120, 4, 100);
  const alerts = realerts(session);
  // Os quatro tiros a 6,6 km/h e 1%, como no plano de partida, e as recuperações a 4 km/h.
  for (let rep = 0; rep < 4; rep++) {
    await strap(240, 6.6, shot, 1, alerts.each);
    await strap(180, 4, 140, 0, alerts.each);
  }
  const all = changes(session)!;
  // Nenhum corte por cima do que não chegou ao painel: a trava corta uma vez, no 1º tiro.
  expect(all.filter((c) => c.by !== 'bloco')).toEqual([expect.objectContaining({ stage: 1, by: 'trava' })]);
  const target = all[0].to!;
  // Na 1ª recuperação o fim do tiro ainda responde ao corte, e a decisão do próximo bloco, que parte
  // da carga feita (6,6 km/h) e tira só até meio MET, não fica abaixo da que ele já herdou. Na 2ª, com
  // dois tiros a 6,6 km/h terminando em 179, a previsão é 179: o corte de 0,8 MET não cabe na corrida, e
  // os dois tiros que faltam ficam no piso dela, 6 km/h plano: um tiro de corrida nunca herda caminhada.
  const blocks = all.filter((c) => c.by === 'bloco');
  expect(blocks).toEqual([expect.objectContaining({ stage: 5, bpm: 179, from: target, decision: 'reduzir inclinação' })]);
  const eased = blocks[0].to!;
  expect(eased).toEqual([6, 0]);
  expect(loads(session.snapshot().active?.plan)).toEqual([
    [4, 0], target, [4, 0], target, [4, 0], eased, [4, 0], eased, [4, 0], [4, 0],
  ]);
  expect([...new Set(alerts.seen.map((a) => a.stage))]).toEqual([1, 3, 5, 7]);
  // A espera pelo alívio do 1º tiro não vale para os outros, nem na revisão pela IA.
  const later = jest.mocked(reviewLoad).mock.calls.filter(([input]) => input.index > 2);
  expect(later.length).toBeGreaterThan(0);
  expect(later.every(([input]) => input.sinceRelief === null)).toBe(true);
});

it('o tiro que termina 2 acima do teto depois de um corte da trava reduz o seguinte, sem somar de novo a herança', async () => {
  const t = setup(vo2Profile);
  // Tiros a 7,5 km/h: o corte da trava fica na corrida.
  const plan = vo2(3);
  plan.stages = plan.stages.map((s) => (s.measure ? s : { ...s, speed: 7.5 }));
  t.session.start(plan);
  // O BPM sobe até 172 e fica nele até o fim do tiro, mesmo com o corte, que a pessoa segue no painel.
  const bpm = (stage: Stage, into: number) =>
    stage.name === 'Aquecimento' ? 100 : stage.measure ? 130 : Math.min(172, 140 + Math.floor(into / 4));
  await follow(t, 120 + 240 + 15, bpm);
  const [cut] = changes(t.session)!;
  expect(changes(t.session)).toEqual([expect.objectContaining({ stage: 1, by: 'trava' })]);
  expect(cut.to![0]).toBeGreaterThanOrEqual(6);
  // A trava não corta de novo com 2 bpm de excesso: o primeiro corte ainda faz efeito.
  expect(loads(t.session.snapshot().active?.plan)![3]).toEqual(cut.to);
  // Aos 15 s da recuperação, o fim de 172 ainda responde ao corte feito a 2 min do fim do tiro: sai só o
  // excesso, a partir da carga feita (a do corte, que os tiros seguintes já herdaram).
  await follow(t, 1, bpm);
  const [, ahead] = changes(t.session)!;
  expect(ahead).toMatchObject({ stage: 3, bpm: 172, by: 'bloco', from: cut.to, decision: expect.stringMatching(/^reduzir/) });
  const eased = metabolicCost(...cut.to!) - metabolicCost(...ahead.to!);
  expect(eased).toBeGreaterThan(0);
  expect(eased).toBeLessThanOrEqual(0.5);
  expect(loads(t.session.snapshot().active?.plan)).toEqual([
    [4, 0], cut.to, [4, 0], ahead.to, [4, 0], ahead.to, [4, 0], [4, 0],
  ]);
  expect(t.session.snapshot().nextBlock).toEqual({
    index: 3,
    speed: ahead.to![0],
    incline: ahead.to![1],
    predictedBpm: 174,
    verdict: 'reduzir',
    changed: true,
    carried: false,
  });
  expect(coach(t.session)).toBe('Próximo tiro: ' + String(ahead.to![0]).replace('.', ',') + (ahead.to![0] % 1 ? '' : ',0') + ' km/h');
  // O registro da decisão não conta como redução forçada nem reabre o aviso da recuperação.
  expect(pendingAction(t.session.snapshot().guidance)).not.toBe('adjust');
  // No tiro seguinte a decisão some do painel.
  await follow(t, 170, bpm);
  expect(t.session.snapshot().guidance?.index).toBe(3);
  expect(t.session.snapshot().nextBlock).toBeNull();
});

it('a decisão do próximo tiro sobe a carga só dele quando o anterior termina bem abaixo, e nunca depois de um corte da trava', async () => {
  const below = setup(vo2Profile);
  below.session.start(vo2(3));
  const steady = (work: number) => (stage: Stage) => (stage.name === 'Aquecimento' ? 100 : stage.measure ? 130 : work);
  await follow(below, 120 + 240 + 16, steady(158));
  // 158 no fim. Para subir vale o fim do último tiro, 158 + 2 × 2 = 162: cabem 6 bpm, a 11 bpm por MET
  // (repouso de 85): 0,5 MET, 7,1 km/h.
  expect(changes(below.session)).toEqual([
    expect.objectContaining({ stage: 3, by: 'bloco', decision: 'aumentar velocidade', from: [6.6, 1], to: [7.1, 1], bpm: 158 }),
  ]);
  // Como todo aumento, vale só para o próximo tiro.
  expect(loads(below.session.snapshot().active?.plan)).toEqual([
    [4, 0], [6.6, 1], [4, 0], [7.1, 1], [4, 0], [6.6, 1], [4, 0], [4, 0],
  ]);
  expect(coach(below.session)).toBe('Próximo tiro: 7,1 km/h');
  // Um corte da trava no começo do 1º tiro: com o fim bem abaixo, a carga não sobe em nenhuma recuperação.
  const cut = setup(vo2Profile);
  cut.session.start(vo2(3));
  const after = (stage: Stage, into: number) =>
    stage.name === 'Aquecimento' ? 100 : stage.measure ? 130 : stage.name.endsWith('1/3') && into < 8 ? 175 : 150;
  await follow(cut, 120 + 240 + 180 + 240 + 20, after);
  const all = changes(cut.session)!;
  expect(all).toEqual([expect.objectContaining({ stage: 1, by: 'trava', to: [5.2, 1] })]);
  // O corte levou o 1º tiro a andar; os seguintes herdam só o piso da corrida (6 km/h, com a rampa de 1%).
  expect(loads(cut.session.snapshot().active?.plan)![3]).toEqual([6, 1]);
  expect(loads(cut.session.snapshot().active?.plan)![5]).toEqual([6, 1]);
  expect(cut.session.snapshot().nextBlock).toMatchObject({ index: 5, verdict: 'manter', changed: false });
});

it('num bloco longo, a carga acertada dentro dele passa ao bloco seguinte, mesmo depois de um corte da trava', async () => {
  const t = setup();
  // Três blocos de 6 min a 5 km/h e 1%, com 2 min leves; faixa de 101 a 120. Como em 27/11, o plano
  // saiu leve: no 1º bloco o BPM fica em 95 até o app subir a carga, fica 1 bpm acima do teto por
  // mais de 15 s (a trava corta) e termina em 116, na faixa, com a pessoa seguindo os alvos.
  t.session.start(short(2, 3, 6, 2));
  const bpm = (stage: Stage, into: number, index: number) => {
    if (stage.measure) return 90;
    if (index !== 1) return 112;
    const raised = (t.session.snapshot().active?.changes ?? []).some((c) => c.decision.startsWith('aumentar'));
    const cut = (t.session.snapshot().active?.changes ?? []).some((c) => c.by === 'trava');
    return !raised ? 95 : !cut && into > 200 ? 121 : 116;
  };
  await follow(t, 120 + 360 + 16, bpm);
  const [raise, cut, ahead, ...rest] = changes(t.session)!;
  expect(raise).toMatchObject({ stage: 1, by: 'app', from: [5, 1], decision: expect.stringMatching(/^aumentar/) });
  expect(cut).toMatchObject({ stage: 1, by: 'trava', bpm: 121, decision: expect.stringMatching(/^reduzir/) });
  expect(rest).toEqual([]);
  // A carga em que o 1º bloco terminou, depois do aumento e do corte, ainda é mais pesada que a do plano.
  const ended = metabolicCost(...cut.to!);
  expect(ended).toBeGreaterThan(metabolicCost(5, 1));
  // Aos 15 s da recuperação o 2º bloco recebe essa carga (ou ela já aliviada, se a previsão pedir), e
  // não volta aos 5 km/h e 1% do plano. Antes, com um corte da trava na sessão, ele voltava.
  expect(ahead).toMatchObject({ stage: 3, by: 'bloco', decision: 'manter carga', from: [5, 1], bpm: 116 });
  const carried = metabolicCost(...ahead.to!);
  expect(carried).toBeGreaterThan(metabolicCost(5, 1));
  expect(carried).toBeLessThanOrEqual(ended + 1e-9);
  const plan = loads(t.session.snapshot().active?.plan)!;
  expect(plan[3]).toEqual(ahead.to);
  // Só o próximo bloco muda, como num aumento.
  expect(plan[5]).toEqual([5, 1]);
  expect(t.session.snapshot().nextBlock).toMatchObject({ index: 3, carried: true, changed: true });
  expect(coach(t.session)).toMatch(/^Próximo bloco: /);
  // A carga levada adiante não conta como aumento nem como redução forçada.
  expect(changes(t.session)!.filter((c) => c.decision.startsWith('aumentar'))).toHaveLength(1);
});

it('um corte a 6 km/h não derruba o resto do treino de tiros para a caminhada', async () => {
  const t = setup(vo2Profile);
  // VO₂máx a 6,0 km/h e 1%. No 1º tiro a FC passa de 170 aos 98 s e ainda sobe uns 25 s (o atraso normal
  // do coração) até 176, e só então cai; nos outros tiros ela fica em 165.
  const plan = vo2(4);
  plan.stages = plan.stages.map((s) => (s.measure ? s : { ...s, speed: 6 }));
  t.session.start(plan);
  const first = (into: number) =>
    into < 100 ? Math.round(150 + (21 * into) / 100) : into < 125 ? Math.round(171 + (into - 100) / 5) : Math.max(160, Math.round(176 - (into - 125) / 3));
  const bpm = (stage: Stage, into: number, index: number) =>
    stage.name === 'Aquecimento' ? 100 : stage.measure ? 125 : index === 1 ? first(into) : 165;
  await follow(t, 120 + 240 + 20, bpm);
  const over = 120 + Array.from({ length: 240 }, (_, s) => s).find((s) => first(s) > 170)!;
  // No máximo um corte no primeiro minuto acima do teto: o segundo, 30 s depois com 176, somaria os dois
  // sem o coração ter respondido ao primeiro. Este a FC não pede mais: ela já cai antes de 1 minuto.
  const cuts = changes(t.session)!.filter((c) => c.by !== 'bloco');
  expect(cuts.filter((c) => c.second - over <= 60)).toHaveLength(1);
  expect(cuts).toEqual([expect.objectContaining({ stage: 1, by: 'trava', from: [6, 1], to: [5.2, 1] })]);
  // O 1º tiro termina andando; o 2º começa correndo a 6,0 km/h, e nenhum tiro herda a caminhada.
  const efforts = (p: Plan) => p.stages.flatMap((s, i) => (s.measure ? [] : [[i, s.speed, s.incline]]));
  expect(efforts(t.session.snapshot().active!.plan!)).toEqual([[1, 5.2, 1], [3, 6, 1], [5, 6, 1], [7, 6, 1]]);
  // Na recuperação a decisão não reduz de novo a partir da caminhada; o veredito e a previsão aparecem.
  expect(changes(t.session)!.filter((c) => c.by === 'bloco')).toEqual([]);
  expect(t.session.snapshot().nextBlock).toMatchObject({ index: 3, speed: 6, incline: 1, changed: false });
  await follow(t, 170, bpm);
  expect(t.session.snapshot().guidance?.index).toBe(3);
  expect(t.snapshot.samples.at(-1)!.speedKmh).toBe(6);
});

it('um aumento que deu certo segue nos tiros seguintes: sobe, mantém, mantém, sem voltar à carga do plano', async () => {
  const t = setup(vo2Profile);
  // Quatro tiros planejados a 6,0 km/h. O 1º termina em 152, bem abaixo: o 2º sobe. Na carga nova os
  // tiros terminam em 163, 165 e 167, com pouco acúmulo: no alvo, sem previsão acima do teto.
  const plan = vo2(4);
  plan.stages = plan.stages.map((s) => (s.measure ? s : { ...s, speed: 6 }));
  t.session.start(plan);
  const bpm = (stage: Stage, _: number, index: number) =>
    stage.name === 'Aquecimento' ? 100 : stage.measure ? 125 : ({ 1: 152, 3: 163, 5: 165 } as Record<number, number>)[index] ?? 167;
  const seen: string[] = [];
  const verdicts: string[] = [];
  const each = () => {
    const text = coach(t.session);
    if (text.startsWith('Próximo') && seen.at(-1) !== text) seen.push(text);
    const next = t.session.snapshot().nextBlock;
    if (next && verdicts.length < (next.index - 1) / 2) verdicts.push(next.verdict + (next.changed ? ' ' + next.speed : ''));
  };
  await follow(t, 120 + 4 * 240 + 3 * 180 + 20, bpm, each);
  const ahead = changes(t.session)!;
  expect(ahead).toEqual([
    expect.objectContaining({ stage: 3, by: 'bloco', decision: 'aumentar velocidade', from: [6, 1], to: [6.8, 1], bpm: 152 }),
    // A carga do fim passada adiante tem nome próprio: não conta como aumento na avaliação.
    expect.objectContaining({ stage: 5, by: 'bloco', decision: 'manter carga', from: [6, 1], to: [6.8, 1], bpm: 163 }),
    expect.objectContaining({ stage: 7, by: 'bloco', decision: 'manter carga', from: [6, 1], to: [6.8, 1], bpm: 165 }),
  ]);
  expect(loads(t.session.snapshot().active?.plan)).toEqual([
    [4, 0], [6, 1], [4, 0], [6.8, 1], [4, 0], [6.8, 1], [4, 0], [6.8, 1], [4, 0], [4, 0],
  ]);
  expect(seen).toEqual(['Próximo tiro: 6,8 km/h']);
  // As duas últimas decisões são "manter": a carga é a do fim do tiro anterior, que terminou no alvo.
  expect(verdicts).toEqual(['aumentar 6.8', 'manter 6.8', 'manter 6.8']);
});

it('sem a cinta a carga do próximo tiro não é decidida na recuperação', async () => {
  const t = setup(vo2Profile);
  t.session.start(vo2(2));
  // O sensor de mão lendo a cada segundo, 12 bpm abaixo do teto no fim do tiro.
  await follow(t, 120 + 240 + 30, (stage) => (stage.measure ? 120 : 158), () => {}, false);
  expect(changes(t.session)).toEqual([]);
  expect(t.session.snapshot().nextBlock).toBeNull();
  expect(loads(t.session.snapshot().active?.plan)![3]).toEqual([6.6, 1]);
});

it('a recuperação entre tiros segue o coração e a volta à calma paga a diferença, sem mexer no relógio do treino', async () => {
  // 41 anos e máxima de 179: a recuperação termina com o BPM do momento em 116. Três tiros de 4 min,
  // recuperações de 3 min e 7 min de volta à calma, que pode emprestar até 4 min.
  const plan: Plan = {
    ...makePlan('VO₂máx', { warmup: 2, reps: 3, work: 4, recovery: 3, cooldown: 7 }, 6.6, 1),
    objective: 'VO₂máx',
    zone: [90, 95],
  };
  // A 1ª recuperação cai a 110 com 1 min; a 2ª fica em 130 o tempo todo.
  const bpm = (stage: Stage, into: number, index: number) =>
    index === 0 ? 100 : !stage.measure ? 167 : index === 2 ? (into < 60 ? 140 : 110) : 130;
  const run = async (strap: boolean) => {
    const t = setup(vo2Profile);
    t.session.start(plan);
    const seen: string[] = [];
    const clock: number[] = [];
    const each = () => {
      const { coach: text, guidance, active } = t.session.snapshot();
      if (text.startsWith('Recuperação') && seen.at(-1) !== text) seen.push(text);
      // O pedido de batimentos segue o relógio do treino, com a etapa encurtada ou alongada.
      if (active && guidance && guidance.bpmSlot !== Math.floor(Math.floor(active.totals.movingMs / 1000) / 180))
        clock.push(active.totals.movingMs);
    };
    await follow(t, 1900, bpm, each, strap);
    return { done: t.session.snapshot().history[0], seen, clock };
  };
  const { done, seen, clock } = await run(true);
  expect(done.reason).toBe('Duração concluída');
  expect(seen).toEqual(['Recuperação encerrada aos 2:00 · 110 BPM', 'Recuperação alongada até 5:00 · 130 BPM']);
  // A 1ª termina nos 2 min mínimos e a 2ª vai aos 5 min; a volta à calma fica com 6 min, e o total não muda.
  expect(done.plan!.stages.map((s) => s.seconds)).toEqual([120, 240, 120, 240, 300, 240, 180, 360]);
  expect(done.plan!.stages.reduce((n, s) => n + s.seconds, 0)).toBe(plan.minutes * 60);
  expect(done.totals.movingMs).toBe(plan.minutes * 60000);
  expect(clock).toEqual([]);
  // O registro por etapa e os patamares acompanham as etapas como elas foram feitas.
  expect(done.log!.slice(1, 6).map((l) => l.ms)).toEqual([240000, 120000, 240000, 300000, 240000]);
  expect(plateaus(done)).toEqual([
    expect.objectContaining({ kmh: 6.6, minutes: 4, bpm: 167 }),
    expect.objectContaining({ kmh: 6.6, minutes: 4, bpm: 167 }),
    expect.objectContaining({ kmh: 6.6, minutes: 4, bpm: 167 }),
  ]);
  // Sem a cinta não há leitura do momento: vale o tempo do plano.
  const grip = await run(false);
  expect(grip.seen).toEqual([]);
  expect(grip.done.plan!.stages.map((s) => s.seconds)).toEqual(plan.stages.map((s) => s.seconds));
});

it('na recuperação alongada, uma lacuna curta da cinta não a encerra; sem leitura por mais tempo, ela volta ao tempo do plano', async () => {
  const plan: Plan = {
    ...makePlan('VO₂máx', { warmup: 2, reps: 3, work: 4, recovery: 3, cooldown: 7 }, 6.6, 1),
    objective: 'VO₂máx',
    zone: [90, 95],
  };
  const t = setup(vo2Profile);
  t.session.start(plan);
  const bpm = (stage: Stage, _: number, index: number) => (index === 0 ? 100 : stage.measure ? 140 : 167);
  const seconds = () => t.session.snapshot().active!.plan!.stages[2].seconds;
  // Com 140 aos 3 min, a 1ª recuperação vai a 5 min (2 recuperações dividem os 4 min da volta à calma).
  await follow(t, 120 + 240 + 190, bpm);
  expect(seconds()).toBe(300);
  expect(t.session.snapshot().recovery).toEqual({ index: 2, planned: 180, seconds: 300, reason: 'alongada' });
  // 4 s com a cinta sem mandar BPM: a leitura do momento some, mas a recuperação segue alongada.
  for (let i = 0; i < 4; i++) await t.packet(4, null, 0, true);
  expect([t.session.snapshot().guidance?.index, seconds()]).toEqual([2, 300]);
  await follow(t, 5, bpm);
  // Sem leitura por mais tempo, vale o tempo do plano: já passou dos 3 min, e ela termina. A leitura do
  // momento some 3 s depois da última (aos 3:21), e a última ainda vale por 5 amostras: termina aos 3:26.
  for (let i = 0; i < 7; i++) await t.packet(4, null, 0, true);
  expect(seconds()).toBe(206);
  expect(coach(t.session)).toBe('Sem leitura · recuperação no tempo do plano');
  expect(t.session.snapshot().active!.plan!.stages.reduce((n, s) => n + s.seconds, 0)).toBe(plan.minutes * 60);
});

it('sem resposta da IA, a regra do app não sobe a carga com o BPM do momento acima do teto', async () => {
  const { session, strap } = setup();
  // As revisões sem aumento possível falham na hora; a que poderia aumentar fica esperando.
  let fail: ((e: Error) => void) | null = null;
  jest.mocked(reviewLoad).mockImplementation((input) =>
    input.maxRaiseBpm > 0
      ? new Promise((_, reject) => {
          fail = reject;
        })
      : Promise.reject(new Error('sem rede')),
  );
  session.start(long());
  await strap(120, 4, 80);
  await strap(60, 5, 118, 1);
  await strap(3, 5, 123, 1);
  const [cut] = changes(session)!;
  expect(cut).toMatchObject({ by: 'trava' });
  const [speed, incline] = cut.to!;
  for (let i = 0; i < 200 && !fail; i++) await strap(1, speed, 105, incline);
  expect(fail).not.toBeNull();
  // 1 bpm acima do teto, nos 3 minutos depois do alívio: a trava espera, e a regra do app não sobe.
  await strap(3, speed, 121, incline);
  fail!(new Error('Falha de conexão com a DeepSeek. Tente novamente.'));
  await flush();
  expect(coach(session)).toBe('Sem IA · Acima do teto · carga mantida');
  expect(changes(session)).toHaveLength(1);
});

it('com o sensor de mão, um corte que não chegou ao painel também não leva outro por cima: o aviso reabre', async () => {
  const { session, walk } = setup();
  session.start(continuous());
  await walk(121, 4);
  await walk(5, 5, null, 1);
  await walk(6, 5, 125, 1);
  expect(changes(session)).toEqual([expect.objectContaining({ from: [5, 1], to: [4.8, 0], by: 'app' })]);
  const minimized = cueKey(session.snapshot().active!.id, session.snapshot().guidance, session.snapshot().active!.plan!.stages[1]);
  session.minimizeCue(minimized);
  // A pessoa segue a 5 km/h e 1%, e a pegada de 1 min depois ainda dá 125.
  await walk(55, 5, null, 1);
  await walk(10, 5, 125, 1);
  expect(changes(session)).toHaveLength(1);
  expect(coach(session)).toBe('Acima da faixa · 125 BPM · reduza para 4,8 km/h e 0%');
  // O aviso de ajuste reabre, com outra chave: toca de novo.
  const { guidance, minimizedCue, active } = session.snapshot();
  expect(pendingAction(guidance)).toBe('adjust');
  expect(minimizedCue).toBeNull();
  expect(cueKey(active!.id, guidance, active!.plan!.stages[1])).not.toBe(minimized);
});

it('sem velocidade e inclinação recentes não há ajuste, mas o painel continua mostrando a leitura', async () => {
  const { session, walk, freezeIncline } = setup();
  session.start(continuous());
  await walk(121, 4);
  freezeIncline();
  await walk(100, 5, null, 1);
  await walk(6, 5, 110, 1);
  expect(coach(session)).toBe('10 bpm abaixo do teto · 110 BPM · ajuste a esteira aos alvos');
  expect(changes(session)).toEqual([]);
});

it('acima da faixa corrige na hora, leva aos blocos seguintes e espera 60 s antes de corrigir de novo', async () => {
  const { session, walk } = setup();
  // Aquecimento de 120 s, depois blocos de esforço de 120 s nas etapas 1 e 3.
  session.start(intervals());
  await walk(121, 4);
  expect(session.snapshot().guidance?.index).toBe(1);
  session.minimizeCue('1');
  await walk(5, 5, null, 1);
  // Com 5 leituras ainda não há as 4 que valem depois das 2 primeiras da pegada.
  await walk(5, 5, 125, 1);
  expect(changes(session)).toEqual([]);
  // Na primeira medida, com 11 s na carga e a FC ainda subindo do aquecimento, o app já alivia, sem a IA.
  await walk(1, 5, 125, 1);
  const { active, guidance, minimizedCue } = session.snapshot();
  expect(coach(session)).toBe('Acima da faixa · 125 BPM · carga reduzida');
  expect(reviewLoad).not.toHaveBeenCalled();
  // 8 bpm acima de 117 a 15 bpm por MET: 0,53 METs a menos, que saem da rampa e da velocidade.
  expect(loads(active?.plan)).toEqual([[4, 0], [4.8, 0], [4, 0], [4.8, 0], [4, 0], [4, 0]]);
  expect(active?.changes).toEqual([
    { second: 131, stage: 1, decision: 'reduzir velocidade', bpm: 125, from: [5, 1], to: [4.8, 0], by: 'app' },
  ]);
  expect(active?.totals.movingMs).toBe(131000);
  expect(saveWorkout).toHaveBeenLastCalledWith(expect.objectContaining({ changes: active?.changes }));
  // O aviso de ajuste reabre, na frente do resto.
  expect(guidance?.adjusted).toBe(false);
  expect(pendingAction(guidance!)).toBe('adjust');
  expect(minimizedCue).toBeNull();
  // A FC ainda está respondendo ao ajuste: nada de nova correção no minuto seguinte.
  await walk(30, 4.8, null, 0);
  await walk(10, 4.8, 125, 0);
  expect(changes(session)).toHaveLength(1);
  // Passado o minuto, a pegada seguinte, ainda 5 bpm acima do teto, corrige de novo.
  await walk(15, 4.8, null, 0);
  await walk(10, 4.8, 125, 0);
  const all = changes(session);
  expect(all).toHaveLength(2);
  expect(all?.[1]).toMatchObject({ stage: 1, decision: 'reduzir velocidade', bpm: 125 });
  expect(all![1].second - all![0].second).toBeGreaterThanOrEqual(60);
  expect(session.snapshot().active?.plan?.stages[1].speed).toBeLessThan(4.8);
});

it('pede os batimentos a cada 3 minutos de treino, num relógio que atravessa a troca de etapa', async () => {
  const { session, walk } = setup();
  // Aquecimento de 300 s e um bloco de esforço de 1200 s a 5 km/h e 1%.
  session.start(short(5, 1, 20, 0));
  const guidance = () => session.snapshot().guidance!;
  // Sem segurar o sensor, o pedido da FC de repouso caduca aos 90 s e o guia volta a pedir aos 3:00.
  await walk(100, 4);
  expect(guidance().bpmRequestedAt).toBeNull();
  await walk(81, 4);
  expect(guidance()).toMatchObject({ index: 0, bpmSlot: 1, bpmReceived: false });
  const first = guidance().bpmRequestedAt!;
  expect(first).toBe(T0 + 181000);
  // O pedido sem resposta continua o mesmo na etapa nova, mas o ajuste da esteira vem antes dele.
  await walk(120, 4);
  expect(guidance()).toMatchObject({ index: 1, bpmSlot: 1, bpmRequestedAt: first, bpmReceived: false });
  expect(pendingAction(guidance())).toBe('adjust');
  await walk(1, 5, null, 1);
  expect(pendingAction(guidance())).toBe('bpm');
  // Aos 6:00 do treino o pedido é trocado por um novo, 60 s depois de a etapa começar.
  await walk(58, 5, null, 1);
  expect(guidance().bpmRequestedAt).toBe(first);
  await walk(1, 5, null, 1);
  expect(guidance()).toMatchObject({ index: 1, bpmSlot: 2, bpmCount: 0, bpmReceived: false });
  expect(guidance().bpmRequestedAt).toBe(first + 180000);
  await walk(6, 5, 110, 1);
  expect(guidance()).toMatchObject({ bpmRequestedAt: first + 180000, bpmReceived: true });
  expect(pendingAction(guidance())).toBeNull();
  // Atendido, ele fica fechado até os 9:00, e aí abre outro do zero.
  await walk(173, 5, null, 1);
  expect(guidance()).toMatchObject({ bpmSlot: 2, bpmRequestedAt: first + 180000, bpmReceived: true });
  await walk(1, 5, null, 1);
  expect(guidance()).toMatchObject({ bpmSlot: 3, bpmCount: 0, bpmReceived: false });
  expect(guidance().bpmRequestedAt).toBe(first + 360000);
  expect(pendingAction(guidance())).toBe('bpm');
});

it('dentro da faixa e longe do teto o app sobe a carga; junto do teto mantém', async () => {
  const { session, walk } = setup();
  // Aquecimento de 120 s e um bloco de esforço de 6 min a 5 km/h e 1%, com a faixa de 101 a 120 BPM.
  session.start(continuous());
  await walk(121, 4);
  // Com os alvos atingidos há menos de 90 s o BPM ainda é o da carga anterior.
  await walk(60, 5, null, 1);
  await walk(6, 5, 110, 1);
  expect(coach(session)).toBe('10 bpm abaixo do teto · 110 BPM · menos de 90 s nesta carga');
  expect(changes(session)).toEqual([]);
  // Com 2 minutos na carga, 3 dos 10 bpm ficam reservados e 1 é a folga até o teto: os 6 que
  // sobram, a 15 bpm por MET, valem 0,4 MET. Cabem 0,2 km/h e meio ponto de rampa.
  await walk(60, 5, null, 1);
  await walk(6, 5, 110, 1);
  expect(coach(session)).toBe('Sem IA · 10 bpm abaixo do teto · 110 BPM · carga aumentada');
  expect(session.snapshot().active?.plan?.stages[1]).toMatchObject({ speed: 5.2, incline: 1.5 });
  expect(changes(session)).toEqual([
    { second: 252, stage: 1, decision: 'aumentar inclinação', bpm: 110, from: [5, 1], to: [5.2, 1.5], by: 'app' },
  ]);
  expect(pendingAction(session.snapshot().guidance)).toBe('adjust');
  // Na carga nova, a 2 bpm do teto: o alvo foi atingido e nada muda.
  await walk(125, 5.2, null, 1.5);
  await walk(6, 5.2, 118, 1.5);
  expect(coach(session)).toBe('No alvo · 118 BPM');
  expect(session.snapshot().active?.plan?.stages[1]).toMatchObject({ speed: 5.2, incline: 1.5 });
  expect(changes(session)).toHaveLength(1);
});

it('o ajuste fino sobe pela velocidade até 5,2 km/h e não dá o degrau que passaria do teto', async () => {
  const { session, walk } = setup();
  session.start(long());
  await walk(121, 4);
  // 116 BPM com a carga estabilizada (4 min): cabem 3 bpm, 0,2 MET. São 0,2 km/h.
  await walk(245, 5, null, 1);
  await walk(6, 5, 116, 1);
  expect(coach(session)).toBe('Sem IA · 4 bpm abaixo do teto · 116 BPM · carga aumentada');
  expect(session.snapshot().active?.plan?.stages[1]).toMatchObject({ speed: 5.2, incline: 1 });
  expect(changes(session)).toEqual([
    expect.objectContaining({ decision: 'aumentar velocidade', from: [5, 1], to: [5.2, 1] }),
  ]);
  // Na velocidade máxima da caminhada só resta a rampa, e meio ponto (0,22 MET) passaria dos 3 bpm que cabem.
  await walk(245, 5.2, null, 1);
  await walk(6, 5.2, 116, 1);
  expect(coach(session)).toBe('Sem IA · 4 bpm abaixo do teto · 116 BPM · o próximo degrau passaria do teto');
  expect(changes(session)).toHaveLength(1);
  // Com 7 bpm de folga o meio ponto cabe.
  await walk(60, 5.2, null, 1);
  await walk(6, 5.2, 113, 1);
  expect(coach(session)).toBe('Sem IA · 7 bpm abaixo do teto · 113 BPM · carga aumentada');
  expect(session.snapshot().active?.plan?.stages[1]).toMatchObject({ speed: 5.2, incline: 1.5 });
  // Carga nova há 2 minutos, a 5 bpm do teto: a FC ainda sobe sozinha, e o app espera.
  await walk(125, 5.2, null, 1.5);
  await walk(6, 5.2, 115, 1.5);
  expect(coach(session)).toBe('5 bpm abaixo do teto · 115 BPM · BPM ainda se ajustando à carga');
  expect(changes(session)).toHaveLength(2);
});

it('nos 2 últimos minutos do último bloco a carga não sobe mais', async () => {
  const { session, walk } = setup();
  session.start(continuous());
  await walk(121, 4);
  // O bloco de 6 min vai de 2:00 a 8:00: aos 6:10 faltam menos de 2 minutos.
  await walk(245, 5, null, 1);
  await walk(6, 5, 110, 1);
  expect(coach(session)).toBe('10 bpm abaixo do teto · 110 BPM · fim do bloco');
  expect(changes(session)).toEqual([]);
});

it('não mexe na carga onde não há o que ajustar: etapa leve abaixo da faixa e BPM na faixa', async () => {
  const { session, walk } = setup();
  session.start(continuous());
  await walk(3, 4);
  await walk(8, 4, 90);
  expect(coach(session)).toBe('Etapa leve · 90 BPM');
  await walk(25, 4);
  await walk(8, 4, 112);
  expect(coach(session)).toBe('Na faixa · 112 BPM');
  // No bloco de esforço, exatamente no teto da faixa (120 BPM) não há o que decidir.
  await walk(80, 4);
  await walk(100, 5, null, 1);
  await walk(8, 5, 120, 1);
  expect(session.snapshot().guidance?.index).toBe(1);
  expect(coach(session)).toBe('No teto da faixa · 120 BPM');
  expect(changes(session)).toEqual([]);
});

it('em dia de recuperação a faixa é teto: abaixo dela a carga não sobe', async () => {
  const { session, walk } = setup();
  // Faixa de 50–60% da FC máxima: 92 a 110 BPM aos 36 anos.
  session.start({ ...continuous(), objective: 'Recuperação', zone: [50, 60] });
  await walk(121, 4);
  await walk(120, 5, null, 1);
  await walk(8, 5, 85, 1);
  expect(coach(session)).toBe('Abaixo do teto · 85 BPM');
  await walk(30, 5, null, 1);
  await walk(8, 5, 100, 1);
  expect(coach(session)).toBe('Na faixa · 100 BPM');
  expect(changes(session)).toEqual([]);
  // Nem a IA pode aumentar; abaixo do teto, sem a cinta para projetar o fim, nem reduzir: ela não é consultada.
  expect(reviewLoad).not.toHaveBeenCalled();
});

it('em dia de recuperação, com a cinta e o BPM na faixa, a IA não é consultada', async () => {
  const { session, strap } = setup();
  // Faixa de 50–60% da FC máxima: 92 a 110 BPM aos 36 anos. A carga nunca sobe, e com o BPM na
  // faixa, estável, não há o que reduzir.
  session.start({ ...continuous(), objective: 'Recuperação', zone: [50, 60] });
  await strap(120, 4, 80);
  await strap(200, 5, 100, 1);
  expect(session.snapshot().guidance?.index).toBe(1);
  expect(reviewLoad).not.toHaveBeenCalled();
  expect(coach(session)).toBe('Na faixa · 100 BPM');
  expect(changes(session)).toEqual([]);
});

it('em dia de recuperação a carga que a pessoa mantém acima do alvo vira o alvo, e o app não sobe nada', async () => {
  const { session, strap } = setup();
  // Como em 02/12: o plano pede 3 km/h, e a pessoa anda a 4,5 km/h com 102 BPM, dentro da faixa de 92 a 110.
  const plan: Plan = { ...long(), objective: 'Recuperação', zone: [50, 60] };
  plan.stages[1] = { ...plan.stages[1], speed: 3, incline: 0 };
  session.start(plan);
  await strap(120, 4, 80);
  for (let i = 0; i < 150 && !changes(session)!.length; i++) await strap(1, 4.5, 102, 0);
  const [adoption] = changes(session)!;
  expect(adoption).toMatchObject({ stage: 1, decision: 'adotar carga', bpm: 102, from: [3, 0], to: [4.5, 0], by: 'pessoa' });
  // 120 s seguidos na carga, contados do começo do bloco (as 2 primeiras amostras ainda não têm o BPM do momento).
  expect(adoption.second - 120).toBeGreaterThanOrEqual(120);
  expect(adoption.second - 120).toBeLessThanOrEqual(123);
  expect(session.snapshot().active?.plan?.stages[1]).toMatchObject({ speed: 4.5, incline: 0 });
  expect(session.snapshot().guidance).toMatchObject({ speedReached: true, inclineReached: true });
  expect(coach(session)).toBe('Alvo ajustado à esteira · 4,5 km/h e 0% · 102 BPM');
  // Nos alvos novos, 8 bpm abaixo do teto e com mais de 4 minutos na carga: num dia de esforço a carga
  // subiria. Na recuperação a faixa é teto, e nada muda.
  await strap(300, 4.5, 102, 0);
  expect(changes(session)).toHaveLength(1);
  expect(session.snapshot().active?.plan?.stages[1]).toMatchObject({ speed: 4.5, incline: 0 });
  expect(reviewLoad).not.toHaveBeenCalled();
  expect(coach(session)).toBe('Na faixa · 102 BPM');
});

it('na mesma carga há 4 minutos ou mais, uma subida em 30 s é oscilação: a projeção não pede corte, e a IA não é consultada', async () => {
  // 117 BPM, a 3 do teto de 120: a carga não sobe. Depois de `settle` segundos no bloco, a FC sobe a
  // 120 em poucos segundos: 3 bpm em 30 s, que pela subida que perde força levariam o fim a 125.
  const climb = async (settle: number) => {
    const t = setup();
    t.session.start(long());
    await t.strap(120, 4, 80);
    await t.strap(settle, 5, 117, 1);
    await t.strap(30, 5, 120, 1);
    expect(changes(t.session)).toEqual([]);
    return jest.mocked(reviewLoad).mock.calls.filter(([input]) => input.index === 1);
  };
  // As revisões saem a cada 30 s; nos dois casos a subida cai 20 s antes de uma delas.
  // Há 290 s na carga do bloco: a FC já respondeu a ela, a projeção fica nos 120, e só "manter" é aceito.
  expect(await climb(290)).toEqual([]);
  jest.clearAllMocks();
  // A mesma subida 110 s depois da troca de carga (do aquecimento para o bloco): a FC ainda vai a
  // caminho do patamar, a projeção passa do teto, e a IA pode reduzir.
  const calls = await climb(110);
  expect(calls).toHaveLength(1);
  const [[input]] = calls;
  expect(input).toMatchObject({ allowed: ['manter', 'reduzir'], maxRaiseBpm: 0, live: { bpm: 120, rise: 3 } });
  // O tempo na mesma carga medida conta da primeira amostra do bloco.
  expect(input.steadySeconds).toBe((input.now - (T0 + 121_000)) / 1000);
  expect(input.steadySeconds).toBeGreaterThan(110);
  expect(input.steadySeconds).toBeLessThan(240);
});

it('depois de um alívio, 1 bpm acima do teto espera 3 minutos antes de aliviar de novo', async () => {
  const { session, walk } = setup();
  session.start(continuous());
  await walk(121, 4);
  await walk(5, 5, null, 1);
  await walk(6, 5, 125, 1);
  expect(changes(session)).toHaveLength(1);
  // Um minuto depois a FC ainda está descendo: 121, a 1 do teto, não pede outro corte.
  await walk(60, 4.8, null, 0);
  await walk(6, 4.8, 121, 0);
  expect(coach(session)).toBe('Sem IA · Acima da faixa · 121 BPM · aguardando o efeito da redução');
  expect(changes(session)).toHaveLength(1);
  // Três minutos depois do alívio, se continua acima, a carga desce de novo.
  await walk(115, 4.8, null, 0);
  await walk(6, 4.8, 121, 0);
  expect(coach(session)).toBe('Acima da faixa · 121 BPM · carga reduzida');
  expect(changes(session)).toHaveLength(2);
});

it('acima da faixa também corrige em etapa leve, com poucos segundos de pegada', async () => {
  const { session, walk } = setup();
  session.start(continuous());
  // Aos 3 s do aquecimento, a 4 km/h: a sexta leitura já basta.
  await walk(3, 4);
  await walk(5, 4, 125);
  expect(changes(session)).toEqual([]);
  await walk(1, 4, 125);
  expect(coach(session)).toBe('Acima da faixa · 125 BPM · carga reduzida');
  // Etapa leve não leva o ajuste a outras etapas: o bloco e a volta à calma ficam como estavam.
  // 11 bpm até 3 abaixo do teto pediriam 2,8 km/h: a etapa leve para em 3.
  expect(loads(session.snapshot().active?.plan)).toEqual([[3, 0], [5, 1], [4, 0]]);
  expect(changes(session)).toEqual([
    expect.objectContaining({ stage: 0, decision: 'reduzir velocidade', bpm: 125 }),
  ]);
});

it('quanto mais longe do teto, maior a redução, e nenhum alvo exige aumento no painel', async () => {
  const reduced = async (bpm: number, speed = 5, incline = 1) => {
    const { session, walk } = setup();
    session.start(continuous());
    await walk(121, 4);
    await walk(5, speed, null, incline);
    await walk(6, speed, bpm, incline);
    return session.snapshot().active!.plan!.stages[1];
  };
  // 8, 13 e 33 bpm acima de 117: 0,53, 0,87 e 2,2 METs a menos. O bloco não desce de 3 km/h.
  const stages = [];
  for (const bpm of [125, 130, 150]) stages.push(await reduced(bpm));
  expect(stages).toEqual([
    expect.objectContaining({ speed: 4.8, incline: 0 }),
    expect.objectContaining({ speed: 4.1, incline: 0 }),
    expect.objectContaining({ speed: 3, incline: 0 }),
  ]);
  // A pessoa já anda abaixo dos alvos (4,5 km/h e 0,5% no lugar de 5 e 1%): a conta parte do
  // medido, 3,34 METs, e tira dali os mesmos 0,53 METs.
  const slower = await reduced(125, 4.5, 0.5);
  expect(slower.speed).toBeLessThanOrEqual(4.5);
  expect(slower.incline).toBeLessThanOrEqual(0.5);
  expect(slower).toMatchObject({ speed: 3.8, incline: 0 });
});

it('abaixo do piso sobe a carga num bloco de esforço com 90 s nos alvos', async () => {
  const { session, walk } = setup();
  session.start(continuous());
  await walk(121, 4);
  // Com menos de 90 s na carga o BPM ainda é o da carga anterior: nada muda.
  await walk(60, 5, null, 1);
  await walk(6, 5, 95, 1);
  expect(coach(session)).toBe('25 bpm abaixo do teto · 95 BPM · menos de 90 s nesta carga');
  expect(changes(session)).toEqual([]);
  await walk(30, 5, null, 1);
  await walk(6, 5, 95, 1);
  // 16 bpm até o meio da faixa (111) a 15 bpm por MET dariam 1,07 METs: a correção para em 1.
  expect(coach(session)).toBe('Sem IA · Abaixo da faixa · 95 BPM · carga aumentada');
  expect(session.snapshot().active?.plan?.stages[1]).toMatchObject({ speed: 5.1, incline: 3 });
  expect(changes(session)).toEqual([
    expect.objectContaining({ stage: 1, decision: 'aumentar inclinação', bpm: 95 }),
  ]);
  expect(pendingAction(session.snapshot().guidance)).toBe('adjust');
  // A IA podia subir até o meio da faixa, os 16 bpm da regra local, e não reduzir abaixo dela.
  const calls = jest.mocked(reviewLoad).mock.calls;
  expect(calls[calls.length - 1][0]).toMatchObject({ allowed: ['manter', 'aumentar'], maxRaiseBpm: 16 });
});

it('abaixo do piso não sobe a carga fora dos alvos nem com a FC ainda subindo', async () => {
  // A esteira fora dos alvos do bloco (4,5 km/h no lugar de 5).
  const off = setup();
  off.session.start(continuous());
  await off.walk(121, 4);
  await off.walk(100, 4.5, null, 1);
  await off.walk(6, 4.5, 95, 1);
  expect(coach(off.session)).toBe('25 bpm abaixo do teto · 95 BPM · ajuste a esteira aos alvos');
  expect(changes(off.session)).toEqual([]);
  // Nos alvos há tempo, mas a FC ainda subindo: subir a carga agora a levaria acima do teto.
  const rising = setup();
  rising.session.start(continuous());
  await rising.walk(121, 4);
  await rising.walk(100, 5, null, 1);
  await rising.hold(5, [80, 80, 84, 85, 86, 88, 89, 90], 1);
  expect(coach(rising.session)).toMatch(/ bpm abaixo do teto · \d+ BPM · BPM ainda subindo$/);
  expect(rising.session.snapshot().active?.plan?.stages[1]).toMatchObject({ speed: 5, incline: 1 });
  expect(changes(rising.session)).toEqual([]);
});

it('mostra que a carga já está no limite quando não há o que corrigir', async () => {
  // Lona a 0,5 km/h, plana e abaixo do piso de 3 km/h: não há velocidade nem rampa para tirar, e a
  // carga não está "no mínimo" do alvo, está abaixo dele.
  const slow = setup();
  slow.session.start(continuous());
  await slow.walk(3, 0.5);
  await slow.walk(6, 0.5, 130);
  expect(coach(slow.session)).toBe('Acima da faixa · 130 BPM · carga já abaixo do piso de 3 km/h');
  expect(changes(slow.session)).toEqual([]);
  // Caminhada a 5,2 km/h e 15%: não há rampa nem velocidade de caminhada para pôr.
  const steep = setup();
  steep.session.start({ ...continuous(), stages: continuous().stages.map((s) => (s.measure ? s : { ...s, speed: 5.2, incline: 15 })) });
  await steep.walk(121, 4);
  await steep.walk(100, 5.2, null, 15);
  await steep.walk(6, 5.2, 95, 15);
  expect(coach(steep.session)).toBe('Sem IA · Abaixo da faixa · 95 BPM · carga já no máximo');
  expect(changes(steep.session)).toEqual([]);
});

it('descarta a decisão da IA que chega depois de encerrar e começar outra sessão', async () => {
  const { session, walk } = setup();
  const pending = pendingReviews();
  const plan = continuous();
  session.start(plan);
  await walk(121, 4);
  await walk(100, 5, null, 1);
  await walk(6, 5, 110, 1);
  expect(reviewLoad).toHaveBeenCalledTimes(1);
  session.finish('Encerrado no app');
  expect(jest.mocked(reviewLoad).mock.calls[0][1]?.signal?.aborted).toBe(true);
  session.start(plan);
  pending[0]({ decision: 'aumentar', bpm: 6, reason: '' });
  await flush();
  expect(session.snapshot().active?.plan).toEqual(plan);
  expect(coach(session)).toBe('');
});

it('descarta as demonstrações ao abrir e apaga um registro do histórico a pedido', async () => {
  const { session, walk, snapshot, notify } = setup();
  // As sessões da esteira simulada não ficam guardadas de uma abertura para a outra.
  expect(clearSource).toHaveBeenCalledWith('demo');
  jest.mocked(assess).mockResolvedValue({ level: 'Em adaptação', summary: 'ok', maxBpm: 184 });
  await walk(200, 4, 105);
  snapshot.phase = 'idle';
  notify();
  await flush();
  const [saved] = session.snapshot().history;
  session.remove(saved.id);
  expect(deleteWorkout).toHaveBeenCalledWith(saved.id);
  expect(session.snapshot().history).toEqual([]);
});

it('apagar os dados descarta o registro em curso e a avaliação que ainda não voltou', async () => {
  const { session, walk, snapshot, notify } = setup();
  let resolve!: (v: Awaited<ReturnType<typeof assess>>) => void;
  jest.mocked(assess).mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  await walk(200, 4, 105);
  snapshot.phase = 'idle';
  notify();
  expect(assess).toHaveBeenCalledTimes(1);
  snapshot.phase = 'connected';
  await walk(5, 4, 105);
  expect(session.snapshot().active).not.toBeNull();
  jest.mocked(saveWorkout).mockClear();
  session.reset();
  expect(clearData).toHaveBeenCalledTimes(1);
  expect(session.snapshot()).toMatchObject({ profile: null, active: null, history: [] });
  // A resposta da IA chega depois: nada volta para o banco.
  resolve({ level: 'Em adaptação', summary: 'ok', maxBpm: 180 });
  await flush();
  await walk(5, 4, 105);
  expect(saveWorkout).not.toHaveBeenCalled();
  expect(session.snapshot()).toMatchObject({ active: null, history: [] });
});

describe('registro de peso', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const profile: Profile = { age: 36, weightKg: 75, heightCm: 175, sex: 'M' };
  const entry = (at: number, kg: number): WeightEntry => ({ day: dayKey(at), kg, at });
  /** Um treino encerrado de outro dia, com o perfil daquele dia. */
  const past = (at: number, weightKg: number, source: Workout['source'] = 'ble'): Workout => ({
    id: `w${at}`,
    started: at,
    source,
    profile: { ...profile, weightKg },
    plan: null,
    totals: { movingMs: 600000, distanceM: 800, inclineMs: 0, inclineDurationMs: 0, bpmCount: 0, bpmSum: 0, peakBpm: 0 },
    ended: at + 600000,
    reason: 'Encerrado no app',
    estimate: null,
  });
  // O que já estava gravado: duas pesagens de outros dias, a última no peso do perfil.
  const saved = [entry(T0 - 9 * DAY, 76.4), entry(T0 - 2 * DAY, 75)];
  const dbDown = () =>
    jest.mocked(readWeights).mockImplementationOnce(() => {
      throw new Error('database is locked');
    });

  it('a abertura com registro gravado usa o que foi lido e não grava semente', () => {
    // Os treinos dariam outra semente: a do banco é que vale.
    const { session } = setup(profile, { weights: saved, history: [past(T0 - 20 * DAY, 80)] });
    expect(readWeights).toHaveBeenCalledTimes(1);
    expect(session.snapshot().weights).toEqual(saved);
    expect(saveWeights).not.toHaveBeenCalled();
    expect(saveProfileWeighed).not.toHaveBeenCalled();
  });

  it('a abertura com registro vazio cria a semente pelos treinos e pelo perfil e a grava', () => {
    const history = [
      past(T0 - 3 * DAY, 76.5),
      // A esteira simulada não conta, e repetir o peso não é pesar de novo.
      past(T0 - 4 * DAY, 70, 'demo'),
      past(T0 - 6 * DAY, 78),
      past(T0 - 10 * DAY, 78),
    ];
    const { session } = setup(profile, { history });
    // Das mudanças nos treinos e, por fim, o peso do perfil, que é outro, com a data de agora.
    const seed = [entry(T0 - 10 * DAY, 78), entry(T0 - 3 * DAY, 76.5), entry(T0, 75)];
    expect(saveWeights).toHaveBeenCalledTimes(1);
    expect(saveWeights).toHaveBeenCalledWith(seed);
    expect(session.snapshot().weights).toEqual(seed);
  });

  it('a abertura com o banco falhando ao ler o registro deixa o registro vazio e a sessão abre', async () => {
    dbDown();
    const { session, walk } = setup(profile, { weights: saved });
    expect(session.snapshot()).toMatchObject({ weights: [], profile, error: '' });
    expect(saveWeights).not.toHaveBeenCalled();
    // O treino segue sem o gráfico do peso.
    await walk(5, 4, 105);
    expect(session.snapshot().active).not.toBeNull();
  });

  it('mudar o peso no perfil grava o perfil com a pesagem de hoje', () => {
    const { session } = setup(profile, { weights: saved });
    const lighter = { ...profile, weightKg: 74.2 };
    session.setProfile(lighter);
    expect(saveProfileWeighed).toHaveBeenCalledTimes(1);
    expect(saveProfileWeighed).toHaveBeenCalledWith(lighter, entry(T0, 74.2));
    expect(saveProfile).not.toHaveBeenCalled();
    expect(session.snapshot()).toMatchObject({ profile: lighter, weights: [...saved, entry(T0, 74.2)] });
  });

  it('"Registrar peso" com o mesmo peso conta como pesagem do dia', () => {
    const { session } = setup(profile, { weights: saved });
    session.setProfile({ ...profile }, true);
    expect(saveProfileWeighed).toHaveBeenCalledWith(profile, entry(T0, 75));
    expect(saveProfile).not.toHaveBeenCalled();
    expect(session.snapshot().weights).toEqual([...saved, entry(T0, 75)]);
  });

  it('com o registro vazio, salvar o perfil já é a primeira pesagem, mesmo sem mudar o peso', () => {
    // O banco falhou na abertura: o registro em memória ficou vazio.
    dbDown();
    const { session } = setup(profile, { weights: saved });
    const older = { ...profile, age: 37 };
    session.setProfile(older);
    expect(saveProfileWeighed).toHaveBeenCalledWith(older, entry(T0, 75));
    expect(saveProfile).not.toHaveBeenCalled();
    expect(session.snapshot().weights).toEqual([entry(T0, 75)]);
  });

  it('trocar só a idade ou o sexo com registro existente grava só o perfil, sem pesagem', () => {
    const { session } = setup(profile, { weights: saved });
    const older = { ...profile, age: 37 };
    session.setProfile(older);
    const other = { ...older, sex: 'F' as const };
    session.setProfile(other);
    expect(saveProfile).toHaveBeenCalledTimes(2);
    expect(saveProfile).toHaveBeenNthCalledWith(1, older);
    expect(saveProfile).toHaveBeenNthCalledWith(2, other);
    expect(saveProfileWeighed).not.toHaveBeenCalled();
    expect(session.snapshot()).toMatchObject({ profile: other, weights: saved });
  });

  it('duas pesagens no mesmo dia ficam como uma só, a última', () => {
    const { session } = setup(profile, { weights: saved });
    session.setProfile({ ...profile, weightKg: 74.5 }, true);
    jest.advanceTimersByTime(10 * 60 * 1000);
    const later = Date.now();
    expect(dayKey(later)).toBe(dayKey(T0));
    session.setProfile({ ...profile, weightKg: 74.1 }, true);
    expect(saveProfileWeighed).toHaveBeenCalledTimes(2);
    expect(saveProfileWeighed).toHaveBeenLastCalledWith({ ...profile, weightKg: 74.1 }, entry(later, 74.1));
    expect(session.snapshot().weights).toEqual([...saved, entry(later, 74.1)]);
  });

  it('apagar os dados zera o registro de peso', () => {
    const { session } = setup(profile, { weights: saved });
    expect(session.snapshot().weights).toHaveLength(2);
    session.reset();
    expect(clearData).toHaveBeenCalledTimes(1);
    expect(session.snapshot().weights).toEqual([]);
  });
});
