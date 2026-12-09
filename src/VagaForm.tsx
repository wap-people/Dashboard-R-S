import { useEffect, useMemo, useRef, useState } from "react";

import { animar, Bolha, confete, esperar, SkLinhas, useAbasLiquidas } from "@/efeitos";
import {
  CAMPOS_EDITAVEIS,
  COLUNAS_VAGA,
  type CampoEditavel,
  type Categoria,
  dataHoraBR,
  type Dominio,
  hoje,
  type Perfil,
  type PerfilDb,
  ROTULO,
  type VagaDb,
} from "@/lib/dados";
import { mensagemErro, supabase } from "@/lib/supabase";
import { Aviso, Botao, inputCls, Modal, Rotulo } from "@/ui";

type Form = Record<CampoEditavel, string>;

type Evento = {
  id: number;
  em: string;
  acao: string;
  usuario_email: string | null;
  campos: string[] | null;
  antes: Record<string, unknown> | null;
  depois: Record<string, unknown> | null;
  tabela: string;
};

const vazio = (): Form =>
  Object.fromEntries(CAMPOS_EDITAVEIS.map((c) => [c, ""])) as Form;

const paraForm = (v: VagaDb | null, perfil: Perfil): Form => {
  if (!v) {
    const f = vazio();
    f.status = "Aberta";
    f.etapa = "Alinhamento";
    f.quantidade = "1";
    f.data_abertura = hoje();
    f.recrutador = perfil.nome_recrutador || "";
    return f;
  }
  const f = vazio();
  for (const c of CAMPOS_EDITAVEIS) {
    const val = (v as unknown as Record<string, unknown>)[c];
    f[c] = val === null || val === undefined ? "" : String(val);
  }
  return f;
};

const fmtValor = (v: unknown) => {
  if (v === null || v === undefined || v === "") return "(vazio)";
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const [a, m, d] = v.split("-");
    return `${d}/${m}/${a}`;
  }
  return String(v);
};

/**
 * Base para duplicar: mantém o que define a posição (cargo, área, unidade,
 * requisitante, recrutador, tipo, regime, base, turno, publicação...) e zera o
 * que é de cada processo (status, etapa, datas, contratado, substituído,
 * código Pandapé, origem e observações).
 */
const paraDuplicar = (modelo: VagaDb, perfil: Perfil): Form => {
  const f = paraForm(modelo, perfil);
  f.status = "Aberta";
  f.etapa = "Alinhamento";
  f.data_abertura = hoje();
  for (const c of ["data_fechamento", "data_admissao", "contratado", "substituido", "cod_pandape", "origem", "observacoes"] as const)
    if (c in f) f[c as CampoEditavel] = "";
  return f;
};

/** Quantas vagas iguais dá para cadastrar de uma vez. */
const MAX_LOTE = 50;

export type SalarioSalvo = { vagaId: number; valor: number | null };

export default function VagaForm({
  vaga,
  modelo = null,
  salarioModelo = "",
  perfil,
  dominios,
  perfis,
  onFechar,
  onSalvo,
  onDuplicar,
}: {
  vaga: VagaDb | null;
  /** Vaga usada como ponto de partida de uma nova (botão Duplicar). */
  modelo?: VagaDb | null;
  /** Salário da vaga modelo, já formatado (ex.: "3.500,00"). */
  salarioModelo?: string;
  perfil: Perfil;
  dominios: Dominio[];
  perfis: PerfilDb[];
  onFechar: () => void;
  onSalvo: (linhas: Record<string, unknown>[], salarios: SalarioSalvo[]) => void;
  onDuplicar?: (modelo: VagaDb, salario: string) => void;
}) {
  const admin = perfil.papel === "admin";
  const [form, setForm] = useState<Form>(() => (!vaga && modelo ? paraDuplicar(modelo, perfil) : paraForm(vaga, perfil)));
  // Na duplicação o salário já vem preenchido e conta como novo (será gravado).
  const [salario, setSalario] = useState(!vaga && modelo ? salarioModelo : "");
  const [salarioOrig, setSalarioOrig] = useState("");
  const [copias, setCopias] = useState("1");
  const nCopias = vaga ? 1 : Math.min(MAX_LOTE, Math.max(1, Math.floor(Number(copias) || 1)));
  const [aba, setAba] = useState<"dados" | "historico">("dados");
  const [abaAlvo, setAbaAlvo] = useState<"dados" | "historico">("dados");
  const [lado, setLado] = useState<"" | "entra-dir" | "entra-esq">("");
  const conteudoRef = useRef<HTMLDivElement>(null);
  const { listaRef, indRef } = useAbasLiquidas("vaga-abas", abaAlvo);

  // Deslize entre as abas. O conteúdo do modal não é vidro (o painel do modal é),
  // então pode sair por opacidade sem apagar o desfoque de ninguém.
  const irParaAba = async (nova: "dados" | "historico") => {
    if (nova === abaAlvo) return;
    setAbaAlvo(nova);
    const dir = nova === "historico" ? 1 : -1;
    const a = animar(
      conteudoRef.current,
      [{ opacity: 1, transform: "none" }, { opacity: 0, transform: `translateX(${-dir * 36}px)` }],
      { duration: 160, easing: "cubic-bezier(.4,0,1,1)", fill: "forwards" },
    );
    await esperar(a);
    // Sem cancelar a saída: o invólucro tem key={aba}, então o React troca o
    // elemento inteiro e o novo já nasce com a animação de entrada.
    setLado(dir > 0 ? "entra-dir" : "entra-esq");
    setAba(nova);
  };
  const [erro, setErro] = useState("");
  const [conflito, setConflito] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [historico, setHistorico] = useState<Evento[] | null>(null);
  const [motivo, setMotivo] = useState("");
  const [confirmarExclusao, setConfirmarExclusao] = useState(false);

  const original = useMemo(() => paraForm(vaga, perfil), [vaga, perfil]);
  const alterado = CAMPOS_EDITAVEIS.some((c) => form[c] !== original[c]) || salario !== salarioOrig;

  useEffect(() => {
    if (!vaga) return;
    void supabase
      .from("vagas_salario")
      .select("salario")
      .eq("vaga_id", vaga.id)
      .maybeSingle()
      .then(({ data }) => {
        const s =
          data?.salario === null || data?.salario === undefined
            ? ""
            : Number(data.salario).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        setSalario(s);
        setSalarioOrig(s);
      });
  }, [vaga]);

  useEffect(() => {
    if (aba !== "historico" || !vaga) return;
    // O banco decide o que cada um vê da trilha (salário entra para todos os usuários ativos).
    const filtro = `and(tabela.eq.vagas,registro_id.eq.${vaga.id}),and(tabela.eq.vagas_salario,registro_id.eq.${vaga.id})`;
    void supabase
      .from("auditoria")
      .select("id,em,acao,usuario_email,campos,antes,depois,tabela")
      .or(filtro)
      .order("em", { ascending: false })
      .limit(200)
      .then(({ data, error }) => {
        if (error) setErro(mensagemErro(error));
        setHistorico((data ?? []) as Evento[]);
      });
  }, [aba, vaga]);

  const opcoes = (cat: Categoria, atual: string) => {
    const lista = dominios.filter((d) => d.categoria === cat && d.ativo).map((d) => d.valor);
    if (atual && !lista.includes(atual)) lista.push(atual);
    return lista;
  };

  const recrutadores = useMemo(() => {
    const nomes = perfis.filter((p) => p.ativo && p.nome_recrutador).map((p) => p.nome_recrutador as string);
    if (form.recrutador && !nomes.includes(form.recrutador)) nomes.push(form.recrutador);
    return nomes.sort((a, b) => a.localeCompare(b, "pt-BR"));
  }, [perfis, form.recrutador]);

  const set = (c: CampoEditavel, v: string) => {
    setForm((f) => {
      const n = { ...f, [c]: v };
      // Ajuda: fechar a vaga já sugere a data de hoje.
      if (c === "status" && v === "Fechada" && !f.data_fechamento) n.data_fechamento = hoje();
      if (c === "status" && (v === "Aberta" || v === "Stand By")) n.data_fechamento = "";
      return n;
    });
  };

  const montarPayload = () => {
    const p: Record<string, unknown> = {};
    for (const c of CAMPOS_EDITAVEIS) {
      if (vaga && form[c] === original[c]) continue;
      const v = form[c].trim();
      p[c] = c === "quantidade" ? (v ? Number(v) : 1) : v === "" ? null : v;
    }
    if (p.tipo_vaga !== undefined && p.tipo_vaga !== "Substituição" && form.substituido) p.substituido = null;
    return p;
  };

  const salvar = async () => {
    setErro("");
    setConflito(false);
    if (!form.cargo.trim()) return setErro("Informe o cargo.");
    if (!form.unidade) return setErro("Escolha a unidade.");
    const num = salario.trim() === "" ? null : Number(salario.replace(/\./g, "").replace(",", "."));
    if (num !== null && isNaN(num)) return setErro("Salário inválido. Use apenas números, por exemplo 3500,00.");
    if (!vaga && String(nCopias) !== copias.trim())
      return setErro(`Informe quantas vagas cadastrar: um número de 1 a ${MAX_LOTE}.`);
    setSalvando(true);
    try {
      const payload = montarPayload();
      let ids: number[] = vaga ? [vaga.id] : [];
      let salvas: Record<string, unknown>[] = [];
      const salariosSalvos: SalarioSalvo[] = [];
      if (!vaga) {
        // Lote: uma única chamada grava todas as cópias (o banco audita cada uma).
        const { data, error } = await supabase
          .from("vagas")
          .insert(Array.from({ length: nCopias }, () => ({ ...payload })))
          .select(COLUNAS_VAGA);
        if (error) throw error;
        salvas = (data ?? []) as unknown as Record<string, unknown>[];
        ids = salvas.map((s) => s.id as number);
      } else if (Object.keys(payload).length) {
        const { data, error } = await supabase
          .from("vagas")
          .update(payload)
          .eq("id", vaga.id)
          .eq("versao", vaga.versao)
          .select(COLUNAS_VAGA);
        if (error) throw error;
        if (!data || data.length === 0) {
          setConflito(true);
          setSalvando(false);
          return;
        }
        salvas = [data[0] as Record<string, unknown>];
      }
      // Salário: na vaga nova só grava se foi informado; na edição, se mudou.
      if (ids.length && salario !== salarioOrig && (vaga || num !== null)) {
        const { error } = await supabase
          .from("vagas_salario")
          .upsert(ids.map((vaga_id) => ({ vaga_id, salario: num })));
        if (error) {
          // As vagas já foram gravadas: mostra na lista e avisa do salário.
          onSalvo(salvas, []);
          throw new Error(`As vagas foram salvas, mas o salário não: ${mensagemErro(error)} Abra a vaga e tente de novo.`);
        }
        salariosSalvos.push(...ids.map((vagaId) => ({ vagaId, valor: num })));
      }
      // Vaga que acabou de ser fechada: alguém foi contratado. Confete.
      if (form.status === "Fechada" && vaga?.status !== "Fechada") confete();
      onSalvo(salvas, salariosSalvos);
    } catch (e) {
      setErro(mensagemErro(e));
    } finally {
      setSalvando(false);
    }
  };

  const excluir = async (restaurar: boolean) => {
    if (!vaga) return;
    setErro("");
    if (!restaurar && motivo.trim().length < 5) return setErro("Descreva o motivo da exclusão (mínimo 5 caracteres).");
    setSalvando(true);
    const { data, error } = await supabase
      .from("vagas")
      .update(
        restaurar
          ? { excluida_em: null, motivo_exclusao: null }
          : { excluida_em: new Date().toISOString(), motivo_exclusao: motivo.trim() },
      )
      .eq("id", vaga.id)
      .eq("versao", vaga.versao)
      .select(COLUNAS_VAGA);
    setSalvando(false);
    if (error) return setErro(mensagemErro(error));
    if (!data?.length) return setConflito(true);
    onSalvo([data[0] as Record<string, unknown>], []);
  };

  const campoTexto = (c: CampoEditavel, extra?: { obrigatorio?: boolean; tipo?: string; max?: number }) => (
    <Rotulo texto={ROTULO[c] ?? c} obrigatorio={extra?.obrigatorio}>
      <input
        className={inputCls}
        type={extra?.tipo ?? "text"}
        maxLength={extra?.max ?? 200}
        value={form[c]}
        min={extra?.tipo === "number" ? 1 : undefined}
        max={extra?.tipo === "date" && c === "data_fechamento" ? hoje() : undefined}
        onChange={(e) => set(c, e.target.value)}
      />
    </Rotulo>
  );

  const campoLista = (c: CampoEditavel, cat: Categoria, obrigatorio?: boolean) => (
    <Rotulo texto={ROTULO[c] ?? c} obrigatorio={obrigatorio}>
      <select className={inputCls} value={form[c]} onChange={(e) => set(c, e.target.value)}>
        <option value="">{obrigatorio ? "Selecione" : "(não informado)"}</option>
        {opcoes(cat, form[c]).map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </Rotulo>
  );

  const excluida = !!vaga?.excluida_em;

  return (
    <Modal
      titulo={vaga ? `Vaga nº ${vaga.id} · ${vaga.cargo}` : modelo ? `Nova vaga · cópia da nº ${modelo.id}` : "Nova vaga"}
      subtitulo={
        vaga
          ? `Última alteração em ${dataHoraBR(vaga.atualizado_em)} · versão ${vaga.versao}${
              vaga.linha_planilha ? ` · linha ${vaga.linha_planilha} da planilha antiga` : ""
            }`
          : modelo
            ? "Dados da posição copiados; status, datas, contratado e observações começam em branco. Revise e salve."
            : "Campos com * são obrigatórios"
      }
      onFechar={() => {
        if (!alterado || window.confirm("Descartar as alterações não salvas?")) onFechar();
      }}
      rodape={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Bolha visivel={admin && !!vaga && !excluida && !confirmarExclusao}>
              <Botao tipo="perigo" onClick={() => setConfirmarExclusao(true)}>
                Excluir vaga
              </Botao>
            </Bolha>
            {admin && vaga && excluida && (
              <Botao tipo="secundario" carregando={salvando} onClick={() => void excluir(true)}>
                Restaurar vaga
              </Botao>
            )}
            {confirmarExclusao && (
              <input
                className={`${inputCls} w-[260px]`}
                placeholder="Motivo da exclusão"
                value={motivo}
                onChange={(e) => setMotivo(e.target.value)}
                maxLength={300}
              />
            )}
            <Bolha visivel={confirmarExclusao}>
              <Botao tipo="perigo" carregando={salvando} onClick={() => void excluir(false)}>
                Confirmar exclusão
              </Botao>
            </Bolha>
            <Bolha visivel={confirmarExclusao}>
              <Botao tipo="link" onClick={() => setConfirmarExclusao(false)}>
                Cancelar
              </Botao>
            </Bolha>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {vaga && !excluida && onDuplicar && (
              <Botao
                disabled={alterado}
                title={alterado ? "Salve ou descarte as alterações antes de duplicar" : "Abrir uma nova vaga com os dados desta"}
                onClick={() => onDuplicar(vaga, salarioOrig)}
              >
                Duplicar
              </Botao>
            )}
            {!vaga && (
              <label className="flex items-center gap-2 text-[12px] font-semibold text-muted-foreground">
                Criar quantas vagas
                <input
                  className={`${inputCls} w-[72px] text-center`}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={MAX_LOTE}
                  value={copias}
                  title={`Cadastra de uma vez até ${MAX_LOTE} vagas iguais, cada uma com seu número`}
                  onChange={(e) => setCopias(e.target.value)}
                />
              </label>
            )}
            <Botao onClick={onFechar}>Fechar</Botao>
            {!excluida && (
              <Botao tipo="primario" disabled={!!vaga && !alterado} carregando={salvando} onClick={() => void salvar()}>
                {salvando
                  ? "Salvando..."
                  : vaga
                    ? "Salvar alterações"
                    : String(nCopias) !== copias.trim()
                      ? "Cadastrar vagas"
                      : nCopias > 1
                        ? `Cadastrar ${nCopias} vagas`
                      : "Cadastrar vaga"}
              </Botao>
            )}
          </div>
        </div>
      }
    >
      {vaga && (
        <div
          ref={listaRef}
          role="tablist"
          aria-label="Seções da vaga"
          className="abas-liquidas mb-4 flex gap-[2px] self-start rounded-full bg-secondary/70 p-[3px]"
          style={{ width: "fit-content" }}
        >
          <span ref={indRef} className="tab-ind" aria-hidden="true" />
          {(["dados", "historico"] as const).map((k) => (
            <button
              key={k}
              role="tab"
              aria-selected={abaAlvo === k}
              onClick={() => void irParaAba(k)}
              className={`rounded-full px-4 py-[6px] text-[12px] font-semibold ${
                abaAlvo === k ? "text-foreground" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {k === "dados" ? "Dados da vaga" : "Histórico de alterações"}
            </button>
          ))}
        </div>
      )}

      {erro && (
        <div className="mb-4">
          <Aviso>{erro}</Aviso>
        </div>
      )}
      {conflito && (
        <div className="mb-4">
          <Aviso>
            Outra pessoa alterou esta vaga enquanto você editava, então nada foi gravado para não sobrescrever o
            trabalho dela. Feche, abra a vaga de novo e refaça a alteração.
          </Aviso>
        </div>
      )}
      {excluida && (
        <div className="mb-4">
          <Aviso tipo="info">
            Vaga excluída em {dataHoraBR(vaga?.excluida_em)}. Motivo: {vaga?.motivo_exclusao}. Ela não aparece no
            painel nem para os recrutadores.
          </Aviso>
        </div>
      )}

      <div ref={conteudoRef} key={aba} className={lado}>
      {aba === "dados" ? (
        <fieldset disabled={excluida} className="flex flex-col gap-5">
          <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="md:col-span-2">{campoTexto("cargo", { obrigatorio: true })}</div>
            {campoTexto("area")}
            {campoLista("unidade", "unidade", true)}
            {campoTexto("requisitante")}
            <Rotulo texto="Recrutador">
              <select className={inputCls} value={form.recrutador} onChange={(e) => set("recrutador", e.target.value)}>
                <option value="">(não informado)</option>
                {recrutadores.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </Rotulo>
            {campoLista("tipo_vaga", "tipo_vaga")}
            {form.tipo_vaga === "Substituição" ? (
              campoTexto("substituido", { obrigatorio: true })
            ) : (
              <div className="hidden md:block" />
            )}
            {campoTexto("quantidade", { tipo: "number" })}
            {campoLista("regime", "regime")}
            {campoLista("base", "base")}
            {campoLista("turno", "turno")}
            {campoLista("prioridade", "prioridade")}
            {campoLista("publicacao", "publicacao")}
            {campoTexto("cod_pandape", { max: 40 })}
          </section>

          <section className="grid grid-cols-1 gap-4 border-t border-border pt-5 md:grid-cols-3">
            {campoLista("status", "status", true)}
            {campoLista("etapa", "etapa")}
            {campoLista("origem", "origem")}
            {campoTexto("data_abertura", { tipo: "date" })}
            {campoTexto("data_fechamento", { tipo: "date" })}
            {campoTexto("data_admissao", { tipo: "date" })}
            <div className="md:col-span-2">{campoTexto("contratado")}</div>
            <Rotulo texto="Salário (R$)">
              <input
                className={inputCls}
                inputMode="decimal"
                placeholder="0,00"
                value={salario}
                onChange={(e) => setSalario(e.target.value.replace(/[^\d.,]/g, ""))}
              />
            </Rotulo>
          </section>

          <section className="border-t border-border pt-5">
            <Rotulo texto="Observações e andamento">
              <textarea
                className={`${inputCls} min-h-[110px] resize-y leading-[1.5]`}
                maxLength={8000}
                value={form.observacoes}
                onChange={(e) => set("observacoes", e.target.value)}
              />
            </Rotulo>
          </section>
        </fieldset>
      ) : (
        <div className="flex flex-col gap-3">
          {historico === null ? (
            <SkLinhas n={6} />
          ) : historico.length === 0 ? (
            <Aviso tipo="info">
              Nenhuma alteração registrada desde a migração. Vagas vindas da planilha antiga não têm histórico
              anterior a ela.
            </Aviso>
          ) : (
            historico.map((h) => (
              <div key={h.id} className="rounded-sm border border-border p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-[12px] font-semibold">
                  <span>
                    {h.acao === "INSERT" ? "Cadastro" : h.acao === "UPDATE" ? "Alteração" : h.acao}
                    {h.tabela === "vagas_salario" ? " de salário" : ""}
                  </span>
                  <span className="text-subtle">
                    {dataHoraBR(h.em)} · {h.usuario_email || "sistema"}
                  </span>
                </div>
                {h.acao === "UPDATE" && h.campos && (
                  <ul className="mt-2 flex flex-col gap-1 text-[12px]">
                    {h.campos.map((c) => (
                      <li key={c}>
                        <strong>{ROTULO[c] ?? c}:</strong>{" "}
                        <span className="text-muted-foreground line-through">{fmtValor(h.antes?.[c])}</span>{" "}
                        → {fmtValor(h.depois?.[c])}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))
          )}
        </div>
      )}
      </div>
    </Modal>
  );
}
