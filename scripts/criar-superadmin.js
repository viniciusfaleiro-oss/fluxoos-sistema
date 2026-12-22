// Execute apenas no terminal autorizado do projeto. Não coloque a senha no código.
const bcrypt=require("bcryptjs");
const {conectarBanco}=require("../database");
const {validarSenha}=require("../comercial");
(async()=>{
  const email=String(process.env.SUPERADMIN_EMAIL||"").trim().toLowerCase();
  const nome=String(process.env.SUPERADMIN_NOME||"Administrador WorkFlow").trim();
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254||!nome||nome.length>150)throw new Error("Informe SUPERADMIN_EMAIL válido.");
  const senha=validarSenha(process.env.SUPERADMIN_PASSWORD);
  const hash=await bcrypt.hash(senha,12);
  const db=await conectarBanco();
  const redefinir=process.argv.includes("--redefinir");
  await db.transacao(async tx=>{
    await tx.get("SELECT pg_advisory_xact_lock(68191712)");
    const existente=await tx.get("SELECT id FROM superadmins WHERE email=? FOR UPDATE",[email]);
    if(existente){
      if(!redefinir)throw new Error("Esse Superadmin já existe. Para redefinir, use --redefinir explicitamente.");
      await tx.run("UPDATE superadmins SET senha_hash=?,ativo=true,versao_sessao=versao_sessao+1 WHERE id=?",[hash,existente.id]);
    }else{
      const qualquer=await tx.get("SELECT id FROM superadmins LIMIT 1");
      if(qualquer)throw new Error("Já há um Superadmin. Por segurança, o comando não cria outra conta.");
      await tx.run("INSERT INTO superadmins(nome,email,senha_hash) VALUES (?,?,?)",[nome,email,hash]);
    }
  });
  console.log("Superadmin configurado com sucesso.");
  process.exit(0);
})().catch(e=>{console.error(e.statusOS?e.message:e.code||e.message);process.exit(1);});
