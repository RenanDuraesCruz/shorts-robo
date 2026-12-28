// Recebe um vídeo em pedaços (a Vercel aceita até 4,5 MB por pedido) e guarda cada um cifrado no release "criadores".
//   POST ?id=<post>&n=<pedaço>  corpo = bytes
const { Aviso, comCriador, env, gh, repo, selar, releaseVideos } = require("./_lib");

const PEDACO = 4_000_000, MAXIMO = 50;
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

module.exports = comCriador(async (req, res, { uid }) => {
  const n = Number(req.query.n), corpo = req.body;
  if (req.method !== "POST" || !ID.test(req.query.id || "") || !(Number.isInteger(n) && n >= 0 && n < MAXIMO)) throw new Aviso("geral");
  if (!Buffer.isBuffer(corpo) || !corpo.length || corpo.length > PEDACO) throw new Aviso("envio");
  const rid = await releaseVideos(), nome = `${uid}.${req.query.id}.${n}`;
  const enviar = () => fetch(`https://uploads.github.com/repos/${repo()}/releases/${rid}/assets?name=${nome}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env("GH_PAT")}`, "Content-Type": "application/octet-stream" },
    body: selar(corpo),
  });
  let r = await enviar();
  if (r.status === 422) {
    // o navegador tentou de novo um pedaço que já tinha chegado (ou parou no meio): troca pelo novo
    const velho = (await listar(uid, req.query.id)).find((a) => a.name === nome);
    if (velho) await gh(`/repos/${repo()}/releases/assets/${velho.id}`, { method: "DELETE" });
    r = await enviar();
  }
  if (!r.ok) throw new Error(`pedaço: ${r.status}`);
  res.json({ ok: true });
});

/** Pedaços guardados de um post. */
async function listar(uid, id) {
  const rid = await releaseVideos(), out = [];
  for (let p = 1; ; p++) {
    const j = await (await gh(`/repos/${repo()}/releases/${rid}/assets?per_page=100&page=${p}`)).json();
    out.push(...j.filter((a) => a.name.startsWith(`${uid}.${id}.`)));
    if (j.length < 100) return out;
  }
}
module.exports.listar = listar;
Object.assign(module.exports, { ID, PEDACO, MAXIMO });
