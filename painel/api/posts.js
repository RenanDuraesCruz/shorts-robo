// Vídeos do criador.
//   GET                               -> lista com a situação de cada um
//   POST {acao:"criar", ...}          -> publica já, agenda ou manda como rascunho (os pedaços já chegaram por /api/video)
//   POST {acao:"cancelar", id}        -> tira da agenda
// Quem publica é o robô (criadores.py no GitHub Actions), porque nem a Vercel nem o TikTok esperam até a data.
const {
  Aviso, comCriador, gh, repo, lerSelado, mudarSelado, ttToken, ttApi, arqPosts, arqEstado,
} = require("./_lib");
const { listar, ID, PEDACO, MAXIMO } = require("./video");

const MIN = 60_000, JANELA = 75 * MIN, DIAS = 24 * 60 * MIN;
const ABERTOS = 20, GUARDAR = 60;
const TIPOS = ["video/mp4", "video/quicktime", "video/webm"];

function situacao(p, e) {
  if (e) return { status: e.status, codigo: e.codigo || null, link: e.link || null };
  // o robô não deu notícia: não deixa a pessoa esperando para sempre
  if (Date.now() > Date.parse(p.quando) + 30 * MIN) return { status: "falhou", codigo: "nao_comecou", link: null };
  return { status: p.modo === "agendar" ? "agendado" : "comecando", codigo: null, link: null };
}
const aberto = (p, e) => ["agendado", "comecando", "enviando", "processando"].includes(situacao(p, e).status);

function escolhas(b, c, agora) {
  if (typeof b.legenda !== "string" || b.legenda.length > 2200) throw new Aviso("legenda");
  if (!c.privacy_level_options.includes(b.privacidade)) throw new Aviso("privacidade");
  const propriaMarca = !!b.divulgacao && !!b.propriaMarca, parceriaPaga = !!b.divulgacao && !!b.parceriaPaga;
  if (b.divulgacao && !propriaMarca && !parceriaPaga) throw new Aviso("divulgacao");
  if (parceriaPaga && b.privacidade === "SELF_ONLY") throw new Aviso("marca_privada");
  if (b.segundos > c.max_video_post_duration_sec) throw new Aviso("duracao");
  if (b.modo === "agendar") {
    const d = Date.parse(b.quando);
    if (!(d > agora + 5 * MIN)) throw new Aviso("data");
    if (d > agora + 60 * DIAS) throw new Aviso("data_longe");
  }
  return {
    legenda: b.legenda,
    tiktok: {
      privacidade: b.privacidade, propriaMarca, parceriaPaga,
      comentarios: !!b.comentarios && !c.comment_disabled, dueto: !!b.dueto && !c.duet_disabled, costura: !!b.costura && !c.stitch_disabled,
    },
  };
}

module.exports = comCriador(async (req, res, { uid, conta }) => {
  const [posts, estado] = await Promise.all([lerSelado(arqPosts(uid), []), lerSelado(arqEstado(uid), {})]);
  if (req.method === "GET") {
    return res.json(posts.map((p) => ({
      id: p.id, modo: p.modo, quando: p.quando, legenda: p.legenda, privacidade: p.tiktok && p.tiktok.privacidade, segundos: p.segundos,
      ...situacao(p, estado[p.id]),
    })).sort((a, b) => Date.parse(b.quando) - Date.parse(a.quando)));
  }
  const b = req.body || {};
  if (req.method !== "POST" || !ID.test(b.id || "")) throw new Aviso("geral");

  if (b.acao === "cancelar") {
    const p = posts.find((x) => x.id === b.id);
    if (!p || situacao(p, estado[p.id]).status !== "agendado") throw new Aviso("tarde");
    await mudarSelado(arqPosts(uid), [], (l) => l.filter((x) => x.id !== b.id));
    return res.json({ ok: true });
  }

  if (b.acao !== "criar" || !["agora", "agendar", "rascunho"].includes(b.modo)) throw new Aviso("geral");
  if (posts.some((p) => p.id === b.id)) return res.json({ ok: true }); // clique repetido
  if (posts.filter((p) => aberto(p, estado[p.id])).length >= ABERTOS) throw new Aviso("muitos");
  if (!TIPOS.includes(b.tipo) || !(b.tamanho > 0 && b.tamanho <= PEDACO * MAXIMO) || !(b.segundos > 0)) throw new Aviso("envio");

  const agora = Date.now();
  let extra = { legenda: "", tiktok: null };
  if (b.modo !== "rascunho") {
    // regra do TikTok: confere de novo o que a conta aceita neste momento
    const c = await ttApi("/post/publish/creator_info/query/", await ttToken(uid, conta), { method: "POST", body: {} });
    if (!c.error || c.error.code !== "ok") throw new Aviso("sem_vaga");
    extra = escolhas(b, c.data, agora);
  }
  const partes = Math.ceil(b.tamanho / PEDACO), chegou = (await listar(uid, b.id)).filter((a) => a.state === "uploaded");
  // cada pedaço cifrado tem 28 bytes a mais
  if (chegou.length !== partes || chegou.reduce((t, a) => t + a.size - 28, 0) !== b.tamanho) throw new Aviso("envio");

  const quando = b.modo === "agendar" ? new Date(b.quando) : new Date(agora);
  // o robô acorda de hora em hora; o que vence antes disso ganha uma execução só dele
  const propria = quando - agora < JANELA;
  const p = {
    id: b.id, modo: b.modo, quando: quando.toISOString(), propria, partes, tamanho: b.tamanho, tipo: b.tipo,
    segundos: b.segundos, criadoEm: new Date(agora).toISOString(), ...extra,
  };
  await mudarSelado(arqPosts(uid), [], (l) => {
    const antigos = l.filter((x) => aberto(x, estado[x.id])), prontos = l.filter((x) => !aberto(x, estado[x.id]));
    return [...prontos.slice(-GUARDAR), ...antigos.filter((x) => x.id !== p.id), p];
  });
  if (propria) {
    const r = await gh(`/repos/${repo()}/actions/workflows/criadores.yml/dispatches`, {
      method: "POST", body: JSON.stringify({ ref: "main", inputs: { post: `${uid}.${p.id}` } }),
    }).catch(() => ({ status: 0 }));
    if (r.status !== 204) {
      await mudarSelado(arqPosts(uid), [], (l) => l.filter((x) => x.id !== p.id));
      throw new Aviso("robo", 502);
    }
  }
  res.json({ ok: true });
});
