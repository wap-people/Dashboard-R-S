import { useMemo, useState } from "react";

import {
  baixarCsv,
  dataBR,
  dataHoraBR,
  diasDesde,
  type Dominio,
  encerrada,
  formatarSalario,
  type Perfil,
  type PerfilDb,
  type Salarios,
  type VagaDb,
} from "@/lib/dados";
import { Numero, SkLinhas } from "@/efeitos";
import { mensagemErro, supabase } from "@/lib/supabase";
import { Botao, corStatus, inputCls, Pilula } from "@/ui";
import VagaForm, { type SalarioSalvo } from "@/VagaForm";

const POR_PAGINA = 50;

type Coluna = "id" | "cargo" | "unidade" | "area" | "recrutador" | "status" | "etapa" | "salario" | "abertura" | "dias";
type Ordem = { col: Coluna; dir: 1 | -1 } | null;

const COLUNAS: { col: Coluna; rotulo: string; direita?: boolean }[] = [
  { col: "id", rotulo: "Nº" },
  { col: "cargo", rotulo: "Cargo" },
  { col: "unidade", rotulo: "Unidade" },
  { col: "area", rotulo: "Área" },
  { col: "recrutador", rotulo: "Recrutador" },
  { col: "status", rotulo: "Status" },
  { col: "etapa", rotulo: "Etapa" },
  { col: "salario", rotulo: "Salário", direita: true },
  { col: "abertura", rotulo: "Abertura", direita: true },
  { col: "dias", rotulo: "Dias", direita: true },
];

type FiltroStatus = "andamento" | "todas" | string;

function valorOrdem(v: VagaDb, col: Coluna, salarios: Salarios): string | number | null {
  switch (col) {
    case "id": return v.id;
    case "salario": return salarios.get(v.id) ?? null;
    case "abertura": return v.data_abertura || null;   // AAAA-MM-DD ordena certo como texto
    case "dias": return diasDesde(v.data_abertura, v.data_fechamento) ?? null;
    case "cargo": return v.cargo || null;
    default: return (v[col] as string | null) || null;
  }
}

const norm = (s: string | null | undefined) =>
  (s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "");

export default function Vagas({
  vagas,
  carregando = false,
  perfil,
  dominios,
  perfis,
  salarios,
  onVagaSalva,
}: {
  vagas: VagaDb[];
  carregando?: boolean;
  perfil: Perfil;
  dominios: Dominio[];
  perfis: PerfilDb[];
  salarios: Salarios;
  onVagaSalva: (linhas: Record<string, unknown>[], salarios: SalarioSalvo[]) => void;
}) {
  const admin = perfil.papel === "admin";
  const [busca, setBusca] = useState("");
  const [status, setStatus] = useState<FiltroStatus>("andamento");
  const [unidade, setUnidade] = useState("");
  const [recrutador, setRecrutador] = useState("");
  const [verExcluidas, setVerExcluidas] = useState(false);
  const [pagina, setPagina] = useState(0);
  // Formulário aberto: vaga existente, vaga nova, ou nova a partir de outra (Duplicar).
  const [aberta, setAberta] = useState<VagaDb | null | "nova" | { modelo: VagaDb; salario: string }>(null);
  const [aviso, setAviso] = useState("");
  const [erroExport, setErroExport] = useState("");
  const [ordem, setOrdem] = useState<Ordem>(null);

  // 1º clique: crescente · 2º: decrescente · 3º: volta à ordem padrão (abertura mais recente).
  const alternarOrdem = (col: Coluna) => {
    setOrdem((o) => (!o || o.col !== col ? { col, dir: 1 } : o.dir === 1 ? { col, dir: -1 } : null));
    setPagina(0);
  };

  const unidades = useMemo(() => [...new Set(vagas.map((v) => v.unidade))].sort(), [vagas]);
  const recrutadores = useMemo(
    () => [...new Set(vagas.map((v) => v.recrutador).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b, "pt-BR")),
    [vagas],
  );
  const statusLista = useMemo(
    () => dominios.filter((d) => d.categoria === "status").map((d) => d.valor),
    [dominios],
  );

  const filtradas = useMemo(() => {
    const q = norm(busca.trim());
    return vagas
      .filter((v) => (verExcluidas ? !!v.excluida_em : !v.excluida_em))
      .filter((v) =>
        status === "todas" ? true : status === "andamento" ? !encerrada(v.status) : v.status === status,
      )
      .filter((v) => !unidade || v.unidade === unidade)
      .filter((v) => !recrutador || v.recrutador === recrutador)
      .filter(
        (v) =>
          !q ||
          String(v.id) === q ||
          [v.cargo, v.area, v.requisitante, v.contratado, v.substituido, v.cod_pandape, v.recrutador].some((x) =>
            norm(x).includes(q),
          ),
      )
      .sort((a, b) => {
        const padrao = (b.data_abertura || "").localeCompare(a.data_abertura || "") || b.id - a.id;
        if (!ordem) return padrao;
        const va = valorOrdem(a, ordem.col, salarios);
        const vb = valorOrdem(b, ordem.col, salarios);
        // Vazio fica sempre no fim, nas duas direções.
        const vazioA = va === null || va === "";
        const vazioB = vb === null || vb === "";
        if (vazioA || vazioB) return vazioA === vazioB ? padrao : vazioA ? 1 : -1;
        const cmp =
          typeof va === "number" && typeof vb === "number"
            ? va - vb
            : String(va).localeCompare(String(vb), "pt-BR", { sensitivity: "base", numeric: true });
        return cmp * ordem.dir || padrao;
      });
  }, [vagas, busca, status, unidade, recrutador, verExcluidas, ordem, salarios]);

  const total = filtradas.length;
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const pag = Math.min(pagina, paginas - 1);
  const visiveis = filtradas.slice(pag * POR_PAGINA, (pag + 1) * POR_PAGINA);

  const exportar = async () => {
    setErroExport("");
    const cab = [
      "Nº",
      "Data Abertura",
      "Cód Pandapé",
      "Recrutador",
      "Unidade",
      "Requisitante",
      "Área",
      "Prioridade",
      "Base vagas",
      "Vaga",
      "Tipo de Vaga",
      "Substituição",
      "Status do Processo",
      "Etapa atual",
      "Publicação",
      "Regime",
      "Salário",
      "Turno",
      "Contratado",
      "Data Fechamento",
      "Admissão",
      "Origem",
      "QTD",
      "Comentários",
      "Atualizado em",
    ];
    const linhas = filtradas.map((v) => [
      v.id,
      dataBR(v.data_abertura),
      v.cod_pandape,
      v.recrutador,
      v.unidade,
      v.requisitante,
      v.area,
      v.prioridade,
      v.base,
      v.cargo,
      v.tipo_vaga,
      v.substituido,
      v.status,
      v.etapa,
      v.publicacao,
      v.regime,
      salarios.get(v.id)?.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) ?? "",
      v.turno,
      v.contratado,
      dataBR(v.data_fechamento),
      dataBR(v.data_admissao),
      v.origem,
      v.quantidade,
      v.observacoes,
      dataHoraBR(v.atualizado_em),
    ]);
    const { error: erroLog } = await supabase.rpc("registrar_exportacao", {
      p_tela: "vagas",
      p_linhas: linhas.length,
      p_filtros: { busca, status, unidade, recrutador, excluidas: verExcluidas },
    });
    if (erroLog) return setErroExport("Não foi possível registrar a exportação na auditoria. " + mensagemErro(erroLog));
    baixarCsv(`farol-de-vagas-${new Date().toISOString().slice(0, 10)}.csv`, cab, linhas);
  };

  const cols =
    "56px minmax(0,2fr) minmax(0,1.1fr) minmax(0,1.1fr) minmax(0,.9fr) 110px minmax(0,1.2fr) 118px 100px 64px";

  return (
    <div className="mx-auto max-w-[1680px] px-[14px] pt-4 pb-14 md:px-8">
      <div className="flex flex-wrap items-end justify-between gap-4 pb-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-[26px] leading-none font-black tracking-[-0.03em]">Vagas</h1>
          <span className="text-[12.5px] font-medium text-muted-foreground">
            <Numero valor={total.toLocaleString("pt-BR")} /> vagas no filtro · clique em uma linha para editar
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          <Botao onClick={() => void exportar()}>Exportar planilha (CSV)</Botao>
          <Botao tipo="primario" onClick={() => setAberta("nova")}>
            + Nova vaga
          </Botao>
        </div>
      </div>
      {erroExport && <p className="mb-3 text-xs font-semibold text-destructive">{erroExport}</p>}
      {aviso && (
        <p role="status" className="entrar mb-3 flex items-center gap-3 text-[12.5px] font-semibold text-foreground">
          {aviso}
          <button type="button" className="btn text-[11.5px] text-muted-foreground underline" onClick={() => setAviso("")}>
            ok
          </button>
        </p>
      )}

      <div className="glass glass-strong glass-sm entrar grid grid-cols-1 gap-2 p-3 md:grid-cols-[2fr_1fr_1fr_1fr_auto]">
        <input
          className={inputCls}
          placeholder="Buscar por cargo, área, requisitante, contratado, nº..."
          value={busca}
          onChange={(e) => {
            setBusca(e.target.value);
            setPagina(0);
          }}
        />
        <select
          className={inputCls}
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPagina(0);
          }}
        >
          <option value="andamento">Em andamento (Aberta e Stand By)</option>
          <option value="todas">Todos os status</option>
          {statusLista.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select
          className={inputCls}
          value={unidade}
          onChange={(e) => {
            setUnidade(e.target.value);
            setPagina(0);
          }}
        >
          <option value="">Todas as unidades</option>
          {unidades.map((u) => (
            <option key={u}>{u}</option>
          ))}
        </select>
        <select
          className={inputCls}
          value={recrutador}
          onChange={(e) => {
            setRecrutador(e.target.value);
            setPagina(0);
          }}
        >
          <option value="">Todos os recrutadores</option>
          {recrutadores.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
        <div className="flex items-center gap-2">
          {perfil.nome_recrutador && (
            <Botao
              tipo={recrutador === perfil.nome_recrutador ? "primario" : "secundario"}
              onClick={() => {
                setRecrutador(recrutador === perfil.nome_recrutador ? "" : (perfil.nome_recrutador as string));
                setPagina(0);
              }}
            >
              Minhas vagas
            </Botao>
          )}
          {admin && (
            <label className="flex items-center gap-1 text-[11.5px] font-semibold text-muted-foreground">
              <input
                type="checkbox"
                checked={verExcluidas}
                onChange={(e) => {
                  setVerExcluidas(e.target.checked);
                  setPagina(0);
                }}
              />
              Excluídas
            </label>
          )}
        </div>
      </div>

      <section className="glass glass-strong entrar mt-3 overflow-hidden" style={{ animationDelay: "70ms" }}>
        <div className="overflow-x-auto">
          <div className="min-w-[1100px]">
            <div
              role="row"
              className="grid border-b border-border bg-surface-alt text-[10.5px] font-bold tracking-[.07em] text-muted-foreground uppercase"
              style={{ gridTemplateColumns: cols }}
            >
              {COLUNAS.map(({ col, rotulo, direita }) => {
                const ativa = ordem?.col === col;
                const seta = !ativa ? "↕" : ordem.dir === 1 ? "↑" : "↓";
                return (
                  <span
                    key={col}
                    role="columnheader"
                    aria-sort={!ativa ? "none" : ordem.dir === 1 ? "ascending" : "descending"}
                  >
                    <button
                      type="button"
                      onClick={() => alternarOrdem(col)}
                      title={`Ordenar por ${rotulo.toLowerCase()}`}
                      className={`group flex w-full items-center gap-1 px-3 py-[10px] uppercase transition-colors hover:text-foreground ${
                        direita ? "justify-end text-right" : "text-left"
                      } ${ativa ? "text-foreground" : ""}`}
                    >
                      {rotulo}
                      <span
                        aria-hidden="true"
                        className={`text-[11px] leading-none ${ativa ? "opacity-100" : "opacity-0 group-hover:opacity-50 group-focus-visible:opacity-50"}`}
                      >
                        {seta}
                      </span>
                    </button>
                  </span>
                );
              })}
            </div>
            {carregando && vagas.length === 0 && <SkLinhas n={10} />}
            <div className="lista-cascata">
            {visiveis.map((v) => {
              const dias = diasDesde(v.data_abertura, v.data_fechamento);
              return (
                <button
                  key={v.id}
                  onClick={() => setAberta(v)}
                  className="tnum grid w-full items-center border-b border-hairline text-left text-[12.5px] font-medium hover:bg-surface-alt"
                  style={{ gridTemplateColumns: cols }}
                >
                  <span className="px-3 py-[10px] text-subtle">{v.id}</span>
                  <span className="truncate px-3 py-[10px] font-semibold" title={v.cargo}>
                    {v.cargo}
                  </span>
                  <span className="truncate px-3 py-[10px]">{v.unidade}</span>
                  <span className="truncate px-3 py-[10px] text-muted-foreground">{v.area}</span>
                  <span className="truncate px-3 py-[10px]">{v.recrutador}</span>
                  <span className="px-3 py-[8px]">
                    <Pilula texto={v.status} cor={corStatus(v.status)} />
                  </span>
                  <span className="truncate px-3 py-[10px] text-muted-foreground">{v.etapa}</span>
                  <span className="truncate px-3 py-[10px] text-right">
                    {salarios.get(v.id) != null ? formatarSalario(salarios.get(v.id)) : <span className="text-faint">—</span>}
                  </span>
                  <span className="px-3 py-[10px] text-right">{dataBR(v.data_abertura)}</span>
                  <span
                    className={`px-3 py-[10px] text-right font-bold ${
                      !encerrada(v.status) && (dias ?? 0) > 25 ? "text-accent" : ""
                    }`}
                  >
                    {dias ?? ""}
                  </span>
                </button>
              );
            })}
            </div>
            {visiveis.length === 0 && !(carregando && vagas.length === 0) && (
              <p className="px-4 py-8 text-center text-[12.5px] font-medium text-muted-foreground">
                Nenhuma vaga encontrada com esses filtros.
              </p>
            )}
          </div>
        </div>
        {paginas > 1 && (
          <div className="flex items-center justify-between gap-2 px-4 py-3 text-[12px] font-semibold">
            <span className="text-subtle">
              Página {pag + 1} de {paginas}
            </span>
            <div className="flex gap-2">
              <Botao disabled={pag === 0} onClick={() => setPagina(pag - 1)}>
                Anterior
              </Botao>
              <Botao disabled={pag >= paginas - 1} onClick={() => setPagina(pag + 1)}>
                Próxima
              </Botao>
            </div>
          </div>
        )}
      </section>
      <p className="mt-3 text-[11px] font-medium text-faint">
        Dias = dias corridos desde a abertura (até o fechamento, quando houver). Em destaque, vagas em andamento acima
        da meta de 25 dias.
      </p>

      {aberta && (
        <VagaForm
          key={aberta === "nova" ? "nova" : "modelo" in aberta ? `copia-${aberta.modelo.id}` : `vaga-${aberta.id}`}
          vaga={aberta === "nova" || "modelo" in aberta ? null : aberta}
          modelo={aberta !== "nova" && "modelo" in aberta ? aberta.modelo : null}
          salarioModelo={aberta !== "nova" && "modelo" in aberta ? aberta.salario : ""}
          perfil={perfil}
          dominios={dominios}
          perfis={perfis}
          onFechar={() => setAberta(null)}
          onDuplicar={(modelo, salario) => setAberta({ modelo, salario })}
          onSalvo={(linhas, salariosSalvos) => {
            const nova = aberta === "nova" || "modelo" in aberta;
            setAberta(null);
            onVagaSalva(linhas, salariosSalvos);
            if (nova && linhas.length) {
              const ids = linhas.map((l) => l.id as number).sort((a, b) => a - b);
              setAviso(
                ids.length === 1
                  ? `Vaga nº ${ids[0]} cadastrada.`
                  : `${ids.length} vagas cadastradas: nº ${ids[0]} a ${ids[ids.length - 1]}.`,
              );
              // As novas aparecem no topo: volta à ordem padrão e à primeira página.
              setOrdem(null);
              setPagina(0);
            }
          }}
        />
      )}
    </div>
  );
}
