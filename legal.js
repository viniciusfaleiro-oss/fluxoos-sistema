"use strict";
const crypto = require("node:crypto");
const documentos = require("./legal/documentos.json");
function escapar(v) {
  return String(v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
function criarLegal(config) {
  if(typeof config.publicado !== "boolean") throw new Error("Situação jurídica inválida.");
  if(config.publicado && (!Array.isArray(config.pendencias) || config.pendencias.length))throw new Error("Resolva as pendências jurídicas antes de publicar.");
  if(config.publicado && !["responsavel","documento","endereco","vigencia","email"].every(k=>typeof config[k]==="string" && config[k].trim())) {
    throw new Error("Preencha a identificação jurídica e a vigência antes de publicar os documentos.");
  }
  const copia = JSON.stringify(config);
  const hash = crypto.createHash("sha256").update(copia).digest("hex");
  const versao = config.versao+"-"+hash;
  const info = Object.freeze({publicado:config.publicado,versao,rotulo:config.versao,termos:"/legal/termos",privacidade:"/legal/privacidade"});
  function validar(body) {
    if (!info.publicado) return;
    if(body?.versao_documentos!==versao || body?.aceite_termos!==true || body?.ciencia_privacidade!==true) {
      const e=new Error("Leia e aceite os termos e confirme a ciência da política de privacidade vigente.");
      e.statusOS=400;throw e;
    }
  }
  async function registrar(tx,u) {
    if(!info.publicado)return;
    await tx.run(`INSERT INTO aceites_legais(empresa_id,usuario_id,papel,versao,documentos)
      VALUES (?,?,?,?,?::jsonb)
      ON CONFLICT (usuario_id,versao) DO NOTHING RETURNING id`,[u.empresa_id,u.id,u.papel,versao,copia]);
  }
  async function situacao(db,u) {
    if(!info.publicado)return {pendente:false,empresa_pendente:false};
    const r=await db.get(`SELECT
      EXISTS (SELECT 1 FROM aceites_legais WHERE empresa_id=? AND usuario_id=? AND versao=?) AS aceitou,
      EXISTS (SELECT 1 FROM aceites_legais a JOIN usuarios u ON u.empresa_id=a.empresa_id AND u.id=a.usuario_id
        WHERE a.empresa_id=? AND a.versao=? AND a.papel='PROPRIETARIO' AND u.papel='PROPRIETARIO' AND u.ativo=true) AS empresa_aceitou`,
      [u.empresa_id,u.id,versao,u.empresa_id,versao]);
    return {pendente:!r?.aceitou,empresa_pendente:!r?.empresa_aceitou};
  }
  function pagina(tipo) {
    const titulo = tipo==="termos"?"Termos de Uso":"Política de Privacidade";
    const par = config[tipo].map(([t,p])=>"<section><h2>"+escapar(t)+"</h2><p>"+escapar(p)+"</p></section>").join("\n");
    const identificacao = [config.responsavel,config.documento,config.endereco].filter(Boolean).map(escapar).join(" · ");
    return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${titulo} | WorkFlow</title><link rel="icon" href="/assets/workflow-icon.png"><style>
      *{box-sizing:border-box}body{margin:0;background:#f1f6f8;color:#18304a;font:16px/1.7 system-ui,sans-serif}main{max-width:860px;margin:32px auto;padding:clamp(22px,5vw,58px);border:1px solid #dde6ea;border-radius:20px;background:white}header{display:flex;align-items:center;gap:12px;font-weight:750}header img{width:38px;height:38px;border-radius:10px}h1{font-size:clamp(28px,5vw,40px);line-height:1.15;margin:28px 0 10px}h2{font-size:20px;margin:26px 0 6px}p{margin:0 0 12px}a{color:#076d75;text-underline-offset:3px;overflow-wrap:anywhere}nav,footer{display:flex;flex-wrap:wrap;gap:18px}footer{border-top:1px solid #dbe5eb;padding-top:20px;margin-top:36px}.draft{background:#fffae8;border:1px solid #eddb9b;padding:14px;border-radius:10px;margin:22px 0}.muted{color:#586b79;font-size:14px}@media(max-width:600px){main{margin:0;border:0;border-radius:0}}@media print{body{background:white}main{border:0;margin:0;padding:0;max-width:none}footer nav{display:none}}
      </style></head><body><main><header><img src="/assets/workflow-icon.png" alt="">WorkFlow</header><h1>${titulo}</h1><p class="muted">Versão ${escapar(config.versao)} ${config.vigencia?"· Vigência: "+escapar(config.vigencia):"· Sem vigência"}</p>
      ${config.publicado?"":'<p class="draft"><strong>Minuta em revisão — sem vigência.</strong> Não representa condições definitivas de contratação. Dados jurídicos, regras e prazos pendentes de confirmação.</p>'}
      <p><strong>Responsável:</strong> ${identificacao||"Identificação jurídica pendente."}<br><strong>Contato:</strong> <a href="mailto:${escapar(config.email)}">${escapar(config.email)}</a></p>
      ${par}<footer><nav><a href="/legal/termos">Termos de Uso</a><a href="/legal/privacidade">Política de Privacidade</a><a href="/painel.html">Acessar o WorkFlow</a></nav></footer></main></body></html>`;
  }
  function instalarRotas(app){
    app.get("/legal/documentos",(_req,res)=>{res.set("Cache-Control","no-store");res.json(info);});
    for(const tipo of ["termos","privacidade"])app.get("/legal/"+tipo,(_req,res)=>{
      res.set("Cache-Control","no-store");res.set("X-Content-Type-Options","nosniff");res.set("Referrer-Policy","no-referrer");res.type("html").send(pagina(tipo));
    });
  }
  return {info,validar,registrar,situacao,pagina,instalarRotas};
}
module.exports={criarLegal,legal:criarLegal(documentos)};
