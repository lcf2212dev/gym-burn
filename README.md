# Gym Burn

Monitor de esteira para Android: um app Expo/React Native que lê em tempo real os dados de uma
Matrix T600X por Bluetooth Low Energy direto, em modo **100% somente leitura** e com interface em
português do Brasil.

O app não liga, não para e não ajusta a lona. Ele encontra a esteira sozinho, conecta por BLE usando
o perfil FTMS (Fitness Machine Service, `0x1826`) e transforma as notificações do equipamento num
painel de treino. Quem controla a esteira continua sendo o painel dela.

A única escrita do app em Bluetooth é na cinta de batimentos XOSS X2 Pro, pelo canal proprietário
dela (passos, gravação do treino na memória da cinta, alerta de FC e perfil; veja
[Cinta XOSS X2 Pro](#cinta-xoss-x2-pro)). A esteira continua 100% só leitura.

## Telas

<p align="center">
  <img src="docs/screenshots/01-conexao.png" width="31%" alt="Tela de conexão: radar procurando esteiras" />
  <img src="docs/screenshots/02-cockpit.png" width="31%" alt="Cockpit: velocidade, inclinação, batimentos e grade de métricas" />
  <img src="docs/screenshots/03-treino-e-console.png" width="31%" alt="Grade de métricas do treino, eventos do console e cartões de detalhe" />
</p>
<p align="center">
  <img src="docs/screenshots/04-equipamento.png" width="31%" alt="Cartão do equipamento expandido: identidade do módulo, faixas e recursos declarados" />
  <img src="docs/screenshots/05-dados-da-esteira.png" width="31%" alt="Lista completa dos campos do Treadmill Data, inclusive os que a esteira não envia" />
</p>

Capturas do modo demonstração (esteira simulada), no Android 15. A identidade do equipamento
mostrada é a da T600X real: o app lê o módulo BLE que ela expõe.

## O que o app faz

- **procura esteiras sozinho** ao abrir a tela de conexão, sem pedir que você pareie pelo sistema;
- **conecta por BLE direto** (GATT) na esteira que você confirmar, com o perfil FTMS;
- **assina a telemetria** de Treadmill Data (`0x2ACD`), Machine Status (`0x2ADA`) e Training Status
  (`0x2AD3`), e lê a identidade e as capacidades do equipamento ao conectar;
- **atualiza o cockpit cerca de uma vez por segundo**, com velocidade, inclinação, batimentos,
  tempo, distância e calorias;
- **guarda as 300 leituras mais recentes** de velocidade, inclinação e frequência cardíaca (de 2 a
  5 minutos), de onde saem o ajuste da carga e o cartão da zona de batimentos;
- **traduz os eventos do console** (início, parada, pausa, mudança de alvo feita no painel, chave de
  segurança) em avisos legíveis;
- **lê os batimentos de uma cinta no peito**, quando há uma pareada, com os intervalos entre
  batimentos (RR), e fica com o sensor de mão da esteira como reserva;
- com a cinta, **mede o repouso e a prontidão do dia** (HRV) com a pessoa parada na esteira, antes
  de ligar a lona;
- na **XOSS X2 Pro**, lê também a cadência, grava o treino guiado na memória da cinta e acerta nela
  o alerta de FC e o perfil;
- **guarda o treino segundo a segundo** (BPM, cadência, velocidade, inclinação e RR), numa tabela à
  parte do registro do treino;
- **mostra com honestidade o que a esteira não manda**, marcando `—` nos campos que o firmware
  declara mas nunca envia;
- tem um **modo demonstração** escondido para experimentar o app sem esteira por perto.

Em resumo: ele informa; ele não comanda.

## O que ele mostra

| Dado | Unidade | Origem |
| --- | --- | --- |
| Velocidade instantânea | km/h | Treadmill Data (0x2ACD) |
| Inclinação | % | Treadmill Data (0x2ACD), corrigida para a escala do firmware |
| Frequência cardíaca | bpm | Treadmill Data (0x2ACD); 0 vira `—` (sem contato) |
| Tempo decorrido | mm:ss / h:mm:ss | Treadmill Data (0x2ACD) |
| Distância total | km | Treadmill Data (0x2ACD), em metros |
| Velocidade média | km/h | Treadmill Data (0x2ACD) — a T600X não envia; aparece `—` |
| Energia total | kcal | Treadmill Data (0x2ACD) |
| Gasto por hora | kcal/h | Treadmill Data (0x2ACD) |
| Gasto por minuto | kcal/min | Treadmill Data (0x2ACD) |
| MET | METs | Treadmill Data (0x2ACD) |
| Eventos do console | — | Fitness Machine Status (0x2ADA) |
| Estado de treino declarado | — | Training Status (0x2AD3), informativo |
| Identidade do equipamento | — | Device Information (0x180A): fabricante, modelo, serial, firmware, software, hardware e System ID |
| O que a esteira declara medir | — | Fitness Machine Feature (0x2ACC) |
| Faixas de velocidade e inclinação | km/h, % | Supported Speed Range (0x2AD4) e Supported Inclination Range (0x2AD5) |

O cockpit mostra a etapa do guia (tempo que falta nela, andamento do treino e a etapa seguinte), o
medidor das zonas de frequência cardíaca, a carga lida da esteira (velocidade e inclinação, com o
alvo da etapa ao lado do rótulo), os batimentos minuto a minuto e os totais de tempo, distância e
calorias. O medidor é um arco com as cinco zonas (Z1 a Z5, de 10 em 10 pontos percentuais a partir
de 50% da FC máxima): a faixa do dia fica acesa, a mira dentro dela aparece num vermelho mais vivo
e uma seta do lado de fora aponta a última leitura, que vai no centro com o que ela diz do alvo. O
gráfico por minuto tem uma coluna por minuto, na cor da zona, preenchida à medida que as leituras
de BPM chegam, com a faixa do dia ao fundo e, no eixo, o que o guia fez com a carga. O painel
ocupa a tela inteira, e só o gráfico por minuto estica para preenchê-la.

Com a cadência da XOSS X2 Pro, o bloco de velocidade ganha um rodapé com a cadência e a passada
(**168 passos/min · 0,94 m**); os dois blocos de carga apertam o respiro de cima e de baixo para a
linha caber sem o painel crescer. No cartão da etapa, a linha de baixo troca o "A seguir" pelo que
importa mais naquele momento, nesta ordem: **Fora da lona · a carga não sobe**, a dica **Cadência
caindo: passos mais curtos e rápidos** (num lugar só dela, que o texto do guia, no eixo do gráfico,
não sobrescreve), numa recuperação entre tiros a carga já decidida para o próximo (**Próximo tiro ·
6,2 km/h e 1% · carga reduzida**, ou **mesma carga**; entre blocos longos, **Próximo bloco · 5,2 km/h
e 7% · carga do anterior mantida**, ou **aliviada**) e, nos primeiros 30 segundos de um tiro, como o
coração encerrou a recuperação antes dele (**Recuperação encerrada mais cedo, aos 2:15**). Numa
recuperação entre tiros, o rótulo de cima diz o estado dela: **guiada pelo coração**, **alongada até
4:10** ou **no tempo do plano**.

Um toque longo no nome da esteira abre o cartão do equipamento e a lista dos campos que o
modelo não envia. A referência completa dos campos e das escalas está em
[docs/dados-da-esteira.md](docs/dados-da-esteira.md).

## Treinos guiados

Na primeira abertura, informe idade, peso e altura em **Meu perfil**. O campo **Sexo** é opcional e serve só para a nota de condição aeróbica (veja [Condição aeróbica e peso](#condição-aeróbica-e-peso)). Para habilitar a IA, salve sua chave pessoal da DeepSeek nesse mesmo local. A chave fica no armazenamento seguro do sistema. O perfil e os registros de treino ficam no banco SQLite do aparelho. O texto de privacidade dessa tela diz o que sai do celular: para a IA, a idade e o resumo dos treinos e, durante o treino guiado, BPM, velocidade, inclinação e cadência recentes; para a cinta, quando ela é uma XOSS X2 Pro, peso, altura, idade e FC máxima. O cartão **Frequência cardíaca** diz se o repouso em uso foi medido parado ou andando.

Toque em **Treino do dia** antes ou depois de conectar a esteira. A tela abre na sessão sugerida para hoje (veja [Sessões e sugestão do dia](#sessões-e-sugestão-do-dia)), diz por que é ela e deixa escolher outra. Logo abaixo do cartão principal fica o cartão **Repouso e prontidão**: o repouso de hoje e como foi medido (o medido parado, se houver; senão, o do 1º minuto andando), o estado da prontidão do dia (veja [Prontidão do dia](#prontidão-do-dia)) e, com a cinta lendo, a esteira conectada e a lona parada, o andamento da medida em curso (**Medindo parado · 34 de 60 s**). Com a bateria da cinta abaixo de 15%, a tela avisa no alto. A IA define a velocidade e a inclinação de partida dos blocos de esforço a partir das sessões válidas recentes (3 minutos ou mais em movimento), e o plano gerado fica salvo no celular para aquele dia. Só uma idade nova no perfil descarta esse plano: registrar o peso ou mudar o sexo não. Revise as etapas e toque em **Iniciar treino guiado**. Os avisos de ajuste e medição abrem na parte inferior da tela e tocam três bipes. A esteira confirma os alvos pela telemetria. Para o sensor, o app aguarda 6 leituras novas de BPM, cerca de 10 segundos. Um toque fora do aviso o recolhe, e **Ver aviso**, no painel, o reabre.

Ajuste a velocidade e a inclinação pelo painel. O tempo do guia acompanha o movimento medido da lona.

O registro livre começa quando a lona anda. A conclusão do guia, uma parada informada pelo console ou a desconexão encerram a sessão. Ao encerrar, o painel mostra as kcal estimadas da sessão (veja abaixo). Em **Evolução**, o seletor do topo (**7 dias**, o padrão, **1 mês**, **2 meses** ou **3 meses**) escolhe o período dos gráficos de **Condição aeróbica** e de **Peso** (veja [Condição aeróbica e peso](#condição-aeróbica-e-peso)). Abaixo deles, consulte as avaliações e as kcal por data, ou tente a avaliação de novo se a internet falhar. Cada treino traz ali também como o repouso foi medido (**repouso 62** parado, **1º minuto 86** andando), a cadência média quando houve (sem os segundos fora da lona), se a trilha foi completada pelo FIT da cinta, quantos segundos vieram dele (**340 s recuperados da cinta**) e, quando o treino deu estimativa, a condição dele (**condição 20 (VO₂máx 29,9)**, com **≈** antes do número quando é aproximada). Cada registro pode ser apagado ali, em **Apagar registro**. As sessões da esteira simulada não ficam guardadas: o app as descarta quando é aberto de novo.

Para começar do zero, **Meu perfil → Apagar perfil e treinos** remove perfil, registro de peso, histórico, medidas de prontidão, plano do dia e diário da IA. A chave da DeepSeek e a cinta pareada continuam salvas.

### Sessões e sugestão do dia

O guia tem cinco sessões de 45 minutos, cada uma com a faixa de frequência cardíaca dos blocos de esforço em percentual da FC máxima:

| Sessão | Estrutura | Faixa |
| --- | --- | --- |
| Recuperação ativa ou caminhada inclinada | contínuo, bem leve | abaixo de 60–65% |
| Base aeróbica | contínuo | 65–75% |
| Limiar | 10 min aquecendo, 3 × 8 min com 2 min leves, 5 min desaquecendo | 85–90% nos blocos |
| VO₂máx · tiros de 2 min | 10 min aquecendo, 8 × 2 min com 1 min leve, 11 min desaquecendo | 90–95% nos tiros |
| VO₂máx · tiros de 4 min | 10 min aquecendo, 4 × 4 min com 3 min leves, 7 min desaquecendo | 90–95% nos tiros |

Nas sessões contínuas os 45 minutos incluem 5 de entrada e 5 de saída em ritmo leve. Na recuperação ativa, "abaixo de 60–65%" é um teto: o app busca 50–60% e alivia a carga assim que a FC passa disso. Onde está "ou caminhada inclinada" o treino é um só: a rampa entra pela escada de cargas descrita abaixo, quando a faixa pede mais do que a caminhada plana oferece.

Os dois formatos de VO₂máx têm os mesmos 16 minutos de esforço. Nos tiros de 4 minutos cada tiro tem tempo de levar a FC à faixa sozinho. Nos de 2 minutos a pausa de 1 minuto é curta de propósito: o coração não chega a baixar, cada tiro começa mais alto que o anterior e a faixa é atingida ao longo da série. Esse acúmulo perde força de tiro em tiro, e por isso, quando o 1º tiro termina longe do teto, a carga do 2º já sobe (veja [Treinos de tiros](#treinos-de-tiros)). A sugestão do dia usa os tiros de 2 minutos; os de 4 continuam na lista.

A sessão de hoje não sai do dia da semana. A pessoa pode treinar nos 7 dias e pode faltar em qualquer um, e o dia sem treino conta como descanso. A sugestão (`src/workouts/schedule.ts`) sai dos treinos da esteira de verdade com 15 minutos ou mais de lona andando:

- treino forte (VO₂máx ou limiar) só com 3 dias de calendário desde o último, o que dá pelo menos dois dias leves ou de descanso entre eles, e menos de 2 nos últimos 7 dias. Os dois se alternam: vem o que foi feito há mais tempo; sem nenhum no histórico, o VO₂máx;
- senão o dia é leve: recuperação ativa no dia seguinte a um treino forte, se não houve uma nos últimos 6 dias; base aeróbica nos demais.

Um dia sem treino não tem regra própria: ele só aumenta a distância até o último treino forte. Treinando todo dia, a semana fica VO₂máx, recuperação, base, limiar, base, base, base. A tela diz o porquê em uma frase ("Ontem foi VO₂máx: hoje é dia leve."), mostra há quantos dias cada sessão foi feita e deixa escolher qualquer outra. As sessões estão em `src/workouts/week.ts`.

Os alvos dos treinos ficam dentro das cinco zonas de frequência cardíaca que o painel desenha:

| Zona | % da FC máxima | Sensação | Para quê |
| --- | --- | --- | --- |
| Z1 – Recuperação | 50–60% | muito leve, dá para conversar fácil | aquecimento, recuperação ativa |
| Z2 – Aeróbica base | 60–70% | leve, conversa tranquila | queima de gordura, base de resistência |
| Z3 – Aeróbica moderada | 70–80% | moderado, frases curtas | condicionamento aeróbico, eficiência cardíaca |
| Z4 – Limiar | 80–90% | forte, só palavras soltas | aumentar o limiar de lactato, ritmo de prova |
| Z5 – Máximo (VO₂máx) | 90–100% | máximo, insustentável por muito tempo | tiros curtos, potência e velocidade |

A recuperação de quarta é a Z1, a base aeróbica (65–75%) pega o alto da Z2 e o começo da Z3, o limiar (85–90%) fica na Z4 e os tiros de VO₂máx (90–95%) na Z5.

A estrutura e a faixa não mudam; a IA escolhe só a carga de partida. Não há teto de velocidade ou inclinação além do que a esteira alcança (22 km/h e 15%), nem limite de aumento de uma sessão para a outra: a carga já busca a faixa no primeiro treino de cada tipo. Para isso o app calcula o custo metabólico de cada carga em METs (equações do ACSM, de caminhada abaixo de 6 km/h e de corrida a partir daí) e monta uma escada de cargas: caminhada plana até 5,2 km/h, depois rampa a 5,2 km/h até os 15% da esteira (10,2 METs) e só então corrida a 1%, a partir da primeira velocidade que custa mais que a rampa toda (9,5 km/h). **A rampa vem antes da corrida:** a pessoa prefere subir a inclinação a correr, e a corrida só aparece quando a caminhada já não tem como pesar mais. Até 27/11 a rampa da escada parava em 7,5%, de onde a corrida a 6 km/h já custa mais pela equação, e um limiar ou um VO₂máx que pedisse um pouco mais que isso saía correndo. A caminhada vai até 5,2 km/h e a corrida começa em 6: nenhum alvo fica de 5,3 a 5,9 km/h, e uma sessão antiga que terminou nesse trecho não tem a carga repetida. Correndo, a rampa não passa de 2%: a escada só tem corrida a 1%, e uma corrida antiga com mais de 2% de rampa também não se repete. Uma sessão corrida num custo que a rampa da caminhada alcança (até 10,2 METs, como os tiros a 6 km/h e 1% de 22/11, 7,0 METs) também não tem a carga repetida: a conta leva o custo dela para a rampa (5,2 km/h a 8%). **Limitação conhecida:** as duas equações não se comparam bem para quem corre devagar (a de corrida superestima a corrida lenta, e a de caminhada subestima a caminhada acima de 5,2 km/h), então a rampa que sai de uma sessão corrida é só um ponto de partida, que o app acerta durante o treino. Pelo mesmo motivo um alívio nunca troca a corrida pela rampa (veja abaixo). Dentro do treino nada mudou: quem escolhe correr num bloco continua sendo acompanhado como corrida.

A conta é a mesma para todas as sessões: a FC sobe quase em linha reta com os METs, então a carga de hoje sai da última sessão parecida, do BPM que a carga dela deu e do BPM buscado hoje. O alvo é o alto da faixa: a conta busca o teto (135 BPM numa faixa de 117–135), e a carga só se repete se deu um BPM a até 3 bpm dele. Na recuperação de quarta a faixa é teto: a conta busca o terço de baixo, e a carga se repete se o BPM ficou em qualquer ponto da faixa. O app faz essa conta também e recusa a resposta da IA que se afastar dela em mais de uma linha da escada.

Uma sessão feita numa velocidade que o guia não pede (acima de 5,2 e abaixo de 6 km/h, ou correndo num bloco cujo alvo era de caminhada) só entra nessa conta se não houver outra: nessas velocidades a equação de caminhada fica abaixo do esforço real, e o custo em METs não serve de medida. Em 27/11 o plano do limiar partiu do limiar de 6 dias antes, feito a 5,6 km/h com 3,6% (5,4 METs pela equação) e terminado em 161 BPM, e saiu a 5,2 km/h com 4% (5,3 METs) para buscar 161; dois dias antes, essa mesma carga tinha dado 133 BPM num bloco de 35 minutos. A carga que levou aos 161 foi 7% de rampa, e 55% das leituras dos blocos ficaram abaixo da faixa. Com a regra, a conta parte da base de 24/11 e dá 6,5% de partida.

Qual é "a carga da última sessão" depende de como ela foi gravada. O app guarda a carga medida minuto a minuto (os registros mais antigos não têm), e de cada sessão saem os **patamares**: trechos de 2 minutos ou mais na mesma carga, com o BPM típico de cada um (a mediana dos minutos depois do primeiro). Numa sessão contínua, a carga de referência é a do primeiro patamar longo (5 minutos ou mais; sem nenhum assim, 3) em que o BPM ficou no alvo; se nenhum ficou, a do que chegou mais perto. Um patamar curto no alvo não serve: carga alta demais cai em poucos minutos, quando o BPM passa do teto. A carga em que a sessão termina não serve de partida: num bloco de 35 minutos a FC sobe aos poucos na mesma carga, e o fim do bloco pede menos carga que o começo. Nas sessões com mais de um bloco de esforço a referência é a carga e o BPM do fim dos blocos: a carga medida no último minuto inteiro de cada bloco (a até um degrau do alvo em que ele terminou, vale o alvo) e, entre os blocos, a do meio pelo custo (com número par, a mais leve das duas do meio), com a mediana dos BPM do fim. O alvo em que o último bloco terminou não serve: pode ser um corte que a pessoa não seguiu. Em 27/11 os três blocos de limiar terminaram a 7%, 7,5% e 7% com 161, 159 e 156 BPM, e o alvo do último tinha ficado em 6%; no VO₂máx de 22/11 os tiros foram corridos a 6 km/h ou mais, e o alvo do último ficou numa caminhada a 5,1 km/h com 7,5%, que o VO₂máx seguinte repetiria. Nos registros antigos, sem a carga por minuto, continuam valendo a carga média dos blocos e os alvos do último. A IA recebe até 6 sessões, com os patamares de cada uma. Quando nenhuma das 6 é do tipo de hoje, vai também a última desse tipo, de até 4 semanas atrás: treinando todo dia a semana tem 7 sessões e uma recuperação só, e na recuperação seguinte a anterior já seria a 7ª. Sem ela a conta parte de um treino forte da véspera, 60 bpm ou mais acima do alvo, e erra para baixo: em 02/12 a reta levou dos 164 BPM do VO₂máx de 01/12 aos 98 buscados e deu 3 km/h, com 2,4 km/h de aquecimento; a pessoa andou a 4,5 km/h quase o treino inteiro, com 102 BPM, dentro da faixa de 92 a 110.

### Frequência cardíaca

Sem cinta no peito, os batimentos vêm do sensor de mão da esteira, que só lê com a lona andando. Por isso o guia pede a primeira leitura logo no início, ainda na velocidade mínima: é a FC de repouso do dia. Essa leitura fica acima do repouso real, porque a pessoa já está em pé e andando, e por isso perde 15 bpm na conta. O repouso em uso sai das 5 últimas medidas. Com 3 ou mais delas feitas parado (abaixo), é a mediana das paradas, sem desconto: a medida direta não precisa da folga, e a menor de várias só propagaria uma leitura ruim. Com menos de 3, vale a regra antiga, que compensa leituras enviesadas para cima: a menor das 5, cada uma pela sua origem, com as lidas andando (e as dos registros antigos, que não guardam a origem) perdendo os 15 bpm.

#### Repouso medido parado

A cinta lê com a lona parada, e a esteira não. Com a cinta lendo, a esteira conectada e a lona parada (ou sem leitura de velocidade ainda), antes de um treino, o app junta os batimentos da cinta numa janela que vai até os últimos 5 minutos. Basta subir na esteira e ficar parado 1 minuto antes de ligar a lona (2 minutos para sair também a prontidão); o cartão **Repouso e prontidão** do **Treino do dia** mostra o andamento das duas metas, **Repouso · 60 s** e **Prontidão · 2 min**.

Quando a lona começa a andar (o treino começa), com 60 segundos ou mais de leitura na janela, o repouso do dia sai de trechos de 30 segundos que não se sobrepõem: é a menor mediana entre os trechos coerentes, sem desconto, e fica marcado como medido **parado**. Um trecho só é coerente se:

- a mediana do BPM da cinta e a dos intervalos entre batimentos (60000/RR) diferem em até 5 bpm;
- o BPM varia no máximo 15 bpm dentro dele;
- o filtro de artefatos não precisou se readaptar nele.

Assim, meio minuto de cinta mal assentada lendo 40 bpm não vira o repouso do dia. Há ainda dois limites de plausibilidade: abaixo de 40 bpm o valor não vale, e, havendo 3 ou mais medidas parado no histórico, um valor mais de 12 bpm abaixo da mediana delas é descartado. Sem trecho coerente, com o valor descartado ou com menos de 60 segundos, vale o caminho de sempre: o primeiro minuto e meio andando, marcado como **andando**. Quem já vinha andando num registro livre continua com a medida daquele registro.

Uma lacuna de mais de 5 segundos sem leitura (contato ou link) não conta como tempo medido, e uma janela que parou de receber leituras mais de 5 segundos antes de a lona andar (cinta sem contato ou desligada) não vale. A janela recomeça sempre que a lona anda, e não coleta nos 10 minutos depois de um treino de 1 minuto ou mais em movimento (contados pelo histórico, então valem também com o app reaberto): a FC ainda é a do esforço. Nesse intervalo o cartão diz quanto falta para voltar a medir.

#### Prontidão do dia

Na mesma janela parado, o app calcula a variabilidade da frequência cardíaca (HRV) pelos intervalos entre batimentos (RR): o RMSSD e o ln dele. A conta usa sempre os últimos 60 segundos antes de a lona andar e exige 2 minutos parado no total, porque o primeiro minuto é de acomodação: a FC ainda vem caindo de quem acabou de subir na esteira, e uma janela de tamanho variável não se compara de um dia para o outro. O RMSSD só soma diferenças entre RR aceitos e seguidos; depois de um RR descartado, de uma lacuna ou de um pacote sem RR, o par recomeça.

A medida só vale com a leitura estável:

- no máximo 10% dos RR do trecho descartados pelo filtro de artefatos (`src/heart/rr.ts`);
- nenhuma readaptação do filtro no trecho (um artefato longo, que o filtro acabaria aceitando como patamar novo, invalida a medida);
- a mediana de 60000/RR batendo com a do BPM da cinta em até 5 bpm.

Recusada, o cartão diz que a leitura estava instável e sugere umedecer os eletrodos e repetir. Aceita, ela fica na tabela `readiness`, uma linha por dia, com o ln(RMSSD), o RMSSD, o repouso, a quantidade de RR e a parcela descartada.

Depois de um treino a variabilidade fica deprimida por horas, então a prontidão não é gravada:

- nas 3 horas depois de um treino de 1 minuto ou mais em movimento, inclusive na virada do dia (treino às 23h40, medida à meia-noite);
- quando a medida de hoje já foi feita antes de um treino de hoje: ela não é trocada.

Nesses casos o cartão diz por quê, em vez de pedir uma medida que não seria gravada, e o repouso parado continua valendo para o treino. As medidas da esteira simulada também não entram.

Com 5 ou mais dias medidos nos últimos 28 (sem contar hoje), o ln(RMSSD) de hoje é comparado com a média e o desvio-padrão desses dias, com piso de 0,1 no desvio (cerca de 10% de RMSSD), para uma base muito regular não acusar qualquer oscilação: dentro de ±1 desvio é **No seu normal**, fora disso **Acima do seu normal** ou **Abaixo do seu normal**. Antes de ter a base, o cartão diz **Coletando (n de 5 dias)**; sem medida hoje, explica como medir. Abaixo do normal, ele sugere uma sessão leve.

É só uma sugestão na tela: a prontidão não entra em nenhuma regra de carga, não bloqueia nada e não vai para a IA.

Depois disso o guia pede os batimentos sempre a cada 3 minutos de lona andando, num relógio fixo (3:00, 6:00, 9:00…), com aviso sonoro. A troca de etapa não adia nem zera o pedido, e ele vale em qualquer velocidade, inclusive correndo: as faixas do plano dependem dessa leitura. Um pedido sem resposta fica aberto até o seguinte, que reabre o aviso e toca de novo. O pedido da FC de repouso só vale nos primeiros 90 segundos. Com um pedido de batimentos e um ajuste da esteira em aberto ao mesmo tempo, a tela mostra o mais recente.

#### Cinta de batimentos

Com uma cinta no peito pareada, os batimentos vêm dela, e não da esteira. Serve qualquer monitor que fale o perfil padrão de frequência cardíaca do Bluetooth (Heart Rate Service, `0x180D`); o app foi testado com a XOSS X2 Pro. O pareamento é feito uma vez, em **Cinta**, na tela inicial: vista a cinta, toque no nome dela na lista e confira a leitura. Não é preciso parear pela tela de Bluetooth do sistema.

Daí em diante o app conecta sozinho na cinta sempre que procura ou usa uma esteira (inclusive a simulada), e reconecta se o link cair. Enquanto a esteira está conectando, a cinta espera a vez. Se ela não aparece, a busca vai ficando mais espaçada, de 10 segundos até 1 minuto entre uma tentativa e outra. A cinta manda uma leitura por segundo, com a lona parada ou andando, então:

- o guia deixa de pedir as mãos no sensor: os pedidos de 3 em 3 minutos já nascem atendidos e o aviso não abre;
- parado na esteira, antes de ligar a lona, ela mede o repouso e a prontidão do dia (veja [Repouso medido parado](#repouso-medido-parado)); sem essa medida, o repouso sai das primeiras leituras do treino, sem ninguém segurar nada;
- a carga é revista a cada 30 segundos, pela mediana do último minuto de leituras, e não a cada pedido de leitura;
- nos blocos de esforço vale também a leitura do momento (os últimos 5 segundos), que aciona a trava contra o BPM acima do teto (veja [Ajuste da carga durante o treino](#ajuste-da-carga-durante-o-treino));
- nos treinos de tiros, a carga do tiro seguinte é decidida na recuperação, e a duração da recuperação segue o coração (veja [Treinos de tiros](#treinos-de-tiros)).

A esteira continua como reserva. Vale a leitura dela sempre que a cinta não tem uma leitura dos últimos 5 segundos: cinta fora do alcance, sem bateria, sem contato com a pele ou ainda conectando. Nesse caso o pedido seguinte volta a pedir as mãos no sensor, e fecha sozinho se a cinta voltar. No painel, o rótulo do número diz de onde ele vem: **Cinta** ou **Batimentos** (sensor da esteira).

A cinta pareada fica guardada no celular e não é apagada por "Apagar perfil e treinos"; para trocar de cinta, use **Esquecer cinta**. Numa X2 Pro conectada, esquecer (ou parear outra) desfaz antes o que o app tiver ligado nela: gravação, alerta e passos.

A bateria da cinta é lida ao conectar e acompanhada pelas notificações dela. Os intervalos entre batimentos (RR), que a cinta manda em todo pacote, entram crus nas amostras e na trilha por segundo do treino. Quem os usa passa antes pelo filtro de artefatos (`src/heart/rr.ts`): RR fora de 300 a 2000 ms, ou com salto de mais de 20% sobre a mediana recente, é descartado, e depois de 5 descartes seguidos o filtro recomeça a partir deles (a FC mudou de patamar). Hoje quem usa são a leitura do momento da trava e a prontidão do dia, medida parado. A tela **Treino do dia** avisa quando a bateria da cinta está abaixo de 15%.

#### Cinta XOSS X2 Pro

A X2 Pro (serviço `6e400001-…` e modelo "X2PRO" no Device Information) tem um canal proprietário, decifrado em 22/11/2026 na cinta do usuário (o cliente de referência em Python está em `tools/xoss/`). Depois que os batimentos já estão chegando, o app anexa esse canal em segundo plano. É a única escrita do app em Bluetooth. Os batimentos nunca dependem dele: qualquer falha (comando sem resposta, link que cai, fila do Bluetooth presa) só desliga o canal naquela conexão, sem erro na tela. Outras cintas, ou uma X2 Pro sem o canal, seguem só com o perfil padrão.

O treino declara o que quer da cinta, e a sessão da cinta acerta o estado dela sempre que o canal anexa (também depois de uma queda do link ou de o app ter sido morto):

- **com treino**: o relógio da cinta é acertado, a contagem de passos é ligada e consultada uma vez por segundo (com três consultas seguidas sem resposta, a cada 5 segundos, e a cadência fica sem valor); no treino guiado o app inicia a gravação na memória da cinta (com 60 kB ou mais livres e a cinta no modo de gravação manual) e programa o alerta de FC da cinta no teto da faixa do dia + 5 bpm, conferindo por leitura;
- **sem treino**: o app desfaz só o que ele mesmo ligou. Cada coisa ligada pelo app ganha uma marca de dono guardada no celular (sobrevive ao app morto): os passos só são desligados se estavam desligados quando o app os ligou; o alerta volta ao valor que a cinta tinha antes (desligado ou o que a pessoa configurou) se ela mostra qualquer um dos valores que o app programou, e fica como está se a pessoa o mudou no meio; a gravação só é encerrada se é a do app. A marca da gravação vale sem limite enquanto o treino dono está ativo no app (uma pausa longa não a vence) e, sem ele, por 24 h a partir do início: dentro desse prazo o app encerra a gravação; passadas as 24 h a marca é descartada sem encerrar nada. Risco conhecido: se alguém encerrar a gravação do app e outro app começar uma nova dentro dessas 24 h, o app encerra a do outro (a lista de arquivos não separa os dois casos, porque não se mediu se a cinta lista a gravação em curso). Cada passo de desfazer (gravação, alerta, passos) vai por conta própria: a falha de um não impede os outros nem o download e o perfil, e só ele é tentado de novo, depois de 10 s, 30 s, 60 s e então a cada 60 s. Sem marca, o app não toca em nada. O treino livre não mexe no alerta. Depois, nesta ordem, o app baixa o FIT dos treinos com lacunas na trilha e só então acerta o perfil da cinta (peso, altura, idade e FC máxima em uso; gênero, LTHR e fuso ficam como estão). Um treino que começa cancela o download em curso, mas não um envio de perfil já aceito pela cinta: esse vai até o fim (são 2 ou 3 blocos), porque um perfil cortado no meio poderia não ter mais conserto. Com a lona andando, o perfil não começa a sincronizar. Um arquivo que falha duas vezes sai da fila naquela conexão, e uma tarefa em curso segura a conexão (até 120 s) quando a esteira solta a cinta.

O FIT da cinta preenche só a trilha por segundo do treino (BPM e cadência, marcados como vindos dele); os totais do treino não mudam, porque o FIT não traz velocidade nem inclinação. Nenhum arquivo é apagado da cinta. A cadência é em passos por minuto: foi o que a cinta mostrou na medição, embora a unidade oficial do FIT seja "ciclos por minuto".

Fatos da cinta que o app tolera: depois de gravar um perfil novo, a lista de treinos pode vir vazia por algumas conexões com o arquivo ainda na memória (lista vazia é "nada por ora", e a próxima conexão tenta de novo); gravações muito curtas (20 segundos) não geram arquivo; a cinta aceita uma conexão por vez, então com o Gym Burn conectado ela não aparece para outro aparelho.

A tela **Cinta** mostra, com a X2 Pro conectada, um bloco de diagnóstico: modelo, cadência ao vivo (a contagem de passos fica ligada enquanto a tela está aberta), memória livre, gravação em curso, alerta programado, bateria e o tempo e o tamanho do último download (para medir no aparelho).

**Limitação:** os temporizadores do JavaScript param com o app em segundo plano ou a tela bloqueada, e o app não tem serviço em primeiro plano para o Bluetooth. A consulta de passos só corre com o app na frente (o painel mantém a tela acesa durante o treino); ao voltar, ela retoma sozinha, e a cadência com mais de 3 segundos não vale. Os batimentos e a gravação na cinta não dependem disso.

A FC máxima começa em 220 − idade. Depois de cada sessão avaliada, a IA devolve uma previsão, e o app passa a usar a mediana das 3 últimas. A previsão é o maior de dois números que o app calcula: a estimativa pela idade (média de 220 − idade e 208 − 0,7 × idade) e o piso medido, que é o maior pico já observado, com 5 bpm a mais quando o pico é de um bloco de esforço (nunca do aquecimento, de uma recuperação ou da volta à calma) e a pessoa seguiu depois dele, e por isso não estava no máximo. Seguir depois do pico é levar a sessão até o fim sem redução forçada de carga ou, mesmo com redução forçada, concluir outro bloco de esforço depois do bloco do pico (90% da duração ou mais, sem contar o tempo fora da lona), ou seguir 4 minutos ou mais no mesmo bloco, na lona, sem alívio de carga no minuto seguinte a ele. O primeiro desses critérios só precisa da ordem das etapas e vale também para os registros mais antigos; o segundo precisa de quando foi o pico, que só os registros novos guardam. A folga de 5 bpm não leva o piso além da maior das duas estimativas pela idade + 10 bpm; o pico observado em si vale como piso mesmo acima disso, até 10 bpm além (199 bpm aos 41 anos); um pico mais alto que isso (10 leituras seguidas a 205 de uma cinta mal encostada, por exemplo) é artefato e fica de fora, senão viraria piso da FC máxima para sempre. No VO₂máx de 22/11 a pessoa chegou a 179 no 3º tiro e ainda fez o 4º: o piso passa a 184. Redução forçada é a feita com o BPM 5 ou mais acima do teto da faixa: o alívio menor é rotina de quem treina junto do teto e não pesa aqui nem no nível da avaliação. Ela fica presa a 10 bpm das estimativas pela idade e nunca abaixo desse piso. Treino submáximo não mede a FC máxima, então o erro típico continua na casa de ±10 bpm.

O pico de cada etapa é a maior mediana de leituras seguidas, para não depender de uma leitura solta: 10 leituras com a cinta (3 segundos dela não seguram um surto de artefato) e 3 com o sensor de mão, que lê em pegadas curtas. O registro guarda também quando, na etapa, o pico aconteceu.

A faixa de BPM de cada sessão são os percentuais do plano semanal aplicados a essa FC máxima. A FC de repouso não desloca a faixa; ela serve de ponto de partida para a reta que liga carga e frequência cardíaca. É uma orientação de treino, não uma medição clínica. [Referência da American Heart Association](https://www.heart.org/en/healthy-living/exercise-and-physical-activity/fitness-basics/target-heart-rates).

### Calorias estimadas

O painel da esteira calcula as kcal com um peso padrão quando não dá para informar o seu. O app refaz a conta com o peso do perfil, a cada segundo em movimento, em duas partes, ambas em W por kg: o gasto acima do repouso, que sai da carga medida (velocidade e inclinação; `netWatts`, em `src/workouts/model.ts`), e o repouso da própria pessoa (`restWatts`, em `src/workouts/physiology.ts`). Essa conta não usa a escala de METs do ACSM, que continua só no plano de cargas, nos ajustes e na IA.

- **Andando**, vale a equação LCDA (Looney e colaboradores, Medicine & Science in Sports & Exercise), com S em m/s e G a rampa em fração. Os termos de velocidade são os do artigo de 2022, ajustados no plano até 1,96 m/s (7 km/h); o de rampa é o de 2019, ajustado de −40% a +45%. O 0,19 é o que sobra parado, o custo de ficar em pé. Acima de 7 km/h, onde o termo S⁴ dispararia, vale o gasto por metro do limite, que cresce em linha reta com a velocidade (só chega lá quem a cadência diz que anda com a lona em velocidade de corrida):

  ```
  W/kg = 0,19 + 1,78·S^0,58 + 0,27·S⁴ + 34·S·G·(1 − 1,05^(1 − 1,1^(100G + 32)))
  ```

- **Correndo**, vale a equação de corrida do ACSM sem o termo de repouso dela (`0,2·v + 0,9·v·G` ml/kg/min, com v em m/min), convertida a 5 kcal por litro de oxigênio.
- **O repouso** é o da pessoa, pela equação de Mifflin-St Jeor (kcal por dia = 10·peso + 6,25·altura − 5·idade, mais 5 para homens ou menos 161 para mulheres; sem o sexo no perfil, o meio entre os dois), e não os 3,5 ml/kg/min de livro. O artigo da LCDA tira o repouso da massa magra medida (equação de Cunningham); o app, sem essa medida, usa a de Mifflin-St Jeor, e essa combinação não tem estudo de validação próprio. Em pessoas com obesidade o repouso medido fica perto de 2,5 ml/kg/min, e a conta antiga superestimava a caminhada em rampa em 8 a 16% nesse perfil (Browning e colaboradores, Journal of Applied Physiology, 2013; estudo E-MECHANIC, MSSE, 2025).

Saem dois números. O **total** soma ao gasto acima do repouso o repouso da pessoa no tempo em que a lona andou; o **acima do repouso** é o que o treino acrescentou ao dia, o mais útil para controle de peso. Ao encerrar, o painel mostra os dois (**Treino encerrado · cerca de 430 kcal, 360 acima do repouso**). No histórico da **Evolução**, o total fica no número **kcal** do cartão, e a legenda ganha **· 360 kcal acima do repouso**. A célula **Calorias** do painel continua mostrando o número que a esteira envia.

A soma segundo a segundo usa o peso do perfil do dia do treino, e o registro guarda o gasto acima do repouso em J por kg (`netJoules`). Nos registros antigos, sem essa soma, ele sai da carga média de cada etapa.

Com a cadência da XOSS X2 Pro, a conta usa a equação do que a pessoa está fazendo, e não a velocidade: correndo quem dá 145 passos por minuto ou mais, andando quem dá menos de 135, e entre os dois o que já era, sobre a mediana dos últimos 10 segundos (assim um trote lento a 5,6 km/h conta como corrida, e uma caminhada apertada a 6,5 km/h, como caminhada). Sem cadência, é corrida de 6 km/h em diante, e entre 5,2 e 6 km/h o gasto vai de uma equação à outra em linha reta. Fora da lona (veja [Fora da lona e cadência caindo](#fora-da-lona-e-cadência-caindo)), o segundo conta como em pé. A cadência vale só para as kcal e para o que o painel mostra (cadência e passada, a distância de cada passo): a conta que escolhe e ajusta a carga continua na escala por velocidade, porque é nela que a FC sobe em linha reta com a carga.

É uma estimativa, com limites:

- sobra um erro individual de uns 8 a 10%, que só a medição de gases tira;
- a frequência cardíaca não entra na conta: com a carga medida, ela não melhora a estimativa;
- segurar no corrimão reduz o gasto real em 15 a 21% (Berling e colaboradores, 2006), e a conta não sabe disso;
- o gasto depois do treino (EPOC) não entra.

### Condição aeróbica e peso

O topo de **Minha evolução** tem dois cartões, **Condição aeróbica** e **Peso**, cada um com um gráfico no período escolhido no seletor de cima. O gráfico só desenha o que cai na janela, que termina agora; sem nada nela, diz o último valor de antes.

#### Condição aeróbica

A nota de 0 a 100 é feita pelo app (`src/workouts/fitness.ts`), sem IA, e é refeita a cada treino que entra no histórico. Ela parte do VO₂máx (ml/kg/min), que nenhum treino submáximo mede: o app o estima pela reserva de frequência cardíaca. A fração da reserva (do repouso à máxima) usada numa carga estável é a fração da reserva de consumo de oxigênio usada nela, então o gasto da carga do treino e o BPM que ela deu são levados do repouso até a FC máxima em uso. Com o gasto em W/kg, `carga` é o gasto acima do repouso da carga de referência e `repouso` é o da pessoa, os mesmos das kcal (veja [Calorias estimadas](#calorias-estimadas)), com o perfil de hoje; o VO₂máx é o gasto máximo em oxigênio, a 5 kcal por litro (0,3487 W/kg por ml/kg/min):

```
gasto máximo = repouso + carga × (FC máx − FC rep) ÷ (FC carga − FC rep)
VO₂máx = gasto máximo ÷ 0,3487
```

Para um homem de 35 anos, com 80 kg e 175 cm, o repouso é de 1.724 kcal por dia (800 + 1.093,75 − 175 + 5), ou 1,04 W/kg. Uma caminhada a 5,2 km/h com 8% de rampa custa 7,04 W/kg acima do repouso; se ela leva a FC de 60 a 150, com máxima de 180, usa 75% da reserva, e o gasto máximo é 1,04 + 7,04 ÷ 0,75 ≈ 10,44 W/kg, ou 10,44 ÷ 0,3487 ≈ 29,9 ml/kg/min. A carga e o BPM são os mesmos que o plano do dia usa: o patamar de referência da sessão contínua ou o fim dos blocos (veja [Sessões e sugestão do dia](#sessões-e-sugestão-do-dia)).

A nota é o percentil desse VO₂máx entre pessoas do mesmo sexo e da mesma década de idade (50 = a mediana delas), em linha reta entre os percentis 10 e 90 da tabela do registro FRIEND, atualização de 2022 (Kaminsky e colaboradores, Mayo Clinic Proceedings 97(2):285–293, [doi 10.1016/j.mayocp.2021.08.020](https://doi.org/10.1016/j.mayocp.2021.08.020)). Para um homem de 30 a 39 anos, 29,9 fica logo acima do percentil 20 (29,8): nota 20. Fora da tabela a reta continua, e a nota fica entre 1 e 99. A comparação é aproximada: a tabela é de uma população americana sem doença cardiovascular conhecida, com o VO₂máx medido em teste máximo com análise de gases, e o do app é estimado. Serve para acompanhar a tendência, não para comparar com um teste de laboratório.

O número em destaque é a mediana dos 3 últimos treinos firmes, porque um treino sozinho oscila com calor, sono e café; sem nenhum firme, a dos aproximados, com o aviso. Ele não depende do período, e a data ao lado diz de quando é o treino mais novo da conta. A variação no período compara o primeiro e o último ponto firme da janela.

Um treino dá ponto **vazado** (aproximado: fica fora da linha e do destaque, e o erro vai para os dois lados) quando:

- é de tiros (blocos de até 5 minutos): a FC ainda sobe até o fim do bloco e fica abaixo da que a carga daria, o que infla a estimativa;
- foi um trote entre 6 e 8 km/h, onde a equação de corrida do ACSM ainda não vale;
- o esforço ficou abaixo de 50% da reserva de FC: em esforço leve a FC responde a mais coisas que a carga, e a recuperação ativa costuma cair aqui;
- é um treino livre, ou a sessão não tem patamar de referência nem fim de blocos;
- metade ou mais das leituras veio do sensor de mão, que lê em pegadas curtas;
- a FC passou da máxima em uso: a máxima está subestimada, e a conta devolve só um piso.

Um treino não dá ponto quando é curto demais ou sem leitura (menos de 3 minutos em movimento ou de 10 leituras de BPM), quando o esforço ficou abaixo de 30% da reserva (a essa altura, 5 bpm a mais ou a menos já mudam o resultado em 13%) e quando foi feito numa carga cujo custo o app não sabe medir: sem dados por etapa, entre 5,2 e 6 km/h, ou correndo num bloco cujo alvo era de caminhada. Nesses a estimativa sai sempre para baixo, e o gráfico desenharia uma melhora que não houve quando a pessoa voltasse à escada de cargas. Um VO₂máx fora de 8 a 90 ml/kg/min é erro de leitura e também fica de fora.

A série inteira é recalculada com a FC de repouso e a máxima em uso hoje, e com o perfil de hoje (idade e sexo na nota; peso e altura também, no gasto de repouso): uma correção da FC máxima muda todos os pontos de uma vez, em vez de aparecer como um salto de condição no dia em que foi feita. Sem o sexo no Perfil, o cartão mostra só o VO₂máx, com um atalho para o Perfil; sem FC de repouso medida, não há estimativa. O cartão **Condicionamento estimado pela IA**, logo abaixo, continua à parte.

#### Registro de peso

O registro guarda uma pesagem por dia, na tabela `weights`: registrar de novo no mesmo dia substitui a anterior. A pesagem entra pelo botão **Registrar peso**, no cartão **Peso**, ou ao mudar o peso em **Meu perfil**; com o registro já começado, salvar o Perfil só para trocar a idade ou o sexo não conta como pesagem. Nos dois caminhos o peso do perfil muda junto, e é ele que as kcal dos treinos seguintes usam (veja [Calorias estimadas](#calorias-estimadas)).

Na primeira abertura o registro nasce do peso guardado em cada treino da esteira real, contando só as mudanças: repetir o peso de um treino para o outro não é pesar de novo. Se o peso atual do perfil for outro que o do último treino, ele fecha a lista com a data daquela abertura. "Apagar perfil e treinos" apaga também o registro.

### Quando a IA é chamada

As três chamadas usam o modelo `deepseek-flash` da DeepSeek, sempre com raciocínio ligado. A API ignora `temperature` nesse modo, por isso o app não envia esse parâmetro.

| Chamada | Quando | Esforço de raciocínio | O que a DeepSeek recebe |
| --- | --- | --- | --- |
| Plano do dia | toque em **Gerar treino com IA** | `high` | idade, FC de repouso em uso (já descontada, com a origem da medida) e máxima, sessão do dia com a faixa de BPM, resumo e patamares das 6 sessões válidas mais recentes (com o repouso de cada uma e a origem; quando nenhuma é do tipo de hoje, também a última desse tipo, de até 4 semanas atrás) e a escada de cargas |
| Revisão da carga | durante o treino guiado, a cada 30 segundos com a cinta (ou a cada pegada no sensor de mão), quando a mediana não está acima da faixa e há mais de uma decisão possível (a carga pode subir, o BPM do momento passou do teto ou, num bloco de esforço com o BPM na faixa, a projeção passa dele) | `low` | faixa e alvo, FC máxima, etapa atual com os alvos e o tempo que falta, BPM do momento, subida em 30 s e projeção até o fim da etapa, os últimos 2 minutos de BPM e carga, os blocos de esforço já feitos, os ajustes de hoje, a FC de repouso de hoje com a origem, a cadência (só informativa) e o que a IA pode decidir |
| Avaliação | ao fim de uma sessão com 3 minutos e 10 leituras ou mais | `max` | idade, resumo da sessão por tipo de bloco (com a cadência média e a variação da passada), patamares, de onde vieram os batimentos, a FC de repouso de hoje com a origem, sessões anteriores e estimativas de FC máxima |

Peso, altura e sexo ficam só no aparelho: nenhuma chamada os envia. A revisão da carga não leva o perfil: só a FC de repouso do dia e a máxima em uso. O repouso vai sempre com a origem (`restSource`: `parado` ou `andando`; os registros antigos, sem ela, vão como `andando`): os três prompts dizem que a medida parado fica perto do repouso real e que a lida andando fica de 10 a 20 bpm acima dele, e o repouso em uso do plano já vem com o desconto feito, para a IA não descontar duas vezes. A prontidão do dia (HRV) não vai para a IA. A versão dos prompts é a 14.

O plano e a avaliação têm até 3 novas tentativas em falha de rede, erro do servidor ou resposta fora do formato. A revisão da carga tem 28 segundos e nenhuma nova tentativa: a seguinte já vem 30 segundos depois, com leituras novas, e não começa com outra ainda sem resposta. Sem chave da DeepSeek configurada, nada é enviado nem gravado no diário, e o treino segue com a conta do app.

### Ajuste da carga durante o treino

Três coisas cuidam da carga durante o treino, nesta ordem de força:

1. **A trava**, no aparelho, a cada amostra. Com a cinta, num bloco de esforço, ela alivia a carga quando o BPM do momento passa do teto da faixa, sem esperar a mediana do minuto, a IA nem o minuto entre ajustes. A trava sempre vence a IA. No tiro de 4 minutos de 22/11 a mediana do minuto só acusou o excesso a 25 segundos do fim, depois de 89 segundos acima do teto; num tiro (bloco de até 5 minutos) a trava age no primeiro segundo acima do teto. Num bloco longo ela tem uma folga: com 3 bpm ou mais de excesso age na hora, e com 1 ou 2 só depois de 15 segundos seguidos acima do teto. O alvo da sessão é o próprio teto, e a FC de quem está nele oscila 1 ou 2 bpm sem a carga mudar: no limiar de 27/11 (teto de 161) o BPM do momento foi a 162 por 5 segundos em dois blocos e voltou sozinho a 158 na mesma carga; a trava cortou a carga nas duas vezes, a pessoa não seguiu nenhum dos cortes, e o último deixou o alvo do bloco 1 ponto de rampa abaixo do que ela fazia. Na base de 24/11, com 30 minutos junto do teto, o BPM do momento passou dele 35 vezes, e só 8 dessas passagens vencem a folga. A mediana do minuto acima do teto continua aliviando pela regra local, abaixo. O corte parte da carga medida, leva o BPM a 3 abaixo do teto e tira também o que ele subiu nos últimos 30 segundos (até 10 bpm), que ainda vai chegar. BPM acima do teto num bloco de esforço nunca fica sem reação: se a esteira está acima dos alvos, um corte já pedido não chegou ao painel, e em vez de cortar de novo a trava reabre o aviso de ajuste, com bipes, a cada 30 segundos, e diz no painel até onde reduzir (**Acima do teto · 176 BPM · reduza para 6,1 km/h**), com a velocidade e a rampa sempre que as duas diferem do que a esteira mede, e "ajuste para" no lugar de "reduza para" quando um dos dois alvos precisa subir. Depois de um alívio feito com o BPM acima do teto no mesmo bloco, de quem for, a trava espera 30 segundos para reabrir o aviso de um corte que não chegou ao painel e 1 minuto para cortar de novo (com o corte feito, a FC ainda sobe uns 25 segundos, o atraso normal do coração, e dois cortes em 30 segundos derrubavam a carga muito abaixo do alvo; a regra local espera o mesmo minuto depois de qualquer ajuste, e as duas não se somam), e até 3 minutos depois dele só corta de novo com 3 bpm ou mais de excesso e o BPM sem cair; uma redução antecipada da IA, com o BPM ainda no teto, não segura a trava, e depois de um aumento ela age na hora. No começo de um bloco ela espera a esteira chegar aos alvos, por até 30 segundos: a lona ainda acelera desde a etapa leve, e o BPM é o do bloco anterior. Nas etapas leves (aquecimento, recuperação entre blocos e volta à calma) ela não age: nelas o BPM vem caindo sozinho do bloco anterior. Sem a cinta não há leitura do momento, e não há trava. O BPM do momento é a mediana das leituras da cinta dos últimos 5 segundos ou, com pelo menos 5 batimentos aceitos pelo filtro de artefatos nesses 5 segundos, o maior entre essa mediana e a de 60000/RR deles: o BPM que a cinta manda já vem suavizado por ela e fica uns segundos atrás da FC numa subida rápida, e os RR existem para adiantar a subida, nunca para atrasar a trava. Se o valor pelos RR se afasta mais de 10 bpm da mediana da cinta na mesma janela, sobrou artefato, e vale a cinta. A subida em 30 segundos compara sempre pela mesma conta (RR com RR, ou cinta com cinta). Sem RR, vale só a cinta, como antes.
2. **A regra local de alívio**, a cada revisão: com a mediana acima da faixa, o app alivia na hora, em qualquer etapa e sem consultar a IA (veja abaixo). É o que protege as etapas leves e quem usa o sensor de mão. Como a trava, ela não corta por cima de um corte que não chegou ao painel: reabre o aviso.
3. **A IA**, nas demais revisões, a cada 30 segundos, quando há o que decidir. Ela recebe o estado do treino e escolhe entre manter, reduzir e, quando a regra local deixaria a carga subir, aumentar. Reduzir só é aceito com o BPM do momento acima do teto ou, num bloco de esforço, com ele na faixa e a projeção do fim da etapa acima do teto; aumentar, quando a regra local deixaria a carga subir. Com só "manter" aceito (a carga sem poder subir: etapa leve, dia de recuperação, tiro, menos de 90 segundos na carga, esteira fora dos alvos; e nada a reduzir) a chamada não é feita, e o painel mostra o veredito do app (**Etapa leve · 104 BPM**, **Na faixa · 102 BPM**, **25 bpm abaixo do teto · 136 BPM · menos de 90 s nesta carga**): no limiar de 27/11 foram 59 das 71 consultas do treino, todas de volta com "manter", e na recuperação de 02/12, em que a carga nunca sobe, foram 85 consultas em 45 minutos. O papel dela é antecipar: reduzir antes de o BPM passar do teto quando a subida e o tempo que falta indicam que ele vai passar, e manter quando o BPM vai terminar no alvo. A projeção até o fim da etapa não é uma reta: a subida de cada trecho de 30 segundos é 0,61 da anterior, como a da FC chegando ao patamar de uma carga (constante de tempo de 60 segundos), e por mais longa que seja a etapa ela soma no máximo uns 1,5 vezes a subida dos últimos 30 segundos. Essa subida é a da FC a caminho do patamar de uma carga: com a esteira na mesma carga medida há 4 minutos ou mais (nos alvos ou não, e sem recomeçar na troca de etapa), a FC já respondeu a ela, o que sobe em 30 segundos é oscilação, e a projeção fica no BPM do momento. Na recuperação de 02/12, a 4,5 km/h do começo ao fim do bloco, o BPM ficou em torno de 102, com quedas de uns 10 bpm por alguns segundos; a volta de cada queda contava como subida, 12 das 85 revisões projetaram o fim acima do teto de 110, e a IA pediu 9 reduções de 11 a 15 bpm num treino em que nenhuma leitura passou do teto (nenhuma foi aplicada, porque a esteira estava acima do alvo). Uma deriva lenta que leve o BPM ao teto na mesma carga fica com a trava e com o alívio pela mediana do minuto. Em 24/11 a reta transformava 3 bpm de ruído da cinta num patamar, com 23 minutos de etapa pela frente, na FC máxima no fim dela, e a IA cortou a carga com o BPM no alvo e até abaixo da faixa. Por isso ela só reduz pela projeção com o BPM do momento na faixa e, abaixo dela, não pode reduzir: o app tira a redução das decisões aceitas (como tira numa etapa leve, em que o BPM vem caindo do bloco anterior, enquanto ele não passa do teto), e uma resposta fora delas fica com a regra local, que abaixo da faixa nunca corta. O app prende o pedido dela aos limites: uma redução tira de 1 a 15 bpm, e um aumento não passa do que a regra local subiria e só sai com a esteira nos alvos. Nos 3 minutos depois de um alívio feito com o BPM acima do teto, no mesmo bloco, ela só reduz se o corte anterior já está no painel e a projeção termina acima do teto. A resposta só vale para a mesma etapa, sem nenhum ajuste feito desde o pedido e com a esteira ainda na carga medida do pedido: quem mexeu no painel enquanto a IA pensava somaria o corte dela ao da IA, e o painel diz **A esteira mudou durante a análise · a próxima revisão decide**; a trava, a troca de etapa, um ajuste e o fim do treino cancelam a chamada em curso, e uma revisão nova não começa com outra ainda sem resposta. Enquanto ela responde o painel mostra **IA analisando…**, e depois o motivo dela e o que mudou. Sem resposta em 28 segundos (contando a leitura da chave), com erro, sem internet ou sem chave, vale a regra local abaixo, e o painel começa com **Sem IA**; também ela não sobe a carga com o BPM do momento acima do teto.

As leituras que valem dependem de onde vêm. Do **sensor de mão**, são as dos últimos 12 segundos: pelo menos 4, depois de descartar as 2 primeiras de cada pegada. Da **cinta**, é o último minuto inteiro (ao menos 20 leituras em 40 segundos): 10 segundos de cinta são um piscar, e um 135 de passagem não é o BPM da carga. Nos dois casos vale a mediana. A regra local depende de onde ela está; abaixo e dentro da faixa, ela é o que vale quando a IA não responde, e o limite do aumento que a IA pode pedir:

- **Acima da faixa**: o app alivia a carga já na primeira medida, em qualquer etapa. Não há tolerância de poucos bpm nem espera para a frequência cardíaca estabilizar. A única espera é a de não empilhar alívios: nos 3 minutos depois de um, outro só sai com 3 bpm ou mais de excesso e a FC sem cair. A FC leva de 2 a 3 minutos para responder, e dois cortes seguidos a derrubam abaixo do alvo.
- **Abaixo da faixa**, num bloco de esforço: o app sobe a carga, desde que a esteira esteja nos alvos há 90 segundos e o BPM não esteja disparando. Essas duas condições valem só para aumentos: subir a carga com a FC ainda respondendo é o que a leva acima do teto.
- **Dentro da faixa e abaixo do teto**, num bloco de esforço com os alvos atingidos há 90 segundos e a FC sem subir (com a cinta, 1 bpm de diferença entre as duas metades do minuto já conta como subida): é o ajuste fino. A até 3 bpm do teto o alvo já foi atingido e nada muda. Mais longe que isso, a carga sobe o que couber deixando 1 bpm de folga até o teto (um quinto da distância, quando ela é grande), nunca um degrau que passaria disso. Nos primeiros 4 minutos de uma carga, 3 bpm ficam reservados para o que a FC ainda sobe sozinha. Nos 2 últimos minutos do último bloco a carga não sobe mais.

Todo ajuste é proporcional à distância. O app converte os bpm em METs pela reta entre carga e frequência cardíaca da pessoa (a FC de repouso e a leitura atual; sem repouso medido, 15 bpm por MET) e anda em degraus de 0,1 km/h e 0,5%. Meio ponto de rampa vale uns 5 bpm, mais que os 3 do alvo; por isso, com rampa, a caminhada usa a velocidade como ajuste fino, de 4,9 a 5,2 km/h, em que cada 0,1 km/h vale pouco mais de 1 bpm. Abaixo de 4,9 km/h a caminhada é plana. Entre duas cargas de custo quase igual vale a mais rápida.

Ao aliviar, o app mira 3 bpm abaixo do teto e faz o menor corte que tira isso, a partir da carga que a esteira mede, que é a que o BPM mostra; nenhum alvo fica acima do que a esteira está medindo, e um alívio nunca sobe velocidade nem rampa. Isso vale sem exceção, para a trava, a regra local, a IA e a decisão do bloco seguinte. Quem não seguiu um corte e continua acima do alvo não leva outro por cima dele: se o alvo já custa menos que o corte pedido a partir da carga medida, ele fica como está (mesmo quando um dos dois, velocidade ou rampa, está abaixo dele na esteira), e o painel diz **ajuste a esteira aos alvos**, e não que a carga está no mínimo. Em 24/11 cada corte partia do alvo já cortado, com a pessoa firme a 5,2 km/h e 2,5%, no alvo da FC, e o alvo desceu de 4,4 km/h plano a 2 e depois a 1 km/h, até o fim da etapa. A corrida perde velocidade até 6 km/h, com a mesma folga de 0,03 MET da caminhada, e a 6 km/h perde rampa, de meio em meio ponto até 0: um corte pequeno a 6 km/h e 1% não manda ninguém andar. Só quando nem 6 km/h plano basta a pessoa passa a andar a 5,2 km/h com a rampa de antes (a do alvo, ou a medida, se for menor), sem parar de 5,3 a 5,9 km/h, e o alívio para aí: a queda real dessa troca é grande, e o que faltar vem na revisão seguinte, já pela caminhada. Essa troca vale só para o bloco em que é feita: os blocos de esforço seguintes herdam no máximo o piso da corrida, 6 km/h com a menor rampa de corrida que esse bloco teve, nunca a caminhada. Sem isso um corte a 6 km/h derrubava o resto de um treino de tiros para a caminhada sem volta (num tiro a carga não sobe, e entre tiros o aumento fica bloqueado depois de um corte da trava). Antes o alvo ia para 5,2 km/h com até 7,5% de rampa, que pela equação custa menos que correr a 6 km/h, mas para quem corre devagar pesa mais (veja a limitação da escada, acima). Quem já baixou a esteira para andar num bloco de corrida é tratado como caminhando. Nenhuma etapa é aliviada abaixo de 3 km/h, nem o bloco de esforço, que antes podia descer a 1 km/h. Com a esteira já abaixo disso, a velocidade fica onde a pessoa a pôs e o corte é na rampa, pelo menos meio ponto; plana, o alvo fica como está e o painel diz **carga já abaixo do piso de 3 km/h**. Um alvo abaixo de 3 km/h vale só para o bloco em que foi dado: nem um alívio nem a decisão entre tiros o passam aos blocos seguintes (antes um tiro terminado a 2,5 km/h levava os seguintes a 2,5 km/h). Ao subir de fora da faixa, mira o meio dela, com no máximo 1 MET por correção (cerca de 2 pontos de rampa) e pelo menos um degrau: a velocidade vai até 5,2 km/h e o resto sobe pela rampa, até os 15% da esteira. Correndo, só a velocidade muda, e a rampa nunca passa de 2%: um alvo antigo de corrida com mais rampa volta a 2% no primeiro ajuste, com a velocidade compensando a diferença. Fora esse caso, um aumento nunca desce velocidade nem rampa.

A carga nunca sobe em etapa leve nem em dia de recuperação, em que a faixa é teto. Também não sobe no meio de um **tiro**, um bloco de esforço de até 5 minutos, nem pela regra local nem pela IA: num tiro a FC ainda está subindo quando ele acaba, e a conta do aumento supõe a FC estabilizada. Num bloco longo é normal o guia pedir mais carga no começo e aliviar mais adiante: a FC sobe aos poucos na mesma carga. Depois de um ajuste, a revisão espera 1 minuto antes de rever a carga de novo; a trava não espera. Só uma redução passa para os blocos seguintes: todo bloco de esforço que ainda vem e custa mais que a carga nova fica com ela. Um aumento vale só para o bloco em que foi feito; num treino de tiros a FC parte de mais alto a cada tiro. Cada ajuste fica no registro do treino com a carga de antes, a de depois e quem decidiu (a trava, a IA, o app, na recuperação a decisão do bloco seguinte ou a própria pessoa, abaixo).

Num bloco de esforço que não seja tiro, com a pessoa na lona, se a esteira fica 2 minutos seguidos numa mesma carga mais pesada que o alvo (fora da tolerância de alvo atingido) e, nesse tempo, há leitura de BPM e nem o BPM do momento nem a mediana do último minuto passam do teto, essa carga vira o alvo da etapa, nos degraus de 0,1 km/h e 0,5% (entre 5,2 e 6 km/h vale 5,2 km/h com a mesma rampa; correndo, a rampa vai até 2%; não há adoção que troque a modalidade do alvo, de caminhada para corrida ou o contrário, porque as duas equações não se comparam bem para quem corre devagar). No registro é "adotar carga", decidido pela "pessoa", e essa carga não entra no piso da corrida que os blocos seguintes herdam depois de um alívio. Vale também no bloco de um dia de recuperação, em que o app nunca sobe a carga: ali a faixa é teto, e quem anda mais depressa que o alvo sem passar dela está no treino certo. Em 02/12 o alvo ficou em 3 km/h os 35 minutos do bloco, com a pessoa a 4,5 km/h e a esteira "fora dos alvos" até o fim. Uma parada ou pausa da lona recomeça a contagem. O aviso de ajuste não toca (a carga foi escolha da pessoa), a mudança vale só para a etapa em curso, como um aumento, e o tempo na carga conta desde que a pessoa chegou a ela: com a esteira de novo nos alvos, as regras de sempre, inclusive o aumento, voltam a valer. Quando a carga medida não é um alvo válido (5,6 km/h, que vira 5,2; 3% de rampa correndo, que vira 2%), a esteira fica fora do alvo novo, e os aumentos esperam a pessoa ir até ele. Sem leitura de BPM a conta recomeça (com o sensor de mão, entre as pegadas): na prática a adoção é só com a cinta. A adoção não conta como aumento nos resumos: o app não subiu nada, e os patamares da sessão já mostram a carga feita. Sem isso, quem não segue um corte fica com a esteira fora dos alvos até o fim da etapa, e a carga não sobe mais.

#### Fora da lona e cadência caindo

Com a cadência da X2 Pro, o app sabe quando a pessoa sai da lona (para pegar água, a toalha ou o celular) com ela andando. Num bloco de esforço a 5 km/h ou mais, depois de a cadência ter passado de zero na etapa, 10 segundos com a cadência medida em zero viram **fora da lona**, até a cadência voltar. Nesse tempo, e por mais 1 minuto depois da volta (a revisão olha o último minuto de leituras), a carga não sobe, nem pela regra local, nem pela IA, nem pela decisão do bloco seguinte; a trava e as reduções continuam valendo. As leituras de BPM fora da lona não entram nas contas da etapa, nos batimentos minuto a minuto nem nos totais do treino: o BPM baixo de quem está parado ao lado da lona puxaria para cima a carga do próximo plano. Nesses segundos as kcal contam o gasto de quem está em pé (o repouso e o 0,19 W/kg da equação de caminhada), e não o da carga da lona. Esses segundos ficam marcados na trilha do treino. Cadência sem valor (consulta atrasada, download da cinta em curso, app em segundo plano) nunca conta como zero.

Num bloco de esforço, se a cadência média dos últimos 30 segundos cai 8% ou mais abaixo da do primeiro minuto do bloco, na mesma velocidade, o painel mostra uma vez por bloco **Cadência caindo: passos mais curtos e rápidos**: passos mais longos e lentos são o começo da fadiga. Depois de um corte de velocidade a cadência cai sozinha, e a comparação não vale.

#### Treinos de tiros

Num tiro a carga não sobe no meio, e a FC ainda sobe quando ele acaba: o que cada tiro mostra só serve para o seguinte. Em 22/11, no VO₂máx de 4 tiros (161 a 170 BPM), os tiros terminaram em 161 (6,0 km/h), 170 (de 6,0 para 6,6 no meio), 178 (6,6) e 172 (6,1): o 4º, quase na carga do 1º, terminou 11 bpm acima. Por isso, com a cinta (pelo menos 10 leituras dela nos últimos 20 segundos do tiro), aos 15 segundos de cada recuperação que antecede outro tiro o app decide a carga do seguinte:

- a referência é a carga em que o tiro terminou (a medida nos últimos 20 segundos, mesmo que a pessoa não tenha seguido um corte) e o BPM do fim;
- a previsão para o fim do próximo tiro na mesma carga é esse BPM mais o **acúmulo**: a média das diferenças de fim dos dois pares mais recentes de tiros seguidos da sessão (o acúmulo perde força ao longo da série, e a média de todos carregaria os saltos do começo), descontado pela reta de bpm por MET o que a mudança de carga entre eles explica. Antes de haver dois tiros vale 2 bpm, ou 5 quando a recuperação planejada tem menos de 2 minutos (a pausa curta não deixa o coração baixar); nunca negativo. Só entram pares de tiros da mesma modalidade pela velocidade medida no fim deles (os dois andando ou os dois correndo; quem não seguiu um corte e continuou correndo conta como correndo): entre as duas equações a diferença de METs não diz o esforço real, e viraria um acúmulo falso de até 15 bpm;
- previsão acima de teto − 1: a carga do próximo tiro, e dos seguintes que custam mais, desce o bastante para a previsão voltar a teto − 3, até 1 MET, mas um tiro de corrida não desce abaixo do piso da corrida, 6 km/h plano (o que faltar fica para a trava, dentro dele);
- para subir vale a previsão do fim do **último** tiro, e não só do próximo (uma carga que cabe no próximo pode passar do teto três tiros depois). Com a recuperação planejada de 2 minutos ou mais é o BPM do fim mais o acúmulo vezes os tiros que faltam: a reta superestima, o que só deixa o aumento mais raro. Com a pausa curta o acúmulo perde força, e cada tiro acrescenta 0,7 do que o anterior acrescentou: a soma nunca passa de 3,3 vezes o acúmulo de um tiro para o seguinte. No VO₂máx de 01/12 (8 × 2 min, faixa de 166 a 175) os três primeiros tiros, a 8% de rampa, terminaram em 143, 148 e 148 BPM; pela reta, 143 + 5 × 7 = 178 já passava do teto, a carga só subiu no 4º tiro (9,5%, com fins de 164, 164, 168 e 168) e de novo no 8º (10%, 173), e só uns 76 segundos dos 16 minutos de esforço ficaram na faixa. Com o acúmulo perdendo força a previsão depois do 1º tiro é 143 + 15 = 158, e o 2º já sai a 10%. Com essa previsão mais de 3 bpm abaixo do teto, nada acima do teto no tiro nem no começo da recuperação (a FC ainda sobe depois do fim), pela leitura da cinta ou pelo BPM do momento da trava, sem corte da trava em nenhum tiro da sessão e com a pessoa na lona: a carga do próximo tiro, e só dele, sobe o que couber com a folga do ajuste fino (1 bpm, ou um quinto da distância), até 1 MET acima da carga planejada dele;
- entre os dois, a carga do fim se repete: um próximo tiro mais pesado que ela desce a ela, e um mais leve sobe a ela, só ele, com as mesmas condições e o mesmo limite do aumento (sem isso, um aumento que deu certo voltaria sem aviso à carga do plano no tiro seguinte). No registro esse ajuste é "manter carga": não conta como aumento nem como redução. Um corte nunca sobe a carga do próximo tiro, mesmo quando a pessoa terminou acima do alvo dele;
- depois de um alívio a menos de 3 minutos do fim do tiro, o BPM do fim ainda responde ao corte: a decisão tira só o excesso sobre o teto, até meio MET, e a carga não sobe. Como a conta parte da carga em que o tiro terminou, a redução que o próximo já herdou não é somada de novo. Se o tiro terminou andando porque um alívio nele tirou a pessoa da corrida, o próximo já começa no piso da corrida, e a decisão não reduz de novo a partir da caminhada (o veredito e a previsão continuam no painel).

Num **bloco longo** (mais de 5 minutos, como os de 8 minutos do limiar) a carga é acertada dentro do bloco: as revisões sobem, a trava corta, e a carga que a pessoa mantém vira o alvo. Por isso, se ele termina, com a pessoa na lona, numa carga que não passa do alvo dele, o bloco seguinte parte dessa carga, e não da do plano, mesmo com leitura acima do teto no bloco ou corte da trava na sessão, e sem o limite de 1 MET acima do plano (cada aumento dentro do bloco já teve esse limite, e o fim dele foi medido nela). Se a previsão pede corte, ela passa já aliviada; com leitura acima do teto no bloco, a previsão conta com pelo menos o acúmulo padrão; e, se o app ou a IA subiram a carga a menos de 4 minutos do fim, a decisão não sobe mais por esse BPM, que ainda subia. No registro é "manter carga". A carga que a pessoa manteve acima do alvo sem o app adotar não passa. Em 27/11, num limiar planejado a 4% de rampa, a IA levou o 1º bloco a 8%, a trava o baixou a 7% e ele terminou em 161 BPM, no teto; como a trava tinha agido, o 2º e o 3º blocos voltaram aos 4% do plano, e foi a pessoa que subiu a rampa a 7% e 8% por conta própria. Com a regra, o 2º bloco parte de 7% e o 3º, de 7,5%.

O painel diz o resultado (**Próximo tiro: 6,2 km/h**), e o ajuste fica no registro do treino, decidido pelo "bloco". Ele não conta como redução forçada. Um bloco de menos de 1 minuto não decide o seguinte: nos últimos 20 segundos dele a lona ainda pode estar acelerando. Com os mesmos fins de 22/11 (161, 170 e 178), mas cada tiro na carga que a decisão anterior deu: depois do 1º tiro a previsão para o próximo é 163, mas a do último é 161 + 2 × 3 = 167, que já não está 3 abaixo do teto, e a carga fica em 6,0 km/h; com o 2º terminando em 170 na mesma carga, o acúmulo é de 9 bpm e a previsão de 179: o corte de 1 MET não cabe na corrida, e os tiros 3 e 4 ficam no piso dela, 6,0 km/h com 0%, com o resto para a trava. É uma conta com os fins daquele dia; com cargas diferentes os fins também seriam outros.

A recuperação que antecede outro tiro também segue o coração, com leitura recente da cinta: ela termina quando o BPM do momento cai a 65% da FC máxima em uso, com no mínimo 2 e no máximo 5 minutos. Uma recuperação planejada com menos de 2 minutos (a pausa de 1 minuto dos tiros de 2 minutos) fica no tempo do plano: ali o coração não deve chegar a baixar, e esperar os 65% desfaria o formato. A duração do treino não muda: a volta à calma paga a diferença e nunca fica abaixo de 3 minutos, e o tempo que ela pode emprestar (a duração dela menos 3 minutos) é dividido pelas recuperações que ainda faltam, para a primeira não gastar tudo. Sem leitura vale o tempo do plano; uma lacuna de poucos segundos da cinta não conta (a última leitura vale por mais 5 amostras). O painel avisa quando a recuperação termina mais cedo ou é alongada. O pedido de batimentos de 3 em 3 minutos segue o relógio do treino, que não muda.

### Diagnóstico da IA

Em **Meu perfil → Diagnóstico da IA** ficam o diário das 600 últimas chamadas (o que foi enviado, o que voltou e quanto demorou; a revisão da carga faz até umas 90 por treino, e só quando há o que decidir), que pode ser compartilhado, e um conjunto de cenários fixos que mede o acerto da IA no plano e na avaliação com a sua chave. Uma rodada completa leva vários minutos e custa centavos de dólar. Pelo adb:

```bash
adb shell am start -a android.intent.action.VIEW -d 'gymburn://diagnostico?rodar=1' com.gymburn.app
adb logcat -s ReactNativeJS | grep gymburn-diag
```

## Como usar na academia

1. **Coloque o painel da esteira no modo APP.** Na Matrix T600X, segure a tecla Bluetooth do painel
   por cerca de 5 segundos, até ele entrar nesse modo. Sem isso a esteira não se anuncia para o
   celular.
2. **Abra o Gym Burn.** Ele começa a procurar sozinho e pede a permissão de Bluetooth ("Dispositivos
   por perto" no Android 12 ou mais novo; Localização no Android 11 ou anterior, por exigência do
   sistema).
3. **Toque no nome da sua esteira.** Numa academia com várias iguais, esse toque é a confirmação de
   qual é a sua — o sinal sozinho não garante.
4. **Use o painel para tudo.** Ajuste velocidade e inclinação por ele, e apoie o celular num lugar
   seguro. O app só acompanha.

Se você usa cinta de batimentos, vista-a antes de abrir o app: ela conecta sozinha enquanto a
esteira é procurada, e o atalho **Cinta** da tela inicial passa a mostrar a leitura.

Não é preciso parear pela tela de Bluetooth do sistema: a esteira é um periférico BLE e o app
conecta direto. A tela de conexão também traz um cartão com esses três passos.

O app mantém a tela acesa enquanto acompanha o treino, para o celular não apagar no meio da série.

### Modo demonstração

Sem esteira por perto, dá para ver o cockpit funcionando: na tela de conexão, faça um **toque longo
na marca GYM BURN**. O app conecta numa esteira simulada, que fala FTMS em bytes como a de verdade,
e o restante da interface se comporta igual.

Com uma cinta pareada, a demonstração também usa os batimentos dela, no lugar dos simulados: o
Bluetooth de verdade é ligado para procurá-la.

## Por que o app não controla a esteira

- O FTMS tem um campo chamado **Target Setting Features** (`0x2ACC`) em que o equipamento declara o
  que **aceita como alvo de controle**. Na T600X esse campo vale `0x10`, isto é, apenas frequência
  cardíaca: a esteira declara explicitamente que **não aceita alvo de velocidade nem de
  inclinação** por esse perfil. Mandar comandos seria contrariar o que o próprio equipamento
  informa.
- **Quem controla a máquina é o painel.** Velocidade, inclinação, iniciar, pausar e parar são feitos
  pelos botões do console, e a parada real é o **Emergency Stop** (o botão vermelho) e a **chave de
  segurança** presa nele.
- **Segurança.** Um app que só lê não tem como ligar a lona, mudar a velocidade ou disparar um
  comando por engano; se a conexão cair, a esteira continua exatamente como estava. O app também não
  substitui nenhuma proteção do painel.
- Por isso o app **não escreve** na esteira: ele apenas habilita notificações das características
  de dados. O que a tela mostra a respeito de eventos do console é o que o painel fez, não o que o
  app mandou. A escrita que existe é só para a cinta XOSS X2 Pro, e um teste falha se algo em
  `src/treadmill` passar a usá-la.

## Instalação e uso

Requisitos:

- Node.js compatível com o Expo SDK 58 (as versões aceitas estão em `engines` do pacote `expo`:
  `^22.13.0`, `^24.3.0`, `^26.0.0` ou `>=27`);
- JDK 17 ou 21;
- Android SDK instalado, com `ANDROID_HOME` definido;
- um celular Android de verdade com depuração USB. **O emulador não alcança o rádio Bluetooth** —
  ele serve só para o modo demonstração;
- iOS exige macOS e Xcode e não foi compilado nem testado.

O Expo Go não serve: a biblioteca de Bluetooth (`react-native-ble-manager`) tem código nativo, então
é preciso um build próprio.

```bash
npm install
npm run android
```

`npm run android` é `expo run:android`: gera a pasta `android/` por prebuild, compila, instala no
celular conectado e abre o Metro.

Para usar na academia sem o computador, faça um build que embute o JavaScript:

```bash
npx expo run:android --variant release
```

Depois de mudar `app.json` (plugins, permissões, pacote `com.gymburn.app`), regenere a pasta nativa:

```bash
npx expo prebuild --clean -p android
```

As pastas `android/` e `ios/` são geradas e estão no `.gitignore`; não edite à mão.

## Arquitetura

A interface só lê um snapshot imutável da sessão e chama ações. A sessão cuida de busca, conexão,
descoberta do GATT e leitura das notificações, e depende apenas do contrato `BleTransport` — por
isso o rádio real e a esteira simulada são intercambiáveis. O codec FTMS é código puro, sem React e
sem Bluetooth.

A cinta de batimentos tem a sua própria sessão (`src/heart/strap-session.ts`), no mesmo contrato
`BleTransport` e no mesmo rádio: as duas buscas dividem uma única busca nativa. A sessão da esteira
pergunta à da cinta, a cada pacote, se há leitura recente; se há, é ela que entra nas métricas e
nas amostras, marcada com a origem, com os RR que chegaram desde a amostra anterior e a cadência da
X2 Pro. O resto do app (guia, ajuste da carga, registro do treino) lê os batimentos das amostras;
só o ajuste da carga olha a origem, para saber quantas leituras valem e se há leitura do momento
para a trava.

O contrato é de leitura; a escrita é uma capacidade à parte (`BleConnection.writer`), que só o
cliente da XOSS (`src/heart/xoss/client.ts`) usa. As escritas vão uma por vez e com até 20 bytes, e
nenhuma etapa confia na promise da escrita: o que confirma é a resposta da cinta, com prazo próprio.
A sessão de treino declara à da cinta o que quer (`StrapWishes`: o treino em curso, o perfil e os
FIT a baixar), e a da cinta reconcilia. A trilha por segundo do treino (`src/workouts/track.ts`)
fica na tabela `tracks`, um pedaço por minuto de relógio, gravada no checkpoint de 10 segundos e
lida só sob demanda.

```
telas e componentes (src/screens, src/components)
        │  snapshot imutável / ações
        ▼
sessão (src/treadmill/treadmill-session.ts)
        │  contrato BleTransport (src/ble/transport.ts)
        ▼
rádio react-native-ble-manager  │  esteira simulada (src/simulator)
        │
        ▼
esteira Matrix T600X  ── codec FTMS puro em src/ftms
```

| Pasta | Papel |
| --- | --- |
| `src/app` | rotas do Expo Router; a rota principal mostra a conexão ou o cockpit conforme a fase da sessão |
| `src/screens` | tela de conexão e tela do cockpit |
| `src/components` | primitivas visuais e blocos do cockpit (cartões, métricas, zona de batimentos, avisos), seletor segmentado e gráfico no tempo da evolução |
| `src/treadmill` | sessão (estado, busca, conexão, leitura), contrato de tipos, contexto React e constantes da T600X |
| `src/heart` | cinta de batimentos: codec do Heart Rate Measurement com RR, filtro e contas dos RR, sessão (pareamento, busca, conexão, leitura, reconciliação com a X2 Pro) e contexto React |
| `src/heart/xoss` | canal proprietário da XOSS X2 Pro: quadros, YMODEM, FIT, perfil e o cliente |
| `src/ftms` | codec puro do FTMS: bytes, Treadmill Data, Machine Status, Training Status, Device Information, Feature e faixas |
| `src/ble` | contrato `BleTransport`, implementação com `react-native-ble-manager` e permissões do Android |
| `src/simulator` | esteira simulada que fala FTMS em bytes; usada no modo demonstração e nos testes |
| `src/workouts` | treinos guiados: plano e etapas, sessão de treino, regras de carga, frequência cardíaca, condição aeróbica (`fitness.ts`), registro de peso e períodos da evolução (`evolution.ts`), prompts e chamadas à DeepSeek, cenários de diagnóstico e banco SQLite |
| `src/hooks` | tema e relógio de interface |
| `src/utils` | formatação de números e textos em português do Brasil e escala do eixo dos gráficos |
| `src/constants` | tokens de tema: cores, tipografia, espaçamento |

`src/app-services.ts` cria o transporte e as duas sessões, que vivem durante toda a execução do app.

## Testes

```bash
npm test
npm run typecheck
npm run lint
```

A suíte cobre o codec do FTMS (bytes, Treadmill Data, Device Information, Feature e faixas), as
permissões de Bluetooth do Android, a esteira simulada e a sessão de ponta a ponta com um transporte
falso. Nenhum teste toca o rádio de verdade: a esteira simulada fala os mesmos bytes do FTMS, e o
modo demonstração exercita exatamente o mesmo caminho da esteira real. A cinta de batimentos é
coberta do mesmo jeito: o codec, a sessão com um transporte falso (pareamento, queda do link, nova
busca) e a troca entre a leitura da cinta e a da esteira. O canal da X2 Pro é coberto por uma cinta
falsa (`src/heart/xoss/__fakes__`) que responde aos quadros e manda e recebe arquivos por YMODEM em
pedaços de 20 bytes, com falhas injetadas (resposta que não vem, CRC ruim, bloco zero repetido, ACK
perdido, queda no meio, fila presa); o decodificador FIT lê o arquivo real de 79 s baixado da cinta.

Nos treinos guiados, a suíte cobre o plano, a sessão, as regras de carga, a frequência cardíaca (com
o repouso medido parado e a prontidão do dia, em `src/workouts/rest.ts`), os textos das telas que
saem de `src/workouts/briefing.ts`, a condição aeróbica (a conta do VO₂máx, a nota pela tabela, os pontos aproximados e o número em destaque), o registro de peso (a semente pelos treinos, a pesagem do dia e o que é apagado com os dados) e a montagem e validação dos prompts, sem chamar a DeepSeek. A qualidade das respostas da IA é medida à
parte, no aparelho, pelos cenários de **Diagnóstico da IA**.

## Limitações conhecidas do firmware

- **Escala da inclinação.** O firmware usa o campo de 0,1 % da especificação para um contador
  interno cuja escala real é `raw × 0,015` — 6,667× maior que a leitura da especificação. O app
  corrige o valor para exibir o mesmo percentual do painel.
- **Frequência cardíaca 0 = sem contato.** O firmware manda 0 quando ninguém está segurando as
  alças com sensor; o app mostra `—` em vez de 0 bpm.
- **Campos declarados que nunca chegam.** A esteira anuncia recursos que não implementa: velocidade
  média, ritmo, tempo restante, ganho de elevação, força e potência. O app exibe `—` nesses lugares
  e avisa na seção de detalhes que o modelo não envia esses campos. O ângulo de rampa chega fixo em
  0,5° e não acompanha a inclinação.
- **Training Status "pegajoso".** O estado de treino pode continuar dizendo "pós-treino" com a
  pessoa andando. O app não usa esse campo para saber se a lona anda — a velocidade medida no
  Treadmill Data é a fonte de verdade.
- **Faixa de inclinação declarada é template.** A faixa de 0–50 % com passo de 3 % anunciada pelo
  FTMS é constante de firmware, não a faixa mecânica da máquina; o app não a usa como faixa real.
- **Identidade do módulo.** O Device Information identifica o módulo de comunicação BLE, não o
  console, e o Model Number vem `000000` (valor de preenchimento). O nome anunciado da esteira é a
  melhor pista de qual equipamento é.

## Licença

MIT. Veja [`LICENSE`](LICENSE).
