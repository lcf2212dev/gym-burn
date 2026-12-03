// Os treinos de blocos: a carga do próximo bloco, decidida na recuperação, e a
// duração da recuperação, guiada pelo coração. Código puro, sem Expo: a sessão
// de treino chama e grava o resultado no plano.
//
// Num tiro a carga não sobe no meio, e a FC ainda sobe quando ele acaba: o que
// cada tiro ensina (terminou acima do teto, ou bem abaixo) só serve para o
// tiro seguinte. A decisão é tomada aos 15 s da recuperação, com o BPM do fim
// do bloco já fechado e antes de a pessoa voltar ao esforço.

import type { TreadmillSample } from '@/treadmill/types';
import {
  correctedStage,
  EASY_FLOOR_KMH,
  MAX_RAISE_METS,
  raiseMargin,
  RELIEF_SETTLE_SECONDS,
  SETTLED_SECONDS,
  SHORT_BLOCK_SECONDS,
  type Correction,
} from './adaptive';
import {
  median,
  metabolicCost,
  RUN_FROM_KMH,
  validBpm,
  validLoad,
  type Change,
  type Plan,
  type Stage,
  type StageLog,
  type Zone,
} from './model';
import { AIM_SPAN_BPM, bpmPerMet } from './physiology';

/** Quantos segundos de recuperação esperar antes de decidir a carga do próximo bloco. */
export const NEXT_BLOCK_AT_SECONDS = 15;
/** O fim do bloco: os últimos 20 s dele. */
const END_WINDOW_MS = 20_000;
/** Só com a cinta: pelo menos tantas leituras dela nos últimos 20 s do bloco. */
export const END_STRAP_READINGS = 10;
/** Um bloco mais curto que isto não decide o seguinte: o fim dele ainda é a lona acelerando. */
const END_MIN_BLOCK_SECONDS = 60;
/** O acúmulo de um bloco para o outro quando ainda não há dois blocos para medir. */
export const DEFAULT_CARRY_BPM = 2;
/**
 * O mesmo, quando a recuperação planejada é curta (menos de 2 min): a pausa não
 * deixa o coração baixar, e cada tiro termina bem acima do anterior. É assim
 * que a série de tiros de 2 min com 1 min leve chega à faixa.
 */
export const SHORT_RECOVERY_CARRY_BPM = 5;
/**
 * Com a pausa planejada curta, quanto do acúmulo de um tiro para o seguinte se
 * repete no tiro depois dele. A série se aproxima de um patamar: no VO₂máx de
 * 01/12 (8 × 2 min com 1 min leve) os tiros na mesma carga terminaram em 143,
 * 148 e 148 BPM, e depois em 164, 164, 168 e 168. Pela reta (o acúmulo vezes
 * os tiros que faltam), o 1º tiro, 32 bpm abaixo do teto, previa o último no
 * teto, e a carga só subiu no 4º. Descontada a carga, o acúmulo do 1º ao 8º
 * tiro foi de uns 12 a 17 bpm, cerca de 3 vezes o do 1º para o 2º.
 */
export const SHORT_RECOVERY_CARRY_DECAY = 0.7;
/** O maior corte da decisão, em METs: a carga do próximo bloco não muda mais que isto de uma vez. */
const NEXT_BLOCK_MAX_METS = 1;
/**
 * Depois de um alívio a menos de 3 min do fim do bloco, o BPM do fim ainda
 * responde ao corte: a decisão tira só o excesso, até meio MET.
 */
const SETTLING_MAX_METS = 0.5;
/** A previsão acima de teto − 1 pede corte; o corte mira teto − 3, o começo do alvo. */
const CUT_ABOVE_BPM = 1;
const EPSILON = 1e-9;
/** A mesma tolerância com que o guia dá um alvo por atingido. */
const SPEED_TOLERANCE_KMH = 0.051;
const INCLINE_TOLERANCE_PERCENT = 0.251;

const effortIndexes = (plan: Plan) => plan.stages.flatMap((s, i) => (s.measure ? [] : [i]));
const cost = (s: { speed: number; incline: number }) => metabolicCost(s.speed, s.incline);

/** Uma recuperação entre dois blocos de esforço: a etapa leve logo depois de um, com outro mais adiante. */
export function betweenBlocks(plan: Plan, index: number) {
  const stages = plan.stages;
  return (
    !!stages[index]?.measure &&
    index > 0 &&
    !stages[index - 1].measure &&
    stages.slice(index + 1).some((s) => !s.measure)
  );
}

/** Em que segundo de treino (lona andando) a etapa começa. */
const startOf = (plan: Plan, index: number) => plan.stages.slice(0, index).reduce((n, s) => n + s.seconds, 0);

/** O fim de um bloco de esforço: a carga medida nos últimos 20 s dele e o BPM do fim. */
export type BlockEnd = { index: number; speed: number; incline: number; bpm: number };

/**
 * A carga em que o bloco terminou: a mediana da velocidade e da inclinação
 * medidas nos últimos 20 s dele (até `until`, o começo da recuperação), nos
 * degraus do guia; dentro da tolerância de atingido, vale o alvo. É a carga
 * que deu o BPM do fim, mesmo quando a pessoa não seguiu um corte. Junto, as
 * leituras da cinta nesse trecho. `null` sem amostra com a lona andando.
 */
export function blockEnd(samples: TreadmillSample[], until: number, stage: Stage) {
  const window = samples.filter((s) => s.at >= until - END_WINDOW_MS && s.at < until);
  const moving = window.filter((s) => (s.speedKmh ?? 0) > 0);
  if (!moving.length) return null;
  // Em décimos de km/h e meios pontos: a mediana do modelo arredonda para inteiro.
  const kmh = median(moving.map((s) => Math.round((s.speedKmh ?? 0) * 10))) / 10;
  const grade = median(moving.map((s) => Math.round((s.inclinationPercent ?? 0) * 2))) / 2;
  return {
    speed: Math.abs(kmh - stage.speed) < SPEED_TOLERANCE_KMH ? stage.speed : kmh,
    incline: Math.abs(grade - stage.incline) < INCLINE_TOLERANCE_PERCENT ? stage.incline : grade,
    strapReadings: window.filter((s) => s.heartRateSource === 'strap' && validBpm(s.heartRateBpm)).length,
  };
}

/**
 * O acúmulo de um bloco para o outro, em bpm: a média das diferenças de BPM do
 * fim entre blocos de esforço seguidos (os dois pares mais recentes), descontado o que a mudança de carga
 * entre eles explica pela reta de bpm por MET. Sem nenhum par, 2 bpm (5 quando a
 * recuperação planejada é curta). Nunca
 * negativo: na mesma carga a FC não cai de um tiro para o outro, e um acúmulo
 * negativo (ruído da correção) só serviria para subir a carga. Um par em que
 * um bloco terminou andando e o outro correndo (pela velocidade medida no fim
 * dele: quem não seguiu um corte e continuou correndo conta como correndo) não
 * entra: a diferença de METs entre as duas equações não diz o esforço real
 * (para quem corre devagar a corrida custa menos do que a equação diz), e
 * viraria um acúmulo falso de até 15 bpm.
 */
export function carryBpm(plan: Plan, ends: BlockEnd[], rest: number | null, fallback = DEFAULT_CARRY_BPM) {
  const efforts = effortIndexes(plan);
  const running = (e: BlockEnd) => e.speed >= RUN_FROM_KMH;
  const diffs: number[] = [];
  for (let k = 1; k < ends.length; k++) {
    const [a, b] = [ends[k - 1], ends[k]];
    if (efforts.indexOf(b.index) - efforts.indexOf(a.index) !== 1 || running(a) !== running(b)) continue;
    const slope = bpmPerMet(b.bpm, cost(b), rest);
    diffs.push(b.bpm - a.bpm - slope * (cost(b) - cost(a)));
  }
  if (!diffs.length) return fallback;
  // Os dois pares mais recentes: o acúmulo perde força ao longo da série (o
  // coração se aproxima do patamar), e a média de todos os pares carregaria os
  // saltos grandes do começo para os últimos tiros.
  const recent = diffs.slice(-2);
  return Math.max(0, recent.reduce((n, d) => n + d, 0) / recent.length);
}

/**
 * Quanto o BPM do fim ainda sobe até o último dos `blocks` blocos que faltam,
 * na mesma carga, a partir do acúmulo de um bloco para o seguinte (`carry`).
 * Com a pausa longa é a reta, o acúmulo vezes os blocos: superestima, o que só
 * deixa o aumento mais raro. Com a pausa curta (`fading`) cada acúmulo é
 * `SHORT_RECOVERY_CARRY_DECAY` do anterior, e a soma nunca passa de 3,3 vezes
 * o primeiro; para um bloco só, as duas contas dão o próprio acúmulo.
 */
export function carryAhead(carry: number, blocks: number, fading: boolean) {
  if (!fading) return carry * blocks;
  return (carry * (1 - SHORT_RECOVERY_CARRY_DECAY ** blocks)) / (1 - SHORT_RECOVERY_CARRY_DECAY);
}

/** O alívio baixou a carga (o nome não basta: o aumento de uma corrida com rampa antiga baixa a rampa). */
function eased(c: Change) {
  if (c.from && c.to) return metabolicCost(...c.to) < metabolicCost(...c.from);
  return c.decision.startsWith('reduzir');
}

export type NextBlockInput = {
  plan: Plan;
  /** A recuperação em curso. */
  index: number;
  log: (StageLog | undefined)[];
  changes: Change[];
  zone: Zone;
  rest: number | null;
  /** Os fins dos blocos de esforço desta sessão, em ordem; o último é o do bloco que acabou. */
  ends: BlockEnd[];
  /** Leituras da cinta nos últimos 20 s do bloco que acabou. */
  strapReadings: number;
  /** A pessoa está fora da lona, ou voltou há pouco: a carga não sobe. */
  offBelt: boolean;
};

/** A decisão para o próximo bloco. */
export type NextBlock = {
  /** O bloco de esforço que vem. */
  index: number;
  /** O BPM previsto para o fim dele, na carga em que o anterior terminou. */
  predictedBpm: number;
  /** O acúmulo usado na previsão, em bpm. */
  carryBpm: number;
  /** O que a previsão pede: cortar, manter a carga do fim do anterior ou subir. */
  verdict: 'reduzir' | 'manter' | 'aumentar';
  /** A carga do próximo bloco antes e depois da decisão (iguais quando nada muda). */
  from: Stage;
  to: Stage;
  /**
   * A carga do fim do bloco anterior passou ao próximo, mais pesada que a que
   * ele tinha no plano, sem a previsão pedir aumento: como estava (`manter`) ou
   * já com o corte que a previsão pediu (`reduzir`).
   */
  carried: boolean;
  /** As etapas cuja carga muda: o próximo bloco e, num corte, os seguintes que custam mais. */
  stages: number[];
};

/**
 * A carga do próximo bloco, decidida na recuperação (`index`) entre dois
 * blocos de esforço. Só com a cinta: pelo menos 10 leituras dela nos últimos
 * 20 s do bloco que acabou; `null` sem isso, sem o fim medido do bloco ou com
 * ele numa carga que o guia não pede.
 *
 * A referência é a carga em que o bloco terminou e o BPM do fim (a mediana do
 * `tail`). A previsão para o fim do próximo bloco na mesma carga é esse BPM
 * mais o acúmulo (`carryBpm`). Acima de teto − 1, a carga desce o bastante
 * para a previsão voltar a teto − 3, até 1 MET. Para subir, a previsão é a do
 * fim do último bloco (o BPM do fim mais o acúmulo dos blocos que faltam, veja
 * `carryAhead`): mais de 3 bpm abaixo do teto,
 * ela sobe o que couber com a margem de `raiseMargin`, até 1 MET, se o bloco
 * (e o começo da recuperação) não teve leitura acima do teto, nenhum bloco da
 * sessão teve corte da trava e a pessoa não saiu da lona; é o único caminho de
 * aumento num tiro. Depois de
 * um alívio a menos de 3 min do fim do bloco, o BPM do fim ainda responde ao
 * corte: a decisão tira só o excesso observado sobre o teto, até meio MET, e a
 * carga não sobe. Como a conta parte da carga do fim do bloco, a redução já
 * herdada pelo próximo bloco não é somada de novo.
 *
 * A carga decidida vale para o próximo bloco quando custa menos que a dele (e
 * para os seguintes que custam mais, como toda redução), mas um próximo bloco
 * de corrida não desce abaixo do piso da corrida (6 km/h plano): a troca para
 * a caminhada só vale dentro do bloco em que é feita. Depois de um bloco que
 * terminou andando por causa dessa troca, a decisão não reduz de novo: o
 * próximo já começa no piso da corrida. Um bloco que terminou abaixo de 3
 * km/h, o piso de todo alvo, também não decide a carga do próximo: ele fica no
 * alvo planejado, e o veredito e a previsão só vão ao painel. Acima da carga dele, ela vale só para
 * o próximo, como todo aumento, até 1 MET acima da carga planejada dele, e só
 * quando a previsão pediu aumento ou, num "manter", com as mesmas condições do
 * aumento (nada acima do teto no bloco nem no começo da recuperação, pela
 * cinta ou pelo BPM do momento; nenhum corte da trava na sessão; ninguém fora
 * da lona): a carga em que ele terminou no alvo passa ao seguinte. Um corte
 * nunca sobe o próximo bloco, mesmo partindo de uma carga de fim acima do
 * plano. Um bloco de menos de 1 min não decide
 * nada: nos últimos 20 s dele a lona ainda pode estar acelerando, e a
 * referência ficaria abaixo do que a pessoa fez.
 *
 * Num bloco longo (mais de 5 min, que não é um tiro) a carga é acertada dentro
 * dele: as revisões sobem, a trava corta, e a carga que a pessoa mantém vira o
 * alvo. Se ele termina, com a pessoa na lona, numa carga que não passa do
 * alvo dele, essa carga é a que o app pediu e mediu, e o próximo bloco parte
 * dela, já com o corte que a previsão pedir, mesmo com leitura acima do teto
 * no bloco, com corte da trava na sessão e sem o limite de 1 MET acima do
 * plano. Em 27/11, num limiar planejado a 4% de rampa, o 1º bloco foi levado a
 * 7% e terminou no teto; como a trava tinha agido, o 2º e o 3º voltaram aos 4%
 * do plano, e a pessoa passou metade de cada um abaixo da faixa (ou subiu a
 * rampa por conta própria). Nesse caminho, com leitura acima do teto no bloco
 * ou no começo da recuperação, a previsão usa pelo menos o acúmulo padrão: o
 * acúmulo medido sai de fins de bloco em cargas diferentes, e um bloco que
 * encostou no teto não deixa folga para o erro dele. E a decisão não sobe a
 * carga pelo fim de um bloco em que o app ou a IA a subiram a menos de 4 min
 * do fim: o BPM ainda subia para o patamar dela, e a carga do fim passa como
 * está.
 */
export function nextBlockLoad(input: NextBlockInput): NextBlock | null {
  const { plan, index, zone, rest, ends } = input;
  if (!betweenBlocks(plan, index) || input.strapReadings < END_STRAP_READINGS) return null;
  if (plan.stages[index - 1].seconds < END_MIN_BLOCK_SECONDS) return null;
  const end = ends[ends.length - 1];
  if (!end || end.index !== index - 1 || !validLoad(end.speed, end.incline)) return null;
  const next = effortIndexes(plan).find((i) => i > index)!;
  const current = plan.stages[next];
  const reference: Stage = { ...current, speed: end.speed, incline: end.incline };
  const slope = bpmPerMet(end.bpm, cost(reference), rest);
  // Com a pausa planejada curta, o acúmulo esperado sem medida ainda é maior.
  const shortRest = plan.stages[index].seconds < RECOVERY_MIN_SECONDS;
  const fallback = shortRest ? SHORT_RECOVERY_CARRY_BPM : DEFAULT_CARRY_BPM;
  const block = input.log[index - 1];
  // Acima do teto: uma leitura da cinta ou o BPM do momento, o que a trava usa
  // (com os RR ele pode passar do teto sem nenhuma leitura da cinta passar).
  const above = (l: StageLog | undefined) => !!l && (l.zone[2] > 0 || (l.liveTop ?? 0) > zone.high);
  // Num tiro a FC ainda sobe depois do fim: acima do teto nos primeiros
  // segundos da recuperação também diz que a carga não pode subir.
  const recovery = input.log[index];
  const onBelt = !block?.offBeltMs && !input.offBelt;
  // Num bloco longo a carga é acertada dentro dele (revisões, trava, carga
  // adotada): se ele termina numa carga que não passa do alvo dele, com a
  // pessoa na lona, é a carga que o app pediu e mediu, e o próximo parte dela.
  const finished = plan.stages[index - 1];
  const proven = finished.seconds > SHORT_BLOCK_SECONDS && onBelt && cost(reference) <= cost(finished) + EPSILON;
  const measured = carryBpm(plan, ends, rest, fallback);
  // O bloco encostou no teto: a previsão não conta com um acúmulo menor que o padrão.
  const carry = proven && (above(block) || above(recovery)) ? Math.max(measured, fallback) : measured;
  const predicted = Math.round(end.bpm + carry);
  // Para subir a carga vale o fim do ÚLTIMO bloco, e não só o do próximo: o
  // acúmulo se repete a cada bloco que falta, e uma carga que cabe no próximo
  // pode passar do teto três tiros depois. Com a pausa longa vale a reta, que
  // superestima (o acúmulo perde força perto do teto) e só deixa o aumento
  // mais raro; com a pausa curta, o acúmulo que perde força (`carryAhead`).
  const blocksLeft = effortIndexes(plan).filter((i) => i > index).length;
  const predictedLast = Math.round(end.bpm + carryAhead(carry, blocksLeft, shortRest));
  const since = startOf(plan, index) - RELIEF_SETTLE_SECONDS;
  const settling = input.changes.some(
    (c) => c.stage === index - 1 && c.by !== 'bloco' && eased(c) && c.second >= since,
  );
  const trava = input.changes.some((c) => c.by === 'trava');
  // Um aumento do app ou da IA a menos de 4 min do fim do bloco: o BPM do fim
  // ainda subia para o patamar dessa carga, e não serve para subir mais. A
  // carga adotada não conta: a pessoa já estava nela 2 min antes.
  const climbing = input.changes.some(
    (c) =>
      c.stage === index - 1 &&
      c.by !== 'bloco' &&
      c.by !== 'pessoa' &&
      !eased(c) &&
      c.second >= startOf(plan, index) - SETTLED_SECONDS,
  );
  // As condições do aumento e, num tiro, do "manter" que passa a carga do fim
  // adiante.
  const raisable = !above(block) && !above(recovery) && onBelt && !settling && !trava;
  // O tiro terminou andando porque um alívio nele tirou a pessoa da corrida: o
  // próximo já começa no piso da corrida (a troca vale só para a etapa em que
  // foi feita), e a decisão não reduz de novo a partir da caminhada.
  const walkedOff =
    end.speed < RUN_FROM_KMH &&
    input.changes.some(
      (c) => c.stage === index - 1 && c.by !== 'bloco' && !!c.from && !!c.to && c.from[0] >= RUN_FROM_KMH && c.to[0] < RUN_FROM_KMH,
    );
  let kind: Correction | null = null;
  let mets = 0;
  if (settling) {
    const excess = end.bpm - zone.high;
    if (excess > 0) [kind, mets] = ['aliviar', Math.min(SETTLING_MAX_METS, excess / slope)];
  } else if (predicted > zone.high - CUT_ABOVE_BPM) {
    kind = 'aliviar';
    mets = Math.min(NEXT_BLOCK_MAX_METS, (predicted - (zone.high - AIM_SPAN_BPM)) / slope);
  } else if (predictedLast < zone.high - AIM_SPAN_BPM && raisable && !climbing) {
    const room = raiseMargin(zone.high - predictedLast);
    if (room > 0) [kind, mets] = ['subir', Math.min(MAX_RAISE_METS, room / slope)];
  }
  // A conta de `correctedStage` parte da carga medida quando ela está abaixo
  // do alvo: com a amostra nos próprios alvos, parte da referência.
  const at: TreadmillSample = {
    at: 0,
    speedKmh: reference.speed,
    inclinationPercent: reference.incline,
    heartRateBpm: null,
    energyKcal: null,
    distanceM: null,
  };
  let decided = kind ? correctedStage(reference, kind, mets, at, kind === 'subir') : reference;
  // Um próximo bloco de corrida não herda caminhada: o corte mais fundo que ele
  // recebe é o piso da corrida, 6 km/h plano. O que faltar fica para a trava,
  // dentro dele.
  if (current.speed >= RUN_FROM_KMH && decided.speed < RUN_FROM_KMH)
    decided = { ...decided, speed: RUN_FROM_KMH, incline: 0 };
  // Para cima, no máximo 1 MET acima da carga planejada do próximo bloco: quem
  // terminou a 7,6 km/h num alvo de 6,0 não leva o próximo tiro a 7,6. A carga
  // de um bloco longo que o app pediu e mediu (`proven`) passa inteira: cada
  // aumento dentro dele já teve esse limite, e o fim dele foi medido nela.
  if (!proven && cost(decided) > cost(current) + NEXT_BLOCK_MAX_METS) {
    const from = { ...at, speedKmh: current.speed, inclinationPercent: current.incline };
    decided = correctedStage(current, 'subir', NEXT_BLOCK_MAX_METS, from, true);
  }
  const verdict = kind === 'aliviar' ? 'reduzir' : kind === 'subir' ? 'aumentar' : 'manter';
  // Quem baixou a esteira abaixo de 3 km/h no fim do bloco não diz qual carga
  // o próximo aguenta, e nenhum alvo fica abaixo do piso: sem isso o corte, e
  // até o "manter", levavam essa carga aos blocos seguintes.
  const belowFloor = end.speed < EASY_FLOOR_KMH;
  let stages: number[] = [];
  if (!belowFloor && cost(decided) < cost(current) - EPSILON) {
    if (!walkedOff)
      stages = effortIndexes(plan).filter((i) => i >= next && cost(plan.stages[i]) > cost(decided) + EPSILON);
  }
  // Acima da carga do próximo bloco, ela só vai a ele quando a previsão pediu
  // aumento ou, num "manter", com as mesmas condições do aumento: sem isso, um
  // aumento do bloco anterior que deu certo (terminou no alvo) voltaria à carga
  // do plano sem aviso no bloco seguinte. A carga de um bloco longo que o app
  // pediu e mediu vai sempre, já com o corte que a previsão pediu.
  else if (!belowFloor && cost(decided) > cost(current) + EPSILON && (proven || (raisable && kind !== 'aliviar')))
    stages = [next];
  const to = stages.length ? { ...current, speed: decided.speed, incline: decided.incline } : current;
  const carried = stages.length > 0 && kind !== 'subir' && cost(to) > cost(current) + EPSILON;
  return { index: next, predictedBpm: predicted, carryBpm: carry, verdict, from: current, to, carried, stages };
}

/** A recuperação entre blocos termina quando o BPM do momento cai a este tanto da FC máxima em uso. */
export const RECOVERY_END_SHARE = 0.65;
/** Limites da recuperação guiada pelo coração, em segundos. */
export const RECOVERY_MIN_SECONDS = 120;
export const RECOVERY_MAX_SECONDS = 300;
/** A volta à calma, que paga o tempo a mais das recuperações, nunca fica abaixo disto. */
export const COOLDOWN_MIN_SECONDS = 180;
/**
 * O alongamento entra nos últimos segundos da recuperação, e não no último: um
 * pacote da esteira que se perde ali não deixa o bloco seguinte começar antes.
 */
const EXTEND_AHEAD_SECONDS = 5;

export type PaceInput = {
  plan: Plan;
  /** A recuperação em curso e os segundos já feitos nela. */
  index: number;
  into: number;
  /** A duração dela no plano, antes de qualquer mudança. */
  planned: number;
  /** O BPM do momento; `null` sem leitura recente da cinta. */
  bpm: number | null;
  maxBpm: number;
};

/** A recuperação mudou: as etapas novas e o porquê. */
export type Pace = {
  stages: Stage[];
  /** A duração nova da recuperação, em segundos. */
  seconds: number;
  /** `cedo`: o BPM já caiu; `alongada`: ainda não caiu; `plano`: sem leitura, volta ao tempo do plano. */
  reason: 'cedo' | 'alongada' | 'plano';
};

/**
 * A recuperação entre blocos guiada pelo coração. Ela termina quando o BPM do
 * momento cai a 65% da FC máxima em uso, com no mínimo 2 e no máximo 5
 * minutos; sem leitura vale o tempo do plano. A duração do treino não muda: a
 * volta à calma (a última etapa) paga a diferença e nunca fica abaixo de 3
 * min. O tempo que ela pode emprestar (a duração dela menos 3 min) é dividido
 * pelas recuperações que ainda faltam, para a primeira não gastar tudo.
 * Devolve `null` quando nada muda; a soma das etapas continua a mesma.
 *
 * Uma recuperação planejada com menos de 2 minutos fica no tempo do plano: a
 * pausa curta é o formato do treino (tiros de 2 min com 1 min leve), em que o
 * coração não deve chegar a baixar. Esperar os 65% desfaria o efeito.
 */
export function paceRecovery({ plan, index, into, planned, bpm, maxBpm }: PaceInput): Pace | null {
  const stages = plan.stages;
  const cooldown = stages.length - 1;
  const efforts = effortIndexes(plan);
  if (!betweenBlocks(plan, index) || !stages[cooldown].measure || cooldown <= efforts[efforts.length - 1])
    return null;
  if (planned < RECOVERY_MIN_SECONDS) return null;
  const current = stages[index].seconds;
  // A volta à calma como estava no começo desta recuperação, e quanto dela pode ir para cada uma.
  const budget = Math.max(0, stages[cooldown].seconds + (current - planned) - COOLDOWN_MIN_SECONDS);
  const remaining = stages.filter((_, i) => i >= index && betweenBlocks(plan, i)).length;
  const limit = Math.max(planned, Math.min(RECOVERY_MAX_SECONDS, planned + Math.floor(budget / remaining)));
  // Os segundos da recuperação contando este: com eles ela termina agora.
  const done = into + 1;
  let seconds = current;
  let reason: Pace['reason'] = 'plano';
  if (bpm === null) {
    if (current > planned) seconds = Math.max(planned, done);
  } else if (bpm <= Math.round(maxBpm * RECOVERY_END_SHARE)) {
    if (done >= RECOVERY_MIN_SECONDS && done < current) [seconds, reason] = [done, done < planned ? 'cedo' : 'alongada'];
  } else if (current < limit && done >= current - EXTEND_AHEAD_SECONDS) {
    [seconds, reason] = [limit, 'alongada'];
  }
  if (seconds === current) return null;
  const next = stages.map((s, i) =>
    i === index ? { ...s, seconds } : i === cooldown ? { ...s, seconds: s.seconds + current - seconds } : s,
  );
  return { stages: next, seconds, reason };
}
