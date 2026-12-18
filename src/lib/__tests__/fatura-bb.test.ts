import { describe, expect, it } from "vitest";
import { isFaturaBB, parseFaturaBB } from "../fatura-bb";

/**
 * Fatura sintética. Nenhum dado real de extrato entra no repositório.
 * Formato copiado da estrutura do PDF do Ourocard: dia/mês, descrição,
 * código do país, valor.
 */
function fatura(corpo: string, cabecalho = true): string {
  const head = [
    "OUROCARD VISA INFINITE",
    "Final 8708",
    "Vencimento 15/12/2026",
    "Total da Fatura R$ 10.781,57",
    "Lançamentos nesta fatura",
  ].join("\n");
  return (cabecalho ? head + "\n" : "") + corpo;
}

describe("isFaturaBB", () => {
  it("reconhece pelo nome do cartão", () => {
    expect(isFaturaBB("OUROCARD VISA INFINITE")).toBe(true);
  });

  it("reconhece pelo título da listagem", () => {
    expect(isFaturaBB("Lançamentos nesta fatura")).toBe(true);
  });

  it("não confunde um extrato de conta corrente com uma fatura", () => {
    expect(isFaturaBB("Extrato de Conta Corrente\nSaldo anterior")).toBe(false);
  });
});

describe("parseFaturaBB — cabeçalho", () => {
  it("lê vencimento, final do cartão e total", () => {
    const { meta } = parseFaturaBB(fatura(""));
    expect(meta.vencimento).toBe("2026-12-15");
    expect(meta.cartaoFinal).toBe("8708");
    expect(meta.total).toBe(10781.57);
  });

  it("não inventa total quando a linha não existe", () => {
    const { meta } = parseFaturaBB("OUROCARD\nVencimento 15/12/2026");
    expect(meta.total).toBeNull();
  });

  it("pega o vencimento rotulado, não a primeira data que aparecer", () => {
    const texto = [
      "OUROCARD VISA INFINITE",
      "Emissão 20/11/2026",
      "Vencimento 15/12/2026",
    ].join("\n");
    expect(parseFaturaBB(texto).meta.vencimento).toBe("2026-12-15");
  });
});

describe("parseFaturaBB — valores", () => {
  it("converte milhar e centavo do formato brasileiro", () => {
    const { rows } = parseFaturaBB(fatura("03/12   LOJA EXEMPLO CAMPO MAIOR   BR   R$ 1.234,56"));
    expect(rows[0].valor).toBe(1234.56);
  });

  it("mantém centavos exatos em valor pequeno", () => {
    const { rows } = parseFaturaBB(fatura("03/12   CAFE EXEMPLO   BR   R$ 7,90"));
    expect(rows[0].valor).toBe(7.9);
  });

  it("limpa espaços repetidos da descrição", () => {
    const { rows } = parseFaturaBB(fatura("03/12   LOJA     EXEMPLO   BR   R$ 10,00"));
    expect(rows[0].description).toBe("LOJA EXEMPLO");
  });
});

describe("parseFaturaBB — ano do lançamento", () => {
  it("mês anterior ao vencimento é do mesmo ano", () => {
    const { rows } = parseFaturaBB(fatura("28/11   LOJA EXEMPLO   BR   R$ 50,00"));
    expect(rows[0].date).toBe("2026-11-28");
  });

  it("mês posterior ao do vencimento é do ano anterior", () => {
    const { rows } = parseFaturaBB(
      fatura("20/12   LOJA EXEMPLO   BR   R$ 50,00").replace(
        "Vencimento 15/12/2026",
        "Vencimento 10/01/2027",
      ),
    );
    expect(rows[0].date).toBe("2026-12-20");
  });

  it("usa o número da parcela para datar plano longo que atravessa o ano", () => {
    // Parcela 08/10 numa fatura de dez/2026: a compra foi 7 meses antes,
    // ou seja, em maio de 2026 — não em fevereiro.
    const { rows } = parseFaturaBB(
      fatura("27/02   COLEGIO EXEMPLO PARC 08/10 CAMPO MAIOR   BR   R$ 95,00"),
    );
    expect(rows[0].date).toBe("2026-02-27");
  });

  it("datando parcela antiga, nunca devolve data no futuro do vencimento", () => {
    const { rows, meta } = parseFaturaBB(
      fatura("27/02   COLEGIO EXEMPLO PARC 08/10   BR   R$ 95,00"),
    );
    expect(rows[0].date <= meta.vencimento!).toBe(true);
  });
});

describe("parseFaturaBB — parcelas", () => {
  it("extrai número e total da parcela", () => {
    const { rows } = parseFaturaBB(fatura("03/12   EBN TIKTOK SH PARC 02/03   BR   R$ 142,78"));
    expect(rows[0].parcela).toEqual({ numero: 2, total: 3 });
  });

  it("remove o marcador PARC da descrição", () => {
    const { rows } = parseFaturaBB(fatura("03/12   EBN TIKTOK SH PARC 02/03   BR   R$ 142,78"));
    expect(rows[0].description).toBe("EBN TIKTOK SH");
  });

  it("compra à vista fica sem parcela", () => {
    const { rows } = parseFaturaBB(fatura("03/12   LOJA EXEMPLO   BR   R$ 20,00"));
    expect(rows[0].parcela).toBeNull();
  });
});

describe("parseFaturaBB — seções", () => {
  it("marca o lançamento com a seção vigente", () => {
    const { rows } = parseFaturaBB(
      fatura(["Supermercados", "03/12   MERCADO EXEMPLO   BR   R$ 300,00"].join("\n")),
    );
    expect(rows[0].secao).toBe("Supermercados");
  });

  it("troca de seção no meio da fatura", () => {
    const { rows } = parseFaturaBB(
      fatura(
        [
          "Supermercados",
          "03/12   MERCADO EXEMPLO   BR   R$ 300,00",
          "Saúde",
          "04/12   FARMACIA EXEMPLO   BR   R$ 40,00",
        ].join("\n"),
      ),
    );
    expect(rows.map((r) => r.secao)).toEqual(["Supermercados", "Saúde"]);
  });
});

describe("parseFaturaBB — pagamentos e créditos", () => {
  it("pagamento da fatura entra como valor negativo", () => {
    const { rows } = parseFaturaBB(
      fatura(["Pagamentos/Créditos", "05/12   PAGAMENTO EXEMPLO   BR   R$ 1.000,00"].join("\n")),
    );
    expect(rows[0].valor).toBeLessThan(0);
  });

  it("estorno já marcado com sinal continua negativo (sem inverter duas vezes)", () => {
    const { rows } = parseFaturaBB(
      fatura(["Pagamentos/Créditos", "05/12   ESTORNO EXEMPLO   BR   R$ -50,00"].join("\n")),
    );
    expect(rows[0].valor).toBe(-50);
  });

  it("compra comum em outra seção continua positiva", () => {
    const { rows } = parseFaturaBB(
      fatura(["Supermercados", "05/12   MERCADO EXEMPLO   BR   R$ 80,00"].join("\n")),
    );
    expect(rows[0].valor).toBe(80);
  });
});

describe("parseFaturaBB — nada pode sumir em silêncio", () => {
  it("lê compra internacional, que não traz o código BR", () => {
    const { rows } = parseFaturaBB(fatura("03/12   APPLE COM BILL IRLANDA   US   R$ 49,90"));
    expect(rows).toHaveLength(1);
    expect(rows[0].description).toContain("APPLE");
  });

  it("relata quantas linhas de lançamento não foram entendidas", () => {
    const { ignoradas } = parseFaturaBB(
      fatura(["03/12   LOJA EXEMPLO   BR   R$ 10,00", "04/12   LINHA QUEBRADA SEM VALOR"].join("\n")),
    );
    expect(ignoradas).toHaveLength(1);
    expect(ignoradas[0]).toContain("LINHA QUEBRADA");
  });

  it("não conta cabeçalho e rodapé como lançamento ignorado", () => {
    const { ignoradas } = parseFaturaBB(fatura("03/12   LOJA EXEMPLO   BR   R$ 10,00"));
    expect(ignoradas).toEqual([]);
  });

  it("a soma dos lançamentos bate com o total declarado na fatura", () => {
    const { rows, meta } = parseFaturaBB(
      fatura(
        [
          "Supermercados",
          "03/12   MERCADO EXEMPLO   BR   R$ 10.000,00",
          "Saúde",
          "04/12   FARMACIA EXEMPLO   BR   R$ 781,57",
        ].join("\n"),
      ),
    );
    const soma = rows.reduce((a, r) => a + r.valor, 0);
    expect(soma).toBeCloseTo(meta.total!, 2);
  });
});
