"use strict";
// Pequeno cache e requisição compartilhada para evitar que healthchecks gerem
// consultas concorrentes ilimitadas. Não revela URL, versão ou dados do banco.
function criarSaude(getDb,{agora=Date.now,intervalo=10000}={}){
  let ultimo=null,pendente=null;
  async function consultar(){
    if(ultimo&&agora()-ultimo.em<intervalo)return ultimo.ok;
    if(!pendente){
      pendente=(async()=>{
        let ok=false;
        try{const db=getDb();if(db){await db.get("SELECT 1 AS ok");ok=true;}}catch{}
        ultimo={ok,em:agora()};return ok;
      })().finally(()=>{pendente=null;});
    }
    return pendente;
  }
  return async (_req,res)=>{
    res.set("Cache-Control","no-store");
    const ok=await consultar();
    res.status(ok?200:503).json({status:ok?"ok":"indisponivel"});
  };
}
module.exports={criarSaude};
