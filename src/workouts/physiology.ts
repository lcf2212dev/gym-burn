import {
  HILL_TOP_PERCENT,
  inRange,
  MAX_SPEED_KMH,
  median,
  metabolicCost,
  netWatts,
  RUN_FROM_KMH,
  validBpm,
  WALK_TOP_KMH,
  type Change,
  type HeartProfile,
  type StageLog,
  type Plan,
  type Profile,
  type Workout,
  type Zone,
} from './model';

export type Pulse = { at: number; bpm: number };

/** Duas leituras separadas por mais que isto pertencem a pegadas diferentes no sensor. */
export const CONTACT_GAP_MS = 3000;

export const foxMax = (age: number) => 220 - age;
export const tanakaMax = (age: number) => Math.round(208 - 0.7 * age);
/** FC máxima estimada só pela idade: a média das duas fórmulas. */
export const ageMax = (age: number) => Math.round((foxMax(age) + tanakaMax(age)) / 2);

/**
 * Limites aceitos para a FC máxima prevista pela IA. Caminhada submáxima não
 * mede a máxima: o erro típico de qualquer previsão é de ±10 bpm. O piso medido
 * (`maxFloor`) é o único dado duro, e a previsão nunca fica abaixo dele.
 */
export function maxBounds(age: number, floor: number | null) {
  const estimates = [foxMax(age), tanakaMax(age)];
  const low = Math.max(Math.min(...estimates) - 10, floor ?? 0);
  return { low, high: Math.max(Math.max(...estimates) + 10, low) };
}

/** Maior pico validado (mediana de 10 leituras seguidas da cinta, ou de 3 do sensor de mão) entre as sessões. */
export function observedPeak(history: Workout[]) {
  const top = Math.max(0, ...history.flatMap((w) => (w.log ?? []).map((l) => l?.top ?? 0)));
  return top || null;
}

/** Quantos bpm acima do teto da faixa fazem de um alívio uma redução forçada. */
export const FORCED_REDUCTION_BPM = 5;

/**
 * Reduções de carga que pesam na avaliação da sessão: as feitas com o BPM 5 ou
 * mais acima do teto da faixa. O app alivia a carga já com 1 a 3 bpm de excesso, e
 * para quem treina junto do teto esse alívio pequeno é rotina, não sinal de
 * carga errada. A decisão tomada na recuperação para o bloco seguinte (`by:
 * 'bloco'`) também não conta: ela não alivia ninguém no meio do esforço.
 */
export function forcedReductions(w: Workout) {
  const { high } = dailyTarget(w.plan, w.profile, w.hr);
  return (w.changes ?? []).filter(
    (c) => c.by !== 'bloco' && c.decision.startsWith('reduzir') && c.bpm >= high + FORCED_REDUCTION_BPM,
  ).length;
}

/** Sessão levada até o fim (90% do plano, ou 20 min de treino livre) sem redução forçada de carga. */
function sustained(w: Workout) {
  const finished = w.totals.movingMs >= (w.plan ? w.plan.minutes * 54000 : 1200000);
  return finished && !forcedReductions(w);
}

/** Quanto a FC máxima fica, no mínimo, acima do pico de uma sessão sustentada. */
const SUSTAINED_MARGIN_BPM = 5;
/** Um bloco de esforço com tanto da duração feita conta como concluído. */
const BLOCK_DONE_SHARE = 0.9;
/** Quanto tempo a pessoa tem de seguir no mesmo bloco depois do pico para ele contar como sustentado. */
const HELD_AFTER_PEAK_MS = 240_000;
/** Um alívio até tanto depois do pico diz que ele pesou: aí seguir no bloco não conta. */
const PEAK_RELIEF_SECONDS = 60;

/** O ajuste baixou a carga. O nome não basta: o aumento de uma corrida com rampa antiga baixa a rampa. */
function eased(c: Change) {
  if (c.from && c.to) return metabolicCost(...c.to) < metabolicCost(...c.from);
  return c.decision.startsWith('reduzir');
}

/**
 * Os picos validados de uma sessão em que a pessoa seguiu depois deles, só dos
 * blocos de esforço (no treino livre, o registro único): o pico do
 * aquecimento, de uma recuperação ou da volta à calma nunca leva folga. São
 * todos, se a sessão foi levada até o fim sem redução forçada; senão, os de
 * cada bloco depois do qual a pessoa concluiu outro bloco de esforço (90% da
 * duração ou mais, sem contar o tempo fora da lona), ou em que ela seguiu 4
 * min ou mais no mesmo bloco, na lona, sem alívio no minuto seguinte ao pico.
 * Esses valem mesmo com redução forçada na sessão: quem fez mais um tiro
 * depois de chegar a 179 não estava no máximo. O primeiro critério só precisa
 * da ordem das etapas (o pico é o da etapa em que aconteceu), e vale também
 * nos registros mais antigos; o segundo precisa de quando foi o pico.
 */
function heldPeaks(w: Workout): number[] {
  const logs = w.log ?? [];
  const stages = w.plan?.stages ?? [];
  const effort = (i: number) => (w.plan ? !!stages[i] && !stages[i].measure : i === 0);
  if (sustained(w)) return logs.flatMap((l, i) => (l?.top && effort(i) ? [l.top] : []));
  const starts = stages.map((_, i) => stages.slice(0, i).reduce((n, s) => n + s.seconds, 0));
  const onBelt = (l: StageLog | undefined) => (l?.ms ?? 0) - (l?.offBeltMs ?? 0);
  const done = (i: number) =>
    effort(i) && !!stages[i] && onBelt(logs[i]) >= stages[i].seconds * 1000 * BLOCK_DONE_SHARE;
  return logs.flatMap((l, i) => {
    if (!l?.top || !effort(i)) return [];
    if (stages.some((_, j) => j > i && done(j))) return [l.top];
    if (l.topAtMs === undefined) return [];
    // Não se sabe se o tempo fora da lona foi antes ou depois do pico: ele sai todo.
    if (onBelt(l) - l.topAtMs < HELD_AFTER_PEAK_MS) return [];
    const peak = (starts[i] ?? 0) + l.topAtMs / 1000;
    const relief = (w.changes ?? []).some(
      (c) => c.stage === i && c.by !== 'bloco' && eased(c) && c.second >= peak && c.second <= peak + PEAK_RELIEF_SECONDS,
    );
    return relief ? [] : [l.top];
  });
}

/**
 * Piso medido da FC máxima: o maior pico validado entre as sessões. Quando a
 * pessoa seguiu depois do pico (veja `heldPeaks`), ela não estava no máximo: o
 * piso fica 5 bpm acima dele, sem passar do limite alto das estimativas pela
 * idade (`maxBounds`, a maior delas + 10). A folga é uma suposição; o pico
 * observado em si é medida, e vale como piso mesmo acima desse limite, até 10
 * bpm além dele (199 aos 41 anos). Mais alto que isso é artefato (10 leituras
 * seguidas a 205 de uma cinta mal encostada, por exemplo): o pico é
 * descartado, senão viraria piso da FC máxima para sempre.
 */
export function maxFloor(sessions: Workout[]) {
  const floors = sessions.flatMap((w) => {
    const { high } = maxBounds(w.profile.age, null);
    const plausible = (top: number) => top > 0 && top <= high + ARTIFACT_MARGIN_BPM;
    const observed = (w.log ?? []).map((l) => l?.top ?? 0).filter(plausible);
    const held = heldPeaks(w).filter(plausible).map((top) => Math.min(top + SUSTAINED_MARGIN_BPM, high));
    return [...observed, ...held];
  });
  const floor = Math.max(0, ...floors);
  return floor || null;
}

/** Quanto um pico pode passar do limite alto das estimativas pela idade antes de ser tratado como artefato. */
const ARTIFACT_MARGIN_BPM = 10;

/**
 * Leitura de repouso do dia andando. A esteira só lê batimentos com a lona
 * andando, então vale a leitura mais cedo possível: as primeiras do treino, sem
 * as 2 iniciais de cada pegada (o sensor de mão ainda está estabilizando). Fica
 * de 10 a 20 bpm acima do repouso real; `heartProfile` desconta isso. `closed`
 * indica que a janela inicial acabou. Com a cinta e a lona parada antes do
 * treino, o repouso sai de `stillRest` (`rest.ts`), sem desconto.
 */
export function restingBpm(readings: Pulse[], closed: boolean): number | null {
  const kept: number[] = [];
  let contact = 0;
  let last = -Infinity;
  for (const r of readings) {
    contact = r.at - last > CONTACT_GAP_MS ? 1 : contact + 1;
    last = r.at;
    if (contact > 2) kept.push(r.bpm);
  }
  if (kept.length >= 5) return median(kept.slice(0, 5));
  return closed && kept.length >= 4 ? median(kept) : null;
}

/**
 * Quanto a leitura do primeiro minuto fica acima do repouso real: a pessoa já
 * está em pé e andando devagar.
 */
export const WALKING_OFFSET_BPM = 15;

/**
 * A FC de repouso de um registro, pronta para a conta: a medida parado vale
 * como está; a do primeiro minuto andando (e a dos registros sem origem, que
 * são todas andando) perde os 15 bpm de quem já está em pé e andando. `null`
 * sem medida.
 */
export function restOf(w: Pick<Workout, 'restBpm' | 'restSource'>): number | null {
  if (!validBpm(w.restBpm)) return null;
  return w.restSource === 'parado' ? w.restBpm : w.restBpm - WALKING_OFFSET_BPM;
}

/** Com tantas medidas parado entre as 5 últimas, o repouso em uso é a mediana delas. */
const STILL_RESTS_FOR_MEDIAN = 3;

/**
 * Repouso e máxima em uso, a partir do histórico da mesma origem (mais novo
 * primeiro). O repouso serve de ponto de partida para a relação entre carga e
 * frequência cardíaca, e sai das 5 últimas medidas de repouso:
 * - com 3 ou mais delas medidas parado, é a mediana das paradas, sem desconto.
 *   Uma medida parado é direta: a menor delas só propagaria o erro de uma
 *   leitura falsa para baixo (cinta mal assentada) por 5 treinos;
 * - senão, é a menor das 5, cada uma pela sua origem (`restOf`). A menor fazia
 *   sentido para as leituras andando, que são enviesadas para cima: a mais
 *   baixa é a que chegou mais perto do repouso.
 * A máxima é a mediana das 3 últimas previsões da IA, para uma resposta ruim
 * não deslocar a faixa sozinha.
 */
export function heartProfile(profile: Profile, history: Workout[]): HeartProfile {
  const rests = history.filter((w) => validBpm(w.restBpm)).slice(0, 5);
  const still = rests.filter((w) => w.restSource === 'parado').map((w) => w.restBpm!);
  // Num empate vale a mais nova.
  const lowest = rests.reduce<Workout | null>(
    (best, w) => (best === null || restOf(w)! < restOf(best)! ? w : best),
    null,
  );
  const predicted = history
    .map((w) => w.estimate?.maxBpm)
    .filter(validBpm)
    .slice(0, 3);
  const rest =
    still.length >= STILL_RESTS_FOR_MEDIAN
      ? { rest: median(still), restSource: 'parado' as const }
      : lowest
        ? { rest: restOf(lowest), restSource: lowest.restSource ?? ('andando' as const) }
        : { rest: null };
  return {
    ...rest,
    max: predicted.length ? median(predicted) : foxMax(profile.age),
    maxSource: predicted.length ? 'IA' : 'idade',
  };
}

// O plano semanal dá as faixas em % da FC máxima, e cada plano carrega a sua.
// Estas são as dos planos gravados antes dele, que só tinham o nome do objetivo.
const legacyBands: Record<string, [number, number]> = {
  'Recuperação leve': [50, 60],
  'Base aeróbica': [55, 65],
  'Resistência moderada': [60, 70],
};
/** Sem plano (treino livre) vale a base aeróbica do plano semanal. */
const FREE_ZONE: [number, number] = [65, 75];

function legacyObjective(plan: Plan) {
  const goal: string = plan.goal;
  return (
    plan.objective ??
    (goal === 'Recuperação ativa'
      ? 'Recuperação leve'
      : goal === 'Resistência'
        ? 'Resistência moderada'
        : 'Base aeróbica')
  );
}

/** Nome da faixa de intensidade do treino. */
export function planObjective(plan: Plan | null): string {
  return !plan ? 'Base aeróbica' : plan.zone ? (plan.objective ?? plan.goal) : legacyObjective(plan);
}

/** Faixa de BPM dos blocos de esforço: os percentuais do plano sobre a FC máxima em uso. */
export function dailyTarget(plan: Plan | null, profile: Profile, hr?: HeartProfile) {
  const max = hr?.max ?? foxMax(profile.age);
  const [low, high] =
    plan?.zone ?? (plan ? (legacyBands[legacyObjective(plan)] ?? legacyBands['Base aeróbica']) : FREE_ZONE);
  return {
    objective: planObjective(plan),
    low: Math.round((max * low) / 100),
    high: Math.round((max * high) / 100),
  };
}

/** Quantos bpm abaixo do teto da faixa ainda contam como estar no alvo. */
export const AIM_SPAN_BPM = 3;

/**
 * Onde o BPM dos blocos de esforço deve ficar dentro da faixa do dia. A pessoa
 * treina no alto da faixa: a conta do plano busca o teto (`bpm`), e de 3 bpm
 * abaixo dele até ele (`low` a `high`) a carga já está certa. Em dia de
 * recuperação a faixa é um teto a não passar: a conta busca o terço de baixo e
 * a faixa inteira serve.
 */
export function aimBand(zone: Zone, objective: string) {
  if (objective.startsWith('Recuperação'))
    return { bpm: zone.low + Math.round((zone.high - zone.low) / 3), low: zone.low, high: zone.high };
  return { bpm: zone.high, low: zone.high - AIM_SPAN_BPM, high: zone.high };
}

/**
 * Custo metabólico de uma carga, em METs com uma casa decimal, pelas equações
 * do ACSM: caminhada abaixo de 6 km/h, corrida a partir daí. A frequência
 * cardíaca sobe quase em linha reta com ele, o que permite comparar cargas
 * diferentes.
 */
export function mets(kmh: number, inclinePercent: number) {
  return Math.round(metabolicCost(kmh, inclinePercent) * 10) / 10;
}

/** bpm por MET quando não há FC de repouso para traçar a reta da pessoa. */
export const DEFAULT_BPM_PER_MET = 15;

/**
 * Inclinação da reta entre carga e frequência cardíaca, em bpm por MET, a
 * partir de uma leitura (`bpm` numa carga de `cost` METs) e da FC de repouso.
 * Fora de 8 a 25, ou sem repouso, vale 15: a mesma conta do plano do dia.
 */
export function bpmPerMet(bpm: number, cost: number, rest: number | null) {
  const slope = rest === null ? NaN : (bpm - rest) / (cost - 1);
  return inRange(slope, 8, 25) ? slope : DEFAULT_BPM_PER_MET;
}

const JOULES_PER_KCAL = 4184;
const DAY_SECONDS = 86400;

/**
 * Gasto de repouso da pessoa, em W por kg de peso, pela equação de Mifflin-St
 * Jeor (kcal por dia = 10·peso + 6,25·altura − 5·idade + 5 para homens ou
 * − 161 para mulheres). Sem o sexo no perfil vale o meio entre os dois, que
 * erra o repouso em 4% para um lado ou para o outro, menos de 1% das kcal de
 * um treino.
 *
 * O valor de livro, 1 MET = 3,5 ml de oxigênio por kg por minuto (1,22 W/kg),
 * é o de uma pessoa magra: quanto maior o peso, menor o repouso por kg, e em
 * pessoas com obesidade o medido fica perto de 2,5 ml/kg/min.
 */
export function restWatts(profile: Profile) {
  const sex = profile.sex === 'M' ? 5 : profile.sex === 'F' ? -161 : -78;
  const kcalPerDay = 10 * profile.weightKg + 6.25 * profile.heightCm - 5 * profile.age + sex;
  // O piso só pega um perfil absurdo (o Perfil aceita 10 kg aos 120 anos), em que a equação fica negativa.
  return Math.max(0, (kcalPerDay * JOULES_PER_KCAL) / DAY_SECONDS / profile.weightKg);
}

/** kcal por hora numa carga, com o repouso: o ritmo de gasto de quem a mantém. */
export function kcalPerHour(profile: Profile, kmh: number, inclinePercent: number) {
  return Math.round(
    ((restWatts(profile) + netWatts(kmh, inclinePercent)) * profile.weightKg * 3600) / JOULES_PER_KCAL,
  );
}

/**
 * Estimativa das kcal gastas na sessão, com o tempo em que a lona andou:
 * `active` é o gasto acima do repouso (o que o treino acrescentou ao dia), e
 * `total` soma a ele o repouso da pessoa nesse tempo (`restWatts`). O gasto
 * acima do repouso é o da carga medida a cada segundo (`netWatts`, pela
 * velocidade, a inclinação e o passo) vezes o peso do perfil do dia. A
 * frequência cardíaca não entra: com a carga medida, ela não melhora a
 * estimativa. `null` sem tempo em movimento.
 */
export function energyKcal(w: Workout) {
  const t = w.totals;
  if (!t.movingMs) return null;
  // Os registros mais antigos não têm a soma segundo a segundo: a conta sai da
  // carga média de cada etapa, ou da sessão inteira.
  const average = (p: { ms: number; distanceM: number; inclineMs: number; inclineDurationMs: number }) =>
    (netWatts((p.distanceM * 3600) / p.ms, p.inclineDurationMs ? p.inclineMs / p.inclineDurationMs : 0) * p.ms) /
    1000;
  const logs = (w.log ?? []).filter((l) => l?.ms > 0);
  const netJoules =
    t.netJoules ??
    (logs.length ? logs.reduce((n, l) => n + average(l), 0) : average({ ...t, ms: t.movingMs }));
  const kcal = (joulesPerKg: number) => (joulesPerKg * w.profile.weightKg) / JOULES_PER_KCAL;
  const active = kcal(netJoules);
  return {
    total: Math.round(active + kcal((restWatts(w.profile) * t.movingMs) / 1000)),
    active: Math.round(active),
  };
}

/**
 * As cargas entre as quais a IA escolhe, da mais leve à mais pesada:
 * caminhada plana até 5,2 km/h, depois rampa a 5,2 km/h até o máximo da
 * esteira (15%, 10,2 METs), e só então corrida a 1%, a partir da primeira
 * velocidade que custa mais que a rampa toda (9,5 km/h). A pessoa prefere
 * subir a rampa a correr: a corrida só aparece quando a caminhada já não tem
 * como pesar mais, e nenhuma linha fica entre o teto da caminhada e o começo
 * da corrida.
 *
 * As duas equações do ACSM não se comparam bem para quem corre devagar (a de
 * corrida superestima a corrida lenta, e a de caminhada subestima a caminhada
 * acima de 5,2 km/h). Por isso um alívio nunca troca a corrida pela rampa
 * (`correctedStage`), e uma sessão corrida mais leve que a rampa toda não tem
 * a carga repetida no plano (`rampTopMets`): a conta leva o custo dela para a
 * rampa.
 */
/** O custo da caminhada mais pesada da escada: 5,2 km/h com a rampa toda. */
export const rampTopMets = () => mets(WALK_TOP_KMH, HILL_TOP_PERCENT);

export function loadLadder() {
  const rows: { pace: number; grade: number; mets: number }[] = [];
  // Só entra a carga que custa mais que a anterior: assim cada METs tem uma linha só.
  const add = (pace: number, grade: number) => {
    const cost = mets(pace, grade);
    if (cost > (rows[rows.length - 1]?.mets ?? 0)) rows.push({ pace, grade, mets: cost });
  };
  for (let pace = 3; pace < WALK_TOP_KMH; pace += 0.5) add(pace, 0);
  for (let grade = 0; grade <= HILL_TOP_PERCENT; grade += 0.5) add(WALK_TOP_KMH, grade);
  for (let pace = RUN_FROM_KMH; pace <= MAX_SPEED_KMH; pace += 0.5) add(pace, 1);
  return rows;
}
