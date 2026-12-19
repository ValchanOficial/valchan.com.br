---
date: 2026-12-19
title: "React: estado sem bagunça"
description: "Como organizo estado no React sem virar bagunça: useState local, estado derivado sem useEffect, Context com seu custo de re-render, Zustand para estado global do cliente e cache de API separado do estado de UI."
category: "Carreira"
image: "/assets/img/cover/cover2.png"
---

Sou desenvolvedora full-stack e trabalho com React e TypeScript todos os dias. Se tem uma coisa que já me fez perder horas depurando tela, foi estado no lugar errado: dado da API copiado para um `useState`, um `useEffect` sincronizando dois estados que nunca deveriam ter se separado, um Context gigante fazendo a página inteira re-renderizar a cada tecla digitada.

Hoje eu organizo estado com uma pergunta simples antes de escrever qualquer código: **de quem é esse estado?** Se ele nasce e morre num componente, é local. Se ele pode ser calculado a partir de outro estado, ele não é estado — é derivado. Se ele vem do servidor, ele é cache, não estado de UI. E só o que sobra, o estado global do cliente de verdade, vai para uma store. Neste post eu mostro cada caso com código.

## 1. `useState`: o padrão, não o último recurso

Estado local é o que só um componente (e talvez seus filhos diretos) precisa saber: um modal aberto, o texto de um campo, a aba selecionada. Para isso, `useState` resolve — e quanto mais perto do uso, melhor.

```tsx
import { useState } from "react";

export function BuscaProdutos() {
  const [termo, setTermo] = useState("");
  const [somenteEmEstoque, setSomenteEmEstoque] = useState(false);

  return (
    <div>
      <input
        value={termo}
        onChange={(event) => setTermo(event.target.value)}
        placeholder="Buscar produto"
      />
      <label>
        <input
          type="checkbox"
          checked={somenteEmEstoque}
          onChange={(event) => setSomenteEmEstoque(event.target.checked)}
        />
        Somente em estoque
      </label>
    </div>
  );
}
```

Duas regras que sigo aqui:

- **Estado mínimo.** Guardo só o que não dá para calcular. Se eu tenho `termo` e a lista de produtos, não guardo também `produtosFiltrados` — isso é derivado, e é o próximo tópico.
- **Atualização funcional quando depende do anterior.** `setContador((atual) => atual + 1)` em vez de `setContador(contador + 1)`, para não depender de um valor capturado num closure antigo.

Quando o estado local tem várias transições relacionadas (um formulário em etapas, por exemplo), troco o monte de `useState` por um `useReducer`. Mas isso continua sendo estado local — só muda a forma de atualizar.

## 2. Estado derivado: calcule, não sincronize

O erro que mais vejo (e que eu mesma já cometi muito) é este:

```tsx
// ❌ não faça isso
const [produtos, setProdutos] = useState<Produto[]>([]);
const [filtrados, setFiltrados] = useState<Produto[]>([]);

useEffect(() => {
  setFiltrados(produtos.filter((p) => p.nome.includes(termo)));
}, [produtos, termo]);
```

Isso cria dois problemas: uma renderização extra a cada mudança (primeiro renderiza com o filtro velho, depois o efeito roda e renderiza de novo) e uma janela em que os dois estados estão inconsistentes. Se o valor pode ser calculado durante a renderização, ele **deve** ser calculado durante a renderização:

```tsx
// ✅ derivado, sem estado extra e sem useEffect
const filtrados = produtos.filter(
  (p) =>
    p.nome.toLowerCase().includes(termo.toLowerCase()) &&
    (!somenteEmEstoque || p.estoque > 0),
);

const totalEmEstoque = filtrados.reduce((soma, p) => soma + p.estoque, 0);
```

Se o cálculo for realmente caro (filtrar milhares de itens, por exemplo), aí sim envolvo em `useMemo` — mas note que `useMemo` aqui é otimização, não correção. Sem ele, o código continua certo; só recalcula a cada render.

A regra que uso: **`useEffect` é para sincronizar com sistemas externos** (rede, `document.title`, uma assinatura, um timer). Se o efeito só chama `setState` com um valor calculado de props ou de outro estado, quase sempre ele deveria sumir e virar uma variável comum.

## 3. Context: ótimo para injeção, caro como store

Context resolve um problema específico: passar um valor para uma árvore inteira sem prop drilling. Tema, idioma, usuário logado, cliente de API — coisas que mudam raramente e que muita gente lê. Para isso, ele é perfeito:

```tsx
import { createContext, useContext, type ReactNode } from "react";

type Tema = "claro" | "escuro";

const TemaContext = createContext<Tema>("claro");

export function TemaProvider({ children }: { children: ReactNode }) {
  return <TemaContext.Provider value="escuro">{children}</TemaContext.Provider>;
}

export function useTema(): Tema {
  return useContext(TemaContext);
}
```

O custo aparece quando o valor muda com frequência. **Todo componente que consome o Context re-renderiza quando o `value` muda** — não importa se ele usa só um pedaço dele. Se eu coloco num Context só o usuário, o carrinho, os filtros e o estado do modal, digitar num campo de busca re-renderiza quem só queria saber o nome do usuário.

Duas formas de conviver com isso:

- **Separar Contexts por frequência de mudança.** Um para o que quase nunca muda (tema, sessão), outro para o que muda toda hora. Quem consome o primeiro não paga pelo segundo.
- **Memoizar o `value`** com `useMemo`, para não criar um objeto novo a cada render do Provider e invalidar todos os consumidores à toa.

Mas se o estado muda muito, é lido em pedaços por componentes diferentes e precisa de seletores, Context começa a ser a ferramenta errada. É aí que entra uma store.

## 4. Zustand: estado global do cliente, com seletor

Para estado global do cliente — carrinho de compras, preferências da interface, um rascunho que atravessa telas — uso [Zustand](https://zustand.docs.pmnd.rs/). Ele é pequeno, não exige Provider e, o mais importante, permite assinar **só o pedaço que o componente usa**:

```ts
// src/stores/carrinho.ts
import { create } from "zustand";

type ItemCarrinho = { produtoId: string; quantidade: number };

type CarrinhoState = {
  itens: ItemCarrinho[];
  adicionar: (produtoId: string) => void;
  limpar: () => void;
};

export const useCarrinho = create<CarrinhoState>()((set) => ({
  itens: [],
  adicionar: (produtoId) =>
    set((state) => {
      const existente = state.itens.find((i) => i.produtoId === produtoId);
      if (!existente) {
        return { itens: [...state.itens, { produtoId, quantidade: 1 }] };
      }
      return {
        itens: state.itens.map((i) =>
          i.produtoId === produtoId
            ? { ...i, quantidade: i.quantidade + 1 }
            : i,
        ),
      };
    }),
  limpar: () => set({ itens: [] }),
}));
```

E o consumo com seletor é o que evita o re-render em massa do Context:

```tsx
export function BadgeCarrinho() {
  // re-renderiza só quando a quantidade total muda,
  // não quando qualquer item muda
  const total = useCarrinho((state) =>
    state.itens.reduce((soma, i) => soma + i.quantidade, 0),
  );

  return <span>{total} itens</span>;
}
```

Repare que as ações (`adicionar`, `limpar`) moram junto do estado, tipadas. Nada de `dispatch` com string mágica, nada de boilerplate. E como a store é só um hook, consigo ler e escrever fora de componentes também — útil num interceptor ou num serviço, com `useCarrinho.getState()`.

O cuidado aqui é o oposto do Context: como é fácil, a tentação é jogar tudo na store global. Eu resisto. Se só uma tela usa, fica local. Store global é para o que realmente atravessa a aplicação.

## 5. Estado de servidor não é estado de UI

Esta é a separação que mais mudou meu código. Dado que vem da API **não é meu**: ele é uma cópia, que pode ficar velha, que precisa de cache, de revalidação, de tratamento de erro e de loading. Tratar isso com `useState` + `useEffect` significa reimplementar cache na mão — e mal.

Para isso uso o [TanStack Query](https://tanstack.com/query/latest), que cuida do cache de servidor:

```tsx
import { useQuery } from "@tanstack/react-query";

type Produto = { id: string; nome: string; estoque: number };

async function buscarProdutos(): Promise<Produto[]> {
  const response = await fetch("/api/produtos");
  if (!response.ok) throw new Error("Falha ao buscar produtos");
  return response.json() as Promise<Produto[]>;
}

export function ListaProdutos() {
  const { data, isPending, isError } = useQuery({
    queryKey: ["produtos"],
    queryFn: buscarProdutos,
  });

  if (isPending) return <p>Carregando…</p>;
  if (isError) return <p>Algo deu errado. Tente de novo.</p>;

  return (
    <ul>
      {data.map((produto) => (
        <li key={produto.id}>{produto.nome}</li>
      ))}
    </ul>
  );
}
```

O que eu ganho: cache compartilhado entre componentes (duas telas pedindo `["produtos"]` fazem uma requisição só), revalidação automática, retry, e estados de loading/erro sem eu manter três booleanos na mão. E o estado de UI — o termo da busca, o filtro — continua local, combinando com o dado do servidor só na hora de derivar a lista filtrada, como no tópico 2.

A fronteira fica clara: **servidor é a fonte da verdade do dado; o cliente é a fonte da verdade da interação.** Quando misturo os dois (copiar a resposta da API para uma store e editar a cópia), nascem os bugs de "atualizei mas a tela mostra o valor velho".

## Armadilhas que já me pegaram

- **Copiar props para `useState`** para "poder editar". A cópia dessincroniza da prop. Se preciso editar, ou uso a prop direto com callback para o pai, ou uso `key` para remontar o componente quando o item muda.
- **`useEffect` para derivar estado.** Render extra e inconsistência temporária. Calcule na renderização; `useMemo` só se o cálculo for caro de verdade.
- **Um Context gigante para tudo.** Todo consumidor re-renderiza a cada mudança. Separe por frequência ou use uma store com seletores.
- **Jogar tudo na store global** porque é conveniente. Estado global demais vira acoplamento: qualquer tela mexe em qualquer coisa e ninguém sabe quem mudou o quê.
- **Guardar resposta de API em `useState`/store.** Sem cache, sem revalidação, com loading e erro reinventados em cada tela. Isso é trabalho de biblioteca de cache de servidor.
- **Booleanos que se contradizem** (`carregando`, `erro`, `sucesso` ao mesmo tempo). Quando os estados são excludentes, um tipo union (`{ tipo: "carregando" } | { tipo: "erro"; mensagem: string }`) impede a combinação impossível.

## Conclusão

Estado sem bagunça não é sobre escolher a biblioteca certa — é sobre colocar cada estado na casa certa. Local com `useState`, derivado calculado na renderização, Context para o que muda pouco e é lido por muitos, Zustand para o global do cliente com seletores, e cache de API separado do estado de UI. Quando cada um está no seu lugar, a tela fica previsível: eu sei quem é dono de cada valor e quem pode mudá-lo.

E você, qual foi o estado mais bagunçado que já precisou desembaraçar num projeto React?
