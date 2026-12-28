// pf-vendas: robô do WhatsApp (Cloud API) e cobrança online (Mercado Pago) do Pela Fé
const env = (k) => Deno.env.get(k) || "";
const URL_BASE = env("SUPABASE_URL");
const FN = URL_BASE + "/functions/v1/pf-vendas";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, apikey, authorization", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const waOn = () => !!(env("WA_TOKEN") && env("WA_PHONE_ID") && env("WA_APP_SECRET"));
const R$ = (n) => "R$ " + Number(n || 0).toFixed(2).replace(".", ",");
const semAcento = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

async function rpc(fn, body) {
  const k = env("SUPABASE_SERVICE_ROLE_KEY");
  const r = await fetch(`${URL_BASE}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: k, Authorization: `Bearer ${k}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error("banco " + r.status);
  return await r.json();
}
const srv = (acao, d = {}) => rpc("pf_vendas_srv", { acao, d });

async function hmac(secret, msg) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const s = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg));
  return [...new Uint8Array(s)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const igual = (a, b) => { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; };

// ---------- WhatsApp ----------
async function enviar(tel, texto, de, botoes = null) {
  const to = String(tel).replace(/\D/g, "");
  const msg = botoes
    ? { type: "interactive", interactive: { type: "button", body: { text: texto.slice(0, 1000) }, action: { buttons: botoes.map(([id, title]) => ({ type: "reply", reply: { id, title } })) } } }
    : { type: "text", text: { body: texto.slice(0, 4000), preview_url: false } };
  const r = await fetch(`https://graph.facebook.com/v24.0/${env("WA_PHONE_ID")}/messages`, {
    method: "POST", headers: { Authorization: `Bearer ${env("WA_TOKEN")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: to.length <= 11 ? "55" + to : to, ...msg }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { console.error("whatsapp", r.status, j?.error?.code, j?.error?.message); return false; }
  await srv("enviou", { tel, texto, de, wamid: j?.messages?.[0]?.id || null });
  return true;
}
const situacao = (p) => ({ novo: "recebido, aguardando a confirmação do restaurante", preparo: "em preparo", pronto: p.tipo === "retirada" ? "pronto para retirar" : "saiu para entrega", entregue: "entregue", recusado: "não aceito" + (p.motivo ? ` (${p.motivo})` : "") }[p.status] || "em andamento");
const BOTOES = [["cardapio", "Ver pratos de hoje"], ["acompanhar", "Meu pedido"], ["atendente", "Falar com a equipe"]];
const DIAS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

export function intencao(txt) {
  const t = semAcento(txt).trim();
  const tem = (r) => r.test(t);
  if (tem(/^(parar|sair|cancelar mensagens|descadastrar)$/)) return "parar";
  if (tem(/alergi|intoleran|celiac|gluten|lactose|passei mal|estragad/)) return "alerta";
  if (tem(/pedido n\S* ?\d+/)) return "acompanhar";
  if (tem(/atendente|humano|falar com|pessoa de verdade|reclama|problema|errad|veio faltando|cancelar|estorno|reembolso|encomenda|marmita para empresa/)) return "atendente";
  if (tem(/acompanh|meu pedido|status|cade\b|demora|ja saiu|falta muito|meu almoco/)) return "acompanhar";
  if (tem(/horario|que horas|aberto|abre|fecha|funciona/)) return "horario";
  if (tem(/endereco|onde fica|localiza|como chego/)) return "endereco";
  if (tem(/pix|pagamento|pagar|cartao|vale|vr\b|ticket|alelo|dinheiro/)) return "pagamento";
  if (tem(/entrega|entregam|taxa|frete|delivery/)) return "entrega";
  if (tem(/^(obrigad[oa]|valeu|ok|blz|beleza|certo|ta bom)\b.{0,15}$/)) return "fim";
  if (tem(/cardapio|menu|prato|hoje|almoco|pedir|pedido|comprar|quentinha/)) return "cardapio";
  return "";
}
export function acharPrato(txt, menu) {
  const vazias = new Set(["quero", "tem", "queria", "com", "para", "por", "uma", "favor", "quanto", "custa", "voces", "bom", "boa", "dia", "tarde", "noite", "ola", "gostaria", "qual", "preco", "lata", "litro", "casa"]);
  const w = semAcento(txt).split(/[^a-z0-9]+/).filter((x) => x.length > 2 && !vazias.has(x));
  let melhor = [], nota = 0;
  for (const p of menu) {
    const nome = semAcento(p.data.nome).split(/[^a-z0-9]+/);
    const n = w.filter((x) => nome.includes(x)).length;
    if (n > nota) { nota = n; melhor = [p]; } else if (n && n === nota) melhor.push(p);
  }
  return melhor.slice(0, 5);
}
export async function responder(txt, ctx) {
  const { c, pedido, menu } = ctx, link = c.link || "", pedir = link ? `\n\nEscolha e peça por aqui: ${link}` : "";
  const i = intencao(txt), sexta = c.hoje === 5;
  const vale = (p) => Number(p.data.preco) > 0 && (p.data.dia !== "sexta" || sexta);
  if (i === "parar") return { t: "Pronto, você não vai receber promoções nossas. Se quiser pedir, é só chamar.", parar: 1 };
  if (i === "alerta") return { t: "Isso precisa de uma pessoa da equipe, não de resposta automática. Já chamei alguém para falar com você. Se for sobre alergia, espere essa confirmação antes de pedir.", chamar: 1 };
  if (i === "atendente") return { t: "Certo, chamei a equipe. Alguém responde por aqui no horário de atendimento.", chamar: 1 };
  if (i === "acompanhar") return pedido
    ? { t: `Pedido ${pedido.num}: ${situacao(pedido)}. Total ${R$(pedido.total)}${pedido.pago ? ", pago" : ""}.${link ? `\n\nAcompanhe: ${link}#pedido=${pedido.id}` : ""}` }
    : { t: "Não achei pedido das últimas 24 horas neste número. Se pediu com outro telefone, fale com a equipe.", b: BOTOES };
  if (i === "horario") {
    const h = c.horario || {}, ls = [1, 2, 3, 4, 5, 6, 0].map((d) => `${DIAS[d]}: ${h[d] ? `${h[d][0]} às ${h[d][1]}` : "fechado"}`);
    return { t: `${c.fechado ? c.fechado : "Estamos abertos agora."}\n\n${ls.join("\n")}` };
  }
  if (i === "endereco") return { t: `Estamos em: ${c.endereco}.` };
  if (i === "pagamento") return { t: `Aceitamos Pix, cartão, dinheiro e vale-refeição. Você escolhe ao finalizar o pedido.${pedir}` };
  if (i === "entrega") return { t: `Entregamos na região, com taxa a partir de R$ 5,00 conforme o bairro. No Flex Tower e na retirada é grátis. Tempo previsto: ${c.tempo || "25–40 min"}.${pedir}` };
  if (i === "fim") return null;
  if (i === "cardapio") {
    const dia = Array.isArray(c.dia) ? c.dia : [];
    let l = menu.filter((p) => dia.includes(p.id) && vale(p));
    if (!l.length) l = menu.filter((p) => p.data.grupo === "Pratos" && vale(p));
    l.sort((a, b) => a.data.ordem - b.data.ordem);
    return { t: `${dia.length ? "Pratos de hoje" : "Nossos pratos"}:\n\n${l.slice(0, 20).map((p) => `${p.data.nome}, ${R$(p.data.preco)}`).join("\n")}${c.fechado ? `\n\n${c.fechado}` : ""}${pedir}` };
  }
  const a = acharPrato(txt, menu.filter((p) => Number(p.data.preco) > 0));
  if (a.length) return { t: a.map((p) => `${p.data.nome}, ${R$(p.data.preco)}${p.data.dia === "sexta" ? " (só às sextas)" : ""}`).join("\n") + (c.fechado ? `\n\n${c.fechado}` : "") + pedir };
  return { t: c.boasvindas || "Olá! Como posso ajudar?", b: BOTOES };
}

async function whatsapp(req) {
  const raw = await req.text(), sig = (req.headers.get("x-hub-signature-256") || "").replace("sha256=", "");
  if (!waOn() || !igual(sig, await hmac(env("WA_APP_SECRET"), raw))) return new Response("nao autorizado", { status: 401 });
  const b = JSON.parse(raw);
  for (const e of b.entry || []) for (const ch of e.changes || []) {
    const v = ch.value || {};
    if (v.metadata?.phone_number_id && v.metadata.phone_number_id !== env("WA_PHONE_ID")) continue;
    for (const m of v.messages || []) {
      try {
        const br = m.interactive?.button_reply;
        const midia = !m.text && !br && !m.button;
        const texto = m.text?.body || br?.title || m.button?.text || `[${{ image: "imagem", audio: "áudio", document: "documento", location: "localização", sticker: "figurinha", video: "vídeo" }[m.type] || m.type}]`;
        const s = await srv("recebeu", { tel: m.from, nome: v.contacts?.[0]?.profile?.name || "", texto, wamid: m.id });
        if (s.dup || s.pausado) continue;
        const c = await srv("cfg");
        if (!c.bot || m.type === "sticker" || m.type === "reaction") continue;
        if (midia) { await srv("chamar", { tel: m.from }); await enviar(m.from, "Recebi. A equipe vai ver e responde por aqui.", "robo"); continue; }
        const menu = await rpc("pf_menu", {});
        const r = await responder(br?.id || texto, { c, pedido: s.pedido, menu });
        if (!r) continue;
        if (r.chamar) await srv("chamar", { tel: m.from });
        if (r.parar) await srv("parar", { tel: m.from });
        await enviar(m.from, r.t, "robo", r.b || null);
      } catch (x) { console.error("mensagem", String(x)); }
    }
  }
  return new Response("ok");
}

// ---------- Mercado Pago ----------
const mp = (p, o = {}) => fetch("https://api.mercadopago.com" + p, { ...o, headers: { Authorization: `Bearer ${env("MP_TOKEN")}`, "Content-Type": "application/json", ...(o.headers || {}) } });
async function baixar(p) {
  if (p?.status !== "approved" || p.currency_id !== "BRL" || !/^po-[0-9a-f]{16}$/.test(p.external_reference || "")) return false;
  const via = p.payment_type_id === "bank_transfer" ? "Pix" : p.payment_type_id === "debit_card" ? "Débito" : p.payment_type_id === "credit_card" ? "Crédito" : "Online";
  return await srv("pago", { id: p.external_reference, valor: p.transaction_amount, via, ref: String(p.id) });
}
async function pagar(id) {
  const o = await srv("pedido", { id });
  if (!o) return J({ erro: "Pedido não encontrado." }, 404);
  if (o.pago) return J({ pago: true });
  if (o.status === "recusado") return J({ erro: "Este pedido não foi aceito, então não precisa pagar." }, 400);
  if (o.taxaCombinar) return J({ erro: "A equipe ainda vai informar a taxa de entrega. O pagamento abre em seguida." }, 400);
  if (o.url) return J({ url: o.url });
  const c = await srv("cfg"), volta = c.link ? `${c.link}#pedido=${id}` : undefined;
  const r = await mp("/checkout/preferences", { method: "POST", headers: { "X-Idempotency-Key": `${id}-${o.total}` }, body: JSON.stringify({
    items: [{ id, title: `Pedido ${o.num} Pela Fé Restaurante`, quantity: 1, currency_id: "BRL", unit_price: Number(o.total) }],
    external_reference: id, notification_url: `${FN}/mp?source_news=webhooks`, statement_descriptor: "PELA FE",
    payment_methods: { excluded_payment_types: [{ id: "ticket" }], installments: 1 },
    ...(volta ? { back_urls: { success: volta, pending: volta, failure: volta }, auto_return: "approved" } : {}),
  }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.init_point) { console.error("mercadopago", r.status, j?.message); return J({ erro: "Não deu para abrir o pagamento agora. Tente de novo ou pague na entrega." }, 502); }
  await srv("url", { id, url: j.init_point, valor: o.total });
  return J({ url: j.init_point });
}

async function tratar(req) {
  const u = new URL(req.url), rota = u.pathname.split("/").pop();
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  try {
    if (rota === "wa" && req.method === "GET")
      return env("WA_VERIFY") && u.searchParams.get("hub.verify_token") === env("WA_VERIFY") ? new Response(u.searchParams.get("hub.challenge") || "") : new Response("nao", { status: 403 });
    if (rota === "wa") return await whatsapp(req);
    if (rota === "ligado") return J({ mp: !!env("MP_TOKEN"), wa: waOn() });
    if (req.method !== "POST") return J({ erro: "rota" }, 404);
    if (rota === "mp") {
      // O aviso serve só de campainha: o valor e a situação vêm sempre da consulta ao Mercado Pago.
      const b = await req.json().catch(() => ({})), id = String(b?.data?.id || u.searchParams.get("data.id") || "");
      if (env("MP_TOKEN") && /^\d{5,20}$/.test(id) && (b.type || u.searchParams.get("type") || "payment") === "payment") { const r = await mp(`/v1/payments/${id}`); if (r.ok) await baixar(await r.json()); else if (r.status >= 500) return J({}, 500); }
      return J({ ok: true });
    }
    const b = await req.json().catch(() => ({}));
    if (rota === "pagar" || rota === "conferir") {
      if (!env("MP_TOKEN")) return J({ erro: "Pagamento online ainda não está ligado." }, 400);
      if (!/^po-[0-9a-f]{16}$/.test(b.id || "")) return J({ erro: "Pedido inválido." }, 400);
      if (rota === "pagar") return await pagar(b.id);
      const r = await mp(`/v1/payments/search?external_reference=${b.id}&sort=date_created&criteria=desc`);
      if (r.ok) for (const p of (await r.json()).results || []) if (await baixar(p)) return J({ pago: true });
      return J({ pago: !!(await srv("pedido", { id: b.id }))?.pago });
    }
    if (rota === "testar") {
      // Conversa de teste do painel: usa as mesmas respostas, sem WhatsApp e sem gravar nada.
      if (!(await srv("sessao", { k: b.k }))) return J({ sair: true }, 401);
      const texto = String(b.texto || "").trim().slice(0, 1000);
      if (!texto) return J({ erro: "Mensagem vazia." }, 400);
      const r = await responder(texto, { c: await srv("cfg"), pedido: null, menu: await rpc("pf_menu", {}) });
      return J(r ? { texto: r.t, botoes: r.b || null, chamar: !!r.chamar } : { silencio: true });
    }
    if (rota === "enviar" || rota === "avisar") {
      if (!(await srv("sessao", { k: b.k }))) return J({ sair: true }, 401);
      let tel = b.tel, texto = String(b.texto || "").trim();
      if (!tel || !texto) return J({ erro: "Mensagem vazia." }, 400);
      if (!waOn()) return J({ manual: true });
      const jn = await srv("janela", { tel });
      if (!jn?.aberta) return J({ manual: true, motivo: "O cliente não escreveu nas últimas 24 horas." });
      return (await enviar(jn.tel, texto, rota === "avisar" ? "robo" : "equipe")) ? J({ ok: true }) : J({ manual: true, motivo: "O WhatsApp recusou o envio." });
    }
    return J({ erro: "rota" }, 404);
  } catch (x) { console.error(rota, String(x)); return J({ erro: "Falha no servidor. Tente de novo." }, 500); }
}
Deno.serve(tratar);
