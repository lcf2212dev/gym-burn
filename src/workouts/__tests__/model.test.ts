import {
  accumulate,
  currentCue,
  evidence,
  insufficient,
  logBeats,
  logStage,
  makePlan,
  netWatts,
  newWorkout,
  validProfile,
  validSession,
  type MinuteBeats,
  type StageLog,
} from '../model';
import {
  describe as structureText,
  heartZones,
  sessionMinutes,
  sessionOrder,
  sessionPlan,
  sessions,
  zoneSpan,
  type SessionKey,
} from '../week';
import type { TreadmillSample } from '@/treadmill/types';

const profile = { age: 35, heightCm: 175, weightKg: 75 };
const sample = (at: number, speedKmh: number, heartRateBpm: number | null): TreadmillSample => ({
  at,
  speedKmh,
  heartRateBpm,
  distanceM: null,
  energyKcal: null,
  inclinationPercent: 2,
});

const options = sessionOrder.map((key) => [sessions[key].title, sessions[key]] as const);

it('há cinco sessões de 45 minutos, com o VO₂máx em dois formatos de 16 minutos de esforço', () => {
  expect(sessionOrder.map((key) => sessions[key].goal)).toEqual([
    'Recuperação ativa',
    'Base aeróbica',
    'Limiar',
    'VO₂máx',
    'VO₂máx',
  ]);
  expect(options).toHaveLength(5);
  for (const [, option] of options) expect(sessionMinutes(option)).toBe(45);
  for (const key of sessionOrder) expect(sessions[key].key).toBe(key);
  expect(structureText(sessions.vo2)).toBe('10 min aquecendo, 8 × 2 min com 1 min leves, 11 min desaquecendo');
  for (const { structure } of [sessions.vo2, sessions.vo2Long]) expect(structure.reps * structure.work).toBe(16);
  expect(structureText(sessions.base)).toBe('Contínuo: 5 min aquecendo, 35 min na faixa, 5 min desaquecendo');
  expect(structureText(sessions.vo2Long)).toBe('10 min aquecendo, 4 × 4 min com 3 min leves, 7 min desaquecendo');
});

it('cada treino tem o alvo dentro das cinco zonas de frequência', () => {
  expect(heartZones.map((zone) => [zone.id, zone.name, zone.from])).toEqual([
    ['Z1', 'Recuperação', 50],
    ['Z2', 'Aeróbica base', 60],
    ['Z3', 'Aeróbica moderada', 70],
    ['Z4', 'Limiar', 80],
    ['Z5', 'Máximo (VO₂máx)', 90],
  ]);
  expect(zoneSpan('Recuperação')).toEqual({ ids: 'Z1', feel: 'muito leve' });
  // A base aeróbica, de 65 a 75%, pega o alto da Z2 e o começo da Z3.
  expect(zoneSpan('Base aeróbica')).toEqual({ ids: 'Z2–Z3', feel: 'leve a moderado' });
  expect(zoneSpan('Limiar')).toEqual({ ids: 'Z4', feel: 'forte' });
  expect(zoneSpan('VO₂máx')).toEqual({ ids: 'Z5', feel: 'máximo' });
});

it('monta as etapas de cada sessão com a estrutura do plano semanal', () => {
  const shape = (key: SessionKey) =>
    sessionPlan(sessions[key], 9, 1).stages.map((s) => [s.name, s.seconds, s.speed, s.incline]);
  expect(shape('base')).toEqual([
    ['Aquecimento', 300, 4, 0],
    ['Base aeróbica', 2100, 9, 1],
    ['Volta à calma', 300, 4, 0],
  ]);
  expect(shape('vo2Long')).toEqual([
    ['Aquecimento', 600, 4, 0],
    ['VO₂máx 1/4', 240, 9, 1],
    ['Recuperação', 180, 4, 0],
    ['VO₂máx 2/4', 240, 9, 1],
    ['Recuperação', 180, 4, 0],
    ['VO₂máx 3/4', 240, 9, 1],
    ['Recuperação', 180, 4, 0],
    ['VO₂máx 4/4', 240, 9, 1],
    ['Recuperação', 180, 4, 0],
    ['Volta à calma', 420, 4, 0],
  ]);
  expect(shape('threshold').map((s) => s[1])).toEqual([600, 480, 120, 480, 120, 480, 120, 300]);
  // Em carga de caminhada lenta o trecho leve fica em 80% da velocidade.
  expect(sessionPlan(sessions.recovery, 3.5, 0).stages[0].speed).toBe(2.8);
  expect(sessionPlan(sessions.threshold, 9, 1)).toMatchObject({
    goal: 'Limiar',
    objective: 'Limiar',
    zone: [85, 90],
    minutes: 45,
  });
});

it.each(options)('pede BPM a cada 3 minutos de treino, num relógio fixo, em %s', (_, option) => {
  // 10 km/h: o pedido vale também correndo.
  const plan = sessionPlan(option, 10, 1);
  expect(plan.stages.reduce((n, s) => n + s.seconds, 0)).toBe(45 * 60);
  // O primeiro pedido é a FC de repouso, logo no início e só enquanto a janela está aberta.
  expect(currentCue(plan, 0)).toMatchObject({ index: 0, into: 0, pulse: 0, measure: true });
  expect(currentCue(plan, 0)?.stage.name).toBe('Aquecimento');
  expect(currentCue(plan, 0)).not.toHaveProperty('key');
  expect(currentCue(plan, 89)).toMatchObject({ pulse: 0, measure: true });
  expect(currentCue(plan, 90)).toMatchObject({ pulse: 0, measure: false });
  expect(currentCue(plan, 179)).toMatchObject({ pulse: 0, measure: false });
  // Daí em diante um pedido novo a cada 180 s de treino, sempre aberto.
  expect(currentCue(plan, 180)).toMatchObject({ pulse: 1, measure: true });
  expect(currentCue(plan, 359)).toMatchObject({ pulse: 1, measure: true });
  expect(currentCue(plan, 360)).toMatchObject({ pulse: 2, measure: true });
  // A troca de etapa não adia nem zera o pedido: o número segue o relógio do treino.
  const first = plan.stages[0].seconds;
  const before = currentCue(plan, first - 1)!;
  const second = currentCue(plan, first)!;
  expect(second).toMatchObject({ index: 1, into: 0, measure: true });
  expect(second.stage).toMatchObject({ measure: false, speed: 10 });
  expect(second.pulse).toBe(Math.floor(first / 180));
  expect(before.pulse).toBe(Math.floor((first - 1) / 180));
  // Nem nos últimos segundos de uma etapa o pedido deixa de valer.
  const off = Array.from({ length: 45 * 60 - 180 }, (_, i) => 180 + i).filter((elapsed) => {
    const cue = currentCue(plan, elapsed)!;
    return cue.pulse !== Math.floor(elapsed / 180) || !cue.measure;
  });
  expect(off).toEqual([]);
  expect(currentCue(plan, 45 * 60 - 1)).toMatchObject({ pulse: 14, left: 1, measure: true });
  expect(currentCue(plan, 45 * 60)).toBeNull();
});

it('ignora pausa e lacuna BLE e calcula apenas o esforço observado', () => {
  const w = newWorkout(profile, 'ble', sessionPlan(sessions.vo2Long, 8, 4));
  const samples = [
    sample(0, 3.6, 110),
    sample(1000, 3.6, null),
    sample(12000, 3.6, 130),
    sample(13000, 0, 88),
    sample(14000, 4, null),
  ];
  samples.forEach((s, i) => {
    w.totals = accumulate(w.totals, s, samples[i - 1] ?? null);
  });
  expect(evidence(w)).toMatchObject({
    movingSeconds: 1,
    distanceMeters: 1,
    averageKmh: 3.6,
    averageIncline: 2,
    bpmReadings: 2,
    averageBpm: 120,
    peakBpm: 130,
  });
});

it('registra por etapa a posição na faixa, o fim do bloco, a recuperação e o pico validado', () => {
  const zone = { low: 100, high: 120 };
  let log: StageLog | undefined;
  let previous: TreadmillSample | null = null;
  const feed = (into: number, bpm: number | null, speed = 5) => {
    const s = sample(into * 1000, speed, bpm);
    log = logStage(log, s, previous, zone, into);
    previous = s;
  };
  feed(0, null);
  feed(1, 95);
  feed(2, 110);
  feed(3, 180); // leitura solta: não vira pico
  feed(4, 112);
  feed(50, 125); // depois de uma lacuna do rádio: a leitura conta, o tempo não
  feed(51, 126);
  feed(52, 127);
  feed(53, 0, 0); // lona parada não entra
  expect(log).toMatchObject({
    ms: 6000,
    bpmCount: 7,
    zone: [1, 2, 4],
    tail: [95, 110, 180, 112, 125, 126, 127],
    early: [125, 126, 127],
    top: 126,
  });
  expect(log!.inclineMs / log!.inclineDurationMs).toBe(2);
});

it('com a cinta o pico validado é a mediana de 10 leituras seguidas, e fica guardado quando ele aconteceu', () => {
  const zone = { low: 100, high: 120 };
  const feed = (values: number[], source?: 'strap') => {
    let log: StageLog | undefined;
    let previous: TreadmillSample | null = null;
    values.forEach((bpm, t) => {
      const s = { ...sample(t * 1000, 5, bpm), heartRateSource: source };
      log = logStage(log, s, previous, zone, t);
      previous = s;
    });
    return log!;
  };
  // 20 s em 150 e um surto de 4 s em 190 (artefato): com o sensor de mão ele viraria o pico.
  const bpm = [...Array(20).fill(150), 190, 190, 190, 190, ...Array(10).fill(150)];
  expect(feed(bpm)).toMatchObject({ top: 190, topAtMs: 21000 });
  // Com a cinta, 4 leituras em 10 não seguram a mediana: o pico é 150, desde a 10ª leitura.
  expect(feed(bpm, 'strap')).toMatchObject({ top: 150, topAtMs: 9000 });
  // Uma subida de verdade, de 10 s ou mais, vira o pico quando passa a ser a maioria das 10 leituras.
  const climb = [...Array(20).fill(150), ...Array(12).fill(172), ...Array(10).fill(165)];
  expect(feed(climb, 'strap')).toMatchObject({ top: 172, topAtMs: 25000 });
  // Fora da lona o tempo conta, mas o BPM não entra em nenhuma conta da etapa.
  let log: StageLog | undefined;
  let previous: TreadmillSample | null = null;
  [130, 131, 90, 90].forEach((value, t) => {
    const s = sample(t * 1000, 5, value);
    log = logStage(log, s, previous, zone, t, t >= 2);
    previous = s;
  });
  expect(log).toMatchObject({ ms: 3000, offBeltMs: 2000, bpmCount: 2, bpmSum: 261, tail: [130, 131], zone: [0, 0, 2] });
  expect(logBeats([[261, 2]], sample(3000, 5, 90), sample(2000, 5, 90), 3, true)).toEqual([[261, 2]]);
  // Nos totais também: o BPM de quem está ao lado da lona não conta, e o gasto desses segundos é o de quem está em pé.
  let totals = newWorkout(profile, 'ble', null).totals;
  let last: TreadmillSample | null = null;
  [130, 131, 90, 90].forEach((value, t) => {
    const s = { ...sample(t * 1000, 5, value), heartRateSource: 'strap' as const };
    totals = accumulate(totals, s, last, { offBelt: t >= 2 });
    last = s;
  });
  expect(totals).toMatchObject({ movingMs: 3000, bpmCount: 2, bpmSum: 261, peakBpm: 131, strapCount: 2 });
  // Um segundo na carga (5 km/h a 2%, LCDA: 4,0076 W/kg) e dois em pé ao lado da lona, a 0,19 W/kg: 4,3876 J/kg.
  expect(totals.netJoules).toBeCloseTo(4.0076 + 2 * 0.19, 3);
});

describe('netWatts', () => {
  it('andando segue a LCDA, com o custo de ficar em pé como piso', () => {
    // Parado: só o termo de ficar em pé, 0,19 W/kg, com ou sem rampa (S = 0 zera os outros termos).
    expect(netWatts(0, 0, false)).toBe(0.19);
    expect(netWatts(0, 0)).toBe(0.19);
    expect(netWatts(0, 10)).toBe(0.19);
    // 5,2 km/h = 1,4444 m/s: 0,19 + 1,78 × 1,4444^0,58 + 0,27 × 1,4444⁴ = 0,19 + 2,2032 + 1,1753 = 3,5685.
    expect(netWatts(5.2, 0)).toBeCloseTo(3.5685, 4);
    // A 4 km/h (1,1111 m/s): 0,19 + 1,78 × 1,0630 + 0,27 × 1,5242 = 2,4937.
    expect(netWatts(4, 0)).toBeCloseTo(2.4937, 4);
    // Com 10% de rampa: 1,1^42 = 54,76, 1 − 1,05^(−53,76) = 0,9274, e 34 × 1,4444 × 0,1 × 0,9274 = 4,5547 a mais.
    expect(netWatts(5.2, 10)).toBeCloseTo(8.1232, 4);
    // 5 km/h a 2%, o mesmo do teste dos totais acima.
    expect(netWatts(5, 2)).toBeCloseTo(4.0076, 4);
  });

  it('correndo segue a equação do ACSM sem o repouso', () => {
    // 10 km/h = 166,67 m/min a 1%: (0,2 + 0,9 × 0,01) × 166,67 = 34,833 ml/kg/min, × 20,92 ÷ 60 = 12,1452 W/kg.
    expect(netWatts(10, 1)).toBeCloseTo(12.1452, 4);
    // 6 km/h no plano: 0,2 × 100 = 20 ml/kg/min, 6,9733 W/kg.
    expect(netWatts(6, 0)).toBeCloseTo(6.9733, 4);
    // 8 km/h a 1%: 0,209 × 133,33 × 0,34867 = 9,7162.
    expect(netWatts(8, 1)).toBeCloseTo(9.7162, 4);
  });

  it('o passo medido manda nos dois sentidos, em qualquer velocidade', () => {
    // A 4 km/h correndo: 0,2 × 66,67 × 0,34867 = 4,6489, e não os 2,4937 da caminhada.
    expect(netWatts(4, 0, true)).toBeCloseTo(4.6489, 4);
    // A 8 km/h andando: a caminhada (acima do limite da LCDA, veja o teste abaixo), 8,2149, e não os 9,7162 da corrida.
    expect(netWatts(8, 1, false)).toBeCloseTo(8.2149, 4);
    // Dentro da faixa de transição o passo medido também dispensa a reta: 5,2 km/h correndo, 0,2 × 86,67 × 0,34867.
    expect(netWatts(5.2, 0, true)).toBeCloseTo(6.0436, 4);
    expect(netWatts(5.6, 0, false)).toBeCloseTo(4.0708, 4);
    // `null` vale o mesmo que sem cadência.
    expect(netWatts(5.6, 0, null)).toBe(netWatts(5.6, 0));
  });

  it('andando acima de 1,96 m/s (7,056 km/h) vale o gasto por metro do limite, em linha reta com a velocidade', () => {
    // No limite, no plano: 0,19 + 1,78 × 1,96^0,58 + 0,27 × 1,96⁴ = 6,8045 W/kg, 3,4717 J/kg por metro.
    // A 1%: 7,2455 no limite.
    // Abaixo do limite nada muda: 7 km/h (1,9444 m/s) ainda é a LCDA pura.
    expect(netWatts(7, 0, false)).toBeCloseTo(6.6673, 4);
    // Acima: o gasto do limite × S ÷ 1,96. 7,1 km/h: 6,8045 × 1,9722 ÷ 1,96 = 6,8469.
    expect(netWatts(7.1, 0, false)).toBeCloseTo(6.8469, 4);
    // 8 km/h a 1%: 7,2455 × 2,2222 ÷ 1,96 = 8,2149 (a LCDA extrapolada dava 10,103).
    expect(netWatts(8, 1, false)).toBeCloseTo(8.2149, 4);
    // 10 e 22 km/h no plano: 3,4717 × 2,7778 = 9,6435 e 3,4717 × 6,1111 = 21,2157.
    expect(netWatts(10, 0, false)).toBeCloseTo(9.6435, 4);
    expect(netWatts(22, 0, false)).toBeCloseTo(21.2157, 4);
    // Contínua no limite: 7,0559 e 7,0561 km/h ficam a menos de 0,001 W/kg do valor nele.
    expect(netWatts(7.056, 0, false)).toBeCloseTo(6.8045, 4);
    expect(Math.abs(netWatts(7.0559, 0, false) - 6.8045)).toBeLessThan(0.001);
    expect(Math.abs(netWatts(7.0561, 0, false) - 6.8045)).toBeLessThan(0.001);
    expect(Math.abs(netWatts(7.0561, 5, false) - netWatts(7.0559, 5, false))).toBeLessThan(0.001);
    // Linear acima do limite: o dobro da velocidade, o dobro do gasto, com ou sem rampa.
    expect(netWatts(20, 0, false)).toBeCloseTo(2 * netWatts(10, 0, false), 9);
    expect(netWatts(16, 5, false)).toBeCloseTo(2 * netWatts(8, 5, false), 9);
    // Nunca passa da corrida no plano (antes, o S⁴ da LCDA levava 10 km/h andando a quase o dobro da corrida).
    for (const kmh of [7.1, 8, 10, 14, 22]) {
      expect(netWatts(kmh, 0, false)).toBeLessThan(netWatts(kmh, 0, true));
    }
    // 10 km/h correndo no plano: 0,2 × 166,67 × 0,34867 = 11,6222; 22 km/h: 25,5689.
    expect(netWatts(10, 0, true)).toBeCloseTo(11.6222, 4);
    expect(netWatts(22, 0, true)).toBeCloseTo(25.5689, 4);
  });

  it('sem cadência, entre 5,2 e 6 km/h vai em linha reta da caminhada a 5,2 à corrida a 6, sem salto nas pontas', () => {
    // No plano: de 3,5685 (LCDA a 5,2) a 6,9733 (corrida a 6), 0,8512 a cada 0,2 km/h.
    expect([5.2, 5.4, 5.6, 5.8, 6].map((kmh) => Math.round(netWatts(kmh, 0) * 1000) / 1000)).toEqual([
      3.569, 4.42, 5.271, 6.122, 6.973,
    ]);
    // A 10%: na metade, (8,1232 + 10,1113) ÷ 2 = 9,1173 (corrida a 6 km/h e 10%: 0,29 × 100 × 0,34867 = 10,1113).
    expect(netWatts(5.6, 10)).toBeCloseTo(9.1173, 4);
    // Contínua nas duas pontas: logo depois de 5,2 e logo antes de 6 o valor encosta no da ponta.
    expect(Math.abs(netWatts(5.2001, 0) - netWatts(5.2, 0))).toBeLessThan(0.001);
    expect(Math.abs(netWatts(5.9999, 0) - netWatts(6, 0))).toBeLessThan(0.001);
    expect(Math.abs(netWatts(5.2001, 10) - netWatts(5.2, 10))).toBeLessThan(0.001);
    expect(Math.abs(netWatts(5.9999, 10) - netWatts(6, 10))).toBeLessThan(0.001);
    // 5,2 é caminhada e 6 é corrida.
    expect(netWatts(5.2, 0)).toBe(netWatts(5.2, 0, false));
    expect(netWatts(6, 0)).toBe(netWatts(6, 0, true));
  });
});

it('guarda os batimentos minuto a minuto, só com a lona andando', () => {
  let beats: MinuteBeats[] | undefined;
  let previous: TreadmillSample | null = null;
  const feed = (elapsed: number, bpm: number | null, speed = 5) => {
    const s = sample(elapsed * 1000, speed, bpm);
    beats = logBeats(beats, s, previous, elapsed);
    previous = s;
  };
  feed(10, 100);
  feed(11, 104);
  feed(59, null);
  expect(beats).toEqual([[204, 2]]);
  // Minutos sem leitura ficam zerados até o da leitura seguinte.
  feed(200, 130);
  feed(201, 0);
  feed(202, 140, 0);
  expect(beats).toEqual([[204, 2], [0, 0], [0, 0], [130, 1]]);
});

it('separa sessão válida de fragmento e de sessão sem leituras', () => {
  const w = newWorkout(profile, 'ble', null);
  const short = { ...w, totals: { ...w.totals, movingMs: 179000, bpmCount: 50 } };
  const blind = { ...w, totals: { ...w.totals, movingMs: 600000, bpmCount: 9 } };
  const good = { ...w, totals: { ...w.totals, movingMs: 180000, bpmCount: 10 } };
  expect([short, blind, good].map(validSession)).toEqual([false, true, true]);
  expect([short, blind, good].map(insufficient)).toEqual([true, true, false]);
});

it('rejeita alvos inválidos e perfil incompleto', () => {
  expect(validProfile(profile)).toBe(true);
  expect(validProfile({ ...profile, heightCm: 0 })).toBe(false);
  // O sexo é opcional; preenchido, tem de ser um dos dois da tabela de referência.
  expect(validProfile({ ...profile, sex: 'F' })).toBe(true);
  expect(validProfile({ ...profile, sex: 'X' as never })).toBe(false);
  const structure = { warmup: 5, reps: 1, work: 35, recovery: 0, cooldown: 5 };
  // Não há teto além do que a esteira alcança: 22 km/h e 15%.
  expect(makePlan('Base aeróbica', structure, 22, 15).stages[1]).toMatchObject({ speed: 22, incline: 15 });
  expect(() => makePlan('Base aeróbica', structure, 22.5, 1)).toThrow();
  expect(() => makePlan('Base aeróbica', structure, 6, 15.5)).toThrow();
  expect(() => makePlan('Base aeróbica', structure, 4, NaN)).toThrow();
  expect(() => makePlan('Resistência' as never, structure, 4, 1)).toThrow();
  expect(() => makePlan('Base aeróbica', { ...structure, reps: 0 }, 4, 1)).toThrow();
});
