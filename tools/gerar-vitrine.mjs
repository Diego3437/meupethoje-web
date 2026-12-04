#!/usr/bin/env node
/**
 * Gera as páginas públicas da vitrine de hotéis.
 *
 * COMO FUNCIONA
 * Lê a visão vitrine_hoteis do Supabase — que só entrega hotéis APROVADOS e só
 * os campos que o hotel concordou em publicar — e escreve HTML pronto no disco.
 *
 * POR QUE HTML PRONTO, E NÃO BUSCA NO NAVEGADOR
 * A vitrine existe para ser achada no Google. Se a página chegasse vazia e
 * preenchesse depois por JavaScript, o robô receberia uma casca sem conteúdo.
 * Gerando o HTML, o Google recebe nome, cidade, descrição e serviços já no
 * primeiro byte.
 *
 * MENU E RODAPÉ
 * São extraídos de parceiros.html em cada geração, em vez de copiados aqui.
 * Assim, mexer no menu do site muda a vitrine junto — sem dois lugares para
 * manter em sintonia.
 *
 * SE NÃO HOUVER NENHUM HOTEL APROVADO
 * A vitrine sai do ar inteira: as páginas de hoteis/ são apagadas e somem do
 * sitemap.  Uma busca que devolve zero resultados vende contra o produto, e
 * página vazia indexada é pior que página inexistente.
 *
 * HOTEL SUSPENSO
 * Cada geração reconstrói a vitrine inteira e apaga as páginas que não foram
 * geradas de novo.  Suspender um hotel no banco tira a página dele do ar na
 * próxima rodada.
 *
 * MUITOS HOTÉIS
 * /hoteis/ mostra busca por cidade, estados, maiores cidades e os mais
 * recentes — nunca a lista inteira.  Cada estado tem /hoteis/estado/uf/, e a
 * página da cidade tem filtro por serviço, busca por nome e "mostrar mais".
 *
 * USO
 *   node tools/gerar-vitrine.mjs            # gera
 *   node tools/gerar-vitrine.mjs --dry-run  # mostra o que faria, sem escrever
 *   node tools/gerar-vitrine.mjs --dados=x.json --saida=/tmp/previa  # prévia
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://meupethoje.com.br';
const WHATS_PRODUTO = '13129897348'; // contato do Meu Pet Hoje, não do hotel

// A chave publicável é pública por natureza — vai no bundle do app.  A proteção
// não está em esconder a chave, está na visão: ela só expõe hotéis aprovados e
// só os campos consentidos.
const SUPABASE_URL = process.env.SUPABASE_URL
  ?? 'https://dvgntkyhrjfrvnbkghhf.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY
  ?? 'sb_publishable_aOO9KJl7KL2e0feXlFjlHA_RK8S-YOx';

const DRY = process.argv.includes('--dry-run');

// Modo amostra: inventa hotéis para conferir o desenho das páginas sem tocar
// no banco e sem publicar nada.  Escreve numa pasta separada.
const AMOSTRA = process.argv.includes('--amostra');
const SAIDA_ALT = (process.argv.find((a) => a.startsWith('--saida=')) ?? '').slice(8);
// Prévia com dados de um arquivo JSON (mesmo formato da visão vitrine_hoteis).
const DADOS = (process.argv.find((a) => a.startsWith('--dados=')) ?? '').slice(8);

const HOTEIS_AMOSTRA = [
  {
    id: '1', slug: 'hotel-patas-felizes', cidade_slug: 'campinas',
    nome: 'Hotel Patas Felizes', logo: null,
    cidade: 'Campinas', estado: 'SP',
    descricao: 'Hospedagem com área externa gramada, acompanhamento 24 horas e fotos do seu pet todos os dias. Somos um time pequeno e cuidamos de poucos pets por vez, justamente para conhecer cada um pelo nome.',
    servicos: ['Hospedagem', 'Creche (daycare)', 'Banho e tosa', 'Monitoramento 24h', 'Aceita gatos'],
    fotos: [], whatsapp: '5519999998888', publicado_em: '2026-11-01T12:00:00Z',
  },
  {
    id: '2', slug: 'casa-do-bidu', cidade_slug: 'campinas',
    nome: 'Casa do Bidu', logo: null,
    cidade: 'Campinas', estado: 'SP',
    descricao: 'Creche e hospedagem em casa adaptada, sem canis. Os pets ficam soltos em ambiente climatizado e saem para passear duas vezes por dia.',
    servicos: ['Hospedagem', 'Passeios', 'Leva e traz'],
    fotos: [], whatsapp: '5519977776666', publicado_em: '2026-11-01T12:00:00Z',
  },
  {
    id: '3', slug: 'pousada-au-au', cidade_slug: 'sao-paulo',
    nome: 'Pousada Au Au', logo: null,
    cidade: 'São Paulo', estado: 'SP',
    descricao: 'Hospedagem com acompanhamento veterinário na casa e piscina para os dias quentes.',
    servicos: ['Hospedagem', 'Acompanhamento veterinário', 'Aceita porte grande'],
    fotos: [], whatsapp: '5511955554444', publicado_em: '2026-11-01T12:00:00Z',
  },
];

// ---------------------------------------------------------------------------
// utilidades
// ---------------------------------------------------------------------------

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Texto para atributo de meta: uma linha, sem quebras, cortado com elegância. */
function resumo(txt, max = 155) {
  const t = String(txt ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const corte = t.slice(0, max);
  const ultimoEspaco = corte.lastIndexOf(' ');
  return (ultimoEspaco > max * 0.6 ? corte.slice(0, ultimoEspaco) : corte).replace(/[.,;:]$/, '') + '…';
}

/** Só dígitos — o link do WhatsApp não aceita nada além. */
const soDigitos = (s) => String(s ?? '').replace(/\D/g, '');

/**
 * Número de hotel brasileiro pronto para o wa.me.
 *
 * O hotel digita "(11) 97461-7531" e o app guarda "11974617531".  Sem o 55 na
 * frente, o WhatsApp lê o "1" inicial como Estados Unidos e o link cai num
 * número que não existe — o botão fica visivelmente certo e silenciosamente
 * quebrado.  Foi assim que o primeiro hotel real entrou no ar.
 *
 * Normaliza aqui, e não só no banco, para consertar também o que já está
 * gravado sem o código do país.
 */
function zapBrasil(valor) {
  const bruto = String(valor ?? '').trim();
  const d = soDigitos(bruto);
  if (!d) return '';

  // "+" escrito pelo hotel significa que ele já informou o país.  É a única
  // forma de distinguir um número americano de 11 dígitos de um brasileiro —
  // 13129897348 é tanto "+1 312..." quanto o DDD 13 de Santos.
  if (bruto.startsWith('+')) return d;

  if (d.startsWith('55') && d.length >= 12 && d.length <= 13) return d;  // já tem país
  if (d.length === 10 || d.length === 11) return '55' + d;               // DDD + número
  return d;                                                              // não sei: deixa como está
}

function escreve(caminho, conteudo) {
  const destino = join(SAIDA_ALT || RAIZ, caminho);
  if (DRY) { console.log(`  [seco] escreveria ${caminho} (${conteudo.length} bytes)`); return; }
  mkdirSync(dirname(destino), { recursive: true });
  writeFileSync(destino, conteudo, 'utf8');
  console.log(`  escrito ${caminho}`);
}

// ---------------------------------------------------------------------------
// menu e rodapé, extraídos de uma página existente
// ---------------------------------------------------------------------------

function pegarChrome() {
  const fonte = readFileSync(join(RAIZ, 'parceiros.html'), 'utf8');

  const iniTopo = fonte.indexOf('<svg width="0"');
  const fimTopo = fonte.indexOf('</nav>', fonte.indexOf('<nav class="drawer"'));
  const iniBase = fonte.indexOf('<footer class="ft">');
  const fimBase = fonte.indexOf('</body>');

  if (iniTopo < 0 || fimTopo < 0 || iniBase < 0 || fimBase < 0) {
    throw new Error(
      'Não achei o menu ou o rodapé em parceiros.html. A estrutura do site mudou — ' +
      'ajuste pegarChrome() antes de gerar, para as páginas não saírem sem navegação.',
    );
  }
  // Ícones, fontes e folhas de estilo também vêm da página existente.  Fixar
  // "site.css?v=2" aqui já estava errado: o site publicado está em v=4.  O
  // número sobe a cada mudança de estilo, e uma cópia fixa envelhece calada.
  const iniAtivos = fonte.indexOf('<link rel="icon"');
  const linhaCss = fonte.indexOf('\n', fonte.indexOf('/assets/css/site.css'));
  if (iniAtivos < 0 || linhaCss < 0) {
    throw new Error('Não achei os links de ícone/estilo em parceiros.html.');
  }

  return {
    topo: fonte.slice(iniTopo, fimTopo + '</nav>'.length),
    base: fonte.slice(iniBase, fimBase),
    ativos: fonte.slice(iniAtivos, linhaCss).trim(),
  };
}

// ---------------------------------------------------------------------------
// moldura de uma página
// ---------------------------------------------------------------------------

function pagina({ titulo, descricao, url, corpo, jsonLd, chrome, imagem, classe = '' }) {
  const og = imagem || `${SITE}/assets/img/og-image.jpg`;
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(titulo)}</title>
<meta name="description" content="${esc(descricao)}" />
<link rel="canonical" href="${esc(url)}" />
<meta name="robots" content="index, follow" />
<meta name="theme-color" content="#FF6040" />
<meta property="og:type" content="website" />
<meta property="og:locale" content="pt_BR" />
<meta property="og:site_name" content="Meu Pet Hoje" />
<meta property="og:title" content="${esc(titulo)}" />
<meta property="og:description" content="${esc(descricao)}" />
<meta property="og:url" content="${esc(url)}" />
<meta property="og:image" content="${esc(og)}" />
<meta name="twitter:card" content="summary_large_image" />
${chrome.ativos}
<link rel="stylesheet" href="/assets/css/vitrine.css?v=3" />
${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>` : ''}
</head>
<body${classe ? ` class="${classe}"` : ''}>
${chrome.topo}
<main id="conteudo">
${corpo}
</main>
${chrome.base}
</body>
</html>
`;
}

const migalhas = (itens) => ({
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: itens.map((it, i) => ({
    '@type': 'ListItem', position: i + 1, name: it.nome, item: it.url,
  })),
});

// --- peças visuais compartilhadas --------------------------------------------

/**
 * Ícone de cada serviço.  Casa pelo começo do nome, sem acento e sem caixa,
 * para "Creche (daycare)" e "creche" caírem no mesmo lugar.  O que não casar
 * leva a patinha — nunca fica um serviço sem ícone.
 */
const ICONES_SERVICO = [
  ['hospedagem domiciliar', '🏠'],
  ['hospedagem', '🛏️'],
  ['creche', '🎾'],
  ['daycare', '🎾'],
  ['banho', '🛁'],
  ['tosa', '✂️'],
  ['passeio', '🦮'],
  ['leva e traz', '🚗'],
  ['transporte', '🚗'],
  ['monitoramento', '📹'],
  ['camera', '📹'],
  ['aceita gatos', '🐈'],
  ['gato', '🐈'],
  ['veterin', '🩺'],
  ['adestra', '🎓'],
  ['piscina', '🏊'],
  ['porte grande', '🐕'],
  ['aceita porte', '🐕'],
];
const semAcento = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
function iconeServico(nome) {
  const n = semAcento(nome);
  const achado = ICONES_SERVICO.find(([chave]) => n.includes(chave));
  return achado ? achado[1] : '🐾';
}

/**
 * Inicial(is) do hotel para quando ele não mandou logo.  Pula palavras que
 * todo hotel tem ("Hotel", "Pet", "Creche"...), senão metade da vitrine viraria
 * "HP".  "Cabana Pet Hotel" → "C"; "Hotel Patas Felizes" → "PF".
 */
const PALAVRAS_GENERICAS = new Set(['hotel', 'hoteis', 'pet', 'pets', 'dog', 'dogs', 'creche',
  'hospedagem', 'canina', 'canino', 'de', 'da', 'do', 'das', 'dos', 'e', 'the', 'o', 'a']);
function iniciais(nome) {
  const palavras = String(nome ?? '').split(/\s+/).filter(Boolean);
  const boas = palavras.filter((p) => !PALAVRAS_GENERICAS.has(semAcento(p)));
  const base = boas.length ? boas : palavras;
  return base.slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '🐾';
}

/**
 * Cada hotel ganha um tom fixo de capa, escolhido pelo nome.  Fixo para a
 * página não mudar de cor a cada geração; variado para a lista não parecer
 * uma fileira de cartões iguais.  Todos ficam dentro da paleta da marca.
 */
const TONS = ['coral', 'pessego', 'ambar', 'salvia', 'ameixa'];
function tom(nome) {
  let h = 0;
  for (const c of String(nome ?? '')) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return TONS[h % TONS.length];
}

/** Logo do hotel, ou um monograma no lugar. */
function avatar(h, classe) {
  return h.logo
    ? `<img class="${classe}" src="${esc(h.logo)}" alt="Logo do ${esc(h.nome)}" />`
    : `<span class="${classe} vt-mono" aria-hidden="true">${esc(iniciais(h.nome))}</span>`;
}

const ICONE_PIN = '<svg class="vt-ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7Zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5Z"/></svg>';
const ICONE_SELO = '<svg class="vt-ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="m12 1.8 2.6 1.9 3.2-.2 1 3.1 2.6 1.9-1 3.1 1 3.1-2.6 1.9-1 3.1-3.2-.2L12 22.2l-2.6-1.9-3.2.2-1-3.1-2.6-1.9 1-3.1-1-3.1 2.6-1.9 1-3.1 3.2.2L12 1.8Zm-1.2 13.9 5.6-5.6-1.4-1.4-4.2 4.2-2-2-1.4 1.4 3.4 3.4Z"/></svg>';
const ICONE_SETA = '<svg class="vt-ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="M5 12h14M13 6l6 6-6 6"/></svg>';

const SELO = `<span class="vt-selo">${ICONE_SELO} Usa o Meu Pet Hoje</span>`;

/** Link do WhatsApp do hotel com a mensagem pronta. */
function linkZap(h) {
  const zap = zapBrasil(h.whatsapp);
  if (!zap) return '';
  return `https://wa.me/${zap}?text=${encodeURIComponent(`Olá! Encontrei o ${h.nome} no Meu Pet Hoje e gostaria de saber sobre hospedagem para meu pet.`)}`;
}

// ---------------------------------------------------------------------------
// páginas
// ---------------------------------------------------------------------------

function paginaHotel(h, chrome) {
  const url = `${SITE}/hoteis/${h.cidade_slug}/${h.slug}`;
  const local = `${h.cidade}${h.estado ? `, ${h.estado}` : ''}`;
  const zap = linkZap(h);
  const servicos = Array.isArray(h.servicos) ? h.servicos.filter(Boolean) : [];
  const fotos = Array.isArray(h.fotos) ? h.fotos.filter(Boolean) : [];
  const capa = fotos[0];

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'LocalBusiness',
        '@id': url,
        name: h.nome,
        description: resumo(h.descricao, 400),
        url,
        // Endereço completo NÃO é publicado — o hotel não consentiu com isso.
        // Cidade e estado bastam para a busca local entender onde ele atua.
        address: {
          '@type': 'PostalAddress',
          addressLocality: h.cidade,
          addressRegion: h.estado,
          addressCountry: 'BR',
        },
        ...(h.logo ? { logo: h.logo, image: h.logo } : {}),
        ...(fotos.length ? { photo: fotos } : {}),
        ...(servicos.length ? { makesOffer: servicos.map((s) => ({
          '@type': 'Offer', itemOffered: { '@type': 'Service', name: s },
        })) } : {}),
      },
      migalhas([
        { nome: 'Hotéis para pets', url: `${SITE}/hoteis/` },
        { nome: h.cidade, url: `${SITE}/hoteis/${h.cidade_slug}/` },
        { nome: h.nome, url },
      ]),
    ],
  };

  const botaoZap = (classe, texto) => zap
    ? `<a class="btn btn-wa ${classe}" href="${esc(zap)}"><svg><use href="#i-wa"/></svg> ${texto}</a>`
    : '';

  const corpo = `
<section class="vt-topo">
  <div class="wrap">
    <nav class="vt-migalhas" aria-label="Você está em">
      <a href="/hoteis/">Hotéis para pets</a> <span aria-hidden="true">›</span>
      <a href="/hoteis/${esc(h.cidade_slug)}/">${esc(h.cidade)}</a> <span aria-hidden="true">›</span>
      <span aria-current="page">${esc(h.nome)}</span>
    </nav>

    <div class="vt-capa vt-tom-${tom(h.nome)}${capa ? ' vt-capa-foto' : ''}">
      ${capa ? `<img class="vt-capa-img" src="${esc(capa)}" alt="" loading="eager" />` : `<span class="vt-capa-patas" aria-hidden="true"></span>
      <span class="vt-capa-bolha b1" aria-hidden="true"></span>
      <span class="vt-capa-bolha b2" aria-hidden="true"></span>`}
      ${SELO}
    </div>

    <div class="vt-perfil">
      ${avatar(h, 'vt-avatar')}
      <div class="vt-perfil-txt">
        <h1>${esc(h.nome)}</h1>
        <p class="vt-local">${ICONE_PIN} ${esc(local)}</p>
      </div>
      <div class="vt-perfil-acao">
        ${botaoZap('btn-lg', 'Chamar no WhatsApp')}
      </div>
    </div>
  </div>
</section>

<section class="vt-corpo">
  <div class="wrap vt-grade">
    <div class="vt-principal">
      ${h.descricao ? `<div class="vt-cartao">
        <h2>Sobre o hotel</h2>
        <p class="vt-desc-hotel">${esc(h.descricao)}</p>
      </div>` : ''}

      ${servicos.length ? `<div class="vt-cartao">
        <h2>O que o ${esc(h.nome)} oferece</h2>
        <ul class="vt-servicos">
          ${servicos.map((s) => `<li><span class="vt-servico-ico" aria-hidden="true">${iconeServico(s)}</span>${esc(s)}</li>`).join('\n          ')}
        </ul>
      </div>` : ''}

      ${fotos.length ? `<div class="vt-cartao">
        <h2>Fotos</h2>
        <div class="vt-fotos">
          ${fotos.map((f, i) => `<img src="${esc(f)}" alt="Foto do ${esc(h.nome)}" loading="${i < 2 ? 'eager' : 'lazy'}" />`).join('\n          ')}
        </div>
      </div>` : ''}
    </div>

    <aside class="vt-lateral">
      <div class="vt-contato">
        <p class="vt-contato-titulo">Quer hospedar seu pet aqui?</p>
        <p class="vt-contato-sub">Fale direto com a equipe do ${esc(h.nome)}. A conversa é com o hotel, sem intermediário.</p>
        ${botaoZap('btn-block', 'Chamar no WhatsApp')}
        <ul class="vt-contato-lista">
          <li>📸 Fotos do seu pet durante a estadia</li>
          <li>🍽️ Refeições e passeios registrados</li>
          <li>🔔 Você é avisado na hora, no celular</li>
        </ul>
      </div>
    </aside>
  </div>
</section>

<section class="vt-app">
  <div class="wrap vt-app-grade">
    <div class="vt-app-txt">
      <span class="vt-app-kicker">Diferencial deste hotel</span>
      <h2>Você acompanha o dia do seu pet pelo celular</h2>
      <p>
        O ${esc(h.nome)} usa o Meu Pet Hoje. A equipe registra refeições, passeios,
        sonecas e fotos ao longo do dia, e tudo chega no seu celular na hora.
        Sem precisar mandar mensagem perguntando como ele está.
      </p>
      <ul class="vt-app-lista">
        <li><b>Fotos e vídeos</b> do seu pet brincando e descansando</li>
        <li><b>Rotina completa:</b> comeu, passeou, dormiu, brincou</li>
        <li><b>Notificação</b> a cada novidade</li>
      </ul>
      <a class="vt-app-link" href="/">Ver como funciona ${ICONE_SETA}</a>
    </div>
    <div class="vt-app-telas" aria-hidden="true">
      <div class="vt-celular"><img src="/assets/img/tela-feed.jpg" alt="" loading="lazy" /></div>
      <div class="vt-notif">
        <img src="/assets/img/icon-192.png" alt="" />
        <span><b>${esc(h.nome)}</b><br />Seu pet acabou de passear 🐾</span>
      </div>
    </div>
  </div>
</section>

${zap ? `<section class="vt-final">
  <div class="wrap">
    <h2>Seu pet em boas mãos no ${esc(h.nome)}</h2>
    <p>Tire dúvidas, consulte datas e valores direto com o hotel.</p>
    ${botaoZap('btn-lg vt-final-btn', `Falar com o ${esc(h.nome)}`)}
  </div>
</section>

<div class="vt-barra-zap">
  <span><b>${esc(h.nome)}</b><small>${esc(local)}</small></span>
  ${botaoZap('btn-sm', 'WhatsApp')}
</div>` : ''}
`;

  return {
    caminho: `hoteis/${h.cidade_slug}/${h.slug}.html`,
    url,
    html: pagina({
      titulo: `${h.nome} — hotel para pets em ${local} | Meu Pet Hoje`,
      descricao: h.descricao
        ? resumo(h.descricao)
        : `${h.nome} é um hotel para pets em ${local}. Fale no WhatsApp e acompanhe o dia do seu pet pelo app Meu Pet Hoje.`,
      url, corpo, jsonLd, chrome,
      imagem: fotos[0] || h.logo || undefined,
      // Na página do hotel, o botão flutuante do Meu Pet Hoje sai de cena:
      // quem está aqui quer falar com o hotel, e a barra fixa já faz isso.
      classe: zap ? 'vt-pagina-hotel' : '',
    }),
  };
}

/** Chamada para donos de hotel, no fim da lista e das cidades. */
function convite() {
  return `<section class="vt-convite">
  <div class="wrap">
    <div class="vt-convite-caixa">
      <div>
        <span class="vt-app-kicker">Para donos de hotel e creche pet</span>
        <h2>Seu hotel pet aqui, com página própria</h2>
        <p>
          Hotéis que usam o Meu Pet Hoje ganham uma página na vitrine, com
          botão direto para o WhatsApp. Peça a sua pelo app, em Configurações.
          A publicação passa pela nossa conferência.
        </p>
      </div>
      <a class="btn btn-wa btn-lg" href="https://wa.me/${WHATS_PRODUTO}?text=${encodeURIComponent('Olá! Tenho um hotel pet e quero aparecer na vitrine do Meu Pet Hoje.')}"><svg><use href="#i-wa"/></svg> Quero aparecer aqui</a>
    </div>
  </div>
</section>`;
}

// --- organização para muitos hotéis ------------------------------------------

const NOMES_UF = {
  AC: 'Acre', AL: 'Alagoas', AP: 'Amapá', AM: 'Amazonas', BA: 'Bahia', CE: 'Ceará',
  DF: 'Distrito Federal', ES: 'Espírito Santo', GO: 'Goiás', MA: 'Maranhão',
  MT: 'Mato Grosso', MS: 'Mato Grosso do Sul', MG: 'Minas Gerais', PA: 'Pará',
  PB: 'Paraíba', PR: 'Paraná', PE: 'Pernambuco', PI: 'Piauí', RJ: 'Rio de Janeiro',
  RN: 'Rio Grande do Norte', RS: 'Rio Grande do Sul', RO: 'Rondônia', RR: 'Roraima',
  SC: 'Santa Catarina', SP: 'São Paulo', SE: 'Sergipe', TO: 'Tocantins',
};
const ufDe = (h) => String(h.estado ?? '').trim().toUpperCase();
const nomeUf = (uf) => NOMES_UF[uf] ?? uf;
const slugUf = (uf) => semAcento(uf).replace(/[^a-z0-9]+/g, '-');

/** Chave de serviço para o filtro: sem acento, sem caixa, sem o que vem entre parênteses. */
const chaveServico = (s) => semAcento(s).replace(/\(.*?\)/g, '').replace(/\s+/g, ' ').trim();

const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

/** Quantos cartões a página da cidade mostra antes do botão "Mostrar mais". */
const POR_VEZ = 24;

function cartao(h) {
  const servicos = (Array.isArray(h.servicos) ? h.servicos : []).filter(Boolean);
  const visiveis = servicos.slice(0, 3);
  const resto = servicos.length - visiveis.length;
  const capa = Array.isArray(h.fotos) ? h.fotos.find(Boolean) : null;
  // data-* alimentam o filtro e a busca da página da cidade.  Sem JavaScript,
  // os cartões simplesmente aparecem todos.
  return `      <a class="vt-card" href="/hoteis/${esc(h.cidade_slug)}/${esc(h.slug)}" data-nome="${esc(semAcento(h.nome))}" data-servicos="${esc(servicos.map(chaveServico).join('|'))}">
        <span class="vt-card-capa vt-tom-${tom(h.nome)}">
          ${capa ? `<img class="vt-card-foto" src="${esc(capa)}" alt="" loading="lazy" />` : '<span class="vt-capa-patas" aria-hidden="true"></span>'}
          ${SELO}
        </span>
        <span class="vt-card-corpo">
          ${avatar(h, 'vt-card-avatar')}
          <strong>${esc(h.nome)}</strong>
          <span class="vt-card-local">${ICONE_PIN} ${esc(h.cidade)}${h.estado ? `, ${esc(h.estado)}` : ''}</span>
          ${h.descricao ? `<span class="vt-card-desc">${esc(resumo(h.descricao, 120))}</span>` : ''}
          ${visiveis.length ? `<span class="vt-card-tags">${visiveis.map((s) => `<span>${iconeServico(s)} ${esc(s)}</span>`).join('')}${resto > 0 ? `<span class="vt-mais">+${resto}</span>` : ''}</span>` : ''}
          <span class="vt-card-ver">Ver hotel ${ICONE_SETA}</span>
        </span>
      </a>`;
}

/** Cartão de cidade (bloco colorido). */
function cartaoCidade(c) {
  return `<a class="vt-cidade vt-tom-${tom(c.cidade)}" href="/hoteis/${esc(c.slug)}/">
        <span class="vt-cidade-uf">${esc(c.ufs.join(' · '))}</span>
        <strong>${esc(c.cidade)}</strong>
        <em>${plural(c.hoteis.length, 'hotel', 'hotéis')} ${ICONE_SETA}</em>
      </a>`;
}

/** Hotéis aprovados mais recentemente primeiro. */
const recentes = (lista, n) => [...lista]
  .sort((a, b) => String(b.publicado_em ?? '').localeCompare(String(a.publicado_em ?? '')))
  .slice(0, n);

// ---------------------------------------------------------------------------
// página da cidade: filtro por serviço, busca por nome e "mostrar mais"
// ---------------------------------------------------------------------------

const SCRIPT_CIDADE = `<script>
(function () {
  var lista = document.querySelector('[data-vt-lista]');
  if (!lista) return;
  var cards = Array.prototype.slice.call(lista.querySelectorAll('.vt-card'));
  var POR = ${POR_VEZ}, mostrar = POR, filtro = '', busca = '';
  var mais = document.querySelector('[data-vt-mais]');
  var vazio = document.querySelector('[data-vt-vazio]');
  var conta = document.querySelector('[data-vt-conta]');
  var campo = document.querySelector('[data-vt-busca]');
  var chips = Array.prototype.slice.call(document.querySelectorAll('[data-vt-filtro]'));
  var norm = function (t) { return t.normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().trim(); };

  function aplicar() {
    var achados = 0;
    cards.forEach(function (c) {
      var ok = (!filtro || c.dataset.servicos.split('|').indexOf(filtro) >= 0) &&
               (!busca || c.dataset.nome.indexOf(busca) >= 0);
      if (ok) achados++;
      c.hidden = !ok || achados > mostrar;
    });
    var falta = achados - mostrar;
    if (mais) {
      mais.hidden = falta <= 0;
      mais.textContent = 'Mostrar mais ' + Math.min(POR, falta) + (Math.min(POR, falta) === 1 ? ' hotel' : ' hotéis');
    }
    if (vazio) vazio.hidden = achados > 0;
    if (conta) conta.textContent = achados === cards.length
      ? ''
      : achados + (achados === 1 ? ' hotel encontrado' : ' hotéis encontrados');
  }

  chips.forEach(function (b) {
    b.addEventListener('click', function () {
      filtro = b.dataset.vtFiltro;
      chips.forEach(function (o) { o.setAttribute('aria-pressed', o === b ? 'true' : 'false'); });
      mostrar = POR; aplicar();
    });
  });
  if (campo) campo.addEventListener('input', function () { busca = norm(campo.value); mostrar = POR; aplicar(); });
  if (mais) mais.addEventListener('click', function () { mostrar += POR; aplicar(); });
  aplicar();
})();
</script>`;

function paginaCidade(c, chrome) {
  const { slug, cidade, hoteis } = c;
  const ufs = c.ufs;
  const local = `${cidade}${ufs.length ? `, ${ufs.join(' / ')}` : ''}`;
  const url = `${SITE}/hoteis/${slug}/`;
  const n = hoteis.length;
  const ordenados = [...hoteis].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));

  // Filtros: os serviços que aparecem na cidade, dos mais comuns aos raros.
  // Só vale a pena com vários hotéis e mais de um serviço para escolher.
  const contagem = new Map();
  for (const h of hoteis) {
    const vistos = new Set();
    for (const s of (Array.isArray(h.servicos) ? h.servicos : []).filter(Boolean)) {
      const k = chaveServico(s);
      if (vistos.has(k)) continue;
      vistos.add(k);
      const atual = contagem.get(k) ?? { nome: s.replace(/\s*\(.*?\)\s*/g, ' ').trim(), n: 0 };
      atual.n++;
      contagem.set(k, atual);
    }
  }
  const filtros = [...contagem.entries()]
    // Serviço que todos os hotéis da cidade oferecem não filtra nada.
    .filter(([, v]) => v.n < n)
    .sort((a, b) => b[1].n - a[1].n || a[1].nome.localeCompare(b[1].nome, 'pt-BR'))
    .slice(0, 12);
  const comFerramentas = n > 6;

  const ferramentas = comFerramentas ? `
    <div class="vt-ferramentas">
      <label class="vt-busca">
        <svg class="vt-ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" d="m20 20-4.5-4.5M10.5 17a6.5 6.5 0 1 1 0-13 6.5 6.5 0 0 1 0 13Z"/></svg>
        <span class="sr-only">Buscar hotel pelo nome</span>
        <input type="search" placeholder="Buscar pelo nome do hotel" data-vt-busca autocomplete="off" />
      </label>
      ${filtros.length > 1 ? `<div class="vt-filtros" role="group" aria-label="Filtrar por serviço">
        <button type="button" data-vt-filtro="" aria-pressed="true">Todos</button>
        ${filtros.map(([k, v]) => `<button type="button" data-vt-filtro="${esc(k)}" aria-pressed="false">${iconeServico(v.nome)} ${esc(v.nome)} <small>${v.n}</small></button>`).join('\n        ')}
      </div>` : ''}
      <p class="vt-conta" data-vt-conta aria-live="polite"></p>
    </div>` : '';

  const corpo = `
<section class="vt-hero">
  <span class="vt-hero-patas" aria-hidden="true"></span>
  <div class="wrap">
    <nav class="vt-migalhas" aria-label="Você está em">
      <a href="/hoteis/">Hotéis para pets</a> <span aria-hidden="true">›</span>
      ${ufs.length === 1 ? `<a href="/hoteis/estado/${esc(slugUf(ufs[0]))}/">${esc(nomeUf(ufs[0]))}</a> <span aria-hidden="true">›</span>` : ''}
      <span aria-current="page">${esc(cidade)}</span>
    </nav>
    <span class="vt-chip">${ICONE_PIN} ${esc(local)} · ${plural(n, 'hotel', 'hotéis')}</span>
    <h1>Hotéis para pets em <em>${esc(cidade)}</em></h1>
    <p class="vt-desc">${n === 1 ? 'Um hotel' : `${n} hotéis`} em ${esc(local)} que ${n === 1 ? 'usa' : 'usam'} o Meu Pet Hoje: você acompanha refeições, passeios e fotos do seu pet pelo celular durante a hospedagem.</p>
  </div>
</section>

<section class="vt-bloco">
  <div class="wrap">${ferramentas}
    <div class="vt-lista" data-vt-lista>
${ordenados.map(cartao).join('\n')}
    </div>
    ${comFerramentas ? `<p class="vt-vazio" data-vt-vazio hidden>Nenhum hotel com esse filtro. Tente outro serviço ou limpe a busca.</p>
    <div class="vt-mais-wrap"><button type="button" class="btn btn-ghost" data-vt-mais hidden>Mostrar mais</button></div>` : ''}
  </div>
</section>

${convite()}
${comFerramentas ? SCRIPT_CIDADE : ''}
`;

  return {
    caminho: `hoteis/${slug}/index.html`,
    url,
    html: pagina({
      titulo: `Hotéis para pets em ${local} — Meu Pet Hoje`,
      descricao: `${n === 1 ? 'Hotel' : `${n} hotéis`} para pets em ${local} com acompanhamento pelo celular: fotos, refeições e passeios do seu pet durante a hospedagem.`,
      url, corpo, chrome,
      jsonLd: {
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'ItemList',
            name: `Hotéis para pets em ${local}`,
            numberOfItems: n,
            itemListElement: ordenados.map((h, i) => ({
              '@type': 'ListItem', position: i + 1, name: h.nome,
              url: `${SITE}/hoteis/${h.cidade_slug}/${h.slug}`,
            })),
          },
          migalhas([
            { nome: 'Hotéis para pets', url: `${SITE}/hoteis/` },
            ...(ufs.length === 1 ? [{ nome: nomeUf(ufs[0]), url: `${SITE}/hoteis/estado/${slugUf(ufs[0])}/` }] : []),
            { nome: cidade, url },
          ]),
        ],
      },
    }),
  };
}

// ---------------------------------------------------------------------------
// página do estado
// ---------------------------------------------------------------------------

function paginaEstado(e, chrome) {
  const { uf, cidades } = e;
  const nome = nomeUf(uf);
  const url = `${SITE}/hoteis/estado/${slugUf(uf)}/`;
  const hoteis = cidades.flatMap((c) => c.hoteisNoUf);
  const n = hoteis.length;
  const alfabetica = [...cidades].sort((a, b) => a.cidade.localeCompare(b.cidade, 'pt-BR'));
  const maiores = [...cidades].sort((a, b) => b.hoteisNoUf.length - a.hoteisNoUf.length || a.cidade.localeCompare(b.cidade, 'pt-BR'));

  // Até 12 cidades, blocos coloridos.  Mais que isso, as maiores em bloco e
  // todas numa lista compacta de A a Z, agrupada pela inicial.
  const muitas = cidades.length > 12;
  const porLetra = new Map();
  for (const c of alfabetica) {
    const l = semAcento(c.cidade)[0]?.toUpperCase() ?? '#';
    if (!porLetra.has(l)) porLetra.set(l, []);
    porLetra.get(l).push(c);
  }

  const corpo = `
<section class="vt-hero">
  <span class="vt-hero-patas" aria-hidden="true"></span>
  <div class="wrap">
    <nav class="vt-migalhas" aria-label="Você está em">
      <a href="/hoteis/">Hotéis para pets</a> <span aria-hidden="true">›</span>
      <span aria-current="page">${esc(nome)}</span>
    </nav>
    <span class="vt-chip">${ICONE_PIN} ${esc(uf)} · ${plural(n, 'hotel', 'hotéis')} · ${plural(cidades.length, 'cidade', 'cidades')}</span>
    <h1>Hotéis para pets em <em>${esc(nome)}</em></h1>
    <p class="vt-desc">Escolha a cidade. Todos os hotéis usam o Meu Pet Hoje: durante a hospedagem você recebe fotos, refeições e passeios do seu pet no celular.</p>
  </div>
</section>

<section class="vt-bloco">
  <div class="wrap">
    <h2 class="vt-titulo-bloco">${muitas ? 'Cidades com mais hotéis' : 'Cidades'}</h2>
    <div class="vt-cidades">
      ${(muitas ? maiores.slice(0, 8) : alfabetica).map((c) => cartaoCidade({ ...c, ufs: [uf], hoteis: c.hoteisNoUf })).join('\n      ')}
    </div>
  </div>
</section>

${muitas ? `<section class="vt-bloco">
  <div class="wrap">
    <h2 class="vt-titulo-bloco">Todas as cidades de ${esc(nome)}</h2>
    <nav class="vt-letras" aria-label="Ir para a letra">
      ${[...porLetra.keys()].map((l) => `<a href="#letra-${esc(l)}">${esc(l)}</a>`).join('')}
    </nav>
    <div class="vt-az">
      ${[...porLetra.entries()].map(([l, lista]) => `<div class="vt-az-grupo" id="letra-${esc(l)}">
        <h3>${esc(l)}</h3>
        <ul>
          ${lista.map((c) => `<li><a href="/hoteis/${esc(c.slug)}/">${esc(c.cidade)} <span>${c.hoteisNoUf.length}</span></a></li>`).join('\n          ')}
        </ul>
      </div>`).join('\n      ')}
    </div>
  </div>
</section>` : ''}

<section class="vt-bloco">
  <div class="wrap">
    <h2 class="vt-titulo-bloco">${n > 6 ? `Chegaram agora em ${esc(nome)}` : `Hotéis em ${esc(nome)}`}</h2>
    <div class="vt-lista">
${(n > 6 ? recentes(hoteis, 6) : [...hoteis].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))).map(cartao).join('\n')}
    </div>
  </div>
</section>

${convite()}
`;

  return {
    caminho: `hoteis/estado/${slugUf(uf)}/index.html`,
    url,
    html: pagina({
      titulo: `Hotéis para pets em ${nome} — Meu Pet Hoje`,
      descricao: `${plural(n, 'hotel', 'hotéis')} para pets em ${plural(cidades.length, 'cidade', 'cidades')} de ${nome}, com fotos, refeições e passeios do seu pet no celular durante a hospedagem.`,
      url, corpo, chrome,
      jsonLd: migalhas([
        { nome: 'Hotéis para pets', url: `${SITE}/hoteis/` },
        { nome, url },
      ]),
    }),
  };
}

// ---------------------------------------------------------------------------
// página inicial da vitrine
// ---------------------------------------------------------------------------

function paginaIndice(cidades, estados, todos, chrome) {
  const url = `${SITE}/hoteis/`;
  const total = todos.length;
  const poucos = total <= 12;

  // Lista de cidades para a busca do topo.  Vai no HTML como JSON: com
  // milhares de cidades ainda são poucas dezenas de KB.
  const indiceBusca = cidades
    .map((c) => ({ n: c.cidade, u: c.ufs.join('/'), s: c.slug, q: c.hoteis.length }))
    .sort((a, b) => b.q - a.q || a.n.localeCompare(b.n, 'pt-BR'));
  const maiores = [...cidades]
    .sort((a, b) => b.hoteis.length - a.hoteis.length || a.cidade.localeCompare(b.cidade, 'pt-BR'))
    .slice(0, 12);
  const estadosOrd = [...estados.values()]
    .sort((a, b) => nomeUf(a.uf).localeCompare(nomeUf(b.uf), 'pt-BR'));

  const corpo = `
<section class="vt-hero">
  <span class="vt-hero-patas" aria-hidden="true"></span>
  <div class="wrap">
    <span class="vt-chip">🐾 ${plural(total, 'hotel', 'hotéis')} · ${plural(cidades.length, 'cidade', 'cidades')}</span>
    <h1>Hotéis para pets onde você <em>vê o dia</em> do seu pet</h1>
    <p class="vt-desc">Todos os hotéis desta lista usam o Meu Pet Hoje. Durante a hospedagem você recebe fotos, refeições e passeios do seu pet no celular, na hora.</p>
    <div class="vt-procura" data-vt-procura hidden>
      <label class="vt-busca vt-busca-grande">
        <svg class="vt-ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" d="m20 20-4.5-4.5M10.5 17a6.5 6.5 0 1 1 0-13 6.5 6.5 0 0 1 0 13Z"/></svg>
        <span class="sr-only">Buscar cidade</span>
        <input type="search" placeholder="Em qual cidade você procura hotel?" autocomplete="off" />
      </label>
      <ul class="vt-sugestoes" hidden></ul>
    </div>
  </div>
</section>

${estadosOrd.length > 1 ? `<section class="vt-bloco">
  <div class="wrap">
    <h2 class="vt-titulo-bloco">Estados</h2>
    <div class="vt-estados">
      ${estadosOrd.map((e) => {
        const nh = e.cidades.reduce((s, c) => s + c.hoteisNoUf.length, 0);
        return `<a class="vt-estado" href="/hoteis/estado/${esc(slugUf(e.uf))}/">
        <b>${esc(e.uf)}</b>
        <span>${esc(nomeUf(e.uf))}<small>${plural(nh, 'hotel', 'hotéis')} · ${plural(e.cidades.length, 'cidade', 'cidades')}</small></span>
      </a>`;
      }).join('\n      ')}
    </div>
  </div>
</section>` : ''}

<section class="vt-bloco">
  <div class="wrap">
    <h2 class="vt-titulo-bloco">${cidades.length > 12 ? 'Cidades com mais hotéis' : 'Escolha a cidade'}</h2>
    <div class="vt-cidades">
      ${maiores.map(cartaoCidade).join('\n      ')}
    </div>
  </div>
</section>

<section class="vt-bloco">
  <div class="wrap">
    <h2 class="vt-titulo-bloco">${poucos ? 'Todos os hotéis' : 'Chegaram agora'}</h2>
    <div class="vt-lista">
${(poucos ? [...todos].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')) : recentes(todos, 6)).map(cartao).join('\n')}
    </div>
  </div>
</section>

${convite()}

<script>
(function () {
  var cidades = ${JSON.stringify(indiceBusca).replace(/</g, '\\u003c')};
  var caixa = document.querySelector('[data-vt-procura]');
  if (!caixa || cidades.length < 2) return;
  caixa.hidden = false;
  var campo = caixa.querySelector('input'), lista = caixa.querySelector('.vt-sugestoes');
  var norm = function (t) { return t.normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().trim(); };
  cidades.forEach(function (c) { c.k = norm(c.n); });
  function mostrar() {
    var q = norm(campo.value);
    if (!q) { lista.hidden = true; lista.innerHTML = ''; return; }
    var achadas = cidades.filter(function (c) { return c.k.indexOf(q) === 0; })
      .concat(cidades.filter(function (c) { return c.k.indexOf(q) > 0; })).slice(0, 8);
    lista.innerHTML = achadas.length
      ? achadas.map(function (c) {
          var a = document.createElement('a');
          a.href = '/hoteis/' + c.s + '/';
          a.innerHTML = '<b></b><span></span>';
          a.firstChild.textContent = c.n + (c.u ? ', ' + c.u : '');
          a.lastChild.textContent = c.q + (c.q === 1 ? ' hotel' : ' hotéis');
          return '<li>' + a.outerHTML + '</li>';
        }).join('')
      : '<li class="vt-sem">Ainda não temos hotéis nessa cidade.</li>';
    lista.hidden = false;
  }
  campo.addEventListener('input', mostrar);
  campo.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { var a = lista.querySelector('a'); if (a) location.href = a.href; }
  });
})();
</script>
`;

  return {
    caminho: 'hoteis/index.html',
    url,
    html: pagina({
      titulo: 'Hotéis para pets no Brasil — Meu Pet Hoje',
      descricao: `Encontre hotéis para pets que mostram o dia do seu pet pelo celular: fotos, refeições e passeios em tempo real. ${plural(total, 'hotel', 'hotéis')} em ${plural(cidades.length, 'cidade', 'cidades')}.`,
      url, corpo, chrome,
      jsonLd: migalhas([{ nome: 'Hotéis para pets', url }]),
    }),
  };
}

// ---------------------------------------------------------------------------
// sitemap — preserva o que já existe e acrescenta a vitrine
// ---------------------------------------------------------------------------

function atualizarSitemap(urls) {
  const caminho = join(RAIZ, 'sitemap.xml');
  const hoje = new Date().toISOString().slice(0, 10);
  const antigo = existsSync(caminho) ? readFileSync(caminho, 'utf8') : '';

  // Mantém as páginas fixas do site, descarta entradas antigas da vitrine
  // (um hotel suspenso precisa sair do sitemap).
  const fixas = [...antigo.matchAll(/<url>[\s\S]*?<\/url>/g)]
    .map((m) => m[0])
    .filter((b) => !b.includes('/hoteis/'));

  const novas = urls.map((u) => `  <url>
    <loc>${u}</loc>
    <lastmod>${hoje}</lastmod>
  </url>`);

  escreve('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[...fixas.map((f) => f.split('\n').map((l) => l.trim() ? '  ' + l.trim() : l).join('\n')), ...novas].join('\n')}
</urlset>
`);
}

// ---------------------------------------------------------------------------
// principal
// ---------------------------------------------------------------------------

async function main() {
  console.log(DRY ? 'Modo seco — nada será escrito.\n' : '');
  console.log('Buscando hotéis aprovados...');

  if (DADOS) {
    console.log(`MODO PRÉVIA — dados de ${DADOS}, banco não consultado.`);
    return gerar(JSON.parse(readFileSync(DADOS, 'utf8')));
  }

  if (AMOSTRA) {
    console.log('MODO AMOSTRA — hotéis inventados, banco não consultado.');
    return gerar(HOTEIS_AMOSTRA);
  }

  // A API devolve no máximo 1.000 linhas por pedido.  Pedir tudo de uma vez
  // faria o hotel 1.001 em diante sumir da vitrine sem erro nenhum — então
  // busca em lotes até vir um lote incompleto.
  const LOTE = 1000;
  const hoteis = [];
  for (let de = 0; ; de += LOTE) {
    const resposta = await fetch(
      `${SUPABASE_URL}/rest/v1/vitrine_hoteis?select=*&order=id.asc&limit=${LOTE}&offset=${de}`,
      { headers: { apikey: SUPABASE_KEY, Accept: 'application/json' } },
    );
    if (!resposta.ok) {
      throw new Error(`Supabase respondeu ${resposta.status}: ${await resposta.text()}`);
    }
    const lote = await resposta.json();
    hoteis.push(...lote);
    if (lote.length < LOTE) break;
  }
  console.log(`${hoteis.length} hotel(is) aprovado(s).`);
  return gerar(hoteis);
}

/** Todos os arquivos que existem hoje dentro de hoteis/, como caminhos relativos. */
function arquivosDaVitrine() {
  const base = join(SAIDA_ALT || RAIZ, 'hoteis');
  if (!existsSync(base)) return [];
  const achados = [];
  const andar = (pasta, rel) => {
    for (const item of readdirSync(pasta, { withFileTypes: true })) {
      const caminho = join(pasta, item.name);
      const r = `${rel}/${item.name}`;
      if (item.isDirectory()) andar(caminho, r);
      else achados.push(r);
    }
  };
  andar(base, 'hoteis');
  return achados;
}

/**
 * Apaga páginas da vitrine que não foram geradas desta vez — hotel suspenso,
 * cidade que ficou sem hotel.  Sem isso, a página continuaria no ar para
 * sempre, só fora do sitemap.
 */
function limparSobras(escritos) {
  const manter = new Set(escritos);
  for (const arq of arquivosDaVitrine()) {
    if (manter.has(arq)) continue;
    if (DRY) { console.log(`  [seco] apagaria ${arq}`); continue; }
    rmSync(join(SAIDA_ALT || RAIZ, arq));
    console.log(`  apagado ${arq} (não está mais na vitrine)`);
  }
}

function gerar(hoteis) {
  const validos = hoteis.filter((h) => {
    if (h.slug && h.cidade_slug) return true;
    console.warn(`  ignorado: "${h.nome}" está sem endereço de página.`);
    return false;
  });

  if (validos.length === 0) {
    // Busca vazia vende contra o produto: sem hotel aprovado, a vitrine sai do
    // ar inteira (o endereço /hoteis/ volta a dar 404) e some do sitemap.
    console.log('\nNenhum hotel aprovado — a vitrine fica fora do ar, de propósito.');
    limparSobras([]);
    atualizarSitemap([]);
    return;
  }

  const chrome = pegarChrome();

  // Cidades pelo endereço da página.  Duas cidades com o mesmo nome em
  // estados diferentes dividem a página e mostram os dois estados.
  const porCidade = new Map();
  for (const h of validos) {
    if (!porCidade.has(h.cidade_slug)) {
      porCidade.set(h.cidade_slug, { slug: h.cidade_slug, cidade: h.cidade, ufsSet: new Set(), hoteis: [] });
    }
    const c = porCidade.get(h.cidade_slug);
    c.hoteis.push(h);
    if (ufDe(h)) c.ufsSet.add(ufDe(h));
  }
  const cidades = [...porCidade.values()].map((c) => ({ ...c, ufs: [...c.ufsSet].sort() }));

  // Estados, cada um com as cidades e os hotéis que estão nele.
  const estados = new Map();
  for (const c of cidades) {
    for (const uf of c.ufs) {
      if (!estados.has(uf)) estados.set(uf, { uf, cidades: [] });
      estados.get(uf).cidades.push({ ...c, hoteisNoUf: c.hoteis.filter((h) => ufDe(h) === uf) });
    }
  }

  const urls = [];
  const escritos = [];
  const grava = (p) => { escreve(p.caminho, p.html); escritos.push(p.caminho); urls.push(p.url); };

  console.log('\nGerando páginas:');
  grava(paginaIndice(cidades, estados, validos, chrome));
  for (const e of estados.values()) grava(paginaEstado(e, chrome));
  for (const c of cidades) {
    grava(paginaCidade(c, chrome));
    for (const h of c.hoteis) grava(paginaHotel(h, chrome));
  }

  console.log('\nLimpando páginas antigas:');
  limparSobras(escritos);

  console.log('\nAtualizando sitemap:');
  atualizarSitemap(urls);

  console.log(`\nPronto. ${urls.length} endereço(s) na vitrine: ${validos.length} hotéis, ${cidades.length} cidades, ${estados.size} estados.`);
}

main().catch((e) => {
  console.error('\nFALHOU:', e.message);
  process.exit(1);
});
