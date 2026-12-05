#!/usr/bin/env node
/**
 * Gera a página pública do Selo Hotel Transparente.
 *
 * POR QUE UM GERADOR, E NÃO UM HTML SOLTO
 * Menu e rodapé são extraídos de parceiros.html a cada geração, igual ao
 * gerar-vitrine.mjs.  Assim, mexer no menu do site muda esta página junto —
 * sem dois lugares para manter em sintonia.  Um HTML solto envelhece calado.
 *
 * POR QUE NÃO TEM RANKING AQUI
 * De propósito.  Publicar a pontuação de um hotel que não se inscreveu em
 * competição nenhuma é diferente de publicar o perfil que ele pediu para
 * publicar.  O ranking ao vivo entra quando a 1ª edição abrir (05/01/2027) e
 * os hotéis entrarem sabendo que estão competindo.
 *
 * As regras aqui refletem docs/premio-transparencia.md do repositório do app.
 * Mudou lá, muda aqui.
 *
 * USO
 *   node tools/gerar-premio.mjs
 *   node tools/gerar-premio.mjs --dry-run
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://meupethoje.com.br';
const DRY = process.argv.includes('--dry-run');

// Enquanto a revisão jurídica da promoção não sair, a página fica no ar mas
// fora dos buscadores: dá para mandar o link a quem interessa sem que isso
// conte como anúncio público.  Liberar é rodar com --indexar.
const INDEXAR = process.argv.includes('--indexar');
const ROBOTS = INDEXAR
  ? '<meta name="robots" content="index, follow" />'
  : '<meta name="robots" content="noindex, nofollow" />';

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

// ---------------------------------------------------------------------------
// menu e rodapé, extraídos de uma página existente
// ---------------------------------------------------------------------------

function pegarChrome() {
  const fonte = readFileSync(join(RAIZ, 'parceiros.html'), 'utf8');
  const iniTopo = fonte.indexOf('<svg width="0"');
  const fimTopo = fonte.indexOf('</nav>', fonte.indexOf('<nav class="drawer"'));
  const iniBase = fonte.indexOf('<footer class="ft">');
  const fimBase = fonte.indexOf('</body>');
  const iniAtivos = fonte.indexOf('<link rel="icon"');
  const linhaCss = fonte.indexOf('\n', fonte.indexOf('/assets/css/site.css'));

  if (iniTopo < 0 || fimTopo < 0 || iniBase < 0 || fimBase < 0 || iniAtivos < 0 || linhaCss < 0) {
    throw new Error(
      'Não achei menu, rodapé ou os links de estilo em parceiros.html. A estrutura ' +
      'do site mudou — ajuste pegarChrome() antes de gerar, para a página não sair ' +
      'sem navegação.',
    );
  }
  return {
    topo: fonte.slice(iniTopo, fimTopo + '</nav>'.length),
    base: fonte.slice(iniBase, fimBase),
    ativos: fonte.slice(iniAtivos, linhaCss).trim(),
  };
}

// ---------------------------------------------------------------------------
// conteúdo
// ---------------------------------------------------------------------------

const CRITERIOS = [
  ['50', 'Registros por pet, por dia', 'Quanta informação o tutor recebe, já dividido pelo tamanho do hotel. Há um teto: publicar demais não soma mais pontos.'],
  ['25', 'Regularidade', 'Em quantos dos dias possíveis o hotel publicou. Todo dia vale mais que tudo num dia só.'],
  ['15', 'Atualizações com foto', 'Foto é o que o tutor mais quer ver.'],
  ['10', 'Tutores conectados', 'De nada adianta publicar se o tutor não está no app para receber.'],
];

const ELEGIBILIDADE = [
  ['14 dias', 'de uso, contados do primeiro registro'],
  ['3 pets', 'cadastrados'],
  ['10 registros', 'no período'],
  ['7 dias', 'distintos com publicação'],
];

const DATAS = [
  ['05/01/2027', 'Abertura da 1ª edição'],
  ['05/02/2027', 'Prazo final para entrar e concorrer'],
  ['05/03/2027', 'Encerramento da apuração'],
  ['Março/2027', 'Divulgação do vencedor'],
];

const corpo = `
<section class="vt-hero">
  <p class="vt-eyebrow">1ª edição · 2027</p>
  <h1>Selo Hotel Transparente</h1>
  <p class="vt-sub">
    Um reconhecimento aos hotéis e creches pet que mais mantêm os tutores
    informados durante a hospedagem. Participar é gratuito.
  </p>
</section>

<section class="pr-bloco">
  <h2>O que o selo diz — e o que não diz</h2>
  <p class="pr-destaque">
    <b>Diz</b> que o estabelecimento informa bem os tutores.<br />
    <b>Não diz</b> que ele cuida melhor dos animais.
  </p>
  <p>
    Essa diferença não é detalhe de redação. O Meu Pet Hoje consegue medir, com
    precisão, quanta informação chega ao tutor durante a hospedagem — e não tem
    como avaliar a qualidade do cuidado com o animal. O selo reconhece o que
    pode ser medido, e nada além disso.
  </p>
</section>

<section class="pr-bloco">
  <h2>Como a nota é calculada</h2>
  <p>
    Pontuação de 0 a 100, apurada automaticamente a partir do uso do aplicativo.
    Não há júri, não há votação, não há critério subjetivo.
  </p>
  <ul class="pr-criterios">
    ${CRITERIOS.map(
      ([peso, nome, texto]) => `
    <li>
      <span class="pr-peso">${esc(peso)}</span>
      <div>
        <b>${esc(nome)}</b>
        <p>${esc(texto)}</p>
      </div>
    </li>`,
    ).join('')}
  </ul>
  <p class="pr-nota">
    A nota é normalizada pelo número de pets: um hotel com 5 hospedados compete
    em igualdade com um de 40.
  </p>
</section>

<section class="pr-bloco">
  <h2>Quem pode concorrer</h2>
  <p>
    Qualquer hotel ou creche pet com conta ativa no Meu Pet Hoje. Não é preciso
    se inscrever: usar o app já coloca o estabelecimento na apuração. Para
    concorrer ao selo, basta atingir os mínimos abaixo até o encerramento.
  </p>
  <ul class="pr-reqs">
    ${ELEGIBILIDADE.map(
      ([valor, texto]) => `<li><b>${esc(valor)}</b> ${esc(texto)}</li>`,
    ).join('')}
  </ul>
  <p class="pr-nota">
    Os mínimos existem para o prêmio não virar sorte de calendário. Sem eles,
    um estabelecimento que publicou três vezes numa única tarde ficaria à frente
    de outro com quase cem registros ao longo do mês — e quem criou a conta na
    véspera apareceria com 100% de regularidade.
  </p>
</section>

<section class="pr-bloco">
  <h2>A janela que conta</h2>
  <p>
    Vale o <b>melhor período de 30 dias consecutivos</b> de cada participante
    dentro da edição. Quem entra em fevereiro ainda pode vencer; quem se dedicou
    em janeiro não perde o esforço; e ninguém consegue dormir no meio do
    caminho, porque o concorrente pode fazer o melhor mês dele a qualquer
    momento.
  </p>
</section>

<section class="pr-bloco">
  <h2>Datas</h2>
  <ul class="pr-datas">
    ${DATAS.map(
      ([quando, oque]) => `<li><b>${esc(quando)}</b><span>${esc(oque)}</span></li>`,
    ).join('')}
  </ul>
  <p class="pr-nota">
    O prazo de entrada existe porque a elegibilidade exige 14 dias de uso: quem
    criar conta depois dele não teria como competir.
  </p>
</section>

<section class="pr-bloco">
  <h2>O prêmio</h2>
  <ul class="pr-premio">
    <li>Selo digital <b>Hotel Transparente</b>, para usar nas redes, no site e no balcão</li>
    <li><b>12 meses</b> de assinatura sem custo</li>
    <li>Destaque na lista de hotéis parceiros</li>
    <li>Um vídeo de divulgação gravado no estabelecimento</li>
  </ul>
  <p class="pr-nota">
    Nada é conversível em dinheiro, e a primeira edição não tem prêmio em
    dinheiro. O motivo é simples: a pontuação vem de registros que o próprio
    estabelecimento cria. Com prêmio em serviço, ninguém se dá ao trabalho de
    inflar — e um ranking que dá para fraudar não vale nada para quem ganha.
  </p>
</section>

<section class="pr-bloco">
  <h2>Transparência da apuração</h2>
  <ul class="pr-lista">
    <li>Critérios e pesos são públicos antes do início — estão nesta página</li>
    <li>O ranking fica público durante a edição, a partir da abertura</li>
    <li>Qualquer participante pode pedir o detalhamento da própria pontuação</li>
    <li>Mudanças de regra, se necessárias, só valem para a edição seguinte</li>
  </ul>
</section>

<section class="pr-cta">
  <h2>Quer participar?</h2>
  <p>É gratuito e automático: comece a usar o Meu Pet Hoje e seu hotel entra na apuração.</p>
  <a class="pr-botao" href="/parceiros.html">Conhecer o Meu Pet Hoje</a>
</section>
`;

const chrome = pegarChrome();
const url = `${SITE}/premio/`;
const titulo = 'Selo Hotel Transparente — 1ª edição | Meu Pet Hoje';
const descricao =
  'Reconhecimento aos hotéis e creches pet que mais mantêm os tutores informados. ' +
  'Critérios, datas e como participar da 1ª edição.';

const html = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(titulo)}</title>
<meta name="description" content="${esc(descricao)}" />
<link rel="canonical" href="${esc(url)}" />
${ROBOTS}
<meta name="theme-color" content="#FF6040" />
<meta property="og:type" content="website" />
<meta property="og:locale" content="pt_BR" />
<meta property="og:site_name" content="Meu Pet Hoje" />
<meta property="og:title" content="${esc(titulo)}" />
<meta property="og:description" content="${esc(descricao)}" />
<meta property="og:url" content="${esc(url)}" />
<meta property="og:image" content="${SITE}/assets/img/og-image.jpg" />
<meta name="twitter:card" content="summary_large_image" />
${chrome.ativos}
<link rel="stylesheet" href="/assets/css/vitrine.css?v=3" />
<link rel="stylesheet" href="/assets/css/premio.css?v=1" />
</head>
<body>
${chrome.topo}
<main id="conteudo" class="pr-main">
${corpo}
</main>
${chrome.base}
</body>
</html>
`;

const destino = join(RAIZ, 'premio', 'index.html');
if (DRY) {
  console.log(`[seco] escreveria premio/index.html (${Buffer.byteLength(html)} bytes)`);
} else {
  mkdirSync(dirname(destino), { recursive: true });
  writeFileSync(destino, html, 'utf8');
  console.log('escrito premio/index.html');
}
