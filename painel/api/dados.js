// Agenda, estado das postagens, escolhas do TikTok e últimas execuções do robô.
const { exigirLogin, lerJson, gh, repo } = require("./_lib");

module.exports = async (req, res) => {
  if (!exigirLogin(req, res)) return;
  try {
    const [agenda, estado, tiktok, runs] = await Promise.all([
      lerJson("agenda.json", []),
      lerJson("estado.json", {}),
      lerJson("tiktok_config.json", {}),
      gh(`/repos/${repo()}/actions/runs?per_page=6`).then((r) => r.json()),
    ]);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      agenda, estado, tiktok,
      execucoes: (runs.workflow_runs || []).map((r) => ({
        quando: r.created_at, evento: r.event, status: r.status, resultado: r.conclusion, link: r.html_url,
      })),
    });
  } catch (e) {
    res.status(500).json({ erro: String(e.message || e) });
  }
};
