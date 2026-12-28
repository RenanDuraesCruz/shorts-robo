// Criadores convidados (só o dono do painel vê e muda).
//   GET -> lista   POST {usuario, tirar?} -> convida ou tira
const { Aviso, comCriador, gh, repo, lerSelado, mudarSelado, apagarArquivo, arqConta, arqPosts, ARQ_CONVITES } = require("./_lib");

module.exports = comCriador(async (req, res, { dono }) => {
  if (!dono) throw new Aviso("geral", 403);
  if (req.method === "GET") return res.json(await lerSelado(ARQ_CONVITES, []));
  const usuario = String((req.body || {}).usuario || "").trim().replace(/^@/, "").toLowerCase();
  if (req.method !== "POST" || !/^[a-z0-9_.]{2,24}$/.test(usuario)) throw new Aviso("usuario");
  const tirar = !!req.body.tirar;
  const lista = await mudarSelado(ARQ_CONVITES, [], (l) => (tirar ? l.filter((u) => u !== usuario) : [...new Set([...l, usuario])]));
  if (tirar) {
    // sai na hora: sem o arquivo de login a sessão dele deixa de valer e o robô não posta mais nada
    const r = await gh(`/repos/${repo()}/contents/criadores/contas?ref=main`);
    for (const f of r.status === 404 ? [] : await r.json()) {
      const uid = f.name.replace(/\.enc$/, ""), c = await lerSelado(arqConta(uid));
      if (c && c.usuario === usuario) { await apagarArquivo(arqPosts(uid)); await apagarArquivo(arqConta(uid)); }
    }
  }
  res.json(lista);
});
