// Ponte de login para o aplicativo novo (Post/apps/web), que roda no computador do dono.
// O Google e o TikTok só devolvem o login para endereços cadastrados; daqui ele segue para
// http://localhost:3000 do próprio navegador. Destino fixo: nunca vem do pedido.
// O código só serve com a chave secreta e com o "state" guardado no navegador que começou o login.
const DESTINO = "http://localhost:3000/api/retorno/";

function paraApp(rede, query, res) {
  const q = new URLSearchParams();
  for (const k of ["code", "state", "error"]) if (typeof query[k] === "string") q.set(k, query[k]);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.redirect(302, `${DESTINO}${rede}?${q}`);
}
const doApp = (query) => typeof query.state === "string" && query.state.startsWith("app-");

module.exports = (req, res) => (doApp(req.query) ? paraApp("youtube", req.query, res) : res.status(404).send("Nada aqui."));
module.exports.paraApp = paraApp;
module.exports.doApp = doApp;
