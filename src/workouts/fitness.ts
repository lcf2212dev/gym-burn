// A condição aeróbica da pessoa, de 0 a 100, estimada pelo app em cada treino.
//
// A medida é o VO₂máx (ml/kg/min), que nenhum treino submáximo mede: o app o
// estima levando a relação entre carga e frequência cardíaca do treino até a
// FC máxima em uso. A nota é a posição desse VO₂máx entre pessoas do mesmo sexo
// e da mesma faixa etária (50 = a mediana delas). É uma estimativa: serve para
// acompanhar a tendência, não para comparar com um teste de laboratório.

import { SHORT_BLOCK_SECONDS } from './adaptive';
import {
  insufficient,
  netWatts,
  RUN_FROM_KMH,
  WATTS_PER_VO2,
  type Profile,
  type Sex,
  type Workout,
} from './model';
import { heartProfile, restWatts } from './physiology';
import { historyItem } from './prompts';

/**
 * Abaixo desta fração da reserva de FC (do repouso à máxima) a conta não vale:
 * a divisão por um número pequeno multiplica qualquer erro de leitura. A 30% da
 * reserva, 5 bpm a mais ou a menos já mudam o resultado em 13%.
 */
const MIN_RESERVE_SHARE = 0.3;
/**
 * Abaixo desta fração da reserva a estimativa é só aproximada: em esforço leve
 * a FC ainda responde a mais coisas que a carga (calor, café, ansiedade), e a
 * relação entre as duas só fica reta dali para cima. Na prática, a recuperação
 * ativa (50 a 60% da FC máxima) fica aproximada, e a base aeróbica em diante,
 * firme.
 */
const FIRM_RESERVE_SHARE = 0.5;
/** A equação de corrida do ACSM vale de 8 km/h em diante; no trote lento ela é só aproximada. */
const RUN_FIRM_FROM_KMH = 8;
/** Um VO₂máx estimado fora disto é erro de leitura, não condição física. */
const VO2MAX_RANGE = [8, 90] as const;
/** Quantos treinos firmes entram no número em destaque. */
const CURRENT_SESSIONS = 3;

/**
 * VO₂máx pela reserva de FC: a fração da reserva de frequência cardíaca usada
 * numa carga estável é a fração da reserva de consumo de oxigênio usada nela.
 * Com o gasto em W/kg (`load`, o da carga acima do repouso, de `netWatts`, e
 * `resting`, o de repouso da pessoa, de `restWatts`):
 *
 *   gasto máximo = repouso + carga × (FC máx − FC rep) ÷ (FC carga − FC rep)
 *
 * e o VO₂máx é esse gasto em oxigênio, a 5 kcal por litro. O repouso é o da
 * pessoa, e não os 3,5 ml/kg/min de livro: numa pessoa pesada ele é bem menor,
 * e a conta de livro punha o VO₂máx dela uns 7% acima.
 *
 * `null` quando a carga não tirou a FC do repouso o bastante para a conta, ou
 * quando o resultado não é de gente.
 */
export function estimateVo2max(load: number, resting: number, bpm: number, rest: number, max: number) {
  if (!(max > rest) || !(load > 0) || !(resting > 0)) return null;
  const share = Math.min(1, (bpm - rest) / (max - rest));
  if (!(share >= MIN_RESERVE_SHARE)) return null;
  const vo2max = (resting + load / share) / WATTS_PER_VO2;
  return vo2max >= VO2MAX_RANGE[0] && vo2max <= VO2MAX_RANGE[1] ? vo2max : null;
}

const PERCENTILES = [10, 20, 30, 40, 50, 60, 70, 80, 90] as const;
type Row = readonly [fromAge: number, ...vo2max: number[]];
/**
 * VO₂máx (ml/kg/min) nos percentis de `PERCENTILES`, por sexo e década de
 * idade, medido em teste cardiopulmonar em esteira: registro FRIEND, na
 * atualização de 2022 (Kaminsky e colaboradores, Mayo Clinic Proceedings
 * 97(2):285–293, Tabela 3, doi 10.1016/j.mayocp.2021.08.020), com 16 mil
 * testes de 34 laboratórios. A tabela de 2015, do mesmo registro, tinha metade
 * dos testes e põe os homens de 1,5 a 3,8 ml/kg/min acima: os autores atribuem
 * a diferença à amostra de 2022, mais representativa. As duas não se misturam.
 *
 * É uma população americana sem doença cardiovascular conhecida, e os valores
 * dela foram medidos por análise de gases num teste máximo; o do app é
 * estimado. A comparação é uma aproximação.
 */
const REFERENCE: Record<Sex, readonly Row[]> = {
  M: [
    [20, 28.6, 35.2, 40.0, 43.6, 46.5, 49.0, 51.9, 54.5, 58.6],
    [30, 24.9, 29.8, 33.5, 37.0, 39.7, 43.4, 46.4, 50.0, 55.5],
    [40, 22.1, 26.7, 29.7, 32.4, 35.3, 37.9, 40.9, 45.2, 50.8],
    [50, 18.6, 22.2, 24.5, 26.9, 29.2, 31.8, 34.3, 38.3, 43.4],
    [60, 15.8, 18.5, 20.7, 22.8, 24.6, 26.5, 28.7, 32.0, 37.1],
    [70, 13.6, 15.9, 17.3, 19.1, 20.6, 22.2, 23.8, 25.9, 29.4],
    [80, 12.9, 14.8, 16.1, 16.6, 17.6, 18.4, 20.0, 21.4, 22.8],
  ],
  F: [
    [20, 22.5, 27.2, 30.8, 34.0, 36.6, 39.0, 41.8, 44.8, 49.0],
    [30, 18.6, 21.9, 24.2, 26.4, 28.3, 31.0, 33.6, 37.0, 42.1],
    [40, 17.2, 19.7, 21.8, 23.9, 25.7, 27.7, 30.0, 33.0, 37.8],
    [50, 16.5, 18.5, 20.1, 21.5, 22.9, 24.6, 26.3, 28.4, 32.4],
    [60, 13.4, 15.4, 17.0, 18.3, 19.6, 20.9, 22.4, 24.3, 27.3],
    [70, 12.3, 14.0, 15.2, 16.2, 17.2, 18.3, 19.6, 20.8, 22.8],
    [80, 11.4, 12.6, 13.7, 14.7, 15.4, 16.0, 17.3, 18.4, 20.8],
  ],
};

/** A linha da tabela para a idade: abaixo dos 20 vale a primeira década, acima dos 89, a última. */
function referenceRow(age: number, sex: Sex) {
  const rows = REFERENCE[sex];
  return [...rows].reverse().find(([from]) => age >= from) ?? rows[0];
}

/**
 * A nota de 0 a 100: o percentil do VO₂máx entre pessoas do mesmo sexo e da
 * mesma década de idade, em linha reta entre os percentis da tabela. Abaixo do
 * percentil 10 e acima do 90 a reta do trecho da ponta continua, e a nota fica
 * entre 1 e 99: a tabela não diz nada sobre o primeiro nem sobre o último da fila.
 */
export function fitnessScore(vo2max: number, age: number, sex: Sex) {
  const [, ...values] = referenceRow(age, sex);
  const last = values.length - 1;
  // O trecho em que o valor cai; abaixo do primeiro percentil e acima do último, o trecho da ponta.
  const found = values.findIndex((v) => vo2max <= v);
  const upper = Math.min(last, Math.max(1, found === -1 ? last : found));
  const [x0, x1] = [values[upper - 1], values[upper]];
  const [p0, p1] = [PERCENTILES[upper - 1], PERCENTILES[upper]];
  const score = p0 + ((vo2max - x0) / (x1 - x0)) * (p1 - p0);
  return Math.max(1, Math.min(99, Math.round(score)));
}

/** Com quem a nota compara, como "homens de 40 a 49 anos". `null` sem o sexo no perfil. */
export function referenceLabel(profile: Profile) {
  if (!profile.sex) return null;
  const rows = REFERENCE[profile.sex];
  const [from] = referenceRow(profile.age, profile.sex);
  const who = profile.sex === 'M' ? 'homens' : 'mulheres';
  return from === rows[rows.length - 1][0]
    ? `${who} de ${from} anos ou mais`
    : `${who} de ${from} a ${from + 9} anos`;
}

/** A estimativa de um treino. */
export type FitnessPoint = {
  /** O id do treino. */
  id: string;
  /** Quando o treino começou. */
  at: number;
  /** VO₂máx estimado, em ml/kg/min, com uma casa. */
  vo2max: number;
  /** A nota de 0 a 100 desse `vo2max`, como ele aparece na tela; `null` sem o sexo no perfil. */
  score: number | null;
  /**
   * A carga ou a FC do treino não sustentam a conta (veja `approximate`): o
   * ponto aparece vazado no gráfico e não entra no número em destaque.
   */
  approximate: boolean;
};

export type Fitness = {
  /**
   * Um ponto por treino com estimativa, do mais antigo ao mais novo. Não têm
   * ponto os treinos curtos demais ou sem leitura de BPM, e os feitos numa
   * carga cujo custo o app não sabe medir.
   */
  points: FitnessPoint[];
  /**
   * O número em destaque: a mediana dos últimos treinos firmes (até 3), porque
   * um treino sozinho oscila com calor, sono e café. Sem nenhum firme, a dos
   * aproximados, com `approximate`. `at` é o treino mais novo que entrou na
   * conta: o número pode ser de semanas atrás. `null` sem ponto nenhum.
   */
  current: {
    vo2max: number;
    score: number | null;
    sessions: number;
    at: number;
    approximate: boolean;
  } | null;
  /** Com quem a nota compara; `null` sem o sexo no perfil. */
  reference: string | null;
  /** O que falta para haver estimativa quando não há ponto: a FC de repouso ainda não foi medida. */
  missingRest: boolean;
};

const round1 = (n: number) => Math.round(n * 10) / 10;

function middle(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

/**
 * O que faz da estimativa de um treino só uma aproximação:
 * - a carga não foi medida num trecho estável (treino livre, ou sessão sem
 *   patamar de referência nem fim de blocos), ou foi um trote lento, em que a
 *   equação de corrida ainda não vale;
 * - tiros: em blocos de até 5 minutos a FC ainda sobe até o fim e fica abaixo
 *   da que a carga daria, o que infla a estimativa;
 * - a FC veio do sensor de mão, que lê em pegadas curtas;
 * - o esforço foi leve demais para a relação entre carga e FC ser reta;
 * - a FC passou da máxima em uso: a máxima está subestimada, e a conta, presa
 *   nela, devolve só um piso.
 * O erro desses treinos vai para os dois lados, e por isso eles aparecem, só
 * que vazados. Os de `historyItem(...).approximate` nem aparecem (veja `fitness`).
 */
function approximate(w: Workout, item: ReturnType<typeof historyItem>, share: number) {
  const { work } = item;
  const stable = 'reference' in work || 'blockEnds' in work;
  const shots = (w.plan?.stages ?? []).some((s) => !s.measure && s.seconds <= SHORT_BLOCK_SECONDS);
  const slowRun = work.kmh !== null && work.kmh >= RUN_FROM_KMH && work.kmh < RUN_FIRM_FROM_KMH;
  const strap = (w.totals.strapCount ?? 0) * 2 > w.totals.bpmCount;
  return !w.plan || !stable || shots || slowRun || !strap || share < FIRM_RESERVE_SHARE || share > 1;
}

/**
 * A condição aeróbica ao longo dos treinos. `history` é o histórico de uma
 * mesma origem, do mais novo ao mais antigo, como o de `heartProfile`.
 *
 * Todos os pontos usam a FC de repouso e a máxima em uso hoje, e o perfil de
 * hoje (idade e sexo na nota; peso e altura também, no gasto de repouso): uma
 * correção da FC máxima muda a série inteira de uma vez, em vez de aparecer
 * como um salto de condição no dia em que foi feita.
 */
export function fitness(profile: Profile, history: Workout[]): Fitness {
  const hr = heartProfile(profile, history);
  const reference = referenceLabel(profile);
  if (hr.rest === null) return { points: [], current: null, reference, missingRest: true };
  const rest = hr.rest;
  const resting = restWatts(profile);
  const points = history
    .filter((w) => !insufficient(w))
    .flatMap((w): FitnessPoint[] => {
      const item = historyItem(w, w.started);
      // Sem dados por etapa, ou numa velocidade em que o custo não mede o
      // esforço (entre a caminhada e a corrida, ou correndo com alvo de
      // caminhada), a carga sai subestimada, e o VO₂máx com ela, sempre para
      // baixo: no gráfico, esses treinos desenhariam uma melhora que não houve
      // quando a pessoa voltasse à escada de cargas. Ficam de fora.
      if (item.approximate) return [];
      const { kmh, inclinePercent, bpmEnd } = item.work;
      if (kmh === null || bpmEnd === null) return [];
      // Corre quem está a 6 km/h ou mais: a corrida com alvo de caminhada já
      // ficou de fora acima.
      const estimate = estimateVo2max(netWatts(kmh, inclinePercent ?? 0), resting, bpmEnd, rest, hr.max);
      if (estimate === null) return [];
      // A nota sai do valor arredondado, o que a tela mostra: com o valor cru,
      // o mesmo "20,0" dava nota 5 no destaque e 6 no ponto.
      const vo2max = round1(estimate);
      return [
        {
          id: w.id,
          at: w.started,
          vo2max,
          score: profile.sex ? fitnessScore(vo2max, profile.age, profile.sex) : null,
          approximate: approximate(w, item, (bpmEnd - rest) / (hr.max - rest)),
        },
      ];
    })
    .sort((a, b) => a.at - b.at);
  const firm = points.filter((p) => !p.approximate);
  const basis = (firm.length ? firm : points).slice(-CURRENT_SESSIONS);
  const typical = basis.length ? round1(middle(basis.map((p) => p.vo2max))) : null;
  return {
    points,
    current:
      typical === null
        ? null
        : {
            vo2max: typical,
            score: profile.sex ? fitnessScore(typical, profile.age, profile.sex) : null,
            sessions: basis.length,
            at: basis[basis.length - 1].at,
            approximate: !firm.length,
          },
    reference,
    missingRest: false,
  };
}
