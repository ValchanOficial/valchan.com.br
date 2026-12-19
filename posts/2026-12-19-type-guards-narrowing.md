---
date: 2026-12-19
title: "Type guards e narrowing: ensinando o TypeScript a confiar no seu código"
description: "typeof, in, instanceof, discriminated unions, type predicates e assertion functions: como estreitar tipos com segurança, tratar unknown na borda e não cair no predicate mentiroso."
category: "Carreira"
image: "/assets/img/cover/cover2.png"
---

Quase todo erro de TypeScript que eu vejo no dia a dia tem a mesma cara: "a propriedade X não existe no tipo Y", "o objeto pode ser `undefined`", "não é possível atribuir `string | number` a `string`". A tentação é calar o compilador com `as` ou `!`. Mas na maioria das vezes o TypeScript está certo em desconfiar — e o que falta é eu **provar** para ele, no código, que naquele ponto o valor é do tipo que eu espero.

Essa prova tem nome: **narrowing**, o estreitamento de um tipo amplo para um tipo específico dentro de um bloco. E as ferramentas para isso são os **type guards**. Neste post eu mostro os que uso de verdade: `typeof`, `in`, `instanceof`, discriminated unions, type predicates com `is`, assertion functions — e a armadilha do predicate que mente.

## 1. Comece pela borda: unknown, não any

Todo dado que vem de fora — JSON de API, `localStorage`, parâmetro de rota, mensagem de fila — entra no meu código como `unknown`. A diferença para `any` é simples: `any` desliga o TypeScript; `unknown` obriga a conferir antes de usar.

```ts
const dados: unknown = JSON.parse(textoRecebido);

// dados.nome; // erro: 'dados' é unknown, não dá para acessar nada

if (typeof dados === "object" && dados !== null && "nome" in dados) {
  // aqui dentro o TypeScript já sabe que existe a chave "nome",
  // mas ainda não sabe o tipo dela
  console.log(dados.nome);
}
```

Repare no `dados !== null`: `typeof null` é `"object"` (uma herança histórica do JavaScript), então a checagem de objeto sempre vem em dupla. E arrays também são objetos — se eu espero um objeto "de verdade", excluo array explicitamente.

## 2. typeof, in e instanceof: os guards nativos

São três operadores do JavaScript que o TypeScript entende como prova:

```ts
function formatarValor(valor: string | number): string {
  if (typeof valor === "number") {
    return valor.toFixed(2); // aqui valor é number
  }
  return valor.trim(); // aqui sobrou string
}
```

O `typeof` serve para primitivos: `"string"`, `"number"`, `"boolean"`, `"undefined"`, `"function"`, `"symbol"`, `"bigint"`. Para distinguir objetos com formatos diferentes, uso o `in`, que testa se a chave existe:

```ts
interface PedidoPago {
  pagoEm: string;
  totalCentavos: number;
}

interface PedidoPendente {
  venceEm: string;
  totalCentavos: number;
}

function descrever(pedido: PedidoPago | PedidoPendente): string {
  if ("pagoEm" in pedido) {
    return `Pago em ${pedido.pagoEm}`; // PedidoPago
  }
  return `Vence em ${pedido.venceEm}`; // PedidoPendente
}
```

E o `instanceof` serve para classes — muito útil no tratamento de erro, separando o erro que eu conheço do resto:

```ts
class ErroDeValidacao extends Error {
  constructor(public readonly campos: string[]) {
    super("Dados inválidos");
    this.name = "ErroDeValidacao";
  }
}

function tratarErro(erro: unknown): string {
  if (erro instanceof ErroDeValidacao) {
    return `Confira os campos: ${erro.campos.join(", ")}`;
  }
  if (erro instanceof Error) {
    return erro.message;
  }
  return "Erro inesperado.";
}
```

Detalhe importante: `instanceof` só funciona com objeto criado de verdade pela classe. Um `Date` que atravessou JSON vira string, e `instanceof Date` dá `false`. Se o dado veio da rede, ele não é instância de nada — é objeto puro, e quem prova o formato é validação, não `instanceof`.

## 3. Discriminated unions: o narrowing que eu mais uso

Quando eu desenho o tipo, em vez de depender de `in`, coloco um campo discriminante — uma tag literal que diz qual variante é aquela. É o padrão por trás do estado de tela e do resultado de API que uso no React e no NestJS:

```ts
type Resultado<T> =
  | { ok: true; dados: T }
  | { ok: false; mensagem: string };

function mostrar(resultado: Resultado<string[]>): string {
  if (resultado.ok) {
    return resultado.dados.join(", "); // aqui existe 'dados'
  }
  return resultado.mensagem; // aqui existe 'mensagem'
}
```

O campo `ok` com tipo literal (`true` ou `false`, não `boolean`) é o que permite ao TypeScript separar as variantes. Com `switch` dá para ir além e cobrar exaustividade: se uma variante nova aparecer e eu esquecer de tratar, o compilador reclama.

```ts
type Estado =
  | { tipo: "carregando" }
  | { tipo: "sucesso"; itens: string[] }
  | { tipo: "erro"; mensagem: string };

function assertNever(valor: never): never {
  throw new Error(`Estado não tratado: ${JSON.stringify(valor)}`);
}

function renderizar(estado: Estado): string {
  switch (estado.tipo) {
    case "carregando":
      return "Carregando…";
    case "sucesso":
      return estado.itens.join(", ");
    case "erro":
      return estado.mensagem;
    default:
      return assertNever(estado); // só compila se sobrar 'never'
  }
}
```

O truque é o `never`: depois de tratar todos os casos, o tipo que sobra no `default` é "nenhum". Se eu adicionar `{ tipo: "vazio" }` à union, o `default` passa a receber essa variante, `assertNever` não aceita, e o erro de compilação me mostra exatamente onde falta tratar. É o meu guard favorito porque ele trabalha por mim no futuro, não só hoje.

## 4. Type predicates: guard com nome próprio

Quando a mesma checagem se repete, extraio para uma função com **type predicate**: o retorno anotado como `valor is Tipo`. É assim que ensino o TypeScript a reconhecer a minha prova:

```ts
interface Usuario {
  id: string;
  nome: string;
  email: string;
}

function isUsuario(valor: unknown): valor is Usuario {
  if (typeof valor !== "object" || valor === null) return false;
  const obj = valor as Record<string, unknown>;
  return (
    typeof obj.id === "string" &&
    typeof obj.nome === "string" &&
    typeof obj.email === "string"
  );
}

const dados: unknown = JSON.parse(textoRecebido);
if (isUsuario(dados)) {
  console.log(dados.nome); // aqui dados é Usuario
}
```

Predicate também resolve o clássico `filter` que não estreita. `lista.filter(Boolean)` continua retornando `(string | undefined)[]`, porque o TypeScript não sabe o que `Boolean` prova. Com predicate, sabe:

```ts
const nomes: (string | undefined)[] = ["Ana", undefined, "Bia"];

const definidos = nomes.filter(
  (nome): nome is string => nome !== undefined,
);
// string[] — sem undefined, sem cast
```

## 5. Assertion functions: provar ou explodir

Às vezes eu não quero um `if` — quero garantir e seguir, lançando erro se não for. Para isso existem as **assertion functions**, com `asserts` na assinatura:

```ts
function assertUsuario(valor: unknown): asserts valor is Usuario {
  if (!isUsuario(valor)) {
    throw new Error("Esperava um usuário válido.");
  }
}

function processar(dados: unknown): string {
  assertUsuario(dados);
  return dados.nome; // daqui para baixo, dados é Usuario
}
```

E a forma genérica, que uso para invariantes internas:

```ts
function assert(condicao: unknown, mensagem: string): asserts condicao {
  if (!condicao) throw new Error(mensagem);
}

const usuarios: Usuario[] = [
  { id: "1", nome: "Val", email: "val@exemplo.com" },
];
const id = "1";
const usuario = usuarios.find((u) => u.id === id);
assert(usuario, `Usuário ${id} não encontrado`);
console.log(usuario.nome); // sem undefined, sem '!'
```

A diferença prática: predicate (`is`) serve para **decidir** entre caminhos; assertion (`asserts`) serve para **exigir** um caminho só. Se o dado inválido é um caso normal do fluxo (resposta de API, entrada do usuário), predicate. Se é bug meu quando acontece, assertion.

## Armadilhas que já me pegaram

- **O predicate mentiroso.** Esta é a mais perigosa: o TypeScript **confia** no predicate sem conferir a implementação. Isto compila sem reclamar:

  ```ts
  function isTexto(valor: unknown): valor is string {
    return typeof valor === "number"; // mentira — e compila!
  }
  ```

  Quem chama passa a tratar número como string, e o erro explode longe daqui. Predicate é uma promessa minha para o compilador: a checagem dentro da função precisa provar **tudo** que o tipo promete — todos os campos, com os tipos certos. Se o objeto é grande ou aninhado, não escrevo predicate à mão: uso schema de validação (Zod) e derivo o tipo dele.
- **Checar só a existência da chave.** `"nome" in dados` prova que a chave existe, não que ela é `string`. Guard incompleto é predicate mentiroso disfarçado.
- **`typeof null === "object"` e array disfarçado de objeto.** Toda checagem de objeto precisa do `!== null`, e às vezes do `!Array.isArray(valor)`.
- **Narrowing que se perde.** O estreitamento vale para a variável naquele fluxo. Se eu guardo o valor numa variável `let` e ela é reatribuída, ou se uso dentro de um callback executado depois, o TypeScript pode voltar a desconfiar — e geralmente está certo. Guardar o valor estreitado numa `const` nova resolve a maioria dos casos.
- **Cast disfarçado de guard.** `valor as Usuario` não prova nada; só manda o compilador calar a boca. Se eu preciso de `as` para o guard "funcionar", provavelmente a prova está incompleta.
- **`instanceof` em dado que veio de JSON.** Objeto que atravessou a rede não é instância de classe nenhuma. Para dado externo, o caminho é `unknown` + validação; `instanceof` é para objeto criado dentro do próprio processo, como erro lançado e capturado.

## Conclusão

Type guard é a conversa honesta com o compilador: em vez de mandar ele calar a boca com `as`, eu mostro a prova — `typeof`, `in`, `instanceof`, uma tag discriminante, um predicate bem escrito ou uma assertion que explode cedo. O dado de fora entra como `unknown`, é estreitado na borda, e o resto do código trabalha com tipo específico, sem `?.` defensivo espalhado. E quando eu desenho a union com discriminante e `assertNever`, o compilador ainda me avisa no futuro, quando uma variante nova aparecer.

E você: ainda resolve erro de tipo com `as`, ou já deixou o narrowing fazer esse trabalho?
