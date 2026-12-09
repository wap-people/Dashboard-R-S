import type { Session } from "@supabase/supabase-js";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";

import logoUrl from "@/assets/wap-logo.png";
import {
  type Dominio,
  listarDominios,
  listarPerfis,
  listarSalarios,
  listarVagas,
  mesclarVaga,
  type Perfil,
  type PerfilDb,
  type Salarios,
  type VagaDb,
} from "@/lib/dados";
import { Sk, SkLinhas, useAbasLiquidas, useScrollFloat } from "@/efeitos";
import { mensagemErro, supabase } from "@/lib/supabase";
import { expirouAntesDeAbrir, inativoDemais, limparAtividade, marcarAtividade } from "@/lib/sessao";
import Login from "@/Login";
import { Aviso, Botao } from "@/ui";

/*
 * Cada tela é baixada só quando é aberta, para a tela de login carregar leve.
 * Logo depois de entrar, as demais são baixadas em segundo plano (preCarregarTelas),
 * então trocar de aba continua instantâneo.
 */
const carregarPainel = () => import("@/Painel");
const carregarVagas = () => import("@/Vagas");
const carregarAdmin = () => import("@/Admin");
const Painel = lazy(carregarPainel);
const Vagas = lazy(carregarVagas);
const Usuarios = lazy(() => carregarAdmin().then((m) => ({ default: m.Usuarios })));
const Listas = lazy(() => carregarAdmin().then((m) => ({ default: m.Listas })));
const Auditoria = lazy(() => carregarAdmin().then((m) => ({ default: m.Auditoria })));

function preCarregarTelas(admin: boolean) {
  const tarefas = [carregarPainel, carregarVagas, ...(admin ? [carregarAdmin] : [])];
  const rodar = () => tarefas.forEach((t) => void t().catch(() => {}));
  if ("requestIdleCallback" in window) window.requestIdleCallback(rodar, { timeout: 3000 });
  else setTimeout(rodar, 1200);
}

/** Enquanto a tela é baixada: o mesmo esqueleto de vidro usado no carregamento. */
function TelaCarregando() {
  return (
    <div className="mx-auto max-w-[1680px] px-[14px] pt-6 pb-14 md:px-8" role="status" aria-label="Carregando">
      <div className="glass glass-strong entrar flex flex-col gap-4 p-6">
        <Sk className="sk-titulo" />
        <SkLinhas n={6} />
      </div>
    </div>
  );
}

type Tela = "painel" | "vagas" | "usuarios" | "listas" | "auditoria";

const AVISO_INATIVIDADE = "Sua sessão foi encerrada por inatividade. Entre novamente.";

function erroDaUrl(): string {
  const p = new URLSearchParams(window.location.search + "&" + window.location.hash.replace(/^#/, ""));
  const d = p.get("error_description");
  if (!d) return "";
  if (/Database error saving new user|não autorizado/i.test(d))
    return "Este e-mail não está autorizado na plataforma. Peça o cadastro ao time de People (R&B).";
  return d.replace(/\+/g, " ");
}

export default function Plataforma() {
  const [sessao, setSessao] = useState<Session | null | undefined>(undefined);
  const [perfil, setPerfil] = useState<Perfil | null | undefined>(undefined);
  const [erroLogin] = useState(erroDaUrl);
  const [aviso, setAviso] = useState("");
  const avisarInatividade = useCallback(() => setAviso(AVISO_INATIVIDADE), []);

  useEffect(() => {
    if (erroLogin) window.history.replaceState({}, "", window.location.pathname);
    let ativo = true;
    let conferido = false;
    void supabase.auth.getSession().then(async ({ data }) => {
      if (data.session && expirouAntesDeAbrir) {
        // Sessão antiga, de antes do limite de inatividade: encerra antes de mostrar qualquer dado.
        await supabase.auth.signOut({ scope: "local" }).catch(() => {});
        limparAtividade();
        if (!ativo) return;
        setAviso(AVISO_INATIVIDADE);
        conferido = true;
        setSessao(null);
        return;
      }
      if (data.session) marcarAtividade(true);
      conferido = true;
      if (ativo) setSessao(data.session);
    });
    const { data } = supabase.auth.onAuthStateChange((evento, s) => {
      if (evento === "SIGNED_OUT") limparAtividade();
      else if (evento === "SIGNED_IN" && conferido) marcarAtividade(true);
      // Até a conferência acima terminar, nenhuma sessão restaurada é exibida.
      if (conferido) setSessao(s);
    });
    return () => {
      ativo = false;
      data.subscription.unsubscribe();
    };
  }, [erroLogin]);

  useEffect(() => {
    if (!sessao) {
      setPerfil(sessao === null ? null : undefined);
      return;
    }
    setAviso("");
    void supabase.rpc("registrar_acesso").then(({ data, error }) => {
      if (error || !data || !(data as Perfil[]).length) setPerfil(null);
      else setPerfil((data as Perfil[])[0]!);
    });
  }, [sessao?.user.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (sessao === undefined || (sessao && perfil === undefined))
    return (
      <main className="flex min-h-screen items-center justify-center px-4" role="status" aria-label="Carregando">
        <div className="glass entrar flex w-full max-w-[420px] flex-col gap-4 p-8">
          <Sk className="sk-label" />
          <Sk className="sk-titulo" />
          <Sk className="sk-linha" />
          <Sk className="sk-linha curta" />
          <Sk className="sk-botao" />
        </div>
      </main>
    );

  if (!sessao) return <Login erroInicial={erroLogin || aviso} />;

  if (!perfil)
    return (
      <main className="flex min-h-screen items-center justify-center px-4">
        <div className="glass entrar flex max-w-[420px] flex-col gap-4 p-8">
          <Aviso>
            O acesso de {sessao.user.email} não está ativo na plataforma. Peça a um administrador do time de People para
            liberar.
          </Aviso>
          <Botao onClick={() => void supabase.auth.signOut()}>Sair</Botao>
        </div>
      </main>
    );

  return <Area perfil={perfil} aoExpirar={avisarInatividade} />;
}

function Area({ perfil, aoExpirar }: { perfil: Perfil; aoExpirar: () => void }) {
  const admin = perfil.papel === "admin";
  const [tela, setTela] = useState<Tela>(() => {
    const h = window.location.hash.replace("#", "") as Tela;
    return ["painel", "vagas", "usuarios", "listas", "auditoria"].includes(h) ? h : "painel";
  });
  const [vagas, setVagas] = useState<VagaDb[]>([]);
  const [dominios, setDominios] = useState<Dominio[]>([]);
  const [perfis, setPerfis] = useState<PerfilDb[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState("");
  const [atualizadoEm, setAtualizadoEm] = useState<Date | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const pendentes = useRef<Record<string, unknown>[]>([]);
  const ultimaCargaCompleta = useRef(Date.now()); // a primeira carga já está a caminho

  const [salarios, setSalarios] = useState<Salarios>(() => new Map());

  const recarregarVagas = useCallback(async () => {
    setCarregando(true);
    try {
      // Salário vem de outra tabela; se falhar, a lista de vagas aparece mesmo assim.
      const [v, s] = await Promise.all([listarVagas(), listarSalarios().catch(() => null)]);
      setVagas(v);
      if (s) setSalarios(s);
      ultimaCargaCompleta.current = Date.now();
      setAtualizadoEm(new Date());
      setErro("");
    } catch (e) {
      setErro(mensagemErro(e));
    } finally {
      setCarregando(false);
    }
  }, []);

  /** Aplica na lista só a(s) vaga(s) que mudaram, sem baixar a tabela inteira. */
  const aplicarVagas = useCallback((linhas: Record<string, unknown>[]) => {
    if (!linhas.length) return;
    setVagas((atual) => linhas.reduce(mesclarVaga, atual));
    setAtualizadoEm(new Date());
  }, []);

  const aplicarSalario = useCallback((vagaId: number, valor: number | null) => {
    setSalarios((atual) => {
      if (atual.get(vagaId) === valor && atual.has(vagaId)) return atual;
      const novo = new Map(atual);
      novo.set(vagaId, valor);
      return novo;
    });
  }, []);

  const recarregarApoio = useCallback(async () => {
    try {
      const [d, p] = await Promise.all([listarDominios(), listarPerfis()]);
      setDominios(d);
      setPerfis(p);
    } catch (e) {
      setErro(mensagemErro(e));
    }
  }, []);

  useEffect(() => {
    void recarregarVagas();
    void recarregarApoio();
    /*
     * Tempo real: quando qualquer pessoa salva uma vaga, todas as telas abertas
     * atualizam. O próprio aviso traz a vaga alterada, então ela é aplicada direto
     * na lista. A tabela inteira só é baixada de novo quando há risco de ter
     * perdido algo: aviso com erro, rajada grande de mudanças, ou conexão que caiu
     * e voltou.
     */
    let conectouAntes = false;
    const canal = supabase
      .channel("vagas-tempo-real")
      .on("postgres_changes", { event: "*", schema: "public", table: "vagas" }, (evento) => {
        const linha = evento.new as Record<string, unknown> | undefined;
        const comErro = Array.isArray((evento as { errors?: unknown }).errors) && (evento as { errors: unknown[] }).errors.length > 0;
        window.clearTimeout(timer.current);
        if (comErro || !linha || typeof linha.id !== "number") {
          pendentes.current = [];
          timer.current = window.setTimeout(() => void recarregarVagas(), 700);
          return;
        }
        pendentes.current.push(linha);
        timer.current = window.setTimeout(() => {
          const lote = pendentes.current;
          pendentes.current = [];
          if (lote.length > 50) void recarregarVagas();
          else aplicarVagas(lote);
        }, 150);
      })
      .subscribe((status) => {
        if (status !== "SUBSCRIBED") return;
        if (conectouAntes) void recarregarVagas();
        conectouAntes = true;
      });

    // Salários em canal próprio: se a tabela ainda não estiver no tempo real, o canal das vagas não é afetado.
    const canalSalario = supabase
      .channel("salarios-tempo-real")
      .on("postgres_changes", { event: "*", schema: "public", table: "vagas_salario" }, (evento) => {
        const linha = evento.new as { vaga_id?: unknown; salario?: unknown } | undefined;
        if (!linha || typeof linha.vaga_id !== "number") return;
        aplicarSalario(linha.vaga_id, linha.salario === null || linha.salario === undefined ? null : Number(linha.salario));
      })
      .subscribe();

    // Rede de segurança: ao voltar para a aba depois de um tempo fora, confere tudo.
    const aoVoltar = () => {
      if (document.visibilityState === "visible" && Date.now() - ultimaCargaCompleta.current > 5 * 60 * 1000)
        void recarregarVagas();
    };
    document.addEventListener("visibilitychange", aoVoltar);
    return () => {
      document.removeEventListener("visibilitychange", aoVoltar);
      window.clearTimeout(timer.current);
      void supabase.removeChannel(canal);
      void supabase.removeChannel(canalSalario);
    };
  }, [recarregarVagas, recarregarApoio, aplicarVagas, aplicarSalario]);

  useEffect(() => preCarregarTelas(admin), [admin]);

  // Encerramento por inatividade. O último uso é compartilhado entre abas (lib/sessao),
  // então mexer em qualquer aba da plataforma mantém todas ativas.
  useEffect(() => {
    const marcar = () => marcarAtividade();
    const eventos = ["mousemove", "keydown", "click", "touchstart", "scroll"];
    eventos.forEach((e) => window.addEventListener(e, marcar, { passive: true }));
    const conferir = () => {
      if (!inativoDemais()) return;
      aoExpirar();
      void supabase.auth.signOut({ scope: "local" });
    };
    const id = window.setInterval(conferir, 60 * 1000);
    // Computador que dormiu com a aba aberta: confere assim que a aba volta a aparecer.
    const aoVoltar = () => document.visibilityState === "visible" && conferir();
    document.addEventListener("visibilitychange", aoVoltar);
    return () => {
      eventos.forEach((e) => window.removeEventListener(e, marcar));
      document.removeEventListener("visibilitychange", aoVoltar);
      window.clearInterval(id);
    };
  }, [aoExpirar]);

  useEffect(() => {
    if (window.location.hash !== "#" + tela) window.location.hash = tela;
    const aoMudar = () => {
      const h = window.location.hash.replace("#", "") as Tela;
      if (["painel", "vagas", "usuarios", "listas", "auditoria"].includes(h)) setTela(h);
    };
    window.addEventListener("hashchange", aoMudar);
    return () => window.removeEventListener("hashchange", aoMudar);
  }, [tela]);

  useScrollFloat();
  const { listaRef, indRef } = useAbasLiquidas("menu", tela);

  const abas: { k: Tela; l: string; so?: boolean }[] = [
    { k: "painel", l: "Painel" },
    { k: "vagas", l: "Vagas" },
    { k: "usuarios", l: "Usuários", so: true },
    { k: "listas", l: "Listas", so: true },
    { k: "auditoria", l: "Auditoria", so: true },
  ];

  return (
    <div className="min-h-screen text-foreground">
      <header className="barra-fixa no-print sticky top-0 z-40">
        <div className="mx-auto flex max-w-[1680px] flex-wrap items-center gap-x-6 gap-y-2 px-[14px] py-3 md:px-8">
          <div className="flex items-center gap-3">
            <img src={logoUrl} alt="Wap | Waaw by Alok" className="h-[18px] w-auto object-contain" />
            <span className="text-[13px] font-extrabold tracking-[-0.02em]">Farol de Vagas</span>
          </div>
          <nav
            ref={listaRef}
            aria-label="Seções da plataforma"
            className="abas-liquidas flex flex-wrap gap-[2px] rounded-full bg-secondary/70 p-[3px]"
          >
            <span ref={indRef} className="tab-ind" aria-hidden="true" />
            {abas
              .filter((a) => !a.so || admin)
              .map((a) => (
                <button
                  key={a.k}
                  onClick={() => setTela(a.k)}
                  aria-current={tela === a.k ? "page" : undefined}
                  className={`rounded-full px-[14px] py-[6px] text-[12.5px] font-semibold tracking-[-0.01em] ${
                    tela === a.k ? "text-foreground" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {a.l}
                </button>
              ))}
          </nav>
          <div className="flex-1" />
          <div className="flex items-center gap-3">
            <div className="flex flex-col items-end leading-tight">
              <span className="text-[12.5px] font-bold">{perfil.nome}</span>
              <span className="text-[10.5px] font-semibold tracking-[.06em] text-subtle uppercase">
                {admin ? "Administrador" : "Recrutador"}
              </span>
            </div>
            <Botao tipo="secundario" onClick={() => void supabase.auth.signOut()}>
              Sair
            </Botao>
          </div>
        </div>
      </header>

      <Suspense fallback={<TelaCarregando />}>
      {tela === "painel" && (
        <Painel vagas={vagas} carregando={carregando} erro={erro} atualizadoEm={atualizadoEm} />
      )}
      {tela === "vagas" && (
        <>
          {erro && (
            <div className="mx-auto max-w-[1680px] px-[14px] pt-4 md:px-8">
              <Aviso>{erro}</Aviso>
            </div>
          )}
          <Vagas
            vagas={vagas}
            carregando={carregando}
            perfil={perfil}
            dominios={dominios}
            perfis={perfis}
            salarios={salarios}
            onVagaSalva={(linhas, salariosSalvos) => {
              aplicarVagas(linhas);
              salariosSalvos.forEach((s) => aplicarSalario(s.vagaId, s.valor));
            }}
          />
        </>
      )}
      {tela === "usuarios" && admin && <Usuarios perfis={perfis} onRecarregar={() => void recarregarApoio()} />}
      {tela === "listas" && admin && <Listas dominios={dominios} onRecarregar={() => void recarregarApoio()} />}
      {tela === "auditoria" && admin && <Auditoria />}
      </Suspense>
    </div>
  );
}
