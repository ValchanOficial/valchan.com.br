---
date: 2026-12-19
title: "Performance no React: memo, lazy e o que realmente importa"
description: "Performance no React sem chute: medir com o Profiler antes de otimizar, quando React.memo, useMemo e useCallback ajudam ou atrapalham, code splitting com lazy e Suspense, listas grandes e imagens."
category: "Carreira"
image: "/assets/img/cover/cover2.png"
---

Sou desenvolvedora full-stack e trabalho com React e TypeScript todos os dias. Já perdi tempo — e já vi muita gente perder — espalhando `React.memo` e `useCallback` por um projeto inteiro "para deixar rápido", sem medir nada. O resultado costuma ser código mais difícil de ler e exatamente a mesma velocidade de antes.

Performance no React, para mim, se resume a uma ordem: **medir, achar o gargalo, otimizar só ele, medir de novo**. Neste post eu mostro como faço isso na prática: o Profiler para enxergar o problema, memoização quando ela ajuda (e quando atrapalha), code splitting com `lazy` e `Suspense`, listas grandes e imagens — que, no fim, costumam importar mais que qualquer memo.

## 1. Meça antes: o Profiler é o ponto de partida

O React DevTools tem uma aba **Profiler** que grava uma interação e mostra quais componentes renderizaram, quanto tempo cada um levou e — com a opção "Record why each component rendered" ligada — **por que** cada um renderizou: props mudaram, estado mudou, o pai renderizou.

Meu fluxo é sempre o mesmo:

1. Reproduzo a interação lenta (digitar num campo, abrir uma lista, trocar de aba).
2. Gravo no Profiler e procuro os componentes com tempo alto ou que renderizam sem precisar.
3. Só então decido a correção — e gravo de novo para confirmar que melhorou.

Isso importa porque renderizar de novo **não é, por si só, um problema**. O React é rápido renderizando; o custo real aparece quando o componente faz trabalho pesado (cálculo caro, árvore enorme, lista com milhares de itens) ou quando o gargalo nem está no React — está numa imagem de 3 MB ou num bundle gigante. Sem medir, eu otimizo o que imagino, não o que está lento.

Um aliado simples: no console do navegador, a aba Performance mostra o tempo total da interação, incluindo layout e pintura. Se o React leva 5 ms e a pintura leva 80 ms, nenhum `memo` vai salvar — o problema é CSS, sombra, animação ou imagem.

## 2. `React.memo`, `useMemo` e `useCallback`: quando ajudam

Os três têm o mesmo objetivo: evitar trabalho repetido. Mas cada um ataca um ponto:

- **`React.memo`** pula a renderização de um componente se as props não mudaram (comparação superficial).
- **`useMemo`** guarda o resultado de um cálculo caro entre renderizações.
- **`useCallback`** guarda a identidade de uma função entre renderizações.

O caso em que eles brilham é bem específico: um componente filho caro, que re-renderiza só porque o pai renderizou, recebendo props estáveis. Por exemplo, uma lista de produtos em que cada card é pesado e o pai re-renderiza a cada tecla da busca:

```tsx
import { memo, useCallback, useMemo, useState } from "react";

type Produto = { id: string; nome: string; precoCentavos: number };

const CardProduto = memo(function CardProduto({
  produto,
  aoAdicionar,
}: {
  produto: Produto;
  aoAdicionar: (id: string) => void;
}) {
  return (
    <article>
      <h3>{produto.nome}</h3>
      <p>R$ {(produto.precoCentavos / 100).toFixed(2)}</p>
      <button onClick={() => aoAdicionar(produto.id)}>Adicionar</button>
    </article>
  );
});

export function Vitrine({ produtos }: { produtos: Produto[] }) {
  const [termo, setTermo] = useState("");

  const filtrados = useMemo(
    () =>
      produtos.filter((p) =>
        p.nome.toLowerCase().includes(termo.toLowerCase()),
      ),
    [produtos, termo],
  );

  const aoAdicionar = useCallback((id: string) => {
    console.log("adicionar", id);
  }, []);

  return (
    <section>
      <input
        value={termo}
        onChange={(event) => setTermo(event.target.value)}
        placeholder="Buscar"
      />
      {filtrados.map((produto) => (
        <CardProduto
          key={produto.id}
          produto={produto}
          aoAdicionar={aoAdicionar}
        />
      ))}
    </section>
  );
}
```

Repare como as peças se encaixam: o `memo` no card só funciona porque `produto` é o mesmo objeto entre renderizações (vem da lista filtrada memoizada) e `aoAdicionar` tem identidade estável graças ao `useCallback`. Se eu criasse a função inline no `map` — `aoAdicionar={() => adicionar(produto.id)}` — cada render geraria uma função nova, a comparação do `memo` falharia sempre, e eu teria pago o custo da memoização sem ganhar nada.

## 3. Quando memoizar atrapalha

Memoização não é grátis: ela guarda valores em memória, compara dependências a cada render e — o custo que mais pesa no dia a dia — **complica o código**. Casos em que eu não memoizo:

- **Componente barato.** Um botão, um item de lista simples: renderizar de novo custa menos que comparar props e manter o cache.
- **Props que mudam sempre.** Se o pai cria objetos e arrays novos a cada render (`style={{...}}`, `itens={[...lista]}`), o `memo` nunca pula nada. Primeiro estabilizo a prop; se não der, o memo é enfeite.
- **Cálculo barato.** `useMemo` em volta de uma soma ou de um `filter` numa lista de dez itens é ruído. O array de dependências vira uma fonte de bug: esqueceu uma dependência, o valor fica velho e o bug é silencioso.
- **`useCallback` sem consumidor memoizado.** Se a função vai para um elemento DOM ou para um componente sem `memo`, a identidade estável não muda nada.

Minha regra prática: memoizo quando o Profiler mostra um componente caro renderizando sem necessidade, ou quando um cálculo é comprovadamente pesado. Fora isso, código simples primeiro — o React moderno já é rápido, e o compilador do React (React Compiler), cada vez mais presente nos projetos, automatiza boa parte dessa memoização manual.

## 4. Code splitting: `lazy` e `Suspense`

A otimização que mais impacta o carregamento inicial geralmente não é memo — é **não enviar código que a pessoa ainda não precisa**. Se a tela de relatórios tem uma biblioteca de gráficos pesada, quem só entrou na home não deveria baixar isso.

Com `React.lazy`, o componente vira um chunk separado, baixado só quando renderizado:

```tsx
import { lazy, Suspense, useState } from "react";

const GraficoVendas = lazy(() => import("./GraficoVendas"));

export function Relatorios() {
  const [mostrarGrafico, setMostrarGrafico] = useState(false);

  return (
    <section>
      <h2>Relatórios</h2>
      <button onClick={() => setMostrarGrafico(true)}>
        Ver gráfico de vendas
      </button>
      {mostrarGrafico && (
        <Suspense fallback={<p>Carregando gráfico…</p>}>
          <GraficoVendas />
        </Suspense>
      )}
    </section>
  );
}
```

O padrão que mais uso é dividir por rota: cada página é um `lazy`, e o bundle inicial carrega só o esqueleto da aplicação e a primeira tela. Editores ricos, mapas, gráficos e modais pesados são outros candidatos clássicos.

Dois cuidados: o `fallback` deve ocupar um espaço parecido com o conteúdo final, para a página não "pular" quando o chunk chega; e dividir demais também cobra pedágio — dezenas de chunks minúsculos viram dezenas de requisições. Divida nas fronteiras naturais: rotas e funcionalidades pesadas e opcionais.

## 5. Listas grandes: virtualize, não renderize tudo

Renderizar 5.000 itens de uma vez significa 5.000 nós no DOM, e é aí que a rolagem engasga — não importa quantos `memo` eu coloque. A solução é **virtualização**: renderizar só os itens visíveis na tela (mais uma margem), reciclando o espaço conforme a pessoa rola.

Bibliotecas como `@tanstack/react-virtual` fazem isso de forma leve:

```tsx
import { useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";

export function ListaLonga({ itens }: { itens: string[] }) {
  const parentRef = useRef<HTMLDivElement>(null);

  const virtualizer = useVirtualizer({
    count: itens.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 40,
  });

  return (
    <div ref={parentRef} style={{ height: 400, overflow: "auto" }}>
      <div
        style={{
          height: virtualizer.getTotalSize(),
          position: "relative",
        }}
      >
        {virtualizer.getVirtualItems().map((virtualItem) => (
          <div
            key={virtualItem.key}
            style={{
              position: "absolute",
              top: 0,
              transform: `translateY(${virtualItem.start}px)`,
              height: virtualItem.size,
            }}
          >
            {itens[virtualItem.index]}
          </div>
        ))}
      </div>
    </div>
  );
}
```

Antes de virtualizar, porém, vale a pergunta de produto: a pessoa precisa mesmo de 5.000 itens de uma vez? Paginação, busca e filtro resolvem muita lista "grande" sem biblioteca nenhuma. Virtualização é para quando a rolagem contínua é o requisito de verdade — um feed, uma tabela densa, um log.

## 6. Imagens: o gargalo esquecido

Na prática, o que mais deixa uma página lenta para quem usa não é re-render — é imagem. Uma foto de produto de 4000px exibida num card de 300px desperdiça banda, memória e tempo de decodificação. Meu checklist:

- **Tamanho certo:** servir a imagem perto do tamanho exibido, usando `srcset` para telas diferentes.
- **Formato moderno:** WebP ou AVIF em vez de PNG/JPEG enormes, quando o servidor ou o CDN suporta.
- **`loading="lazy"`** nas imagens abaixo da dobra, para não competir com o conteúdo principal.
- **`width` e `height`** (ou `aspect-ratio` no CSS) para o navegador reservar o espaço e a página não pular durante o carregamento — o famoso CLS.

```tsx
<img
  src="/produtos/camiseta-600.webp"
  srcSet="/produtos/camiseta-300.webp 300w, /produtos/camiseta-600.webp 600w"
  sizes="(max-width: 640px) 300px, 600px"
  width={600}
  height={600}
  loading="lazy"
  alt="Camiseta azul dobrada sobre fundo branco"
/>
```

Se o projeto usa um framework com componente de imagem otimizado (como o `next/image`), uso ele — ele já entrega formato, tamanho e lazy loading certos. O importante é não tratar imagem como detalhe: ela costuma ser a maior parte dos bytes da página.

## Armadilhas de otimização prematura

- **Memoizar tudo "por garantia".** Código mais complexo, dependências para manter, e nenhum ganho medido. Memo sem Profiler é superstição.
- **`memo` com props instáveis.** Objeto, array ou função criados inline a cada render anulam a comparação. Ou estabiliza as props, ou tira o memo.
- **Otimizar o componente errado.** O gargalo pode ser a imagem, o bundle ou uma requisição em cascata. Medir primeiro evita caprichar no lugar errado.
- **Chave (`key`) errada em lista.** Usar o índice como chave faz o React reaproveitar o componente errado ao reordenar ou filtrar, gerando estado trocado e renderização extra. Chave é o id estável do item.
- **Estado alto demais na árvore.** Um campo de busca no topo faz a página inteira re-renderizar a cada tecla. Às vezes a melhor otimização é descer o estado para perto de quem usa — sem memo nenhum.
- **Dividir o bundle em pedacinhos.** Code splitting em excesso vira cascata de requisições. Rota e funcionalidade pesada, sim; cada botão, não.

## Conclusão

Performance no React não é uma coleção de truques — é um método. Meço com o Profiler, corrijo o gargalo real (que muitas vezes é bundle, lista ou imagem, não re-render), uso `memo`, `useMemo` e `useCallback` só onde o custo se justifica, divido o código por rota com `lazy` e virtualizo a lista que realmente precisa. O resto é código simples, que é o código mais fácil de manter rápido.

E você, qual foi a otimização que mais fez diferença num projeto seu — e você mediu antes ou foi no chute?
