---
date: 2026-12-19
title: "Erros que não quebram a tela: Error Boundary e tratamento tipado"
description: "Como uso Error Boundary no React para isolar falhas de renderização, com fallback que permite tentar de novo, erro tipado vindo da API e logging sem vazar dado sensível."
category: "Carreira"
image: "/assets/img/cover/cover2.png"
---

Trabalho com React no front e NestJS no back, e uma cena se repetia nos meus projetos: um widget secundário da tela — um gráfico, uma lista lateral — lançava um erro qualquer, e o React desmontava a árvore inteira. Resultado: tela branca por causa de um pedaço que nem era o principal. O usuário perdia o formulário que estava preenchendo, e eu recebia um print sem contexto nenhum.

A correção tem duas metades que se complementam. A primeira é **Error Boundary**, para isolar erro de renderização num pedaço da tela. A segunda é **erro tipado vindo da API**, para falha esperada (validação, não encontrado, sem permissão) nunca virar exceção. Neste post mostro as duas, com exemplo completo.

## 1. O que o Error Boundary pega — e o que não pega

Error Boundary é um componente que captura erro lançado durante a **renderização** dos filhos, nos métodos de ciclo de vida e nos construtores deles. Quando isso acontece, em vez de propagar e derrubar a árvore, ele mostra um fallback.

O que ele **não** pega é igualmente importante:

- **Event handlers.** Erro dentro de um `onClick` não passa pelo boundary. E faz sentido: se o clique falhou, a tela continua válida; quem trata é o próprio handler, com `try/catch` e uma mensagem para o usuário.
- **Código assíncrono.** `setTimeout`, `fetch`, promise rejeitada: nada disso é renderização. Erro async precisa ser capturado onde acontece e virar estado (`setEstado({ tipo: "erro" })`), ou ser relançado na renderização de propósito, se você quer que o boundary assuma.
- **Erro no próprio boundary.** Se o fallback quebrar, o erro sobe para o boundary acima. Por isso fallback tem que ser simples e burro de propósito.

Resumindo: boundary é rede de segurança para o inesperado na renderização, não substituto de tratamento de erro. Falha que eu consigo prever — e erro de API é o exemplo clássico — eu trato como dado, não como exceção.

## 2. O boundary com fallback e reset

Error Boundary ainda exige componente de classe: é o único lugar onde `getDerivedStateFromError` e `componentDidCatch` existem. Escrevo um genérico, reutilizável, com fallback como função que recebe o erro e uma função `reset`:

```tsx
// src/components/ErrorBoundary.tsx
import { Component, ErrorInfo, ReactNode } from "react";

type Props = {
  children: ReactNode;
  fallback: (erro: Error, reset: () => void) => ReactNode;
  // muda a chave, o boundary se recupera sozinho (ex.: trocou de rota)
  resetKeys?: unknown[];
  aoCapturar?: (erro: Error, info: ErrorInfo) => void;
};

type State = { erro: Error | null };

export class ErrorBoundary extends Component<Props, State> {
  state: State = { erro: null };

  static getDerivedStateFromError(erro: Error): State {
    return { erro };
  }

  componentDidCatch(erro: Error, info: ErrorInfo) {
    this.props.aoCapturar?.(erro, info);
  }

  componentDidUpdate(prevProps: Props) {
    const chavesMudaram =
      JSON.stringify(prevProps.resetKeys) !==
      JSON.stringify(this.props.resetKeys);
    if (this.state.erro && chavesMudaram) {
      this.reset();
    }
  }

  reset = () => this.setState({ erro: null });

  render() {
    if (this.state.erro) {
      return this.props.fallback(this.state.erro, this.reset);
    }
    return this.props.children;
  }
}
```

Três decisões aí:

- **`getDerivedStateFromError` só guarda o erro; `componentDidCatch` só reporta.** Separar os dois evita efeito colateral na fase de renderização, que o React pode repetir ou descartar.
- **`reset` limpa o erro e renderiza os filhos de novo.** Isso resolve falha transitória, mas atenção: se o filho quebra por causa de um dado inválido que continua lá, ele quebra de novo na hora. Reset bom vem acompanhado de alguma mudança — recarregar os dados, trocar a `key`, navegar para outra rota. É para isso que serve o `resetKeys`: mudou o `pedidoId`, o boundary tenta de novo sozinho.
- **Fallback é função, não elemento fixo.** Cada lugar da tela decide a mensagem e a ação: um widget mostra "não carregou, tentar de novo"; a página inteira mostra uma tela de erro com botão de voltar.

## 3. Granularidade: onde colocar o boundary

Um boundary só, na raiz, evita a tela branca — mas troca a tela inteira por um erro, mesmo quando só um card quebrou. Boundary em tudo, por outro lado, vira ruído: dez caixinhas de erro e ninguém sabe o que aconteceu.

O meio-termo que funciona para mim são três níveis:

1. **Raiz da aplicação**: última linha de defesa, fallback de página inteira.
2. **Por rota/página**: erro numa tela não derruba o menu nem o layout.
3. **Por widget independente**: gráfico, lista, mapa — pedaços que falham sozinhos e podem ser recarregados sozinhos, sem perder o resto.

A pergunta que faço é: "se isto quebrar, o resto da tela continua útil?" Se sim, merece boundary próprio. Se não — um formulário e o seu resumo, por exemplo —, eles compartilham o mesmo.

## 4. Erro da API como dado tipado, não exceção

Aqui entra a segunda metade. Erro que vem da API não é surpresa: é resposta prevista do contrato. Então meu cliente devolve uma discriminated union — ou `ok: true` com `data`, ou `ok: false` com `error` tipado:

```ts
// src/api/resultado.ts
export type ApiError = {
  code: "VALIDACAO" | "NAO_ENCONTRADO" | "SEM_PERMISSAO" | "INTERNO";
  message: string;
};

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: ApiError };
```

E o componente trata cada código com a reação certa, sem `throw` e sem boundary envolvido:

```tsx
// src/pedidos/ResumoPedido.tsx
import { useEffect, useState } from "react";
import { ApiResult } from "../api/resultado";
import { buscarPedido, Pedido } from "../api/pedidos";

type Estado =
  | { tipo: "carregando" }
  | { tipo: "pronto"; pedido: Pedido }
  | { tipo: "erro"; mensagem: string; podeTentarDeNovo: boolean };

export function ResumoPedido({ pedidoId }: { pedidoId: string }) {
  const [estado, setEstado] = useState<Estado>({ tipo: "carregando" });
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    let cancelado = false;
    setEstado({ tipo: "carregando" });

    buscarPedido(pedidoId).then((result: ApiResult<Pedido>) => {
      if (cancelado) return;
      if (result.ok) {
        setEstado({ tipo: "pronto", pedido: result.data });
      } else if (result.error.code === "NAO_ENCONTRADO") {
        setEstado({
          tipo: "erro",
          mensagem: "Este pedido não existe mais.",
          podeTentarDeNovo: false,
        });
      } else {
        setEstado({
          tipo: "erro",
          mensagem: result.error.message,
          podeTentarDeNovo: true,
        });
      }
    });

    return () => {
      cancelado = true;
    };
  }, [pedidoId, tentativa]);

  switch (estado.tipo) {
    case "carregando":
      return <p>Carregando pedido…</p>;
    case "pronto":
      return <p>Pedido {estado.pedido.id}: {estado.pedido.status}</p>;
    case "erro":
      return (
        <div role="alert">
          <p>{estado.mensagem}</p>
          {estado.podeTentarDeNovo && (
            <button onClick={() => setTentativa((t) => t + 1)}>
              Tentar de novo
            </button>
          )}
        </div>
      );
  }
}
```

Repare que "tentar de novo" aqui não é o `reset` do boundary: é repetir a busca, incrementando `tentativa`. Cada mecanismo no seu lugar — erro esperado se resolve repetindo a operação; erro inesperado de renderização se resolve com boundary.

## 5. Juntando tudo, com logging

Na página, o widget ganha o seu boundary, e o erro capturado vai para o serviço de log com contexto — qual widget, qual rota, a pilha de componentes:

```tsx
// src/pedidos/PaginaPedido.tsx
import { ErrorBoundary } from "../components/ErrorBoundary";
import { ResumoPedido } from "./ResumoPedido";
import { registrarErro } from "../observabilidade/logger";

export function PaginaPedido({ pedidoId }: { pedidoId: string }) {
  return (
    <main>
      <h1>Detalhes do pedido</h1>
      <ErrorBoundary
        resetKeys={[pedidoId]}
        aoCapturar={(erro, info) =>
          registrarErro(erro, {
            origem: "ResumoPedido",
            pedidoId,
            componentStack: info.componentStack ?? undefined,
          })
        }
        fallback={(_erro, reset) => (
          <div role="alert">
            <p>Algo quebrou ao mostrar o resumo deste pedido.</p>
            <button onClick={reset}>Tentar de novo</button>
          </div>
        )}
      >
        <ResumoPedido pedidoId={pedidoId} />
      </ErrorBoundary>
    </main>
  );
}
```

Sobre o logging, três cuidados que aprendi na prática: **não mostro a mensagem técnica para o usuário** (ela vai para o log; na tela vai texto humano); **não registro dado sensível** — nada de token, senha ou payload inteiro, só identificadores e contexto; e **erro esperado da API não vira log de erro**, senão o painel enche de `NAO_ENCONTRADO` e o erro de verdade some no meio. Se o serviço de log devolver um código de ocorrência, mostro esse código na tela: o usuário me passa o código, eu acho o erro exato.

## Armadilhas que já me pegaram

- **Achar que boundary pega tudo.** Clique e `fetch` ficam de fora. Já vi código "protegido" por boundary com promise rejeitada sem tratamento — o erro sumia no console e a tela ficava carregando para sempre.
- **Um boundary gigante na raiz.** Evita a tela branca, mas um card quebrado derruba a página inteira do mesmo jeito, só que com uma mensagem mais bonita.
- **Reset sem mudar nada.** Se a causa continua lá, o filho quebra de novo no mesmo instante — e o usuário fica clicando num botão que nunca funciona.
- **Lançar erro de API como exceção para o boundary pegar.** Funciona, mas perde o `code` tipado e mistura "pedido não existe" com "bug de renderização". Cada um pede uma reação diferente.
- **Fallback que também quebra.** Fallback tem que ser o componente mais simples da tela: texto e um botão. Nada de buscar dado ou acessar contexto que pode não existir.
- **Logar tudo, sem contexto.** Um `console.error(erro)` solto não diz onde quebrou nem para quem. Origem, rota e identificador transformam print em diagnóstico.

## Conclusão

Tela que não quebra não é tela sem erro: é tela onde o erro fica contido no pedaço que falhou, com uma saída para o usuário e um registro útil para mim. Boundary na granularidade certa para o inesperado, erro tipado como dado para o esperado, e logging com contexto — sem vazar o que não deve. Desde que adotei isso, "a tela ficou branca" virou "o card do pedido deu erro, código tal", que é um problema que eu consigo resolver.

E você, já perdeu uma tela inteira por causa de um widget só?
