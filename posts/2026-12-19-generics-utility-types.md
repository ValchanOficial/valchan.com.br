---
date: 2026-12-19
title: "Generics e utility types na prática"
description: "Partial, Pick, Omit, Record, ReturnType e Awaited sem complicar: como derivo DTOs, atualizações parciais e mapas por status a partir de um tipo só, sem duplicar interface."
category: "Carreira"
image: "/assets/img/cover/cover2.png"
---

Eu já perdi a conta de quantas vezes escrevi a mesma interface três vezes: uma para a entidade, uma para o DTO de criação (igual, menos o `id`) e uma para o DTO de atualização (igual, mas tudo opcional). Aí um campo novo entrava na entidade e os DTOs ficavam para trás — silenciosamente, porque cada um era um tipo independente, escrito à mão.

Generics e utility types resolvem exatamente isso: em vez de reescrever o tipo, eu **derivo** o tipo novo a partir do que já existe. Neste post eu mostro os que uso toda semana no back com NestJS e no front com React: `Partial`, `Pick`, `Omit`, `Record`, `ReturnType` e `Awaited`. Sem teoria de tipos avançada — só o que aparece em código real.

## 1. Generic é um parâmetro, só que de tipo

Antes dos utility types, o conceito base: um generic é um "buraco" no tipo que quem chama preenche. É o que me permite escrever uma função uma vez e ela continuar tipada para qualquer entrada:

```ts
function primeiro<T>(lista: T[]): T | undefined {
  return lista[0];
}

const nome = primeiro(["Ana", "Bia"]); // string | undefined
const numero = primeiro([10, 20]); // number | undefined
```

Sem o `<T>`, eu teria que escolher entre `any[]` (perco a tipagem) ou escrever uma versão para cada tipo. Com generic, o TypeScript infere o `T` a partir do argumento — eu nem preciso anotar na chamada.

Também dá para limitar o que entra no buraco, com `extends`. Um repositório genérico, por exemplo, só aceita entidades que tenham `id`:

```ts
interface Entidade {
  id: string;
}

class Repositorio<T extends Entidade> {
  private itens = new Map<string, T>();

  salvar(item: T): void {
    this.itens.set(item.id, item);
  }

  buscarPorId(id: string): T | undefined {
    return this.itens.get(id);
  }
}

interface Produto extends Entidade {
  nome: string;
  precoCentavos: number;
}

const produtos = new Repositorio<Produto>();
produtos.salvar({ id: "1", nome: "Teclado", precoCentavos: 19900 });
const teclado = produtos.buscarPorId("1"); // Produto | undefined
```

Os utility types abaixo são, no fundo, generics prontos que a própria linguagem oferece: você passa um tipo, recebe outro tipo transformado.

## 2. Partial: atualização parcial sem duplicar a interface

O caso clássico é o `PATCH`: o cliente manda só os campos que quer mudar. Em vez de uma interface nova com tudo opcional, derivo da entidade:

```ts
interface Usuario {
  id: string;
  nome: string;
  email: string;
  senhaHash: string;
  ativo: boolean;
  criadoEm: string;
}

// só os campos editáveis, todos opcionais
type AtualizarUsuarioDTO = Partial<
  Pick<Usuario, "nome" | "email" | "ativo">
>;
// { nome?: string; email?: string; ativo?: boolean }

function atualizarUsuario(
  atual: Usuario,
  mudancas: AtualizarUsuarioDTO,
): Usuario {
  return { ...atual, ...mudancas };
}

const usuario: Usuario = {
  id: "1",
  nome: "Valéria",
  email: "val@exemplo.com",
  senhaHash: "hash",
  ativo: true,
  criadoEm: "2026-12-19T00:00:00.000Z",
};
const atualizado = atualizarUsuario(usuario, { nome: "Val" });
```

Repare que combinei dois utility types: primeiro `Pick` seleciona os campos que podem ser editados, depois `Partial` torna todos opcionais. Se amanhã `Usuario` ganhar um campo `telefone` editável, eu adiciono `"telefone"` no `Pick` e o DTO acompanha — sem reescrever nada.

Um cuidado com o spread aí de cima: `Partial` permite `{ nome: undefined }`, e o spread **sobrescreve** o nome com `undefined`. Se o seu DTO vem de JSON, campo ausente não vira `undefined` explícito, então tudo bem. Mas se ele é montado no front a partir de um formulário, vale filtrar os `undefined` antes de aplicar — ou ligar a opção `exactOptionalPropertyTypes` no `tsconfig`, que separa "ausente" de "presente com `undefined`".

## 3. Pick e Omit: DTO derivado da entidade

`Pick` fica com os campos listados; `Omit` fica com todos, menos os listados. Os dois servem para derivar DTOs sem duplicar:

```ts
// o que a API expõe: tudo, menos o hash da senha
type UsuarioPublico = Omit<Usuario, "senhaHash">;

// o que o cliente manda para criar: sem id nem criadoEm,
// que são gerados pelo servidor
type CriarUsuarioDTO = Omit<Usuario, "id" | "criadoEm" | "senhaHash"> & {
  senha: string; // entra a senha pura, sai o hash
};
```

A vantagem aparece na manutenção: se `Usuario` ganhar um campo `apelido`, ele entra automaticamente em `UsuarioPublico` e em `CriarUsuarioDTO`. Isso é ótimo quando o campo deve mesmo ir para os DTOs — e é uma armadilha quando não deve (volto nisso no fim).

Minha regra prática para escolher entre os dois:

- **`Pick` quando a lista do que fica é curta e fechada** — por exemplo, um resumo para listagem: `Pick<Usuario, "id" | "nome">`. Campo novo na entidade não vaza para a listagem sem eu decidir.
- **`Omit` quando quase tudo fica** e só um ou dois campos saem — como tirar `senhaHash` da resposta.

Para resposta de API, na dúvida, prefiro `Pick`: é uma lista de permissão. Com `Omit`, um campo sensível novo (um `tokenReset`, por exemplo) nasce exposto até alguém lembrar de omitir.

## 4. Record: mapa tipado por status

`Record<Chave, Valor>` descreve um objeto usado como dicionário. O uso que mais me paga é o mapa por status, porque o TypeScript cobra **todas** as chaves:

```ts
type StatusPedido = "pendente" | "pago" | "enviado" | "cancelado";

const rotuloStatus: Record<StatusPedido, string> = {
  pendente: "Aguardando pagamento",
  pago: "Pago",
  enviado: "Enviado",
  cancelado: "Cancelado",
};
```

Se eu adicionar `"reembolsado"` ao tipo `StatusPedido`, esse objeto para de compilar até eu escrever o rótulo novo. É o compilador me lembrando de todos os lugares que tratam status — em vez de um `undefined` aparecendo na tela do usuário.

O mesmo padrão serve para agrupar por chave:

```ts
interface Pedido {
  id: string;
  status: StatusPedido;
  totalCentavos: number;
}

function agruparPorStatus(
  pedidos: Pedido[],
): Record<StatusPedido, Pedido[]> {
  const grupos: Record<StatusPedido, Pedido[]> = {
    pendente: [],
    pago: [],
    enviado: [],
    cancelado: [],
  };
  for (const pedido of pedidos) {
    grupos[pedido.status].push(pedido);
  }
  return grupos;
}
```

Inicializar todas as chaves de cara evita o `grupos[status] ??= []` espalhado e garante que quem consome sempre encontra um array, mesmo vazio.

## 5. ReturnType e Awaited: tipo a partir da função

Às vezes a fonte da verdade não é uma interface, é uma função — e eu quero o tipo do que ela retorna sem escrever à mão:

```ts
function criarConfig() {
  return {
    apiUrl: "https://api.exemplo.com",
    timeoutMs: 5000,
    tentativas: 3,
  };
}

type Config = ReturnType<typeof criarConfig>;
// { apiUrl: string; timeoutMs: number; tentativas: number }
```

O `typeof criarConfig` pega o tipo da função, e `ReturnType` extrai o retorno. Se eu mudar o objeto retornado, `Config` muda junto.

Para função assíncrona, o retorno é uma `Promise`, e entra o `Awaited`, que "desembrulha" a promessa:

```ts
async function buscarUsuario(id: string): Promise<Usuario> {
  const resposta = await fetch(`/api/usuarios/${id}`);
  if (!resposta.ok) throw new Error("Usuário não encontrado.");
  // simplificado: na prática, valido o JSON com schema antes de confiar
  return (await resposta.json()) as Usuario;
}

type UsuarioBuscado = Awaited<ReturnType<typeof buscarUsuario>>;
// Usuario — sem o Promise em volta
```

Isso é muito útil no React, quando um hook ou uma função de busca já existe e eu quero tipar o estado que guarda o resultado:

```tsx
import { useEffect, useState } from "react";

type UsuarioCarregado = Awaited<ReturnType<typeof buscarUsuario>>;

function Perfil({ id }: { id: string }) {
  const [usuario, setUsuario] = useState<UsuarioCarregado | null>(null);

  useEffect(() => {
    buscarUsuario(id).then(setUsuario);
  }, [id]);

  if (!usuario) return <p>Carregando…</p>;
  return <p>{usuario.nome}</p>;
}
```

Se `buscarUsuario` passar a retornar um tipo diferente, o componente acusa na compilação. Nada de interface paralela desatualizada.

## Armadilhas que já me pegaram

- **`Partial` na entidade inteira.** `Partial<Usuario>` torna até o `id` opcional — e aí um DTO de atualização pode vir sem identificador e o código aceita. Selecione os campos com `Pick` primeiro, depois aplique o `Partial`.
- **Achar que `Omit` remove o campo em runtime.** `Omit<Usuario, "senhaHash">` é só tipo: se eu fizer `return usuario` onde o retorno esperado é `UsuarioPublico`, o objeto real continua carregando `senhaHash` e ele vai no JSON. Utility type não apaga campo; quem apaga é o código — monte o objeto de resposta campo a campo ou desestruture tirando o que não pode sair.
- **`Record<string, T>` genérico demais.** Com chave `string`, qualquer acesso compila e o retorno mente ser sempre `T`, mesmo para chave inexistente. Se as chaves são conhecidas, use a union (`Record<StatusPedido, string>`); se não são, considere `Map` ou aceite que o acesso pode dar `undefined`.
- **`ReturnType` de função com overloads** pega só a última assinatura. Se a função tem várias formas de chamada, o tipo extraído pode não ser o que você esperava.
- **Utility type não valida nada em runtime.** `AtualizarUsuarioDTO` não impede um JSON malformado de chegar no NestJS. Tipo derivado organiza o código que eu escrevo; a validação do que chega continua sendo trabalho de schema (uso Zod) na borda.
- **Derivar demais.** Se o DTO derivado precisa de três `Omit`, dois `&` e um `Partial` para ficar certo, talvez ele seja um conceito próprio e mereça uma interface escrita à mão. Derivação boa é a que se lê de relance.

## Conclusão

Generics e utility types não são enfeite de TypeScript avançado: são a forma de escrever cada formato **uma vez** e derivar o resto. `Pick` e `Omit` geram os DTOs, `Partial` gera a atualização, `Record` transforma status em mapa exaustivo e `ReturnType` com `Awaited` tiram o tipo direto da função que já existe. Quando o modelo muda, o compilador aponta todos os lugares afetados — que é exatamente o trabalho que eu quero delegar para ele.

E você, qual utility type mais usa no dia a dia — ou qual você ainda escreve na mão sem precisar?
