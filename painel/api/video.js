// Redireciona para um link temporário do vídeo do EP (prévia no painel).
const { exigirLogin, lerJson, linkVideo } = require("./_lib");

module.exports = async (req, res) => {
  if (!exigirLogin(req, res)) return;
  try {
    const ep = Number(req.query.ep);
    const item = (await lerJson("agenda.json", [])).find((i) => i.ep === ep);
    if (!item) return res.status(404).json({ erro: "EP não existe" });
    res.setHeader("Cache-Control", "no-store");
    res.redirect(302, await linkVideo(item.arquivo));
  } catch (e) {
    res.status(500).json({ erro: String(e.message || e) });
  }
};
